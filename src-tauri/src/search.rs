use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use regex::RegexBuilder;
use serde::Serialize;

use crate::fs_ops::collect_files;
use crate::tsc::kill_pid_tree;
use crate::util::{decode_output, hide_console, is_binary, normalize_rel, IGNORED_DIRS};

const MAX_MATCHES: usize = 500;
const MAX_MATCHES_PER_FILE: usize = 40;
const MAX_SEARCH_FILE_BYTES: u64 = 1_500_000;

#[derive(Clone)]
pub struct SearchToken {
    cancelled: Arc<AtomicBool>,
    pid: Arc<Mutex<Option<u32>>>,
}

impl SearchToken {
    pub fn new() -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
            pid: Arc::new(Mutex::new(None)),
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Marks the search cancelled and returns the active child pid, if any.
    pub fn cancel(&self) -> Option<u32> {
        self.cancelled.store(true, Ordering::SeqCst);
        self.pid.lock().ok().and_then(|mut g| g.take())
    }

    fn register_pid(&self, pid: u32) -> bool {
        let mut guard = match self.pid.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if self.is_cancelled() {
            return false;
        }
        *guard = Some(pid);
        true
    }

    fn clear_pid(&self, pid: u32) {
        let mut guard = match self.pid.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if *guard == Some(pid) {
            *guard = None;
        }
    }
}

pub struct SearchState {
    seq: Arc<AtomicU64>,
    active: Arc<Mutex<Option<SearchToken>>>,
}

impl SearchState {
    pub fn new() -> Self {
        Self {
            seq: Arc::new(AtomicU64::new(0)),
            active: Arc::new(Mutex::new(None)),
        }
    }

    /// Starts a new search version, cancelling the previous one. Returns (version, token, old_pid).
    pub fn begin(&self) -> (u64, SearchToken, Option<u32>) {
        let version = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let token = SearchToken::new();
        let previous = {
            let mut guard = match self.active.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            (*guard).replace(token.clone())
        };
        let old_pid = previous.and_then(|p| p.cancel());
        (version, token, old_pid)
    }

    /// Cancels whichever search is active for this window and returns its child pid, if any.
    pub fn cancel(&self) -> Option<u32> {
        let previous = {
            let mut guard = match self.active.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.take()
        };
        previous.and_then(|p| p.cancel())
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct SearchMatch {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub text: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct SearchResult {
    pub matches: Vec<SearchMatch>,
    pub truncated: bool,
    pub engine: String,
    pub cancelled: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct ReplaceResult {
    pub replacements: usize,
    pub files_changed: Vec<String>,
}

fn byte_col_to_char_col(line: &str, byte_start: usize) -> usize {
    let mut idx = byte_start.min(line.len());
    while idx > 0 && !line.is_char_boundary(idx) {
        idx -= 1;
    }
    line[..idx].chars().count() + 1
}

fn rg_result_path(value: &serde_json::Value) -> Option<String> {
    let path = value.get("path")?;
    if let Some(text) = path.get("text").and_then(|v| v.as_str()) {
        return Some(normalize_rel(text));
    }
    None
}

fn split_patterns(input: &Option<String>) -> Vec<String> {
    let Some(raw) = input else { return Vec::new() };
    raw.split([',', ';', '\n'])
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.replace('\\', "/"))
        .collect()
}

struct GlobMatcher {
    regexes: Vec<regex::Regex>,
}

impl GlobMatcher {
    fn compile(patterns: &[String]) -> Result<Option<Self>, String> {
        if patterns.is_empty() {
            return Ok(None);
        }
        let mut regexes = Vec::with_capacity(patterns.len());
        for p in patterns {
            let re = regex::Regex::new(&glob_to_regex(p))
                .map_err(|e| format!("路径模式无效（{}）: {}", p, e))?;
            regexes.push(re);
        }
        Ok(Some(Self { regexes }))
    }

    fn matches(&self, path: &str) -> bool {
        self.regexes.iter().any(|re| re.is_match(path))
    }
}

fn glob_to_regex(pattern: &str) -> String {
    let normalized = pattern.trim().trim_start_matches("./").trim_start_matches('/');
    let has_slash = normalized.contains('/');
    let mut out = String::from("^");
    if !has_slash {
        out.push_str("(?:.*/)?");
    }
    let chars: Vec<char> = normalized.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    if i + 2 < chars.len() && chars[i + 2] == '/' {
                        out.push_str("(?:.*/)?");
                        i += 3;
                    } else {
                        out.push_str(".*");
                        i += 2;
                    }
                } else {
                    out.push_str("[^/]*");
                    i += 1;
                }
            }
            '?' => {
                out.push_str("[^/]");
                i += 1;
            }
            '{' => {
                let mut j = i + 1;
                let mut depth = 1;
                while j < chars.len() && depth > 0 {
                    if chars[j] == '{' {
                        depth += 1;
                    } else if chars[j] == '}' {
                        depth -= 1;
                    }
                    if depth > 0 {
                        j += 1;
                    }
                }
                if j < chars.len() && depth == 0 {
                    let inner: String = chars[i + 1..j].iter().collect();
                    let alts: Vec<String> = inner
                        .split(',')
                        .map(|alt| {
                            alt.chars()
                                .map(|ch| match ch {
                                    '*' => "[^/]*".to_string(),
                                    '?' => "[^/]".to_string(),
                                    _ => regex::escape(&ch.to_string()),
                                })
                                .collect::<String>()
                        })
                        .collect();
                    out.push_str("(?:");
                    out.push_str(&alts.join("|"));
                    out.push(')');
                    i = j + 1;
                } else {
                    out.push_str("\\{");
                    i += 1;
                }
            }
            _ => {
                out.push_str(&regex::escape(&c.to_string()));
                i += 1;
            }
        }
    }
    out.push('$');
    out
}

fn path_allowed(rel: &str, include: &Option<GlobMatcher>, exclude: &Option<GlobMatcher>) -> bool {
    if let Some(ex) = exclude {
        if ex.matches(rel) {
            return false;
        }
    }
    if let Some(inc) = include {
        return inc.matches(rel);
    }
    true
}

fn cancelled_result(engine: &str) -> SearchResult {
    SearchResult {
        matches: Vec::new(),
        truncated: false,
        engine: engine.to_string(),
        cancelled: true,
    }
}

fn search_with_rg(
    root: &Path,
    query: &str,
    regex: bool,
    case_sensitive: bool,
    include: &[String],
    exclude: &[String],
    token: &SearchToken,
) -> Result<Option<SearchResult>, String> {
    if token.is_cancelled() {
        return Ok(Some(cancelled_result("rg")));
    }
    let mut cmd = Command::new("rg");
    cmd.current_dir(root)
        .args([
            "--json",
            "--color=never",
            "--max-count",
            "50",
            "--max-filesize",
            "2M",
            "--hidden",
        ]);
    // Later globs override earlier ones in ripgrep, so includes go before the default ignores.
    for pattern in include {
        cmd.args(["--glob", pattern.as_str()]);
    }
    for dir in IGNORED_DIRS {
        cmd.args(["--glob", &format!("!**/{}/**", dir)]);
    }
    for pattern in exclude {
        let neg = if pattern.starts_with('!') {
            pattern.clone()
        } else {
            format!("!{}", pattern)
        };
        cmd.args(["--glob", neg.as_str()]);
    }
    if !regex {
        cmd.arg("--fixed-strings");
    }
    if !case_sensitive {
        cmd.arg("--ignore-case");
    }
    cmd.arg("--").arg(query).arg(".");
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法启动 ripgrep: {}", e)),
    };
    let pid = child.id();
    if !token.register_pid(pid) {
        let _ = child.kill();
        let _ = child.wait();
        return Ok(Some(cancelled_result("rg")));
    }

    let stdout = child.stdout.take().ok_or_else(|| "无法读取 rg 输出".to_string())?;
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let mut matches: Vec<SearchMatch> = Vec::new();
    let mut truncated = false;

    loop {
        if token.is_cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            token.clear_pid(pid);
            return Ok(Some(cancelled_result("rg")));
        }
        line.clear();
        let n = match reader.read_line(&mut line) {
            Ok(n) => n,
            Err(e) => {
                if token.is_cancelled() {
                    let _ = child.kill();
                    let _ = child.wait();
                    token.clear_pid(pid);
                    return Ok(Some(cancelled_result("rg")));
                }
                return Err(format!("读取 rg 输出失败: {}", e));
            }
        };
        if n == 0 {
            break;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line.trim_end()) else {
            continue;
        };
        if value.get("type").and_then(|v| v.as_str()) != Some("match") {
            continue;
        }
        let Some(data) = value.get("data") else { continue };
        let Some(path) = rg_result_path(data) else { continue };
        let line_number = data
            .get("line_number")
            .and_then(|v| v.as_u64())
            .unwrap_or(1) as usize;
        let raw_line = data
            .get("lines")
            .and_then(|l| l.get("text"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let text = raw_line.trim_end_matches(['\r', '\n']).to_string();
        let byte_start = data
            .get("submatches")
            .and_then(|s| s.as_array())
            .and_then(|a| a.first())
            .and_then(|m| m.get("start"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize;
        let column = byte_col_to_char_col(&text, byte_start);
        matches.push(SearchMatch {
            path,
            line: line_number,
            column,
            text,
        });
        if matches.len() >= MAX_MATCHES {
            truncated = true;
            let _ = child.kill();
            break;
        }
    }

    let mut stderr = String::new();
    if let Some(mut err) = child.stderr.take() {
        let mut buf = Vec::new();
        let _ = err.read_to_end(&mut buf);
        stderr = decode_output(&buf);
    }
    let status = child.wait().map_err(|e| format!("等待 rg 退出失败: {}", e))?;
    token.clear_pid(pid);
    if token.is_cancelled() {
        return Ok(Some(cancelled_result("rg")));
    }
    if !truncated && !status.success() && status.code() == Some(2) {
        return Err(format!("搜索失败（ripgrep）: {}", stderr.trim()));
    }

    Ok(Some(SearchResult {
        matches,
        truncated,
        engine: "rg".to_string(),
        cancelled: false,
    }))
}

fn search_native(
    root: &Path,
    query: &str,
    regex: bool,
    case_sensitive: bool,
    include: &[String],
    exclude: &[String],
    token: &SearchToken,
) -> Result<SearchResult, String> {
    if token.is_cancelled() {
        return Ok(cancelled_result("native"));
    }
    let include_matcher = GlobMatcher::compile(include)?;
    let exclude_matcher = GlobMatcher::compile(exclude)?;
    let compiled = if regex {
        Some(
            RegexBuilder::new(query)
                .case_insensitive(!case_sensitive)
                .build()
                .map_err(|e| format!("正则表达式无效: {}", e))?,
        )
    } else {
        None
    };
    let needle_lower = query.to_lowercase();
    let needle_bytes_lower = query.to_ascii_lowercase();

    let mut matches: Vec<SearchMatch> = Vec::new();
    let mut truncated = false;

    'files: for rel in collect_files(root) {
        if token.is_cancelled() {
            return Ok(cancelled_result("native"));
        }
        if !path_allowed(&rel, &include_matcher, &exclude_matcher) {
            continue;
        }
        let abs = root.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let Ok(meta) = fs::metadata(&abs) else { continue };
        if meta.len() > MAX_SEARCH_FILE_BYTES || meta.len() == 0 {
            continue;
        }
        let Ok(bytes) = fs::read(&abs) else { continue };
        if is_binary(&bytes) {
            continue;
        }
        let content = String::from_utf8_lossy(&bytes);
        let mut per_file = 0usize;
        for (idx, line_raw) in content.split('\n').enumerate() {
            let line = line_raw.trim_end_matches('\r');
            let first_col: Option<usize> = if let Some(re) = &compiled {
                re.find(line).map(|m| byte_col_to_char_col(line, m.start()))
            } else if case_sensitive {
                line.find(query).map(|i| byte_col_to_char_col(line, i))
            } else {
                // ASCII-lowercase keeps byte offsets aligned for the common case; fall back to
                // unicode lowercase on the char column for non-ASCII lines.
                if line.is_ascii() {
                    line.to_ascii_lowercase()
                        .find(&needle_bytes_lower)
                        .map(|i| i + 1)
                } else {
                    line.to_lowercase()
                        .find(&needle_lower)
                        .map(|byte_idx| {
                            line.to_lowercase()[..byte_idx].chars().count() + 1
                        })
                }
            };
            if let Some(column) = first_col {
                matches.push(SearchMatch {
                    path: rel.clone(),
                    line: idx + 1,
                    column,
                    text: line.to_string(),
                });
                per_file += 1;
                if per_file >= MAX_MATCHES_PER_FILE {
                    break;
                }
                if matches.len() >= MAX_MATCHES {
                    truncated = true;
                    break 'files;
                }
            }
        }
    }

    Ok(SearchResult {
        matches,
        truncated,
        engine: "native".to_string(),
        cancelled: token.is_cancelled(),
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn search_text(
    root: String,
    query: String,
    regex: bool,
    case_sensitive: bool,
    include: Option<String>,
    exclude: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<SearchResult, String> {
    let search = state.search_for(window.label());
    let (_version, token, old_pid) = search.begin();
    if let Some(pid) = old_pid {
        tokio::task::spawn_blocking(move || kill_pid_tree(pid));
    }
    tokio::task::spawn_blocking(move || {
        search_text_impl(
            &root,
            &query,
            regex,
            case_sensitive,
            &include,
            &exclude,
            &token,
        )
    })
    .await
    .map_err(|e| format!("search_text 任务失败: {}", e))?
}

fn search_text_impl(
    root: &str,
    query: &str,
    regex: bool,
    case_sensitive: bool,
    include: &Option<String>,
    exclude: &Option<String>,
    token: &SearchToken,
) -> Result<SearchResult, String> {
    if query.is_empty() {
        return Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
            engine: "rg".to_string(),
            cancelled: false,
        });
    }
    let path = Path::new(root);
    if !path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let include_patterns = split_patterns(include);
    let exclude_patterns = split_patterns(exclude);
    if let Some(result) = search_with_rg(
        path,
        query,
        regex,
        case_sensitive,
        &include_patterns,
        &exclude_patterns,
        token,
    )? {
        return Ok(result);
    }
    search_native(
        path,
        query,
        regex,
        case_sensitive,
        &include_patterns,
        &exclude_patterns,
        token,
    )
}

enum ReplaceMatcher {
    Literal(String),
    Regex(regex::Regex),
}

impl ReplaceMatcher {
    fn build(query: &str, regex: bool, case_sensitive: bool) -> Result<Self, String> {
        if regex {
            let re = RegexBuilder::new(query)
                .case_insensitive(!case_sensitive)
                .build()
                .map_err(|e| format!("正则表达式无效: {}", e))?;
            return Ok(Self::Regex(re));
        }
        if case_sensitive {
            return Ok(Self::Literal(query.to_string()));
        }
        let re = RegexBuilder::new(&regex::escape(query))
            .case_insensitive(true)
            .build()
            .map_err(|e| format!("正则表达式无效: {}", e))?;
        Ok(Self::Regex(re))
    }

    fn replace(&self, content: &str, replacement: &str) -> (String, usize) {
        match self {
            Self::Literal(needle) => {
                let count = content.matches(needle.as_str()).count();
                if count == 0 {
                    return (content.to_string(), 0);
                }
                (content.replace(needle, replacement), count)
            }
            Self::Regex(re) => {
                let count = re.find_iter(content).count();
                if count == 0 {
                    return (content.to_string(), 0);
                }
                (re.replace_all(content, replacement).into_owned(), count)
            }
        }
    }
}

#[tauri::command]
pub async fn replace_in_text(
    root: String,
    query: String,
    replacement: String,
    regex: bool,
    case_sensitive: bool,
    include: Option<String>,
    exclude: Option<String>,
) -> Result<ReplaceResult, String> {
    tokio::task::spawn_blocking(move || {
        replace_in_text_impl(
            &root,
            &query,
            &replacement,
            regex,
            case_sensitive,
            &include,
            &exclude,
        )
    })
    .await
    .map_err(|e| format!("replace_in_text 任务失败: {}", e))?
}

fn replace_in_text_impl(
    root: &str,
    query: &str,
    replacement: &str,
    regex: bool,
    case_sensitive: bool,
    include: &Option<String>,
    exclude: &Option<String>,
) -> Result<ReplaceResult, String> {
    if query.is_empty() {
        return Err("查找内容不能为空".to_string());
    }
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let matcher = ReplaceMatcher::build(query, regex, case_sensitive)?;
    let include_matcher = GlobMatcher::compile(&split_patterns(include))?;
    let exclude_matcher = GlobMatcher::compile(&split_patterns(exclude))?;
    let mut replacements = 0usize;
    let mut files_changed = Vec::new();
    for rel in collect_files(root_path) {
        if !path_allowed(&rel, &include_matcher, &exclude_matcher) {
            continue;
        }
        let abs = root_path.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let Ok(meta) = fs::metadata(&abs) else { continue };
        if meta.len() > MAX_SEARCH_FILE_BYTES || meta.len() == 0 {
            continue;
        }
        let Ok(bytes) = fs::read(&abs) else { continue };
        if is_binary(&bytes) {
            continue;
        }
        let Ok(content) = String::from_utf8(bytes) else { continue };
        let (next, count) = matcher.replace(&content, replacement);
        if count == 0 || next == content {
            continue;
        }
        fs::write(&abs, next.as_bytes()).map_err(|e| format!("写入失败（{}）: {}", rel, e))?;
        replacements += count;
        files_changed.push(rel);
    }
    Ok(ReplaceResult {
        replacements,
        files_changed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(pattern: &str, path: &str) -> bool {
        let m = GlobMatcher::compile(&[pattern.to_string()]).unwrap().unwrap();
        m.matches(path)
    }

    #[test]
    fn glob_matches_basename_anywhere() {
        assert!(matches("*.ts", "src/app.ts"));
        assert!(matches("*.ts", "app.ts"));
        assert!(!matches("*.ts", "src/app.tsx"));
    }

    #[test]
    fn glob_respects_directories() {
        assert!(matches("src/**/*.ts", "src/a/b/c.ts"));
        assert!(matches("src/**/*.ts", "src/c.ts"));
        assert!(!matches("src/**/*.ts", "lib/c.ts"));
        assert!(matches("**/__tests__/**", "src/__tests__/x.ts"));
    }

    #[test]
    fn glob_supports_brace_alternatives() {
        assert!(matches("src/**/*.{ts,tsx}", "src/components/App.tsx"));
        assert!(matches("src/**/*.{ts,tsx}", "src/main.ts"));
        assert!(!matches("src/**/*.{ts,tsx}", "src/main.css"));
    }

    #[test]
    fn include_exclude_combine() {
        let inc = GlobMatcher::compile(&["src/**/*.ts".to_string()]).unwrap();
        let exc = GlobMatcher::compile(&["**/*.test.ts".to_string()]).unwrap();
        assert!(path_allowed("src/a.ts", &inc, &exc));
        assert!(!path_allowed("src/a.test.ts", &inc, &exc));
        assert!(!path_allowed("lib/a.ts", &inc, &exc));
    }

    #[test]
    fn replace_literal_and_regex() {
        let literal = ReplaceMatcher::build("foo", false, true).unwrap();
        let (out, count) = literal.replace("foo Foo foo", "bar");
        assert_eq!(count, 2);
        assert_eq!(out, "bar Foo bar");

        let ci = ReplaceMatcher::build("foo", false, false).unwrap();
        let (out, count) = ci.replace("foo Foo", "bar");
        assert_eq!(count, 2);
        assert_eq!(out, "bar bar");

        let re = ReplaceMatcher::build(r"(\w+)-(\d+)", true, true).unwrap();
        let (out, count) = re.replace("a-1 b-22", "$2:$1");
        assert_eq!(count, 2);
        assert_eq!(out, "1:a 22:b");
    }

    #[test]
    fn replace_in_text_preserves_crlf_and_skips_ignored_dirs() {
        let dir = std::env::temp_dir().join(format!("balsa-replace-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::write(dir.join("src/a.ts"), "const foo = 1;\r\nlet foo = 2;\r\n").unwrap();
        fs::write(dir.join("node_modules/b.ts"), "foo\n").unwrap();

        let res = replace_in_text_impl(
            &dir.to_string_lossy(),
            "foo",
            "bar",
            false,
            true,
            &None,
            &None,
        )
        .unwrap();
        assert_eq!(res.replacements, 2);
        assert_eq!(res.files_changed, vec!["src/a.ts".to_string()]);
        assert_eq!(
            fs::read_to_string(dir.join("src/a.ts")).unwrap(),
            "const bar = 1;\r\nlet bar = 2;\r\n"
        );
        assert_eq!(fs::read_to_string(dir.join("node_modules/b.ts")).unwrap(), "foo\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_state_cancels_previous_and_bumps_version() {
        let state = SearchState::new();
        let (v1, t1, old1) = state.begin();
        assert_eq!(v1, 1);
        assert!(old1.is_none());
        assert!(!t1.is_cancelled());
        assert!(t1.register_pid(4242));
        let (v2, t2, old2) = state.begin();
        assert_eq!(v2, 2);
        assert!(t1.is_cancelled());
        assert_eq!(old2, Some(4242));
        assert!(!t2.is_cancelled());
        assert!(!t1.register_pid(999));
    }

    #[test]
    fn cancelled_search_stops_before_scanning() {
        let token = SearchToken::new();
        token.cancel();
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let rg = search_with_rg(root, "fn", false, true, &[], &[], &token)
            .unwrap()
            .unwrap();
        assert!(rg.cancelled);
        assert!(rg.matches.is_empty());
        let native = search_native(root, "fn", false, true, &[], &[], &token).unwrap();
        assert!(native.cancelled);
        assert!(native.matches.is_empty());
    }

    #[test]
    fn search_text_impl_returns_matches() {
        let dir = std::env::temp_dir().join(format!("balsa-search-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::write(dir.join("src/a.ts"), "const needle = 1;\n").unwrap();
        fs::write(dir.join("node_modules/b.ts"), "needle\n").unwrap();
        let token = SearchToken::new();
        let res = search_text_impl(
            &dir.to_string_lossy(),
            "needle",
            false,
            true,
            &None,
            &None,
            &token,
        )
        .unwrap();
        assert!(!res.cancelled);
        assert_eq!(res.matches.len(), 1);
        assert_eq!(res.matches[0].path, "src/a.ts");
        let _ = fs::remove_dir_all(&dir);
    }
}

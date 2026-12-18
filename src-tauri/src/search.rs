use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};

use regex::RegexBuilder;
use serde::Serialize;

use crate::fs_ops::collect_files;
use crate::util::{decode_output, hide_console, is_binary, normalize_rel};

const MAX_MATCHES: usize = 500;
const MAX_MATCHES_PER_FILE: usize = 40;
const MAX_SEARCH_FILE_BYTES: u64 = 1_500_000;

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

fn search_with_rg(
    root: &Path,
    query: &str,
    regex: bool,
    case_sensitive: bool,
) -> Result<Option<SearchResult>, String> {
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
        ])
        .args([
            "--glob",
            "!**/node_modules/**",
            "--glob",
            "!**/.git/**",
            "--glob",
            "!**/dist/**",
            "--glob",
            "!**/build/**",
            "--glob",
            "!**/.umi/**",
            "--glob",
            "!**/.next/**",
            "--glob",
            "!**/coverage/**",
        ]);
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

    let stdout = child.stdout.take().ok_or_else(|| "无法读取 rg 输出".to_string())?;
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let mut matches: Vec<SearchMatch> = Vec::new();
    let mut truncated = false;

    loop {
        line.clear();
        let n = reader
            .read_line(&mut line)
            .map_err(|e| format!("读取 rg 输出失败: {}", e))?;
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
    if !truncated && !status.success() && status.code() == Some(2) {
        return Err(format!("搜索失败（ripgrep）: {}", stderr.trim()));
    }

    Ok(Some(SearchResult {
        matches,
        truncated,
        engine: "rg".to_string(),
    }))
}

fn search_native(
    root: &Path,
    query: &str,
    regex: bool,
    case_sensitive: bool,
) -> Result<SearchResult, String> {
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
    })
}

#[tauri::command]
pub fn search_text(
    root: String,
    query: String,
    regex: bool,
    case_sensitive: bool,
) -> Result<SearchResult, String> {
    if query.is_empty() {
        return Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
            engine: "rg".to_string(),
        });
    }
    let path = Path::new(&root);
    if !path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    if let Some(result) = search_with_rg(path, &query, regex, case_sensitive)? {
        return Ok(result);
    }
    search_native(path, &query, regex, case_sensitive)
}

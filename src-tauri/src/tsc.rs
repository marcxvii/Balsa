use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use tauri::State;
use tokio::process::Command;

use crate::scripts::detect_pm_for_dir;
use crate::state::AppState;
use crate::util::{decode_output, hide_console, hide_console_tokio, normalize_rel};

#[derive(Default, Clone)]
pub struct TscState {
    pub pid: Arc<Mutex<Option<u32>>>,
    pub seq: Arc<AtomicU64>,
    pub spawn_lock: Arc<Mutex<()>>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Diagnostic {
    pub file: String,
    pub line: usize,
    pub column: usize,
    pub severity: String,
    pub code: String,
    pub message: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct UmiInfo {
    pub is_umi: bool,
    pub framework: Option<String>,
    pub has_src_umi: bool,
    pub setup_command: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct TsCheckResult {
    pub status: String,
    pub tsc_kind: String,
    pub tsc_path: Option<String>,
    pub diagnostics: Vec<Diagnostic>,
    pub raw_output: String,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub umi: UmiInfo,
}

pub fn kill_pid_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = StdCommand::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut cmd);
        let _ = cmd.output();
    }
    #[cfg(not(windows))]
    {
        let _ = StdCommand::new("kill")
            .args(["-9", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output();
    }
}

fn parse_pm_field(raw: &str) -> Option<String> {
    let name = raw.split('@').next().unwrap_or("").trim().to_ascii_lowercase();
    match name.as_str() {
        "npm" | "pnpm" | "yarn" | "bun" => Some(name),
        _ => None,
    }
}

fn detect_umi(root: &Path) -> UmiInfo {
    let mut dep_max = false;
    let mut dep_umi = false;
    let mut own_pm: Option<String> = None;
    if let Ok(text) = fs::read_to_string(root.join("package.json")) {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            for section in ["dependencies", "devDependencies", "peerDependencies"] {
                if let Some(obj) = value.get(section).and_then(|v| v.as_object()) {
                    if obj.contains_key("@umijs/max") {
                        dep_max = true;
                    }
                    if obj.contains_key("umi") {
                        dep_umi = true;
                    }
                }
            }
            own_pm = value
                .get("packageManager")
                .and_then(|v| v.as_str())
                .and_then(parse_pm_field);
        }
    }

    let config_candidates = [
        ".umirc.ts",
        ".umirc.js",
        ".umirc.mjs",
        ".umirc.cjs",
        ".umirc.tsx",
        ".umirc.jsx",
        "config/config.ts",
        "config/config.js",
        "config/config.mjs",
        "config/config.tsx",
    ];
    let mut config_exists = false;
    let mut config_mentions_max = false;
    for cand in config_candidates {
        let p = root.join(cand.replace('/', std::path::MAIN_SEPARATOR_STR));
        if p.is_file() {
            config_exists = true;
            if let Ok(text) = fs::read_to_string(&p) {
                if text.contains("@umijs/max") {
                    config_mentions_max = true;
                }
            }
        }
    }

    let is_umi = dep_max || dep_umi || config_exists;
    if !is_umi {
        return UmiInfo {
            is_umi: false,
            framework: None,
            has_src_umi: false,
            setup_command: None,
        };
    }
    let framework = if dep_max || config_mentions_max {
        "max"
    } else {
        "umi"
    };
    let has_src_umi = root.join("src").join(".umi").is_dir();
    let setup_command = if has_src_umi {
        None
    } else {
        let (pm, _) = detect_pm_for_dir(root, root, own_pm.as_deref());
        let bin = if framework == "max" { "max" } else { "umi" };
        let cmd = match pm.as_str() {
            "pnpm" => format!("pnpm exec {} setup", bin),
            "yarn" => format!("yarn {} setup", bin),
            "bun" => format!("bunx {} setup", bin),
            _ => format!("npx {} setup", bin),
        };
        Some(cmd)
    };
    UmiInfo {
        is_umi: true,
        framework: Some(framework.to_string()),
        has_src_umi,
        setup_command,
    }
}

fn find_tsc(root: &Path) -> (String, Option<String>) {
    let bin_dir = root.join("node_modules").join(".bin");
    #[cfg(windows)]
    let local_candidates = ["tsc.cmd", "tsc.exe", "tsc.bat", "tsc"];
    #[cfg(not(windows))]
    let local_candidates = ["tsc"];
    for name in local_candidates {
        let p = bin_dir.join(name);
        if p.is_file() {
            return ("local".to_string(), Some(p.to_string_lossy().to_string()));
        }
    }

    #[cfg(windows)]
    let mut cmd = {
        let mut c = StdCommand::new("where.exe");
        c.arg("tsc");
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = StdCommand::new("which");
        c.arg("tsc");
        c
    };
    hide_console(&mut cmd);
    cmd.stdin(Stdio::null());
    if let Ok(out) = cmd.output() {
        if out.status.success() {
            let text = decode_output(&out.stdout);
            let lines: Vec<String> = text
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect();
            let preferred = lines
                .iter()
                .find(|l| {
                    let lower = l.to_ascii_lowercase();
                    lower.ends_with(".cmd") || lower.ends_with(".exe") || lower.ends_with(".bat")
                })
                .or_else(|| lines.first());
            if let Some(path) = preferred {
                return ("global".to_string(), Some(path.clone()));
            }
        }
    }
    ("none".to_string(), None)
}

fn strip_jsonc(input: &str) -> String {
    let b = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    let mut in_str = false;
    let mut esc = false;
    while i < b.len() {
        let c = b[i];
        if in_str {
            out.push(c);
            if esc {
                esc = false;
            } else if c == b'\\' {
                esc = true;
            } else if c == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == b'"' {
            in_str = true;
            out.push(c);
            i += 1;
            continue;
        }
        if c == b'/' && i + 1 < b.len() && b[i + 1] == b'/' {
            i += 2;
            while i < b.len() && b[i] != b'\n' && b[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && i + 1 < b.len() && b[i + 1] == b'*' {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                if b[i] == b'\n' {
                    out.push(b'\n');
                }
                i += 1;
            }
            i = if i + 1 < b.len() { i + 2 } else { b.len() };
            continue;
        }
        out.push(c);
        i += 1;
    }

    let mut cleaned: Vec<u8> = Vec::with_capacity(out.len());
    let mut i = 0;
    let mut in_str = false;
    let mut esc = false;
    while i < out.len() {
        let c = out[i];
        if in_str {
            cleaned.push(c);
            if esc {
                esc = false;
            } else if c == b'\\' {
                esc = true;
            } else if c == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == b'"' {
            in_str = true;
            cleaned.push(c);
            i += 1;
            continue;
        }
        if c == b',' {
            let mut k = i + 1;
            while k < out.len() && matches!(out[k], b' ' | b'\t' | b'\r' | b'\n') {
                k += 1;
            }
            if k < out.len() && (out[k] == b'}' || out[k] == b']') {
                i += 1;
                continue;
            }
        }
        cleaned.push(c);
        i += 1;
    }
    String::from_utf8_lossy(&cleaned).into_owned()
}

fn parse_jsonc(input: &str) -> Option<Value> {
    serde_json::from_str::<Value>(input)
        .ok()
        .or_else(|| serde_json::from_str::<Value>(&strip_jsonc(input)).ok())
}

fn tsconfig_uses_references(root: &Path) -> bool {
    let Ok(text) = fs::read_to_string(root.join("tsconfig.json")) else {
        return false;
    };
    let Some(value) = parse_jsonc(&text) else {
        return false;
    };
    value
        .get("references")
        .and_then(|v| v.as_array())
        .map(|arr| !arr.is_empty())
        .unwrap_or(false)
}

fn tsc_args(root: &Path) -> &'static [&'static str] {
    if tsconfig_uses_references(root) {
        &["-b", "--noEmit", "--pretty", "false"]
    } else {
        &["--noEmit", "--pretty", "false"]
    }
}

fn normalize_diag_path(raw: &str, root: &Path) -> String {
    let p = raw.trim().replace('\\', "/");
    let root_s = root.to_string_lossy().replace('\\', "/");
    let root_s = root_s.trim_end_matches('/');
    let prefix_len = root_s.len();
    let mut stripped: Option<&str> = None;
    if p.len() > prefix_len + 1 && p.as_bytes().get(prefix_len) == Some(&b'/') {
        let head = &p[..prefix_len];
        let matches = if cfg!(windows) {
            head.eq_ignore_ascii_case(root_s)
        } else {
            head == root_s
        };
        if matches {
            stripped = Some(&p[prefix_len + 1..]);
        }
    }
    normalize_rel(stripped.unwrap_or(&p))
}

/// Parse `tsc --noEmit --pretty false` output into structured diagnostics.
/// Handles `path(line,col): error TSxxxx: message`, global `error TSxxxx: message`,
/// Windows drive paths, and indented continuation lines.
pub fn parse_tsc_output(raw: &str, root: &Path) -> Vec<Diagnostic> {
    let re_loc = Regex::new(r"^(.+)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s*(.*)$").unwrap();
    let re_global = Regex::new(r"^(error|warning)\s+(TS\d+):\s*(.*)$").unwrap();
    let mut out: Vec<Diagnostic> = Vec::new();
    let text = raw.replace("\r\n", "\n");

    for line in text.split('\n') {
        if let Some(caps) = re_loc.captures(line) {
            let file = normalize_diag_path(&caps[1], root);
            let line_no: usize = caps[2].parse().unwrap_or(0);
            let col_no: usize = caps[3].parse().unwrap_or(0);
            out.push(Diagnostic {
                file,
                line: line_no,
                column: col_no,
                severity: caps[4].to_string(),
                code: caps[5].to_string(),
                message: caps[6].trim_end().to_string(),
            });
            continue;
        }
        if let Some(caps) = re_global.captures(line) {
            out.push(Diagnostic {
                file: String::new(),
                line: 0,
                column: 0,
                severity: caps[1].to_string(),
                code: caps[2].to_string(),
                message: caps[3].trim_end().to_string(),
            });
            continue;
        }
        // Indented continuation lines belong to the previous diagnostic.
        if (line.starts_with(' ') || line.starts_with('\t')) && !line.trim().is_empty() {
            if let Some(last) = out.last_mut() {
                last.message.push('\n');
                last.message.push_str(line.trim_end());
            }
        }
    }
    out
}

#[tauri::command]
pub async fn tsc_check(
    root: String,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<TsCheckResult, String> {
    let start = Instant::now();
    let root_path = PathBuf::from(&root);
    let tsc_state = state.tsc_for(window.label());
    let pid_slot = tsc_state.pid.clone();
    let seq_counter = tsc_state.seq.clone();
    let spawn_lock = tsc_state.spawn_lock.clone();

    let detect_root = root_path.clone();
    let umi = tokio::task::spawn_blocking(move || detect_umi(&detect_root))
        .await
        .map_err(|e| format!("detect_umi 任务失败: {}", e))?;
    let tsc_root = root_path.clone();
    let (tsc_kind, tsc_path) = tokio::task::spawn_blocking(move || find_tsc(&tsc_root))
        .await
        .map_err(|e| format!("find_tsc 任务失败: {}", e))?;

    let seq = seq_counter.fetch_add(1, Ordering::SeqCst) + 1;
    let Some(tsc_file) = tsc_path.clone() else {
        let old_pid = pid_slot.lock().ok().and_then(|mut g| g.take());
        if let Some(old_pid) = old_pid {
            let _ = tokio::task::spawn_blocking(move || kill_pid_tree(old_pid)).await;
        }
        return Ok(TsCheckResult {
            status: "missing".to_string(),
            tsc_kind: tsc_kind.clone(),
            tsc_path: None,
            diagnostics: Vec::new(),
            raw_output: "未找到本地 node_modules/.bin/tsc，也未在 PATH 中找到全局 tsc。\n请先在项目根目录安装依赖（如 npm install / pnpm install），或全局安装 typescript。".to_string(),
            exit_code: None,
            duration_ms: start.elapsed().as_millis() as u64,
            umi,
        });
    };

    // Starting a new check: hold the spawn lock, cancel the previous tsc, spawn the new one.
    let spawn_result = {
        let pid_slot = pid_slot.clone();
        let spawn_lock = spawn_lock.clone();
        let tsc_file = tsc_file.clone();
        let root_for_spawn = root_path.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = spawn_lock.lock().unwrap();
            let old_pid = pid_slot.lock().unwrap().take();
            if let Some(old_pid) = old_pid {
                kill_pid_tree(old_pid);
            }
            let mut cmd = Command::new(&tsc_file);
            cmd.args(tsc_args(&root_for_spawn))
                .current_dir(&root_for_spawn)
                .env("NO_COLOR", "1")
                .env("FORCE_COLOR", "0")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            hide_console_tokio(&mut cmd);
            match cmd.spawn() {
                Ok(c) => {
                    if let Some(pid) = c.id() {
                        *pid_slot.lock().unwrap() = Some(pid);
                    }
                    Ok(c)
                }
                Err(e) => Err(e),
            }
        })
        .await
        .map_err(|e| format!("tsc spawn 任务失败: {}", e))?
    };
    let child = match spawn_result {
        Ok(c) => c,
        Err(e) => {
            return Ok(TsCheckResult {
                status: "failed".to_string(),
                tsc_kind,
                tsc_path: Some(tsc_file.clone()),
                diagnostics: Vec::new(),
                raw_output: format!("启动 tsc 失败（{}）: {}", tsc_file, e),
                exit_code: None,
                duration_ms: start.elapsed().as_millis() as u64,
                umi,
            });
        }
    };
    let own_pid = child.id();

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("等待 tsc 退出失败: {}", e))?;

    {
        let mut guard = pid_slot.lock().unwrap();
        if *guard == own_pid {
            *guard = None;
        }
    }

    if seq_counter.load(Ordering::SeqCst) != seq {
        return Ok(TsCheckResult {
            status: "cancelled".to_string(),
            tsc_kind,
            tsc_path: Some(tsc_file),
            diagnostics: Vec::new(),
            raw_output: String::new(),
            exit_code: output.status.code(),
            duration_ms: start.elapsed().as_millis() as u64,
            umi,
        });
    }

    let stdout = decode_output(&output.stdout);
    let stderr = decode_output(&output.stderr);
    let raw_output = match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout.clone(),
        (true, false) => stderr.clone(),
        (false, false) => format!("{}\n{}", stdout.trim_end(), stderr),
    };
    let diagnostics = parse_tsc_output(&raw_output, &root_path);
    let has_errors = diagnostics.iter().any(|d| d.severity == "error");
    let status = if output.status.success() {
        "ok"
    } else if has_errors {
        "errors"
    } else {
        "failed"
    };

    Ok(TsCheckResult {
        status: status.to_string(),
        tsc_kind,
        tsc_path: Some(tsc_file),
        diagnostics,
        raw_output,
        exit_code: output.status.code(),
        duration_ms: start.elapsed().as_millis() as u64,
        umi,
    })
}

#[tauri::command]
pub async fn tsc_cancel(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let tsc_state = state.tsc_for(window.label());
    tsc_state.seq.fetch_add(1, Ordering::SeqCst);
    let pid = tsc_state.pid.lock().ok().and_then(|mut guard| guard.take());
    if let Some(pid) = pid {
        let _ = tokio::task::spawn_blocking(move || kill_pid_tree(pid)).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_location_global_and_continuation() {
        let raw = "src/App.tsx(12,5): error TS2322: Type '{ a: string; }' is not assignable to type 'IntProps'.\n  Types of property 'a' are incompatible.\n    Type 'string' is not assignable to type 'number'.\nC:\\work\\proj\\src\\中文 路径.ts(3,1): error TS2304: Cannot find name 'foo'.\nerror TS18003: No inputs were found in config file.\n";
        let diags = parse_tsc_output(raw, Path::new("C:\\work\\proj"));
        assert_eq!(diags.len(), 3);
        assert_eq!(diags[0].file, "src/App.tsx");
        assert_eq!(diags[0].line, 12);
        assert_eq!(diags[0].column, 5);
        assert_eq!(diags[0].code, "TS2322");
        assert!(diags[0].message.contains("Types of property 'a' are incompatible."));
        assert!(diags[0].message.contains("Type 'string' is not assignable to type 'number'."));
        assert_eq!(diags[1].file, "src/中文 路径.ts");
        assert_eq!(diags[1].line, 3);
        assert_eq!(diags[2].file, "");
        assert_eq!(diags[2].code, "TS18003");
    }

    #[test]
    fn jsonc_parser_handles_comments_trailing_commas_and_urls() {
        let raw = r#"{
            // line comment
            "compilerOptions": { "target": "ES2020", },
            /* block
               comment */
            "url": "https://example.com/a//b",
            "references": [ { "path": "./packages/a" }, ],
        }"#;
        let value = parse_jsonc(raw).expect("valid jsonc");
        assert_eq!(value["compilerOptions"]["target"], "ES2020");
        assert_eq!(value["url"], "https://example.com/a//b");
        assert_eq!(value["references"][0]["path"], "./packages/a");
    }

    #[test]
    fn uses_build_mode_only_for_non_empty_references() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("balsa-tsc-test-{}-{}", std::process::id(), stamp));
        fs::create_dir_all(&dir).unwrap();

        fs::write(dir.join("tsconfig.json"), r#"{ "compilerOptions": { "strict": true } }"#).unwrap();
        assert_eq!(tsc_args(&dir), ["--noEmit", "--pretty", "false"]);

        fs::write(
            dir.join("tsconfig.json"),
            "// workspace root\n{ \"files\": [], \"references\": [], }\n",
        )
        .unwrap();
        assert_eq!(tsc_args(&dir), ["--noEmit", "--pretty", "false"]);

        fs::write(
            dir.join("tsconfig.json"),
            "{\n  // solution config\n  \"files\": [],\n  \"references\": [{ \"path\": \"./packages/a\" },],\n}\n",
        )
        .unwrap();
        assert_eq!(tsc_args(&dir), ["-b", "--noEmit", "--pretty", "false"]);

        let _ = fs::remove_dir_all(&dir);
    }
}

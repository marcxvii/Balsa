use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::util::is_ignored_dir;

const MAX_SCAN_DEPTH: usize = 10;

#[derive(Serialize, Clone, Debug)]
pub struct PackageScript {
    pub name: String,
    pub command: String,
    pub line: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct PackageInfo {
    pub dir: String,
    pub rel_dir: String,
    pub name: String,
    pub version: String,
    pub scripts: Vec<PackageScript>,
    pub package_manager: String,
    pub pm_source: String,
    pub is_root: bool,
}

fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

/// Locate each direct key of the top-level "scripts" object together with its 1-based line number.
pub fn find_script_lines(text: &str) -> Vec<(String, usize)> {
    let bytes = text.as_bytes();
    let mut out: Vec<(String, usize)> = Vec::new();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut depth = 0usize;
    let mut in_scripts = false;

    while i < bytes.len() {
        let c = bytes[i];
        if c == b'"' {
            let start = i;
            let start_line = line;
            let mut j = i + 1;
            while j < bytes.len() {
                if bytes[j] == b'\\' {
                    j += 2;
                    continue;
                }
                if bytes[j] == b'"' {
                    j += 1;
                    break;
                }
                j += 1;
            }
            j = j.min(bytes.len());
            let raw = &text[start..j];
            let decoded: String = serde_json::from_str::<String>(raw)
                .unwrap_or_else(|_| raw.trim_matches('"').to_string());
            line += raw.bytes().filter(|b| *b == b'\n').count();
            let next = skip_ws(bytes, j);
            let is_key = next < bytes.len() && bytes[next] == b':';
            if !in_scripts && depth == 1 && is_key && decoded == "scripts" {
                let after_colon = skip_ws(bytes, next + 1);
                if after_colon < bytes.len() && bytes[after_colon] == b'{' {
                    line += text[j..after_colon].bytes().filter(|b| *b == b'\n').count();
                    in_scripts = true;
                    i = after_colon;
                    continue;
                }
            } else if in_scripts && depth == 2 && is_key {
                out.push((decoded, start_line));
            }
            i = j;
            continue;
        }
        match c {
            b'{' | b'[' => depth += 1,
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                if in_scripts && depth < 2 {
                    in_scripts = false;
                }
            }
            _ => {}
        }
        if c == b'\n' {
            line += 1;
        }
        i += 1;
    }
    out
}

fn parse_pm_field(raw: &str) -> Option<String> {
    let name = raw.split('@').next().unwrap_or("").trim().to_ascii_lowercase();
    match name.as_str() {
        "npm" | "pnpm" | "yarn" | "bun" => Some(name),
        _ => None,
    }
}

fn read_pm_field(pkg_json: &Path) -> Option<String> {
    let text = fs::read_to_string(pkg_json).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let raw = value.get("packageManager")?.as_str()?;
    parse_pm_field(raw)
}

fn lockfile_pm(dir: &Path) -> Option<&'static str> {
    const ORDER: &[(&str, &str)] = &[
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
        ("bun.lock", "bun"),
        ("bun.lockb", "bun"),
        ("package-lock.json", "npm"),
    ];
    for (file, pm) in ORDER {
        if dir.join(file).is_file() {
            return Some(pm);
        }
    }
    None
}

/// Ancestor directories from `dir` up to and including `root`.
fn dirs_up_to_root(dir: &Path, root: &Path) -> Vec<PathBuf> {
    let mut list = Vec::new();
    let mut cur = Some(dir);
    while let Some(d) = cur {
        if !d.starts_with(root) {
            break;
        }
        list.push(d.to_path_buf());
        if d == root {
            break;
        }
        cur = d.parent();
    }
    list
}

pub fn detect_pm_for_dir(dir: &Path, root: &Path, own_pm_field: Option<&str>) -> (String, &'static str) {
    if let Some(pm) = own_pm_field.and_then(parse_pm_field) {
        return (pm, "packageManager");
    }
    let chain = dirs_up_to_root(dir, root);
    for d in chain.iter().skip(1) {
        if let Some(pm) = read_pm_field(&d.join("package.json")) {
            return (pm, "packageManager");
        }
    }
    for d in &chain {
        if let Some(pm) = lockfile_pm(d) {
            return (pm.to_string(), "lockfile");
        }
    }
    ("npm".to_string(), "default")
}

fn parse_package(root: &Path, rel_dir: &str, abs_dir: &Path) -> Option<PackageInfo> {
    let pkg_path = abs_dir.join("package.json");
    let text = fs::read_to_string(&pkg_path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let name = value
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(if rel_dir.is_empty() { "(root)" } else { rel_dir })
        .to_string();
    let version = value
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let line_map: HashMap<String, usize> = find_script_lines(&text).into_iter().collect();
    let mut scripts: Vec<PackageScript> = Vec::new();
    if let Some(obj) = value.get("scripts").and_then(|v| v.as_object()) {
        for (key, val) in obj {
            if let Some(cmd) = val.as_str() {
                scripts.push(PackageScript {
                    name: key.clone(),
                    command: cmd.to_string(),
                    line: *line_map.get(key).unwrap_or(&1),
                });
            }
        }
    }
    let own_pm = value.get("packageManager").and_then(|v| v.as_str());
    let (package_manager, pm_source) = detect_pm_for_dir(abs_dir, root, own_pm);
    Some(PackageInfo {
        dir: rel_dir.to_string(),
        rel_dir: rel_dir.to_string(),
        name,
        version,
        scripts,
        package_manager,
        pm_source: pm_source.to_string(),
        is_root: rel_dir.is_empty(),
    })
}

fn scan_dir(root: &Path, rel_dir: &str, depth: usize, out: &mut Vec<PackageInfo>) {
    let abs_dir = if rel_dir.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel_dir.replace('/', std::path::MAIN_SEPARATOR_STR))
    };
    if let Some(info) = parse_package(root, rel_dir, &abs_dir) {
        out.push(info);
    }
    if depth >= MAX_SCAN_DEPTH {
        return;
    }
    let Ok(read) = fs::read_dir(&abs_dir) else {
        return;
    };
    let mut subdirs: Vec<(String, String)> = Vec::new();
    for item in read.flatten() {
        let Ok(ft) = item.file_type() else { continue };
        if !ft.is_dir() {
            continue;
        }
        let name = item.file_name().to_string_lossy().to_string();
        if is_ignored_dir(&name) {
            continue;
        }
        let child_rel = if rel_dir.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel_dir, name)
        };
        subdirs.push((name, child_rel));
    }
    subdirs.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    for (_, child_rel) in subdirs {
        scan_dir(root, &child_rel, depth + 1, out);
    }
}

#[tauri::command]
pub async fn scan_packages(root: String) -> Result<Vec<PackageInfo>, String> {
    tokio::task::spawn_blocking(move || scan_packages_impl(&root))
        .await
        .map_err(|e| format!("scan_packages 任务失败: {}", e))?
}

fn scan_packages_impl(root: &str) -> Result<Vec<PackageInfo>, String> {
    let path = Path::new(root);
    if !path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let mut out: Vec<PackageInfo> = Vec::new();
    scan_dir(path, "", 0, &mut out);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_script_lines_in_definition_order() {
        let text = r#"{
  "name": "demo",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "nested": "echo \"a:b\""
  },
  "dependencies": {
    "x": "1.0.0"
  }
}"#;
        let lines = find_script_lines(text);
        assert_eq!(
            lines,
            vec![
                ("dev".to_string(), 4),
                ("build".to_string(), 5),
                ("nested".to_string(), 6),
            ]
        );
    }

    #[test]
    fn parses_package_manager_field() {
        assert_eq!(parse_pm_field("pnpm@9.12.0+sha512.abc"), Some("pnpm".to_string()));
        assert_eq!(parse_pm_field("yarn@4.5.0"), Some("yarn".to_string()));
        assert_eq!(parse_pm_field("bun@1.1.0"), Some("bun".to_string()));
        assert_eq!(parse_pm_field("deno@2"), None);
    }
}

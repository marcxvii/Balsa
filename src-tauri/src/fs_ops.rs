use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::util::{is_binary, normalize_rel, rel_to_abs};

const MAX_TEXT_FILE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_LISTED_FILES: usize = 50_000;

#[derive(Serialize, Clone, Debug)]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct ReadFileResult {
    pub path: String,
    pub content: String,
    pub mtime: u64,
    pub eol: String,
    pub size: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct WriteFileResult {
    pub path: String,
    pub mtime: u64,
}

fn mtime_millis(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn list_dir(root: String, rel: String) -> Result<Vec<DirEntryInfo>, String> {
    let rel = normalize_rel(&rel);
    let dir = rel_to_abs(&root, &rel);
    let read = fs::read_dir(&dir).map_err(|e| format!("无法读取目录 {}: {}", dir.display(), e))?;
    let mut entries: Vec<DirEntryInfo> = Vec::new();
    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if name == ".git" {
            continue;
        }
        let is_dir = item.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let path = if rel.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel, name)
        };
        entries.push(DirEntryInfo { name, path, is_dir });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
pub fn read_file(root: String, rel: String) -> Result<ReadFileResult, String> {
    let rel = normalize_rel(&rel);
    let abs = rel_to_abs(&root, &rel);
    let meta = fs::metadata(&abs).map_err(|e| format!("无法打开文件 {}: {}", rel, e))?;
    if meta.is_dir() {
        return Err(format!("{} 是目录，不是文件", rel));
    }
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err(format!(
            "{} 大小为 {:.1} MB，超过 10 MB 的文本预览上限",
            rel,
            meta.len() as f64 / 1024.0 / 1024.0
        ));
    }
    let bytes = fs::read(&abs).map_err(|e| format!("无法读取文件 {}: {}", rel, e))?;
    if is_binary(&bytes) {
        return Err(format!("{} 是二进制文件，无法作为文本预览", rel));
    }
    let content = String::from_utf8_lossy(&bytes).to_string();
    let eol = detect_eol(&content);
    Ok(ReadFileResult {
        path: rel,
        content: normalize_eol(&content),
        mtime: mtime_millis(&meta),
        eol: eol.to_string(),
        size: meta.len(),
    })
}

fn detect_eol(content: &str) -> &'static str {
    if content.contains("\r\n") {
        "crlf"
    } else {
        "lf"
    }
}

fn normalize_eol(content: &str) -> String {
    content.replace("\r\n", "\n").replace('\r', "\n")
}

fn apply_eol(content: &str, eol: Option<&str>) -> String {
    if eol == Some("crlf") {
        normalize_eol(content).replace('\n', "\r\n")
    } else {
        normalize_eol(content)
    }
}

#[tauri::command]
pub fn write_file(
    root: String,
    rel: String,
    content: String,
    eol: Option<String>,
) -> Result<WriteFileResult, String> {
    let rel = normalize_rel(&rel);
    let abs = rel_to_abs(&root, &rel);
    if let Some(parent) = abs.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建目录: {}", e))?;
        }
    }
    let bytes = apply_eol(&content, eol.as_deref());
    fs::write(&abs, bytes.as_bytes()).map_err(|e| format!("保存 {} 失败: {}", rel, e))?;
    let meta = fs::metadata(&abs).map_err(|e| format!("保存后无法读取文件信息: {}", e))?;
    Ok(WriteFileResult {
        path: rel,
        mtime: mtime_millis(&meta),
    })
}

/// Recursively collect project files (relative paths, forward slashes), skipping heavy/ignored dirs.
pub fn collect_files(root: &Path) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut stack: Vec<String> = vec![String::new()];
    while let Some(rel_dir) = stack.pop() {
        if out.len() >= MAX_LISTED_FILES {
            break;
        }
        let abs_dir = if rel_dir.is_empty() {
            root.to_path_buf()
        } else {
            root.join(rel_dir.replace('/', std::path::MAIN_SEPARATOR_STR))
        };
        let Ok(read) = fs::read_dir(&abs_dir) else {
            continue;
        };
        for item in read.flatten() {
            let Ok(ft) = item.file_type() else { continue };
            let name = item.file_name().to_string_lossy().to_string();
            let child_rel = if rel_dir.is_empty() {
                name.clone()
            } else {
                format!("{}/{}", rel_dir, name)
            };
            if ft.is_dir() {
                if crate::util::is_ignored_dir(&name) {
                    continue;
                }
                stack.push(child_rel);
            } else if ft.is_file() || ft.is_symlink() {
                if ft.is_symlink() {
                    // Skip symlinks entirely to avoid loops and escaping the project.
                    continue;
                }
                out.push(child_rel);
            }
        }
    }
    out.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    out
}

#[tauri::command]
pub fn list_files(root: String) -> Result<Vec<String>, String> {
    let path = Path::new(&root);
    if !path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    Ok(collect_files(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eol_roundtrip_preserves_crlf() {
        let original = "a\r\nb\r\n";
        let eol = detect_eol(original);
        assert_eq!(eol, "crlf");
        let normalized = normalize_eol(original);
        assert_eq!(normalized, "a\nb\n");
        assert_eq!(apply_eol(&normalized, Some(eol)), original);
        assert_eq!(apply_eol(&normalized, Some("lf")), "a\nb\n");
        assert_eq!(apply_eol(&normalized, None), "a\nb\n");
    }

    #[test]
    fn eol_detects_lf_and_normalizes_lone_cr() {
        assert_eq!(detect_eol("a\nb\n"), "lf");
        assert_eq!(normalize_eol("a\rb\r\nc"), "a\nb\nc");
    }
}

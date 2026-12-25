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
    pub bom: bool,
}

pub const CONFLICT_PREFIX: &str = "文件冲突：";
const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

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
pub async fn list_dir(root: String, rel: String) -> Result<Vec<DirEntryInfo>, String> {
    tokio::task::spawn_blocking(move || list_dir_impl(&root, &rel))
        .await
        .map_err(|e| format!("list_dir 任务失败: {}", e))?
}

fn list_dir_impl(root: &str, rel: &str) -> Result<Vec<DirEntryInfo>, String> {
    let rel = normalize_rel(rel);
    let dir = rel_to_abs(root, &rel);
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

fn sniff_utf16_or_32(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        return Some("UTF-32 LE");
    }
    if bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) {
        return Some("UTF-32 BE");
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Some("UTF-16 LE");
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Some("UTF-16 BE");
    }
    // BOM-less UTF-16: ASCII-heavy content leaves a NUL in every other byte.
    let sample = &bytes[..bytes.len().min(4096)];
    if sample.len() >= 4 {
        let pairs = sample.len() / 2;
        let mut even_zero = 0usize;
        let mut odd_zero = 0usize;
        for i in 0..pairs {
            if sample[i * 2] == 0 {
                even_zero += 1;
            }
            if sample[i * 2 + 1] == 0 {
                odd_zero += 1;
            }
        }
        let threshold = pairs * 3 / 10;
        if odd_zero > threshold && even_zero * 4 < odd_zero {
            return Some("UTF-16 LE");
        }
        if even_zero > threshold && odd_zero * 4 < even_zero {
            return Some("UTF-16 BE");
        }
    }
    None
}

#[tauri::command]
pub async fn read_file(root: String, rel: String) -> Result<ReadFileResult, String> {
    tokio::task::spawn_blocking(move || read_file_impl(&root, &rel))
        .await
        .map_err(|e| format!("read_file 任务失败: {}", e))?
}

fn read_file_impl(root: &str, rel: &str) -> Result<ReadFileResult, String> {
    let rel = normalize_rel(rel);
    let abs = rel_to_abs(root, &rel);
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
    if let Some(enc) = sniff_utf16_or_32(&bytes) {
        return Err(format!(
            "{} 不是 UTF-8 编码（检测到 {}），为避免写坏原文件，已禁止编辑和保存。请在 WebStorm 中打开处理。",
            rel, enc
        ));
    }
    let bom = bytes.starts_with(UTF8_BOM);
    let body = if bom { &bytes[UTF8_BOM.len()..] } else { &bytes[..] };
    let content = match std::str::from_utf8(body) {
        Ok(text) => text.to_string(),
        Err(_) => {
            if is_binary(body) {
                return Err(format!("{} 是二进制文件，无法作为文本预览", rel));
            }
            return Err(format!(
                "{} 不是 UTF-8 编码（可能是 GBK / ANSI 等），为避免写坏原文件，已禁止编辑和保存。请在 WebStorm 中打开处理。",
                rel
            ));
        }
    };
    let eol = detect_eol(&content);
    Ok(ReadFileResult {
        path: rel,
        content: normalize_eol(&content),
        mtime: mtime_millis(&meta),
        eol: eol.to_string(),
        size: meta.len(),
        bom,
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
pub async fn write_file(
    root: String,
    rel: String,
    content: String,
    eol: Option<String>,
    bom: Option<bool>,
    expected_mtime: Option<u64>,
) -> Result<WriteFileResult, String> {
    tokio::task::spawn_blocking(move || {
        write_file_impl(
            &root,
            &rel,
            &content,
            eol.as_deref(),
            bom.unwrap_or(false),
            expected_mtime,
        )
    })
    .await
    .map_err(|e| format!("write_file 任务失败: {}", e))?
}

fn write_file_impl(
    root: &str,
    rel: &str,
    content: &str,
    eol: Option<&str>,
    bom: bool,
    expected_mtime: Option<u64>,
) -> Result<WriteFileResult, String> {
    let rel = normalize_rel(rel);
    let abs = rel_to_abs(root, &rel);
    if let Some(expected) = expected_mtime {
        let current = fs::metadata(&abs).map(|m| mtime_millis(&m)).ok();
        if current != Some(expected) {
            return Err(format!(
                "{}{} 已在磁盘上被外部修改",
                CONFLICT_PREFIX, rel
            ));
        }
    }
    if let Some(parent) = abs.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建目录: {}", e))?;
        }
    }
    let text = apply_eol(content, eol);
    let mut bytes = Vec::with_capacity(text.len() + UTF8_BOM.len());
    if bom {
        bytes.extend_from_slice(UTF8_BOM);
    }
    bytes.extend_from_slice(text.as_bytes());
    fs::write(&abs, &bytes).map_err(|e| format!("保存 {} 失败: {}", rel, e))?;
    let meta = fs::metadata(&abs).map_err(|e| format!("保存后无法读取文件信息: {}", e))?;
    Ok(WriteFileResult {
        path: rel,
        mtime: mtime_millis(&meta),
    })
}

fn validate_rel(rel: &str) -> Result<String, String> {
    let rel = normalize_rel(rel);
    if rel.is_empty() {
        return Err("路径不能为空".to_string());
    }
    if rel == ".git" || rel.starts_with(".git/") {
        return Err("不允许操作 .git 目录".to_string());
    }
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.contains(':') {
            return Err(format!("非法路径: {}", rel));
        }
    }
    Ok(rel)
}

fn ensure_parent_dir(abs: &Path, rel: &str) -> Result<(), String> {
    match abs.parent() {
        Some(p) if p.is_dir() => Ok(()),
        _ => Err(format!("上级目录不存在: {}", rel)),
    }
}

#[tauri::command]
pub async fn create_file(root: String, rel: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || create_file_impl(&root, &rel))
        .await
        .map_err(|e| format!("create_file 任务失败: {}", e))?
}

fn create_file_impl(root: &str, rel: &str) -> Result<String, String> {
    let rel = validate_rel(rel)?;
    let abs = rel_to_abs(root, &rel);
    if fs::symlink_metadata(&abs).is_ok() {
        return Err(format!("{} 已存在", rel));
    }
    ensure_parent_dir(&abs, &rel)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&abs)
        .map_err(|e| format!("新建文件 {} 失败: {}", rel, e))?;
    Ok(rel)
}

#[tauri::command]
pub async fn create_dir(root: String, rel: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || create_dir_impl(&root, &rel))
        .await
        .map_err(|e| format!("create_dir 任务失败: {}", e))?
}

fn create_dir_impl(root: &str, rel: &str) -> Result<String, String> {
    let rel = validate_rel(rel)?;
    let abs = rel_to_abs(root, &rel);
    if fs::symlink_metadata(&abs).is_ok() {
        return Err(format!("{} 已存在", rel));
    }
    ensure_parent_dir(&abs, &rel)?;
    fs::create_dir(&abs).map_err(|e| format!("新建目录 {} 失败: {}", rel, e))?;
    Ok(rel)
}

#[tauri::command]
pub async fn rename_path(root: String, rel: String, new_rel: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || rename_path_impl(&root, &rel, &new_rel))
        .await
        .map_err(|e| format!("rename_path 任务失败: {}", e))?
}

fn rename_path_impl(root: &str, rel: &str, new_rel: &str) -> Result<String, String> {
    let rel = validate_rel(rel)?;
    let new_rel = validate_rel(new_rel)?;
    if rel == new_rel {
        return Ok(new_rel);
    }
    if new_rel.starts_with(&format!("{}/", rel)) {
        return Err("不能把目录移动到它自身内部".to_string());
    }
    let from = rel_to_abs(root, &rel);
    let to = rel_to_abs(root, &new_rel);
    fs::symlink_metadata(&from).map_err(|e| format!("无法访问 {}: {}", rel, e))?;
    let case_only = from
        .to_string_lossy()
        .to_lowercase()
        == to.to_string_lossy().to_lowercase();
    if !case_only && fs::symlink_metadata(&to).is_ok() {
        return Err(format!("目标 {} 已存在", new_rel));
    }
    ensure_parent_dir(&to, &new_rel)?;
    fs::rename(&from, &to).map_err(|e| format!("重命名 {} 失败: {}", rel, e))?;
    Ok(new_rel)
}

#[tauri::command]
pub async fn delete_path(root: String, rel: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || delete_path_impl(&root, &rel))
        .await
        .map_err(|e| format!("delete_path 任务失败: {}", e))?
}

fn copy_dir_recursive(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| format!("创建目录 {} 失败: {}", to.display(), e))?;
    let read = fs::read_dir(from).map_err(|e| format!("读取目录 {} 失败: {}", from.display(), e))?;
    for item in read.flatten() {
        let ft = item.file_type().map_err(|e| format!("读取文件类型失败: {}", e))?;
        if ft.is_symlink() {
            continue;
        }
        let src_child = item.path();
        let dst_child = to.join(item.file_name());
        if ft.is_dir() {
            copy_dir_recursive(&src_child, &dst_child)?;
        } else {
            fs::copy(&src_child, &dst_child)
                .map_err(|e| format!("复制 {} 失败: {}", src_child.display(), e))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn copy_path(root: String, src_rel: String, dest_rel: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || copy_path_impl(&root, &src_rel, &dest_rel))
        .await
        .map_err(|e| format!("copy_path 任务失败: {}", e))?
}

#[derive(Serialize, Clone, Debug)]
pub struct CopyAbsResult {
    pub path: String,
    pub is_dir: bool,
}

/// Copy a file or directory from an absolute path outside (or inside) the project into dest_rel.
#[tauri::command]
pub async fn copy_abs_path(root: String, src_abs: String, dest_rel: String) -> Result<CopyAbsResult, String> {
    tokio::task::spawn_blocking(move || copy_abs_path_impl(&root, &src_abs, &dest_rel))
        .await
        .map_err(|e| format!("copy_abs_path 任务失败: {}", e))?
}

fn copy_abs_path_impl(root: &str, src_abs: &str, dest_rel: &str) -> Result<CopyAbsResult, String> {
    let src = Path::new(src_abs);
    if !src.is_absolute() {
        return Err(format!("不是有效的绝对路径: {}", src_abs));
    }
    let dest_rel = validate_rel(dest_rel)?;
    let to = rel_to_abs(root, &dest_rel);
    let meta = fs::symlink_metadata(src).map_err(|e| format!("无法访问 {}: {}", src_abs, e))?;
    if to.exists() {
        return Err(format!("目标 {} 已存在", dest_rel));
    }
    let is_dir = meta.is_dir() && !meta.file_type().is_symlink();
    let src_canon = fs::canonicalize(src).map_err(|e| format!("无法访问 {}: {}", src_abs, e))?;
    let root_canon = fs::canonicalize(root).map_err(|e| format!("无法访问项目目录: {}", e))?;
    if is_dir && src_canon.starts_with(&root_canon) {
        let dest_abs = rel_to_abs(root, &dest_rel);
        // Compare canonicalized ancestor chain without requiring dest to exist yet.
        let parent = dest_abs.parent().unwrap_or(Path::new(root));
        let dest_canon = match fs::canonicalize(parent) {
            Ok(p) => p.join(dest_abs.file_name().unwrap_or_default()),
            Err(_) => dest_abs.clone(),
        };
        if dest_canon.starts_with(&src_canon) {
            return Err("不能把目录复制到它自身内部".to_string());
        }
    }
    ensure_parent_dir(&to, &dest_rel)?;
    if is_dir {
        copy_dir_recursive(src, &to)?;
    } else {
        fs::copy(src, &to).map_err(|e| format!("复制 {} 失败: {}", src_abs, e))?;
    }
    Ok(CopyAbsResult {
        path: dest_rel,
        is_dir,
    })
}

fn copy_path_impl(root: &str, src_rel: &str, dest_rel: &str) -> Result<String, String> {
    let src_rel = validate_rel(src_rel)?;
    let dest_rel = validate_rel(dest_rel)?;
    if src_rel == dest_rel {
        return Err("不能复制到自身".to_string());
    }
    if dest_rel.starts_with(&format!("{}/", src_rel)) {
        return Err("不能把目录复制到它自身内部".to_string());
    }
    let from = rel_to_abs(root, &src_rel);
    let to = rel_to_abs(root, &dest_rel);
    let meta = fs::symlink_metadata(&from).map_err(|e| format!("无法访问 {}: {}", src_rel, e))?;
    if fs::symlink_metadata(&to).is_ok() {
        return Err(format!("目标 {} 已存在", dest_rel));
    }
    ensure_parent_dir(&to, &dest_rel)?;
    if meta.is_dir() && !meta.file_type().is_symlink() {
        copy_dir_recursive(&from, &to)?;
    } else {
        fs::copy(&from, &to).map_err(|e| format!("复制 {} 失败: {}", src_rel, e))?;
    }
    Ok(dest_rel)
}

fn delete_path_impl(root: &str, rel: &str) -> Result<(), String> {
    let rel = validate_rel(rel)?;
    let abs = rel_to_abs(root, &rel);
    let meta = fs::symlink_metadata(&abs).map_err(|e| format!("无法访问 {}: {}", rel, e))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        fs::remove_file(&abs).map_err(|e| format!("删除 {} 失败: {}", rel, e))?;
    } else {
        fs::remove_dir_all(&abs).map_err(|e| format!("删除目录 {} 失败: {}", rel, e))?;
    }
    Ok(())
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
    out.sort_by_key(|a| a.to_lowercase());
    out
}

#[tauri::command]
pub async fn list_files(root: String) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || list_files_impl(&root))
        .await
        .map_err(|e| format!("list_files 任务失败: {}", e))?
}

fn list_files_impl(root: &str) -> Result<Vec<String>, String> {
    let path = Path::new(root);
    if !path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    Ok(collect_files(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "balsa-fs-{}-{}-{}-{}",
                name,
                std::process::id(),
                nanos,
                COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn root(&self) -> String {
            self.0.to_string_lossy().to_string()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn create_and_delete_file_and_dir() {
        let td = TempDir::new("create");
        let root = td.root();
        assert_eq!(create_file_impl(&root, "src/a.ts").unwrap_err(), "上级目录不存在: src/a.ts");
        assert_eq!(create_dir_impl(&root, "src").unwrap(), "src");
        assert_eq!(create_file_impl(&root, "src/a.ts").unwrap(), "src/a.ts");
        assert!(td.0.join("src").join("a.ts").is_file());
        assert!(create_file_impl(&root, "src/a.ts").is_err());
        assert!(create_dir_impl(&root, "src").is_err());

        fs::write(td.0.join("src").join("a.ts"), "hi").unwrap();
        delete_path_impl(&root, "src/a.ts").unwrap();
        assert!(!td.0.join("src").join("a.ts").exists());

        fs::write(td.0.join("src").join("b.ts"), "hi").unwrap();
        delete_path_impl(&root, "src").unwrap();
        assert!(!td.0.join("src").exists());
        assert!(delete_path_impl(&root, "src").is_err());
    }

    #[test]
    fn rename_file_and_dir() {
        let td = TempDir::new("rename");
        let root = td.root();
        fs::create_dir_all(td.0.join("src").join("sub")).unwrap();
        fs::write(td.0.join("src").join("sub").join("x.ts"), "1").unwrap();
        fs::write(td.0.join("src").join("y.ts"), "2").unwrap();

        assert_eq!(rename_path_impl(&root, "src/y.ts", "src/z.ts").unwrap(), "src/z.ts");
        assert!(td.0.join("src").join("z.ts").is_file());
        assert!(!td.0.join("src").join("y.ts").exists());

        assert_eq!(rename_path_impl(&root, "src", "app").unwrap(), "app");
        assert!(td.0.join("app").join("sub").join("x.ts").is_file());
        assert!(!td.0.join("src").exists());

        assert_eq!(rename_path_impl(&root, "app/z.ts", "app/z.ts").unwrap(), "app/z.ts");
    }

    #[test]
    fn rejects_existing_and_bad_paths() {
        let td = TempDir::new("reject");
        let root = td.root();
        fs::create_dir_all(td.0.join("dir").join("sub")).unwrap();
        fs::write(td.0.join("a.ts"), "a").unwrap();
        fs::write(td.0.join("b.ts"), "b").unwrap();

        assert!(rename_path_impl(&root, "a.ts", "b.ts").is_err());
        assert!(rename_path_impl(&root, "dir", "dir/sub/x").is_err());
        assert!(create_file_impl(&root, "../escape.ts").is_err());
        assert!(create_file_impl(&root, "dir/../../escape.ts").is_err());
        assert!(create_dir_impl(&root, ".git").is_err());
        assert!(delete_path_impl(&root, "").is_err());
        assert!(delete_path_impl(&root, ".git/config").is_err());
        assert!(create_file_impl(&root, "C:/escape.ts").is_err());
        assert!(!td.0.parent().unwrap().join("escape.ts").exists());
    }

    #[test]
    fn read_file_rejects_non_utf8() {
        let td = TempDir::new("encoding");
        let root = td.root();
        fs::write(td.0.join("ok.ts"), "const a = '你好';\r\n").unwrap();
        let ok = read_file_impl(&root, "ok.ts").unwrap();
        assert_eq!(ok.content, "const a = '你好';\n");
        assert_eq!(ok.eol, "crlf");
        assert!(!ok.bom);

        fs::write(td.0.join("gbk.txt"), [0xC4, 0xE3, 0xBA, 0xC3]).unwrap();
        let err = read_file_impl(&root, "gbk.txt").unwrap_err();
        assert!(err.contains("不是 UTF-8"), "{}", err);

        fs::write(td.0.join("le.txt"), [0xFF, 0xFE, b'a', 0, b'b', 0]).unwrap();
        let err = read_file_impl(&root, "le.txt").unwrap_err();
        assert!(err.contains("UTF-16 LE"), "{}", err);

        fs::write(td.0.join("le_nobom.txt"), [b'a', 0, b'b', 0, b'c', 0, b'd', 0]).unwrap();
        let err = read_file_impl(&root, "le_nobom.txt").unwrap_err();
        assert!(err.contains("UTF-16 LE"), "{}", err);

        fs::write(td.0.join("bin.dat"), [0x89, b'P', b'N', b'G', 0, 0, 0, 0]).unwrap();
        let err = read_file_impl(&root, "bin.dat").unwrap_err();
        assert!(err.contains("二进制"), "{}", err);
    }

    #[test]
    fn bom_is_detected_and_preserved_on_write() {
        let td = TempDir::new("bom");
        let root = td.root();
        let mut with_bom = UTF8_BOM.to_vec();
        with_bom.extend_from_slice("hello\n".as_bytes());
        fs::write(td.0.join("bom.txt"), &with_bom).unwrap();
        let read = read_file_impl(&root, "bom.txt").unwrap();
        assert!(read.bom);
        assert_eq!(read.content, "hello\n");

        write_file_impl(&root, "bom.txt", "hello2\n", Some("lf"), read.bom, None).unwrap();
        let raw = fs::read(td.0.join("bom.txt")).unwrap();
        assert!(raw.starts_with(UTF8_BOM));
        assert_eq!(&raw[UTF8_BOM.len()..], b"hello2\n");
        assert!(read_file_impl(&root, "bom.txt").unwrap().bom);

        write_file_impl(&root, "plain.txt", "plain\n", Some("lf"), false, None).unwrap();
        let raw_plain = fs::read(td.0.join("plain.txt")).unwrap();
        assert!(!raw_plain.starts_with(UTF8_BOM));
        assert_eq!(raw_plain, b"plain\n");
    }

    #[test]
    fn write_file_rejects_stale_mtime() {
        let td = TempDir::new("mtime");
        let root = td.root();
        fs::write(td.0.join("a.ts"), "original").unwrap();
        let read = read_file_impl(&root, "a.ts").unwrap();

        // Matching mtime succeeds and returns the new mtime.
        let saved = write_file_impl(&root, "a.ts", "mine", Some("lf"), false, Some(read.mtime)).unwrap();
        assert_eq!(fs::read_to_string(td.0.join("a.ts")).unwrap(), "mine");
        assert!(saved.mtime >= read.mtime);

        // External modification changes content/mtime; stale expected_mtime must fail.
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(td.0.join("a.ts"), "external-change").unwrap();
        let err = write_file_impl(&root, "a.ts", "overwrite", Some("lf"), false, Some(saved.mtime)).unwrap_err();
        assert!(err.starts_with(CONFLICT_PREFIX), "{}", err);
        assert_eq!(fs::read_to_string(td.0.join("a.ts")).unwrap(), "external-change");

        // None skips the check (explicit force save; normal saves reload from disk on conflict).
        write_file_impl(&root, "a.ts", "forced", Some("lf"), false, None).unwrap();
        assert_eq!(fs::read_to_string(td.0.join("a.ts")).unwrap(), "forced");

        // Missing file with expected_mtime is also a conflict.
        let err = write_file_impl(&root, "missing.ts", "x", Some("lf"), false, Some(123)).unwrap_err();
        assert!(err.starts_with(CONFLICT_PREFIX), "{}", err);
        assert!(!td.0.join("missing.ts").exists());
    }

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

    #[test]
    fn copy_file_and_dir_tree() {
        let td = TempDir::new("copy");
        let root = td.root();
        fs::create_dir_all(td.0.join("src").join("sub")).unwrap();
        fs::write(td.0.join("src").join("a.ts"), "a").unwrap();
        fs::write(td.0.join("src").join("sub").join("b.ts"), "b").unwrap();

        assert_eq!(copy_path_impl(&root, "src/a.ts", "src/a (copy).ts").unwrap(), "src/a (copy).ts");
        assert_eq!(fs::read_to_string(td.0.join("src").join("a (copy).ts")).unwrap(), "a");

        fs::create_dir(td.0.join("backup")).unwrap();
        assert_eq!(copy_path_impl(&root, "src", "backup/src").unwrap(), "backup/src");
        assert_eq!(fs::read_to_string(td.0.join("backup").join("src").join("sub").join("b.ts")).unwrap(), "b");

        assert!(copy_path_impl(&root, "src", "src/sub/inside").unwrap_err().contains("自身内部"));
        assert!(copy_path_impl(&root, "src", "src").is_err());
        assert!(copy_path_impl(&root, "src/a.ts", "backup/src/a.ts").is_err());
        assert!(copy_path_impl(&root, "missing.ts", "x.ts").is_err());
        assert!(copy_path_impl(&root, "src", ".git/x").is_err());
    }

    #[test]
    fn copy_abs_path_imports_external_file_and_dir() {
        let td = TempDir::new("copyabs");
        let root = td.root();
        let outside = td.0.parent().unwrap().join(format!("balsa-copyabs-ext-{}", std::process::id()));
        let _ = fs::remove_dir_all(&outside);
        fs::create_dir_all(outside.join("pkg").join("nested")).unwrap();
        fs::write(outside.join("ext.txt"), "external").unwrap();
        fs::write(outside.join("pkg").join("a.ts"), "a").unwrap();
        fs::write(outside.join("pkg").join("nested").join("b.ts"), "b").unwrap();

        assert_eq!(
            copy_abs_path_impl(&root, outside.join("ext.txt").to_str().unwrap(), "ext.txt").unwrap().path,
            "ext.txt"
        );
        assert_eq!(fs::read_to_string(td.0.join("ext.txt")).unwrap(), "external");

        let dir_res = copy_abs_path_impl(
            &root,
            outside.join("pkg").to_str().unwrap(),
            "imported/sub/pkg",
        );
        assert!(dir_res.is_err()); // parent directory missing must still fail cleanly
        fs::create_dir(td.0.join("imported")).unwrap();
        let dir_res = copy_abs_path_impl(&root, outside.join("pkg").to_str().unwrap(), "imported/pkg").unwrap();
        assert_eq!(dir_res.path, "imported/pkg");
        assert!(dir_res.is_dir);
        assert_eq!(fs::read_to_string(td.0.join("imported").join("pkg").join("nested").join("b.ts")).unwrap(), "b");

        assert!(copy_abs_path_impl(&root, outside.join("ext.txt").to_str().unwrap(), "ext.txt").is_err());
        assert!(copy_abs_path_impl(&root, "relative.txt", "r.txt").is_err());
        assert!(copy_abs_path_impl(&root, outside.join("missing").to_str().unwrap(), "imported/missing").is_err());
        // Copying an in-project directory into its own subdirectory is rejected.
        assert!(copy_abs_path_impl(&root, td.0.join("imported").join("pkg").to_str().unwrap(), "imported/pkg/inner").is_err());
        let _ = fs::remove_dir_all(&outside);
    }
}

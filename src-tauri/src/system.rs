use std::process::Command;

fn validate_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(rest) = lower.strip_prefix("https://") {
        rest
    } else if let Some(rest) = lower.strip_prefix("http://") {
        rest
    } else {
        return Err("仅支持打开 http/https 链接".into());
    };
    if rest.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("链接格式不正确".into());
    }
    Ok(trimmed)
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let url = validate_url(&url)?;
    open_url(url)
}

#[cfg(windows)]
fn open_url(url: &str) -> Result<(), String> {
    use std::ffi::c_void;
    use std::iter::once;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> *mut c_void;
    }

    let op: Vec<u16> = std::ffi::OsStr::new("open").encode_wide().chain(once(0)).collect();
    let file: Vec<u16> = std::ffi::OsStr::new(url).encode_wide().chain(once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if (result as isize) <= 32 {
        return Err(format!("无法打开外部链接（ShellExecute 返回 {}）", result as isize));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn open_url(url: &str) -> Result<(), String> {
    Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法打开外部链接: {e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_url(url: &str) -> Result<(), String> {
    Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法打开外部链接: {e}"))
}

#[cfg(windows)]
fn open_explorer_path(root: &str, rel: &str, is_dir: bool) -> Result<(), String> {
    let root_path = std::path::Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let root_canon = std::fs::canonicalize(root_path)
        .map(|p| crate::util::strip_verbatim_prefix(p).to_string_lossy().to_string())
        .map_err(|e| format!("无法定位项目目录 {}: {}", root, e))?;
    let normalized = crate::util::normalize_rel(rel);
    let target = crate::util::rel_to_abs(&root_canon, &normalized);
    if !target.exists() {
        return Err(format!("路径不存在: {}", target.display()));
    }
    let target_text = target.to_string_lossy().to_string();
    let dir = if is_dir || target.is_dir() {
        target_text.clone()
    } else {
        target.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| root_canon.clone())
    };
    let mut cmd = Command::new("explorer.exe");
    if target.is_dir() {
        cmd.arg(&target_text);
    } else {
        cmd.arg(format!("/select,{}", target_text));
    }
    cmd.current_dir(&dir);
    crate::util::hide_console(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("无法在资源管理器中打开: {e}"))
}

#[cfg(target_os = "macos")]
fn open_explorer_path(root: &str, rel: &str, is_dir: bool) -> Result<(), String> {
    let root_path = std::path::Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let target = crate::util::rel_to_abs(root, rel);
    if !target.exists() {
        return Err(format!("路径不存在: {}", target.display()));
    }
    let mut cmd = Command::new("open");
    if is_dir || target.is_dir() {
        cmd.arg(&target);
    } else {
        cmd.arg("-R").arg(&target);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("无法在文件管理器中打开: {e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_explorer_path(root: &str, rel: &str, is_dir: bool) -> Result<(), String> {
    let root_path = std::path::Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let target = crate::util::rel_to_abs(root, rel);
    if !target.exists() {
        return Err(format!("路径不存在: {}", target.display()));
    }
    let open_target = if is_dir || target.is_dir() {
        target
    } else {
        target.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| root_path.to_path_buf())
    };
    Command::new("xdg-open")
        .arg(open_target)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法在文件管理器中打开: {e}"))
}

#[tauri::command]
pub fn open_in_explorer(root: String, rel: String, is_dir: bool) -> Result<(), String> {
    open_explorer_path(&root, &rel, is_dir)
}

/// Build the DROPFILES payload for a CF_HDROP clipboard entry: a 20-byte header followed by
/// UTF-16 paths terminated by NUL, and an extra NUL after the last path.
#[cfg(windows)]
fn build_hdrop(paths: &[String]) -> Vec<u8> {
    const HEADER: usize = std::mem::size_of::<windows::Win32::UI::Shell::DROPFILES>();
    let wide: usize = paths
        .iter()
        .map(|p| p.encode_utf16().count() + 1)
        .sum::<usize>()
        + 1;
    let mut buf = vec![0u8; HEADER + wide * 2];
    let header = windows::Win32::UI::Shell::DROPFILES {
        pFiles: HEADER as u32,
        pt: windows::Win32::Foundation::POINT { x: 0, y: 0 },
        fNC: false.into(),
        fWide: true.into(),
    };
    unsafe {
        std::ptr::copy_nonoverlapping(
            &header as *const _ as *const u8,
            buf.as_mut_ptr(),
            HEADER,
        );
    }
    let mut unit = HEADER / 2;
    for p in paths {
        for code in p.encode_utf16() {
            let b = code.to_le_bytes();
            buf[unit * 2] = b[0];
            buf[unit * 2 + 1] = b[1];
            unit += 1;
        }
        unit += 1; // NUL terminator
    }
    buf
}

#[cfg(windows)]
fn copy_files_to_clipboard(paths: Vec<String>) -> Result<(), String> {
    use windows::Win32::Foundation::{HANDLE, GlobalFree};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GMEM_MOVEABLE, GMEM_ZEROINIT, GlobalAlloc, GlobalLock, GlobalUnlock,
    };
    use windows::Win32::System::Ole::CF_HDROP;

    if paths.is_empty() {
        return Err("没有可复制的文件".into());
    }
    let data = build_hdrop(&paths);
    let hmem = unsafe {
        let h = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, data.len())
            .map_err(|e| format!("分配剪贴板内存失败: {e}"))?;
        let ptr = GlobalLock(h);
        if ptr.is_null() {
            let _ = GlobalFree(Some(h));
            return Err("锁定剪贴板内存失败".into());
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr as *mut u8, data.len());
        let _ = GlobalUnlock(h);
        h
    };
    let result = unsafe {
        if let Err(e) = OpenClipboard(None) {
            let _ = GlobalFree(Some(hmem));
            return Err(format!("无法打开系统剪贴板: {e}"));
        }
        let r = (|| -> Result<(), String> {
            EmptyClipboard().map_err(|e| format!("清空系统剪贴板失败: {e}"))?;
            SetClipboardData(CF_HDROP.0 as u32, Some(HANDLE(hmem.0)))
                .map_err(|e| format!("写入系统剪贴板失败: {e}"))?;
            Ok(())
        })();
        let _ = CloseClipboard();
        if r.is_err() {
            let _ = GlobalFree(Some(hmem));
        }
        r
    };
    result
}

#[cfg(not(windows))]
fn copy_files_to_clipboard(_paths: Vec<String>) -> Result<(), String> {
    Err("当前系统不支持将文件写入剪贴板".into())
}

#[cfg(windows)]
fn read_files_from_clipboard() -> Result<Vec<String>, String> {
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows::Win32::System::Ole::CF_HDROP;
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    unsafe {
        if IsClipboardFormatAvailable(CF_HDROP.0 as u32).is_err() {
            return Ok(Vec::new());
        }
        OpenClipboard(None).map_err(|e| format!("无法打开系统剪贴板: {e}"))?;
        let result = (|| -> Result<Vec<String>, String> {
            let handle = GetClipboardData(CF_HDROP.0 as u32)
                .map_err(|e| format!("读取系统剪贴板失败: {e}"))?;
            let hdrop = HDROP(handle.0);
            let count = DragQueryFileW(hdrop, u32::MAX, None);
            if count == 0 {
                return Ok(Vec::new());
            }
            let mut out = Vec::with_capacity(count as usize);
            for i in 0..count {
                let len = DragQueryFileW(hdrop, i, None) as usize;
                if len == 0 {
                    continue;
                }
                let mut buf = vec![0u16; len + 1];
                let copied = DragQueryFileW(hdrop, i, Some(&mut buf));
                if copied == 0 {
                    continue;
                }
                out.push(String::from_utf16_lossy(&buf[..copied as usize]));
            }
            Ok(out)
        })();
        let _ = CloseClipboard();
        result
    }
}

#[cfg(not(windows))]
fn read_files_from_clipboard() -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

/// Read absolute paths of files/folders currently on the system clipboard (CF_HDROP).
#[tauri::command]
pub async fn read_clipboard_files() -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(read_files_from_clipboard)
        .await
        .map_err(|e| format!("read_clipboard_files 任务失败: {}", e))?
}

#[tauri::command]
pub fn copy_paths_to_clipboard(root: String, rels: Vec<String>) -> Result<(), String> {
    let mut abs_paths = Vec::with_capacity(rels.len());
    for rel in rels {
        let normalized = crate::util::normalize_rel(&rel);
        let abs = crate::util::rel_to_abs(&root, &normalized);
        if !abs.exists() {
            return Err(format!("路径不存在: {}", abs.display()));
        }
        abs_paths.push(abs.to_string_lossy().to_string());
    }
    copy_files_to_clipboard(abs_paths)
}

#[cfg(test)]
mod tests {
    use super::validate_url;

    #[cfg(windows)]
    #[test]
    fn hdrop_encodes_header_and_wide_paths() {
        use super::build_hdrop;
        let data = build_hdrop(&["C:\\a.txt".to_string(), "D:\\b c.txt".to_string()]);
        let header = std::mem::size_of::<windows::Win32::UI::Shell::DROPFILES>();
        assert_eq!(data.len() % 2, 0);
        assert!(data.len() > header);
        // fWide (offset 16 within the packed header) must be 1.
        assert_eq!(i32::from_le_bytes([data[16], data[17], data[18], data[19]]), 1);
        let wide: Vec<u16> = data[header..]
            .as_chunks::<2>()
            .0
            .iter()
            .copied()
            .map(u16::from_le_bytes)
            .collect();
        let text = String::from_utf16_lossy(&wide);
        let parts: Vec<&str> = text.trim_end_matches('\0').split('\0').collect();
        assert_eq!(parts, vec!["C:\\a.txt", "D:\\b c.txt"]);
    }

    #[test]
    fn accepts_http_urls() {
        assert_eq!(validate_url(" http://localhost:1420/ ").unwrap(), "http://localhost:1420/");
        assert!(validate_url("https://example.com/a?b=1#c").is_ok());
    }

    #[test]
    fn rejects_other_schemes_and_garbage() {
        assert!(validate_url("javascript:alert(1)").is_err());
        assert!(validate_url("file:///C:/Windows").is_err());
        assert!(validate_url("https://").is_err());
        assert!(validate_url("http://a b").is_err());
    }
}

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

#[cfg(test)]
mod tests {
    use super::validate_url;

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

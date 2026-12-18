#[cfg(not(windows))]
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

use serde::Serialize;

use crate::util::strip_verbatim_prefix;

pub const MENU_LABEL: &str = "通过 Balsa 打开";

#[derive(Serialize, Clone, Debug)]
pub struct ContextMenuStatus {
    pub supported: bool,
    pub enabled: bool,
    pub exe_path: String,
}

fn current_exe_string() -> String {
    std::env::current_exe()
        .map(|p| strip_verbatim_prefix(p).to_string_lossy().to_string())
        .unwrap_or_default()
}

#[cfg(windows)]
mod imp {
    use std::process::Command;

    use super::*;
    use crate::util::hide_console;

    const BASE: &str = r"HKCU\Software\Classes";
    const ENTRY_KEYS: [&str; 3] = [
        r"Directory\shell\Balsa",
        r"Directory\Background\shell\Balsa",
        r"*\shell\Balsa",
    ];

    fn reg(args: &[&str]) -> Result<String, String> {
        let mut cmd = Command::new("reg.exe");
        cmd.args(args);
        hide_console(&mut cmd);
        let out = cmd.output().map_err(|e| format!("调用 reg.exe 失败: {}", e))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if !out.status.success() {
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            return Err(detail);
        }
        Ok(stdout)
    }

    fn full_key(rel: &str) -> String {
        format!("{}\\{}", BASE, rel)
    }

    fn key_exists(rel: &str) -> bool {
        let key = full_key(rel);
        reg(&["query", &key]).is_ok()
    }

    fn command_entries(exe: &str) -> Vec<(String, String)> {
        let quoted = format!("\"{}\"", exe);
        vec![
            (full_key(ENTRY_KEYS[0]), format!("{} \"%1\"", quoted)),
            (full_key(ENTRY_KEYS[1]), format!("{} \"%V\"", quoted)),
            (full_key(ENTRY_KEYS[2]), format!("{} \"%1\"", quoted)),
        ]
    }

    fn set_value(key: &str, name: Option<&str>, value: &str) -> Result<(), String> {
        let mut args: Vec<&str> = vec!["add", key];
        match name {
            Some(n) => args.extend(["/v", n]),
            None => args.push("/ve"),
        }
        args.extend(["/t", "REG_SZ", "/d", value, "/f"]);
        reg(&args)
            .map(|_| ())
            .map_err(|e| format!("写入右键菜单注册表失败（{}）: {}", key, e))
    }

    pub fn status() -> ContextMenuStatus {
        let enabled = ENTRY_KEYS.iter().all(|k| key_exists(k));
        ContextMenuStatus {
            supported: true,
            enabled,
            exe_path: current_exe_string(),
        }
    }

    pub fn set(enabled: bool) -> Result<ContextMenuStatus, String> {
        let exe = current_exe_string();
        if enabled {
            if exe.is_empty() {
                return Err("无法获取 Balsa 可执行文件路径".to_string());
            }
            let icon = format!("\"{}\",0", exe);
            for (key, command) in command_entries(&exe) {
                set_value(&key, None, MENU_LABEL)?;
                set_value(&key, Some("Icon"), &icon)?;
                let cmd_key = format!("{}\\command", key);
                set_value(&cmd_key, None, &command)?;
            }
        } else {
            for rel in ENTRY_KEYS {
                if !key_exists(rel) {
                    continue;
                }
                let key = full_key(rel);
                reg(&["delete", &key, "/f"])
                    .map_err(|e| format!("移除右键菜单注册表项失败（{}）: {}", key, e))?;
            }
        }
        Ok(status())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn status() -> ContextMenuStatus {
        ContextMenuStatus {
            supported: false,
            enabled: false,
            exe_path: String::new(),
        }
    }

    pub fn set(_enabled: bool) -> Result<ContextMenuStatus, String> {
        Err("仅 Windows 支持资源管理器右键菜单".to_string())
    }
}

#[tauri::command]
pub fn context_menu_status() -> ContextMenuStatus {
    imp::status()
}

#[tauri::command]
pub fn set_context_menu(enabled: bool) -> Result<ContextMenuStatus, String> {
    imp::set(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_menu_roundtrip() {
        if std::env::var_os("BALSA_TEST_REGISTRY").is_none() {
            return;
        }
        let before = context_menu_status();
        assert!(before.supported);
        let on = set_context_menu(true).expect("enable context menu");
        assert!(on.enabled);
        let tested = context_menu_status();
        assert!(tested.enabled);
        let off = set_context_menu(false).expect("disable context menu");
        assert!(!off.enabled);
        if before.enabled {
            let _ = set_context_menu(true);
        }
    }

    #[test]
    fn label_is_chinese() {
        assert_eq!(MENU_LABEL, "通过 Balsa 打开");
        let _ = current_exe_string().len();
    }
}

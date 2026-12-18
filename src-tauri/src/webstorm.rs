use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

use crate::util::hide_console;

#[derive(Serialize, Clone, Debug)]
pub struct WebStormResult {
    pub opened: bool,
    pub method: Option<String>,
    pub message: String,
}

fn find_in_path(program: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("where.exe");
        c.arg(program);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = Command::new("which");
        c.arg(program);
        c
    };
    hide_console(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .map(PathBuf::from)
}

fn scan_sibling_dirs(base: &Path, prefix: &str, suffix: &[&str]) -> Option<PathBuf> {
    let read = std::fs::read_dir(base).ok()?;
    let mut dirs: Vec<PathBuf> = read
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .map(|n| {
                    n.to_string_lossy()
                        .to_ascii_lowercase()
                        .starts_with(&prefix.to_ascii_lowercase())
                })
                .unwrap_or(false)
        })
        .collect();
    dirs.sort();
    dirs.reverse();
    for dir in dirs {
        let mut candidate = dir;
        for part in suffix {
            candidate = candidate.join(part);
        }
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(windows)]
fn find_webstorm_windows() -> Option<PathBuf> {
    if let Some(p) = find_in_path("webstorm64.exe") {
        return Some(p);
    }
    if let Some(p) = find_in_path("webstorm.exe") {
        return Some(p);
    }
    if let Some(p) = find_in_path("webstorm.cmd") {
        return Some(p);
    }
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let program_files = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let program_files_x86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from);

    // Toolbox shell scripts.
    if let Some(local) = &local {
        let scripts = local.join("JetBrains").join("Toolbox").join("scripts");
        for name in ["webstorm64.exe", "webstorm.cmd", "webstorm.bat", "webstorm.exe"] {
            let p = scripts.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    // Classic installs: C:\Program Files\JetBrains\WebStorm <version>\bin\webstorm64.exe
    for base in [program_files.as_ref(), program_files_x86.as_ref()]
        .into_iter()
        .flatten()
    {
        if let Some(p) = scan_sibling_dirs(
            &base.join("JetBrains"),
            "WebStorm",
            &["bin", "webstorm64.exe"],
        ) {
            return Some(p);
        }
    }

    // Newer Toolbox / standalone installs under %LOCALAPPDATA%\Programs.
    if let Some(local) = &local {
        if let Some(p) = scan_sibling_dirs(
            &local.join("Programs"),
            "WebStorm",
            &["bin", "webstorm64.exe"],
        ) {
            return Some(p);
        }
        // Toolbox apps: apps\WebStorm\ch-0\<build>\bin\webstorm64.exe
        let apps = local.join("JetBrains").join("Toolbox").join("apps");
        if let Ok(read_apps) = std::fs::read_dir(&apps) {
            for app in read_apps.flatten() {
                let is_webstorm = app
                    .file_name()
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .starts_with("webstorm");
                if !is_webstorm {
                    continue;
                }
                if let Ok(channels) = std::fs::read_dir(app.path()) {
                    for ch in channels.flatten() {
                        if let Some(p) =
                            scan_sibling_dirs(&ch.path(), "", &["bin", "webstorm64.exe"])
                        {
                            return Some(p);
                        }
                        // The channel dir itself may directly contain build directories.
                        if let Ok(builds) = std::fs::read_dir(ch.path()) {
                            for b in builds.flatten() {
                                let cand = b.path().join("bin").join("webstorm64.exe");
                                if cand.is_file() {
                                    return Some(cand);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn find_webstorm_macos() -> Option<PathBuf> {
    if let Some(p) = find_in_path("webstorm") {
        return Some(p);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if let Some(home) = &home {
        let script = home
            .join("Library")
            .join("Application Support")
            .join("JetBrains")
            .join("Toolbox")
            .join("scripts")
            .join("webstorm");
        if script.is_file() {
            return Some(script);
        }
    }
    for app in ["/Applications/WebStorm.app", "/Applications/WebStorm EAP.app"] {
        if Path::new(app).is_dir() {
            return Some(PathBuf::from(app));
        }
    }
    if let Some(home) = &home {
        let app = home.join("Applications").join("WebStorm.app");
        if app.is_dir() {
            return Some(app);
        }
    }
    None
}

#[cfg(all(unix, not(target_os = "macos")))]
fn find_webstorm_linux() -> Option<PathBuf> {
    find_in_path("webstorm")
}

fn launch(candidate: &Path, project: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if candidate.extension().and_then(|e| e.to_str()) == Some("app")
            || candidate.to_string_lossy().ends_with(".app")
        {
            let status = Command::new("open")
                .arg("-na")
                .arg(candidate)
                .arg("--args")
                .arg(project)
                .status()
                .map_err(|e| format!("启动 WebStorm 失败: {}", e))?;
            if !status.success() {
                return Err("open 命令未能启动 WebStorm".to_string());
            }
            return Ok(());
        }
    }
    let mut cmd = Command::new(candidate);
    cmd.arg(project);
    hide_console(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("启动 WebStorm 失败: {}", e))
}

#[tauri::command]
pub fn open_in_webstorm(root: String) -> WebStormResult {
    let project = root.clone();
    #[cfg(windows)]
    let candidate = find_webstorm_windows();
    #[cfg(target_os = "macos")]
    let candidate = find_webstorm_macos();
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidate = find_webstorm_linux();

    match candidate {
        Some(path) => match launch(&path, &project) {
            Ok(()) => WebStormResult {
                opened: true,
                method: Some(path.to_string_lossy().to_string()),
                message: format!("已在 WebStorm 中打开项目（{}）", path.display()),
            },
            Err(e) => WebStormResult {
                opened: false,
                method: Some(path.to_string_lossy().to_string()),
                message: e,
            },
        },
        None => WebStormResult {
            opened: false,
            method: None,
            message: "未检测到本机 WebStorm，已复制项目路径，可手动在 WebStorm 中打开".to_string(),
        },
    }
}

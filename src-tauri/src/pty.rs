use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use crate::state::AppState;
use crate::util::hide_console;

const FRAME_DATA: u8 = 0;
const FRAME_EXIT: u8 = 1;
const MAX_FRAME_BYTES: usize = 48 * 1024;
const FLUSH_INTERVAL_MS: u64 = 12;

pub struct PtySession {
    pub master: Box<dyn MasterPty + Send>,
    pub writer: Box<dyn Write + Send>,
    pub child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    pub pid: Option<u32>,
    pub exited: Arc<AtomicBool>,
}

#[derive(Serialize, Clone, Debug)]
pub struct PtyInfo {
    pub id: String,
    pub shell: String,
    pub shell_label: String,
    pub pid: Option<u32>,
}

#[derive(Serialize, Clone, Debug)]
pub struct ShellInfo {
    pub id: String,
    pub label: String,
    pub path: String,
}

fn find_in_path(program: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = StdCommand::new("where.exe");
        c.arg(program);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = StdCommand::new("which");
        c.arg(program);
        c
    };
    hide_console(&mut cmd);
    cmd.stdin(Stdio::null());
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

#[cfg(windows)]
fn detect_git_bash() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(git) = find_in_path("git.exe") {
        if let Some(root) = git.parent().and_then(|p| p.parent()) {
            candidates.push(root.join("bin").join("bash.exe"));
            candidates.push(root.join("usr").join("bin").join("bash.exe"));
        }
    }
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        candidates.push(PathBuf::from(pf).join("Git").join("bin").join("bash.exe"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("Programs")
                .join("Git")
                .join("bin")
                .join("bash.exe"),
        );
    }
    candidates.into_iter().find(|p| p.is_file())
}

pub fn detect_shells() -> Vec<ShellInfo> {
    let mut shells: Vec<ShellInfo> = Vec::new();
    #[cfg(windows)]
    {
        if let Some(p) = find_in_path("pwsh.exe") {
            shells.push(ShellInfo {
                id: "pwsh".to_string(),
                label: "PowerShell 7 (pwsh)".to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
        if let Some(p) = find_in_path("powershell.exe") {
            shells.push(ShellInfo {
                id: "powershell".to_string(),
                label: "Windows PowerShell".to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
        if let Some(p) = detect_git_bash() {
            shells.push(ShellInfo {
                id: "gitbash".to_string(),
                label: "Git Bash".to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
        let cmd_path = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string());
        shells.push(ShellInfo {
            id: "cmd".to_string(),
            label: "Command Prompt".to_string(),
            path: cmd_path,
        });
    }
    #[cfg(not(windows))]
    {
        let mut seen: Vec<String> = Vec::new();
        let mut push_shell = |path: PathBuf, label: &str| {
            let s = path.to_string_lossy().to_string();
            if !s.is_empty() && !seen.contains(&s) && Path::new(&s).exists() {
                seen.push(s.clone());
                let id = Path::new(&s)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "shell".to_string());
                shells.push(ShellInfo {
                    id,
                    label: label.to_string(),
                    path: s,
                });
            }
        };
        if let Ok(shell) = std::env::var("SHELL") {
            push_shell(PathBuf::from(&shell), &shell);
        }
        #[cfg(target_os = "macos")]
        {
            push_shell(PathBuf::from("/bin/zsh"), "zsh");
            push_shell(PathBuf::from("/bin/bash"), "bash");
        }
        #[cfg(not(target_os = "macos"))]
        {
            push_shell(PathBuf::from("/bin/bash"), "bash");
            push_shell(PathBuf::from("/bin/sh"), "sh");
        }
    }
    shells
}

#[tauri::command]
pub async fn pty_list_shells() -> Vec<ShellInfo> {
    tokio::task::spawn_blocking(detect_shells)
        .await
        .unwrap_or_default()
}

fn send_frame(channel: &Channel<InvokeResponseBody>, tag: u8, payload: &[u8]) {
    let mut frame = Vec::with_capacity(payload.len() + 1);
    frame.push(tag);
    frame.extend_from_slice(payload);
    let _ = channel.send(InvokeResponseBody::Raw(frame));
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn pty_create(
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    shell: Option<String>,
    on_event: Channel<InvokeResponseBody>,
    state: State<'_, AppState>,
) -> Result<PtyInfo, String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || {
        pty_create_impl(id, cwd, cols, rows, shell, on_event, pty)
    })
    .await
    .map_err(|e| format!("pty_create 任务失败: {}", e))?
}

fn pty_create_impl(
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    shell: Option<String>,
    on_event: Channel<InvokeResponseBody>,
    pty: Arc<Mutex<HashMap<String, PtySession>>>,
) -> Result<PtyInfo, String> {
    let shells = detect_shells();
    let chosen: Option<(ShellInfo, String)> = match shell.as_deref() {
        Some(requested) if !requested.is_empty() => {
            if let Some(found) = shells.iter().find(|s| s.path == requested || s.id == requested) {
                Some((found.clone(), requested.to_string()))
            } else {
                let label = Path::new(requested)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| requested.to_string());
                Some((
                    ShellInfo {
                        id: "custom".to_string(),
                        label: label.clone(),
                        path: requested.to_string(),
                    },
                    requested.to_string(),
                ))
            }
        }
        _ => shells.first().map(|s| (s.clone(), s.path.clone())),
    };
    let Some((info, shell_path)) = chosen else {
        return Err("未检测到可用的 Shell".to_string());
    };

    let work_dir = if cwd.is_empty() { ".".to_string() } else { cwd };
    if !Path::new(&work_dir).is_dir() {
        return Err(format!("终端工作目录不存在: {}", work_dir));
    }

    let cols = cols.max(20);
    let rows = rows.max(5);
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("创建 PTY 失败: {}", e))?;

    let mut cmd = CommandBuilder::new(&shell_path);
    let lower = shell_path.to_ascii_lowercase();
    if lower.ends_with("bash.exe") || lower.ends_with("/bash") || lower.ends_with("/zsh") {
        cmd.args(["--login", "-i"]);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
    } else if lower.contains("pwsh") || lower.contains("powershell") {
        cmd.args(["-NoLogo"]);
        cmd.env("TERM_PROGRAM", "Balsa");
    } else if lower.contains("cmd.exe") {
        cmd.env("TERM_PROGRAM", "Balsa");
    }
    cmd.cwd(&work_dir);

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("启动终端进程失败（{}）: {}", shell_path, e))?;
    drop(pair.slave);

    let pid = child.process_id();
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("无法读取终端输出: {}", e))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("无法写入终端输入: {}", e))?;

    let exited = Arc::new(AtomicBool::new(false));
    let exited_reader = exited.clone();
    let child_shared: Arc<Mutex<Box<dyn Child + Send + Sync>>> = Arc::new(Mutex::new(child));
    let child_wait = child_shared.clone();

    let session = PtySession {
        master: pair.master,
        writer,
        child: child_shared,
        pid,
        exited: exited.clone(),
    };

    {
        let mut map = pty.lock().map_err(|_| "终端会话状态异常".to_string())?;
        if let Some(old) = map.remove(&id) {
            kill_session(old);
        }
        map.insert(id.clone(), session);
    }

    // Reader: drain PTY into a shared buffer.
    let buf: Arc<(Mutex<(Vec<u8>, bool)>, Condvar)> =
        Arc::new((Mutex::new((Vec::new(), false)), Condvar::new()));
    let buf_reader = buf.clone();
    let reader_name = format!("balsa-pty-read-{}", id);
    thread::Builder::new()
        .name(reader_name)
        .spawn(move || {
            let mut chunk = [0u8; 8192];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let (lock, cv) = &*buf_reader;
                        let mut guard = lock.lock().unwrap();
                        guard.0.extend_from_slice(&chunk[..n]);
                        let big = guard.0.len() >= MAX_FRAME_BYTES;
                        drop(guard);
                        if big {
                            cv.notify_one();
                        }
                    }
                }
            }
            let (lock, cv) = &*buf_reader;
            let mut guard = lock.lock().unwrap();
            guard.1 = true;
            drop(guard);
            cv.notify_one();
        })
        .map_err(|e| format!("无法启动终端读取线程: {}", e))?;

    // Flusher: batch raw bytes and send them through the IPC Channel every ~12ms.
    let flusher_name = format!("balsa-pty-flush-{}", id);
    thread::Builder::new()
        .name(flusher_name)
        .spawn(move || {
            let (lock, cv) = &*buf;
            loop {
                let drained: Vec<u8>;
                let done: bool;
                {
                    let mut guard = lock.lock().unwrap();
                    if guard.0.is_empty() && !guard.1 {
                        let (g, _) = cv.wait_timeout(guard, Duration::from_millis(FLUSH_INTERVAL_MS)).unwrap();
                        guard = g;
                    }
                    drained = std::mem::take(&mut guard.0);
                    done = guard.1;
                }
                for part in drained.chunks(MAX_FRAME_BYTES) {
                    send_frame(&on_event, FRAME_DATA, part);
                }
                if done {
                    exited_reader.store(true, Ordering::SeqCst);
                    let mut code: Option<u32> = None;
                    for _ in 0..80 {
                        let status = child_wait
                            .lock()
                            .ok()
                            .and_then(|mut c| c.try_wait().ok())
                            .flatten();
                        if let Some(st) = status {
                            code = Some(st.exit_code());
                            break;
                        }
                        thread::sleep(Duration::from_millis(25));
                    }
                    match code {
                        Some(c) => send_frame(&on_event, FRAME_EXIT, &c.to_le_bytes()),
                        None => send_frame(&on_event, FRAME_EXIT, &[]),
                    }
                    break;
                }
            }
        })
        .map_err(|e| format!("无法启动终端输出线程: {}", e))?;

    Ok(PtyInfo {
        id,
        shell: shell_path,
        shell_label: info.label,
        pid,
    })
}

#[tauri::command]
pub fn pty_write(id: String, data: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut map = state.pty.lock().map_err(|_| "终端会话状态异常".to_string())?;
    let Some(session) = map.get_mut(&id) else {
        return Err("终端会话不存在或已关闭".to_string());
    };
    if session.exited.load(Ordering::SeqCst) {
        return Err("终端进程已退出".to_string());
    }
    session
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| session.writer.flush())
        .map_err(|e| format!("写入终端失败: {}", e))
}

#[tauri::command]
pub fn pty_resize(
    id: String,
    cols: u16,
    rows: u16,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let map = state.pty.lock().map_err(|_| "终端会话状态异常".to_string())?;
    let Some(session) = map.get(&id) else {
        return Ok(());
    };
    session
        .master
        .resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("调整终端大小失败: {}", e))
}

fn kill_tree_by_pid(pid: u32) {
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

fn kill_session(session: PtySession) {
    session.exited.store(true, Ordering::SeqCst);
    if let Some(pid) = session.pid {
        kill_tree_by_pid(pid);
    }
    if let Ok(mut child) = session.child.lock() {
        let _ = child.kill();
    }
    // Dropping the session closes the PTY master, which ends the reader/flusher threads.
    drop(session);
}

#[tauri::command]
pub async fn pty_kill(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pty = state.pty.clone();
    tokio::task::spawn_blocking(move || {
        let session = {
            let mut map = pty.lock().map_err(|_| "终端会话状态异常".to_string())?;
            map.remove(&id)
        };
        if let Some(session) = session {
            kill_session(session);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("pty_kill 任务失败: {}", e))?
}

pub fn kill_all(state: &AppState) {
    let sessions: Vec<PtySession> = {
        match state.pty.lock() {
            Ok(mut map) => map.drain().map(|(_, s)| s).collect(),
            Err(_) => Vec::new(),
        }
    };
    for session in sessions {
        kill_session(session);
    }
}

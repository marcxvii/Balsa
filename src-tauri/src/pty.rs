use std::collections::{HashMap, VecDeque};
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
const READER_BUFFER_LIMIT: usize = 512 * 1024;
const FRONTEND_CREDIT_LIMIT: usize = 512 * 1024;

#[derive(Default)]
struct OutputState {
    buf: VecDeque<u8>,
    eof: bool,
    closed: bool,
    in_flight: usize,
}

enum FlushStep {
    Data(Vec<u8>),
    Done,
    Closed,
}

struct OutputChannel {
    state: Mutex<OutputState>,
    cv: Condvar,
    reader_limit: usize,
    credit_limit: usize,
}

impl OutputChannel {
    fn new(reader_limit: usize, credit_limit: usize) -> Self {
        Self {
            state: Mutex::new(OutputState::default()),
            cv: Condvar::new(),
            reader_limit: reader_limit.max(1),
            credit_limit: credit_limit.max(1),
        }
    }

    // Blocks the PTY reader thread once the queue is full, applying backpressure to the child.
    fn push(&self, data: &[u8]) -> bool {
        let mut guard = self.state.lock().unwrap();
        while !guard.closed
            && !data.is_empty()
            && !guard.buf.is_empty()
            && guard.buf.len() + data.len() > self.reader_limit
        {
            guard = self.cv.wait(guard).unwrap();
        }
        if guard.closed {
            return false;
        }
        guard.buf.extend(data);
        if guard.buf.len() >= MAX_FRAME_BYTES {
            self.cv.notify_all();
        }
        true
    }

    fn finish(&self) {
        let mut guard = self.state.lock().unwrap();
        guard.eof = true;
        self.cv.notify_all();
    }

    fn close(&self) {
        let mut guard = self.state.lock().unwrap();
        guard.closed = true;
        self.cv.notify_all();
    }

    fn ack(&self, bytes: usize) {
        let mut guard = self.state.lock().unwrap();
        guard.in_flight = guard.in_flight.saturating_sub(bytes);
        self.cv.notify_all();
    }

    fn next_batch(&self) -> FlushStep {
        let mut guard = self.state.lock().unwrap();
        loop {
            if guard.closed {
                return FlushStep::Closed;
            }
            if guard.eof && guard.buf.is_empty() {
                return FlushStep::Done;
            }
            let credit = self.credit_limit.saturating_sub(guard.in_flight);
            if !guard.buf.is_empty() && credit > 0 {
                let n = guard.buf.len().min(MAX_FRAME_BYTES).min(credit);
                let batch: Vec<u8> = guard.buf.drain(..n).collect();
                guard.in_flight += n;
                self.cv.notify_all();
                return FlushStep::Data(batch);
            }
            if guard.buf.is_empty() && !guard.eof {
                let (next, _) = self
                    .cv
                    .wait_timeout(guard, Duration::from_millis(FLUSH_INTERVAL_MS))
                    .unwrap();
                guard = next;
            } else {
                guard = self.cv.wait(guard).unwrap();
            }
        }
    }
}

#[cfg(windows)]
struct JobHandle(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for JobHandle {}

#[cfg(windows)]
unsafe impl Sync for JobHandle {}

#[cfg(windows)]
impl Drop for JobHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
fn create_job_for_pid(pid: Option<u32>) -> Option<JobHandle> {
    use core::ffi::c_void;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };
    unsafe {
        let raw_job = match CreateJobObjectW(None, PCWSTR::null()) {
            Ok(handle) => handle,
            Err(e) => {
                eprintln!("[balsa] CreateJobObjectW failed: {}", e);
                return None;
            }
        };
        let job = JobHandle(raw_job);
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let set_result = SetInformationJobObject(
            job.0,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if let Err(e) = set_result {
            eprintln!("[balsa] SetInformationJobObject failed: {}", e);
            return None;
        }
        let Some(pid) = pid else {
            return Some(job);
        };
        match OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid) {
            Ok(process) => {
                let assign_result = AssignProcessToJobObject(job.0, process);
                let _ = CloseHandle(process);
                if let Err(e) = assign_result {
                    eprintln!("[balsa] AssignProcessToJobObject failed: {}", e);
                }
                Some(job)
            }
            Err(e) => {
                eprintln!("[balsa] OpenProcess for job assignment failed: {}", e);
                Some(job)
            }
        }
    }
}

pub struct PtySession {
    pub owner: String,
    pub master: Box<dyn MasterPty + Send>,
    pub writer: Box<dyn Write + Send>,
    pub child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    pub pid: Option<u32>,
    pub exited: Arc<AtomicBool>,
    output: Arc<OutputChannel>,
    #[cfg(windows)]
    _job: Option<JobHandle>,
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
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<PtyInfo, String> {
    let pty = state.pty.clone();
    let owner = window.label().to_string();
    tokio::task::spawn_blocking(move || {
        pty_create_impl(id, cwd, cols, rows, shell, owner, on_event, pty)
    })
    .await
    .map_err(|e| format!("pty_create 任务失败: {}", e))?
}

#[allow(clippy::too_many_arguments)]
fn pty_create_impl(
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    shell: Option<String>,
    owner: String,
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
    let output = Arc::new(OutputChannel::new(READER_BUFFER_LIMIT, FRONTEND_CREDIT_LIMIT));
    #[cfg(windows)]
    let job = create_job_for_pid(pid);

    let session = PtySession {
        owner,
        master: pair.master,
        writer,
        child: child_shared,
        pid,
        exited: exited.clone(),
        output: output.clone(),
        #[cfg(windows)]
        _job: job,
    };

    {
        let mut map = pty.lock().map_err(|_| "终端会话状态异常".to_string())?;
        if let Some(old) = map.remove(&id) {
            kill_session(old);
        }
        map.insert(id.clone(), session);
    }

    // Reader: drain PTY into the bounded output channel; blocks when the queue is full.
    let output_reader = output.clone();
    let reader_name = format!("balsa-pty-read-{}", id);
    thread::Builder::new()
        .name(reader_name)
        .spawn(move || {
            let mut chunk = [0u8; 8192];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if !output_reader.push(&chunk[..n]) {
                            break;
                        }
                    }
                }
            }
            output_reader.finish();
        })
        .map_err(|e| format!("无法启动终端读取线程: {}", e))?;

    // Flusher: batch raw bytes and send them through the IPC Channel every ~12ms,
    // gated by frontend write acknowledgements.
    let flusher_name = format!("balsa-pty-flush-{}", id);
    thread::Builder::new()
        .name(flusher_name)
        .spawn(move || loop {
            match output.next_batch() {
                FlushStep::Closed => break,
                FlushStep::Data(part) => send_frame(&on_event, FRAME_DATA, &part),
                FlushStep::Done => {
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

#[tauri::command]
pub fn pty_ack(id: String, bytes: usize, state: State<'_, AppState>) -> Result<(), String> {
    let output = {
        let map = state.pty.lock().map_err(|_| "终端会话状态异常".to_string())?;
        map.get(&id).map(|session| session.output.clone())
    };
    if let Some(output) = output {
        output.ack(bytes);
    }
    Ok(())
}

fn kill_session(session: PtySession) {
    session.exited.store(true, Ordering::SeqCst);
    session.output.close();
    if let Some(pid) = session.pid {
        kill_tree_by_pid(pid);
    }
    if let Ok(mut child) = session.child.lock() {
        let _ = child.kill();
    }
    // Dropping the session closes the PTY master and the Job Object handle, which
    // terminates any remaining processes in the job via KILL_ON_JOB_CLOSE.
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

pub fn kill_owner(state: &AppState, owner: &str) {
    let sessions: Vec<PtySession> = {
        match state.pty.lock() {
            Ok(mut map) => {
                let ids: Vec<String> = map
                    .iter()
                    .filter(|(_, session)| session.owner == owner)
                    .map(|(id, _)| id.clone())
                    .collect();
                ids.into_iter().filter_map(|id| map.remove(&id)).collect()
            }
            Err(_) => Vec::new(),
        }
    };
    for session in sessions {
        kill_session(session);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn output_channel_blocks_reader_when_buffer_full() {
        let ch = Arc::new(OutputChannel::new(32, 1024));
        assert!(ch.push(&[1u8; 24]));
        let (tx, rx) = mpsc::channel();
        let writer = ch.clone();
        let handle = thread::spawn(move || {
            assert!(writer.push(&[2u8; 24]));
            let _ = tx.send(());
        });
        assert!(
            rx.recv_timeout(Duration::from_millis(80)).is_err(),
            "reader push should block while queue exceeds limit"
        );
        match ch.next_batch() {
            FlushStep::Data(data) => assert_eq!(data, vec![1u8; 24]),
            _ => panic!("expected data batch"),
        }
        rx.recv_timeout(Duration::from_secs(1))
            .expect("blocked push should resume after drain");
        handle.join().unwrap();
        match ch.next_batch() {
            FlushStep::Data(data) => assert_eq!(data, vec![2u8; 24]),
            _ => panic!("expected second data batch"),
        }
    }

    #[test]
    fn output_channel_credit_gates_flusher_until_ack() {
        let ch = Arc::new(OutputChannel::new(1024, 8));
        assert!(ch.push(b"0123456789"));
        match ch.next_batch() {
            FlushStep::Data(data) => assert_eq!(data, b"01234567"),
            _ => panic!("expected first batch"),
        }
        let (tx, rx) = mpsc::channel();
        let flusher = ch.clone();
        let handle = thread::spawn(move || {
            let step = flusher.next_batch();
            let _ = tx.send(step);
        });
        assert!(
            rx.recv_timeout(Duration::from_millis(80)).is_err(),
            "flusher should wait when frontend credit is exhausted"
        );
        ch.ack(8);
        match rx.recv_timeout(Duration::from_secs(1)).expect("ack should release credit") {
            FlushStep::Data(data) => assert_eq!(data, b"89"),
            _ => panic!("expected second batch"),
        }
        handle.join().unwrap();
        ch.finish();
        assert!(matches!(ch.next_batch(), FlushStep::Done));
    }

    #[test]
    fn output_channel_close_wakes_blocked_flusher() {
        let ch = Arc::new(OutputChannel::new(1024, 4));
        assert!(ch.push(b"abcd"));
        assert!(matches!(ch.next_batch(), FlushStep::Data(_)));
        assert!(ch.push(b"efgh"));
        let (tx, rx) = mpsc::channel();
        let flusher = ch.clone();
        thread::spawn(move || {
            let closed = matches!(flusher.next_batch(), FlushStep::Closed);
            let _ = tx.send(closed);
        });
        assert!(rx.recv_timeout(Duration::from_millis(80)).is_err());
        ch.close();
        assert!(rx.recv_timeout(Duration::from_secs(1)).unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn job_object_kills_process_tree_when_closed() {
        let mut cmd = StdCommand::new("cmd.exe");
        cmd.args(["/C", "ping -n 30 127.0.0.1 > NUL"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut cmd);
        let mut child = cmd.spawn().expect("spawn test process");
        let job = create_job_for_pid(Some(child.id())).expect("create job object");
        thread::sleep(Duration::from_millis(120));
        assert!(child.try_wait().unwrap().is_none(), "child should still be running");
        drop(job);
        let mut exited = false;
        for _ in 0..60 {
            if child.try_wait().unwrap().is_some() {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        if !exited {
            let _ = child.kill();
        }
        assert!(exited, "closing job object should terminate the process tree");
    }
}

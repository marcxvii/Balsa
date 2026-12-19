mod fs_ops;
mod git;
#[cfg(test)]
mod git_tests;
mod jumplist;
mod launcher;
mod pty;
mod scripts;
mod search;
mod state;
mod system;
mod tsc;
mod util;
mod watcher;
mod webstorm;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use state::AppState;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

static PROJECT_WINDOW_SEQ: AtomicU64 = AtomicU64::new(1);

fn focus_existing_window(app: &tauri::AppHandle, label: &str) -> bool {
    let Some(window) = app.get_webview_window(label) else {
        return false;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    true
}

fn focus_project_window_if_open(
    app: &tauri::AppHandle,
    state: &AppState,
    key: &str,
    ignore_label: Option<&str>,
) -> Option<String> {
    let label = state.window_projects.lock().ok().and_then(|map| {
        map.iter()
            .find(|(label, v)| *v == key && Some(label.as_str()) != ignore_label)
            .map(|(label, _)| label.clone())
    })?;
    if focus_existing_window(app, &label) {
        return Some(label);
    }
    if let Ok(mut map) = state.window_projects.lock() {
        map.remove(&label);
    }
    None
}

// Webview creation deadlocks on Windows in synchronous commands; keep this async.
#[tauri::command]
async fn open_project_window(
    root: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let path = std::path::Path::new(&root);
    if !path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let key = state::project_key(&root);
    let label = loop {
        let (reserved, label) = {
            let mut map = state
                .window_projects
                .lock()
                .map_err(|_| "窗口登记表不可用".to_string())?;
            if let Some(existing) = map
                .iter()
                .find(|(_, v)| **v == key)
                .map(|(label, _)| label.clone())
            {
                (false, existing)
            } else {
                let seq = PROJECT_WINDOW_SEQ.fetch_add(1, Ordering::Relaxed);
                let label = format!("project-{}-{}", std::process::id(), seq);
                map.insert(label.clone(), key.clone());
                (true, label)
            }
        };
        if reserved {
            break label;
        }
        if focus_existing_window(&app, &label) {
            return Ok(());
        }
        if let Ok(mut map) = state.window_projects.lock() {
            map.remove(&label);
        }
    };
    if let Ok(mut pending) = state.pending_projects.lock() {
        pending.insert(label.clone(), root.clone());
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| root.clone());
    let built = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title(name)
        .inner_size(1440.0, 900.0)
        .min_inner_size(960.0, 620.0)
        .resizable(true)
        .center()
        .browser_accelerator_keys(false)
        .build();
    if let Err(e) = built {
        if let Ok(mut pending) = state.pending_projects.lock() {
            pending.remove(&label);
        }
        if let Ok(mut map) = state.window_projects.lock() {
            map.remove(&label);
        }
        return Err(format!("创建新窗口失败: {}", e));
    }
    Ok(())
}

#[tauri::command]
fn focus_project_window(
    root: String,
    file_path: Option<String>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> bool {
    let key = state::project_key(&root);
    let Some(label) = focus_project_window_if_open(&app, &state, &key, Some(window.label())) else {
        return false;
    };
    if let Some(file_path) = file_path {
        if let Some(target) = launcher::resolve_arg(&file_path) {
            launcher::enqueue_to(&app, &label, vec![target]);
        }
    }
    true
}

#[tauri::command]
fn register_window_project(
    root: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let key = state::project_key(&root);
    if let Ok(mut map) = state.window_projects.lock() {
        map.insert(window.label().to_string(), key);
    }
    Ok(())
}

#[tauri::command]
fn unregister_window_project(window: tauri::WebviewWindow, state: tauri::State<'_, AppState>) {
    if let Ok(mut map) = state.window_projects.lock() {
        map.remove(window.label());
    }
}

#[tauri::command]
fn set_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|e| e.to_string())
}

#[tauri::command]
fn take_window_project(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Option<String> {
    state
        .pending_projects
        .lock()
        .ok()
        .and_then(|mut pending| pending.remove(window.label()))
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let targets = launcher::parse_launch_args(argv.into_iter().skip(1));
            let target_window = app
                .get_webview_window("main")
                .or_else(|| app.webview_windows().into_values().next());
            if let Some(window) = target_window {
                launcher::enqueue_to(app, window.label(), targets);
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            } else {
                launcher::enqueue_to(app, "main", targets);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            jumplist::set_app_user_model_id();
            let initial = launcher::parse_launch_args(std::env::args().skip(1));
            if !initial.is_empty() {
                if let Ok(mut queues) = app.state::<AppState>().launch_queue.lock() {
                    queues.entry("main".to_string()).or_default().extend(initial);
                }
            }
            // Browser-level shortcuts (Ctrl+F find bar, Ctrl+P print, F5) would hijack
            // the editor's own shortcut handling.
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Balsa")
                .inner_size(1440.0, 900.0)
                .min_inner_size(960.0, 620.0)
                .resizable(true)
                .center()
                .browser_accelerator_keys(false)
                .build()?;
            Ok(())
        })
        .manage(AppState {
            pty: Arc::new(Mutex::new(HashMap::new())),
            watchers: Mutex::new(HashMap::new()),
            tsc: Mutex::new(HashMap::new()),
            search: Mutex::new(HashMap::new()),
            launch_queue: Mutex::new(HashMap::new()),
            pending_projects: Mutex::new(HashMap::new()),
            window_projects: Mutex::new(HashMap::new()),
            git_locks: state::shared_git_locks(),
        })
        .invoke_handler(tauri::generate_handler![
            fs_ops::list_dir,
            fs_ops::read_file,
            fs_ops::write_file,
            fs_ops::create_file,
            fs_ops::create_dir,
            fs_ops::rename_path,
            fs_ops::delete_path,
            fs_ops::copy_path,
            fs_ops::copy_abs_path,
            fs_ops::list_files,
            search::search_text,
            search::replace_in_text,
            watcher::watch_project,
            watcher::unwatch_project,
            scripts::scan_packages,
            git::git_status,
            git::git_fetch,
            git::git_pull,
            git::git_commit,
            git::git_push,
            git::git_commit_and_push,
            git::git_discard,
            git::git_checkout,
            git::git_create_branch,
            git::git_delete_branch,
            git::git_resolve_take_remote,
            git::git_resolve_take_local,
            git::git_log,
            git::git_branches,
            git::git_show_commit,
            git::git_commit_diff,
            git::git_working_diff,
            pty::pty_list_shells,
            pty::pty_create,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_ack,
            tsc::tsc_check,
            tsc::tsc_cancel,
            webstorm::open_in_webstorm,
            system::open_external_url,
            system::open_in_explorer,
            system::copy_paths_to_clipboard,
            system::read_clipboard_files,
            jumplist::sync_jump_list,
            launcher::take_launch_targets,
            open_project_window,
            focus_project_window,
            register_window_project,
            unregister_window_project,
            take_window_project,
            set_window_title,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Balsa")
        .run(|app, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                app.state::<AppState>().cleanup_window(&label);
            }
            tauri::RunEvent::Exit => {
                app.state::<AppState>().shutdown();
            }
            _ => {}
        });
}

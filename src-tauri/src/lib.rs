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
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};

use state::AppState;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tsc::TscState;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let targets = launcher::parse_launch_args(argv.into_iter().skip(1));
            launcher::enqueue(app, targets);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            jumplist::set_app_user_model_id();
            let initial = launcher::parse_launch_args(std::env::args().skip(1));
            if !initial.is_empty() {
                if let Ok(mut queue) = app.state::<AppState>().launch_queue.lock() {
                    queue.extend(initial);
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
            watcher: Mutex::new(None),
            tsc: TscState {
                pid: Arc::new(Mutex::new(None)),
                seq: Arc::new(AtomicU64::new(0)),
                spawn_lock: Arc::new(Mutex::new(())),
            },
            search: search::SearchState::new(),
            launch_queue: Mutex::new(Vec::new()),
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
            jumplist::sync_jump_list,
            launcher::take_launch_targets,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Balsa")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<AppState>();
                if let Ok(mut guard) = state.tsc.pid.lock() {
                    if let Some(pid) = guard.take() {
                        tsc::kill_pid_tree(pid);
                    }
                }
                pty::kill_all(&state);
            }
        });
}

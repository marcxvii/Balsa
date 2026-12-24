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

fn project_contains_key(project_key: &str, target_key: &str) -> bool {
    if project_key == target_key {
        return true;
    }
    if project_key.ends_with('/') {
        return target_key.starts_with(project_key);
    }
    target_key
        .strip_prefix(project_key)
        .is_some_and(|rest| rest.starts_with('/'))
}

fn find_matching_project_window(
    map: &HashMap<String, String>,
    key: &str,
    include_ancestors: bool,
    ignore_label: Option<&str>,
) -> Option<String> {
    map.iter()
        .filter(|(label, _)| Some(label.as_str()) != ignore_label)
        .filter(|(_, proj)| {
            if include_ancestors {
                project_contains_key(proj, key)
            } else {
                proj.as_str() == key
            }
        })
        .max_by_key(|(_, proj)| proj.len())
        .map(|(label, _)| label.clone())
}

fn focus_project_window_if_open(
    app: &tauri::AppHandle,
    state: &AppState,
    key: &str,
    include_ancestors: bool,
    ignore_label: Option<&str>,
) -> Option<String> {
    let label = state.window_projects.lock().ok().and_then(|map| {
        find_matching_project_window(&map, key, include_ancestors, ignore_label)
    })?;
    if focus_existing_window(app, &label) {
        return Some(label);
    }
    // A window reserved by open_project_window may still be building.
    if state
        .pending_projects
        .lock()
        .ok()
        .is_some_and(|pending| pending.contains_key(&label))
    {
        return Some(label);
    }
    if let Ok(mut map) = state.window_projects.lock() {
        map.remove(&label);
    }
    None
}

fn route_single_instance_targets(app: &tauri::AppHandle, targets: Vec<launcher::LaunchTarget>) {
    let fallback_label = if app.get_webview_window("main").is_some() {
        Some("main".to_string())
    } else {
        app.webview_windows().into_keys().next()
    };
    if targets.is_empty() {
        if let Some(label) = fallback_label.as_deref() {
            focus_existing_window(app, label);
        }
        return;
    }

    let state = app.state::<AppState>();
    let projects = state
        .window_projects
        .lock()
        .map(|m| m.clone())
        .unwrap_or_default();
    let pending = state
        .pending_projects
        .lock()
        .map(|m| m.clone())
        .unwrap_or_default();
    let empty_label = fallback_label
        .iter()
        .cloned()
        .chain(app.webview_windows().into_keys())
        .find(|label| !projects.contains_key(label) && !pending.contains_key(label));

    for target in targets {
        let key = state::project_key(&target.path);
        if let Some(label) = find_matching_project_window(&projects, &key, !target.is_dir, None) {
            if focus_existing_window(app, &label) || pending.contains_key(&label) {
                launcher::enqueue_to(app, &label, vec![target]);
                continue;
            }
        }
        if let Some(ref empty) = empty_label {
            launcher::enqueue_to(app, empty, vec![target]);
            focus_existing_window(app, empty);
        } else if let Some(ref fallback) = fallback_label {
            // Do not steal focus to an unrelated project window; it will spawn a new window.
            launcher::enqueue_to(app, fallback, vec![target]);
        } else {
            launcher::enqueue_to(app, "main", vec![target]);
        }
    }
}

// Webview creation deadlocks on Windows in synchronous commands; keep this async.
#[tauri::command]
async fn open_project_window(
    root: String,
    file_path: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let path = std::path::Path::new(&root);
    if !path.is_dir() {
        return Err(format!("项目目录不存在: {}", root));
    }
    let target = file_path.as_deref().and_then(launcher::resolve_arg);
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
        let still_pending = state
            .pending_projects
            .lock()
            .ok()
            .is_some_and(|pending| pending.contains_key(&label));
        if focus_existing_window(&app, &label) || still_pending {
            if let Some(t) = target {
                launcher::enqueue_to(&app, &label, vec![t]);
            }
            return Ok(());
        }
        if let Ok(mut map) = state.window_projects.lock() {
            map.remove(&label);
        }
    };
    if let Ok(mut pending) = state.pending_projects.lock() {
        pending.insert(label.clone(), root.clone());
    }
    if let Some(t) = target {
        if let Ok(mut queues) = state.launch_queue.lock() {
            queues.entry(label.clone()).or_default().push(t);
        }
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
        if let Ok(mut queues) = state.launch_queue.lock() {
            queues.remove(&label);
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
    let target = file_path.as_deref().and_then(launcher::resolve_arg);
    let (key, include_ancestors) = match target.as_ref() {
        Some(t) => (state::project_key(&t.path), true),
        None => (state::project_key(&root), false),
    };
    let Some(label) =
        focus_project_window_if_open(&app, &state, &key, include_ancestors, Some(window.label()))
    else {
        return false;
    };
    if let Some(t) = target {
        launcher::enqueue_to(&app, &label, vec![t]);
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
            route_single_instance_targets(app, targets);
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
            git::git_preview_discard_all,
            git::git_discard_all,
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

#[cfg(test)]
mod tests {
    use super::{find_matching_project_window, project_contains_key};
    use std::collections::HashMap;

    #[test]
    fn project_contains_key_checks_path_boundaries() {
        assert!(project_contains_key("d:/proj", "d:/proj"));
        assert!(project_contains_key("d:/proj", "d:/proj/docs/readme.md"));
        assert!(project_contains_key("d:/", "d:/notes.md"));
        assert!(!project_contains_key("d:/proj", "d:/proj2/readme.md"));
        assert!(!project_contains_key("d:/proj", "d:/other/readme.md"));
    }

    #[test]
    fn find_matching_project_window_prefers_deepest_ancestor_and_respects_ignore() {
        let mut map = HashMap::new();
        map.insert("main".to_string(), "d:/work".to_string());
        map.insert("sub".to_string(), "d:/work/app".to_string());
        map.insert("other".to_string(), "d:/work/app2".to_string());

        assert_eq!(
            find_matching_project_window(&map, "d:/work/app/readme.md", true, None).as_deref(),
            Some("sub")
        );
        assert_eq!(
            find_matching_project_window(&map, "d:/work/app/readme.md", true, Some("sub")).as_deref(),
            Some("main")
        );
        assert_eq!(
            find_matching_project_window(&map, "d:/work/app", false, None).as_deref(),
            Some("sub")
        );
        assert_eq!(
            find_matching_project_window(&map, "d:/work/app/docs", false, None),
            None
        );
        assert_eq!(
            find_matching_project_window(&map, "d:/unrelated/notes.md", true, None),
            None
        );
    }
}

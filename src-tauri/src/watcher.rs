use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use notify::{Event, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::state::AppState;
use crate::util::{is_ignored_dir, normalize_rel};

#[derive(Serialize, Clone, Debug, Default)]
pub struct FsChangePayload {
    pub paths: Vec<String>,
    pub git: bool,
}

fn is_noise(rel: &str) -> bool {
    rel.split('/').any(is_ignored_dir)
}

/// Start watching the project root for this window. Replaces any previous watcher of the same
/// window, which also stops its thread.
#[tauri::command]
pub fn watch_project(
    root: String,
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let canonical = std::fs::canonicalize(&root)
        .map_err(|e| format!("无法定位项目目录 {}: {}", root, e))?;
    let (tx, rx) = mpsc::channel::<notify::Result<Event>>();

    let mut watcher = notify::recommended_watcher(move |res| {
        let _ = tx.send(res);
    })
    .map_err(|e| format!("无法创建文件监听器: {}", e))?;

    watcher
        .watch(&canonical, RecursiveMode::Recursive)
        .map_err(|e| format!("无法监听项目目录: {}", e))?;

    let label = window.label().to_string();
    let mut guard = state
        .watchers
        .lock()
        .map_err(|_| "文件监听器状态异常".to_string())?;
    // Dropping the previous watcher closes its channel and ends the previous thread.
    guard.insert(label.clone(), watcher);

    let watch_root: PathBuf = canonical;
    let thread_label = label.clone();
    std::thread::Builder::new()
        .name(format!("balsa-fs-watch-{}", label))
        .spawn(move || {
            loop {
                let first = match rx.recv() {
                    Ok(ev) => ev,
                    Err(_) => break,
                };
                let mut events = vec![first];
                loop {
                    match rx.recv_timeout(Duration::from_millis(250)) {
                        Ok(ev) => events.push(ev),
                        Err(mpsc::RecvTimeoutError::Timeout) => break,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }

                let mut paths: BTreeSet<String> = BTreeSet::new();
                let mut git = false;
                for ev in events.into_iter().flatten() {
                    for p in ev.paths {
                        let Ok(rel) = p.strip_prefix(&watch_root) else {
                            continue;
                        };
                        let rel = normalize_rel(&rel.to_string_lossy());
                        if rel.is_empty() {
                            continue;
                        }
                        if rel == ".git" || rel.starts_with(".git/") {
                            if rel.ends_with(".lock") {
                                continue;
                            }
                            git = true;
                            continue;
                        }
                        if is_noise(&rel) {
                            continue;
                        }
                        paths.insert(rel);
                    }
                }

                if paths.is_empty() && !git {
                    continue;
                }
                let payload = FsChangePayload {
                    paths: paths.into_iter().collect(),
                    git,
                };
                let _ = app.emit_to(thread_label.as_str(), "fs-changed", payload);
            }
        })
        .map_err(|e| format!("无法启动文件监听线程: {}", e))?;

    Ok(())
}

#[tauri::command]
pub fn unwatch_project(window: WebviewWindow, state: State<'_, AppState>) {
    if let Ok(mut guard) = state.watchers.lock() {
        guard.remove(window.label());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::IGNORED_DIRS;

    #[test]
    fn noise_filters_all_ignored_dirs() {
        for dir in IGNORED_DIRS {
            let nested = format!("src/{}/file.ts", dir);
            let direct = format!("{}/file.ts", dir);
            assert!(is_noise(&direct), "expected {} to be noise", direct);
            assert!(is_noise(&nested), "expected {} to be noise", nested);
        }
    }

    #[test]
    fn noise_keeps_source_paths() {
        assert!(!is_noise("src/App.tsx"));
        assert!(!is_noise("package.json"));
        assert!(!is_noise("build-tools/index.js"));
        assert!(!is_noise("src/distribution/map.ts"));
    }
}

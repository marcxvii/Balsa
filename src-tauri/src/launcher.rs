use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::state::AppState;
use crate::util::strip_verbatim_prefix;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LaunchTarget {
    pub path: String,
    pub is_dir: bool,
}

pub fn resolve_arg(raw: &str) -> Option<LaunchTarget> {
    let arg = raw.trim().trim_matches('"').trim();
    if arg.is_empty() || arg.starts_with('-') {
        return None;
    }
    let path = Path::new(arg);
    let meta = std::fs::metadata(path).ok()?;
    let abs = std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(arg));
    let cleaned = strip_verbatim_prefix(abs);
    Some(LaunchTarget {
        path: cleaned.to_string_lossy().to_string(),
        is_dir: meta.is_dir(),
    })
}

pub fn parse_launch_args<I: IntoIterator<Item = String>>(args: I) -> Vec<LaunchTarget> {
    args.into_iter().filter_map(|a| resolve_arg(&a)).collect()
}

pub fn enqueue_to(app: &AppHandle, label: &str, targets: Vec<LaunchTarget>) {
    if targets.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    if let Ok(mut queues) = state.launch_queue.lock() {
        queues
            .entry(label.to_string())
            .or_default()
            .extend(targets);
    }
    let _ = app.emit_to(label, "balsa://open-targets", ());
}

#[tauri::command]
pub fn take_launch_targets(
    window: WebviewWindow,
    state: tauri::State<AppState>,
) -> Vec<LaunchTarget> {
    state
        .launch_queue
        .lock()
        .ok()
        .and_then(|mut queues| queues.remove(window.label()))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_existing_targets_and_ignores_noise() {
        let dir = std::env::temp_dir().join(format!("balsa-launch-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sample.txt");
        std::fs::write(&file, "hi").unwrap();

        let args = vec![
            "--flag".to_string(),
            dir.to_string_lossy().to_string(),
            format!("\"{}\"", file.display()),
            dir.join("missing").to_string_lossy().to_string(),
        ];
        let targets = parse_launch_args(args);
        assert_eq!(targets.len(), 2);
        assert!(targets[0].is_dir);
        assert_eq!(
            targets[0].path,
            strip_verbatim_prefix(std::fs::canonicalize(&dir).unwrap())
                .to_string_lossy()
                .to_string()
        );
        assert!(!targets[1].is_dir);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

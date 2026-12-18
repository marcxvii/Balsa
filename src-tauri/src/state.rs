use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};

use notify::RecommendedWatcher;
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use crate::launcher::LaunchTarget;
use crate::pty::PtySession;
use crate::search::SearchState;
use crate::tsc::{kill_pid_tree, TscState};
use crate::util::strip_verbatim_prefix;

/// Normalized project path used to match the same directory across windows.
pub fn project_key(root: &str) -> String {
    let abs = std::fs::canonicalize(root)
        .map(strip_verbatim_prefix)
        .unwrap_or_else(|_| PathBuf::from(root));
    let mut key = abs.to_string_lossy().replace('\\', "/");
    while key.len() > 1 && key.ends_with('/') {
        key.pop();
    }
    if cfg!(windows) {
        key.make_ascii_lowercase();
    }
    key
}

#[derive(Default)]
pub struct GitLocks {
    locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl GitLocks {
    pub fn new() -> Self {
        Self::default()
    }

    fn key(root: &Path) -> String {
        let s = root.to_string_lossy().replace('\\', "/");
        let trimmed = s.trim_end_matches('/');
        if cfg!(windows) {
            trimmed.to_ascii_lowercase()
        } else {
            trimmed.to_string()
        }
    }

    fn lock_for(&self, root: &Path) -> Arc<AsyncMutex<()>> {
        let key = Self::key(root);
        let mut map = self.locks.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(key)
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    }

    pub async fn acquire(&self, root: &Path) -> OwnedMutexGuard<()> {
        self.lock_for(root).lock_owned().await
    }
}

pub fn shared_git_locks() -> Arc<GitLocks> {
    static LOCKS: OnceLock<Arc<GitLocks>> = OnceLock::new();
    LOCKS.get_or_init(|| Arc::new(GitLocks::new())).clone()
}

pub struct AppState {
    pub pty: Arc<Mutex<HashMap<String, PtySession>>>,
    pub watchers: Mutex<HashMap<String, RecommendedWatcher>>,
    pub tsc: Mutex<HashMap<String, TscState>>,
    pub search: Mutex<HashMap<String, Arc<SearchState>>>,
    pub launch_queue: Mutex<HashMap<String, Vec<LaunchTarget>>>,
    pub pending_projects: Mutex<HashMap<String, String>>,
    pub window_projects: Mutex<HashMap<String, String>>,
    #[allow(dead_code)]
    pub git_locks: Arc<GitLocks>,
}

impl AppState {
    pub fn tsc_for(&self, label: &str) -> TscState {
        let mut map = self.tsc.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(label.to_string()).or_default().clone()
    }

    pub fn search_for(&self, label: &str) -> Arc<SearchState> {
        let mut map = self.search.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(label.to_string())
            .or_insert_with(|| Arc::new(SearchState::new()))
            .clone()
    }

    pub fn cleanup_window(&self, label: &str) {
        if let Ok(mut map) = self.watchers.lock() {
            map.remove(label);
        }
        let tsc = self.tsc.lock().ok().and_then(|mut map| map.remove(label));
        if let Some(tsc) = tsc {
            tsc.seq.fetch_add(1, Ordering::SeqCst);
            let pid = tsc.pid.lock().ok().and_then(|mut g| g.take());
            if let Some(pid) = pid {
                kill_pid_tree(pid);
            }
        }
        let search = self.search.lock().ok().and_then(|mut map| map.remove(label));
        if let Some(search) = search {
            if let Some(pid) = search.cancel() {
                kill_pid_tree(pid);
            }
        }
        if let Ok(mut map) = self.launch_queue.lock() {
            map.remove(label);
        }
        if let Ok(mut map) = self.pending_projects.lock() {
            map.remove(label);
        }
        if let Ok(mut map) = self.window_projects.lock() {
            map.remove(label);
        }
        crate::pty::kill_owner(self, label);
    }

    pub fn shutdown(&self) {
        let tscs: Vec<TscState> = self
            .tsc
            .lock()
            .map(|mut map| map.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        for tsc in tscs {
            tsc.seq.fetch_add(1, Ordering::SeqCst);
            let pid = tsc.pid.lock().ok().and_then(|mut g| g.take());
            if let Some(pid) = pid {
                kill_pid_tree(pid);
            }
        }
        let searches: Vec<Arc<SearchState>> = self
            .search
            .lock()
            .map(|mut map| map.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        for search in searches {
            if let Some(pid) = search.cancel() {
                kill_pid_tree(pid);
            }
        }
        crate::pty::kill_all(self);
    }
}

#[cfg(test)]
mod tests {
    use super::project_key;

    #[test]
    fn project_key_normalizes_equivalent_paths() {
        let dir = std::env::temp_dir().join(format!("balsa-project-key-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let base = dir.to_string_lossy().replace('\\', "/");
        assert_eq!(project_key(&base), project_key(&format!("{}/", base)));
        if cfg!(windows) {
            assert_eq!(project_key(&base), project_key(&base.to_ascii_uppercase()));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

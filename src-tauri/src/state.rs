use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use notify::RecommendedWatcher;
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use crate::launcher::LaunchTarget;
use crate::pty::PtySession;
use crate::search::SearchState;
use crate::tsc::TscState;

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
    pub watcher: Mutex<Option<RecommendedWatcher>>,
    pub tsc: TscState,
    pub search: SearchState,
    pub launch_queue: Mutex<Vec<LaunchTarget>>,
    #[allow(dead_code)]
    pub git_locks: Arc<GitLocks>,
}

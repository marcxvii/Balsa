use std::collections::HashMap;
use std::sync::Mutex;

use notify::RecommendedWatcher;

use crate::pty::PtySession;
use crate::tsc::TscState;

pub struct AppState {
    pub pty: Mutex<HashMap<String, PtySession>>,
    pub watcher: Mutex<Option<RecommendedWatcher>>,
    pub tsc: TscState,
}

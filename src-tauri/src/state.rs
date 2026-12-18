use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use notify::RecommendedWatcher;

use crate::launcher::LaunchTarget;
use crate::pty::PtySession;
use crate::search::SearchState;
use crate::tsc::TscState;

pub struct AppState {
    pub pty: Arc<Mutex<HashMap<String, PtySession>>>,
    pub watcher: Mutex<Option<RecommendedWatcher>>,
    pub tsc: TscState,
    pub search: SearchState,
    pub launch_queue: Mutex<Vec<LaunchTarget>>,
}

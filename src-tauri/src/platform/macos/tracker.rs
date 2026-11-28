// ---- Process tracker -----------------------------------------------------------
//
// One entry per account, plus the watcher session and the launch-queue flags.
// A poisoned lock never panics: reads come back empty, writes are skipped.

/// The client the app opened for one account.
#[derive(Clone, Debug, serde::Serialize)]
pub struct TrackedProcess { pub pid: u32, pub user_id: i64, pub browser_tracker_id: String }

/// Whether the watcher runs and which run is the live one. Every start, stop
/// or forced change bumps `generation`, so an older loop sees it was replaced.
struct WatcherState {
    running: bool,
    generation: u64,
}

pub struct ProcessTracker { // shared by every async task through `tracker()`
    by_account: Mutex<HashMap<i64, TrackedProcess>>,
    watcher: Mutex<WatcherState>,
    cancel_requested: AtomicBool,
    skip_requested: AtomicBool,
}

impl Default for ProcessTracker {
    fn default() -> Self {
        Self::new()
    }
}

type AccountMap = HashMap<i64, TrackedProcess>;

impl ProcessTracker /* construction and lock helpers */ {
    pub fn new() -> Self /* empty, watcher off, flags clear */ {
        ProcessTracker {
            by_account: Mutex::new(HashMap::new()),
            watcher: Mutex::new(WatcherState { running: false, generation: 0 }),
            cancel_requested: AtomicBool::new(false),
            skip_requested: AtomicBool::new(false),
        }
    }

    /// Runs `f` on the account map; `None` when the lock is poisoned.
    fn accounts<R>(&self, f: impl FnOnce(&mut AccountMap) -> R) -> Option<R> {
        self.by_account.lock().ok().map(|mut guard| f(&mut guard))
    }

    /// The watcher state survives a poisoned lock (it is just two numbers).
    fn with_watcher<R>(&self, f: impl FnOnce(&mut WatcherState) -> R) -> R {
        let mut guard = self.watcher.lock().unwrap_or_else(|p| p.into_inner());
        f(&mut guard)
    }
}

impl ProcessTracker /* accounts */ {
    pub fn track(&self, user_id: i64, pid: u32, browser_tracker_id: String) /* replaces */ {
        let entry = TrackedProcess { pid, user_id, browser_tracker_id };
        self.accounts(|m| m.insert(user_id, entry));
    }

    pub fn untrack(&self, user_id: i64) /* unknown account: nothing happens */ {
        self.accounts(|m| m.remove(&user_id));
    }

    pub fn get_pid(&self, user_id: i64) -> Option<u32> /* None when untracked */ {
        self.accounts(|m| m.get(&user_id).map(|e| e.pid)).flatten()
    }

    pub fn get_tracked_pids(&self) -> Vec<u32> /* any order */ {
        self.accounts(|m| m.values().map(|e| e.pid).collect()).unwrap_or_default()
    }

    pub fn get_all(&self) -> Vec<TrackedProcess> /* any order */ {
        self.accounts(|m| m.values().cloned().collect()).unwrap_or_default()
    }

    /// Closes only this account's client. The entry is dropped either way.
    pub fn kill_for_user(&self, user_id: i64) -> bool /* true when it closed */ {
        match self.get_pid(user_id) {
            None => false,
            Some(pid) => {
                let closed = kill_process(pid).is_ok();
                self.accounts(|m| m.remove(&user_id));
                closed
            }
        }
    }

    /// Forgets accounts whose client is gone; returns those accounts.
    pub fn cleanup_dead_processes(&self) -> Vec<i64> /* accounts dropped */ {
        let alive = get_roblox_pids();
        self.accounts(|m| {
            let mut gone = Vec::new();
            m.retain(|account, e| {
                let keep = alive.contains(&e.pid);
                if !keep {
                    gone.push(*account);
                }
                keep
            });
            gone
        })
        .unwrap_or_default()
    }
}

impl ProcessTracker /* watcher sessions */ {
    pub fn is_watcher_active(&self) -> bool { self.with_watcher(|w| w.running) }

    /// Starts a session unless one is running; the check and the start happen
    /// under the same lock, so only one of two racing callers wins.
    pub fn try_start_watcher(&self) -> Option<u64> /* the new session id */ {
        self.with_watcher(|w| {
            if w.running {
                None
            } else {
                w.running = true;
                w.generation += 1;
                Some(w.generation)
            }
        })
    }

    pub fn stop_watcher(&self) { self.set_watcher_active(false) }

    /// Forces the flag and ends every earlier session, even when turning on.
    pub fn set_watcher_active(&self, active: bool) /* bumps the session */ {
        self.with_watcher(|w| {
            w.running = active;
            w.generation += 1;
        });
    }

    pub fn is_watcher_session_active(&self, session: u64) -> bool /* live and current */ {
        self.with_watcher(|w| w.running && w.generation == session)
    }
}

impl ProcessTracker /* launch queue flags */ {
    pub fn cancel_launch(&self) { self.cancel_requested.store(true, Ordering::SeqCst) }
    pub fn is_launch_cancelled(&self) -> bool { self.cancel_requested.load(Ordering::SeqCst) }
    pub fn reset_launch_cancelled(&self) { self.cancel_requested.store(false, Ordering::SeqCst) }
    pub fn signal_next_account(&self) { self.skip_requested.store(true, Ordering::SeqCst) }
    pub fn is_next_account(&self) -> bool { self.skip_requested.load(Ordering::SeqCst) }
    pub fn reset_next_account(&self) { self.skip_requested.store(false, Ordering::SeqCst) }
}

/// The app-wide tracker, created on first use.
pub fn tracker() -> &'static ProcessTracker {
    static GLOBAL: OnceLock<ProcessTracker> = OnceLock::new();
    GLOBAL.get_or_init(ProcessTracker::new)
}

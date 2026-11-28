// The Roblox Watcher: every few seconds it looks at the clients this app
// launched and closes the ones that match a rule the person turned on. It
// never reopens anything (Auto Rejoin and the reconnection do that), never
// judges a client opened from the website, nor the window in front.
// Behaviour: docs/features/watcher.md and
// docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md (§6).

/// A whole number from `Watcher.<key>`; missing or unreadable means the
/// default. The result, default included, is kept inside `min..=max`.
fn watcher_clamped_u64(settings: &SettingsStore, key: &str, default: i64, min: i64, max: i64) -> u64 {
    let value = settings.get_int("Watcher", key).unwrap_or(default);
    value.clamp(min, max).max(0) as u64
}

/// Is a scan due? The first one always is; a zero interval always is.
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn watcher_due(last_tick: Option<std::time::Instant>, interval_ms: u64) -> bool {
    last_tick.map_or(true, |at| at.elapsed().as_millis() >= u128::from(interval_ms))
}

/// Time left until the next scan (0 when due).
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn watcher_remaining_ms(last_tick: Option<std::time::Instant>, interval_ms: u64) -> u64 {
    let Some(at) = last_tick else {
        return 0;
    };
    let elapsed = u64::try_from(at.elapsed().as_millis()).unwrap_or(u64::MAX);
    interval_ms.saturating_sub(elapsed)
}

/// Drops the clients the app adopted (opened from the website): the Watcher
/// never judges them, neither to close nor to remember a window.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn only_launched_by_app<T>(instances: Vec<T>, adopted: impl Fn(&T) -> bool) -> Vec<T> {
    instances.into_iter().filter(|item| !adopted(item)).collect()
}

/// Strictly below the threshold, and never a client whose memory the memory
/// ceiling freed on purpose.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn low_memory_should_close(memory_mb: u64, low_mb: u64, trimmed_by_ceiling: bool) -> bool {
    !trimmed_by_ceiling && memory_mb < low_mb
}

/// Words Roblox puts in the window title when the client lost the server.
/// The caller passes the title in lower case.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_title_indicates_disconnect(title_lower: &str) -> bool {
    const WORDS: [&str; 4] = ["disconnected", "connection error", "lost connection", "no connection"];
    WORDS.iter().any(|word| title_lower.contains(word))
}

/// Did the client lose the server? The client log decides when it was found;
/// otherwise the title is the fallback. With neither, `None`: nothing to go by.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn client_connection_lost(health: Option<&ClientHealthView>, title_lower: &str) -> Option<bool> {
    if let Some(view) = health.filter(|v| v.log_found) {
        return Some(view.drop.is_some());
    }
    if title_lower.is_empty() {
        None
    } else {
        Some(windows_title_indicates_disconnect(title_lower))
    }
}

// ---- Windows ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn windows_title_indicates_beta(title: &str) -> bool {
    title.to_lowercase().contains("roblox beta")
}

/// What one scan checks, read from the INI again before every scan.
#[cfg(target_os = "windows")]
#[derive(Debug, Clone)]
struct WindowsWatcherConfig {
    scan_interval_ms: u64,
    memory_enabled: bool,
    memory_low_mb: u64,
    title_enabled: bool,
    expected_title: String,
    save_window_positions: bool,
    exit_if_no_connection: bool,
    no_connection_timeout_secs: u64,
    exit_on_beta: bool,
    close_if_not_responding: bool,
    /// Memory, title and window position wait this long after a client shows up.
    startup_grace_secs: u64,
}

/// Fixed on purpose: a client that just opened is still loading.
#[cfg(target_os = "windows")]
const WATCHER_STARTUP_GRACE_SECS: u64 = 30;

#[cfg(target_os = "windows")]
fn load_windows_watcher_config(settings: &SettingsStore) -> WindowsWatcherConfig {
    let switch = |key: &str| settings.get_bool("Watcher", key);
    WindowsWatcherConfig {
        scan_interval_ms: watcher_clamped_u64(settings, "ScanInterval", 6, 1, 3600) * 1000,
        memory_enabled: switch("CloseRbxMemory"),
        memory_low_mb: watcher_clamped_u64(settings, "MemoryLowValue", 200, 1, 16384),
        title_enabled: switch("CloseRbxWindowTitle"),
        expected_title: settings.get_string("Watcher", "ExpectedWindowTitle"),
        save_window_positions: switch("SaveWindowPositions"),
        exit_if_no_connection: switch("ExitIfNoConnection"),
        no_connection_timeout_secs: watcher_clamped_u64(settings, "NoConnectionTimeout", 60, 1, 3600),
        exit_on_beta: switch("ExitOnBeta"),
        close_if_not_responding: switch("CloseIfNotResponding"),
        startup_grace_secs: WATCHER_STARTUP_GRACE_SECS,
    }
}

#[cfg(target_os = "windows")]
#[tauri::command]
async fn start_watcher(app: tauri::AppHandle, _settings: tauri::State<'_, SettingsStore>) -> Result<(), String> {
    let tracker = platform::windows::tracker();
    let Some(session) = tracker.try_start_watcher() else {
        // Already watching.
        return Ok(());
    };
    let spawned = std::thread::Builder::new()
        .name("watcher-scan".into())
        .spawn(move || windows_watcher_loop(app, session));
    if let Err(e) = spawned {
        tracker.stop_watcher();
        return Err(e.to_string());
    }
    Ok(())
}

/// What the Watcher remembers about each client between scans.
#[cfg(target_os = "windows")]
#[derive(Default)]
struct WindowsWatcherMemory {
    /// First time the account's current pid was seen (start of the grace).
    first_seen: HashMap<i64, (u32, std::time::Instant)>,
    /// Since when the client has been without a server.
    offline_since: HashMap<i64, std::time::Instant>,
    /// Last window rectangle written to the account in this run.
    saved_rect: HashMap<i64, (i32, i32, i32, i32)>,
}

#[cfg(target_os = "windows")]
impl WindowsWatcherMemory {
    fn forget(&mut self, user_id: i64) {
        self.first_seen.remove(&user_id);
        self.offline_since.remove(&user_id);
        self.saved_rect.remove(&user_id);
    }

    fn keep_only(&mut self, watched: &HashSet<i64>) {
        self.first_seen.retain(|id, _| watched.contains(id));
        self.offline_since.retain(|id, _| watched.contains(id));
        self.saved_rect.retain(|id, _| watched.contains(id));
    }

    /// When this account's current client was first seen (a new pid restarts it).
    fn seen_since(&mut self, user_id: i64, pid: u32) -> std::time::Instant {
        match self.first_seen.get(&user_id) {
            Some(&(seen_pid, at)) if seen_pid == pid => at,
            _ => {
                let now = std::time::Instant::now();
                self.first_seen.insert(user_id, (pid, now));
                now
            }
        }
    }
}

/// The loop, on its own thread, until the session is replaced or stopped.
#[cfg(target_os = "windows")]
fn windows_watcher_loop(app: tauri::AppHandle, session: u64) {
    let tracker = platform::windows::tracker();
    let mut memory = WindowsWatcherMemory::default();
    let mut last_scan = None;
    while tracker.is_watcher_session_active(session) {
        let cfg = load_windows_watcher_config(&app.state::<SettingsStore>());
        if watcher_due(last_scan, cfg.scan_interval_ms) {
            last_scan = Some(std::time::Instant::now());
            windows_watcher_scan(&app, &cfg, &mut memory);
        }
        let nap = watcher_remaining_ms(last_scan, cfg.scan_interval_ms).clamp(50, 1000);
        std::thread::sleep(Duration::from_millis(nap));
    }
}

#[cfg(target_os = "windows")]
fn windows_watcher_scan(app: &tauri::AppHandle, cfg: &WindowsWatcherConfig, memory: &mut WindowsWatcherMemory) {
    use platform::windows;
    let tracker = windows::tracker();

    for gone in tracker.cleanup_dead_processes() {
        memory.forget(gone);
        let _ = app.emit("roblox-process-died", serde_json::json!({ "userId": gone }));
        emit_launch_log(app, gone, "warn", "watcher", "The Roblox client closed (the process died)");
    }

    let watched = only_launched_by_app(tracker.get_all(), |inst| inst.adopted);
    let watched_ids: HashSet<i64> = watched.iter().map(|inst| inst.user_id).collect();
    memory.keep_only(&watched_ids);
    // The window the person is using right now is never judged.
    let in_front = windows::get_foreground_hwnd();

    for inst in watched {
        let Some(hwnd) = windows::find_main_window(inst.pid) else {
            continue;
        };
        if hwnd == in_front {
            continue;
        }
        let since = memory.seen_since(inst.user_id, inst.pid);
        let settled = since.elapsed() >= Duration::from_secs(cfg.startup_grace_secs);
        let health = client_health_of(inst.user_id, inst.pid);

        // The first rule that closes the client ends its turn.
        let closed = 'rules: {
            if cfg.close_if_not_responding
                && health.as_ref().is_some_and(|h| h.not_responding)
                && tracker.close_unhealthy(inst.user_id)
            {
                let seconds = HUNG_THRESHOLD_MS / 1000;
                let _ = app.emit("roblox-not-responding", serde_json::json!({ "userId": inst.user_id, "seconds": seconds }));
                emit_launch_log(
                    app,
                    inst.user_id,
                    "warn",
                    "watcher",
                    log_msg!("Client closed by the Watcher: it had not responded for {{seconds}}s", seconds = seconds),
                );
                break 'rules true;
            }

            if cfg.memory_enabled && settled {
                let reading = windows::get_process_memory_mb(inst.pid);
                if let Some(mb) = reading.filter(|mb| {
                    low_memory_should_close(*mb, cfg.memory_low_mb, client_memory_was_trimmed(inst.user_id))
                }) {
                    if tracker.close_unhealthy(inst.user_id) {
                        let _ = app.emit("roblox-low-memory", serde_json::json!({ "userId": inst.user_id, "memoryMb": mb }));
                        emit_launch_log(
                            app,
                            inst.user_id,
                            "warn",
                            "watcher",
                            log_msg!("Client closed by the Watcher: memory at {{mb}} MB, below the minimum", mb = mb),
                        );
                        notify_webhook(
                            app,
                            WebhookEventKind::MemoryClosed,
                            inst.user_id,
                            Some(WebhookReason::MemoryBelowMinimum { memory_mb: mb, min_mb: cfg.memory_low_mb }),
                            webhook_place_of(inst.user_id),
                        );
                        break 'rules true;
                    }
                }
            }

            // The title as Roblox set it (without the account name the app put
            // there), read only when a rule needs it.
            let title_rule = cfg.title_enabled && settled && !cfg.expected_title.trim().is_empty();
            let title = if title_rule || cfg.exit_on_beta || cfg.exit_if_no_connection {
                let raw = windows::get_window_title(hwnd);
                let ours = health.as_ref().and_then(|h| h.window_title.as_deref());
                effective_client_title(&raw, ours, None).to_string()
            } else {
                String::new()
            };

            if title_rule
                && !title.is_empty()
                && title != cfg.expected_title
                && tracker.close_unhealthy(inst.user_id)
            {
                let _ = app.emit(
                    "roblox-title-mismatch",
                    serde_json::json!({ "userId": inst.user_id, "title": title, "expected": cfg.expected_title }),
                );
                emit_launch_log(
                    app,
                    inst.user_id,
                    "warn",
                    "watcher",
                    log_msg!("Client closed by the Watcher: title \"{{title}}\" is not the expected one", title = title.clone()),
                );
                break 'rules true;
            }

            if cfg.exit_on_beta && windows_title_indicates_beta(&title) && tracker.close_unhealthy(inst.user_id) {
                let _ = app.emit("roblox-beta-detected", serde_json::json!({ "userId": inst.user_id, "title": title }));
                emit_launch_log(app, inst.user_id, "warn", "watcher", "Client closed by the Watcher: Roblox Beta detected");
                break 'rules true;
            }

            if cfg.exit_if_no_connection {
                let lower = title.to_lowercase();
                match client_connection_lost(health.as_ref(), &lower) {
                    Some(true) => {
                        let offline = *memory
                            .offline_since
                            .entry(inst.user_id)
                            .or_insert_with(std::time::Instant::now);
                        let timeout = cfg.no_connection_timeout_secs;
                        if offline.elapsed() >= Duration::from_secs(timeout) && tracker.close_unhealthy(inst.user_id) {
                            let _ = app.emit(
                                "roblox-no-connection",
                                serde_json::json!({ "userId": inst.user_id, "title": lower, "timeout": timeout }),
                            );
                            emit_launch_log(
                                app,
                                inst.user_id,
                                "warn",
                                "watcher",
                                log_msg!("Client closed by the Watcher: no connection for {{seconds}}s", seconds = timeout),
                            );
                            break 'rules true;
                        }
                    }
                    Some(false) => {
                        memory.offline_since.remove(&inst.user_id);
                    }
                    None => {}
                }
            }

            if cfg.save_window_positions && settled {
                windows_watcher_remember_window(app, inst.user_id, hwnd, memory);
            }
            false
        };
        if closed {
            memory.forget(inst.user_id);
        }
    }
}

/// Writes the window's place and size to the account when they changed. Only
/// the four window fields change; the account comes from the store as is.
#[cfg(target_os = "windows")]
fn windows_watcher_remember_window(
    app: &tauri::AppHandle,
    user_id: i64,
    hwnd: windows_sys::Win32::Foundation::HWND,
    memory: &mut WindowsWatcherMemory,
) {
    let Some(rect) = platform::windows::get_window_position(hwnd) else {
        return;
    };
    let (x, y, w, h) = rect;
    // A minimized window reports -32000: that is not a place to remember.
    if !window_rect_is_usable(x, y, w, h) || memory.saved_rect.get(&user_id) == Some(&rect) {
        return;
    }
    let store = app.state::<AccountStore>();
    let Some(account) = store.get_all().ok().and_then(|all| all.into_iter().find(|a| a.user_id == user_id)) else {
        return;
    };
    let values = [
        ("Window_Position_X", x),
        ("Window_Position_Y", y),
        ("Window_Width", w),
        ("Window_Height", h),
    ];
    let stale = values
        .iter()
        .any(|(key, value)| account.fields.get(*key) != Some(&value.to_string()));
    if stale {
        // Só a posição, dentro da trava (F-09).
        let saved = store.update_with(user_id, |account| {
            for (key, value) in values {
                account.fields.insert(key.to_string(), value.to_string());
            }
        });
        if !matches!(saved, Ok(Some(_))) {
            return;
        }
    }
    memory.saved_rect.insert(user_id, rect);
}

// ---- macOS -----------------------------------------------------------------------------

#[cfg(target_os = "macos")]
#[tauri::command]
async fn start_watcher(app: tauri::AppHandle, _settings: tauri::State<'_, SettingsStore>) -> Result<(), String> {
    let tracker = platform::macos::tracker();
    let Some(session) = tracker.try_start_watcher() else {
        return Ok(());
    };
    let spawned = std::thread::Builder::new()
        .name("watcher-scan".into())
        .spawn(move || macos_watcher_loop(app, session));
    if let Err(e) = spawned {
        tracker.stop_watcher();
        return Err(e.to_string());
    }
    Ok(())
}

/// Where the reading of one client's log stopped.
#[cfg(target_os = "macos")]
struct MacLogCursor {
    pid: u32,
    path: std::path::PathBuf,
    offset: u64,
}

/// Beta and lost connection come from the client log on macOS; the rest of the
/// Windows rules do not exist there.
#[cfg(target_os = "macos")]
fn macos_watcher_loop(app: tauri::AppHandle, session: u64) {
    let tracker = platform::macos::tracker();
    let mut last_scan = None;
    let mut last_read = None;
    let mut cursors: HashMap<i64, MacLogCursor> = HashMap::new();
    let mut offline_since: HashMap<i64, std::time::Instant> = HashMap::new();

    while tracker.is_watcher_session_active(session) {
        let settings = app.state::<SettingsStore>();
        let scan_ms = watcher_clamped_u64(&settings, "ScanInterval", 6, 1, 3600) * 1000;
        let read_ms = watcher_clamped_u64(&settings, "ReadInterval", 250, 50, 60000);
        let exit_on_beta = settings.get_bool("Watcher", "ExitOnBeta");
        let exit_offline = settings.get_bool("Watcher", "ExitIfNoConnection");
        let timeout = watcher_clamped_u64(&settings, "NoConnectionTimeout", 60, 1, 3600);
        let reading = exit_on_beta || exit_offline;

        if watcher_due(last_scan, scan_ms) {
            last_scan = Some(std::time::Instant::now());
            for gone in tracker.cleanup_dead_processes() {
                cursors.remove(&gone);
                offline_since.remove(&gone);
                let _ = app.emit("roblox-process-died", serde_json::json!({ "userId": gone }));
                emit_launch_log(&app, gone, "warn", "watcher", "The Roblox client closed (the process died)");
            }
        }

        if reading && watcher_due(last_read, read_ms) {
            last_read = Some(std::time::Instant::now());
            for inst in tracker.get_all() {
                let fresh = cursors.get(&inst.user_id).map_or(true, |c| c.pid != inst.pid);
                if fresh {
                    let Some(path) = platform::macos::latest_log_file_for_pid(inst.pid) else {
                        continue;
                    };
                    // Only what the client writes from now on.
                    let offset = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                    cursors.insert(inst.user_id, MacLogCursor { pid: inst.pid, path, offset });
                }
                let Some(cursor) = cursors.get_mut(&inst.user_id) else {
                    continue;
                };
                let text = match platform::macos::read_log_delta(&cursor.path, &mut cursor.offset) {
                    Ok(text) => text,
                    Err(_) => {
                        cursors.remove(&inst.user_id);
                        continue;
                    }
                };
                let log_path = cursor.path.to_string_lossy().into_owned();

                let mut closed = false;
                for line in text.lines() {
                    let lower = line.to_lowercase();
                    let beta = lower.contains("[flog::singlesurfaceapp] returntoluaapp:") && lower.contains("returning from game");
                    if exit_on_beta && beta && tracker.kill_for_user(inst.user_id) {
                        let _ = app.emit(
                            "roblox-beta-detected",
                            serde_json::json!({ "userId": inst.user_id, "logPath": log_path }),
                        );
                        emit_launch_log(&app, inst.user_id, "warn", "watcher", "Client closed by the Watcher: Roblox Beta detected");
                        closed = true;
                        break;
                    }
                    if exit_offline {
                        match classify_log_line(line) {
                            Some(ClientLogEvent::JoinedGame { .. }) => {
                                offline_since.remove(&inst.user_id);
                            }
                            Some(
                                ClientLogEvent::Disconnected { .. }
                                | ClientLogEvent::Kicked { .. }
                                | ClientLogEvent::ServerShutdown { .. },
                            ) => {
                                offline_since.entry(inst.user_id).or_insert_with(std::time::Instant::now);
                            }
                            _ => {}
                        }
                    }
                }

                if !closed && exit_offline {
                    let overdue = offline_since
                        .get(&inst.user_id)
                        .is_some_and(|since| since.elapsed() >= Duration::from_secs(timeout));
                    if overdue && tracker.kill_for_user(inst.user_id) {
                        let _ = app.emit(
                            "roblox-no-connection",
                            serde_json::json!({ "userId": inst.user_id, "timeout": timeout, "logPath": log_path }),
                        );
                        emit_launch_log(
                            &app,
                            inst.user_id,
                            "warn",
                            "watcher",
                            log_msg!("Client closed by the Watcher: no connection for {{seconds}}s", seconds = timeout),
                        );
                        closed = true;
                    }
                }
                if closed {
                    cursors.remove(&inst.user_id);
                    offline_since.remove(&inst.user_id);
                }
            }
        }

        let mut nap = watcher_remaining_ms(last_scan, scan_ms);
        if reading {
            nap = nap.min(watcher_remaining_ms(last_read, read_ms));
        }
        std::thread::sleep(Duration::from_millis(nap.clamp(50, 1000)));
    }
}

// ---- other platforms -------------------------------------------------------------------

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[tauri::command]
async fn start_watcher() -> Result<(), String> {
    Err("Watcher is only supported on Windows and macOS".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn stop_watcher() -> Result<(), String> {
    platform::windows::tracker().stop_watcher();
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn stop_watcher() -> Result<(), String> {
    platform::macos::tracker().stop_watcher();
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[tauri::command]
fn stop_watcher() -> Result<(), String> {
    Ok(())
}


#[cfg(test)]
mod watcher_tests {
    use super::*;

    #[test]
    fn the_watcher_leaves_clients_opened_outside_the_app_alone() {
        let all = vec![(1, false), (2, true), (3, false)];
        let watched = only_launched_by_app(all, |(_, adopted)| *adopted);
        assert_eq!(watched, vec![(1, false), (3, false)]);
    }

    /// "Close If Memory Low": abaixo do mínimo fecha — menos o cliente que o
    /// teto de memória liberou, cuja memória fica baixa de propósito até o
    /// jogo precisar de novo (memory_ceiling.rs).
    #[test]
    fn the_low_memory_rule_skips_a_client_the_ceiling_freed() {
        assert!(low_memory_should_close(150, 200, false));
        assert!(!low_memory_should_close(150, 200, true));
        assert!(!low_memory_should_close(250, 200, false));
        assert!(!low_memory_should_close(200, 200, false), "only below the threshold");
    }

    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    /// A settings file of its own for each test: process, counter and time.
    fn unique_settings_path(name: &str) -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let unique = format!("{}-{n}-{}", std::process::id(), now_ms());
        std::env::temp_dir().join(format!("ram-watcher-{name}-{unique}.ini"))
    }

    struct TempSettings {
        store: SettingsStore,
        path: PathBuf,
    }

    impl TempSettings {
        fn new(name: &str) -> Self {
            let path = unique_settings_path(name);
            let store = SettingsStore::new(path.clone());
            Self { store, path }
        }
    }

    impl Drop for TempSettings {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }

    // ---- watcher_clamped_u64 ------------------------------------------------

    #[test]
    fn watcher_clamped_u64_uses_the_stored_value_when_in_range() {
        let s = TempSettings::new("in-range");
        s.store.set("Watcher", "ScanInterval", "12").unwrap();
        assert_eq!(watcher_clamped_u64(&s.store, "ScanInterval", 6, 1, 3600), 12);
    }

    #[test]
    fn watcher_clamped_u64_clamps_above_max_and_below_min() {
        let s = TempSettings::new("clamp");
        s.store.set("Watcher", "ScanInterval", "999999").unwrap();
        assert_eq!(
            watcher_clamped_u64(&s.store, "ScanInterval", 6, 1, 3600),
            3600
        );

        s.store.set("Watcher", "ScanInterval", "-50").unwrap();
        assert_eq!(watcher_clamped_u64(&s.store, "ScanInterval", 6, 1, 3600), 1);

        // A negative value would underflow an unsigned cast if it were not
        // clamped first.
        s.store.set("Watcher", "MemoryLowValue", "-1").unwrap();
        assert_eq!(
            watcher_clamped_u64(&s.store, "MemoryLowValue", 200, 1, 16384),
            1
        );
    }

    #[test]
    fn watcher_clamped_u64_falls_back_to_the_default_and_clamps_it() {
        let s = TempSettings::new("default");
        assert_eq!(
            watcher_clamped_u64(&s.store, "NoSuchWatcherKey", 42, 1, 3600),
            42
        );
        // The default itself is clamped too.
        assert_eq!(
            watcher_clamped_u64(&s.store, "NoSuchWatcherKey", 99_999, 1, 3600),
            3600
        );
    }

    #[test]
    fn watcher_clamped_u64_falls_back_when_the_value_is_not_a_number() {
        let s = TempSettings::new("garbage");
        s.store.set("Watcher", "ScanInterval", "abc").unwrap();
        assert_eq!(watcher_clamped_u64(&s.store, "ScanInterval", 6, 1, 3600), 6);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn closing_a_client_that_stops_responding_is_off_by_default() {
        let s = TempSettings::new("hung");
        assert!(!load_windows_watcher_config(&s.store).close_if_not_responding);
        s.store.set("Watcher", "CloseIfNotResponding", "true").unwrap();
        assert!(load_windows_watcher_config(&s.store).close_if_not_responding);
    }

    // ---- watcher_due / watcher_remaining_ms ---------------------------------

    #[test]
    fn watcher_due_is_true_before_the_first_tick() {
        assert!(watcher_due(None, 60_000));
    }

    #[test]
    fn watcher_due_is_false_while_the_interval_has_not_elapsed() {
        assert!(!watcher_due(Some(Instant::now()), 60_000));
    }

    #[test]
    fn watcher_due_is_true_once_the_interval_elapsed() {
        let tick = Instant::now() - Duration::from_millis(500);
        assert!(watcher_due(Some(tick), 100));
        // A zero interval is always due.
        assert!(watcher_due(Some(Instant::now()), 0));
    }

    #[test]
    fn watcher_remaining_ms_is_zero_before_the_first_tick() {
        assert_eq!(watcher_remaining_ms(None, 60_000), 0);
    }

    #[test]
    fn watcher_remaining_ms_saturates_instead_of_underflowing() {
        let tick = Instant::now() - Duration::from_millis(500);
        assert_eq!(watcher_remaining_ms(Some(tick), 100), 0);
        assert_eq!(watcher_remaining_ms(Some(Instant::now()), 0), 0);
    }

    #[test]
    fn watcher_remaining_ms_counts_down_within_the_interval() {
        let remaining = watcher_remaining_ms(Some(Instant::now()), 60_000);
        assert!(remaining > 0 && remaining <= 60_000, "remaining={remaining}");
    }

    // ---- title heuristics ---------------------------------------------------

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_title_indicates_disconnect_matches_known_phrases() {
        // The caller lowercases the title before calling in.
        assert!(windows_title_indicates_disconnect("roblox - disconnected"));
        assert!(windows_title_indicates_disconnect("connection error"));
        assert!(windows_title_indicates_disconnect("lost connection"));
        assert!(windows_title_indicates_disconnect("no connection"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_title_indicates_disconnect_ignores_healthy_titles() {
        assert!(!windows_title_indicates_disconnect("roblox"));
        assert!(!windows_title_indicates_disconnect(""));
        assert!(!windows_title_indicates_disconnect("jailbreak"));
    }

    fn health(log_found: bool, dropped: bool) -> ClientHealthView {
        ClientHealthView {
            pid: 1,
            log_found,
            drop: dropped.then(|| ClientDrop {
                kind: DropKind::Disconnected,
                reason: Some(DropReason::ConnectionLost),
                code: Some(277),
                message: None,
                since_ms: 0,
            }),
            window_title: None,
            not_responding: false,
            in_game: !dropped,
            wrong_account_user_id: None,
            server: None,
            challenge: false,
            destination: None,
            exited: false,
        }
    }

    #[test]
    fn the_log_decides_the_connection_when_it_was_found() {
        // Título normal, log com queda: caiu.
        assert_eq!(client_connection_lost(Some(&health(true, true)), "roblox"), Some(true));
        // Título com "disconnected" no nome da conta, log sem queda: não caiu.
        assert_eq!(
            client_connection_lost(Some(&health(true, false)), "roblox - no connection bob"),
            Some(false)
        );
    }

    #[test]
    fn without_a_log_the_title_is_the_fallback() {
        assert_eq!(client_connection_lost(None, "roblox - disconnected"), Some(true));
        assert_eq!(client_connection_lost(Some(&health(false, false)), "roblox"), Some(false));
        assert_eq!(client_connection_lost(None, ""), None);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_title_indicates_beta_is_case_insensitive() {
        assert!(windows_title_indicates_beta("Roblox Beta"));
        assert!(windows_title_indicates_beta("ROBLOX BETA"));
        assert!(!windows_title_indicates_beta("Roblox"));
        assert!(!windows_title_indicates_beta(""));
    }
}


// Contrato do lote B06 (docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md, §12).
#[cfg(test)]
#[path = "__contract__/b06_watcher_contract_tests.rs"]
mod b06_watcher_contract_tests;

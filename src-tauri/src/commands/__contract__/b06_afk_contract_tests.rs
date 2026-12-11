//! B06 contract: AFK mode (`commands/afk.rs`). Most of the file is the
//! owner's and keeps its own tests; this pins what the B06 rewrite touches
//! (session bookkeeping, status, events, commands) and the rules no rewrite
//! may loosen (closed key vocabulary, cadence, never closing a client). See
//! docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md.
//!
//! Declared at the end of `commands/afk.rs` (pulled into the crate root by
//! `include!` in `lib.rs`), so `super` is the crate root.

use super::*;

include!("b06_source_scan.rs");

fn afk_src() -> String {
    b06_production(&b06_read("commands/afk.rs"))
}

// ---- keys ------------------------------------------------------------------------------

// The closed dropdown list became a capture field (20/11/2026, owner's request):
// the person presses a key or a combination and the screen saves it. What stays
// closed is the vocabulary below; anything outside it, Esc, Alt+F4 (closes the
// client) and what Windows keeps for itself (Alt+Tab, Alt alone...) never
// reaches SendInput.
#[test]
fn b06_afk_base_keys_are_this_vocabulary_in_this_order() {
    let mut expected: Vec<String> = vec!["Space".into()];
    expected.extend(('A'..='Z').map(|c| c.to_string()));
    expected.extend(('0'..='9').map(|c| c.to_string()));
    expected.extend(
        ["Enter", "Tab", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown", "Up", "Down", "Left", "Right"]
            .map(String::from),
    );
    // F13 joined on 06/12/2026 (reference item 12): a key no common keyboard has and the game ignores.
    expected.extend((1..=13).map(|n| format!("F{n}")));
    expected.extend((0..=9).map(|n| format!("Numpad{n}")));
    expected.extend(["Ctrl", "Shift", "Alt"].map(String::from));
    assert_eq!(get_afk_keys().unwrap(), expected);
}

#[test]
fn b06_afk_key_names_map_to_these_taps_and_nothing_else_reaches_send_input() {
    // Every value the old list could save still sends exactly what it sent.
    let single = [
        ("Space", 0x20u16),
        ("W", 0x57),
        ("A", 0x41),
        ("S", 0x53),
        ("D", 0x44),
        ("E", 0x45),
        ("F", 0x46),
        ("R", 0x52),
        ("Q", 0x51),
        ("1", 0x31),
        ("2", 0x32),
        ("3", 0x33),
        ("4", 0x34),
        ("5", 0x35),
    ];
    for (name, vk) in single {
        assert_eq!(afk_key_taps(name), Some(vec![AfkTap::plain(vk, false)]), "{name}");
        assert_eq!(afk_key_taps(&name.to_lowercase()), Some(vec![AfkTap::plain(vk, false)]), "case-insensitive {name}");
    }
    // Arrow pairs that cancel out: extended keys, first then second.
    assert_eq!(afk_key_taps("Right+Left"), Some(vec![AfkTap::plain(0x27, true), AfkTap::plain(0x25, true)]));
    assert_eq!(afk_key_taps("up+down"), Some(vec![AfkTap::plain(0x26, true), AfkTap::plain(0x28, true)]));
    // A combination: modifiers (left Ctrl, Shift, Alt) around the key.
    assert_eq!(
        afk_key_taps("Ctrl+Shift+E"),
        Some(vec![AfkTap { modifiers: vec![0xA2, 0xA0], vk: 0x45, extended: false }])
    );
    // Never sendable: Esc, the client-closing Alt+F4, what Windows keeps for itself,
    // unknown names and malformed combinations.
    for refused in [
        "Escape", "Alt+F4", "Ctrl+Alt+F4", "Alt+Tab", "Alt", "Alt+Space", "F10", "Ctrl+Alt+Delete", "Win+E", "",
        " Space", "Left+Right", "Ctrl+Shift", "Semicolon",
    ] {
        assert_eq!(afk_key_taps(refused), None, "{refused:?} must not be sendable");
    }
}

#[test]
fn b06_afk_start_needs_a_key_in_key_mode_and_at_least_one_account() {
    assert_eq!(
        validate_afk_start(AfkMode::Key, "", &[1]),
        Err("Choose one of the AFK mode keys before starting".to_string())
    );
    assert_eq!(
        validate_afk_start(AfkMode::Key, "Alt+F4", &[1]),
        Err("Choose one of the AFK mode keys before starting".to_string())
    );
    assert_eq!(
        validate_afk_start(AfkMode::Key, "Space", &[]),
        Err("Put at least one account in AFK mode before starting".to_string())
    );
    assert_eq!(validate_afk_start(AfkMode::Key, "space", &[1]), Ok(()));
    // Click mode does not use a key.
    assert_eq!(validate_afk_start(AfkMode::Click, "", &[1]), Ok(()));
}

#[test]
fn b06_afk_mode_names() {
    assert_eq!(AfkMode::parse("click"), AfkMode::Click);
    assert_eq!(AfkMode::parse(" CLICK "), AfkMode::Click);
    assert_eq!(AfkMode::parse("key"), AfkMode::Key);
    assert_eq!(AfkMode::parse("anything"), AfkMode::Key);
    assert_eq!(AfkMode::Key.as_str(), "key");
    assert_eq!(AfkMode::Click.as_str(), "click");
    assert_eq!(AfkMode::parse("recording"), AfkMode::Key, "free build: recording falls back to key");
}

// ---- cadence -----------------------------------------------------------------------------

#[test]
fn b06_afk_interval_is_5_seconds_to_2_hours() {
    for (raw, want) in [(i64::MIN, 5), (0, 5), (4, 5), (5, 5), (600, 600), (7_200, 7_200), (7_201, 7_200), (i64::MAX, 7_200)] {
        assert_eq!(clamp_afk_interval_seconds(raw), want, "{raw}");
    }
    assert_eq!(afk_interval_ms(600), 600_000);
}

#[cfg(target_os = "windows")]
#[test]
fn b06_afk_cycle_cadence_constants() {
    // ~0.44 s of focus per account: settle + key hold + gap between windows.
    assert_eq!(AFK_FOCUS_SETTLE_MS, 150);
    assert_eq!(AFK_KEY_HOLD_MS, 40);
    assert_eq!(AFK_BETWEEN_WINDOWS_MS, 250);
    // The loop looks at the clocks once a second.
    assert_eq!(AFK_TICK_MS, 1_000);
}

#[test]
fn b06_afk_click_and_warning_constants() {
    assert_eq!(AFK_CLICK_JITTER_PX, 2);
    assert_eq!(AFK_CLICK_SETTLE_MS, 500);
    assert_eq!(AFK_CLICK_FOCUS_SETTLE_MS, 200);
    assert_eq!(AFK_CLICK_FINAL_PAUSE_MS, 12);
    assert_eq!(AFK_WARNING_LEAD_MS, 3_000);
    assert_eq!(AFK_WARNING_STALE_MS, 30_000);
    assert_eq!(AFK_FULLSCREEN_MAX_WAIT_MS, 5 * 60_000);
    assert_eq!(AFK_DEFAULT_POINT, AfkPoint { x_pct: 50.0, y_pct: 50.0 });
}

#[test]
fn b06_afk_due_accounts_and_the_clock_counting_from_the_end_of_a_cycle() {
    assert!(!afk_is_due(0, 0, 1_000_000), "zero interval is never due");
    assert!(!afk_is_due(10_000, 5_000, 14_999));
    assert!(afk_is_due(10_000, 5_000, 15_000));
    assert!(!afk_is_due(10_000, 5_000, 9_000), "clock going backwards");
    assert_eq!(afk_next_send_at_ms(10_000, 5_000), 15_000);

    let mut map: HashMap<i64, AfkAccountRuntime> = HashMap::new();
    for uid in [30, 10, 20] {
        map.insert(uid, AfkAccountRuntime::joined(uid, 0));
    }
    map.get_mut(&20).unwrap().last_send_at_ms = 9_000;
    // Stable user-id order; only accounts in the session ever show up.
    assert_eq!(afk_due_targets(&map, 5_000, 10_000), vec![10, 30]);

    let outcome: Result<Vec<(i64, Option<AfkSendError>)>, String> =
        Ok(vec![(10, None), (30, Some(AfkSendError::FocusDenied))]);
    afk_record_cycle(&mut map, &[10, 30], &outcome, 12_345);
    assert_eq!(map[&10].last_send_at_ms, 12_345);
    assert_eq!(map[&10].sends, 1);
    assert_eq!(map[&30].sends, 0, "a refused send does not count");
    assert_eq!(map[&30].last_send_at_ms, 12_345, "but its clock restarts too");
    assert_eq!(map[&20].last_send_at_ms, 9_000, "not visited: untouched");
}

#[test]
fn b06_afk_ini_switches() {
    // Afk.HideWindows and Afk.WaitForFullscreen: on unless exactly "false".
    assert!(afk_hide_windows(""));
    assert!(afk_hide_windows("true"));
    assert!(!afk_hide_windows(" false "));
    assert!(afk_wait_for_fullscreen_enabled(""));
    assert!(!afk_wait_for_fullscreen_enabled("false"));
    // Afk.BeepBeforeCycle: off unless exactly "true".
    assert!(!afk_beep_before_cycle_enabled(""));
    assert!(afk_beep_before_cycle_enabled(" true"));
    // Afk.IntervalRandom / IntervalMaxMinutes / IntervalMaxSeconds -> top of the range.
    assert_eq!(afk_interval_max_seconds_from_settings(false, "20", "0"), 0);
    assert_eq!(afk_interval_max_seconds_from_settings(true, "20", "30"), 1_230);
    assert_eq!(afk_interval_max_seconds_from_settings(true, "0", "0"), 0);
    assert_eq!(afk_interval_max_seconds_from_settings(true, "0", "2"), 5);
    assert_eq!(afk_interval_max_seconds_from_settings(true, "999", "99"), 7_200);
    assert_eq!(afk_interval_max_seconds_from_settings(true, "x", "y"), 0);
}

// ---- status ------------------------------------------------------------------------------

#[test]
fn b06_afk_status_without_a_session() {
    let json = serde_json::to_value(get_afk_mode_status().unwrap()).unwrap();
    let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "accounts",
            "active",
            "clickX",
            "clickY",
            "initialPressAt",
            "intervalMaxSeconds",
            "intervalSeconds",
            "key",
            "mode",
            "startedAtMs",
            "waitingFullscreen",
        ]
    );
    assert_eq!(json["active"], false);
    assert!(json["startedAtMs"].is_null());
    assert_eq!(json["intervalSeconds"], 0);
    assert_eq!(json["intervalMaxSeconds"], 0);
    assert_eq!(json["key"], "");
    assert_eq!(json["mode"], "key");
    assert_eq!(json["clickX"], 50.0);
    assert_eq!(json["clickY"], 50.0);
    assert_eq!(json["accounts"], serde_json::json!([]));
    assert_eq!(json["waitingFullscreen"], false);
}

#[test]
fn b06_afk_account_rows_are_sorted_and_carry_the_error_code() {
    let mut map: HashMap<i64, AfkAccountRuntime> = HashMap::new();
    map.insert(22, AfkAccountRuntime::joined(22, 1_000));
    let mut failed = AfkAccountRuntime::joined(11, 1_000);
    failed.last_error = Some(AfkSendError::NoWindow);
    map.insert(11, failed);
    let status = afk_status_from_parts(Some(1_000), 600, "Space", AfkMode::Key, AFK_DEFAULT_POINT, &map);
    let json = serde_json::to_value(&status).unwrap();
    assert_eq!(json["active"], true);
    assert_eq!(json["startedAtMs"], 1_000);
    let rows = json["accounts"].as_array().unwrap();
    assert_eq!(rows[0]["userId"], 11);
    assert_eq!(rows[1]["userId"], 22);
    let mut row_keys: Vec<&str> = rows[0].as_object().unwrap().keys().map(String::as_str).collect();
    row_keys.sort();
    assert_eq!(row_keys, vec!["lastError", "lastErrorCode", "lastSendAtMs", "nextSendAtMs", "sends", "userId"]);
    assert_eq!(rows[0]["lastErrorCode"], "noWindow");
    assert_eq!(rows[0]["lastError"], "No Roblox window for this account");
    // First send one full interval after joining.
    assert_eq!(rows[1]["nextSendAtMs"], 601_000);
    assert!(rows[1]["lastErrorCode"].is_null());
}

#[cfg(target_os = "windows")]
#[test]
fn b06_afk_new_session_and_its_status() {
    let session = new_afk_session(
        7,
        5_000,
        AfkConfig {
            interval_seconds: 60,
            interval_max_seconds: 0,
            key: "W".into(),
            mode: AfkMode::Click,
            default_point: AfkPoint::clamped(25.0, 75.0),
        },
        &[3, 1],
    );
    assert_eq!(session.id, 7);
    assert_eq!(session.started_at_ms, 5_000);
    assert!(!session.stop_flag.load(Ordering::SeqCst));
    assert!(!session.stopped.load(Ordering::SeqCst));
    assert!(!session.waiting_fullscreen.load(Ordering::SeqCst));
    let status = afk_status_from(&session);
    assert!(status.active);
    assert_eq!(status.started_at_ms, Some(5_000));
    assert_eq!(status.interval_seconds, 60);
    assert_eq!(status.key, "W");
    assert_eq!(status.mode, "click");
    assert_eq!((status.click_x, status.click_y), (25.0, 75.0));
    assert_eq!(status.accounts.iter().map(|a| a.user_id).collect::<Vec<_>>(), vec![1, 3]);
    assert!(status.accounts.iter().all(|a| a.next_send_at_ms == 65_000 && a.sends == 0));
    session.waiting_fullscreen.store(true, Ordering::SeqCst);
    assert!(afk_status_from(&session).waiting_fullscreen);
}

#[cfg(target_os = "windows")]
#[test]
fn b06_afk_manager_hands_out_ids_and_holds_one_session() {
    let manager = AfkManager::new();
    assert!(manager.get_session().is_none());
    assert_eq!(manager.next_session_id(), 1);
    assert_eq!(manager.next_session_id(), 2);
    let cfg = AfkConfig {
        interval_seconds: 10,
        interval_max_seconds: 0,
        key: "Space".into(),
        mode: AfkMode::Key,
        default_point: AFK_DEFAULT_POINT,
    };
    manager.replace_session(Some(new_afk_session(2, 0, cfg.clone(), &[1])));
    assert_eq!(manager.get_session().map(|s| s.id), Some(2));
    manager.replace_session(Some(new_afk_session(3, 0, cfg, &[1])));
    assert_eq!(manager.get_session().map(|s| s.id), Some(3));
    manager.replace_session(None);
    assert!(manager.get_session().is_none());
}

#[cfg(target_os = "windows")]
#[test]
fn b06_afk_manager_aborts_the_previous_loop_when_a_new_one_is_set() {
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

    struct DropFlag(Arc<AtomicBool>);
    impl Drop for DropFlag {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    // The guard is captured by the future, so it drops even if the task is
    // aborted before its first poll.
    let long = |flag: Arc<AtomicBool>| {
        let guard = DropFlag(flag);
        async move {
            let _guard = guard;
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    };
    let first = Arc::new(AtomicBool::new(false));
    let second = Arc::new(AtomicBool::new(false));
    let manager = AfkManager::new();
    manager.set_task(tauri::async_runtime::spawn(long(first.clone())));
    manager.set_task(tauri::async_runtime::spawn(long(second.clone())));
    let wait_for = |flag: &Arc<AtomicBool>| {
        for _ in 0..200 {
            if flag.load(Ordering::SeqCst) {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        false
    };
    assert!(wait_for(&first), "setting a new loop aborts the old one");
    assert!(!second.load(Ordering::SeqCst));
    manager.abort_task();
    assert!(wait_for(&second), "abort_task aborts the current loop");
}

// ---- IPC, events ----------------------------------------------------------------------------

#[test]
fn b06_afk_commands_and_registration() {
    let src = afk_src();
    let pair = |a: &str, b: &str| (a.to_string(), b.to_string());
    let (p, ret) = b06_command(&src, "start_afk_mode");
    assert_eq!(
        b06_ipc(&p),
        vec![
            pair("user_ids", "Vec<i64>"),
            pair("interval_seconds", "i64"),
            pair("key", "String"),
            pair("mode", "String"),
            pair("click_x", "f64"),
            pair("click_y", "f64"),
        ]
    );
    assert_eq!(ret, "->Result<AfkStatusPayload,String>");
    let (p, ret) = b06_command(&src, "stop_afk_mode");
    assert!(b06_ipc(&p).is_empty());
    assert_eq!(ret, "->Result<(),String>");
    let (p, ret) = b06_command(&src, "set_afk_accounts");
    assert_eq!(b06_ipc(&p), vec![pair("user_ids", "Vec<i64>")]);
    assert_eq!(ret, "->Result<AfkStatusPayload,String>");
    let (p, ret) = b06_command(&src, "afk_trigger_now");
    assert_eq!(b06_ipc(&p), vec![pair("user_ids", "Vec<i64>")]);
    assert_eq!(ret, "->Result<u32,String>");
    let (p, ret) = b06_command(&src, "afk_capture_point");
    assert!(b06_ipc(&p).is_empty());
    assert_eq!(ret, "->Result<AfkCapturedPoint,String>");
    let (p, ret) = b06_command(&src, "get_afk_mode_status");
    assert!(b06_ipc(&p).is_empty());
    assert_eq!(ret, "->Result<AfkStatusPayload,String>");
    let (p, ret) = b06_command(&src, "get_afk_keys");
    assert!(b06_ipc(&p).is_empty());
    assert_eq!(ret, "->Result<Vec<String>,String>");

    let lib = b06_read("lib.rs");
    assert!(lib.contains("include!(\"commands/afk.rs\");"));
    for cmd in [
        "start_afk_mode",
        "stop_afk_mode",
        "set_afk_accounts",
        "get_afk_mode_status",
        "get_afk_keys",
        "afk_trigger_now",
        "afk_capture_point",
    ] {
        assert!(lib.contains(&format!("{cmd},")), "{cmd} not registered in lib.rs");
    }
}

#[test]
fn b06_afk_events_and_messages() {
    let literals = b06_literals(&afk_src());
    for event in ["afk-status", "afk-cycle", "afk-cycle-soon", "afk-stopped", "sent", "inMs"] {
        assert!(literals.iter().any(|l| l == event), "{event} missing");
    }
    for message in [
        "AFK mode is not running",
        "AFK mode is only available on Windows",
        "AFK mode is waiting: a full-screen window is in front",
        "AFK cycle failed: {}",
    ] {
        assert!(literals.iter().any(|l| l == message), "message changed or gone: {message}");
    }
}

// ---- safety ----------------------------------------------------------------------------------

#[test]
fn b06_afk_mode_never_closes_a_client() {
    let src = afk_src();
    for closer in B06_WHOLESALE_CLOSERS.iter().chain(["kill_for_user", "close_unhealthy"].iter()) {
        assert!(!src.contains(closer), "AFK mode must not close clients ({closer})");
    }
}

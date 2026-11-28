//! B06 contract: the Roblox Watcher (`commands/watcher.rs`). See
//! docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md. Must keep passing
//! after the rewrite, in both editions.
//!
//! Declared at the end of `commands/watcher.rs` (pulled into the crate root by
//! `include!` in `lib.rs`), so `super` is the crate root.

use super::*;

include!("b06_source_scan.rs");

fn watcher_src() -> String {
    b06_production(&b06_read("commands/watcher.rs"))
}

/// The Windows loop: from the `start_watcher` compiled for Windows up to the
/// next `start_watcher` (the other platforms) or the end of the file.
fn windows_part(src: &str) -> &str {
    let start = src
        .match_indices("async fn start_watcher(")
        .map(|(i, _)| i)
        .find(|&i| src[i.saturating_sub(200)..i].contains("cfg(target_os = \"windows\")"))
        .expect("start_watcher for Windows");
    let rest = &src[start + 10..];
    let end = rest.find("async fn start_watcher(").map(|i| start + 10 + i).unwrap_or(src.len());
    &src[start..end]
}

struct TempIni {
    store: SettingsStore,
    path: std::path::PathBuf,
}

impl TempIni {
    fn new(tag: &str, pairs: &[(&str, &str)]) -> Self {
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
        let path = std::env::temp_dir().join(format!("b06-watcher-{tag}-{nanos}.ini"));
        let store = SettingsStore::new(path.clone());
        for (k, v) in pairs {
            store.set("Watcher", k, v).unwrap();
        }
        Self { store, path }
    }
}

impl Drop for TempIni {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

// ---- INI numbers -------------------------------------------------------------------

#[test]
fn b06_watcher_numbers_fall_back_to_the_default_and_stay_in_range() {
    let empty = TempIni::new("empty", &[]);
    // (key, default, min, max) as the loop reads them.
    assert_eq!(watcher_clamped_u64(&empty.store, "ScanInterval", 6, 1, 3600), 6);
    assert_eq!(watcher_clamped_u64(&empty.store, "MemoryLowValue", 200, 1, 16384), 200);
    assert_eq!(watcher_clamped_u64(&empty.store, "NoConnectionTimeout", 60, 1, 3600), 60);
    assert_eq!(watcher_clamped_u64(&empty.store, "ReadInterval", 250, 50, 60000), 250);
    // The default is clamped too.
    assert_eq!(watcher_clamped_u64(&empty.store, "Nope", 99_999, 1, 3600), 3600);

    let set = TempIni::new("set", &[("ScanInterval", "12"), ("MemoryLowValue", "-1"), ("NoConnectionTimeout", "999999"), ("ReadInterval", "abc")]);
    assert_eq!(watcher_clamped_u64(&set.store, "ScanInterval", 6, 1, 3600), 12);
    assert_eq!(watcher_clamped_u64(&set.store, "MemoryLowValue", 200, 1, 16384), 1);
    assert_eq!(watcher_clamped_u64(&set.store, "NoConnectionTimeout", 60, 1, 3600), 3600);
    assert_eq!(watcher_clamped_u64(&set.store, "ReadInterval", 250, 50, 60000), 250);
}

#[cfg(target_os = "windows")]
#[test]
fn b06_windows_watcher_config_defaults_to_doing_nothing() {
    let empty = TempIni::new("cfg-empty", &[]);
    let cfg = load_windows_watcher_config(&empty.store);
    assert_eq!(cfg.scan_interval_ms, 6_000);
    assert_eq!(cfg.memory_low_mb, 200);
    assert_eq!(cfg.no_connection_timeout_secs, 60);
    assert_eq!(cfg.startup_grace_secs, 30);
    assert!(!cfg.memory_enabled);
    assert!(!cfg.title_enabled);
    assert!(!cfg.save_window_positions);
    assert!(!cfg.exit_if_no_connection);
    assert!(!cfg.exit_on_beta);
    assert!(!cfg.close_if_not_responding);
    // The settings store fills missing keys from the defaults (B13).
    assert_eq!(cfg.expected_title, "Roblox");

    let on = TempIni::new(
        "cfg-on",
        &[
            ("ScanInterval", "2"),
            ("CloseRbxMemory", "true"),
            ("MemoryLowValue", "350"),
            ("CloseRbxWindowTitle", "true"),
            ("ExpectedWindowTitle", "Roblox Game"),
            ("SaveWindowPositions", "true"),
            ("ExitIfNoConnection", "true"),
            ("NoConnectionTimeout", "90"),
            ("ExitOnBeta", "true"),
            ("CloseIfNotResponding", "true"),
        ],
    );
    let cfg = load_windows_watcher_config(&on.store);
    assert_eq!(cfg.scan_interval_ms, 2_000);
    assert_eq!(cfg.memory_low_mb, 350);
    assert_eq!(cfg.no_connection_timeout_secs, 90);
    assert_eq!(cfg.expected_title, "Roblox Game");
    assert!(cfg.memory_enabled && cfg.title_enabled && cfg.save_window_positions);
    assert!(cfg.exit_if_no_connection && cfg.exit_on_beta && cfg.close_if_not_responding);
    // Grace is fixed, not a setting.
    assert_eq!(cfg.startup_grace_secs, 30);
}

// ---- timing ------------------------------------------------------------------------

#[test]
fn b06_watcher_scan_timing() {
    use std::time::{Duration, Instant};
    assert!(watcher_due(None, 60_000), "first scan right away");
    assert!(!watcher_due(Some(Instant::now()), 60_000));
    assert!(watcher_due(Some(Instant::now() - Duration::from_millis(500)), 100));
    assert!(watcher_due(Some(Instant::now()), 0));
    assert_eq!(watcher_remaining_ms(None, 60_000), 0);
    assert_eq!(watcher_remaining_ms(Some(Instant::now() - Duration::from_millis(500)), 100), 0);
    let left = watcher_remaining_ms(Some(Instant::now()), 60_000);
    assert!(left > 0 && left <= 60_000);
}

// ---- rules -----------------------------------------------------------------------------

#[test]
fn b06_the_watcher_ignores_clients_opened_outside_the_app() {
    let all = vec![(1, false), (2, true), (3, false), (4, true)];
    assert_eq!(only_launched_by_app(all, |(_, adopted)| *adopted), vec![(1, false), (3, false)]);
}

#[test]
fn b06_low_memory_closes_only_below_the_threshold_and_never_a_trimmed_client() {
    assert!(low_memory_should_close(150, 200, false));
    assert!(!low_memory_should_close(200, 200, false), "strictly below");
    assert!(!low_memory_should_close(250, 200, false));
    assert!(!low_memory_should_close(150, 200, true), "memory the app freed on purpose");
}

#[test]
fn b06_disconnect_words_in_the_title() {
    for title in ["roblox - disconnected", "connection error", "lost connection", "no connection"] {
        assert!(windows_title_indicates_disconnect(title), "{title}");
    }
    for title in ["roblox", "", "jailbreak"] {
        assert!(!windows_title_indicates_disconnect(title), "{title}");
    }
}

fn b06_health(log_found: bool, dropped: bool) -> ClientHealthView {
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
fn b06_the_client_log_decides_the_connection_and_the_title_is_the_fallback() {
    assert_eq!(client_connection_lost(Some(&b06_health(true, true)), "roblox"), Some(true));
    assert_eq!(client_connection_lost(Some(&b06_health(true, false)), "roblox - no connection bob"), Some(false));
    assert_eq!(client_connection_lost(None, "roblox - disconnected"), Some(true));
    assert_eq!(client_connection_lost(Some(&b06_health(false, false)), "roblox"), Some(false));
    assert_eq!(client_connection_lost(None, ""), None, "nothing to go by: the counter is left alone");
    assert_eq!(client_connection_lost(Some(&b06_health(false, true)), ""), None);
}

#[cfg(target_os = "windows")]
#[test]
fn b06_beta_is_roblox_beta_in_the_title_any_case() {
    assert!(windows_title_indicates_beta("Roblox Beta"));
    assert!(windows_title_indicates_beta("ROBLOX BETA - Bob"));
    assert!(!windows_title_indicates_beta("Roblox"));
    assert!(!windows_title_indicates_beta("Beta"));
    assert!(!windows_title_indicates_beta(""));
}

// ---- IPC, events, console ----------------------------------------------------------

#[test]
fn b06_watcher_commands_and_registration() {
    let src = watcher_src();
    let (p, ret) = b06_command(&src, "start_watcher");
    assert!(b06_ipc(&p).is_empty(), "start_watcher takes no IPC argument");
    assert_eq!(ret, "->Result<(),String>");
    let (p, ret) = b06_command(&src, "stop_watcher");
    assert!(b06_ipc(&p).is_empty());
    assert_eq!(ret, "->Result<(),String>");

    let lib = b06_read("lib.rs");
    assert!(lib.contains("include!(\"commands/watcher.rs\");"));
    for cmd in ["start_watcher", "stop_watcher"] {
        assert!(lib.contains(&format!("{cmd},")), "{cmd} not registered in lib.rs");
    }
}

#[test]
fn b06_watcher_events_and_their_payload_keys() {
    let src = watcher_src();
    let windows = windows_part(&src);
    let literals = b06_literals(windows);
    for event in [
        "roblox-process-died",
        "roblox-not-responding",
        "roblox-low-memory",
        "roblox-title-mismatch",
        "roblox-beta-detected",
        "roblox-no-connection",
    ] {
        assert!(literals.iter().any(|l| l == event), "Windows loop no longer emits {event}");
    }
    for key in ["userId", "seconds", "memoryMb", "title", "expected", "timeout"] {
        assert!(literals.iter().any(|l| l == key), "payload key {key} missing");
    }
    // `seconds` of not-responding is the shared hung threshold (client_health.rs).
    assert_eq!(HUNG_THRESHOLD_MS, 30_000);
    assert!(windows.contains("HUNG_THRESHOLD_MS"));
    // Closing on low memory also goes to the Discord alerts.
    assert!(windows.contains("WebhookEventKind::MemoryClosed"));
    assert!(windows.contains("WebhookReason::MemoryBelowMinimum"));
}

/// Every client the Watcher closes (and every process death it sees) leaves a
/// console line; the phrases are translation keys (log_msg, batch B18).
#[test]
fn b06_every_watcher_event_leaves_a_console_line() {
    let src = watcher_src();
    let windows = windows_part(&src);
    let events = b06_literals(windows).iter().filter(|l| l.starts_with("roblox-")).count();
    let lines = windows.matches("emit_launch_log(").count();
    assert!(events >= 6 && lines >= events, "{events} events, {lines} console lines");
    let literals = b06_literals(&src);
    for phrase in [
        "The Roblox client closed (the process died)",
        "Client closed by the Watcher: it had not responded for {{seconds}}s",
        "Client closed by the Watcher: memory at {{mb}} MB, below the minimum",
        "Client closed by the Watcher: title \"{{title}}\" is not the expected one",
        "Client closed by the Watcher: Roblox Beta detected",
        "Client closed by the Watcher: no connection for {{seconds}}s",
        "watcher",
    ] {
        assert!(literals.iter().any(|l| l == phrase), "console phrase changed or gone: {phrase}");
    }
}

// ---- safety --------------------------------------------------------------------------

#[test]
fn b06_the_watcher_only_closes_tracked_clients_it_launched_one_by_one() {
    let src = watcher_src();
    for closer in B06_WHOLESALE_CLOSERS {
        assert!(!src.contains(closer), "the Watcher must not call {closer}");
    }
    let windows = windows_part(&src);
    // Adopted clients (opened from the website) are filtered out before any rule.
    assert!(windows.contains("only_launched_by_app("));
    assert!(windows.contains(".adopted"));
    // The window the user is using is never judged.
    assert!(windows.contains("get_foreground_hwnd()"));
    // Not responding, low memory and no connection close "as unhealthy" (Auto
    // Rejoin then treats it as a crash); every close names one account.
    assert!(windows.matches("close_unhealthy(").count() >= 3);
    for c in ["close_unhealthy(", "kill_for_user("] {
        for (at, _) in src.match_indices(c) {
            let arg = &src[at + c.len()..];
            let arg = arg[..arg.find(')').unwrap()].trim();
            assert_eq!(arg, "inst.user_id", "{c}{arg}: one tracked account at a time");
        }
    }
    // It never relaunches anything.
    for relaunch in ["launch_url(", "launch_old_join", "launch_roblox", "launch_account_for_cycle"] {
        assert!(!src.contains(relaunch), "the Watcher must not relaunch ({relaunch})");
    }
}

// ---- owner decisions of 15/11/2026 (spec §14) ----------------------------------------

/// D2: every Watcher rule that closes a client (not responding, low memory,
/// wrong title, Beta, no connection) closes it "as unhealthy", so Auto Rejoin
/// brings an alt back in 10–60 s instead of at its next rejoin, hours later.
#[test]
fn b06_d2_every_windows_rule_closes_as_unhealthy() {
    let src = watcher_src();
    let windows = windows_part(&src);
    assert!(!windows.contains("kill_for_user("), "a plain close hides the crash from Auto Rejoin");
    assert!(windows.matches("close_unhealthy(").count() >= 5, "five rules close a client");
}

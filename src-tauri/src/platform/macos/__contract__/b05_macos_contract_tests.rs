//! B05 contract: the macOS backend (`platform/macos.rs` and its parts), as seen
//! by `commands/launch*.rs`, `commands/watcher.rs`, `commands/launch_preset_runs.rs`
//! and `lib.rs`. See docs/gpl-rewrite/specs/B05-macos.md.
//!
//! Under `cargo test` the backend compiles on every OS (see `platform/mod.rs`),
//! so these tests run on the Windows dev machine too. They only touch pure
//! logic, the filesystem under a temporary `HOME`, and the in-memory tracker;
//! nothing here spawns `open`, `pgrep` or `kill`.

use super::*;
use std::sync::Mutex as StdMutex;

static HOME_LOCK: StdMutex<()> = StdMutex::new(());

/// Runs `f` with `HOME` pointing at a fresh empty directory, then restores it.
fn with_home<R>(f: impl FnOnce(&Path) -> R) -> R {
    let _guard = HOME_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!(
        "multialt-b05-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let previous = std::env::var_os("HOME");
    std::env::set_var("HOME", &dir);
    let out = f(&dir);
    match previous {
        Some(v) => std::env::set_var("HOME", v),
        None => std::env::remove_var("HOME"),
    }
    let _ = std::fs::remove_dir_all(&dir);
    out
}

fn decode(s: &str) -> String {
    urlencoding::decode(s).unwrap().into_owned()
}

/// The decoded `placelauncherurl:` field of a launch URL.
fn place_launcher(url: &str) -> String {
    let marker = "+placelauncherurl:";
    let start = url.find(marker).expect("placelauncherurl") + marker.len();
    let rest = &url[start..];
    let end = rest.find('+').expect("field end");
    decode(&rest[..end])
}

fn plain(job: &str, tp: bool, ld: &str) -> String {
    build_launch_url("TICKET", 123, job, "555666", ld, false, false, "", "", tp)
}

// ---- launch URL --------------------------------------------------------------

#[test]
fn b05_launch_url_has_the_protocol_envelope() {
    let url = plain("", false, "");
    assert!(url.starts_with("roblox-player:1+launchmode:play+gameinfo:TICKET+launchtime:"));
    assert!(url.contains("+browsertrackerid:555666+"));
    assert!(url.ends_with("+robloxLocale:en_us+gameLocale:en_us+channel:+LaunchExp:InApp"));
    // The channel field is present and empty (production), never filled.
    assert!(url.contains("+channel:+"));
    let time = url.split("+launchtime:").nth(1).unwrap().split('+').next().unwrap();
    assert!(time.parse::<u128>().unwrap() > 1_600_000_000_000, "launchtime is in milliseconds");
    // Only the place launcher is percent-encoded; no raw `?` or `&` leaks out.
    assert!(!url.contains('?') && !url.contains('&'));
}

#[test]
fn b05_launch_url_public_game_without_job() {
    let pl = place_launcher(&plain("", false, ""));
    assert_eq!(
        pl,
        "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestGame&browserTrackerId=555666&placeId=123&isPlayTogetherGame=false"
    );
}

#[test]
fn b05_launch_url_specific_server_and_teleport() {
    let pl = place_launcher(&plain("abc-def", false, ""));
    assert_eq!(
        pl,
        "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestGameJob&browserTrackerId=555666&placeId=123&gameId=abc-def&isPlayTogetherGame=false"
    );
    let pl = place_launcher(&plain("abc-def", true, ""));
    assert!(pl.ends_with("&isPlayTogetherGame=false&isTeleport=true"));
    // Teleport without a job id still asks for a plain game.
    assert!(place_launcher(&plain("", true, "")).contains("request=RequestGame&"));
}

#[test]
fn b05_launch_url_launch_data_is_encoded_and_last() {
    let pl = place_launcher(&plain("", false, "a b&c=d"));
    assert!(pl.ends_with("&launchData=a%20b%26c%3Dd"), "{pl}");
}

#[test]
fn b05_launch_url_private_server() {
    let url = build_launch_url("T", 9, "ignored", "1", "", false, true, "AC 1", "LC", true);
    assert_eq!(
        place_launcher(&url),
        "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestPrivateGame&placeId=9&accessCode=AC%201&linkCode=LC"
    );
    let url = build_launch_url("T", 9, "", "1", "x", false, true, "", "", false);
    assert_eq!(
        place_launcher(&url),
        "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestPrivateGame&placeId=9&launchData=x"
    );
}

#[test]
fn b05_launch_url_follow_user_uses_the_place_id_as_user_id() {
    let url = build_launch_url("T", 777, "job", "1", "", true, false, "", "", false);
    assert_eq!(
        place_launcher(&url),
        "https://assetgame.roblox.com/game/PlaceLauncher.ashx?request=RequestFollowUser&userId=777"
    );
    // Private-server wins over follow when both are set.
    let url = build_launch_url("T", 777, "", "1", "", true, true, "", "", false);
    assert!(place_launcher(&url).contains("request=RequestPrivateGame"));
}

// ---- browser tracker id ------------------------------------------------------

#[test]
fn b05_browser_tracker_id_is_twelve_digits() {
    for _ in 0..50 {
        let id = generate_browser_tracker_id();
        assert_eq!(id.len(), 12, "{id}");
        assert!(id.chars().all(|c| c.is_ascii_digit()));
        assert!(!id.starts_with('0'));
    }
}

// ---- process list parsing and Roblox path -----------------------------------

#[test]
fn b05_pid_output_keeps_only_numeric_lines() {
    assert_eq!(parse_pid_output("123\n 456 \nabc\n\n78x\n9"), vec![123, 456, 9]);
    assert!(parse_pid_output("").is_empty());
    assert!(parse_pid_output("-1\n4294967296").is_empty());
}

#[test]
fn b05_roblox_path_looks_in_the_user_applications_folder() {
    with_home(|home| {
        let system_app = Path::new("/Applications/Roblox.app").exists()
            || Path::new("/Applications/RobloxPlayer.app").exists();
        if !system_app {
            let err = get_roblox_path().unwrap_err();
            assert!(err.contains("Roblox app not found"), "{err}");
            let app = home.join("Applications").join("RobloxPlayer.app");
            std::fs::create_dir_all(&app).unwrap();
            assert_eq!(PathBuf::from(get_roblox_path().unwrap()), app);
            // Roblox.app is preferred over RobloxPlayer.app in the same folder.
            let main = home.join("Applications").join("Roblox.app");
            std::fs::create_dir_all(&main).unwrap();
            assert_eq!(PathBuf::from(get_roblox_path().unwrap()), main);
        }
    });
}

// ---- tracker -----------------------------------------------------------------

#[test]
fn b05_tracker_tracks_one_client_per_account() {
    let t = ProcessTracker::new();
    assert!(t.get_all().is_empty() && t.get_tracked_pids().is_empty());
    t.track(1, 100, "bt1".into());
    t.track(2, 200, "bt2".into());
    assert_eq!(t.get_pid(1), Some(100));
    assert_eq!(t.get_pid(3), None);
    let mut pids = t.get_tracked_pids();
    pids.sort();
    assert_eq!(pids, vec![100, 200]);
    // Tracking the same account again replaces the entry.
    t.track(1, 101, "bt1b".into());
    assert_eq!(t.get_pid(1), Some(101));
    let mut all = t.get_all();
    all.sort_by_key(|p| p.user_id);
    assert_eq!(all.len(), 2);
    assert_eq!((all[0].user_id, all[0].pid, all[0].browser_tracker_id.as_str()), (1, 101, "bt1b"));
    t.untrack(1);
    assert_eq!(t.get_pid(1), None);
    assert_eq!(t.get_pid(2), Some(200));
    t.untrack(99); // unknown account: no-op
}

#[test]
fn b05_tracked_process_serializes_with_snake_case_fields() {
    let p = TrackedProcess { pid: 5, user_id: 7, browser_tracker_id: "b".into() };
    let v = serde_json::to_value(&p).unwrap();
    assert_eq!(v, serde_json::json!({"pid": 5, "user_id": 7, "browser_tracker_id": "b"}));
}

#[test]
fn b05_kill_for_unknown_account_is_false_and_touches_nothing() {
    let t = ProcessTracker::new();
    t.track(1, 100, String::new());
    assert!(!t.kill_for_user(2));
    assert_eq!(t.get_pid(1), Some(100));
}

#[test]
fn b05_watcher_start_is_exclusive_and_sessions_are_distinct() {
    let t = ProcessTracker::new();
    assert!(!t.is_watcher_active());
    let first = t.try_start_watcher().expect("first start");
    assert!(t.is_watcher_active());
    assert!(t.is_watcher_session_active(first));
    assert!(t.try_start_watcher().is_none(), "a second watcher must not start");
    t.stop_watcher();
    assert!(!t.is_watcher_active());
    assert!(!t.is_watcher_session_active(first), "a stopped session is dead");
    let second = t.try_start_watcher().expect("restart");
    assert_ne!(first, second);
    assert!(!t.is_watcher_session_active(first), "the old session never revives");
    assert!(t.is_watcher_session_active(second));
}

#[test]
fn b05_set_watcher_active_ends_older_sessions() {
    let t = ProcessTracker::new();
    let s = t.try_start_watcher().unwrap();
    t.set_watcher_active(true);
    assert!(t.is_watcher_active());
    assert!(!t.is_watcher_session_active(s));
    t.set_watcher_active(false);
    assert!(!t.is_watcher_active());
}

#[test]
fn b05_launch_cancel_and_next_account_flags() {
    let t = ProcessTracker::new();
    assert!(!t.is_launch_cancelled() && !t.is_next_account());
    t.cancel_launch();
    assert!(t.is_launch_cancelled());
    assert!(!t.is_next_account(), "the two flags are independent");
    t.reset_launch_cancelled();
    assert!(!t.is_launch_cancelled());
    t.signal_next_account();
    assert!(t.is_next_account());
    t.reset_next_account();
    assert!(!t.is_next_account());
}

#[test]
fn b05_global_tracker_is_one_shared_instance() {
    assert!(std::ptr::eq(tracker(), tracker()));
}

// ---- multi roblox toggle (state only; the semaphore call is macOS-only) -----

#[test]
fn b05_disable_multi_roblox_always_succeeds() {
    assert!(disable_multi_roblox().is_ok());
    assert!(disable_multi_roblox().is_ok());
}

// ---- client settings ---------------------------------------------------------

fn primary_settings(home: &Path) -> PathBuf {
    home.join("Library/Application Support/Roblox/ClientSettings/ClientAppSettings.json")
}

fn read_json(p: &Path) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

#[test]
fn b05_fps_unlock_creates_the_file_in_the_first_location() {
    with_home(|home| {
        apply_fps_unlock(240).unwrap();
        assert_eq!(read_json(&primary_settings(home)), serde_json::json!({"DFIntTaskSchedulerTargetFps": 240}));
    });
}

#[test]
fn b05_fps_unlock_keeps_other_flags_and_overwrites_the_fps() {
    with_home(|home| {
        let file = primary_settings(home);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, r#"{"FFlagKeep":true,"DFIntTaskSchedulerTargetFps":60}"#).unwrap();
        apply_fps_unlock(144).unwrap();
        assert_eq!(
            read_json(&file),
            serde_json::json!({"FFlagKeep": true, "DFIntTaskSchedulerTargetFps": 144})
        );
    });
}

#[test]
fn b05_fps_unlock_replaces_an_unreadable_file_instead_of_failing() {
    with_home(|home| {
        let file = primary_settings(home);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "not json {{").unwrap();
        apply_fps_unlock(75).unwrap();
        assert_eq!(read_json(&file), serde_json::json!({"DFIntTaskSchedulerTargetFps": 75}));
    });
}

#[test]
fn b05_fps_unlock_uses_an_existing_file_in_the_second_location() {
    with_home(|home| {
        let second = home.join("Library/Roblox/ClientSettings/ClientAppSettings.json");
        std::fs::create_dir_all(second.parent().unwrap()).unwrap();
        std::fs::write(&second, r#"{"X":1}"#).unwrap();
        apply_fps_unlock(30).unwrap();
        assert_eq!(read_json(&second), serde_json::json!({"X": 1, "DFIntTaskSchedulerTargetFps": 30}));
        assert!(!primary_settings(home).exists(), "the first location must not be created");
    });
}

#[test]
fn b05_custom_settings_are_copied_verbatim() {
    with_home(|home| {
        let src = home.join("custom.json");
        let body = "{ \"FFlagA\":  true }\n";
        std::fs::write(&src, body).unwrap();
        copy_custom_client_settings(src.to_str().unwrap()).unwrap();
        assert_eq!(std::fs::read_to_string(primary_settings(home)).unwrap(), body);
    });
}

#[test]
fn b05_custom_settings_reject_missing_or_invalid_files_without_writing() {
    with_home(|home| {
        let err = copy_custom_client_settings(home.join("nope.json").to_str().unwrap()).unwrap_err();
        assert!(err.contains("does not exist"), "{err}");
        let bad = home.join("bad.json");
        std::fs::write(&bad, "{oops").unwrap();
        let err = copy_custom_client_settings(bad.to_str().unwrap()).unwrap_err();
        assert!(err.contains("not valid JSON"), "{err}");
        assert!(!primary_settings(home).exists());
    });
}

// ---- logs --------------------------------------------------------------------

fn touch(path: &Path, body: &str, age_secs: u64) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
    let t = SystemTime::now() - std::time::Duration::from_secs(age_secs);
    let f = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    f.set_modified(t).unwrap();
}

#[test]
fn b05_log_dirs_are_the_two_library_locations() {
    with_home(|home| {
        assert_eq!(
            candidate_log_dirs(),
            vec![home.join("Library/Logs/Roblox"), home.join("Library/Roblox/logs")]
        );
    });
}

#[test]
fn b05_latest_log_prefers_the_pid_in_the_name_then_the_newest() {
    with_home(|home| {
        let logs = home.join("Library/Logs/Roblox");
        touch(&logs.join("old_1111_last.log"), "a", 500);
        touch(&logs.join("mid_2222_last.log"), "b", 300);
        touch(&home.join("Library/Roblox/logs/new_3333.LOG"), "c", 10);
        touch(&logs.join("newest_notes.txt"), "d", 1);
        // PID match wins even though it is not the newest file.
        assert_eq!(latest_log_file_for_pid(1111).unwrap(), logs.join("old_1111_last.log"));
        // No match: the newest .log (extension case-insensitive, .txt ignored).
        assert_eq!(
            latest_log_file_for_pid(9999).unwrap(),
            home.join("Library/Roblox/logs/new_3333.LOG")
        );
    });
}

#[test]
fn b05_latest_log_with_several_pid_matches_takes_the_newest_of_them() {
    with_home(|home| {
        let logs = home.join("Library/Logs/Roblox");
        touch(&logs.join("a_42_x.log"), "a", 100);
        touch(&logs.join("b_42_y.log"), "b", 5);
        assert_eq!(latest_log_file_for_pid(42).unwrap(), logs.join("b_42_y.log"));
    });
}

#[test]
fn b05_latest_log_is_none_without_logs() {
    with_home(|_| assert!(latest_log_file_for_pid(1).is_none()));
}

#[test]
fn b05_read_log_delta_returns_only_new_text_and_moves_the_cursor() {
    with_home(|home| {
        let file = home.join("x.log");
        std::fs::write(&file, "line1\n").unwrap();
        let mut cursor = 0u64;
        assert_eq!(read_log_delta(&file, &mut cursor).unwrap(), "line1\n");
        assert_eq!(cursor, 6);
        assert_eq!(read_log_delta(&file, &mut cursor).unwrap(), "");
        std::fs::write(&file, "line1\nline2\n").unwrap();
        assert_eq!(read_log_delta(&file, &mut cursor).unwrap(), "line2\n");
        assert_eq!(cursor, 12);
    });
}

#[test]
fn b05_read_log_delta_restarts_when_the_file_shrank() {
    with_home(|home| {
        let file = home.join("y.log");
        std::fs::write(&file, "short").unwrap();
        let mut cursor = 500u64;
        assert_eq!(read_log_delta(&file, &mut cursor).unwrap(), "short");
        assert_eq!(cursor, 5);
    });
}

#[test]
fn b05_read_log_delta_errors_on_a_missing_file() {
    with_home(|home| {
        let mut cursor = 3u64;
        let err = read_log_delta(&home.join("gone.log"), &mut cursor).unwrap_err();
        assert!(err.starts_with("Open log failed"), "{err}");
        assert_eq!(cursor, 3);
    });
}

#[test]
fn b05_read_log_delta_tolerates_invalid_utf8_and_advances() {
    // Decision D4: a bad byte in the log must not stall the watcher.
    with_home(|home| {
        let file = home.join("z.log");
        std::fs::write(&file, b"ok \xFF\xFE end\n").unwrap();
        let mut cursor = 0u64;
        let text = read_log_delta(&file, &mut cursor).unwrap();
        assert!(text.starts_with("ok ") && text.ends_with(" end\n"), "{text:?}");
        assert!(text.contains('\u{FFFD}'));
        assert_eq!(cursor, 10);
    });
}

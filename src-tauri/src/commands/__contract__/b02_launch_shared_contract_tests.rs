//! B02 contract: the inherited helpers of `commands/launch_shared.rs` — job id
//! and private server resolution, client profile keys and the per-launch
//! client settings, the Multi Roblox answer of the launch, the Auto Rejoin
//! payloads and timers. See
//! docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md (§4.5, §7, §8.5,
//! §9). No network (private join only on codes that never need it), no
//! Roblox, temp settings files only.

use super::*;

include!("b02_source_scan.rs");

fn job(job_id: &str, join_vip: bool, link_code: &str) -> (String, bool, String) {
    let r = resolve_launch_job(job_id, join_vip, link_code);
    (r.job_id, r.join_vip, r.link_code)
}

fn s(text: &str) -> String {
    text.to_string()
}

#[test]
fn b02_job_id_resolution_table() {
    let share = "https://www.roblox.com/share?code=abcdef0123456789abcdef0123456789&type=Server";
    let cases: Vec<((&str, bool, &str), (String, bool, String))> = vec![
        (("123-abc", false, ""), (s("123-abc"), false, s(""))),
        (("  123-abc  ", false, ""), (s("123-abc"), false, s(""))),
        (("vip:ABC", false, ""), (s("ABC"), true, s("ABC"))),
        (("VIP: abc ", false, ""), (s("abc"), true, s("abc"))),
        (("vip:", false, ""), (s(""), false, s(""))),
        (("vip:a%20b", false, ""), (s("a%20b"), true, s("a b"))),
        ((share, false, ""), (s(share), false, s("abcdef0123456789abcdef0123456789"))),
        (("https://www.roblox.com/games/1/x?privateServerLinkCode=12345", false, ""), (s("https://www.roblox.com/games/1/x?privateServerLinkCode=12345"), false, s("12345"))),
        (("https://x/?linkCode=L1&a=b", false, ""), (s("https://x/?linkCode=L1&a=b"), false, s("L1"))),
        (("https://x/?privateServerLinkCode=111", false, "222"), (s("https://x/?privateServerLinkCode=111"), false, s("222"))),
        (("JOBX", true, ""), (s("JOBX"), true, s("JOBX"))),
        (("", true, ""), (s(""), false, s(""))),
        (("code=XYZ", false, ""), (s("code=XYZ"), false, s("XYZ"))),
        (("https://x/?code=XYZ", false, ""), (s("https://x/?code=XYZ"), false, s(""))),
        (("", false, "a%20b"), (s(""), false, s("a b"))),
        (("", false, "vip:Q"), (s(""), false, s("Q"))),
        (("https://x/?privateServerLinkCode=null&linkCode=undefined", false, ""), (s("https://x/?privateServerLinkCode=null&linkCode=undefined"), false, s(""))),
        (("https%3A%2F%2Fx%2F%3FlinkCode%3DDEEP", false, ""), (s("https%3A%2F%2Fx%2F%3FlinkCode%3DDEEP"), false, s("DEEP"))),
    ];
    for ((raw, vip, link), expected) in cases {
        assert_eq!(job(raw, vip, link), expected, "resolve_launch_job({raw:?}, {vip}, {link:?})");
    }
}

#[test]
fn b02_private_server_codes() {
    assert!(looks_like_access_code("a1-b_2-c3-d4-e5"));
    assert!(looks_like_access_code("  a-b-c-d-e  "));
    assert!(!looks_like_access_code("a-b-c-d"));
    assert!(!looks_like_access_code("a-b-c-d-e-f"));
    assert!(!looks_like_access_code("a-b--d-e"));
    assert!(!looks_like_access_code("a-b-c-d-e!"));
    assert!(!looks_like_access_code(""));
    assert!(looks_like_share_link_code("abcdef0123456789abcdef0123456789"));
    assert!(!looks_like_share_link_code("01234567890123456789012345678901"), "needs a letter");
    assert!(!looks_like_share_link_code("abcdef0123456789abcdef012345678"), "31 chars");
    assert!(!looks_like_share_link_code("ghijkl0123456789abcdef0123456789"), "not hex");
    assert_eq!(extract_place_id_from_url("https://www.roblox.com/GAMES/606849621/Name"), Some(606849621));
    assert_eq!(extract_place_id_from_url("https://www.roblox.com/games/0/x"), None);
    assert_eq!(extract_place_id_from_url("https://www.roblox.com/games/abc"), None);
    assert_eq!(extract_place_id_from_url("no place"), None);
    for share in ["https://x/share?code=1", "https://x/share-links?x", "roblox://navigation/share_links?x", "a?type=Server", "a?pid=server"] {
        assert!(looks_like_share_link(share), "{share}");
    }
    assert!(!looks_like_share_link("https://www.roblox.com/games/1"));
    assert_eq!(extract_query_param_value("a?Key=%20v%20#frag&x=1", "key"), Some(s("v")));
    assert_eq!(extract_query_param_value("a?key=&key=2", "key"), Some(s("2")), "empty values are skipped");
    assert_eq!(decode_url_component("%zz"), s("%zz"), "an invalid escape stays as it is");
    assert_eq!(strip_ascii_prefix("VIP:x", "vip:"), Some("x"));
    assert_eq!(strip_ascii_prefix("vi", "vip:"), None);
}

#[tokio::test]
async fn b02_private_join_without_the_network() {
    let launch = |job_id: &str, join_vip: bool, link_code: &str| ResolvedLaunchJob {
        job_id: job_id.into(),
        join_vip,
        link_code: link_code.into(),
    };
    // A five-part code is an access code, not a link code.
    let r = resolve_private_join("cookie", 10, &launch("", false, "a-b-c-d-e")).await.unwrap();
    assert_eq!((r.place_id, r.access_code.as_str(), r.link_code.as_str(), r.use_private_join), (10, "a-b-c-d-e", "", true));
    // A link whose job is a game URL takes that game.
    let r = resolve_private_join("cookie", 10, &launch("https://www.roblox.com/games/999/x?privateServerLinkCode=12345", false, "12345")).await.unwrap();
    assert_eq!((r.place_id, r.link_code.as_str(), r.use_private_join), (999, "12345", true));
    // VIP asked without any code still joins privately.
    let r = resolve_private_join("cookie", 10, &launch("", true, "")).await.unwrap();
    assert_eq!((r.place_id, r.use_private_join), (10, true));
    // Nothing private: the place is kept and the join is public.
    let r = resolve_private_join("cookie", 10, &launch("https://www.roblox.com/games/999/x", false, "")).await.unwrap();
    assert_eq!((r.place_id, r.use_private_join, r.access_code.as_str(), r.link_code.as_str()), (10, false, "", ""));
}

fn temp_settings(tag: &str) -> (SettingsStore, std::path::PathBuf) {
    let path = std::env::temp_dir().join(format!(
        "b02-shared-{tag}-{}-{}.ini",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    (SettingsStore::new(path.clone()), path)
}

#[test]
fn b02_client_profile_keys() {
    use LaunchClientProfile::*;
    assert_eq!(profile_key(Normal, "N", "P", "B"), "N");
    assert_eq!(profile_key(BottingPlayer, "N", "P", "B"), "P");
    assert_eq!(profile_key(BottingBot, "N", "P", "B"), "B");
    assert!(shared_client_profile(None), "absent = shared");
    assert!(shared_client_profile(Some("true")));
    assert!(!shared_client_profile(Some("false")));
    assert!(!shared_client_profile(Some("TRUE")), "only the exact text true");

    let (settings, path) = temp_settings("profile");
    settings.set("General", "BottingUseSharedClientProfile", "true").unwrap();
    assert!(matches!(effective_launch_profile(&settings, BottingBot), Normal));
    settings.set("General", "BottingUseSharedClientProfile", "false").unwrap();
    assert!(matches!(effective_launch_profile(&settings, BottingBot), BottingBot));
    assert!(matches!(effective_launch_profile(&settings, Normal), Normal));
    settings.set("General", "BottingPlayerStartRobloxMinimized", "true").unwrap();
    settings.set("General", "StartRobloxMinimized", "false").unwrap();
    assert!(start_minimized_for_profile(&settings, BottingPlayer));
    assert!(!start_minimized_for_profile(&settings, Normal));
    settings.set("General", "BottingBotCustomClientSettings", "C:\\x.json").unwrap();
    assert_eq!(custom_client_settings_path(&settings, BottingBot), "C:\\x.json");
    let _ = std::fs::remove_file(path);
}

#[test]
fn b02_global_window_size() {
    use LaunchClientProfile::*;
    let (settings, path) = temp_settings("window");
    settings.set("General", "OverrideClientWindowSize", "false").unwrap();
    assert_eq!(global_window_size(&settings, Normal), None);
    settings.set("General", "OverrideClientWindowSize", "true").unwrap();
    settings.set("General", "ClientWindowWidth", "").unwrap();
    settings.set("General", "ClientWindowHeight", "").unwrap();
    assert_eq!(global_window_size(&settings, Normal), Some((1280, 720)), "missing size = 1280x720");
    settings.set("General", "ClientWindowWidth", "800").unwrap();
    settings.set("General", "ClientWindowHeight", "0").unwrap();
    assert_eq!(global_window_size(&settings, Normal), None, "a zero side means no size");
    settings.set("General", "BottingBotOverrideClientWindowSize", "true").unwrap();
    settings.set("General", "BottingBotClientWindowWidth", "640").unwrap();
    settings.set("General", "BottingBotClientWindowHeight", "480").unwrap();
    assert_eq!(global_window_size(&settings, BottingBot), Some((640, 480)));
    let _ = std::fs::remove_file(path);
}

#[test]
fn b02_client_settings_of_a_launch() {
    use LaunchClientProfile::*;
    let (settings, path) = temp_settings("overrides");
    for (key, value) in [
        ("UnlockFPS", "true"),
        ("MaxFPSValue", ""),
        ("OverrideClientVolume", "true"),
        ("ClientVolume", "7"),
        ("OverrideClientGraphics", "true"),
        ("ClientGraphicsLevel", "15"),
        ("OverrideClientWindowSize", "true"),
        ("ClientWindowWidth", "1000"),
        ("ClientWindowHeight", "700"),
    ] {
        settings.set("General", key, value).unwrap();
    }
    let o = windows_client_overrides(&settings, true, Normal, None);
    assert_eq!(o.max_fps, Some(120), "missing MaxFPSValue = 120");
    assert_eq!(o.master_volume, Some(1.0), "volume is clamped to 0..1");
    assert_eq!(o.graphics, Some(GraphicsQuality::Level(10)), "graphics clamped to 1..10");
    assert_eq!(o.window_size, Some((1000, 700)));
    assert_eq!((o.fullscreen, o.maximized), (None, false));
    assert_eq!(o.from_account, AccountSourced::default());

    settings.set("General", "ClientVolume", "").unwrap();
    settings.set("General", "ClientGraphicsLevel", "0").unwrap();
    settings.set("General", "MaxFPSValue", "-1").unwrap();
    let o = windows_client_overrides(&settings, true, Normal, None);
    assert_eq!(o.master_volume, Some(0.5), "missing volume = 0.5");
    assert_eq!(o.graphics, None, "level 0 = leave it");
    assert_eq!(o.max_fps, None);

    // The account's exception goes on top, field by field.
    let account = AccountClientOverrides {
        max_fps: Some(240),
        master_volume: Some(0.2),
        fullscreen: Some(true),
        ..AccountClientOverrides::default()
    };
    let o = windows_client_overrides(&settings, true, Normal, Some(&account));
    assert_eq!((o.max_fps, o.master_volume, o.fullscreen), (Some(240), Some(0.2), Some(true)));
    assert_eq!(o.window_size, None, "fullscreen without its own size drops the global size");
    assert_eq!(o.from_account, AccountSourced { fps: true, volume: true, graphics: false, window: true });

    let maximized = AccountClientOverrides { maximized: true, fullscreen: Some(false), ..AccountClientOverrides::default() };
    let o = windows_client_overrides(&settings, true, Normal, Some(&maximized));
    assert_eq!((o.fullscreen, o.window_size, o.maximized), (Some(false), None, true));

    // An own ClientAppSettings.json: nobody touches the FPS and no fast flags.
    let o = windows_client_overrides(&settings, false, Normal, Some(&account));
    assert_eq!(o.max_fps, None);
    assert!(o.fast_flags.is_none() && o.fast_flags_source.file_replaced);
    let off = AccountClientOverrides { fast_flags: Some(AccountFastFlags::Off), ..AccountClientOverrides::default() };
    let o = windows_client_overrides(&settings, true, Normal, Some(&off));
    assert!(o.fast_flags.is_none() && o.fast_flags_source.off);
    let _ = std::fs::remove_file(path);
}

#[test]
fn b02_auto_rejoin_timers_and_refusals() {
    assert_eq!(backoff_delay_seconds(10, 1, 5), 10);
    assert_eq!(backoff_delay_seconds(10, 3, 5), 40);
    assert_eq!(backoff_delay_seconds(10, 9, 2), 40, "the exponent stops at retry_max");
    assert_eq!(backoff_delay_seconds(10, 0, 0), 10, "retry 0 counts as the first");
    assert_eq!(backoff_delay_seconds(1, 1, 5), 5, "never below 5 s");
    assert_eq!(backoff_delay_seconds(100, 20, 20), 300, "never above 300 s");
    for refused in ["HTTP 429", "Too Many Requests", "Authentication failed", "Authentifizierung fehlgeschlagen"] {
        assert!(is_429_related_error(refused), "{refused}");
    }
    assert!(!is_429_related_error("403 forbidden"));
    for title in ["Authentication Failed", "Fehlercode: 429", "Error Code: 429", "authentifizierung fehlgeschlagen"] {
        assert!(title_looks_auth_failure(title), "{title}");
    }
    assert!(!title_looks_auth_failure("Roblox"));
}

#[tokio::test]
async fn b02_launch_slot_and_pid_wait() {
    let mut last = None;
    let started = std::time::Instant::now();
    wait_for_launch_slot(&mut last, 60).await;
    assert!(started.elapsed() < std::time::Duration::from_millis(500), "the first launch never waits");
    assert!(last.is_some());
    let before = platform::windows::get_roblox_pids();
    assert_eq!(wait_for_new_roblox_pid(&before, std::time::Duration::ZERO).await, None, "no new client: nothing");
    assert!(now_ms() > 1_700_000_000_000);
}

#[test]
fn b02_multi_roblox_answer_of_the_launch() {
    assert_eq!(LAUNCH_ANYWAY_WAIT, std::time::Duration::from_secs(120));
    let production = b02_no_comments(&b02_production(&b02_read("commands/launch_shared.rs")));
    let ensure = b02_body(&production, "async fn ensure_multi_roblox_enabled(");
    let order = [
        "set_singleton_reservation_enabled(reserve_singleton_event)",
        "enable_multi_roblox_checked",
        "launch_anyway_question(",
        "\"multi-roblox-confirm\"",
        "lock_roblox_cookies()",
        "held_event_response(",
    ];
    let mut last = 0;
    for step in order {
        let at = b02_pos(ensure, step, "ensure_multi_roblox_enabled");
        assert!(at >= last, "`{step}` is out of order");
        last = at;
    }
    assert!(ensure.contains("run_off_worker("), "the handle scan runs off the async worker");
    assert!(ensure.contains("MULTI_ROBLOX_LAUNCHED_ANYWAY"), "a yes goes on with the warning");
    for message in [
        "\"A Roblox client is already running. Close it or enable Auto-close Roblox for Multi-Roblox in settings.\"",
        "\"The legacy Roblox Account Manager is running and holds the Roblox singleton mutex. Close it before launching from this app.\"",
        "\"Could not acquire the Roblox singleton mutex. Another program may be holding it. Close any Roblox-related tools and try again.\"",
    ] {
        assert!(b02_squash(ensure).contains(&b02_squash(message)), "message changed: {message}");
    }
    // The "turn Multi Roblox on?" question never refuses: it returns nothing.
    let ask = b02_body(&production, "pub(crate) async fn ask_enable_multi_roblox(");
    assert!(ask.contains("\"multi-roblox-off-confirm\"") && ask.contains("\"accounts\"") && ask.contains("\"open\""));
    assert!(b02_squash(ask).contains("accounts:usize){"), "ask_enable_multi_roblox returns ()");
    assert!(should_ask_enable_multi_roblox(false, None, 2));
    assert!(!should_ask_enable_multi_roblox(false, Some(" false "), 5));
    assert!(!should_ask_enable_multi_roblox(true, None, 5));
    assert!(!should_ask_enable_multi_roblox(false, None, 1));
}

#[test]
fn b02_events_of_the_launch_helpers() {
    let production = b02_production(&b02_read("commands/launch_shared.rs"));
    for event in [
        "\"launch-log\"",
        "\"account-moderated\"",
        "\"account-session-dead\"",
        "\"multi-roblox-confirm\"",
        "\"multi-roblox-off-confirm\"",
        "\"outdated-version-confirm\"",
        "\"roblox-optimization-warning\"",
        "\"botting-status\"",
    ] {
        assert!(production.contains(event), "event {event}");
    }
    let launch = b02_production(&b02_read("commands/launch.rs"));
    for event in ["\"launch-queue\"", "\"launch-progress\"", "\"launch-complete\"", "\"isolation-report\"", "\"version-conflict\""] {
        assert!(launch.contains(event), "event {event}");
    }
    assert_eq!(MODERATED_GROUP, "moderadas");
    assert!(is_moderated_error("User is MODERATED") && is_moderated_error("x is banned") && is_moderated_error("account has been closed"));
    assert!(!is_moderated_error("timeout"));
}

#[test]
fn b02_auto_rejoin_status_payload() {
    let value = serde_json::to_value(BottingStatusPayload {
        accounts: vec![BottingAccountStatusPayload { user_id: 1, phase: "running".into(), ..Default::default() }],
        ..Default::default()
    })
    .unwrap();
    let keys: std::collections::BTreeSet<&str> = value.as_object().unwrap().keys().map(String::as_str).collect();
    let expected: std::collections::BTreeSet<&str> = [
        "active",
        "startedAtMs",
        "placeId",
        "jobId",
        "launchData",
        "intervalMinutes",
        "intervalMaxMinutes",
        "launchDelaySeconds",
        "launchDelayMaxSeconds",
        "playerGraceMinutes",
        "playerUserIds",
        "userIds",
        "accounts",
        "revision",
    ]
    .into_iter()
    .collect();
    assert_eq!(keys, expected);
    let account_keys: std::collections::BTreeSet<&str> = value["accounts"][0].as_object().unwrap().keys().map(String::as_str).collect();
    let expected_account: std::collections::BTreeSet<&str> = [
        "userId",
        "isPlayer",
        "disconnected",
        "phase",
        "retryCount",
        "nextRestartAtMs",
        "playerGraceUntilMs",
        "lastError",
    ]
    .into_iter()
    .collect();
    assert_eq!(account_keys, expected_account);
    let status = current_botting_status();
    assert!(status.revision > 0, "every status gets a growing revision");
}

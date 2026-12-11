//! B06 contract: Auto Rejoin (`commands/botting.rs`, "botting" inside the
//! code, "Auto Rejoin" on screen). See
//! docs/gpl-rewrite/specs/B06-autorejoin-watcher-afk.md. Must keep passing
//! after the rewrite, in both editions.
//!
//! Declared at the end of `commands/botting.rs`, which `lib.rs` pulls in with
//! `include!`, so `super` is the crate root and the names used below are the
//! seam the spec lists in §1.

use super::*;

include!("b06_source_scan.rs");

fn botting_src() -> String {
    b06_production(&b06_read("commands/botting.rs"))
}

// ---- selection and roles ------------------------------------------------------

#[test]
fn b06_selection_keeps_the_first_occurrence_in_order() {
    assert_eq!(dedupe_preserving_order(vec![30, 10, 30, 20, 10]), vec![30, 10, 20]);
    assert_eq!(dedupe_preserving_order(vec![]), Vec::<i64>::new());
    // Not a filter: odd ids stay (membership is checked elsewhere).
    assert_eq!(dedupe_preserving_order(vec![0, -1, 0, i64::MAX]), vec![0, -1, i64::MAX]);
}

#[test]
fn b06_one_account_is_enough_and_none_is_refused() {
    assert_eq!(botting_selection(vec![7]), Ok(vec![7]));
    assert_eq!(botting_selection(vec![7, 7, 3]), Ok(vec![7, 3]));
    assert_eq!(
        botting_selection(vec![]),
        Err("Select at least one account for Auto Rejoin".to_string())
    );
}

#[cfg(target_os = "windows")]
#[test]
fn b06_a_main_account_must_be_one_of_the_selected() {
    let set = botting_player_set(&[1, 2, 3], vec![3, 1, 3]).unwrap();
    let mut got: Vec<i64> = set.into_iter().collect();
    got.sort();
    assert_eq!(got, vec![1, 3]);
    assert!(botting_player_set(&[1, 2], vec![]).unwrap().is_empty());
    assert_eq!(
        botting_player_set(&[1, 2], vec![9]).unwrap_err(),
        "Main Account must be one of the selected accounts"
    );
}

#[cfg(target_os = "windows")]
#[test]
fn b06_row_actions_map_to_disconnect_close_and_restart() {
    // (disconnect, close, restart client keeping the schedule, restart loop)
    let table = [
        (BottingAccountAction::Disconnect, (true, false, false, false)),
        (BottingAccountAction::Close, (false, true, false, false)),
        (BottingAccountAction::CloseDisconnect, (true, true, false, false)),
        (BottingAccountAction::RestartClient, (false, true, true, false)),
        (BottingAccountAction::RestartLoop, (false, true, false, true)),
    ];
    for (action, want) in table {
        assert_eq!(botting_action_flags(&action), want, "{action:?}");
    }
}

#[test]
fn b06_row_action_wire_names_are_the_camel_case_the_screen_sends() {
    let ok = |s: &str| serde_json::from_str::<BottingAccountAction>(s).is_ok();
    for name in ["\"disconnect\"", "\"close\"", "\"closeDisconnect\"", "\"restartClient\"", "\"restartLoop\""] {
        assert!(ok(name), "{name} must parse");
    }
    for name in ["\"CloseDisconnect\"", "\"close_disconnect\"", "\"Close\"", "\"\"", "null", "\"kill\""] {
        assert!(!ok(name), "{name} must be refused");
    }
}

// ---- timing ----------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn b06_settings(tag: &str, pairs: &[(&str, &str)]) -> SettingsStore {
    let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
    let store = SettingsStore::new(std::env::temp_dir().join(format!("b06-botting-{tag}-{nanos}.ini")));
    for (k, v) in pairs {
        store.set("General", k, v).unwrap();
    }
    store
}

#[cfg(target_os = "windows")]
#[test]
fn b06_retry_settings_come_from_the_ini_with_defaults_and_ranges() {
    // (retry max, retry base seconds, default main grace minutes)
    assert_eq!(botting_retry_config(&b06_settings("defaults", &[])), (6, 8, 15));
    let high = b06_settings(
        "high",
        &[("BottingRetryMax", "999"), ("BottingRetryBaseSeconds", "999"), ("BottingPlayerGraceMinutes", "999")],
    );
    assert_eq!(botting_retry_config(&high), (20, 120, 90));
    let low = b06_settings(
        "low",
        &[("BottingRetryMax", "-3"), ("BottingRetryBaseSeconds", "0"), ("BottingPlayerGraceMinutes", "0")],
    );
    assert_eq!(botting_retry_config(&low), (1, 5, 1));
    let junk = b06_settings("junk", &[("BottingRetryMax", "lots"), ("BottingRetryBaseSeconds", "8.5")]);
    assert_eq!(botting_retry_config(&junk), (6, 8, 15));
}

#[cfg(target_os = "windows")]
#[test]
fn b06_interval_is_10_to_480_minutes_and_launch_spacing_5_to_120_seconds() {
    for (raw, want) in [(i64::MIN, 10), (-1, 10), (0, 10), (9, 10), (10, 10), (19, 19), (480, 480), (481, 480), (i64::MAX, 480)] {
        assert_eq!(clamp_botting_interval_minutes(raw), want, "interval {raw}");
    }
    for (raw, want) in [(i64::MIN, 5), (0, 5), (4, 5), (5, 5), (20, 20), (120, 120), (121, 120), (i64::MAX, 120)] {
        assert_eq!(clamp_botting_launch_delay_seconds(raw), want, "delay {raw}");
    }
}

#[test]
fn b06_random_option_top_is_zero_unless_above_the_minimum() {
    for (req, min, want) in [(None, 19, 0), (Some(0), 19, 0), (Some(-5), 19, 0), (Some(19), 19, 0), (Some(12), 19, 0), (Some(30), 19, 30), (Some(9_999), 19, 480)] {
        assert_eq!(botting_interval_max_minutes(req, min), want, "interval max {req:?}/{min}");
    }
    for (req, min, want) in [(None, 20, 0), (Some(0), 20, 0), (Some(20), 20, 0), (Some(7), 20, 0), (Some(45), 20, 45), (Some(9_999), 20, 120)] {
        assert_eq!(botting_launch_delay_max_seconds(req, min), want, "delay max {req:?}/{min}");
    }
}

#[cfg(target_os = "windows")]
fn b06_config(interval: u64, interval_max: u64, delay: u64, delay_max: u64) -> BottingConfig {
    BottingConfig {
        user_ids: vec![1, 2],
        place_id: 1,
        job_id: String::new(),
        launch_data: String::new(),
        player_user_ids: HashSet::new(),
        interval_minutes: interval,
        interval_max_minutes: interval_max,
        launch_delay_seconds: delay,
        launch_delay_max_seconds: delay_max,
        retry_max: 6,
        retry_base_seconds: 8,
        player_grace_minutes: 15,
        adopt_running: false,
    }
}

#[cfg(target_os = "windows")]
#[test]
fn b06_each_rejoin_rolls_its_interval_and_each_launch_its_spacing() {
    let fixed = b06_config(19, 0, 20, 0);
    for _ in 0..40 {
        assert_eq!(fixed.roll_interval_ms(), 19 * 60_000);
        assert_eq!(fixed.roll_launch_delay_seconds(), 20);
    }
    let random = b06_config(10, 480, 5, 120);
    let intervals: Vec<i64> = (0..300).map(|_| random.roll_interval_ms()).collect();
    assert!(intervals.iter().all(|v| (10 * 60_000..=480 * 60_000).contains(v)));
    assert!(intervals.iter().all(|v| v % 60_000 == 0), "whole minutes");
    assert!(intervals.iter().any(|v| *v != intervals[0]));
    let delays: Vec<u64> = (0..300).map(|_| random.roll_launch_delay_seconds()).collect();
    assert!(delays.iter().all(|v| (5..=120).contains(v)));
    assert!(delays.iter().any(|v| *v != delays[0]));
}

#[cfg(target_os = "windows")]
#[test]
fn b06_main_grace_uses_the_default_for_zero_and_clamps_1_to_90() {
    assert_eq!(resolve_player_grace_minutes(0, 15), 15);
    assert_eq!(resolve_player_grace_minutes(-30, 42), 42);
    assert_eq!(resolve_player_grace_minutes(1, 15), 1);
    assert_eq!(resolve_player_grace_minutes(30, 15), 30);
    assert_eq!(resolve_player_grace_minutes(91, 15), 90);
}

#[cfg(target_os = "windows")]
#[test]
fn b06_backoff_doubles_from_the_base_within_5_to_300_seconds() {
    // Shared helper (launch_shared.rs, out of the batch) the cycle relies on.
    assert_eq!(backoff_delay_seconds(8, 1, 6), 8);
    assert_eq!(backoff_delay_seconds(8, 2, 6), 16);
    assert_eq!(backoff_delay_seconds(8, 3, 6), 32);
    assert_eq!(backoff_delay_seconds(8, 10, 6), 300);
    assert_eq!(backoff_delay_seconds(1, 1, 6), 5);
}

#[cfg(target_os = "windows")]
#[test]
fn b06_rate_limit_waits_at_least_45_seconds_and_two_launch_slots() {
    assert_eq!(botting_429_delay_seconds(8, 20), 45);
    assert_eq!(botting_429_delay_seconds(-100, 5), 45);
    assert_eq!(botting_429_delay_seconds(45, 120), 240);
    assert_eq!(botting_429_delay_seconds(300, 120), 300);
    assert_eq!(botting_429_delay_seconds(i64::MAX, 10), i64::MAX);
    // Shared classifier the cycle uses to decide it was a rate limit.
    assert!(is_429_related_error("Roblox authentication failed (429) while joining"));
    assert!(is_429_related_error("Too Many Requests"));
    assert!(!is_429_related_error("Timed out waiting for Roblox process after launch"));
}

#[cfg(target_os = "windows")]
#[test]
fn b06_a_client_that_will_not_close_retries_in_6_to_300_seconds() {
    assert_eq!(botting_close_failure_delay_seconds(5, 1, 6, 1), 6);
    assert_eq!(botting_close_failure_delay_seconds(5, 1, 6, 60), 120);
    assert_eq!(botting_close_failure_delay_seconds(8, 3, 6, 5), 32);
    assert_eq!(botting_close_failure_delay_seconds(120, 20, 20, 120), 300);
    assert_eq!(botting_close_failure_delay_seconds(5, 1, 6, u64::MAX), 300);
}

#[cfg(target_os = "windows")]
#[test]
fn b06_an_added_account_waits_an_interval_if_running_else_one_launch_slot() {
    assert_eq!(botting_add_schedule(true, 1_000, 60_000, 5_000), ("running", Some(61_000)));
    assert_eq!(botting_add_schedule(false, 1_000, 60_000, 5_000), ("queued", Some(6_000)));
    assert_eq!(botting_add_schedule(true, i64::MAX, 60_000, 5_000).1, Some(i64::MAX));
    assert_eq!(botting_add_schedule(false, i64::MAX, 1, i64::MAX).1, Some(i64::MAX));
}

#[cfg(target_os = "windows")]
#[test]
fn b06_first_pass_adopts_running_clients_and_never_touches_disconnected() {
    use BottingFirstPass::*;
    // (adopt_running, has_running_client, disconnected)
    assert_eq!(botting_first_pass(true, true, false), Adopt);
    assert_eq!(botting_first_pass(true, false, false), Launch);
    assert_eq!(botting_first_pass(false, true, false), Launch);
    assert_eq!(botting_first_pass(false, false, false), Launch);
    for adopt in [true, false] {
        for running in [true, false] {
            assert_eq!(botting_first_pass(adopt, running, true), Disconnected);
        }
    }
}

#[cfg(target_os = "windows")]
#[test]
fn b06_the_tracker_learns_the_version_only_on_old_join() {
    let v = || Some("LIVE:version-abc".to_string());
    assert_eq!(botting_tracked_version(true, v()), v());
    assert_eq!(botting_tracked_version(true, None), None);
    assert_eq!(botting_tracked_version(false, v()), None);
    assert_eq!(botting_tracked_version(false, None), None);
}

#[test]
fn b06_a_client_that_died_by_itself_comes_back_in_10s_or_60s_if_it_keeps_dying() {
    assert_eq!(BOTTING_CRASH_RESTART_MS, 10_000);
    assert_eq!(BOTTING_CRASH_LOOP_RESTART_MS, 60_000);
    assert_eq!(BOTTING_CRASH_LOOP_LIVED_MS, 300_000);
    // (pid seen open before, closed by the app, closed as unhealthy)
    assert!(!botting_client_died(None, false, false), "never seen open: may still be starting");
    assert!(botting_client_died(Some(10), false, false));
    assert!(!botting_client_died(Some(10), true, false), "the app (or the user through it) closed it");
    assert!(botting_client_died(Some(10), true, true), "the Watcher closed it as unhealthy: counts as a crash");
    assert_eq!(botting_crash_restart_delay_ms(299_999), 60_000);
    assert_eq!(botting_crash_restart_delay_ms(300_000), 10_000);
    assert_eq!(botting_crash_restart_delay_ms(10 * 60_000), 10_000);
}

// ---- status payload ----------------------------------------------------------------

#[test]
fn b06_without_a_session_the_status_is_inactive_and_empty() {
    let status = get_botting_mode_status().unwrap();
    let json = serde_json::to_value(&status).unwrap();
    let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "accounts",
            "active",
            "intervalMaxMinutes",
            "intervalMinutes",
            "jobId",
            "launchData",
            "launchDelayMaxSeconds",
            "launchDelaySeconds",
            "placeId",
            "playerGraceMinutes",
            "playerUserIds",
            // E2E de 15/11/2026: a tela descarta o status mais velho por este número.
            "revision",
            "startedAtMs",
            "userIds",
        ]
    );
    assert_eq!(json["active"], false);
    assert!(json["startedAtMs"].is_null());
    assert_eq!(json["userIds"], serde_json::json!([]));
    assert_eq!(json["accounts"], serde_json::json!([]));

    let row = serde_json::to_value(BottingAccountStatusPayload::default()).unwrap();
    let mut row_keys: Vec<&str> = row.as_object().unwrap().keys().map(String::as_str).collect();
    row_keys.sort();
    assert_eq!(
        row_keys,
        vec!["disconnected", "isPlayer", "lastError", "nextRestartAtMs", "phase", "playerGraceUntilMs", "retryCount", "userId"]
    );
}

// ---- IPC, events and registration ---------------------------------------------------

#[test]
fn b06_command_names_and_ipc_arguments() {
    let src = botting_src();
    let pair = |a: &str, b: &str| (a.to_string(), b.to_string());

    let (p, ret) = b06_command(&src, "start_botting_mode");
    assert_eq!(
        b06_ipc(&p),
        vec![
            pair("user_ids", "Vec<i64>"),
            pair("place_id", "i64"),
            pair("job_id", "String"),
            pair("launch_data", "String"),
            pair("player_user_ids", "Vec<i64>"),
            pair("interval_minutes", "i64"),
            pair("launch_delay_seconds", "i64"),
            pair("player_grace_minutes", "i64"),
            pair("adopt_running", "Option<bool>"),
            pair("interval_max_minutes", "Option<i64>"),
            pair("launch_delay_max_seconds", "Option<i64>"),
        ]
    );
    assert_eq!(ret, "->Result<BottingStatusPayload,String>");

    let (p, ret) = b06_command(&src, "stop_botting_mode");
    assert_eq!(b06_ipc(&p), vec![pair("close_bot_accounts", "bool")]);
    assert_eq!(ret, "->Result<(),String>");

    let (p, ret) = b06_command(&src, "get_botting_mode_status");
    assert!(b06_ipc(&p).is_empty());
    assert_eq!(ret, "->Result<BottingStatusPayload,String>");

    let (p, ret) = b06_command(&src, "add_botting_accounts");
    assert_eq!(b06_ipc(&p), vec![pair("user_ids", "Vec<i64>")]);
    assert_eq!(ret, "->Result<BottingStatusPayload,String>");

    let (p, ret) = b06_command(&src, "set_botting_player_accounts");
    assert_eq!(b06_ipc(&p), vec![pair("player_user_ids", "Vec<i64>")]);
    assert_eq!(ret, "->Result<BottingStatusPayload,String>");

    let (p, ret) = b06_command(&src, "botting_account_action");
    assert_eq!(b06_ipc(&p), vec![pair("user_id", "i64"), pair("action", "BottingAccountAction")]);
    assert_eq!(ret, "->Result<BottingStatusPayload,String>");
}

#[test]
fn b06_commands_stay_registered() {
    let lib = b06_read("lib.rs");
    assert!(lib.contains("include!(\"commands/botting.rs\");"));
    for cmd in [
        "start_botting_mode",
        "stop_botting_mode",
        "get_botting_mode_status",
        "add_botting_accounts",
        "set_botting_player_accounts",
        "botting_account_action",
    ] {
        assert!(lib.contains(&format!("{cmd},")), "{cmd} not registered in lib.rs");
    }
}

#[test]
fn b06_events_the_screen_listens_to() {
    let src = botting_src();
    // `botting-status` is emitted through `emit_botting_status` (launch_shared.rs).
    assert!(src.contains("emit_botting_status("));
    let shared = b06_read("commands/launch_shared.rs");
    assert!(shared.contains("\"botting-status\""));
    for event in ["\"botting-account-cycle\"", "\"botting-stopped\""] {
        assert!(src.contains(event), "{event} is not emitted any more");
    }
    // `{ userId, ok, error }` on every finished cycle.
    let literals = b06_literals(&src);
    for key in ["userId", "ok", "error"] {
        assert!(literals.iter().any(|l| l == key), "cycle payload key {key} missing");
    }
}

/// Console lines are translated by their English text (log_msg keys in
/// src/locales/*/common.json, batch B18): the exact phrases stay.
#[test]
fn b06_console_phrases_stay_word_for_word() {
    let literals = b06_literals(&botting_src());
    for phrase in [
        "Auto Rejoin started — {{accounts}} account(s), place {{placeId}}, {{minutes}} min cycle, {{seconds}}s between launches",
        "Auto Rejoin is now off",
        "Joined the game through the Auto Rejoin cycle",
        "unknown error",
        "Roblox rate limit (attempt {{attempt}}) — trying again in {{seconds}}s: {{reason}}",
        "Cycle failed (attempt {{attempt}}) — trying again in {{seconds}}s: {{reason}}",
        "Cycle failed: {{reason}}",
        "The client closed by itself: restarting the account in {{seconds}}s",
        "Restarting the account (restart #{{number}} this session)",
        "The previous client did not close in time{{pidHint}} — trying again in {{seconds}}s",
    ] {
        assert!(literals.iter().any(|l| l == phrase), "console phrase changed or gone: {phrase}");
    }
    for source in ["rejoin", "rejoin-retry"] {
        assert!(literals.iter().any(|l| l == source), "console source {source} missing");
    }
}

/// Errors the screen shows (toasts) or other code matches.
#[test]
fn b06_error_messages_stay_word_for_word() {
    let literals = b06_literals(&botting_src());
    for message in [
        "Place ID must be greater than 0",
        "Auto Rejoin is off",
        "Select at least one account to add",
        "Auto Rejoin already has every selected account",
        "Main Account must be one of the Auto Rejoin accounts",
        "Account is not part of the current Auto Rejoin session",
        "Main accounts cannot be disconnected; remove them from Main Accounts first",
        "Account runtime is missing for the current Auto Rejoin session",
        "Previous Roblox instance did not close before relaunch",
        "Timed out waiting for Roblox process after launch",
        "Roblox authentication failed (429) while joining",
        "Auto Rejoin is only supported on Windows",
    ] {
        assert!(literals.iter().any(|l| l.starts_with(message)), "error message changed or gone: {message}");
    }
}

/// The feature is "Auto Rejoin" on screen; "botting" is only the internal name.
#[test]
fn b06_no_screen_text_says_botting() {
    let leaks: Vec<String> = b06_literals(&botting_src())
        .into_iter()
        .filter(|l| b06_whole_word(l, "Botting") || (l.contains(' ') && b06_whole_word(&l.to_lowercase(), "botting")))
        .collect();
    assert!(leaks.is_empty(), "screen text still says the internal name: {leaks:#?}");
}

/// The cycle feeds the launch queue's version-conflict guard: the client it
/// opens is tracked with the version from `botting_tracked_version`, never
/// with a bare `track` that says nothing about the build.
#[test]
fn b06_the_cycle_tracks_the_client_with_its_version() {
    let src = botting_src();
    let cycle = b06_fn_body(&src, "launch_account_for_cycle");
    assert!(cycle.contains("track_with_version("));
    assert!(cycle.contains("botting_tracked_version("));
    assert!(!cycle.contains(".track("), "a bare track hides the build from the conflict guard");
    // Session lines (start/stop) belong to no account.
    assert!(src.contains("emit_session_log("));
    assert!(src.contains("emit_launch_log("));
}

// ---- safety: Auto Rejoin only ever closes its own alts -----------------------------

#[test]
fn b06_auto_rejoin_never_closes_clients_wholesale() {
    let src = botting_src();
    for closer in B06_WHOLESALE_CLOSERS {
        assert!(!src.contains(closer), "Auto Rejoin must not call {closer}");
    }
    // Multi Roblox in the cycle: nobody to ask, so it never asks nor closes on
    // its own (the confirm argument is `None`).
    let cycle = b06_fn_body(&src, "launch_account_for_cycle");
    let call = &cycle[cycle.find("ensure_multi_roblox_enabled(").expect("Multi Roblox in the cycle")..];
    let call = &call[..call.find(".await").unwrap()];
    assert!(call.replace(char::is_whitespace, "").ends_with(",None,QuestionOwner::Pc)"), "the cycle must not prompt: {call}");
}

#[test]
fn b06_stop_and_close_only_closes_the_alts_of_this_session() {
    let src = botting_src();
    // The command is a thin wrapper; the stop itself is shared with the phone (`stop_botting_with`).
    let stop = b06_fn_body(&src, "stop_botting_with");
    assert!(stop.contains("close_bot_accounts"));
    assert!(stop.contains("player_user_ids"), "mains are never closed by Stop + Close");
    assert!(stop.contains("kill_for_user("), "one tracked account at a time");
    for wide in ["get_roblox_pids", "get_all()", "kill_all"] {
        assert!(!stop.contains(wide), "Stop + Close must not look at clients outside the session ({wide})");
    }
}

#[test]
fn b06_every_close_in_auto_rejoin_targets_one_tracked_account() {
    let src = botting_src();
    let closes = ["kill_for_user(", "kill_for_user_async(", "kill_for_user_graceful_async("];
    let total: usize = closes.iter().map(|c| src.matches(c).count()).sum();
    assert!(total >= 4, "expected the relaunch, the 429 window, Stop + Close and the row actions: {total}");
    // Each close names one account (`uid`/`user_id`), never a pid or a list.
    for c in closes {
        for (at, _) in src.match_indices(c) {
            let arg = &src[at + c.len()..];
            let arg = arg[..arg.find(|ch| ch == ',' || ch == ')').unwrap()].trim().trim_start_matches('*');
            assert!(matches!(arg, "uid" | "user_id"), "{c}{arg}: must close one account's tracked client");
        }
    }
}

// ---- owner decisions of 15/11/2026 (spec §14) ----------------------------------------

/// D7: the screen calls the role "main account", never "Player Account".
#[test]
fn b06_d7_no_message_calls_the_main_a_player_account() {
    let leaks: Vec<String> = b06_literals(&botting_src())
        .into_iter()
        .filter(|l| l.to_lowercase().contains("player account"))
        .collect();
    assert!(leaks.is_empty(), "the role is \"main\" on screen: {leaks:#?}");
}

/// D3: once Stop (or Stop + Close) is pressed, a launch the cycle had already
/// started must not leave a client behind. The client it opens anyway is
/// closed, but only an alt's: mains are never closed by Auto Rejoin.
#[test]
fn b06_d3_a_client_opened_after_stop_is_closed_only_for_an_alt() {
    // (stopped, is_main) -> keep the new client
    assert!(botting_keeps_new_client(false, false));
    assert!(botting_keeps_new_client(false, true));
    assert!(!botting_keeps_new_client(true, false), "alt opened after Stop: close it");
    assert!(botting_keeps_new_client(true, true), "a main is never closed");
}

/// D3: the launch looks at the stop switch of the loop that runs it, so a Stop
/// cancels the steps that have not opened a client yet.
#[cfg(target_os = "windows")]
#[test]
fn b06_d3_a_stop_cancels_the_launch_before_the_spawn() {
    let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
    let flag = Arc::new(AtomicBool::new(false));
    assert!(!botting_launch_cancelled(), "outside a loop nothing is cancelled");
    let running = rt.block_on(BOTTING_LAUNCH_STOP.scope(flag.clone(), async { botting_launch_cancelled() }));
    assert!(!running);
    flag.store(true, Ordering::SeqCst);
    let stopped = rt.block_on(BOTTING_LAUNCH_STOP.scope(flag.clone(), async { botting_launch_cancelled() }));
    assert!(stopped);

    let src = botting_src();
    let cycle = b06_fn_body(&src, "launch_account_for_cycle");
    let check = cycle.find("botting_launch_cancelled()").expect("the cycle looks at the stop switch");
    assert!(check < cycle.find("let pids_before").unwrap(), "checked before the spawn");
    // Both the first pass and the loop launch through one helper.
    let session = b06_fn_body(&src, "run_botting_session");
    assert_eq!(session.matches("botting_launch_once(").count(), 2, "first pass and loop");
    assert!(!session.contains("launch_account_for_cycle("), "no launch outside the stop switch");
    let once = b06_fn_body(&src, "botting_launch_once");
    assert!(once.contains("BOTTING_LAUNCH_STOP.scope("), "every cycle launch runs under the loop's stop switch");
    assert!(once.contains("botting_keeps_new_client("), "a client opened after Stop is looked at");
}

/// D4: Stop + Close closes one alt at a time off the screen's thread, so the
/// window never freezes while clients close.
#[test]
fn b06_d4_stop_and_close_does_not_freeze_the_screen() {
    let src = botting_src();
    let at = src.find("fn stop_botting_mode(").expect("stop_botting_mode");
    assert!(src[..at].ends_with("async "), "stop_botting_mode must be an async command");
    let stop = b06_fn_body(&src, "stop_botting_with");
    assert!(stop.contains("spawn_blocking("), "the closes run on a blocking worker");
}

/// D4: the alts Stop + Close closes are the session's accounts minus its mains.
#[cfg(target_os = "windows")]
#[test]
fn b06_d4_stop_and_close_targets_the_alts_of_the_session() {
    let mut cfg = b06_config(19, 0, 20, 0);
    cfg.user_ids = vec![5, 1, 9, 3];
    cfg.player_user_ids = [9].into_iter().collect();
    assert_eq!(botting_alts_to_close(&cfg.user_ids, &cfg.player_user_ids), vec![5, 1, 3]);
    cfg.player_user_ids = [5, 1, 9, 3].into_iter().collect();
    assert!(botting_alts_to_close(&cfg.user_ids, &cfg.player_user_ids).is_empty());
}

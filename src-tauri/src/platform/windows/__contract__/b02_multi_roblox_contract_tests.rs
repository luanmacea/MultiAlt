//! B02 contract: Multi Roblox and rule nº 1 ("open, click play and play"),
//! plus the inherited helpers of `core.rs` (browser tracker id, the Roblox
//! install folder, the ClientAppSettings path, the 773 fix). See
//! docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md (§3.6, §4, §9).
//! Only pure decisions run here: no global Roblox name is taken, no handle of
//! another process is touched and no client is closed. The real-process
//! scenarios (`real_singleton_scenario_*`) stay `#[ignore]`d and are run by
//! hand (§13.5).

use super::*;

include!("../../../commands/__contract__/b02_source_scan.rs");

fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// The whole decision, as `enable_multi_roblox_checked` chains it.
fn pipeline(
    holds_mutex: bool,
    closed_now: usize,
    running: bool,
    blocks: bool,
    unreachable: usize,
    programs: &[String],
) -> MultiRobloxOutcome {
    resolve_multi_roblox_outcome(
        multi_roblox_outcome(holds_mutex, closed_now, running, blocks, unreachable),
        running,
        blocks,
        unreachable,
        programs,
    )
}

#[test]
fn b02_rule_one_outcome_table() {
    use MultiRobloxOutcome::*;
    let program_sets = [names(&[]), names(&["Fishtrap.exe"]), names(&["Real.exe", "PID 9"]), names(&["RobloxCopy.exe"]), names(&["x.exe", "ROBLOXplayer2.exe"])];
    for holds in [false, true] {
        for closed in [0usize, 1, 2] {
            for running in [false, true] {
                for blocks in [false, true] {
                    for unreachable in [0usize, 1, 3] {
                        for programs in &program_sets {
                            let outcome = pipeline(holds, closed, running, blocks, unreachable, programs);
                            let ctx = format!("holds={holds} closed={closed} running={running} blocks={blocks} unreachable={unreachable} programs={programs:?} -> {outcome:?}");
                            let roblox_like = programs.iter().any(|p| p.to_ascii_lowercase().contains("roblox"));
                            let joined = if programs.is_empty() { "another program".to_string() } else { programs.join(", ") };
                            let expected = if !running {
                                // No Roblox client open: no account can close.
                                if holds || closed > 0 { Enabled } else { ProvidedByOtherProgram }
                            } else if !blocks {
                                Enabled
                            } else if unreachable > 0 {
                                // A Roblox client (as administrator) still holds the Event.
                                EventStillHeld { unreachable }
                            } else if roblox_like {
                                EventHeldByProgram { programs: joined.clone() }
                            } else {
                                EnabledDespiteProgram { programs: joined.clone() }
                            };
                            assert_eq!(outcome, expected, "{ctx}");
                            assert_ne!(outcome, Blocked, "the old `Blocked` never comes out any more: {ctx}");

                            // What the launch does with it (opt-in off).
                            let stops = matches!(outcome, EventStillHeld { .. } | EventHeldByProgram { .. });
                            assert_eq!(held_event_response(outcome.clone(), false) == Some(Ok(())), !stops, "{ctx}");
                            assert_eq!(launch_anyway_question(&outcome).is_some(), stops, "a stop is always a question first: {ctx}");
                            if stops {
                                assert!(running && blocks, "it only stops when an open window would close: {ctx}");
                            }
                            if !running {
                                assert_eq!(held_event_response(outcome.clone(), false), Some(Ok(())), "nothing open, always goes ahead: {ctx}");
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn b02_resolve_keeps_what_already_entered_or_already_asks() {
    use MultiRobloxOutcome::*;
    let kept = [
        Enabled,
        ProvidedByOtherProgram,
        EnabledDespiteProgram { programs: "Fishtrap.exe".into() },
        EventHeldByProgram { programs: "RobloxCopy.exe".into() },
    ];
    for base in kept {
        for running in [false, true] {
            for blocks in [false, true] {
                assert_eq!(resolve_multi_roblox_outcome(base.clone(), running, blocks, 2, &names(&["Real.exe"])), base);
            }
        }
    }
    // The largest count of unreachable clients wins.
    assert_eq!(resolve_multi_roblox_outcome(EventStillHeld { unreachable: 1 }, true, true, 4, &[]), EventStillHeld { unreachable: 4 });
    assert_eq!(resolve_multi_roblox_outcome(EventStillHeld { unreachable: 5 }, true, true, 2, &[]), EventStillHeld { unreachable: 5 });
    // `multi_roblox_outcome` on its own.
    assert_eq!(multi_roblox_outcome(true, 0, true, true, 0), EventStillHeld { unreachable: 0 });
    assert_eq!(multi_roblox_outcome(false, 0, false, true, 0), Blocked);
    assert_eq!(multi_roblox_outcome(false, 0, true, false, 0), Enabled);
    assert_eq!(multi_roblox_outcome(false, 1, false, false, 0), Enabled);
    assert!(can_open_another_client(1, false, true));
    assert!(can_open_another_client(0, true, false));
    assert!(!can_open_another_client(0, true, true));
    assert!(!can_open_another_client(0, false, false));
}

#[test]
fn b02_held_event_response_with_and_without_the_opt_in() {
    use MultiRobloxOutcome::*;
    for auto_close in [false, true] {
        for go in [Enabled, ProvidedByOtherProgram, EnabledDespiteProgram { programs: "p".into() }] {
            assert_eq!(held_event_response(go, auto_close), Some(Ok(())));
        }
        // Killing clients never frees another program's lock: always explains.
        assert_eq!(
            held_event_response(EventHeldByProgram { programs: "RobloxCopy.exe".into() }, auto_close),
            Some(Err(format!("{MULTI_ROBLOX_EVENT_HELD_BY_PROGRAM} RobloxCopy.exe")))
        );
        assert_eq!(held_event_response(Blocked, auto_close), None);
    }
    assert_eq!(held_event_response(EventStillHeld { unreachable: 0 }, false), Some(Err(MULTI_ROBLOX_EVENT_HELD.to_string())));
    assert_eq!(held_event_response(EventStillHeld { unreachable: 2 }, false), Some(Err(MULTI_ROBLOX_EVENT_HELD_ADMIN.to_string())));
    assert_eq!(held_event_response(EventStillHeld { unreachable: 2 }, true), None, "only the opt-in reaches the old path");
}

#[test]
fn b02_messages_are_the_translation_keys() {
    assert_eq!(MULTI_ROBLOX_EVENT_HELD, "Another Roblox window could not be unlocked. Launching now would close it, so this launch was skipped.");
    assert_eq!(MULTI_ROBLOX_EVENT_HELD_ADMIN, "Another Roblox window could not be unlocked (it may be running as administrator). Launching now would close it, so this launch was skipped.");
    assert_eq!(MULTI_ROBLOX_EVENT_HELD_BY_PROGRAM, "Another program is holding the Roblox lock that allows several windows, so this launch was skipped. Close it and try again:");
    assert_eq!(MULTI_ROBLOX_LAUNCHED_ANYWAY, "You chose to open it anyway: the Roblox window that could not be unlocked may close.");
    assert_eq!(MULTI_ROBLOX_PROGRAM_NOTICE, "Another program is also handling Roblox windows, so the launch went ahead anyway. If a window closes or does not open, close this program:");
    assert_eq!(event_still_held_message(0), MULTI_ROBLOX_EVENT_HELD);
    assert_eq!(event_still_held_message(3), MULTI_ROBLOX_EVENT_HELD_ADMIN);
    assert_eq!(event_held_by_program_message("A, B"), format!("{MULTI_ROBLOX_EVENT_HELD_BY_PROGRAM} A, B"));
    assert_eq!(
        multi_roblox_notice(&MultiRobloxOutcome::EnabledDespiteProgram { programs: "Fishtrap.exe".into() }),
        Some(format!("{MULTI_ROBLOX_PROGRAM_NOTICE} Fishtrap.exe"))
    );
    for quiet in [MultiRobloxOutcome::Enabled, MultiRobloxOutcome::ProvidedByOtherProgram, MultiRobloxOutcome::Blocked] {
        assert_eq!(multi_roblox_notice(&quiet), None);
    }
    // The screen translates by sentence: robloxErrors.ts carries the same text.
    let errors = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/utils/robloxErrors.ts"))
        .unwrap()
        .replace("\r\n", "\n");
    for sentence in [MULTI_ROBLOX_EVENT_HELD, MULTI_ROBLOX_EVENT_HELD_ADMIN, MULTI_ROBLOX_EVENT_HELD_BY_PROGRAM] {
        assert!(errors.contains(sentence), "robloxErrors.ts lost: {sentence}");
    }
}

#[test]
fn b02_the_launch_anyway_question_and_its_payload() {
    use MultiRobloxOutcome::*;
    let admin = launch_anyway_question(&EventStillHeld { unreachable: 1 }).unwrap();
    assert_eq!(serde_json::to_value(&admin).unwrap(), serde_json::json!({ "kind": "admin", "programs": "" }));
    let program = launch_anyway_question(&EventHeldByProgram { programs: "RobloxCopy.exe".into() }).unwrap();
    assert_eq!(serde_json::to_value(&program).unwrap(), serde_json::json!({ "kind": "program", "programs": "RobloxCopy.exe" }));
    for none in [Enabled, ProvidedByOtherProgram, Blocked, EnabledDespiteProgram { programs: "p".into() }] {
        assert_eq!(launch_anyway_question(&none), None);
    }
    assert!(holder_may_be_roblox_client("RobloxCopy.exe"));
    assert!(holder_may_be_roblox_client("myROBLOX.exe"));
    assert!(!holder_may_be_roblox_client("Fishtrap.exe"));
    assert!(!holder_may_be_roblox_client("PID 12"));
}

#[test]
fn b02_reservation_and_the_event_that_blocks() {
    assert_eq!(reservation_step(true, true, true), ReservationStep::Keep);
    assert_eq!(reservation_step(true, false, false), ReservationStep::Create);
    assert_eq!(reservation_step(true, false, true), ReservationStep::Wait);
    assert_eq!(reservation_step(false, true, true), ReservationStep::Release);
    assert_eq!(reservation_step(false, false, false), ReservationStep::Nothing);
    assert!(event_blocks_next_client(true, false));
    assert!(!event_blocks_next_client(true, true), "our own reservation never blocks the next client");
    assert!(!event_blocks_next_client(false, false));

    // The background pass: a starting client is left alone, and a lock held by
    // something else is only scanned again after 30 s.
    assert_eq!(SINGLETON_GUARD_RETRY_MS, 30_000);
    let report = |n: usize| SingletonCloseReport { closed: n, unreachable: 0 };
    let mut guard = SingletonGuard::default();
    assert_eq!(guard.pass(10, true, || -> SingletonCloseReport { panic!("a starting client is never touched") }, || true), 0);
    assert_eq!(guard.pass(10, false, || report(0), || true), 0);
    assert_eq!(guard.pass(10 + 29_999, false, || -> SingletonCloseReport { panic!("backing off") }, || true), 0);
    assert_eq!(guard.pass(10 + 30_000, false, || report(2), || false), 2);
}

#[test]
fn b02_browser_tracker_id_shape() {
    for _ in 0..200 {
        let id = generate_browser_tracker_id();
        assert_eq!(id.len(), 12, "{id}");
        assert!(id.bytes().all(|b| b.is_ascii_digit()), "{id}");
        let a: u64 = id[..6].parse().unwrap();
        let b: u64 = id[6..].parse().unwrap();
        assert!((100_000..175_000).contains(&a), "{id}");
        assert!((100_000..900_000).contains(&b), "{id}");
    }
}

#[test]
fn b02_client_settings_file_and_install_candidates() {
    let base = std::env::temp_dir().join(format!("b02-cs-{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
    std::fs::create_dir_all(&base).unwrap();
    let file = get_client_settings_file_in(&base.to_string_lossy()).unwrap();
    assert_eq!(file, base.join("ClientSettings").join("ClientAppSettings.json"));
    assert!(base.join("ClientSettings").is_dir(), "the ClientSettings folder is created");
    assert!(!file.exists(), "only the folder: the file is written by the patch");

    // Install scan: only `version-*` folders that have the client count.
    let versions = base.join("Versions");
    std::fs::create_dir_all(versions.join("version-empty")).unwrap();
    std::fs::create_dir_all(versions.join("other")).unwrap();
    std::fs::write(versions.join("other").join("RobloxPlayerBeta.exe"), b"x").unwrap();
    assert_eq!(scan_versions_dir(&versions), None);
    std::fs::create_dir_all(versions.join("version-good")).unwrap();
    std::fs::write(versions.join("version-good").join("RobloxPlayerBeta.exe"), b"x").unwrap();
    let (_, found) = scan_versions_dir(&versions).unwrap();
    assert_eq!(std::path::PathBuf::from(found), versions.join("version-good"));
    let _ = std::fs::remove_dir_all(&base);

    let local = "C:\\Local";
    let dirs: Vec<std::path::PathBuf> = candidate_versions_dirs(local, None);
    // Ideia 72 (02/12/2026): Corestrap (o Bloxstrap renomeado) e o RblxVersions do Voidstrap.
    let expected: Vec<std::path::PathBuf> = [
        ("Roblox", "Versions"),
        ("Bloxstrap", "Versions"),
        ("Corestrap", "Versions"),
        ("Fishstrap", "Versions"),
        ("Voidstrap", "RblxVersions"),
        ("Voidstrap", "Versions"),
        ("Froststrap", "Versions"),
    ]
    .iter()
    .map(|(root, versions)| std::path::PathBuf::from(local).join(root).join(versions))
    .collect();
    assert_eq!(dirs, expected, "the official install first, then the bootstrappers");
}

#[test]
fn b02_nothing_in_multi_roblox_closes_a_client() {
    let production = b02_no_comments(&b02_production(&b02_read("platform/windows/core.rs")));
    for function in [
        "pub fn enable_multi_roblox(",
        "pub fn enable_multi_roblox_checked(",
        "pub fn keep_roblox_clients_unlocked(",
        "pub fn disable_multi_roblox(",
        "pub fn release_multi_roblox_handle(",
        "pub fn lock_roblox_cookies(",
        "fn apply_singleton_reservation(",
        "fn spawn_singleton_mutex_owner(",
        "pub fn get_roblox_path(",
    ] {
        let body = b02_body(&production, function);
        for forbidden in ["kill_all_roblox", "kill_process", "kill_for_user", "TerminateProcess", "close_unhealthy", "taskkill"] {
            assert!(!body.contains(forbidden), "{function} must never close a client ({forbidden})");
        }
    }
    // Reading the install never writes the registry.
    let path = b02_body(&production, "pub fn get_roblox_path(");
    for forbidden in ["RegSetValue", "RegCreateKey", "RegDelete"] {
        assert!(!path.contains(forbidden), "get_roblox_path only reads: {forbidden}");
    }
    assert!(
        b02_pos(path, "cached_production_player_dir()", "get_roblox_path") < b02_pos(path, "roblox\\\\DefaultIcon", "get_roblox_path"),
        "the last resolved production build comes before the registry handler"
    );
    assert!(path.contains("\"Roblox installation not found\""));
}

#[test]
fn b02_global_names_and_the_773_fix() {
    let production = b02_production(&b02_read("platform/windows/core.rs"));
    let owner = b02_body(&production, "fn spawn_singleton_mutex_owner(");
    assert!(owner.contains("\"ROBLOX_singletonMutex\""), "the mutex name");
    assert!(owner.contains("\"multi-roblox-mutex\""), "the thread that owns the mutex");
    assert!(owner.contains("WAIT_ABANDONED_0"), "an abandoned mutex counts as taken");
    let cookies = b02_squash(&b02_body(&production, "fn get_roblox_cookies_path("));
    for piece in ["\"LOCALAPPDATA\"", "\"Roblox\"", "\"LocalStorage\"", "\"RobloxCookies.dat\""] {
        assert!(cookies.contains(piece), "RobloxCookies.dat path: {piece}");
    }
    assert!(b02_body(&production, "fn is_773_fix_disabled(").contains("\"no773fix.txt\""));
    let lock = b02_squash(&b02_no_comments(b02_body(&production, "pub fn lock_roblox_cookies(")));
    assert!(lock.contains("GENERIC_READ|GENERIC_WRITE,0,"), "exclusive lock: share mode 0");
    assert!(!lock.contains("returnErr"), "the 773 fix never fails a launch");
    let disable = b02_body(&production, "pub fn disable_multi_roblox(");
    assert!(disable.contains("lock_roblox_cookies()"), "the 773 fix stays with Multi Roblox off");
    assert_eq!(ROBLOX_SINGLETON_EVENT, "ROBLOX_singletonEvent");

    // The real-process scenarios stay out of the normal run.
    let source = b02_read("platform/windows/core.rs");
    let scenarios: Vec<_> = source.match_indices("fn real_singleton_scenario_").collect();
    assert!(scenarios.len() >= 4, "the four real scenarios stay");
    for (at, _) in scenarios {
        let before = &source[at.saturating_sub(60)..at];
        assert!(before.contains("#[ignore]"), "real_singleton_scenario_* must stay #[ignore]");
    }
}

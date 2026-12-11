//! B02 contract: finding Roblox processes and the one place that terminates a
//! process. See docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md
//! (§8.2). Enumeration only: nothing here terminates anything.

use super::*;

include!("../../../commands/__contract__/b02_source_scan.rs");

fn current_exe_name() -> String {
    std::env::current_exe()
        .unwrap()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned()
}

#[test]
fn b02_the_executable_names_of_each_list() {
    let production = b02_no_comments(&b02_production(&b02_read("platform/windows/process.rs")));
    let player = b02_squash(b02_body(&production, "pub fn get_roblox_pids()"));
    assert!(player.contains("[\"RobloxPlayerBeta.exe\"]"), "the client is RobloxPlayerBeta.exe only: {player}");
    let all = b02_squash(b02_body(&production, "pub fn find_roblox_pids_all()"));
    assert!(
        all.contains("[\"RobloxPlayerBeta.exe\",\"RobloxPlayerLauncher.exe\",\"RobloxCrashHandler.exe\",]")
            || all.contains("[\"RobloxPlayerBeta.exe\",\"RobloxPlayerLauncher.exe\",\"RobloxCrashHandler.exe\"]"),
        "every Roblox process, in this order: {all}"
    );
    let legacy = b02_squash(b02_body(&production, "pub fn find_legacy_ram_pids()"));
    assert!(legacy.contains("\"RobloxAccountManager.exe\"") && legacy.contains("\"RBXAltManager.exe\""), "{legacy}");
}

#[test]
fn b02_names_and_pids_of_running_processes() {
    let me = std::process::id();
    let name = current_exe_name();
    assert_eq!(exe_name_of(me).map(|n| n.to_ascii_lowercase()), Some(name.to_ascii_lowercase()));
    assert_eq!(exe_name_of(4_294_966_000), None);
    assert!(find_pids_for_exes(&[&name.to_ascii_uppercase()]).contains(&me), "names match without case");
    assert!(find_pids_for_exes(&[]).is_empty());
    let players = get_roblox_pids();
    let all = find_roblox_pids_all();
    assert!(players.iter().all(|p| all.contains(p)), "the player list is part of the full list");
    assert!(!find_legacy_ram_pids().contains(&me), "the app itself is never the legacy manager");
}

#[test]
fn b02_closing_is_recorded_before_it_happens() {
    let production = b02_no_comments(&b02_production(&b02_read("platform/windows/process.rs")));
    // `kill_process` passes through `kill_process_created` (the one handle
    // that checks the creation time and terminates).
    assert!(b02_body(&production, "pub fn kill_process(").contains("kill_process_created(pid, None)"));
    let kill = b02_body(&production, "pub fn kill_process_created(");
    assert!(
        b02_pos(kill, "note_terminated_by_app(pid)", "kill_process_created")
            < b02_pos(kill, "TerminateProcess(", "kill_process_created"),
        "the crash monitor must see the PID as closed by the app before it dies"
    );
    for message in ["\"Failed to open process {}\"", "\"Failed to terminate process {}\""] {
        assert!(kill.contains(message), "{message}");
    }
    let all = b02_squash(b02_body(&production, "pub fn kill_all_roblox("));
    assert!(all.contains("get_roblox_pids()"), "Close All closes the Roblox Player only");
    assert!(!all.contains("find_roblox_pids_all") && !all.contains("legacy"), "{all}");
}

#[test]
fn b02_the_closed_by_app_memory_holds_the_last_64() {
    assert_eq!(TERMINATED_BY_APP_MEMORY, 64);
    note_closed_as_unhealthy(4_294_965_001);
    assert!(was_closed_as_unhealthy(4_294_965_001));
    for pid in 0..64u32 {
        note_closed_as_unhealthy(4_294_964_000 + pid);
    }
    assert!(!was_closed_as_unhealthy(4_294_965_001), "the oldest leaves after 64 newer ones");
    assert!(was_closed_as_unhealthy(4_294_964_063));
    assert!(!was_terminated_by_app(4_294_963_999));
}

#[test]
fn b02_only_known_paths_terminate_processes() {
    // `TerminateProcess` lives in one function (`kill_process_created`, which
    // checks the creation time on the same handle); `kill_process` is called
    // only by the tracker (one account), Close All, the legacy-manager button
    // and the installer guard (which closes the Roblox installer, not a
    // client); `kill_process_created` only by `kill_process` and the
    // stuck-process cleanup (a windowless, non-tray Player no account owns).
    let mut terminate = Vec::new();
    let mut kill = Vec::new();
    let mut kill_created = Vec::new();
    for (rel, text) in b02_all_sources() {
        let production = b02_no_comments(&b02_production(&text));
        for (at, _) in production.match_indices("TerminateProcess(") {
            terminate.push((rel.clone(), b02_enclosing_fn(&production, at)));
        }
        for at in b02_calls(&production, "kill_process") {
            kill.push((rel.clone(), b02_enclosing_fn(&production, at)));
        }
        for at in b02_calls(&production, "kill_process_created") {
            kill_created.push((rel.clone(), b02_enclosing_fn(&production, at)));
        }
    }
    assert_eq!(terminate, vec![("platform/windows/process.rs".to_string(), "kill_process_created".to_string())]);
    kill_created.sort();
    kill_created.dedup();
    assert_eq!(
        kill_created,
        vec![
            // Settings › Checks and cleanup: só um Player desta sessão, sem a
            // janela do jogo há 150 s+, fora do rastreador, que não é o da
            // bandeja (`--launch-to-tray`), conferido de novo na hora.
            ("commands/cleanup.rs".to_string(), "close_one_stuck_process".to_string()),
            ("platform/windows/process.rs".to_string(), "kill_process".to_string()),
        ]
    );
    kill.sort();
    kill.dedup();
    let allowed = [
        ("commands/diagnostics.rs", "kill_legacy_ram_processes"),
        ("platform/windows/installer_guard.rs", ""),
        ("platform/windows/process.rs", "kill_all_roblox"),
        ("platform/windows/tracker.rs", "kill_for_user"),
        ("platform/windows/tracker.rs", "kill_for_user_graceful"),
    ];
    for (file, function) in &kill {
        assert!(
            allowed.iter().any(|(f, n)| f == file && (n.is_empty() || n == function)),
            "kill_process called from {file}::{function}"
        );
    }
}

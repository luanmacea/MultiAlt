//! B02 contract: who holds the Multi Roblox mutex (Settings › Developer) and
//! the diagnostics commands that may only close the legacy manager. See
//! docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md (§1.1, §10).

use super::*;

include!("b02_source_scan.rs");

#[test]
fn b02_who_holds_the_mutex() {
    assert_eq!(mutex_holder_label(true, &[1], &[2]), "thisProcess", "the app first");
    assert_eq!(mutex_holder_label(false, &[1], &[2]), "roblox");
    assert_eq!(mutex_holder_label(false, &[], &[2]), "legacyRam");
    assert_eq!(mutex_holder_label(false, &[], &[]), "free");
}

#[test]
fn b02_mutex_diagnosis_json() {
    let value = serde_json::to_value(MutexDiagnosis {
        holder: "roblox",
        roblox_pids: vec![5],
        legacy_ram_pids: vec![],
        this_process_holds: false,
    })
    .unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "holder": "roblox", "robloxPids": [5], "legacyRamPids": [], "thisProcessHolds": false })
    );
}

#[test]
fn b02_diagnostics_only_close_the_legacy_manager() {
    let production = b02_no_comments(&b02_production(&b02_read("commands/diagnostics.rs")));
    let legacy = b02_body(&production, "fn kill_legacy_ram_processes(");
    assert!(legacy.contains("find_legacy_ram_pids()"), "the PIDs come from the legacy list only");
    for forbidden in ["get_roblox_pids", "find_roblox_pids_all", "kill_all_roblox", "kill_for_user", "tracker()"] {
        assert!(!legacy.contains(forbidden), "kill_legacy_ram_processes never closes a Roblox client ({forbidden})");
    }
    for read_only in ["fn diagnose_mutex_holder(", "async fn run_launch_diagnostics("] {
        let body = b02_body(&production, read_only);
        for forbidden in ["kill_process", "kill_all_roblox", "kill_for_user", "TerminateProcess", "set_player_channel", "RegSetValue"] {
            assert!(!body.contains(forbidden), "{read_only} only reads ({forbidden})");
        }
    }
}

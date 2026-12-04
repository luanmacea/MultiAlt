//! B02 contract: the process tracker (one client per account, pending
//! launches, the version keys the launch guard reads, closing only a PID that
//! is still a Roblox client). See
//! docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md (§8.1). Every
//! test builds its own `ProcessTracker`; the PIDs are bookkeeping keys, and
//! the only "kill" asked for is of a PID that is not a Roblox client (the test
//! runner itself), which must be left alive.

use super::*;

include!("../../../commands/__contract__/b02_source_scan.rs");

// Never real processes (above any PID Windows hands out).
const PID_A: u32 = 4_294_966_101;
const PID_B: u32 = 4_294_966_102;
const PID_C: u32 = 4_294_966_103;

#[test]
fn b02_one_client_per_account_and_adoption() {
    let tracker = ProcessTracker::new();
    tracker.track_with_version(1, PID_A, "t1".into(), Some("LIVE:version-a".into()));
    tracker.track_with_version(2, PID_B, "t2".into(), None);
    assert_eq!(tracker.get_pid(1), Some(PID_A));
    assert_eq!(tracker.get_pid(3), None);

    // A new client of the same account replaces the old entry.
    tracker.track_with_version(1, PID_C, "t1b".into(), None);
    assert_eq!(tracker.get_pid(1), Some(PID_C));
    let mut pids = tracker.get_tracked_pids();
    pids.sort();
    assert_eq!(pids, vec![PID_B, PID_C]);

    tracker.track_adopted(4, PID_A, "web".into());
    let adopted = tracker.get_all().into_iter().find(|p| p.user_id == 4).unwrap();
    assert!(adopted.adopted);
    assert_eq!(adopted.version_id, None);
    assert_eq!(adopted.browser_tracker_id, "web");
    assert!(!tracker.get_all().into_iter().find(|p| p.user_id == 2).unwrap().adopted);

    tracker.untrack(4);
    assert_eq!(tracker.get_pid(4), None);
    tracker.untrack(99); // unknown account: nothing happens
    assert_eq!(tracker.get_all().len(), 2);
}

#[test]
fn b02_pending_launches_feed_the_version_keys() {
    let tracker = ProcessTracker::new();
    let first = tracker.add_pending_launch(1, Some("LIVE:version-a".into()), Duration::from_secs(60));
    let second = tracker.add_pending_launch(2, None, Duration::from_secs(60));
    assert_eq!(first, 1, "pending ids start at 1");
    assert_eq!(second, 2);
    tracker.track_with_version(3, PID_A, "t".into(), Some("zcanary:version-b".into()));

    let keys = tracker.running_version_keys();
    let expected: std::collections::HashSet<Option<String>> =
        [Some("LIVE:version-a".to_string()), None, Some("zcanary:version-b".to_string())].into_iter().collect();
    assert_eq!(keys, expected);

    tracker.clear_pending_launch(first);
    assert!(!tracker.running_version_keys().contains(&Some("LIVE:version-a".to_string())));

    // A pending launch past its deadline no longer counts.
    tracker.add_pending_launch(5, Some("old:version-c".into()), Duration::ZERO);
    std::thread::sleep(Duration::from_millis(5));
    assert!(!tracker.running_version_keys().contains(&Some("old:version-c".to_string())));
}

#[test]
fn b02_a_reused_pid_is_never_killed() {
    // The tracked "client" is the test runner itself: alive, but not a Roblox
    // client. Windows may hand a dead client's PID to any process; closing the
    // account must only forget it.
    let me = std::process::id();
    let tracker = ProcessTracker::new();
    tracker.track_with_version(1, me, "t".into(), None);
    assert!(tracker.kill_for_user(1), "forgotten counts as closed");
    assert_eq!(tracker.get_pid(1), None);

    tracker.track_with_version(2, me, "t".into(), None);
    assert!(tracker.kill_for_user_graceful(2, 4500));
    assert_eq!(tracker.get_pid(2), None);

    tracker.track_with_version(3, me, "t".into(), None);
    assert!(tracker.close_unhealthy(3));
    assert_eq!(tracker.get_pid(3), None);
    // Still here: the test process was not terminated.
}

#[test]
fn b02_closing_an_account_without_a_client() {
    let tracker = ProcessTracker::new();
    assert!(!tracker.kill_for_user(42), "nothing tracked: kill_for_user says false");
    assert!(tracker.kill_for_user_graceful(42, 100), "nothing tracked: the graceful close says true");
    // A tracked PID that does not exist any more is forgotten.
    tracker.track_with_version(7, PID_A, "t".into(), None);
    assert!(tracker.kill_for_user(7));
    assert_eq!(tracker.get_pid(7), None);
}

#[test]
fn b02_dead_clients_are_cleaned_up() {
    let tracker = ProcessTracker::new();
    tracker.track_with_version(1, PID_A, "t".into(), None);
    tracker.track_adopted(2, PID_B, "t".into());
    let mut dead = tracker.cleanup_dead_processes();
    dead.sort();
    assert_eq!(dead, vec![1, 2], "PIDs that are not running Roblox clients leave the tracker");
    assert!(tracker.get_all().is_empty());
    assert!(tracker.cleanup_dead_processes().is_empty());
}

#[test]
fn b02_watcher_sessions() {
    let tracker = ProcessTracker::new();
    let first = tracker.try_start_watcher().expect("starts");
    assert_eq!(first, 1);
    assert!(tracker.try_start_watcher().is_none(), "one watcher at a time");
    assert!(tracker.is_watcher_session_active(first));
    tracker.stop_watcher();
    assert!(!tracker.is_watcher_session_active(first));
    let second = tracker.try_start_watcher().expect("starts again");
    assert!(second > first);
    assert!(!tracker.is_watcher_session_active(first), "an old session never comes back");
    assert!(tracker.is_watcher_session_active(second));
}

#[test]
fn b02_cancel_and_next_account_flags() {
    let tracker = ProcessTracker::new();
    assert!(!tracker.is_launch_cancelled());
    tracker.cancel_launch();
    assert!(tracker.is_launch_cancelled());
    tracker.reset_launch_cancelled();
    assert!(!tracker.is_launch_cancelled());
    assert!(!tracker.is_next_account());
    tracker.signal_next_account();
    assert!(tracker.is_next_account());
    tracker.reset_next_account();
    assert!(!tracker.is_next_account());
    // A null job handle is ignored; a missing PID has no job.
    tracker.set_job_handle(PID_A, std::ptr::null_mut());
    assert_eq!(tracker.with_job_handle(PID_A, |_| ()), None);
}

#[test]
fn b02_tracked_process_json_and_the_shared_tracker() {
    let value = serde_json::to_value(TrackedProcess {
        pid: 10,
        user_id: 20,
        browser_tracker_id: "30".into(),
        version_id: None,
        adopted: true,
        started_ms: Some(123),
    })
    .unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "pid": 10, "user_id": 20, "browser_tracker_id": "30", "version_id": null, "adopted": true })
    );
    assert!(std::ptr::eq(tracker(), tracker()), "one tracker per process");
    // The tracker itself never enumerates windows or touches the registry.
    let production = b02_production(&b02_read("platform/windows/tracker.rs"));
    for forbidden in ["kill_all_roblox", "RegSetValue", "TerminateProcess"] {
        assert!(!production.contains(forbidden), "{forbidden}");
    }
}

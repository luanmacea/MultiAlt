//! B04 contract: the inherited window and process helpers of
//! `platform/windows/windowing.rs` (main window of a PID, title, rectangle,
//! minimize, focus, memory reading, waiting for a client to exit). See
//! docs/gpl-rewrite/specs/B04-versions-windows-optimization.md (§8). Only calls
//! with no side effect run here (null window, the test's own process).

use super::*;

include!("../../../commands/__contract__/b04_source_scan.rs");

#[test]
fn b04_helpers_answer_nothing_for_a_null_window() {
    let null: HWND = std::ptr::null_mut();
    assert_eq!(get_window_title(null), "");
    assert_eq!(get_window_position(null), None);
    assert_eq!(client_area_size(null), None);
    assert!(!minimize_window(null));
    assert!(!window_is_minimized(null));
    assert_eq!(window_pid(null), None);
}

#[test]
fn b04_a_pid_without_windows_has_no_main_window() {
    // PID 0 (System Idle) never owns a top-level window.
    assert_eq!(find_main_window(0), None);
    assert!(window_titles_of(0).is_empty());
}

#[test]
fn b04_only_roblox_processes_count_as_alive_clients() {
    let me = std::process::id();
    assert!(!is_roblox_pid_alive(me), "the test runner is not a Roblox client");
    let started = std::time::Instant::now();
    assert!(wait_for_process_exit(me, Duration::from_secs(5)), "not a Roblox pid = already gone");
    assert!(started.elapsed() < Duration::from_secs(2), "returns at once when the pid is not a client");
}

#[test]
fn b04_focus_restores_only_a_minimized_window_and_never_on_give_back() {
    assert_eq!(show_command_before_focus(FocusPurpose::Bring, true), Some(SW_RESTORE));
    assert_eq!(show_command_before_focus(FocusPurpose::Bring, false), None);
    assert_eq!(show_command_before_focus(FocusPurpose::GiveBack, true), None);
    assert_eq!(show_command_before_focus(FocusPurpose::GiveBack, false), None);
}

#[test]
fn b04_memory_is_the_private_working_set_in_mb() {
    const MB: usize = 1024 * 1024;
    assert_eq!(memory_reading_mb(Some(1229 * MB), 4096 * MB), 1229);
    assert_eq!(memory_reading_mb(None, 4096 * MB), 4096);
    assert_eq!(memory_reading_mb(Some(0), 4096 * MB), 4096);
    assert_eq!(memory_reading_mb(Some(0), 0), 0);
    assert_eq!(memory_reading_mb(Some(MB - 1), 0), 0, "truncated, not rounded");
    if cfg!(target_pointer_width = "64") {
        assert_eq!(PROCESS_MEMORY_COUNTERS_SIZE, 72);
        assert_eq!(std::mem::size_of::<ProcessMemoryCountersEx2>(), 96);
    }
    assert_eq!(get_process_memory_mb(0), None);
    assert!(get_process_memory_mb(std::process::id()).is_some_and(|mb| mb > 0));
}

#[test]
fn b04_window_helpers_never_close_a_client_or_touch_the_channel() {
    b04_assert_no_forbidden(
        "platform/windows/windowing.rs",
        &b04_code_only(&b04_production(&b04_read("platform/windows/windowing.rs"))),
    );
}

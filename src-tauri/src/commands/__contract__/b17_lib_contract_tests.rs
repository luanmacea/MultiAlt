// Contrato do lote B17 da reescrita GPL (docs/gpl-rewrite/specs/B17-lib-rs.md, §10):
// a fiação do app em `lib.rs` — comandos registrados (o conjunto exato, por
// build), plugins, lojas, passos do setup, bandeja, instância única e a saída
// que nunca fecha cliente do Roblox. Declarado no fim de `lib.rs`; fica depois
// da troca. Não abre janela: lê o código-fonte e chama funções puras.

use super::*;

fn b17_read(rel: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(rel);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
        .replace("\r\n", "\n")
}

/// The `{ ... }` block that starts at the first `{` at or after `from`
/// (braces inside string literals and comments are skipped).
fn b17_block(source: &str, from: usize) -> &str {
    let bytes = source.as_bytes();
    let open = from + source[from..].find('{').expect("no block");
    let (mut depth, mut i) = (0i32, open);
    let (mut in_str, mut in_line_comment) = (false, false);
    while i < bytes.len() {
        let c = bytes[i];
        if in_line_comment {
            if c == b'\n' {
                in_line_comment = false;
            }
        } else if in_str {
            if c == b'\\' {
                i += 1;
            } else if c == b'"' {
                in_str = false;
            }
        } else if c == b'/' && bytes.get(i + 1) == Some(&b'/') {
            in_line_comment = true;
        } else if c == b'"' {
            in_str = true;
        } else if c == b'{' {
            depth += 1;
        } else if c == b'}' {
            depth -= 1;
            if depth == 0 {
                return &source[open..=i];
            }
        }
        i += 1;
    }
    panic!("unbalanced block")
}

/// Body of the first `fn <name>(` (whole item, signature included).
fn b17_fn<'a>(source: &'a str, name: &str) -> &'a str {
    let start = source
        .find(&format!("fn {name}("))
        .or_else(|| source.find(&format!("fn {name}<")))
        .unwrap_or_else(|| panic!("fn {name} is missing"));
    let block = b17_block(source, start);
    let end = source[start..].find(block).unwrap() + start + block.len();
    &source[start..end]
}

/// Code without `//` comments (so a word in a comment never satisfies a scan).
fn b17_code(source: &str) -> String {
    source
        .lines()
        .map(|l| match l.find("//") {
            Some(at) if !l[..at].contains('"') => &l[..at],
            _ => l,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Indexes of each needle in `hay`, asserting all exist and appear in order.
fn b17_in_order(hay: &str, needles: &[&str], what: &str) {
    let mut at = 0usize;
    for n in needles {
        match hay[at..].find(n) {
            Some(i) => at += i + n.len(),
            None => panic!("{what}: `{n}` missing or out of order"),
        }
    }
}

/// The `generate_handler![ ... ]` entries as (command name, pro-only).
fn b17_registered() -> Vec<(String, bool)> {
    let lib = b17_code(&b17_read("lib.rs"));
    let start = lib.find("generate_handler![").expect("generate_handler! missing") + "generate_handler![".len();
    let end = start + lib[start..].find("]))").expect("unterminated generate_handler!");
    let mut out = Vec::new();
    let mut pro = false;
    for raw in lib[start..end].lines() {
        let t = raw.trim();
        if t.is_empty() {
            continue;
        }
        if t.starts_with("#[") {
            assert_eq!(t, "#[cfg(feature = \"pro\")]", "only the `pro` feature may gate a command");
            pro = true;
            continue;
        }
        for item in t.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let name = item.rsplit("::").next().unwrap().to_string();
            out.push((name, pro));
            pro = false;
        }
    }
    out
}

const B17_FREE_COMMANDS: &[&str] = &[
    "frontend_painted", "license_status", "license_activate", "license_refresh",
    "license_upgrade_to_pro", "license_open_store", "get_webview_safe_mode",
    "leave_webview_safe_mode", "get_accounts", "get_new_accounts_save_state", "save_accounts", "add_account", "remove_account",
    "remove_accounts", "undo_remove_accounts", "rename_group", "update_account", "unlock_accounts",
    "try_remembered_unlock", "remembered_unlock_state", "forget_remembered_unlock",
    "is_accounts_encrypted", "needs_password", "vault_key_warning", "set_encryption_password",
    "start_over_forgotten_password",
    "verify_app_password", "reorder_accounts", "import_old_account_data", "preview_password_import",
    "apply_password_import", "export_accounts_with_password", "export_accounts_without_password",
    "get_scripts", "save_script", "delete_script", "get_all_settings", "get_setting",
    "update_setting", "reset_settings_to_default", "undo_settings_reset", "get_theme",
    "update_theme", "get_theme_presets", "save_theme_preset", "delete_theme_preset",
    "import_theme_preset_file", "export_theme_preset_file", "import_theme_font_asset",
    "import_theme_font_bytes", "resolve_theme_font_asset", "import_theme_preset_bytes",
    "get_game_lists", "save_game_lists", "list_backups", "create_backup", "restore_backup",
    // 21/11/2026 (e2e da PRO): a confirmação de restaurar conta as senhas que diferem.
    "preview_backup_restore",
    // 21/11/2026: as contas de todos os backups num .txt (grátis), para nenhuma ficar presa.
    "export_backup_accounts_txt",
    "delete_backup", "open_backups_folder", "backups_info", "check_for_updates_with_channels",
    "download_selected_update", "install_selected_update", "validate_cookie", "get_csrf_token",
    "get_auth_ticket", "check_pin", "unlock_pin", "refresh_cookie", "copy_account_secret",
    // 20/11/2026 (auditoria A-03): a tela deixou de receber cookie e senha no `get_accounts`.
    "read_account_secret", "redact_saved_secrets", "get_account_email_verified",
    "check_account_moderation", "get_account_age_voice", "get_account_sessions",
    "recheck_account_session", "check_account_terms", "check_accounts_terms",
    "accept_account_terms", "get_robux", "get_user_info", "get_user_profile_card", "lookup_user",
    "send_friend_request", "get_recent_games_for_accounts", "invalidate_avatar_headshots",
    "resolve_join_link", "block_user", "unblock_user", "get_blocked_users", "unblock_all_users",
    "set_follow_privacy", "get_private_server_invite_privacy", "set_private_server_invite_privacy",
    "set_avatar", "get_outfits", "get_outfit_details", "get_place_details", "get_servers",
    "get_private_servers", "join_game_instance", "join_game", "search_games", "get_universe_places",
    "parse_private_server_link_code", "join_group", "get_presence", "get_account_game_location",
    "get_online_friends", "get_online_friends_for_accounts", "get_server_regions",
    "check_place_access", "list_servers_ranked", "start_server_scan", "stop_server_scan",
    "pick_server", "batch_thumbnails", "get_avatar_headshots", "get_asset_thumbnails",
    "get_asset_details", "purchase_product", "change_password", "change_email", "set_display_name",
    "set_profile_description", "quick_login_enter_code", "quick_login_validate_code",
    "add_by_quick_login_start", "add_by_quick_login_poll", "add_by_quick_login_cancel",
    "batched_get_image", "batched_get_avatar_headshots", "batched_get_game_icon",
    "batched_get_game_info", "get_cached_thumbnail", "clear_image_cache", "launch_roblox",
    "launch_multiple", "get_launch_presets", "save_launch_preset", "delete_launch_preset",
    "set_app_locked", "get_running_feature_channel", "get_usage_summary", "get_usage_data",
    "clear_usage_data", "get_game_page", "game_page_open_link", "get_server_player_faces",
    "get_session_history", "get_game_sessions", "get_drop_report", "delete_game_session",
    "undo_delete_game_session", "clear_session_history", "get_last_places", "resolve_root_place",
    "get_current_sessions", "save_history_export", "cancel_launch", "get_launch_queue",
    "cancel_account_launch", "answer_multi_roblox_confirm", "answer_version_conflict_confirm",
    "answer_outdated_version_confirm", "answer_multi_roblox_off", "answer_wrong_account_queue",
    "get_launch_low_memory", "answer_launch_low_memory", "stop_launch_queue",
    "set_launch_queue_paused", "get_held_roblox_installers", "answer_roblox_installer",
    "next_account", "start_botting_mode", "stop_botting_mode", "get_botting_mode_status",
    "add_botting_accounts", "set_botting_player_accounts", "botting_account_action",
    "start_generator", "stop_generator", "get_generator_status", "generator_test_key",
    "cmd_kill_roblox", "focus_roblox_window", "list_display_monitors", "arrange_windows_grid",
    "plan_window_grid", "run_window_checkup", "minimize_all_except", "window_snapshot", "take_cli_command",
    "cmd_kill_all_roblox", "get_running_instances", "get_unidentified_clients",
    "identify_external_client", "focus_client_window", "cmd_enable_multi_roblox",
    "cmd_disable_multi_roblox", "cmd_get_roblox_path", "cmd_apply_fps_unlock",
    "kill_legacy_ram_processes", "diagnose_mutex_holder", "run_launch_diagnostics",
    "get_platform_capabilities", "get_fastflag_allowlist", "get_pc_specs", "isolation_get_status",
    "isolation_save", "isolation_list_adapters", "isolation_restore_network_identifiers",
    "isolation_dry_run", "versions_list_installed", "versions_list_remote", "versions_executor_list",
    "versions_check_outdated", "versions_install", "versions_uninstall", "versions_set_default",
    "versions_set_account_override", "versions_set_label", "versions_set_keep_outdated", "versions_open_folder", "start_watcher",
    "stop_watcher", "start_afk_mode", "stop_afk_mode", "set_afk_accounts", "get_afk_mode_status",
    "get_afk_keys", "afk_trigger_now", "afk_capture_point", "afk_point_picker_done", "get_auto_reconnect_status",
    "stop_auto_reconnect", "retry_auto_reconnect", "get_closed_clients", "dismiss_closed_client",
    "open_login_browser", "run_browser_diagnostics", "extract_browser_cookie",
    "extract_browser_login_password", "close_login_browser", "open_account_browser",
    "import_userpass", "relogin_account", "is_browser_ready", "ensure_browser", "start_web_server",
    "stop_web_server", "get_web_server_status", "start_nexus_server", "stop_nexus_server",
    "get_nexus_status", "get_nexus_accounts", "add_nexus_account", "remove_nexus_accounts",
    "update_nexus_account", "set_nexus_ticked", "get_nexus_scripts", "save_nexus_script", "delete_nexus_script", "set_nexus_script_accounts", "set_nexus_account_scripts", "nexus_send_command", "nexus_send_to_all", "get_nexus_log",
    "clear_nexus_log", "get_nexus_elements", "set_nexus_element_value", "export_nexus_lua", "get_nexus_lua_state", "find_executor_autoexec_folders", "install_nexus_lua", "forget_executor_folder", "get_nexus_diagnosis", "nexus_test_connection", "sync_nexus_lua_autoexec",
    "open_repo_url", "open_discord_invite", "get_third_party_notices", "open_feedback_form", "get_announcements", "get_key_notices", "open_announcement_link", "get_report_environment",
    "get_problem_report", "save_problem_report", "open_problem_report_folder", "export_roblox_logs",
    "sync_windows_navbar_theme", "python_runtime_status", "python_install_runtime",
    "python_reinstall_runtime", "python_workspace_info", "python_list_scripts",
    "python_read_script", "python_write_script", "python_create_script", "python_delete_script",
    "python_list_default_blocks", "python_read_default_block", "python_write_default_block",
    "python_restore_default_block", "python_fs_tree", "python_fs_read", "python_fs_read_image",
    "python_fs_write", "python_fs_create", "python_fs_rename", "python_fs_delete",
    "python_list_global_functions", "python_open_workspace_folder", "python_open_in_editor",
    "python_get_run_configs", "python_save_run_config", "python_start_run", "python_stop_run",
    "python_stop_all_runs", "python_list_runs", "python_get_dashboard", "python_clear_dashboard",
    "python_inspector_capture", "python_save_asset", "python_set_developer_mode", "python_get_logs",
    "start_uninstall",
    // 03/12/2026 (dono): a página Avatars é grátis nas duas builds.
    "avatar_free_catalog", "avatar_list_saved", "avatar_save", "avatar_delete",
    "avatar_apply_batch", "avatar_cancel_batch", "avatar_copy_to_accounts", "get_avatar_batch_state",
    // 03/12/2026 (dono): "Check accounts" e "Make friends" em lote são grátis.
    "check_accounts", "make_selected_friends", "get_friend_link_state",
    // Aba Webview da Choose Game (commands/roblox_web.rs), grátis desde 03/12/2026.
    "roblox_web_open", "roblox_web_set_bounds", "roblox_web_close", "roblox_web_nav",
    "roblox_web_set_zoom", "roblox_web_set_theme", "roblox_web_go", "roblox_web_prewarm",
    "roblox_web_cool", "roblox_web_preload", "roblox_web_leave", "roblox_web_site_presence",
    // 03/12/2026: o relatório "Check account" e o Account status são grátis.
    "check_account_standing", "check_account_report", "get_account_report",
];

const B17_PRO_ONLY_COMMANDS: &[&str] = &[
    "license_gate_language", "license_feature_data", "license_open_renew_page",
    "license_downgrade_to_free", "js_workspace_sync", "js_fs_tree", "js_fs_read", "js_fs_write",
    "js_fs_create", "js_fs_rename", "js_fs_delete", "js_list_scripts", "js_save_script_meta",
    "js_lib_sources", "js_run_bundle", "js_open_workspace_folder", "get_custom_gradient",
    "set_custom_gradient",
    "resolve_follow_target",
    "follow_user_with_accounts", "get_follow_user_state", "groups_search",
    "groups_icons", "groups_join_batch", "groups_cancel_join", "get_groups_join_state",
    "groups_check_membership", "groups_join_retry", "groups_popular", "begin_bulk_credentials",
    "change_password_random", "launch_preset", "close_preset_clients", "send_test_webhook",
    "send_discord_status_now", "live_accounts", "live_tiles", "set_live_accounts",
    "live_set_layout", "live_keep_minimized", "open_live_window", "close_live_window",
    "live_window_open", "live_focus_account", "open_overlay_window", "close_overlay_window",
    "toggle_overlay_window", "overlay_window_open", "overlay_snapshot", "overlay_afk_start",
    "overlay_afk_stop", "overlay_set_afk_interval", "get_overlay_settings", "set_overlay_hotkey",
    "set_overlay_corner", "get_overlay_opacity", "set_overlay_opacity", "set_hide_from_capture",
    "check_vip_links", "send_discord_summary_now", "get_cpu_control_info",
    "get_recordings", "save_recording", "duplicate_recording", "delete_recording",
    "set_default_recording", "set_account_recording", "play_recording_now",
    "stop_recording_playback", "get_recording_playback", "import_tinytask_recording",
    "play_recording_draft", "recording_window_area", "start_signup_session", "stop_signup_session",
    "get_signup_status",
];

/// Inputs from earlier batches: B01 dropped `test_auth` (D6), B02 added the
/// version-conflict answer. Both stay as they are.
#[test]
fn earlier_batches_registration_changes_stay() {
    let names: Vec<String> = b17_registered().into_iter().map(|(n, _)| n).collect();
    assert!(!names.iter().any(|n| n == "test_auth"));
    for n in ["answer_version_conflict_confirm", "answer_multi_roblox_confirm", "answer_outdated_version_confirm"] {
        assert!(names.iter().any(|x| x == n), "{n} must be registered in both builds");
    }
}

/// Every registered name is a `#[tauri::command]` function somewhere in `src/`.
#[test]
fn every_registered_command_is_defined_as_a_tauri_command() {
    fn walk(dir: &std::path::Path, out: &mut std::collections::HashSet<String>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let p = entry.path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().is_some_and(|e| e == "rs") {
                let text = std::fs::read_to_string(&p).unwrap_or_default().replace("\r\n", "\n");
                let mut rest = text.as_str();
                while let Some(at) = rest.find("#[tauri::command") {
                    rest = &rest[at + 1..];
                    if let Some(f) = rest.find("fn ") {
                        let name: String = rest[f + 3..]
                            .chars()
                            .take_while(|c| c.is_alphanumeric() || *c == '_')
                            .collect();
                        out.insert(name);
                    }
                }
            }
        }
    }
    let mut defined = std::collections::HashSet::new();
    walk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut defined);
    for (name, _) in b17_registered() {
        assert!(defined.contains(&name), "`{name}` is registered but no #[tauri::command] fn has that name");
    }
}

/// The handler is wrapped by the IPC guard (remote webviews and the PRO
/// licence gate never reach a command).
#[test]
fn the_invoke_handler_goes_through_the_ipc_guard() {
    let run = b17_code(b17_fn(&b17_read("lib.rs"), "run"));
    assert!(run.contains("invoke_handler(ipc_guard::guarded(tauri::generate_handler!["));
    assert_eq!(run.matches("invoke_handler(").count(), 1);
}

#[test]
fn plugins_are_registered_in_this_order_with_these_options() {
    let lib = b17_read("lib.rs");
    let run = b17_code(b17_fn(&lib, "run"));
    b17_in_order(
        &run,
        &[
            "tauri_plugin_single_instance::init(",
            "tauri_plugin_window_state::Builder::new()",
            ".with_filter(ipc_guard::tracks_window_state)",
            ".plugin(autostart_plugin())",
            ".plugin(tauri_plugin_process::init())",
            ".plugin(tauri_plugin_updater::Builder::new().build())",
            // 20/11/2026 (auditoria A-03): as janelas do app só navegam dentro do app.
            ".plugin(nav_guard::plugin())",
        ],
        "plugins",
    );
    assert_eq!(run.matches(".plugin(").count(), 6, "exactly six plugins");
    // Rebrand: the autostart entry keeps the old name (docs/rebrand-multialt.md).
    let auto = b17_fn(&lib, "autostart_plugin");
    assert!(auto.contains(".app_name(\"Roblox Account Manager\")"));
    // Window state: the main window is tracked; remote webviews and the overlay are not.
    assert!(ipc_guard::tracks_window_state("main"));
    assert!(!ipc_guard::tracks_window_state("overlay"));
    assert!(!ipc_guard::tracks_window_state("rbxweb-123"));
}

/// Startup never aborts because of the vault: a load error or a vault that
/// needs the password only goes to stderr, and the window is where the user
/// reads what happened.
#[test]
fn startup_never_fails_on_the_account_file() {
    let run = b17_code(b17_fn(&b17_read("lib.rs"), "run"));
    let pre = &run[..run.find("tauri::Builder::default()").expect("builder")];
    b17_in_order(pre, &["prepare_environment()", "crypto::init()", "AccountStore::new(", ".load()", ".needs_password()"], "boot");
    for bad in ["?;", ".expect(", ".unwrap()", "panic!", "process::exit"] {
        assert!(!pre.contains(bad), "boot before the builder must not abort (`{bad}`)");
    }
}

#[test]
fn a_second_instance_brings_the_window_back_and_forwards_its_arguments() {
    let run = b17_code(b17_fn(&b17_read("lib.rs"), "run"));
    let at = run.find("tauri_plugin_single_instance::init(").unwrap();
    let cb = b17_block(&run, at);
    // D10 (17/11/2026): a janela volta por `show_main_window` (show →
    // unminimize → focus, conferido em `tray_ids_labels_and_actions`).
    b17_in_order(cb, &["show_main_window(app)", "handle_cli_args(app, &args)"], "single instance");
}

#[test]
fn closing_the_app_closes_no_roblox_client() {
    let code = b17_code(&b17_read("lib.rs"));
    // Both platform versions of the cleanup only untrack and release the mutex.
    let mut found = 0;
    let mut rest = code.as_str();
    while let Some(at) = rest.find("fn cleanup_multi_roblox_on_exit(") {
        let body = b17_block(rest, at);
        found += 1;
        b17_in_order(body, &["exit_cleanup_plan(", ".untrack(", "disable_multi_roblox()"], "cleanup");
        assert!(body.contains("\"EnableMultiRbx\""));
        let lower = body.to_lowercase();
        for bad in ["kill", "terminate", "close_all", "taskkill", "stop_process"] {
            assert!(!lower.contains(bad), "exit cleanup must not `{bad}`");
        }
        let end = rest[at..].find(body).unwrap() + at + body.len();
        rest = &rest[end..];
    }
    assert_eq!(found, 2, "Windows and macOS cleanups");
    for f in ["restore_roblox_settings_on_exit", "exit_cleanup_plan"] {
        let lower = b17_fn(&code, f).to_lowercase();
        for bad in ["kill", "terminate"] {
            assert!(!lower.contains(bad), "{f} must not `{bad}`");
        }
    }
    // The decision has two outcomes only, and the client count never changes it.
    let decl = b17_block(&code, code.find("enum ExitCleanup").unwrap());
    let variants: Vec<&str> = decl
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('{') && !l.starts_with('}') && !l.starts_with("///"))
        .collect();
    assert_eq!(variants, vec!["Nothing,", "ReleaseSingleton,"]);
    for n in 0..=40 {
        assert_eq!(exit_cleanup_plan(true, n), ExitCleanup::ReleaseSingleton);
        assert_eq!(exit_cleanup_plan(false, n), ExitCleanup::Nothing);
    }
}

/// Settings restore at exit: decided once, never closes a client, waits when
/// any Roblox (the app's or the website's) is running.
#[test]
fn roblox_settings_restore_on_exit_is_decided_once_and_waits_for_any_client() {
    let code = b17_code(&b17_read("lib.rs"));
    let f = b17_fn(&code, "restore_roblox_settings_on_exit");
    b17_in_order(f, &["SETTINGS_EXIT_DECIDED.swap(true", "return;", "settings_on_exit_plan("], "decided once");
    assert!(roblox_running_for_settings(&[1]));
    assert!(!roblox_running_for_settings(&[]));
    assert_eq!(settings_on_exit_plan(true, true, true), SettingsOnExit::WaitForClients);
    assert_eq!(settings_on_exit_plan(true, true, false), SettingsOnExit::Restore);
    assert!(settings_restore_enabled(true));
    assert!(!settings_restore_enabled(false));
    let lp = b17_fn(&code, "start_settings_restore_loop");
    assert!(lp.contains("Duration::from_secs(1)"), "the restore loop polls every second");
}

/// Closing the main window ends the app (no hide-to-tray): nothing in lib.rs
/// intercepts the close request.
#[test]
fn closing_the_main_window_quits() {
    let code = b17_code(&b17_read("lib.rs"));
    let production = &code[..code.find("mod b17_lib_contract_tests").unwrap_or(code.len())];
    for bad in ["prevent_close", "CloseRequested", "prevent_exit", "on_window_event"] {
        assert!(!production.contains(bad), "{bad}");
    }
}

/// D2 (17/11/2026): one clock helper for unique names, instead of the same
/// `SystemTime` chain in every test module.
#[test]
fn the_shared_clock_helper_counts_nanoseconds_since_1970() {
    let first = unix_nanos();
    assert!(first > 1_700_000_000_000_000_000, "after November 2023");
    assert!(unix_nanos() >= first);
}


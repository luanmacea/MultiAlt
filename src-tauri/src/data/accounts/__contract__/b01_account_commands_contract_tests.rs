//! B01 contract: the account IPC commands (`data/accounts/commands.rs`) —
//! names, async-ness, argument names and types in order, registration in
//! `lib.rs`, the JSON the screens read back, and the order of the steps that
//! decide what is written (credentials kept on edit, password remembered only
//! after an unlock that worked, the remembered password forgotten when the
//! method changes). See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md,
//! section 8. Declared in `data/accounts.rs`, so `super` is
//! `crate::data::accounts`. Signatures are read from the source because a
//! command needs a running app to be called.

#![allow(dead_code)]

use super::*;

include!("../../../commands/__contract__/b01_source_scan.rs");

const FILE: &str = "data/accounts/commands.rs";

fn production() -> String {
    b01_production(&b01_read(FILE))
}

fn args(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

/// (command, async, IPC arguments in order). The front sends camelCase
/// (`securityToken`, `userIds`, `rememberHours`, `fileData`, `batchId`); Tauri
/// maps them to these snake_case names.
fn commands() -> Vec<(&'static str, bool, Vec<(String, String)>)> {
    vec![
        ("get_accounts", false, args(&[])),
        ("save_accounts", false, args(&[])),
        ("add_account", false, args(&[("security_token", "String"), ("username", "String"), ("user_id", "i64"), ("password", "Option<String>")])),
        ("remove_account", false, args(&[("user_id", "i64")])),
        ("remove_accounts", false, args(&[("user_ids", "Vec<i64>")])),
        ("undo_remove_accounts", false, args(&[("batch_id", "u64")])),
        ("rename_group", false, args(&[("from", "String"), ("to", "String")])),
        ("update_account", false, args(&[("account", "Account")])),
        ("unlock_accounts", false, args(&[("password", "String"), ("remember_hours", "Option<u64>")])),
        ("try_remembered_unlock", false, args(&[])),
        ("remembered_unlock_state", false, args(&[])),
        ("forget_remembered_unlock", false, args(&[])),
        ("is_accounts_encrypted", false, args(&[])),
        ("needs_password", false, args(&[])),
        ("vault_key_warning", false, args(&[])),
        ("account_save_failure", false, args(&[])),
        ("retry_account_save", false, args(&[])),
        ("set_encryption_password", false, args(&[("password", "Option<String>")])),
        ("verify_app_password", false, args(&[("password", "String")])),
        ("reorder_accounts", false, args(&[("user_ids", "Vec<i64>")])),
        ("import_old_account_data", false, args(&[("file_data", "Vec<u8>"), ("password", "Option<String>")])),
        ("export_accounts_with_password", false, args(&[("password", "String")])),
        ("export_accounts_without_password", false, args(&[])),
        ("preview_password_import", false, args(&[("csv", "String")])),
        ("apply_password_import", false, args(&[("csv", "String"), ("user_ids", "Vec<i64>")])),
    ]
}

#[test]
fn every_account_command_keeps_its_name_arguments_and_registration() {
    let src = production();
    for (name, is_async, expected) in commands() {
        assert!(b01_is_command(&src, name), "{name} is a #[tauri::command]");
        let (asyncness, _) = b01_signature(&src, name);
        assert_eq!(asyncness, is_async, "{name} async");
        assert_eq!(b01_ipc_args(&src, name), expected, "{name} arguments");
        assert!(b01_registered(name), "{name} is in generate_handler!");
    }
}

#[test]
fn the_exports_run_off_the_window_thread() {
    let src = production();
    for name in ["export_accounts_with_password", "export_accounts_without_password"] {
        let text = b01_fn_text(&src, name);
        let lines: Vec<&str> = src.lines().collect();
        let at = b01_fn_line(&lines, name).unwrap();
        assert!(lines[..at].iter().rev().take(4).any(|l| l.trim() == "#[tauri::command(async)]"), "{name}: {text}");
    }
}

/// 20/11/2026 (auditoria A-03): o corpo do `update_account` passou para
/// `apply_screen_edit`, para ter teste de comportamento sem um app rodando
/// (`screen_account_tests`). A regra continua a mesma, e o comando so chama o
/// ajudante.
#[test]
fn editing_an_account_takes_the_credentials_from_the_store_first() {
    let command = b01_fn_text(&production(), "update_account");
    assert!(command.contains("apply_screen_edit("), "{command}");
    assert!(!command.contains(".update(") && !command.contains(".add("), "the command writes only through the helper: {command}");
    // F-09 (fiscalização v3, 21/11/2026): the credentials are copied from the
    // stored record **inside** the store's lock, at the moment of the write.
    // Reading first and writing the whole record later undid a password change
    // that landed in between.
    let body = b01_fn_text(&production(), "apply_screen_edit");
    assert!(body.contains("update_keeping_credentials("), "{body}");
    assert!(!body.contains(".update(") && !body.contains("get_all()"), "{body}");
    let store = b01_production(&b01_read("data/accounts/store.rs"));
    let from = store.find("pub fn update_keeping_credentials(").expect("the store method");
    let write = &store[from..from + store[from..].find("\n    }\n").expect("end of the method")];
    let inside = write.find("update_with(").expect("the change runs inside the lock");
    let keep = write.find("keep_credentials_from").expect("credentials come from the store");
    assert!(inside < keep, "{write}");
}

/// 20/11/2026 (auditoria A-03): o `get_accounts` nao devolve mais a conta
/// inteira. A tela recebe `ScreenAccount`: sem `SecurityToken`, `Password` e
/// `PasswordHistory`, com `HasCookie`, `HasPassword` e `PasswordHistoryCount`.
#[test]
fn the_account_list_goes_to_the_screen_without_credentials() {
    let body = b01_fn_text(&production(), "get_accounts");
    assert!(body.contains("Result<Vec<ScreenAccount>, String>"), "{body}");
    let mut account = Account::new("cookie".into(), "ann".into(), 7);
    account.replace_password("old");
    account.replace_password("new");
    let json = serde_json::to_value(ScreenAccount::from(&account)).unwrap();
    let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "Alias", "BrowserTrackerID", "Description", "Fields", "HasCookie", "HasPassword", "LastAttemptedRefresh",
            "LastUse", "PasswordHistoryCount", "UserID", "Username", "Valid",
        ]
    );
    assert_eq!((&json["HasCookie"], &json["HasPassword"], &json["PasswordHistoryCount"]), (&serde_json::json!(true), &serde_json::json!(true), &serde_json::json!(1)));
    // `Group` e `HumanCheckAt` seguem a regra do arquivo: so aparecem quando ha o que dizer.
    account.group = "Farm".into();
    account.human_check_at = Some("2026-11-20T00:00:00Z".into());
    let json = serde_json::to_value(ScreenAccount::from(&account)).unwrap();
    assert_eq!(json["Group"], "Farm");
    assert_eq!(json["HumanCheckAt"], "2026-11-20T00:00:00Z");
}

#[test]
fn a_new_account_gets_the_typed_password_and_goes_through_the_store_add() {
    let body = b01_fn_text(&production(), "add_account");
    assert!(body.contains("Account::new("), "{body}");
    assert!(body.contains(".add("), "{body}");
}

#[test]
fn the_password_is_remembered_only_after_the_unlock_worked() {
    let body = b01_fn_text(&production(), "unlock_accounts");
    let unlock = body.find("load_with_password").expect("unlock");
    let remember = body.find("remember(").expect("remember");
    let forget = body.find("forget()").expect("forget when not asked");
    assert!(unlock < remember && unlock < forget, "{body}");
    let body = b01_fn_text(&production(), "try_remembered_unlock");
    assert!(body.contains("remembered_password()") && body.contains("forget()"), "{body}");
}

#[test]
fn changing_the_method_forgets_the_remembered_password_after_it_worked() {
    let body = b01_fn_text(&production(), "set_encryption_password");
    let set = body.find("set_password(").expect("set");
    let forget = body.find("forget()").expect("forget");
    assert!(set < forget, "{body}");
}

#[test]
fn the_json_the_screens_read_keeps_its_keys() {
    let state = RememberState { supported: true, active: false, default_hours: 24 };
    assert_eq!(
        serde_json::to_value(&state).unwrap(),
        serde_json::json!({"supported": true, "active": false, "defaultHours": 24})
    );
    let removed = RemoveBatchResult { batch_id: 3, count: 2 };
    assert_eq!(serde_json::to_value(&removed).unwrap(), serde_json::json!({"batchId": 3, "count": 2}));
    let summary = OldAccountImportSummary { total: 4, added: 1, replaced: 2, skipped: 1 };
    assert_eq!(
        serde_json::to_value(&summary).unwrap(),
        serde_json::json!({"total": 4, "added": 1, "replaced": 2, "skipped": 1})
    );
    let warning = VaultKeyWarning::weak_wrapper(std::path::Path::new("C:/d/AccountData.key"));
    let json = serde_json::to_value(&warning).unwrap();
    assert_eq!(json["code"], "weakWrapper");
    assert!(json.get("detail").is_none(), "no detail key when there is none");
    let warning = VaultKeyWarning::write_failed(std::path::Path::new("p"), "os error 5", true);
    assert_eq!(serde_json::to_value(&warning).unwrap(), serde_json::json!({"code": "writeFailedTransient", "path": "p", "detail": "os error 5"}));
    assert_eq!(VaultKeyWarning::write_failed(std::path::Path::new("p"), "x", false).code, "writeFailed");
    assert_eq!(VaultKeyWarning::sync_unconfirmed(std::path::Path::new("p")).code, "syncUnconfirmed");
    assert_eq!(VaultKeyWarning::migration_failed(std::path::Path::new("p"), "x").code, "migrationFailed");
    assert_eq!(VAULT_KEY_WARNING_EVENT, "vault-key-warning-changed");
}

#[test]
fn export_files_are_named_so_the_import_accepts_them() {
    use chrono::TimeZone;
    let at = chrono::Local.with_ymd_and_hms(2026, 11, 16, 10, 20, 30).unwrap();
    assert_eq!(account_export_file_name(at), "AccountData-export-20261116-102030.json");
    assert_eq!(unprotected_account_export_file_name(at), "AccountData-export-unprotected-20261116-102030.json");
    let body = b01_fn_text(&production(), "save_account_export");
    assert!(body.contains("\"exports\""), "exports go to <data folder>/exports: {body}");
}

#[test]
fn the_vault_file_is_account_data_json_in_the_data_folder() {
    let body = b01_fn_text(&production(), "get_account_data_path");
    assert!(body.contains("get_runtime_data_dir()") && body.contains("\"AccountData.json\""), "{body}");
}

#[test]
fn wrong_passwords_on_the_lock_screen_wait_longer_each_time() {
    let attempts = Mutex::new(AppLockAttempts { failures: 0, blocked_until: None });
    let now = std::time::Instant::now();
    let verify = |p: &str| Ok(p == "right");
    for _ in 0..3 {
        assert_eq!(check_app_password(&attempts, now, verify, "wrong"), Err("Wrong password.".to_string()));
    }
    let err = check_app_password(&attempts, now, verify, "right").unwrap_err();
    assert_eq!(err, "Too many wrong passwords. Wait 5 seconds and try again.");
    assert_eq!(check_app_password(&attempts, now + std::time::Duration::from_secs(5), verify, "right"), Ok(()));
    let no_password = |_: &str| Err("No app password is set.".to_string());
    assert_eq!(check_app_password(&attempts, now, no_password, "x"), Err("No app password is set.".to_string()));
}

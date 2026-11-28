//! B01 contract: the account record (`data/accounts/model.rs`) as it sits in
//! AccountData.json. Key names and spelling, what is omitted, the date format
//! written and every date format read, null and missing fields from older
//! files, and the stored-password rules (`replace_password` and friends). See
//! docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md, sections 4 and 7.
//! Declared in `data/accounts.rs`, so `super` is `crate::data::accounts`.

#![allow(dead_code)]

use super::*;

include!("../../__contract__/b01_fixtures.rs");

fn at(rfc3339: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(rfc3339).unwrap().with_timezone(&Utc)
}

/// Byte-for-byte what the vault holds for two accounts (2-space pretty JSON).
const SNAPSHOT: &str = r#"[
  {
    "Valid": true,
    "SecurityToken": "TOKEN-1",
    "Username": "snap_user",
    "LastUse": "2026-11-16T10:20:30.500",
    "Alias": "Alias",
    "Description": "Desc",
    "Password": "pw-now",
    "PasswordHistory": [
      "pw-old"
    ],
    "Group": "Farm",
    "UserID": 77,
    "Fields": {
      "Note": "x"
    },
    "LastAttemptedRefresh": "2026-11-15T08:00:00",
    "BrowserTrackerID": "99",
    "HumanCheckAt": "2026-11-16T10:00:00+00:00"
  },
  {
    "Valid": true,
    "SecurityToken": "",
    "Username": "bare",
    "LastUse": "2026-11-16T10:20:30.500",
    "Alias": "",
    "Description": "",
    "Password": "",
    "UserID": 78,
    "Fields": {},
    "LastAttemptedRefresh": "2026-11-15T08:00:00",
    "BrowserTrackerID": ""
  }
]"#;

fn snapshot_accounts() -> Vec<Account> {
    let mut a = Account::new("TOKEN-1".into(), "snap_user".into(), 77);
    a.last_use = at("2026-11-16T10:20:30.5Z");
    a.last_attempted_refresh = at("2026-11-15T08:00:00Z");
    a.alias = "Alias".into();
    a.description = "Desc".into();
    a.replace_password("pw-old");
    a.replace_password("pw-now");
    a.group = "Farm".into();
    a.fields.insert("Note".into(), "x".into());
    a.browser_tracker_id = "99".into();
    a.human_check_at = Some("2026-11-16T10:00:00+00:00".into());
    let mut b = Account::new(String::new(), "bare".into(), 78);
    b.last_use = a.last_use;
    b.last_attempted_refresh = a.last_attempted_refresh;
    vec![a, b]
}

/// The snapshot with CRLF turned into LF: a Windows checkout may store this
/// source with CRLF, and rustc keeps raw strings as written.
fn snapshot() -> String {
    SNAPSHOT.replace("\r\n", "\n")
}

#[test]
fn accounts_serialize_byte_for_byte_like_the_vault_holds_them() {
    assert_eq!(serde_json::to_string_pretty(&snapshot_accounts()).unwrap(), snapshot());
}

#[test]
fn the_snapshot_reads_back_into_the_same_accounts() {
    let read: Vec<Account> = serde_json::from_str(&snapshot()).unwrap();
    assert_eq!(serde_json::to_string_pretty(&read).unwrap(), snapshot());
}

#[test]
fn a_file_from_the_current_app_and_one_from_the_old_app_both_load() {
    let accounts: Vec<Account> = serde_json::from_str(B01_PLAIN_V4).expect("fixture parses");
    assert_eq!(accounts.len(), 2);
    let one = &accounts[0];
    assert!(one.valid);
    assert_eq!(one.security_token, "B01-CONTRACT-COOKIE-ONE");
    assert_eq!(one.username, "contract_alt_one");
    assert_eq!(one.last_use, at("2026-11-16T10:20:30.123456789Z"));
    assert_eq!(one.alias, "Main");
    assert_eq!(one.description, "first");
    assert_eq!(one.password, "Pass-one-1");
    assert_eq!(one.password_history, vec!["old-one-b".to_string(), "old-one-a".to_string()]);
    assert_eq!(one.group, "Farm");
    assert_eq!(one.user_id, 1001);
    assert_eq!(one.fields.get("Note").map(String::as_str), Some("x"));
    assert_eq!(one.last_attempted_refresh, at("2026-11-15T08:00:00Z"));
    assert_eq!(one.browser_tracker_id, "123456789");
    assert_eq!(one.human_check_at.as_deref(), Some("2026-11-16T10:00:00+00:00"));

    let two = &accounts[1];
    assert!(!two.valid);
    assert_eq!(two.security_token, "");
    assert_eq!(two.last_use, at("2020-01-02T03:04:05.6Z"));
    assert_eq!((two.alias.as_str(), two.description.as_str(), two.password.as_str()), ("", "", ""));
    assert!(two.password_history.is_empty());
    assert_eq!(two.group, "Default", "null group is the Default group");
    assert!(two.fields.is_empty());
    assert_eq!(two.browser_tracker_id, "42", "the legacy BrowserTrackerId spelling is read");
    assert!(two.human_check_at.is_none());
    let age = Utc::now() - two.last_attempted_refresh;
    assert!(age.num_seconds().abs() < 120, "a null date falls back to now");
}

#[test]
fn missing_fields_take_the_defaults_and_null_field_values_become_empty() {
    let accounts: Vec<Account> =
        serde_json::from_str(r#"[{"UserID":5,"Fields":{"a":null,"b":"1"},"LastUse":"  "}]"#).unwrap();
    let a = &accounts[0];
    assert!(!a.valid, "Valid defaults to false when missing");
    assert_eq!(a.username, "");
    assert_eq!(a.group, "Default");
    assert_eq!(a.fields.get("a").map(String::as_str), Some(""));
    assert_eq!(a.fields.get("b").map(String::as_str), Some("1"));
    assert!((Utc::now() - a.last_use).num_seconds().abs() < 120, "a blank date falls back to now");
}

#[test]
fn dates_are_read_in_rfc3339_and_both_csharp_forms_and_anything_else_fails() {
    let read = |s: &str| serde_json::from_str::<Vec<Account>>(&format!(r#"[{{"UserID":1,"LastUse":"{s}"}}]"#));
    assert_eq!(read("2026-01-02T03:04:05+02:00").unwrap()[0].last_use, at("2026-01-02T01:04:05Z"));
    assert_eq!(read("2026-01-02T03:04:05.250").unwrap()[0].last_use, at("2026-01-02T03:04:05.25Z"));
    assert_eq!(read("2026-01-02T03:04:05").unwrap()[0].last_use, at("2026-01-02T03:04:05Z"));
    let err = read("02/01/2026").unwrap_err().to_string();
    assert!(err.contains("Failed to parse datetime: 02/01/2026"), "{err}");
}

#[test]
fn the_default_group_and_empty_extras_are_left_out_of_the_file() {
    let json = serde_json::to_value(Account::new("t".into(), "u".into(), 1)).unwrap();
    let obj = json.as_object().unwrap();
    assert!(!obj.contains_key("Group"));
    assert!(!obj.contains_key("PasswordHistory"));
    assert!(!obj.contains_key("HumanCheckAt"));
    assert!(obj.contains_key("Password"), "Password is always written, even empty");
}

#[test]
fn a_new_account_is_valid_in_the_default_group_with_no_password() {
    let a = Account::new("cookie".into(), "name".into(), 9);
    assert!(a.valid);
    assert_eq!((a.security_token.as_str(), a.username.as_str(), a.user_id), ("cookie", "name", 9));
    assert_eq!(a.group, "Default");
    assert_eq!(a.password, "");
    assert!(a.password_history.is_empty() && a.fields.is_empty() && a.human_check_at.is_none());
    let d = Account::default();
    assert!(!d.valid);
    assert_eq!(d.group, "Default");
}

// ---- stored password rules (CLAUDE.md, "Senha guardada nunca se perde") ----

#[test]
fn replacing_keeps_the_previous_password_newest_first_and_at_most_five() {
    assert_eq!(PASSWORD_HISTORY_MAX, 5);
    let mut a = Account::new("c".into(), "u".into(), 1);
    for p in ["p1", "p2", "p3", "p4", "p5", "p6", "p7"] {
        a.replace_password(p);
    }
    assert_eq!(a.password, "p7");
    assert_eq!(a.password_history, vec!["p6", "p5", "p4", "p3", "p2"]);
}

#[test]
fn an_empty_or_identical_password_never_changes_the_saved_one() {
    let mut a = Account::new("c".into(), "u".into(), 1);
    a.replace_password("saved");
    a.replace_password("");
    a.replace_password("saved");
    assert_eq!(a.password, "saved");
    assert!(a.password_history.is_empty());
    // Going back to an older password moves it out of the history.
    a.replace_password("next");
    a.replace_password("saved");
    assert_eq!(a.password, "saved");
    assert_eq!(a.password_history, vec!["next"]);
}

#[test]
fn editing_from_the_screen_keeps_cookie_password_and_history_from_the_store() {
    let mut stored = Account::new("fresh-cookie".into(), "u".into(), 1);
    stored.replace_password("old");
    stored.replace_password("current");
    let mut edited = Account::new("stale-cookie".into(), "u".into(), 1);
    edited.alias = "New alias".into();
    edited.password_history = vec!["typed-on-screen".into()];
    edited.keep_credentials_from(&stored);
    assert_eq!(edited.security_token, "fresh-cookie");
    assert_eq!(edited.password, "current");
    assert_eq!(edited.password_history, vec!["old"]);
    assert_eq!(edited.alias, "New alias");
}

#[test]
fn an_imported_copy_updates_everything_but_never_loses_a_saved_password() {
    let mut saved = Account::new("saved-cookie".into(), "u".into(), 1);
    saved.replace_password("saved-pw");
    let mut file = Account::new(String::new(), "u".into(), 1);
    file.alias = "from file".into();
    let merged = saved.merged_with_import(file);
    assert_eq!(merged.alias, "from file");
    assert_eq!(merged.security_token, "saved-cookie", "an empty cookie in the file keeps the session");
    assert_eq!(merged.password, "saved-pw", "an empty password in the file keeps the saved one");

    let mut file = Account::new("file-cookie".into(), "u".into(), 1);
    file.replace_password("file-pw");
    file.password_history = vec!["file-old".into()];
    let merged = saved.merged_with_import(file);
    assert_eq!(merged.security_token, "file-cookie");
    assert_eq!(merged.password, "file-pw");
    assert_eq!(merged.password_history, vec!["saved-pw", "file-old"]);
}

//! B01 contract: the account store (`data/accounts/store.rs`) against files on
//! disk. Each era of AccountData.json has to open (password vault, device-key
//! vault, plain JSON from the C# app), the migration has to leave its `.bak`,
//! the degraded plain-text path has to keep working, the encryption method can
//! be switched both ways, and the stored password survives every write path
//! the store owns (add, relogin, import, dedupe). See
//! docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md, sections 4–7.
//!
//! Declared in `data/accounts.rs`, so `super` is `crate::data::accounts`.
//! Every vault lives in its own temp folder; the real data folder, the network
//! and the "remember me" file are never touched.

#![allow(dead_code)]

use super::*;

include!("../../__contract__/b01_fixtures.rs");

struct Vault {
    dir: B01Dir,
    store: AccountStore,
}

impl Vault {
    fn new(tag: &str) -> Self {
        let dir = B01Dir::new(tag);
        let store = AccountStore::new(dir.path("AccountData.json"));
        Self { dir, store }
    }
    /// A second store over the same folder: what the next app start sees.
    fn reopen(&self) -> AccountStore {
        AccountStore::new(self.vault_path())
    }
    fn vault_path(&self) -> std::path::PathBuf {
        self.dir.path("AccountData.json")
    }
    fn key_path(&self) -> std::path::PathBuf {
        self.dir.path("AccountData.key")
    }
    fn bytes(&self) -> Vec<u8> {
        std::fs::read(self.vault_path()).expect("vault on disk")
    }
    fn write(&self, bytes: &[u8]) {
        std::fs::write(self.vault_path(), bytes).unwrap();
    }
    /// Opens the vault on disk with the master in the `.key` next to it.
    fn plain_with_device_key(&self) -> Vec<u8> {
        let master = crate::data::vault_key::load_master_key(&self.key_path()).expect(".key opens").master;
        crypto::decrypt(&self.bytes(), &crate::data::vault_key::master_password_hash(&master)).expect("vault opens with the .key")
    }
    fn plain_with_password(&self, password: &str) -> Vec<u8> {
        crypto::decrypt(&self.bytes(), &crypto::hash_password(password)).expect("vault opens with the password")
    }
}

fn ids(accounts: &[Account]) -> Vec<i64> {
    accounts.iter().map(|a| a.user_id).collect()
}

fn account(id: i64, cookie: &str) -> Account {
    Account::new(cookie.into(), format!("user{id}"), id)
}

fn with_password(id: i64, cookie: &str, password: &str) -> Account {
    let mut a = account(id, cookie);
    a.replace_password(password);
    a
}

fn find(store: &AccountStore, id: i64) -> Account {
    store.get_all().unwrap().into_iter().find(|a| a.user_id == id).expect("account")
}

// ---- opening each era ------------------------------------------------------------

#[test]
fn a_password_vault_asks_for_the_password_and_opens_with_it_trimmed() {
    let v = Vault::new("pw-open");
    v.write(&b01_unhex(B01_VAULT_PASSWORD_HEX));
    let err = v.store.load().unwrap_err();
    assert!(err.starts_with("Password required for encrypted file"), "{err}");
    assert!(v.store.needs_password().unwrap());
    assert!(v.store.has_user_password().unwrap());
    assert!(v.store.is_encrypted().unwrap());

    let err = v.store.load_with_password("Contract Pass 02").unwrap_err();
    assert!(err.starts_with("Failed to decrypt: wrong password."), "{err}");
    assert_eq!(v.bytes(), b01_unhex(B01_VAULT_PASSWORD_HEX), "a wrong password writes nothing");

    v.store.load_with_password("  Contract Pass 01  ").expect("the password is trimmed");
    assert!(!v.store.needs_password().unwrap());
    assert!(v.store.has_user_password().unwrap());
    let accounts = v.store.get_all().unwrap();
    assert_eq!(ids(&accounts), vec![1001, 1002]);
    assert_eq!(accounts[0].password, "Pass-one-1");
    assert_eq!(accounts[0].password_history, vec!["old-one-b", "old-one-a"]);
    assert!(!v.key_path().exists(), "a password vault has no .key");
}

#[test]
fn saving_a_password_vault_keeps_it_on_the_same_password() {
    let v = Vault::new("pw-save");
    v.write(&b01_unhex(B01_VAULT_PASSWORD_HEX));
    v.store.load_with_password(B01_VAULT_PASSWORD).unwrap();
    v.store.add(account(1003, "cookie-3")).unwrap();
    let on_disk = v.bytes();
    assert!(on_disk.starts_with(crypto::RAM_HEADER));
    assert!(!v.dir.path("AccountData.json.tmp").exists(), "write-then-rename leaves no temp file");
    let plain = v.plain_with_password(B01_VAULT_PASSWORD);
    let accounts: Vec<Account> = serde_json::from_slice(&plain).unwrap();
    assert_eq!(ids(&accounts), vec![1001, 1002, 1003]);
    assert_eq!(String::from_utf8(plain).unwrap(), serde_json::to_string_pretty(&accounts).unwrap(), "pretty JSON inside");

    let next = v.reopen();
    assert!(next.load().is_err());
    next.load_with_password(B01_VAULT_PASSWORD).expect("next start opens it");
    assert_eq!(ids(&next.get_all().unwrap()), vec![1001, 1002, 1003]);
}

#[test]
fn a_device_key_vault_opens_on_its_own_and_saves_with_the_same_key() {
    let v = Vault::new("dev-open");
    v.write(&b01_unhex(B01_VAULT_DEVICE_HEX));
    crate::data::vault_key::store_master_key(&v.key_path(), &b01_fixture_master(), &crypto::primary_device_hash()).unwrap();
    v.store.load().expect("the .key opens the vault without a password");
    assert!(!v.store.needs_password().unwrap());
    assert!(!v.store.has_user_password().unwrap());
    assert!(v.store.is_encrypted().unwrap());
    assert_eq!(ids(&v.store.get_all().unwrap()), vec![1001, 1002]);
    assert!(crate::data::vault_key::key_file_holds_master(&v.key_path(), &b01_fixture_master()), "opening keeps the same master");

    v.store.add(account(1003, "cookie-3")).unwrap();
    let accounts: Vec<Account> = serde_json::from_slice(&v.plain_with_device_key()).unwrap();
    assert_eq!(ids(&accounts), vec![1001, 1002, 1003]);
    let again = crypto::decrypt(&v.bytes(), &crate::data::vault_key::master_password_hash(&b01_fixture_master()));
    assert!(again.is_ok(), "still the fixture's master");
}

#[test]
fn a_vault_whose_key_belongs_to_another_vault_stays_locked_and_untouched() {
    let v = Vault::new("dev-other");
    v.write(&b01_unhex(B01_VAULT_DEVICE_HEX));
    crate::data::vault_key::store_master_key(&v.key_path(), &[9u8; 32], &crypto::primary_device_hash()).unwrap();
    let err = v.store.load().unwrap_err();
    assert!(err.starts_with("Password required for encrypted file."), "{err}");
    assert!(err.contains("different device key"), "{err}");
    assert!(v.store.add(account(5, "c")).is_err(), "nothing is written over a vault that did not open");
    assert_eq!(v.bytes(), b01_unhex(B01_VAULT_DEVICE_HEX));
}

#[test]
fn a_plain_file_from_the_old_app_is_migrated_with_a_plain_bak_and_a_new_key() {
    let v = Vault::new("plain-migrate");
    v.write(B01_PLAIN_V4.as_bytes());
    v.store.load().expect("plain JSON loads and migrates");
    assert_eq!(
        std::fs::read(v.dir.path("AccountData.json.bak")).expect(".bak exists"),
        B01_PLAIN_V4.as_bytes(),
        "the .bak is the untouched plain file"
    );
    assert!(v.key_path().exists());
    assert!(v.bytes().starts_with(crypto::RAM_HEADER));
    let accounts: Vec<Account> = serde_json::from_slice(&v.plain_with_device_key()).unwrap();
    assert_eq!(ids(&accounts), vec![1001, 1002]);
    assert_eq!(accounts[1].browser_tracker_id, "42");
    assert!(!v.store.has_user_password().unwrap());
    assert!(v.store.vault_key_warning().is_none());

    let next = v.reopen();
    next.load().expect("next start opens it with the .key");
    assert_eq!(ids(&next.get_all().unwrap()), vec![1001, 1002]);
}

#[test]
fn a_fresh_install_starts_encrypted_with_the_device_key() {
    let v = Vault::new("fresh");
    v.store.load().expect("no file is a fresh install");
    assert!(v.key_path().exists(), "the key is created on the first start");
    assert!(v.store.get_all().unwrap().is_empty());
    v.store.add(account(7, "cookie-7")).unwrap();
    assert!(v.bytes().starts_with(crypto::RAM_HEADER), "the first save is already encrypted");
    let accounts: Vec<Account> = serde_json::from_slice(&v.plain_with_device_key()).unwrap();
    assert_eq!(ids(&accounts), vec![7]);
    assert!(!v.dir.path("AccountData.json.bak").exists(), "nothing to back up on a fresh install");
}

#[test]
fn an_empty_file_counts_as_a_fresh_install() {
    let v = Vault::new("empty-file");
    v.write(b"");
    v.store.load().expect("a 0-byte file is empty, not broken");
    v.store.add(account(8, "cookie-8")).unwrap();
    assert!(v.bytes().starts_with(crypto::RAM_HEADER));
}

#[test]
fn when_the_key_cannot_be_created_the_accounts_stay_usable_in_plain_text_with_a_warning() {
    let v = Vault::new("degraded");
    std::fs::create_dir_all(v.key_path()).unwrap(); // a folder where the .key should go
    let err = v.store.load().unwrap_err();
    assert!(err.contains("could not be created, so the account file was"), "{err}");
    let warning = v.store.vault_key_warning().expect("the banner says what happened");
    assert_eq!(warning.code, "migrationFailed");
    assert_eq!(warning.path, v.vault_path().display().to_string());
    let json = serde_json::to_value(&warning).unwrap();
    assert_eq!(json["code"], "migrationFailed");
    assert!(json.get("path").is_some() && json.get("detail").is_some());

    v.store.add(account(9, "cookie-9")).expect("the app keeps working");
    let on_disk = v.bytes();
    assert!(!crypto::is_encrypted(&on_disk), "degraded path writes plain JSON");
    let accounts: Vec<Account> = serde_json::from_slice(&on_disk).unwrap();
    assert_eq!(ids(&accounts), vec![9]);
    assert_eq!(String::from_utf8(on_disk).unwrap(), serde_json::to_string_pretty(&accounts).unwrap());
    assert!(!v.store.needs_password().unwrap());
}

#[test]
fn a_vault_that_did_not_open_is_never_overwritten() {
    let v = Vault::new("locked");
    v.write(&b01_unhex(B01_VAULT_PASSWORD_HEX));
    assert!(v.store.load().is_err());
    let err = v.store.add(account(5, "c")).unwrap_err();
    assert!(err.contains("refusing to overwrite"), "{err}");
    let err = v.store.set_password(Some("Another pass 1")).unwrap_err();
    assert_eq!(err, "Accounts are locked; unlock them before changing the password.");
    assert!(v.store.set_password(None).is_err());
    assert_eq!(v.bytes(), b01_unhex(B01_VAULT_PASSWORD_HEX));
    assert!(!v.key_path().exists());
}

#[test]
fn an_unreadable_plain_file_is_never_overwritten() {
    let v = Vault::new("garbage");
    v.write(b"{ not an account list");
    let err = v.store.load().unwrap_err();
    assert!(err.starts_with("Invalid account data format"), "{err}");
    assert!(v.store.add(account(5, "c")).is_err());
    assert_eq!(v.bytes(), b"{ not an account list");
}

// ---- switching the encryption method ------------------------------------------------

#[test]
fn a_password_needs_eight_characters_after_trimming() {
    let v = Vault::new("pw-rules");
    v.store.load().unwrap();
    assert_eq!(v.store.set_password(Some("   ")).unwrap_err(), "Password cannot be empty");
    assert_eq!(v.store.set_password(Some(" 1234567 ")).unwrap_err(), "The password needs 8 characters or more");
    assert!(v.key_path().exists(), "a refused password changes nothing");
}

#[test]
fn setting_a_password_removes_the_key_and_removing_it_brings_the_device_key_back() {
    let v = Vault::new("pw-switch");
    v.store.load().unwrap();
    v.store.add(with_password(11, "cookie-11", "acct-pw")).unwrap();

    v.store.set_password(Some("  Longer Pass  ")).unwrap();
    assert!(!v.key_path().exists(), "the password replaces the .key");
    assert!(v.store.has_user_password().unwrap());
    let accounts: Vec<Account> = serde_json::from_slice(&v.plain_with_password("Longer Pass")).unwrap();
    assert_eq!(accounts[0].password, "acct-pw");
    assert!(v.store.verify_password(" Longer Pass").unwrap());
    assert!(!v.store.verify_password("Longer").unwrap());

    v.store.set_password(None).unwrap();
    assert!(v.key_path().exists());
    assert!(!v.store.has_user_password().unwrap());
    let accounts: Vec<Account> = serde_json::from_slice(&v.plain_with_device_key()).unwrap();
    assert_eq!(ids(&accounts), vec![11]);
    assert_eq!(v.store.verify_password("Longer Pass").unwrap_err(), "No app password is set.");
}

// ---- writes that touch a stored password -------------------------------------------

#[test]
fn adding_an_existing_account_never_loses_its_saved_password() {
    let v = Vault::new("add");
    v.store.load().unwrap();
    v.store.add(with_password(21, "cookie-a", "first-pw")).unwrap();
    v.store.add(account(21, "cookie-b")).unwrap();
    let a = find(&v.store, 21);
    assert_eq!(a.security_token, "cookie-b");
    assert_eq!(a.password, "first-pw", "an add without a password keeps the saved one");

    v.store.add(with_password(21, "cookie-c", "second-pw")).unwrap();
    let a = find(&v.store, 21);
    assert_eq!(a.password, "second-pw");
    assert_eq!(a.password_history, vec!["first-pw"]);
    assert_eq!(v.store.get_all().unwrap().len(), 1);
}

#[test]
fn relogin_swaps_the_cookie_and_stores_the_typed_password_through_the_history() {
    let v = Vault::new("relogin");
    v.store.load().unwrap();
    let mut a = with_password(31, "old-cookie", "old-pw");
    a.valid = false;
    a.group = "Farm".into();
    v.store.add(a).unwrap();
    assert!(v.store.relogin(31, "new-cookie", None).unwrap());
    let a = find(&v.store, 31);
    assert_eq!((a.security_token.as_str(), a.valid, a.password.as_str()), ("new-cookie", true, "old-pw"));
    assert_eq!(a.group, "Farm");
    assert!(v.store.relogin(31, "newer-cookie", Some("typed-pw")).unwrap());
    let a = find(&v.store, 31);
    assert_eq!(a.password, "typed-pw");
    assert_eq!(a.password_history, vec!["old-pw"]);
    assert!(!v.store.relogin(99, "x", Some("y")).unwrap(), "unknown account");
}

#[test]
fn update_replaces_the_record_and_reports_unknown_accounts() {
    let v = Vault::new("update");
    v.store.load().unwrap();
    v.store.add(account(41, "c")).unwrap();
    let mut a = find(&v.store, 41);
    a.alias = "Renamed".into();
    assert!(v.store.update(a).unwrap());
    assert_eq!(find(&v.reopen_loaded(), 41).alias, "Renamed");
    assert!(!v.store.update(account(42, "c")).unwrap());
}

impl Vault {
    fn reopen_loaded(&self) -> AccountStore {
        let s = self.reopen();
        s.load().expect("reopen");
        s
    }
}

#[test]
fn remove_and_reorder_persist_and_ignore_unknown_ids() {
    let v = Vault::new("order");
    v.store.load().unwrap();
    for id in [1, 2, 3, 4] {
        v.store.add(account(id, "c")).unwrap();
    }
    v.store.reorder(&[3, 99, 1]).unwrap();
    assert_eq!(ids(&v.store.get_all().unwrap()), vec![3, 1, 2, 4]);
    assert!(v.store.remove(2).unwrap());
    assert!(!v.store.remove(2).unwrap());
    assert_eq!(ids(&v.reopen_loaded().get_all().unwrap()), vec![3, 1, 4]);
}

#[test]
fn a_write_lock_refuses_every_write_until_released() {
    let v = Vault::new("write-lock");
    v.store.load().unwrap();
    v.store.lock_writes_until_restart("a backup is being restored");
    assert!(v.store.writes_locked());
    let err = v.store.add(account(1, "c")).unwrap_err();
    assert_eq!(
        err,
        "Refusing to write the account file: a backup is being restored. Restart the app before changing accounts."
    );
    assert!(v.store.set_password(Some("Some password")).is_err());
    v.store.allow_writes_after_reload();
    v.store.add(account(1, "c")).unwrap();
}

// ---- import and export ---------------------------------------------------------------

#[test]
fn importing_a_plain_file_adds_then_replaces() {
    let v = Vault::new("import-plain");
    v.store.load().unwrap();
    let s = v.store.import_old_account_data(B01_PLAIN_V4.as_bytes(), None).unwrap();
    assert_eq!((s.total, s.added, s.replaced, s.skipped), (2, 2, 0, 0));
    let s = v.store.import_old_account_data(B01_PLAIN_V4.as_bytes(), None).unwrap();
    assert_eq!((s.total, s.added, s.replaced, s.skipped), (2, 0, 2, 0));
    assert_eq!(ids(&v.store.get_all().unwrap()), vec![1001, 1002]);
    let json = serde_json::to_value(&s).unwrap();
    assert_eq!(json, serde_json::json!({"total": 2, "added": 0, "replaced": 2, "skipped": 0}));
}

#[test]
fn an_encrypted_export_asks_for_its_password_by_code_and_trims_it() {
    let v = Vault::new("import-enc");
    v.store.load().unwrap();
    let file = b01_unhex(B01_EXPORT_HEX);
    assert_eq!(v.store.import_old_account_data(&file, None).unwrap_err(), "IMPORT_PASSWORD_REQUIRED");
    assert_eq!(IMPORT_PASSWORD_REQUIRED, "IMPORT_PASSWORD_REQUIRED");
    assert_eq!(
        v.store.import_old_account_data(&file, Some("Export Pass 98")).unwrap_err(),
        "Import password is incorrect"
    );
    let s = v.store.import_old_account_data(&file, Some(" Export Pass 99 ")).unwrap();
    assert_eq!((s.total, s.added), (2, 2));
    assert_eq!(find(&v.store, 1001).password, "Pass-one-1");
}

#[test]
fn a_copy_of_this_vault_imports_back_without_a_password() {
    let v = Vault::new("import-own");
    v.store.load().unwrap();
    v.store.add(account(51, "c")).unwrap();
    let own = v.bytes();
    let s = v.store.import_old_account_data(&own, None).expect("own device key is tried first");
    assert_eq!((s.total, s.replaced), (1, 1));
}

#[test]
fn an_import_never_erases_a_saved_password_and_skips_bad_and_repeated_records() {
    let v = Vault::new("import-merge");
    v.store.load().unwrap();
    v.store.add(with_password(61, "saved-cookie", "saved-pw")).unwrap();
    let file = br#"[
        {"UserID":61,"Username":"u61","SecurityToken":"","Password":null,"Alias":"from file"},
        {"UserID":0,"Username":"nobody"},
        {"UserID":62,"Username":"u62","Password":"p62"},
        {"UserID":62,"Username":"u62","Password":""}
    ]"#;
    let s = v.store.import_old_account_data(file, None).unwrap();
    assert_eq!((s.total, s.added, s.replaced, s.skipped), (4, 1, 1, 2));
    let a = find(&v.store, 61);
    assert_eq!(a.password, "saved-pw");
    assert_eq!(a.security_token, "saved-cookie");
    assert_eq!(a.alias, "from file");
    assert_eq!(find(&v.store, 62).password, "p62", "the later copy without a password does not erase it");
}

#[test]
fn exports_need_accounts_and_a_long_enough_password_and_round_trip_through_import() {
    let v = Vault::new("export");
    v.store.load().unwrap();
    assert_eq!(v.store.export_with_password("Export Pass 99").unwrap_err(), "There are no accounts to export.");
    v.store.import_old_account_data(B01_PLAIN_V4.as_bytes(), None).unwrap();
    assert_eq!(
        v.store.export_with_password(" 1234567 ").unwrap_err(),
        format!("The export password must be at least {MIN_EXPORT_PASSWORD_CHARS} characters")
    );
    assert_eq!(MIN_EXPORT_PASSWORD_CHARS, 8);
    let protected = v.store.export_with_password("  Export Pass 99  ").unwrap();
    assert!(protected.starts_with(crypto::RAM_HEADER));
    let plain = crypto::decrypt(&protected, &crypto::hash_password("Export Pass 99")).expect("the trimmed password opens it");
    assert_eq!(plain, v.store.export_without_password().unwrap(), "same JSON in both exports");
    let accounts: Vec<Account> = serde_json::from_slice(&plain).unwrap();
    assert_eq!(String::from_utf8(plain).unwrap(), serde_json::to_string_pretty(&accounts).unwrap());

    let other = Vault::new("export-other");
    other.store.load().unwrap();
    let s = other.store.import_old_account_data(&protected, Some(B01_EXPORT_PASSWORD)).unwrap();
    assert_eq!((s.total, s.added), (2, 2));
    assert_eq!(find(&other.store, 1001).password_history, vec!["old-one-b", "old-one-a"]);
}

#[test]
fn the_export_from_before_the_rewrite_reads_through_the_import() {
    let v = Vault::new("export-fixture");
    v.store.load().unwrap();
    let s = v.store.import_old_account_data(&b01_unhex(B01_EXPORT_HEX), Some(B01_EXPORT_PASSWORD)).unwrap();
    assert_eq!((s.total, s.added, s.replaced, s.skipped), (2, 2, 0, 0));
}

#[test]
fn verify_password_only_checks_and_never_reloads_or_writes() {
    let v = Vault::new("verify");
    v.write(&b01_unhex(B01_VAULT_PASSWORD_HEX));
    v.store.load_with_password(B01_VAULT_PASSWORD).unwrap();
    v.store.add(account(71, "c")).unwrap();
    let before = v.bytes();
    assert!(v.store.verify_password(&format!(" {B01_VAULT_PASSWORD} ")).unwrap());
    assert!(!v.store.verify_password("nope").unwrap());
    assert_eq!(v.bytes(), before);
    assert_eq!(ids(&v.store.get_all().unwrap()), vec![1001, 1002, 71]);
}

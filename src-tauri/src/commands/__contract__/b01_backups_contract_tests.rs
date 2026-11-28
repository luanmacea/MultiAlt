//! B01 contract: what a backup zip carries for the account vault
//! (`commands/backups.rs`). An encrypted AccountData.json and its
//! AccountData.key go into the zip byte for byte, come back byte for byte, and
//! the restored pair still opens; the zip layout, the manifest and the IPC
//! command names stay. See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md,
//! section 12. Declared at the end of `commands/backups.rs` (pulled into
//! `lib.rs` with `include!`), so `super` is the crate root. Temp folders only.

#![allow(dead_code)]

use super::*;

include!("b01_source_scan.rs");
include!("../../data/__contract__/b01_fixtures.rs");

fn layout(dir: &B01Dir) -> BackupLayout {
    let data_dir = dir.path("data");
    std::fs::create_dir_all(&data_dir).unwrap();
    BackupLayout { versions_catalog: data_dir.join(VERSIONS_CATALOG_NAME), data_dir }
}

fn zip_entries(path: &std::path::Path) -> Vec<String> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
    let mut names: Vec<String> = (0..archive.len()).map(|i| archive.by_index(i).unwrap().name().to_string()).collect();
    names.sort();
    names
}

fn seed_vault(layout: &BackupLayout) -> (Vec<u8>, Vec<u8>) {
    let vault = b01_unhex(B01_VAULT_DEVICE_HEX);
    std::fs::write(layout.data_dir.join("AccountData.json"), &vault).unwrap();
    let key_path = layout.data_dir.join("AccountData.key");
    crate::data::vault_key::store_master_key(&key_path, &b01_fixture_master(), &crate::data::crypto::primary_device_hash()).unwrap();
    (vault, std::fs::read(key_path).unwrap())
}

#[test]
fn the_backups_live_in_a_backups_folder_and_are_named_by_date_and_label() {
    let dir = B01Dir::new("bk-names");
    let l = layout(&dir);
    assert_eq!(l.backups_dir(), l.data_dir.join("backups"));
    assert_eq!(BACKUPS_DIR_NAME, "backups");
    assert_eq!(BACKUP_MANIFEST_NAME, "backup-manifest.json");
    assert_eq!(BACKUP_FORMAT, "ram-backup-v1");
    let at = chrono::DateTime::parse_from_rfc3339("2026-11-16T10:20:30Z").unwrap().with_timezone(&chrono::Utc);
    assert_eq!(backup_file_name(at, None), "backup-20261116-102030.zip");
    assert_eq!(backup_file_name(at, Some("before move!")), "backup-20261116-102030-before-move.zip");
}

#[test]
fn a_backup_carries_the_vault_and_its_key_byte_for_byte_and_they_come_back_and_open() {
    let dir = B01Dir::new("bk-roundtrip");
    let l = layout(&dir);
    let (vault, key) = seed_vault(&l);
    // The plain copy the migration leaves is not a data file: it is not backed up.
    std::fs::write(l.data_dir.join("AccountData.json.bak"), B01_PLAIN_V4).unwrap();
    let at = chrono::DateTime::parse_from_rfc3339("2026-11-16T10:20:30Z").unwrap().with_timezone(&chrono::Utc);
    let entry = create_backup_with_version_in(&l, Some("b01"), false, at, Some("v9.9.9")).unwrap();
    assert_eq!(entry.file_name, "backup-20261116-102030-b01.zip");
    assert_eq!(entry.id, "backup-20261116-102030-b01");
    assert!(entry.valid && !entry.automatic);
    let zip_path = l.backups_dir().join(&entry.file_name);
    assert_eq!(zip_entries(&zip_path), vec!["AccountData.json", "AccountData.key", "backup-manifest.json"]);

    let manifest = read_manifest_from(&zip_path).unwrap();
    assert_eq!(manifest.format, "ram-backup-v1");
    assert_eq!(manifest.label.as_deref(), Some("b01"));
    assert_eq!(manifest.app_version.as_deref(), Some("v9.9.9"));
    let sizes: Vec<(String, u64)> = manifest.files.iter().map(|f| (f.name.clone(), f.size_bytes)).collect();
    assert!(sizes.contains(&("AccountData.json".to_string(), vault.len() as u64)));
    assert!(sizes.contains(&("AccountData.key".to_string(), key.len() as u64)));

    let other = B01Dir::new("bk-restore");
    let target = layout(&other);
    let outcome = restore_backup_archive(&target, &zip_path).unwrap();
    let mut restored = outcome.restored.clone();
    restored.sort();
    assert_eq!(restored, vec!["AccountData.json", "AccountData.key"]);
    assert!(outcome.skipped.is_empty());
    assert_eq!(std::fs::read(target.data_dir.join("AccountData.json")).unwrap(), vault);
    assert_eq!(std::fs::read(target.data_dir.join("AccountData.key")).unwrap(), key);
    assert!(restored_vault_key_requires_restart(&outcome.restored));
    assert!(restore_touches_accounts(&outcome.restored));

    // On the same Windows user the restored pair opens without a password.
    let store = crate::data::accounts::AccountStore::new(target.data_dir.join("AccountData.json"));
    store.load().expect("the restored vault opens with the restored key");
    assert_eq!(store.get_all().unwrap().len(), 2);
}

#[test]
fn a_zip_entry_outside_the_data_files_is_skipped_not_extracted() {
    let dir = B01Dir::new("bk-slip");
    let l = layout(&dir);
    let zip_path = dir.path("evil.zip");
    {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
        let opts = zip::write::FileOptions::default();
        for name in ["AccountData.json", "../AccountData.json", "AccountData.json.bak", "sub/AccountData.key", "C:/x.json"] {
            zip.start_file(name, opts).unwrap();
            zip.write_all(b"[]").unwrap();
        }
        zip.finish().unwrap();
    }
    let outcome = restore_backup_archive(&l, &zip_path).unwrap();
    assert_eq!(outcome.restored, vec!["AccountData.json"]);
    assert_eq!(outcome.skipped.len(), 4);
    assert!(!dir.path("AccountData.json").exists());
    assert!(!l.data_dir.join("AccountData.json.bak").exists());
}

#[test]
fn the_restore_report_and_the_folder_info_keep_their_keys() {
    let report = RestoreReport {
        backup_id: "b".into(),
        safety_backup_id: Some("s".into()),
        restored: vec!["AccountData.json".into()],
        skipped: vec![],
        accounts_reloaded: false,
        requires_restart: true,
        restart_reasons: vec!["r".into()],
        account_restore: AccountRestorePreview::default(),
    };
    let json = serde_json::to_value(&report).unwrap();
    let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(keys, vec!["accounts", "accountsHeldBack", "accountsReloaded", "backupId", "requiresRestart", "restartReasons", "restored", "safetyBackupId", "skipped"]);
    let info = BackupsInfo { dir: "d".into(), portable: false, total_bytes: 1, count: 2 };
    assert_eq!(serde_json::to_value(&info).unwrap(), serde_json::json!({"dir": "d", "portable": false, "totalBytes": 1, "count": 2}));
    let file = BackupFileEntry { name: "AccountData.json".into(), size_bytes: 3 };
    assert_eq!(serde_json::to_value(&file).unwrap(), serde_json::json!({"name": "AccountData.json", "sizeBytes": 3}));
}

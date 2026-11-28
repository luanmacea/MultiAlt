//! B01 contract: the device key file `AccountData.key` (`data/vault_key.rs`).
//! Where it lives, its JSON shape, the two wrappers (per-user DPAPI with its
//! own entropy, and the device hash), the master-to-hash rule and the "never
//! write a key that cannot open" guards. See
//! docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md, section 3.
//! Declared at the end of `data/vault_key.rs`, so `super` is
//! `crate::data::vault_key`. Key files only ever go to a temp folder.

#![allow(dead_code)]

use super::*;
use crate::data::crypto;

include!("b01_fixtures.rs");

fn read_json(path: &std::path::Path) -> serde_json::Value {
    serde_json::from_slice(&std::fs::read(path).expect("read key file")).expect("key file is JSON")
}

#[test]
fn the_key_file_sits_next_to_the_vault_with_the_key_extension() {
    let dir = std::path::Path::new("C:/data");
    assert_eq!(
        key_file_path_for(&dir.join("AccountData.json")),
        dir.join("AccountData.key")
    );
}

#[test]
fn the_master_key_is_32_random_bytes() {
    assert_eq!(MASTER_KEY_LEN, 32);
    let a = generate_master_key();
    assert_eq!(a.len(), 32);
    assert_ne!(a, generate_master_key());
}

#[test]
fn the_vault_secret_of_a_master_key_is_sha512_of_the_tagged_lowercase_hex() {
    let master = b01_fixture_master();
    let hex = b01_hex(&master);
    assert_eq!(hex, "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
    assert_eq!(master_password_hash(&master), b01_sha512(&format!("ram-master-v1|{hex}")));
}

#[test]
fn the_device_wrapper_is_the_vault_cipher_over_the_lowercase_hex_of_the_master() {
    let blob = b01_unhex(B01_KEYFILE_DEVICE_BLOB_HEX);
    let plain = crypto::decrypt(&blob, &b01_sha512(B01_FIXTURE_DEVICE_SECRET)).expect("fixture opens");
    assert_eq!(String::from_utf8(plain).unwrap(), b01_hex(&b01_fixture_master()));
}

#[test]
fn a_key_file_with_only_the_device_wrapper_opens_through_the_device_hashes() {
    let dir = B01Dir::new("vk-device");
    let key_path = dir.path("AccountData.key");
    let master = b01_fixture_master();
    // The constant candidate is valid on every machine.
    let device = crypto::encrypt(&b01_hex(&master), &crypto::device_hash_for_identifier("ram-device")).unwrap();
    std::fs::write(&key_path, format!("{{\"v\":1,\"device\":\"{}\"}}", b01_hex(&device))).unwrap();
    let recovered = load_master_key(&key_path).expect("opens");
    assert_eq!(recovered.master, master);
    assert!(!recovered.via_dpapi);
    assert!(key_file_holds_master(&key_path, &master));
    assert!(!key_file_holds_master(&key_path, &[7u8; 32]));
}

#[cfg(target_os = "windows")]
#[test]
fn a_key_file_with_only_the_dpapi_wrapper_opens_with_the_vault_entropy() {
    let dir = B01Dir::new("vk-dpapi");
    let key_path = dir.path("AccountData.key");
    let master = b01_fixture_master();
    let blob = crypto::dpapi_protect(&master, b"RAM4 vault master key v1").expect("dpapi");
    std::fs::write(&key_path, format!("{{\"v\":1,\"dpapi\":\"{}\"}}", b01_hex(&blob))).unwrap();
    let recovered = load_master_key(&key_path).expect("opens");
    assert_eq!(recovered.master, master);
    assert!(recovered.via_dpapi);

    // The remembered-unlock entropy is another feature: its blob never opens a vault key.
    let other = crypto::dpapi_protect(&master, b"RAM4 remembered unlock v1").expect("dpapi");
    std::fs::write(&key_path, format!("{{\"v\":1,\"dpapi\":\"{}\"}}", b01_hex(&other))).unwrap();
    assert!(load_master_key(&key_path).is_none());
}

#[test]
fn storing_writes_version_1_json_with_lowercase_hex_wrappers_and_no_clear_key() {
    let dir = B01Dir::new("vk-store");
    let key_path = dir.path("AccountData.key");
    let master = b01_fixture_master();
    let health = store_master_key(&key_path, &master, &crypto::primary_device_hash()).expect("store");
    assert!(health.device_present);
    assert_eq!(health.dpapi_present, cfg!(target_os = "windows"));

    let json = read_json(&key_path);
    let obj = json.as_object().expect("object");
    assert_eq!(obj.get("v"), Some(&serde_json::json!(1)));
    let mut keys: Vec<&str> = obj.keys().map(|k| k.as_str()).collect();
    keys.sort();
    let expected: Vec<&str> = if cfg!(target_os = "windows") { vec!["device", "dpapi", "v"] } else { vec!["device", "v"] };
    assert_eq!(keys, expected);
    for name in ["device", "dpapi"] {
        if let Some(hex) = obj.get(name).and_then(|v| v.as_str()) {
            assert!(hex.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{name} is lowercase hex");
        }
    }
    let device = b01_unhex(obj["device"].as_str().unwrap());
    assert!(device.starts_with(crypto::RAM_HEADER));
    let inner = crypto::decrypt(&device, &crypto::primary_device_hash()).expect("device wrapper opens");
    assert_eq!(String::from_utf8(inner).unwrap(), b01_hex(&master));

    let raw = std::fs::read_to_string(&key_path).unwrap();
    assert!(!raw.contains(&b01_hex(&master)), "the master never sits in the clear");
    assert!(!dir.path("AccountData.key.tmp").exists(), "the temp file is renamed away");
    assert_eq!(load_master_key(&key_path).expect("reopens").master, master);
}

#[test]
fn a_master_of_the_wrong_length_is_refused_and_nothing_is_written() {
    let dir = B01Dir::new("vk-len");
    let key_path = dir.path("AccountData.key");
    assert!(store_master_key(&key_path, &[1u8; 31], &crypto::primary_device_hash()).is_err());
    assert!(!key_path.exists());
}

#[test]
fn missing_garbage_or_empty_key_files_do_not_open() {
    let dir = B01Dir::new("vk-garbage");
    let key_path = dir.path("AccountData.key");
    assert!(load_master_key(&key_path).is_none());
    assert!(!key_file_holds_master(&key_path, &b01_fixture_master()));
    for body in ["", "not json", "{}", "{\"v\":1}", "{\"v\":1,\"device\":\"zz\"}", "{\"v\":1,\"dpapi\":\"00ff\"}"] {
        std::fs::write(&key_path, body).unwrap();
        assert!(load_master_key(&key_path).is_none(), "{body:?}");
    }
}

#[test]
fn removing_the_key_also_removes_a_leftover_temp_file() {
    let dir = B01Dir::new("vk-remove");
    let key_path = dir.path("AccountData.key");
    std::fs::write(&key_path, "x").unwrap();
    std::fs::write(dir.path("AccountData.key.tmp"), "y").unwrap();
    remove_key_file(&key_path);
    assert!(!key_path.exists());
    assert!(!dir.path("AccountData.key.tmp").exists());
    remove_key_file(&key_path); // nothing there: no panic
}

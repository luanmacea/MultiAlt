//! B04 contract: Roblox versions — the IPC commands (`commands/versions.rs`)
//! and the catalog (`data/versions.rs`: `RAMVersions.json`, the atomic writes
//! other stores share). See docs/gpl-rewrite/specs/B04-versions-windows-optimization.md
//! (§1, §2, §3). Must keep passing after the rewrite, in both editions and on
//! every platform.
//!
//! Declared at the end of `commands/versions.rs`, which `lib.rs` pulls in with
//! `include!`, so `super` is the crate root.

use super::*;
use crate::data::accounts::Account;
use crate::data::versions::{
    atomic_replace, atomic_replace_io, ram_managed_versions_root, write_all_synced, VersionEntry,
    VersionsCatalogFile, VersionsCatalogStore,
};

include!("b04_source_scan.rs");

fn temp_dir(tag: &str) -> std::path::PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("b04-versions-{tag}-{stamp}-{n}"));
    std::fs::create_dir_all(&dir).expect("temp dir");
    dir
}

fn entry(channel: &str, hash: &str) -> VersionEntry {
    VersionEntry {
        channel: channel.into(),
        version_hash: hash.into(),
        // build do player, sem versão de exibição
        binary_type: String::from("WindowsPlayer"),
        display_version: Option::None,
        install_path: format!("C:/versions/{channel}/{hash}"),
        install_size_bytes: 0,
        installed_at: None,
        last_launched_at: None,
        user_label: None,
        keep_outdated: false,
    }
}

fn ids(store: &VersionsCatalogStore) -> Vec<String> {
    store.list().iter().map(|e| e.version_id()).collect()
}

// ---- version id ------------------------------------------------------------------

#[test]
fn b04_the_version_id_is_channel_colon_hash_everywhere() {
    assert_eq!(version_id_of("LIVE", "version-abc"), "LIVE:version-abc");
    assert_eq!(entry("LIVE", "version-abc").version_id(), "LIVE:version-abc");
    // Case is kept: "live" and "LIVE" are two different ids.
    assert_eq!(version_id_of("live", "version-abc"), "live:version-abc");
    // The launch splits at the first colon.
    let id = version_id_of("zcanary", "version-0123");
    assert_eq!(id.split_once(':'), Some(("zcanary", "version-0123")));
}

#[test]
fn b04_install_inputs_are_normalized_before_the_download() {
    assert_eq!(normalize_install_channel(""), "LIVE");
    assert_eq!(normalize_install_channel("  "), "LIVE");
    assert_eq!(normalize_install_channel(" ZCanary "), "ZCanary");
    assert_eq!(normalize_install_version_hash(" version-ab ").unwrap(), "version-ab");
    assert_eq!(normalize_install_version_hash("   ").unwrap_err(), "Version hash is required");
    assert_eq!(normalize_install_id("", 42), "install-42");
    assert_eq!(normalize_install_id(" install-1-x ", 42), "install-1-x");
}

#[test]
fn b04_default_and_account_override_values() {
    assert_eq!(normalize_default_version(None), "");
    assert_eq!(normalize_default_version(Some(" LIVE:version-a ".into())), "LIVE:version-a");
    assert_eq!(normalize_account_version_override(None), None);
    assert_eq!(normalize_account_version_override(Some(" ".into())), None);
    assert_eq!(
        normalize_account_version_override(Some(" LIVE:version-a ".into())),
        Some("LIVE:version-a".into())
    );
}

#[test]
fn b04_only_a_client_on_that_exact_catalog_version_blocks_the_uninstall() {
    let running: HashSet<Option<String>> = [Some("LIVE:version-a".to_string()), None].into_iter().collect();
    assert!(version_is_running(&running, "LIVE:version-a"));
    assert!(!version_is_running(&running, "LIVE:version-b"));
    assert!(!version_is_running(&running, "live:version-a"));
    // `None` = a client on the official install: never a catalog version.
    let only_official: HashSet<Option<String>> = [None].into_iter().collect();
    assert!(!version_is_running(&only_official, "LIVE:version-a"));
}

// ---- stop_using_version ------------------------------------------------------------

#[test]
fn b04_stop_using_a_version_clears_only_the_places_that_chose_it() {
    crate::data::crypto::init();
    let dir = temp_dir("stop-using");
    let settings = SettingsStore::new(dir.join("RAMSettings.ini"));
    let accounts = AccountStore::new(dir.join("AccountData.json"));

    let mut uses_it = Account::new("cookie-a".into(), "alpha".into(), 1);
    uses_it.fields.insert("RobloxVersion".into(), "LIVE:version-old".into());
    uses_it.fields.insert("Note".into(), "keep me".into());
    let mut other = Account::new("cookie-b".into(), "beta".into(), 2);
    other.fields.insert("RobloxVersion".into(), "LIVE:version-new".into());
    let plain = Account::new("cookie-c".into(), "gamma".into(), 3);
    for a in [uses_it, other, plain] {
        accounts.add(a).unwrap();
    }

    settings.set("Versions", "DefaultVersion", "LIVE:version-old").unwrap();
    stop_using_version(&settings, &accounts, "LIVE:version-old").unwrap();
    assert_eq!(settings.get_string("Versions", "DefaultVersion"), "");

    let all = accounts.get_all().unwrap();
    let by_id = |id: i64| all.iter().find(|a| a.user_id == id).unwrap().clone();
    let a = by_id(1);
    assert!(!a.fields.contains_key("RobloxVersion"));
    assert_eq!(a.fields.get("Note").map(String::as_str), Some("keep me"));
    // Credentials are never touched by this path.
    assert_eq!(a.security_token, "cookie-a");
    assert!(a.password.is_empty() && a.password_history.is_empty());
    assert_eq!(by_id(2).fields.get("RobloxVersion").map(String::as_str), Some("LIVE:version-new"));
    assert!(!by_id(3).fields.contains_key("RobloxVersion"));

    // A default that is another version stays.
    settings.set("Versions", "DefaultVersion", "LIVE:version-new").unwrap();
    stop_using_version(&settings, &accounts, "LIVE:version-old").unwrap();
    assert_eq!(settings.get_string("Versions", "DefaultVersion"), "LIVE:version-new");
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- commands (names, arguments, returns, registration, messages) ------------------

#[test]
fn b04_the_nine_version_commands_keep_their_ipc_shape() {
    let src = b04_production(&b04_read("commands/versions.rs"));
    let table: &[(&str, &[(&str, &str)], &str)] = &[
        // 20/11/2026 (E2E B04, de propósito): a lista leva `filesMissing` ao lado
        // dos campos da entrada (`InstalledVersionView`, entrada achatada).
        ("versions_list_installed", &[], "->Result<Vec<InstalledVersionView>,String>"),
        ("versions_list_remote", &[], "->Result<serde_json::Value,String>"),
        ("versions_check_outdated", &[], "->Result<serde_json::Value,String>"),
        (
            "versions_install",
            // 20/11/2026 (E2E B04, de propósito): `display_version`, o número que o Browse mostra.
            &[
                ("install_id", "String"),
                ("channel", "String"),
                ("version_hash", "String"),
                ("label", "Option<String>"),
                ("display_version", "Option<String>"),
            ],
            "->Result<data::versions::VersionEntry,String>",
        ),
        ("versions_uninstall", &[("channel", "String"), ("version_hash", "String")], "->Result<(),String>"),
        ("versions_set_default", &[("version_id", "Option<String>")], "->Result<(),String>"),
        (
            "versions_set_account_override",
            &[("user_id", "i64"), ("version_id", "Option<String>")],
            "->Result<(),String>",
        ),
        (
            "versions_set_label",
            &[("channel", "String"), ("version_hash", "String"), ("label", "Option<String>")],
            "->Result<(),String>",
        ),
        ("versions_open_folder", &[("channel", "String"), ("version_hash", "String")], "->Result<(),String>"),
    ];
    let lib = b04_read("lib.rs");
    for (name, want, ret) in table {
        let (params, got_ret) = b04_command(&src, name);
        let ipc: Vec<(String, String)> = b04_ipc(&params);
        let want: Vec<(String, String)> = want.iter().map(|(n, t)| (n.to_string(), t.to_string())).collect();
        assert_eq!(ipc, want, "{name}: IPC arguments");
        // The return type may be spelled with or without the `crate::` path.
        let norm = |s: &str| s.replace("crate::", "");
        assert_eq!(norm(&got_ret), norm(ret), "{name}: return type");
        assert!(lib.contains(&format!("{name},")), "{name} not registered in lib.rs");
    }
    for (name, asyncness) in [
        ("versions_list_remote", true),
        ("versions_check_outdated", true),
        ("versions_install", true),
        ("versions_list_installed", false),
        ("versions_uninstall", false),
    ] {
        assert_eq!(src.contains(&format!("async fn {name}(")), asyncness, "{name}: async");
    }
}

#[test]
fn b04_command_messages_and_keys_are_exact() {
    let lit = b04_literals(&b04_production(&b04_read("commands/versions.rs")));
    for want in [
        "Cannot uninstall: this Roblox version is currently running. Close all accounts using it first.",
        "Account not found",
        "Version not found",
        "Available on Windows only",
        "Version hash is required",
        "Versions",
        "DefaultVersion",
        "RobloxVersion",
        "explorer",
        "pastError",
    ] {
        assert!(lit.iter().any(|l| l == want), "missing literal {want:?}");
    }
}

#[test]
fn b04_version_commands_never_close_a_client_or_touch_the_channel() {
    for file in ["commands/versions.rs", "data/versions.rs"] {
        b04_assert_no_forbidden(file, &b04_code_only(&b04_production(&b04_read(file))));
    }
}

// ---- RAMVersions.json -----------------------------------------------------------------

#[test]
fn b04_the_catalog_file_is_camel_case_json_under_installed() {
    let dir = temp_dir("shape");
    let path = dir.join("RAMVersions.json");
    let store = VersionsCatalogStore::new(path.clone());
    let mut e = entry("LIVE", "version-aaa");
    e.display_version = Some("0.700.0".into());
    e.install_size_bytes = 123;
    e.user_label = Some("Main".into());
    store.upsert(e).unwrap();

    let raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let only = &raw["installed"][0];
    let mut keys: Vec<&str> = only.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "binaryType",
            "channel",
            "displayVersion",
            "installPath",
            "installSizeBytes",
            "installedAt",
            "lastLaunchedAt",
            "userLabel",
            "versionHash"
        ]
    );
    assert_eq!(only["channel"], "LIVE");
    assert_eq!(only["versionHash"], "version-aaa");
    assert_eq!(only["installSizeBytes"], 123);
    assert_eq!(only["installedAt"], serde_json::Value::Null);
    assert!(!dir.join("RAMVersions.json.tmp").exists(), "the temp file never stays");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn b04_old_catalogs_load_with_defaults_and_unknown_keys_are_ignored() {
    let dir = temp_dir("legacy");
    let path = dir.join("RAMVersions.json");
    std::fs::write(
        &path,
        r#"{"installed":[{"channel":"LIVE","versionHash":"version-a","binaryType":"WindowsPlayer","installPath":"C:/x","extra":1}],"other":true}"#,
    )
    .unwrap();
    let store = VersionsCatalogStore::new(path.clone());
    let e = store.find("LIVE:version-a").expect("loaded");
    assert_eq!(e.install_size_bytes, 0);
    assert_eq!(e.display_version, None);
    assert_eq!(e.installed_at, None);
    assert_eq!(e.user_label, None);
    // The file shape itself defaults to an empty list.
    let empty: VersionsCatalogFile = serde_json::from_str("{}").unwrap();
    assert!(empty.installed.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn b04_an_unreadable_catalog_is_never_overwritten() {
    let dir = temp_dir("latch");
    let path = dir.join("RAMVersions.json");
    std::fs::write(&path, "{ not json").unwrap();
    let store = VersionsCatalogStore::new(path.clone());
    assert!(store.list().is_empty());
    assert_eq!(
        store.upsert(entry("LIVE", "version-a")).unwrap_err(),
        "Versions catalog could not be read; refusing to overwrite it. Fix or restore RAMVersions.json and restart."
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
    // An empty (or blank) file is a valid empty catalog, not corruption.
    std::fs::write(&path, "  \n").unwrap();
    let store = VersionsCatalogStore::new(path.clone());
    store.upsert(entry("LIVE", "version-a")).unwrap();
    assert_eq!(ids(&store), vec!["LIVE:version-a"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn b04_catalog_edits_key_on_channel_and_hash() {
    let dir = temp_dir("edits");
    let path = dir.join("RAMVersions.json");
    let store = VersionsCatalogStore::new(path.clone());
    store.upsert(entry("LIVE", "version-a")).unwrap();
    store.upsert(entry("zcanary", "version-b")).unwrap();
    let mut again = entry("LIVE", "version-a");
    again.install_size_bytes = 9;
    store.upsert(again).unwrap();
    // Replaced in place: order kept, no duplicate.
    assert_eq!(ids(&store), vec!["LIVE:version-a", "zcanary:version-b"]);
    assert_eq!(store.find("LIVE:version-a").unwrap().install_size_bytes, 9);

    assert!(store.upsert(entry("we:ird", "version-c")).unwrap_err().starts_with("Invalid channel name:"));

    // Labels: blank clears, anything else is stored as given.
    store.set_label("LIVE", "version-a", Some("  ".into())).unwrap();
    assert_eq!(store.find("LIVE:version-a").unwrap().user_label, None);
    store.set_label("LIVE", "version-a", Some("Old build".into())).unwrap();
    assert_eq!(store.find("LIVE:version-a").unwrap().user_label.as_deref(), Some("Old build"));
    assert_eq!(
        store.set_label("LIVE", "version-zzz", None).unwrap_err(),
        "Version not found in catalog"
    );

    // touch_launched stamps only a known entry and never errors.
    store.touch_launched("LIVE", "version-a");
    assert!(store.find("LIVE:version-a").unwrap().last_launched_at.is_some());
    store.touch_launched("LIVE", "version-unknown");

    assert_eq!(store.remove("LIVE", "version-a"), Ok(true));
    assert_eq!(store.remove("LIVE", "version-a"), Ok(false));
    let reloaded = VersionsCatalogStore::new(path);
    assert_eq!(ids(&reloaded), vec!["zcanary:version-b"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn b04_the_catalog_and_the_builds_live_in_the_locked_data_folder() {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        assert_eq!(
            ram_managed_versions_root().unwrap(),
            std::path::PathBuf::from(local).join("Roblox Account Manager").join("RobloxVersions")
        );
    }
    // get_versions_catalog_path is not called here (it copies a legacy file on
    // first run); its names are pinned as literals instead.
    let lit = b04_literals(&b04_production(&b04_read("data/versions.rs")));
    for want in ["LOCALAPPDATA", "Roblox Account Manager", "RAMVersions.json", "RobloxVersions", "json.tmp"] {
        assert!(lit.iter().any(|l| l == want), "missing literal {want:?}");
    }
}

// ---- the write primitives other stores share --------------------------------------

#[test]
fn b04_synced_write_and_atomic_replace_keep_their_contract() {
    let dir = temp_dir("atomic");
    let dst = dir.join("data.json");
    let tmp = dir.join("data.json.tmp");
    assert_eq!(write_all_synced(&tmp, b"one").unwrap(), true);
    atomic_replace(&tmp, &dst).unwrap();
    assert_eq!(std::fs::read_to_string(&dst).unwrap(), "one");
    assert!(!tmp.exists());

    std::fs::write(&tmp, "two").unwrap();
    atomic_replace(&tmp, &dst).unwrap();
    assert_eq!(std::fs::read_to_string(&dst).unwrap(), "two");

    // A missing source keeps the ErrorKind on the io variant and becomes text
    // on the other (prefixed on Windows).
    let missing = dir.join("nope.tmp");
    assert_eq!(atomic_replace_io(&missing, &dst).unwrap_err().kind(), std::io::ErrorKind::NotFound);
    let text = atomic_replace(&missing, &dst).unwrap_err();
    if cfg!(target_os = "windows") {
        assert!(text.starts_with("MoveFileExW failed: "), "{text}");
    }
    assert_eq!(std::fs::read_to_string(&dst).unwrap(), "two");
    let _ = std::fs::remove_dir_all(&dir);
}

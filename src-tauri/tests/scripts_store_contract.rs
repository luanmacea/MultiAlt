// B07 contract: the RAMScripts.json store (docs/gpl-rewrite/specs/B07-scripts.md,
// "Backend store"). Black-box over the public surface of `data/scripts.rs`
// (`ScriptStore`, `ManagedScript`, `ScriptPermissions`) and the file it writes.
// Must keep passing when that file is rewritten: existing users' RAMScripts.json
// has to load and save exactly as before.
//
// The file is included by path (like the other store regression test); its
// Tauri commands are not exercised here.
#[allow(dead_code)]
#[path = "../src/data/scripts.rs"] mod store_under_test;

use store_under_test::{ManagedScript, ScriptPermissions, ScriptStore};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static COUNTER: AtomicU32 = AtomicU32::new(0);

struct TempFile(PathBuf);

impl TempFile {
    fn new(tag: &str) -> Self {
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        TempFile(std::env::temp_dir().join(format!("ram-scripts-contract-{tag}-{}-{nanos}-{n}.json", std::process::id())))
    }
    fn path(&self) -> PathBuf {
        self.0.clone()
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn script(id: &str, name: &str) -> ManagedScript {
    // um script mínimo: ligado, sem confiança, sem início automático
    ManagedScript {
        id: id.into(),
        name: name.into(),
        description: String::new(),
        language: String::from("javascript"),
        source: String::from("ram.info('ok');"),
        enabled: true, trusted: false, auto_start: false, can_run_from_phone: false,
        permissions: ScriptPermissions::default(),
        created_at_ms: 0, updated_at_ms: 0,
    }
}

fn read_json(path: &PathBuf) -> Value {
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn scripts_contract_a_missing_or_empty_file_is_an_empty_healthy_store() {
    let file = TempFile::new("missing");
    let store = ScriptStore::new(file.path());
    assert!(store.get_all().unwrap().is_empty());
    assert!(!store.load_failed());
    store.upsert(script("a", "A")).unwrap();
    assert!(file.path().exists());

    let empty = TempFile::new("empty");
    fs::write(empty.path(), b"").unwrap();
    let store = ScriptStore::new(empty.path());
    assert!(store.get_all().unwrap().is_empty());
    assert!(!store.load_failed());
    store.upsert(script("b", "B")).expect("an empty file can be overwritten");
}

#[test]
fn scripts_contract_file_format_is_a_pretty_camel_case_array() {
    let file = TempFile::new("format");
    let store = ScriptStore::new(file.path());
    let mut s = script("fmt", "Format");
    s.description = "desc".to_string();
    s.trusted = true;
    s.auto_start = true;
    s.permissions = ScriptPermissions {
        allow_invoke: true,
        allow_http: false,
        allow_websocket: true,
        allow_window: false,
        allow_modal: true,
        allow_settings: false,
        allow_ui: true,
    };
    store.upsert(s).unwrap();

    let raw = fs::read_to_string(file.path()).unwrap();
    assert!(raw.starts_with('['), "the file is a JSON array: {raw}");
    assert!(raw.contains("\n  "), "the file is pretty-printed: {raw}");

    let doc = read_json(&file.path());
    let entry = &doc.as_array().unwrap()[0];
    let mut keys: Vec<&str> = entry.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "autoStart", "canRunFromPhone", "createdAtMs", "description", "enabled", "id", "language", "name",
            "permissions", "source", "trusted", "updatedAtMs",
        ]
    );
    assert_eq!(
        entry["permissions"],
        json!({
            "allowInvoke": true,
            "allowHttp": false,
            "allowWebSocket": true,
            "allowWindow": false,
            "allowModal": true,
            "allowSettings": false,
            "allowUi": true
        })
    );
    assert_eq!(entry["language"], json!("javascript"));
    assert!(entry["createdAtMs"].as_i64().unwrap() > 0);
}

#[test]
fn scripts_contract_existing_user_files_load_with_defaults_and_legacy_keys() {
    let file = TempFile::new("legacy");
    fs::write(
        file.path(),
        r#"[
          {"id": "min", "name": "Minimal"},
          {"id": "old", "name": "Old", "language": "JS", "permissions": {"allowWebsocket": true, "allowHttp": true},
           "allowPrivateNetwork": true, "path": "scripts/x.js", "unknownField": 1,
           "createdAtMs": 123, "updatedAtMs": 456, "enabled": false, "trusted": true, "autoStart": true,
           "description": "d", "source": "ram.info(1);"}
        ]"#,
    )
    .unwrap();
    let store = ScriptStore::new(file.path());
    assert!(!store.load_failed());
    let all = store.get_all().unwrap();
    assert_eq!(all.len(), 2);

    let min = all.iter().find(|s| s.id == "min").unwrap();
    assert_eq!(min.description, "");
    assert_eq!(min.language, "javascript");
    assert_eq!(min.source, "");
    assert!(min.enabled, "a script without the field is enabled");
    assert!(!min.trusted && !min.auto_start);
    assert!(min.created_at_ms > 0 && min.updated_at_ms > 0, "missing timestamps default to now");
    assert_eq!(min.permissions, ScriptPermissions::default());

    let old = all.iter().find(|s| s.id == "old").unwrap();
    assert!(old.permissions.allow_websocket, "legacy allowWebsocket spelling is accepted");
    assert!(old.permissions.allow_http);
    assert!(!old.enabled && old.trusted && old.auto_start);
    assert_eq!((old.created_at_ms, old.updated_at_ms), (123, 456));
    assert_eq!(old.source, "ram.info(1);");

    // Saving writes the current spelling and drops fields the store does not know.
    store.upsert(script("new", "New")).unwrap();
    let raw = fs::read_to_string(file.path()).unwrap();
    assert!(raw.contains("\"allowWebSocket\": true"), "{raw}");
    assert!(!raw.contains("allowWebsocket\""), "{raw}");
    assert!(!raw.contains("allowPrivateNetwork"), "{raw}");
    assert!(!raw.contains("unknownField"), "{raw}");
}

#[test]
fn scripts_contract_every_permission_defaults_to_denied() {
    let p = ScriptPermissions::default();
    assert!(
        !p.allow_invoke && !p.allow_http && !p.allow_websocket && !p.allow_window
            && !p.allow_modal && !p.allow_settings && !p.allow_ui
    );
    let parsed: ScriptPermissions = serde_json::from_str("{}").unwrap();
    assert_eq!(parsed, p);
}

#[test]
fn scripts_contract_id_and_name_are_required_in_the_file() {
    assert!(serde_json::from_str::<ManagedScript>(r#"{"name": "No id"}"#).is_err());
    assert!(serde_json::from_str::<ManagedScript>(r#"{"id": "no-name"}"#).is_err());
}

#[test]
fn scripts_contract_upsert_trims_normalizes_and_stamps() {
    let file = TempFile::new("upsert");
    let store = ScriptStore::new(file.path());
    let mut incoming = script("  my.script_1-a  ", "  My Script  ");
    incoming.description = "  described  ".to_string();
    incoming.language = "lua".to_string();
    incoming.created_at_ms = 5;
    incoming.updated_at_ms = 5;

    let saved = store.upsert(incoming).unwrap();
    assert_eq!(saved.id, "my.script_1-a");
    assert_eq!(saved.name, "My Script");
    assert_eq!(saved.description, "described");
    assert_eq!(saved.language, "javascript", "every language collapses to javascript");
    assert!(saved.created_at_ms > 5, "a new script gets the store's clock, not the caller's");
    assert_eq!(saved.created_at_ms, saved.updated_at_ms);
}

#[test]
fn scripts_contract_upsert_of_existing_id_replaces_but_keeps_created_at() {
    let file = TempFile::new("replace");
    let store = ScriptStore::new(file.path());
    let first = store.upsert(script("dup", "First")).unwrap();

    let mut second = script("dup", "Second");
    second.created_at_ms = 1;
    second.enabled = false;
    second.trusted = true;
    second.source = "ram.info(2);".to_string();
    std::thread::sleep(std::time::Duration::from_millis(2));
    let updated = store.upsert(second).unwrap();

    assert_eq!(1, store.get_all().unwrap().len());
    assert_eq!(updated.name, "Second");
    assert_eq!(updated.source, "ram.info(2);");
    assert!(!updated.enabled && updated.trusted);
    assert_eq!(updated.created_at_ms, first.created_at_ms);
    assert!(updated.updated_at_ms >= first.updated_at_ms);

    let reloaded = ScriptStore::new(file.path()).get_all().unwrap();
    assert_eq!(reloaded[0].name, "Second");
    assert_eq!(reloaded[0].created_at_ms, first.created_at_ms);
}

#[test]
fn scripts_contract_upsert_rejects_bad_input_with_fixed_messages_and_no_write() {
    let file = TempFile::new("reject");
    let store = ScriptStore::new(file.path());
    let check = |s: ManagedScript, expected: &str| {
        assert_eq!(store.upsert(s).unwrap_err(), expected);
    };

    check(script("  ", "Name"), "Script id is required");
    check(script(&"a".repeat(97), "Name"), "Script id exceeds 96 characters");
    for bad in ["has space", "a/b", "a\\b", "../x", "a:b", "a\u{e7}"] {
        check(
            script(bad, "Name"),
            "Script id contains unsupported characters (allowed: a-z, A-Z, 0-9, -, _, .)",
        );
    }
    check(script("ok", "   "), "Script name is required");
    check(script("ok", &"n".repeat(121)), "Script name exceeds 120 characters");
    check(script("ok", "bell\u{7}"), "Script name contains unsupported control characters");

    let mut long_desc = script("ok", "Name");
    long_desc.description = "d".repeat(2049);
    check(long_desc, "Script description exceeds 2048 characters");
    let mut ctrl_desc = script("ok", "Name");
    ctrl_desc.description = "esc\u{1b}".to_string();
    check(ctrl_desc, "Script description contains unsupported control characters");

    let mut long_lang = script("ok", "Name");
    long_lang.language = "j".repeat(33);
    check(long_lang, "Script language exceeds 32 characters");

    let mut big = script("ok", "Name");
    big.source = "a".repeat(262_145);
    check(big, "Script source exceeds 262144 bytes");
    let mut multibyte = script("ok", "Name");
    multibyte.source = "\u{e7}".repeat(131_073);
    check(multibyte, "Script source exceeds 262144 bytes");
    let mut nul = script("ok", "Name");
    nul.source = "a\0b".to_string();
    check(nul, "Script source contains null bytes");

    assert!(store.get_all().unwrap().is_empty());
    assert!(!file.path().exists(), "a rejected upsert writes nothing");
}

#[test]
fn scripts_contract_limits_are_inclusive() {
    let file = TempFile::new("inclusive");
    let store = ScriptStore::new(file.path());
    let mut s = script(&"a".repeat(96), &"\u{e7}".repeat(120));
    s.description = "line\nbreak\ttab\r".repeat(1) + &"d".repeat(2000);
    s.source = "a".repeat(262_144);
    s.language = "j".repeat(32);
    store.upsert(s).expect("values exactly at the limits are accepted");
}

#[test]
fn scripts_contract_at_most_256_scripts_but_edits_still_work() {
    let file = TempFile::new("count");
    let store = ScriptStore::new(file.path());
    for i in 0..256 {
        store.upsert(script(&format!("s{i}"), &format!("Script {i}"))).unwrap();
    }
    assert_eq!(
        store.upsert(script("one-too-many", "Extra")).unwrap_err(),
        "Script limit reached (max 256)"
    );
    store.upsert(script("s0", "Renamed")).expect("editing at the limit is allowed");
    assert_eq!(store.get_all().unwrap().len(), 256);
}

#[test]
fn scripts_contract_get_all_sorts_by_name_ignoring_case() {
    let file = TempFile::new("sort");
    let store = ScriptStore::new(file.path());
    for (id, name) in [("c", "zebra"), ("a", "Alpha"), ("b", "beta"), ("d", "ALPHA2")] {
        store.upsert(script(id, name)).unwrap();
    }
    let names: Vec<String> = store.get_all().unwrap().into_iter().map(|s| s.name).collect();
    assert_eq!(names, vec!["Alpha", "ALPHA2", "beta", "zebra"]);
}

#[test]
fn scripts_contract_remove_trims_reports_and_persists() {
    let file = TempFile::new("remove");
    let store = ScriptStore::new(file.path());
    assert_eq!(store.remove("  ").unwrap_err(), "Script id is required");
    assert!(!store.remove("ghost").unwrap());
    assert!(!file.path().exists(), "a remove that hits nothing writes nothing");

    store.upsert(script("keep", "Keep")).unwrap();
    store.upsert(script("drop", "Drop")).unwrap();
    assert!(store.remove("  drop ").unwrap());
    assert!(!store.remove("drop").unwrap());
    let reloaded = ScriptStore::new(file.path()).get_all().unwrap();
    assert_eq!(reloaded.len(), 1);
    assert_eq!(reloaded[0].id, "keep");
}

#[test]
fn scripts_contract_an_unreadable_file_is_never_overwritten() {
    let corrupt = TempFile::new("corrupt");
    let bytes = br#"[{"id": "important", "name": "Impor"#;
    fs::write(corrupt.path(), bytes).unwrap();
    let store = ScriptStore::new(corrupt.path());
    assert!(store.load_failed());
    assert!(store.get_all().unwrap().is_empty());
    let err = store.upsert(script("new", "New")).unwrap_err();
    assert!(err.contains("refusing to overwrite"), "{err}");
    assert!(err.contains("RAMScripts.json"), "{err}");
    assert_eq!(fs::read(corrupt.path()).unwrap(), bytes.to_vec());

    let wrong_shape = TempFile::new("shape");
    fs::write(wrong_shape.path(), br#"{"scripts": []}"#).unwrap();
    let store = ScriptStore::new(wrong_shape.path());
    assert!(store.load_failed());
    assert!(store.upsert(script("x", "X")).is_err());

    let oversized = TempFile::new("oversized");
    let big = vec![b' '; 8 * 1024 * 1024 + 1];
    fs::write(oversized.path(), &big).unwrap();
    let store = ScriptStore::new(oversized.path());
    assert!(store.load_failed());
    assert!(store.upsert(script("x", "X")).is_err());
    assert_eq!(fs::metadata(oversized.path()).unwrap().len(), big.len() as u64);
}

#[test]
fn scripts_contract_a_file_at_the_size_limit_still_loads() {
    let file = TempFile::new("at-limit");
    let mut body = br#"[{"id": "a", "name": "A"}]"#.to_vec();
    body.resize(8 * 1024 * 1024, b' ');
    fs::write(file.path(), &body).unwrap();
    let store = ScriptStore::new(file.path());
    assert!(!store.load_failed());
    assert_eq!(1, store.get_all().unwrap().len());
}

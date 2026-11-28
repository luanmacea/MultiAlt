//! B03 contract: pre-launch isolation (`platform/windows/isolation.rs`) — the
//! modes, the "a client is open → skip everything" rule, what may be wiped,
//! the one registry key it deletes, the elevated MachineGuid/MAC script and
//! the wipe helpers. See docs/gpl-rewrite/specs/B03-isolation.md. Must keep
//! passing after the rewrite.
//!
//! **Nothing here touches the real system.** No real registry write, no real
//! network change, no deletion outside a temp folder this module creates. The
//! wipe and the spoof themselves are only checked by reading the source and by
//! the pure builders; the real thing is checked by hand in a VM (spec §12.4).
//! Do not add a test that calls `apply_pre_launch`, `restore_network_identifiers`,
//! `run_elevated_powershell`, `apply_pending_fast_flags_to` or a dry run of a
//! wiping mode: a bug in a rewrite would turn it into a real wipe of the
//! developer's Roblox install.

use super::*;

include!("../../../commands/__contract__/b03_source_scan.rs");

const ISO_FILE: &str = "platform/windows/isolation.rs";
const CRYPTO_KEY_PATH: &str = "HKLM:\\SOFTWARE\\Microsoft\\Cryptography";
const ADAPTER_CLASS: &str = "{4D36E972-E325-11CE-BFC1-08002BE10318}";

fn production() -> String {
    b03_production(&b03_read(ISO_FILE))
}

struct Temp(std::path::PathBuf);

impl Temp {
    fn new(tag: &str) -> Self {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("b03-iso-{tag}-{stamp}-{n}"));
        std::fs::create_dir_all(&dir).expect("temp dir");
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn opts(mode: IsolationMode, guid: bool, mac: bool) -> IsolationOptions {
    IsolationOptions {
        mode,
        spoof_machine_guid: guid,
        spoof_mac: mac,
        target_adapter: String::new(),
        include_studio: false,
        preserve_fast_flags: true,
        preserve_basic_settings: true,
    }
}

fn adapter(subkey: &str, description: &str, instance: Option<&str>) -> AdapterInfo {
    AdapterInfo {
        subkey: subkey.into(),
        description: description.into(),
        current_mac: None,
        net_cfg_instance_id: instance.map(Into::into),
    }
}

/// Every `'...'` argument that follows `-Path` / `-Name` in a script.
fn quoted_after(script: &str, flag: &str) -> Vec<String> {
    let needle = format!("{flag} '");
    let mut out = Vec::new();
    let mut rest = script;
    while let Some(at) = rest.find(&needle) {
        let after = &rest[at + needle.len()..];
        let end = after.find('\'').expect("closing quote");
        out.push(after[..end].to_string());
        rest = &after[end..];
    }
    out
}

fn base64_decode(text: &str) -> Vec<u8> {
    let value = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => (c - b'A') as u32,
            b'a'..=b'z' => (c - b'a' + 26) as u32,
            b'0'..=b'9' => (c - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("not base64: {}", c as char),
        }
    };
    let bytes = text.as_bytes();
    assert_eq!(bytes.len() % 4, 0, "padded base64");
    let mut out = Vec::new();
    for chunk in bytes.chunks(4) {
        let pad = chunk.iter().filter(|&&c| c == b'=').count();
        let mut n = 0u32;
        for &c in chunk {
            n = (n << 6) | if c == b'=' { 0 } else { value(c) };
        }
        let three = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&three[..3 - pad]);
    }
    out
}

fn decode_command(parameters: &str) -> String {
    let b64 = parameters.rsplit(' ').next().unwrap();
    let raw = base64_decode(b64);
    assert_eq!(raw.len() % 2, 0, "UTF-16LE");
    let units: Vec<u16> = raw.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16(&units).expect("valid UTF-16")
}

// ---- modes and options ----------------------------------------------------------

#[test]
fn b03_mode_parsing_fails_closed_to_off() {
    for (raw, mode) in [
        ("off", IsolationMode::Off),
        ("light", IsolationMode::Light),
        ("medium", IsolationMode::Medium),
        ("full", IsolationMode::Full),
        ("  FULL ", IsolationMode::Full),
        ("Medium", IsolationMode::Medium),
        ("\tLiGhT\n", IsolationMode::Light),
    ] {
        assert_eq!(IsolationMode::from_str(raw), mode, "{raw:?}");
    }
    for raw in ["", "  ", "nuclear", "ful", "fullish", "true", "1", "ＦＵＬＬ"] {
        assert_eq!(IsolationMode::from_str(raw), IsolationMode::Off, "{raw:?} must never enable a wipe");
    }
    for (mode, text) in [
        (IsolationMode::Off, "off"),
        (IsolationMode::Light, "light"),
        (IsolationMode::Medium, "medium"),
        (IsolationMode::Full, "full"),
    ] {
        assert_eq!(mode.as_str(), text);
        assert_eq!(IsolationMode::from_str(text), mode);
        assert_eq!(serde_json::to_value(mode).unwrap(), serde_json::json!(text));
    }
}

#[test]
fn b03_does_anything_is_mode_or_either_spoof() {
    for mode in [IsolationMode::Off, IsolationMode::Light, IsolationMode::Medium, IsolationMode::Full] {
        for guid in [false, true] {
            for mac in [false, true] {
                let expected = mode != IsolationMode::Off || guid || mac;
                assert_eq!(opts(mode, guid, mac).does_anything(), expected, "{mode:?} guid={guid} mac={mac}");
            }
        }
    }
}

#[test]
fn b03_options_json_defaults_keep_the_user_settings() {
    let parsed: IsolationOptions = serde_json::from_value(serde_json::json!({ "mode": "full" })).unwrap();
    assert_eq!(parsed.mode, IsolationMode::Full);
    assert!(!parsed.spoof_machine_guid);
    assert!(!parsed.spoof_mac);
    assert_eq!(parsed.target_adapter, "");
    assert!(!parsed.include_studio);
    assert!(parsed.preserve_fast_flags, "preserve defaults to on");
    assert!(parsed.preserve_basic_settings, "preserve defaults to on");

    let json = serde_json::to_value(opts(IsolationMode::Light, true, false)).unwrap();
    let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "includeStudio",
            "mode",
            "preserveBasicSettings",
            "preserveFastFlags",
            "spoofMac",
            "spoofMachineGuid",
            "targetAdapter"
        ]
    );
}

#[test]
fn b03_report_payloads_keep_their_json_shape() {
    // `isolation-report` (launch) and `isolation_dry_run` (screen) payloads.
    let report = IsolationReport {
        paths_cleaned: 3,
        bytes_freed: 4096,
        machine_guid_rotated: true,
        mac_rotated: false,
        skipped_reason: Some("why".into()),
        captured_machine_guid: Some("g".into()),
        captured_network_address: None,
        captured_adapter_subkey: Some("0007".into()),
        // Spec D5 (decidido em 17/11/2026): o que não deu para apagar é contado.
        failed_items: 1,
    };
    assert_eq!(
        serde_json::to_value(&report).unwrap(),
        serde_json::json!({
            "pathsCleaned": 3,
            "bytesFreed": 4096,
            "machineGuidRotated": true,
            "macRotated": false,
            "skippedReason": "why",
            "capturedMachineGuid": "g",
            "capturedNetworkAddress": null,
            "capturedAdapterSubkey": "0007",
            "failedItems": 1,
        })
    );
    let empty = IsolationReport::default();
    assert_eq!(empty.paths_cleaned, 0);
    assert!(empty.skipped_reason.is_none() && empty.captured_machine_guid.is_none());

    let dry = IsolationDryRunReport { paths: vec!["a".into()], registry_keys: vec!["k".into()] };
    assert_eq!(serde_json::to_value(&dry).unwrap(), serde_json::json!({ "paths": ["a"], "registryKeys": ["k"] }));

    let failure = IsolationFailure::from("boom");
    assert_eq!(failure.message, "boom");
    assert_eq!(failure.partial.paths_cleaned, 0);
    let failure = IsolationFailure::from(String::from("bang"));
    assert_eq!(failure.message, "bang");
    assert!(failure.partial.captured_adapter_subkey.is_none());
}

// ---- a client open → skip everything ----------------------------------------------

#[test]
fn b03_skip_reason_counts_clients_then_the_launcher() {
    assert_eq!(isolation_skip_reason(0, 0), None, "nothing open: isolation runs");
    assert_eq!(
        isolation_skip_reason(1, 0).as_deref(),
        Some("1 Roblox client is open. Isolation only runs with no client open, so it was skipped to keep them playing.")
    );
    assert_eq!(
        isolation_skip_reason(3, 5).as_deref(),
        Some("3 Roblox clients are open. Isolation only runs with no client open, so it was skipped to keep them playing."),
        "clients win over the launcher in the message"
    );
    assert_eq!(
        isolation_skip_reason(0, 1).as_deref(),
        Some("The Roblox launcher is running. Isolation was skipped so it is not interrupted.")
    );
}

#[test]
fn b03_the_open_client_check_runs_before_anything_is_touched() {
    let src = production();
    let body: String = b03_fn_body(&src, "apply_pre_launch")
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    let body = body.as_str();
    let squashed = b03_squash(body);
    // Counts clients (RobloxPlayerBeta.exe) and the launcher — not crash handlers.
    assert!(squashed.contains("get_roblox_pids()"), "clients come from get_roblox_pids");
    assert!(body.contains("\"RobloxPlayerLauncher.exe\""), "the launcher blocks too");
    assert!(!body.contains("RobloxCrashHandler"), "a crash handler alone never blocks");
    let check = body.find("isolation_skip_reason(").expect("skip check");
    for step in [
        "\"starting\"",
        "backup_",
        "wipe_",
        "delete_hkcu_roblox",
        "read_machine_guid",
        "list_network_adapters",
        "new_random_",
        "run_elevated_powershell",
        "remove_dir_all",
        "RegDeleteTreeW",
    ] {
        if let Some(at) = body.find(step) {
            assert!(check < at, "the open-client check must come before {step}");
        }
    }
    // The skipped branch reports and returns Ok (never an error, never a kill).
    let branch = &body[check..body[check..].find("\"starting\"").map(|i| check + i).unwrap()];
    assert!(branch.contains("\"skipped\""), "emits the `skipped` stage");
    assert!(branch.contains("true"), "`skipped` is a finished stage");
    assert!(branch.contains("return Ok("), "a skip is not a failure");
    assert!(branch.contains("skipped_reason"), "the reason goes in the report");
}

#[test]
fn b03_isolation_never_closes_a_process_or_writes_the_channel() {
    let src = production();
    for needle in B03_FORBIDDEN {
        assert!(!src.contains(needle), "isolation.rs must not use {needle}");
    }
    for literal in b03_literals(&src) {
        assert!(!literal.contains("Channel"), "isolation never names the Roblox channel: {literal:?}");
    }
}

// ---- what may be touched ----------------------------------------------------------

#[test]
fn b03_the_only_direct_registry_change_is_deleting_the_roblox_hkcu_key() {
    let src = production();
    assert_eq!(ROBLOX_HKCU_KEY, "Software\\ROBLOX Corporation");
    let squashed = b03_squash(&src);
    let deletes = squashed.matches("RegDeleteTreeW(").count();
    assert!(deletes >= 1, "Medium/Full delete the key with RegDeleteTreeW");
    assert_eq!(
        squashed.matches("RegDeleteTreeW(HKEY_CURRENT_USER,").count(),
        deletes,
        "RegDeleteTreeW only ever runs on HKCU"
    );
    let hkcu: Vec<String> = b03_literals(&src)
        .into_iter()
        .filter(|l| l.to_ascii_lowercase().starts_with("software\\") && !l.starts_with("SOFTWARE\\Microsoft\\Cryptography"))
        .collect();
    assert_eq!(hkcu, ["Software\\ROBLOX Corporation"], "the only HKCU key named");
    assert_eq!(MACHINE_GUID_KEY, "SOFTWARE\\Microsoft\\Cryptography");
    assert_eq!(MACHINE_GUID_VALUE, "MachineGuid");
    assert_eq!(NETWORK_ADAPTER_CLASS_GUID, ADAPTER_CLASS);
}

#[test]
fn b03_wipe_targets_are_the_documented_ones() {
    let src = production();
    let literals = b03_literals(&src);
    let has = |s: &str| literals.iter().any(|l| l == s);
    // Light: roaming http/logs, %TEMP%\Roblox*, prefetch of the player and crash handler.
    for s in ["APPDATA", "http", "logs", "TEMP", "Roblox", "SystemRoot", "Prefetch", "ROBLOXPLAYERBETA.EXE-", "ROBLOXCRASHHANDLER.EXE-"] {
        assert!(has(s), "Light needs {s:?}");
    }
    // Full: local Versions/Downloads/Logs, Program Files Versions, ProgramData, the three launchers.
    for s in [
        "LOCALAPPDATA",
        "Versions",
        "Downloads",
        "Logs",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "PROGRAMDATA",
        "Bloxstrap",
        "Fishstrap",
        "Voidstrap",
        "RobloxStudioBeta.exe",
    ] {
        assert!(has(s), "Full needs {s:?}");
    }
    // Backups kept by the app.
    for s in ["Roblox Account Manager", "IsolationBackup", "PendingFastFlags.json", "ClientSettings", "ClientAppSettings.json", "GlobalBasicSettings_13.xml"] {
        assert!(has(s), "backup/restore needs {s:?}");
    }
    // Never: the sign-in/cookie files, the protocol handler keys, the whole user profile.
    for literal in &literals {
        for banned in ["LocalStorage", "appStorage", "RobloxCookies", "Classes", "USERPROFILE", "Desktop", "Documents"] {
            assert!(!literal.contains(banned), "isolation must not name {banned}: {literal:?}");
        }
    }
    // App-managed versions are protected in the Full wipe and the fast-flag backup.
    assert!(b03_fn_body(&src, "wipe_full_versions").contains("is_under_ram_managed("));
    assert!(b03_fn_body(&src, "backup_fast_flags").contains("is_under_ram_managed("));
    // Studio installs are skipped unless asked for.
    assert!(b03_fn_body(&src, "wipe_full_versions").matches("include_studio").count() >= 2);
}

#[test]
fn b03_wipe_order_is_preserve_cache_registry_versions_restore_spoof() {
    let src = production();
    let body = b03_fn_body(&src, "apply_pre_launch");
    let at = |s: &str| body.find(s).unwrap_or_else(|| panic!("apply_pre_launch lost {s}"));
    let order = [
        "\"starting\"",
        "\"preserving\"",
        "\"wiping-cache\"",
        "\"wiping-registry\"",
        "\"wiping-versions\"",
        "\"restoring\"",
        "\"requesting-elevation\"",
        "\"spoof-applied\"",
        "Cleaned {} path(s), freed {} MB",
    ];
    for pair in order.windows(2) {
        assert!(at(pair[0]) < at(pair[1]), "{} must come before {}", pair[0], pair[1]);
    }
    for stage in ["\"spoof-failed\"", "\"spoof-skipped\"", "\"finished\""] {
        at(stage);
    }
    // The preserve steps belong to Full only.
    let preserve = &body[..at("\"wiping-cache\"")];
    assert!(preserve.matches("IsolationMode::Full").count() >= 2, "fast flags and basic settings are preserved only in Full");
}

#[test]
fn b03_ram_managed_versions_are_never_wiped() {
    let Some(root) = crate::data::versions::ram_managed_versions_root() else {
        return;
    };
    assert!(is_under_ram_managed(&root.join("LIVE").join("version-abc")));
    assert!(is_under_ram_managed(&root));
    let elsewhere = std::env::temp_dir().join("b03-not-managed").join("Versions").join("version-abc");
    assert!(!is_under_ram_managed(&elsewhere));
}

// ---- wipe helpers (temp folders only) ---------------------------------------------

#[test]
fn b03_wipe_path_deletes_and_counts_files_and_trees() {
    let tmp = Temp::new("wipe");
    let file = tmp.0.join("one.bin");
    std::fs::write(&file, [0u8; 10]).unwrap();
    let tree = tmp.0.join("tree");
    std::fs::create_dir_all(tree.join("deep")).unwrap();
    std::fs::write(tree.join("a"), [0u8; 5]).unwrap();
    std::fs::write(tree.join("deep").join("b"), [0u8; 7]).unwrap();

    let mut report = IsolationReport::default();
    wipe_path(&file, &mut report, None);
    wipe_path(&tree, &mut report, None);
    wipe_path(&tmp.0.join("missing"), &mut report, None);
    assert!(!file.exists() && !tree.exists());
    assert_eq!(report.paths_cleaned, 2, "a missing path is not counted");
    assert_eq!(report.bytes_freed, 22);
}

#[test]
fn b03_dry_mode_lists_existing_paths_and_deletes_nothing() {
    let tmp = Temp::new("dry");
    let file = tmp.0.join("keep.txt");
    std::fs::write(&file, b"x").unwrap();
    let mut report = IsolationReport::default();
    let mut listed = Vec::new();
    wipe_path(&file, &mut report, Some(&mut listed));
    wipe_path(&tmp.0.join("missing"), &mut report, Some(&mut listed));
    assert!(file.exists(), "dry run never deletes");
    assert_eq!(listed, vec![file.display().to_string()]);
    assert_eq!(report.paths_cleaned, 0);
    assert_eq!(report.bytes_freed, 0);
}

#[test]
fn b03_prefix_wipe_is_case_insensitive_and_spares_the_rest() {
    let tmp = Temp::new("glob");
    for name in ["Roblox-a.tmp", "ROBLOXPLAYERBETA.EXE-1.pf", "robloxdir", "MyRoblox.txt", "other"] {
        if name == "robloxdir" {
            std::fs::create_dir_all(tmp.0.join(name).join("x")).unwrap();
        } else {
            std::fs::write(tmp.0.join(name), b"1").unwrap();
        }
    }
    let mut report = IsolationReport::default();
    let mut listed = Vec::new();
    wipe_glob_in_dir(&tmp.0, "Roblox", &mut report, Some(&mut listed));
    assert_eq!(listed.len(), 3, "{listed:?}");
    assert!(tmp.0.join("Roblox-a.tmp").exists(), "dry: still there");

    wipe_glob_in_dir(&tmp.0, "Roblox", &mut report, None);
    assert!(!tmp.0.join("Roblox-a.tmp").exists());
    assert!(!tmp.0.join("ROBLOXPLAYERBETA.EXE-1.pf").exists());
    assert!(!tmp.0.join("robloxdir").exists());
    assert!(tmp.0.join("MyRoblox.txt").exists(), "prefix, not substring");
    assert!(tmp.0.join("other").exists());
    assert_eq!(report.paths_cleaned, 3);

    // A folder that cannot be read is a no-op, not an error.
    wipe_glob_in_dir(&tmp.0.join("nope"), "Roblox", &mut report, None);
}

#[test]
fn b03_dry_run_off_only_names_the_identifier_key() {
    // Off never lists a path; the MachineGuid spoof names its HKLM value.
    // (Wiping modes are not dry-run here on purpose: see the module header.)
    let off = dry_run(&opts(IsolationMode::Off, false, false)).unwrap();
    assert!(off.paths.is_empty() && off.registry_keys.is_empty());
    let guid = dry_run(&opts(IsolationMode::Off, true, false)).unwrap();
    assert!(guid.paths.is_empty());
    assert_eq!(guid.registry_keys, vec!["HKLM\\SOFTWARE\\Microsoft\\Cryptography\\MachineGuid".to_string()]);
}

#[test]
fn b03_dry_run_and_the_real_run_share_the_same_wipers() {
    let src = production();
    let dry = b03_fn_body(&src, "dry_run");
    for (mode, calls) in [
        ("IsolationMode::Light", &["wipe_light("][..]),
        ("IsolationMode::Medium", &["wipe_light(", "delete_hkcu_roblox("][..]),
        ("IsolationMode::Full", &["wipe_light(", "delete_hkcu_roblox(", "wipe_full_versions("][..]),
    ] {
        let arm = &dry[dry.find(mode).unwrap_or_else(|| panic!("dry_run lost {mode}"))..];
        let arm = &arm[..arm.find('}').unwrap()];
        for call in calls {
            assert!(arm.contains(call), "dry run {mode} must use {call}");
        }
        assert!(arm.contains("Some(&mut"), "dry run passes the list, so nothing is deleted");
    }
    assert!(!dry.contains("run_elevated_powershell"), "the dry run never elevates");
    assert!(dry.contains("\"MAC rotation requested but no eligible network adapter found (skipped)\""));
}

// ---- MachineGuid / MAC --------------------------------------------------------------

#[test]
fn b03_identifier_validators() {
    assert!(is_valid_machine_guid("12345678-9abc-def0-1234-56789abcdef0"));
    assert!(is_valid_machine_guid("ABCDEF01-2345-6789-ABCD-EF0123456789"));
    for bad in ["", "{12345678-9abc-def0-1234-56789abcdef0}", "12345678-9abc-def0-1234-56789abcdef", "12345678-9abc-def0-1234-56789abcdefg", "1234567-89abc-def0-1234-56789abcdef0", "12345678-9abc-def0-1234'56789abcdef0"] {
        assert!(!is_valid_machine_guid(bad), "{bad:?}");
    }
    assert!(is_valid_mac_hex("02AABBCCDDEE"));
    assert!(is_valid_mac_hex("02aabbccddee"));
    for bad in ["", "02AABBCCDDE", "02AABBCCDDEEF", "02:AA:BB:CC:DD:EE", "02AABBCCDDEG"] {
        assert!(!is_valid_mac_hex(bad), "{bad:?}");
    }
    assert!(is_valid_adapter_subkey("0007"));
    for bad in ["", "007", "00070", "000a", "0'07"] {
        assert!(!is_valid_adapter_subkey(bad), "{bad:?}");
    }
}

#[test]
fn b03_random_identifiers_have_the_right_shape() {
    let mut macs = std::collections::HashSet::new();
    let mut guids = std::collections::HashSet::new();
    for _ in 0..64 {
        let mac = new_random_mac().unwrap();
        assert_eq!(mac.len(), 12);
        assert!(mac.chars().all(|c| c.is_ascii_digit() || ('A'..='F').contains(&c)), "uppercase hex: {mac}");
        let first = u8::from_str_radix(&mac[..2], 16).unwrap();
        assert_eq!(first & 0x03, 0x02, "locally administered, unicast: {mac}");
        assert!(is_valid_mac_hex(&mac));
        macs.insert(mac);

        let guid = new_random_machine_guid().unwrap();
        assert!(is_valid_machine_guid(&guid), "{guid}");
        assert_eq!(guid, guid.to_ascii_lowercase(), "lowercase");
        assert_eq!(&guid[14..15], "4", "version 4: {guid}");
        assert!(matches!(&guid[19..20], "8" | "9" | "a" | "b"), "RFC 4122 variant: {guid}");
        guids.insert(guid);
    }
    assert!(macs.len() > 60 && guids.len() > 60, "random, not repeated");
}

#[test]
fn b03_adapter_choice_preference_then_physical_then_first() {
    let list = vec![
        adapter("0001", "Hyper-V Virtual Ethernet Adapter", Some("{AAA}")),
        adapter("0002", "Software Loopback Interface", None),
        adapter("0003", "Intel(R) Ethernet", Some("{BBB}")),
        adapter("0004", "Realtek Wi-Fi", Some("{CCC}")),
    ];
    assert_eq!(select_adapter(&list, "0004").unwrap().subkey, "0004", "by subkey");
    assert_eq!(select_adapter(&list, "  realtek wi-fi ").unwrap().subkey, "0004", "by description, any case, trimmed");
    assert_eq!(select_adapter(&list, "{ccc}").unwrap().subkey, "0004", "by NetCfgInstanceId, any case");
    assert_eq!(select_adapter(&list, "0001").unwrap().subkey, "0001", "an explicit virtual adapter is honoured");
    assert_eq!(select_adapter(&list, "").unwrap().subkey, "0003", "first not virtual/loopback");
    assert_eq!(select_adapter(&list, "no such").unwrap().subkey, "0003", "unknown preference falls back");
    let only_virtual = vec![adapter("0009", "VirtualBox Host-Only", None), adapter("0010", "Loopback", None)];
    assert_eq!(select_adapter(&only_virtual, "").unwrap().subkey, "0009", "all virtual: the first");
    assert!(select_adapter(&[], "0001").is_none());
}

#[test]
fn b03_adapter_list_reads_the_class_key_and_hides_pseudo_adapters() {
    let src = production();
    let body = b03_fn_body(&src, "list_network_adapters");
    for s in ["DriverDesc", "NetworkAddress", "NetCfgInstanceId", "wan miniport", "kernel debugger", "microsoft hosted network", "packet scheduler"] {
        assert!(body.contains(&format!("\"{s}\"")), "list_network_adapters lost {s:?}");
    }
    assert!(body.contains("\"Could not open network adapter class registry key\""));
}

#[test]
fn b03_spoof_script_only_writes_the_two_identifier_values() {
    let guid = "12345678-9abc-4ef0-8234-56789abcdef0";
    let script = build_spoof_script(&opts(IsolationMode::Off, true, true), Some(guid), Some("0007"), Some("02AABBCCDDEE")).unwrap();
    let adapter_path = format!("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{ADAPTER_CLASS}\\0007");
    assert!(script.starts_with("$ErrorActionPreference = 'Stop'\n"));
    for path in quoted_after(&script, "-Path") {
        assert!(path == CRYPTO_KEY_PATH || path == adapter_path, "unexpected registry path {path}");
    }
    let names = quoted_after(&script, "-Name");
    assert_eq!(names, ["MachineGuid", "NetworkAddress"]);
    assert!(script.contains(&format!("Set-ItemProperty -Path '{CRYPTO_KEY_PATH}' -Name 'MachineGuid' -Value '{guid}'")));
    assert!(script.contains(&format!("Set-ItemProperty -Path '{adapter_path}' -Name 'NetworkAddress' -Value '02AABBCCDDEE'")));
    // The adapter is found by its DriverDesc and bounced; then DHCP is renewed.
    for step in ["DriverDesc", "Get-NetAdapter", "Disable-NetAdapter", "Start-Sleep -Milliseconds 600", "Enable-NetAdapter", "ipconfig /release", "ipconfig /renew"] {
        assert!(script.contains(step), "spoof script lost {step}");
    }
    assert!(script.find("Disable-NetAdapter").unwrap() < script.find("Enable-NetAdapter").unwrap());
    for banned in ["Stop-Process", "taskkill", "Remove-Item ", "ROBLOX", "Roblox", "Channel", "Invoke-WebRequest", "Start-Process"] {
        assert!(!script.contains(banned), "spoof script must not contain {banned}");
    }
    assert_eq!(script.matches('\'').count() % 2, 0, "balanced quotes");
}

#[test]
fn b03_spoof_script_follows_the_flags_and_refuses_bad_values() {
    let guid = "12345678-9abc-4ef0-8234-56789abcdef0";
    let preamble = "$ErrorActionPreference = 'Stop'\n";
    assert_eq!(build_spoof_script(&opts(IsolationMode::Full, false, false), Some(guid), Some("0007"), Some("02AABBCCDDEE")).unwrap(), preamble);
    let only_guid = build_spoof_script(&opts(IsolationMode::Off, true, false), Some(guid), Some("0007"), Some("02AABBCCDDEE")).unwrap();
    assert!(only_guid.contains("MachineGuid") && !only_guid.contains("NetworkAddress"));
    let mac_missing_piece = build_spoof_script(&opts(IsolationMode::Off, false, true), None, None, Some("02AABBCCDDEE")).unwrap();
    assert_eq!(mac_missing_piece, preamble, "no adapter: no MAC block");

    assert!(build_spoof_script(&opts(IsolationMode::Off, true, false), Some("x'; Remove-Item C:\\ -Recurse; '"), None, None).is_err());
    assert!(build_spoof_script(&opts(IsolationMode::Off, false, true), None, Some("0007'"), Some("02AABBCCDDEE")).is_err());
    assert!(build_spoof_script(&opts(IsolationMode::Off, false, true), None, Some("0007"), Some("02AABBCCDDE'")).is_err());
    assert_eq!(
        build_spoof_script(&opts(IsolationMode::Off, true, false), Some("bad"), None, None).unwrap_err(),
        "Refusing to run spoof script: generated MachineGuid is not a valid GUID"
    );
}

#[test]
fn b03_restore_script_puts_back_or_removes_and_refuses_corrupt_backups() {
    let guid = "12345678-9abc-4ef0-8234-56789abcdef0";
    let adapter_path = format!("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{ADAPTER_CLASS}\\0011");

    let back = build_restore_script(Some(guid), Some("0011"), Some("00AABBCCDDEE")).unwrap();
    assert!(back.contains(&format!("Set-ItemProperty -Path '{CRYPTO_KEY_PATH}' -Name 'MachineGuid' -Value '{guid}'")));
    assert!(back.contains(&format!("Set-ItemProperty -Path '{adapter_path}' -Name 'NetworkAddress' -Value '00AABBCCDDEE'")));
    assert!(back.contains("Disable-NetAdapter") && back.contains("Enable-NetAdapter"));
    assert!(!back.contains("ipconfig"), "restore only bounces the adapter");

    for no_mac in [None, Some(""), Some("   "), Some("not-a-mac")] {
        let script = build_restore_script(None, Some("0011"), no_mac).unwrap();
        assert!(script.contains(&format!("Remove-ItemProperty -Path '{adapter_path}' -Name 'NetworkAddress'")), "{no_mac:?}");
        assert!(!script.contains("Set-ItemProperty"), "{no_mac:?}");
    }
    for path in quoted_after(&back, "-Path") {
        assert!(path == CRYPTO_KEY_PATH || path == adapter_path, "unexpected registry path {path}");
    }
    assert_eq!(build_restore_script(None, None, None).unwrap(), "$ErrorActionPreference = 'Stop'\n");
    assert!(build_restore_script(Some("{guid}"), None, None).is_err());
    assert!(build_restore_script(None, Some("7"), None).is_err());
    assert!(restore_network_identifiers(None, None, Some("00AABBCCDDEE")).is_err(), "nothing to restore: refused before any elevation");
}

#[test]
fn b03_elevated_command_line_embeds_the_script_and_reports_failure() {
    let script = "$ErrorActionPreference = 'Stop'\nSet-ItemProperty -Path 'HKLM:\\X' -Name 'Y' -Value 'Z'\n";
    let params = build_elevated_powershell_parameters(script).unwrap();
    assert!(
        params.starts_with("-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand "),
        "{params}"
    );
    assert!(!params.contains("-File") && !params.contains(".ps1"), "never runs a file from disk");
    assert_eq!(decode_command(&params), format!("try {{\n{script}\n}} catch {{ exit 1 }}\nexit 0\n"));

    assert_eq!(MAX_ELEVATED_PARAMETERS_CHARS, 30_000);
    let huge = "#".repeat(MAX_ELEVATED_PARAMETERS_CHARS);
    assert!(build_elevated_powershell_parameters(&huge).is_err(), "too large: refused, not written to disk");

    // The real scripts fit with room to spare.
    let spoof = build_spoof_script(&opts(IsolationMode::Off, true, true), Some("12345678-9abc-4ef0-8234-56789abcdef0"), Some("0007"), Some("02AABBCCDDEE")).unwrap();
    assert!(build_elevated_powershell_parameters(&spoof).unwrap().len() < MAX_ELEVATED_PARAMETERS_CHARS / 2);
}

#[test]
fn b03_elevation_is_runas_powershell_waits_60s_and_never_writes_a_script() {
    let src = production();
    let body: String = b03_fn_body(&src, "run_elevated_powershell")
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(body.contains("\"runas\""));
    // Auditoria A-05 (19/11/2026): o `powershell.exe` vai pelo caminho absoluto
    // da pasta do sistema, nunca pelo nome solto (que o Windows procura antes
    // na pasta do exe e no PATH).
    assert!(body.contains("system_powershell_path()"));
    assert!(!body.contains("encode_wide(\"powershell.exe\")"));
    let resolver = b03_fn_body(&src, "powershell_under");
    assert!(resolver.contains("\"WindowsPowerShell\"") && resolver.contains("\"powershell.exe\""));
    assert!(body.contains("build_elevated_powershell_parameters("));
    assert!(body.contains("60_000") || body.contains("60000") || body.contains("from_secs(60)"), "waits up to 60 s");
    assert!(body.contains("GetExitCodeProcess"), "a non-zero exit code is a failure");
    for banned in ["fs::write", "File::create", "OpenOptions", ".ps1"] {
        assert!(!body.contains(banned), "the elevated script never touches the disk ({banned})");
    }
    // Leftover script folder from old versions is removed.
    assert!(body.contains("\"Scripts\""));
}

#[test]
fn b03_no_test_ever_writes_the_real_machine_guid() {
    // `write_machine_guid_unelevated` (a test-only helper that writes HKLM
    // directly) must never be called. Spec D2: delete it in the rewrite.
    let needle = concat!("write_machine_guid", "_unelevated(");
    let src = b03_read(ISO_FILE);
    assert!(src.matches(needle).count() <= 1, "only the definition may exist");
}

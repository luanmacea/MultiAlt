//! B04 contract: optimization profiles (`platform/windows/optimization.rs`):
//! the `[Optimization]` keys of each launch profile, their defaults and
//! ranges, the FastFlags allowlist filter and the Win32 values the policies
//! map to. See docs/gpl-rewrite/specs/B04-versions-windows-optimization.md
//! (§7). The appliers themselves need a live Roblox process and are checked by
//! hand (§12.5).

use super::*;

include!("../../../commands/__contract__/b04_source_scan.rs");

struct Ini {
    store: SettingsStore,
    path: PathBuf,
}

impl Drop for Ini {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn ini(tag: &str, pairs: &[(&str, &str)]) -> Ini {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros()).unwrap_or(0);
    let path = std::env::temp_dir().join(format!("b04-opt-{tag}-{stamp}-{n}.ini"));
    let store = SettingsStore::new(path.clone());
    for (k, v) in pairs {
        store.set("Optimization", k, v).unwrap();
    }
    Ini { store, path }
}

const PROFILES: [(LaunchClientProfile, &str); 3] = [
    (LaunchClientProfile::Normal, "Normal"),
    (LaunchClientProfile::BottingPlayer, "BottingPlayer"),
    (LaunchClientProfile::BottingBot, "BottingBot"),
];

const SUFFIXES: [&str; 13] = [
    "EnableProcessPolicy",
    "ProcessPolicyDelayMs", // espera antes de aplicar a política
    "PriorityClass",
    "BackgroundMode",
    "EcoQos",
    "IgnoreTimerResolution", // não segue o timer pedido pelo cliente
    "MemoryPriority",
    "EnableFastFlags",
    "FastFlagsJson",
    "EnableJobCpuLimit",
    "JobCpuLimitPercent",
    "EnableJobMemoryLimit", // teto de memória do job ligado
    "JobMemoryLimitMb",
];

#[test]
fn b04_each_profile_reads_prefix_plus_suffix_in_the_optimization_section() {
    for (profile, prefix) in PROFILES {
        assert_eq!(optimization_prefix(profile), prefix);
        for suffix in SUFFIXES {
            assert_eq!(optimization_key(profile, suffix), format!("{prefix}{suffix}"));
        }
    }
    let lit = b04_literals(&b04_production(&b04_read("platform/windows/optimization.rs")));
    assert!(lit.iter().any(|l| l == "Optimization"));
    for suffix in SUFFIXES {
        assert!(lit.iter().any(|l| l == suffix), "suffix {suffix} must be read");
    }
}

#[test]
fn b04_profile_values_are_read_only_from_the_requested_profile() {
    let s = ini(
        "values",
        &[
            ("BottingPlayerEnableProcessPolicy", "true"),
            ("BottingPlayerProcessPolicyDelayMs", "99999"),
            ("BottingPlayerPriorityClass", " IDLE "),
            ("BottingPlayerMemoryPriority", "very_low"),
            ("BottingPlayerEnableFastFlags", "true"),
            ("BottingPlayerFastFlagsJson", "{\"FFlagDebugSkyGray\":true}"),
            ("BottingPlayerEnableJobCpuLimit", "true"),
            ("BottingPlayerJobCpuLimitPercent", "1"),
            ("BottingPlayerEnableJobMemoryLimit", "true"),
            ("BottingPlayerJobMemoryLimitMb", "999999"),
        ],
    );
    let p = load_optimization_profile(&s.store, LaunchClientProfile::BottingPlayer);
    assert!(p.process.enabled);
    assert_eq!(p.process.delay_ms, 15000, "delay clamps to 0..=15000");
    assert_eq!(p.process.priority_class, WindowsPriorityClass::Idle);
    assert_eq!(p.process.memory_priority, WindowsMemoryPriority::VeryLow);
    assert!(p.experimental.enable_fast_flags);
    assert_eq!(p.experimental.fast_flags_json, "{\"FFlagDebugSkyGray\":true}");
    assert_eq!(p.experimental.job_cpu_limit_percent, 5, "cpu clamps to 5..=100");
    assert_eq!(p.experimental.job_memory_limit_mb, 32768, "memory clamps to 256..=32768");

    let normal = load_optimization_profile(&s.store, LaunchClientProfile::Normal);
    assert!(!normal.process.enabled, "Normal does not see BottingPlayer keys");
}

#[test]
fn b04_missing_or_unparsable_numbers_fall_back_to_the_defaults() {
    let s = ini(
        "garbage",
        &[
            ("NormalProcessPolicyDelayMs", "soon"),
            ("NormalJobCpuLimitPercent", "x"),
            ("NormalJobMemoryLimitMb", ""),
            ("NormalPriorityClass", "realtime"),
            ("NormalMemoryPriority", "high"),
        ],
    );
    let p = load_optimization_profile(&s.store, LaunchClientProfile::Normal);
    assert_eq!(p.process.delay_ms, 1500);
    assert_eq!(p.experimental.job_cpu_limit_percent, 25);
    assert_eq!(p.experimental.job_memory_limit_mb, 2048);
    assert_eq!(p.process.priority_class, WindowsPriorityClass::Normal, "unknown = normal, never higher");
    assert_eq!(p.process.memory_priority, WindowsMemoryPriority::Normal);
    assert_eq!(parse_priority_class("below_normal"), WindowsPriorityClass::BelowNormal);
    assert_eq!(parse_memory_priority(" LOW "), WindowsMemoryPriority::Low);
}

#[test]
fn b04_a_fresh_ini_gives_inert_profiles_and_a_lighter_alt_profile() {
    let s = ini("fresh", &[]);
    for profile in [LaunchClientProfile::Normal, LaunchClientProfile::BottingPlayer] {
        let p = load_optimization_profile(&s.store, profile);
        assert!(!p.process.enabled && !p.experimental.enable_fast_flags);
        assert!(!p.experimental.enable_job_cpu_limit && !p.experimental.enable_job_memory_limit);
        assert_eq!(p.process.priority_class, WindowsPriorityClass::Normal);
        assert_eq!((p.process.delay_ms, p.experimental.job_cpu_limit_percent, p.experimental.job_memory_limit_mb), (1500, 25, 2048));
    }
    // The alt profile's suggested values (still switched off by default).
    let bot = load_optimization_profile(&s.store, LaunchClientProfile::BottingBot);
    assert!(!bot.process.enabled);
    assert_eq!(bot.process.priority_class, WindowsPriorityClass::BelowNormal);
    assert!(bot.process.background_mode && bot.process.eco_qos && bot.process.ignore_timer_resolution);
    assert_eq!(bot.process.memory_priority, WindowsMemoryPriority::Low);
    assert_eq!((bot.experimental.job_cpu_limit_percent, bot.experimental.job_memory_limit_mb), (20, 1536));

    let d = WindowsOptimizationProfile::default();
    assert!(!d.process.enabled && d.process.delay_ms == 1500);
    assert_eq!((d.experimental.job_cpu_limit_percent, d.experimental.job_memory_limit_mb), (25, 2048));
}

#[test]
fn b04_win32_values_of_the_policies() {
    assert_eq!((MEMORY_PRIORITY_VERY_LOW, MEMORY_PRIORITY_LOW, MEMORY_PRIORITY_NORMAL), (1, 3, 5));
    let policy = |eco: bool, timer: bool, background: bool| WindowsProcessPolicy {
        enabled: true,
        eco_qos: eco,
        ignore_timer_resolution: timer,
        background_mode: background,
        ..Default::default()
    };
    assert_eq!(power_throttling_mask(&policy(false, false, true)), 0);
    assert_eq!(power_throttling_mask(&policy(true, false, false)), PROCESS_POWER_THROTTLING_EXECUTION_SPEED);
    assert_eq!(power_throttling_mask(&policy(false, true, false)), PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION);
    assert_eq!(live_power_throttling_masks(&policy(false, false, false)), (0, 0));
    assert_eq!(job_cpu_cap_info(Some(30)), (JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP, 3000));
    assert_eq!(job_cpu_cap_info(Some(1)).1, 500);
    assert_eq!(job_cpu_cap_info(None), (0, 0));
}

#[test]
fn b04_the_fastflag_allowlist_is_the_official_eighteen() {
    let mut got: Vec<&str> = WINDOWS_FASTFLAG_ALLOWLIST.to_vec();
    got.sort_unstable();
    let mut want = vec![
        "DFFlagDebugPauseVoxelizer",
        "DFFlagDisableDPIScale",
        "DFFlagTextureQualityOverrideEnabled",
        "DFIntCSGLevelOfDetailSwitchingDistance",
        "DFIntCSGLevelOfDetailSwitchingDistanceL12",
        "DFIntCSGLevelOfDetailSwitchingDistanceL23",
        "DFIntCSGLevelOfDetailSwitchingDistanceL34",
        "DFIntDebugFRMQualityLevelOverride",
        "DFIntTextureQualityOverride",
        "FFlagDebugGraphicsPreferD3D11",
        "FFlagDebugGraphicsPreferOpenGL",
        "FFlagDebugGraphicsPreferVulkan",
        "FFlagDebugSkyGray",
        "FFlagHandleAltEnterFullscreenManually",
        "FIntDebugForceMSAASamples",
        "FIntFRMMaxGrassDistance",
        "FIntFRMMinGrassDistance",
        "FIntGrassMovementReducedMotionFactor",
    ];
    want.sort_unstable();
    assert_eq!(got, want);
}

#[test]
fn b04_unlisted_flags_are_dropped_and_reported_sorted() {
    let (flags, ignored) = split_allowlisted_fast_flags_json(
        " {\"ZFlag\":1,\"FFlagDebugSkyGray\":true,\"AFlag\":2,\"fflagdebugskygray\":true} ",
    )
    .unwrap();
    assert_eq!(flags.len(), 1);
    assert_eq!(flags["FFlagDebugSkyGray"], true);
    assert_eq!(ignored, vec!["AFlag".to_string(), "ZFlag".to_string(), "fflagdebugskygray".to_string()]);
    assert_eq!(
        split_allowlisted_fast_flags_json("  ").unwrap_err(),
        "The allowed FastFlags JSON is turned on but empty"
    );
    // Entrada quebrada cai sozinha (09/12/2026): o texto todo só falha vazio ou sem ser objeto.
    assert!(split_allowlisted_fast_flags_json("{x").unwrap().0.is_empty());
    assert_eq!(
        split_allowlisted_fast_flags_json("[1]").unwrap_err(),
        "The allowed FastFlags JSON has to be an object"
    );
    let (none, nothing) = split_allowlisted_fast_flags_json("{}").unwrap();
    assert!(none.is_empty() && nothing.is_empty());
}

#[test]
fn b04_optimization_never_closes_a_client() {
    // In particular: no Job is created with KILL_ON_JOB_CLOSE, so closing the
    // app (and its Job handles) never closes a Roblox client.
    b04_assert_no_forbidden(
        "platform/windows/optimization.rs",
        &b04_code_only(&b04_production(&b04_read("platform/windows/optimization.rs"))),
    );
    let lit = b04_literals(&b04_production(&b04_read("platform/windows/optimization.rs")));
    for want in [
        "Failed to set process priority class",
        "Failed to set process memory priority",
        "Failed to set process power throttling",
        "Failed to configure job CPU limit",
        "Failed to configure job memory limit",
        "Failed to create job object",
        "Failed to assign Roblox process to job object",
        "Failed to open Roblox process {}",
    ] {
        assert!(lit.iter().any(|l| l == want), "missing message {want:?}");
    }
}

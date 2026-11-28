//! B04 contract: what a launch writes into Roblox's own settings files
//! (`platform/windows/client_settings.rs`): `ClientAppSettings.json` (FPS cap
//! and FastFlags) and `%LOCALAPPDATA%\Roblox\GlobalBasicSettings_13.xml`
//! (FPS, volume, graphics, window), plus the ledger that keeps one account's
//! exception from leaking into the next account. See
//! docs/gpl-rewrite/specs/B04-versions-windows-optimization.md (§6).
//!
//! Nothing here touches the real Roblox files: everything runs on strings or
//! on files in the temp folder.

use super::*;

include!("../../../commands/__contract__/b04_source_scan.rs");

const XML: &str = concat!(
    "<roblox>\n",
    "\t<Item class=\"Other\" referent=\"RBX0\">\n",
    "\t\t<Properties>\n",
    "\t\t\t<int name=\"FramerateCap\">999</int>\n",
    "\t\t</Properties>\n",
    "\t</Item>\n",
    "\t<Item class=\"UserGameSettings\" referent=\"RBX1\">\n",
    "\t\t<Properties>\n",
    "\t\t\t<int name=\"FramerateCap\">60</int>\n",
    "\t\t</Properties>\n",
    "\t</Item>\n",
    "</roblox>\n"
);

/// The `<Properties>` text of the UserGameSettings item.
fn user_props(xml: &str) -> &str {
    let (s, e) = find_user_game_settings_properties_range(xml).expect("UserGameSettings");
    &xml[s..e]
}

fn rewrite(
    fps: Option<u32>,
    volume: Option<f32>,
    graphics: Option<GraphicsQuality>,
    fullscreen: Option<bool>,
    size: Option<(u32, u32)>,
    maximized: bool,
) -> String {
    rewrite_global_basic_settings(XML, fps, volume, graphics, fullscreen, size, maximized).expect("rewritten")
}

fn temp_dir(tag: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros()).unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("b04-clientset-{tag}-{stamp}-{n}"));
    std::fs::create_dir_all(&dir).expect("temp dir");
    dir
}

// ---- ClientAppSettings.json ----------------------------------------------------------

#[test]
fn b04_the_fps_cap_is_dfint_task_scheduler_target_fps() {
    let mut doc = serde_json::json!({ "FFlagMine": true, "DFIntTaskSchedulerTargetFps": 30 });
    let mut flags = serde_json::Map::new();
    flags.insert("FFlagDebugSkyGray".into(), serde_json::json!(true));
    flags.insert("FFlagMine".into(), serde_json::json!(false));
    merge_client_app_settings(&mut doc, Some(144), Some(&flags));
    assert_eq!(
        doc,
        serde_json::json!({ "FFlagMine": false, "DFIntTaskSchedulerTargetFps": 144, "FFlagDebugSkyGray": true }),
        "the app's keys win, the person's other keys stay"
    );
    // Valid JSON that is not an object is replaced by an object first.
    let mut odd = serde_json::json!([1, 2]);
    merge_client_app_settings(&mut odd, Some(60), None);
    assert_eq!(odd, serde_json::json!({ "DFIntTaskSchedulerTargetFps": 60 }));
    // Nothing asked: nothing changes, not even a non-object.
    let mut untouched = serde_json::json!("x");
    merge_client_app_settings(&mut untouched, None, None);
    assert_eq!(untouched, serde_json::json!("x"));
}

#[test]
fn b04_client_app_settings_reads_leniently_and_writes_compact_json() {
    let dir = temp_dir("json");
    let file = dir.join("ClientAppSettings.json");
    assert_eq!(load_client_app_settings(&file), serde_json::json!({}));
    std::fs::write(&file, "{ broken").unwrap();
    assert_eq!(load_client_app_settings(&file), serde_json::json!({}));
    write_client_app_settings(&file, &serde_json::json!({ "A": 1, "B": "x" })).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"A":1,"B":"x"}"#);
    let err = write_client_app_settings(&dir.join("missing").join("x.json"), &serde_json::json!({})).unwrap_err();
    assert!(err.starts_with("Failed to write ClientAppSettings.json: "), "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn b04_a_custom_settings_file_must_exist_and_be_json() {
    let dir = temp_dir("custom");
    let target = dir.join("version");
    std::fs::create_dir_all(&target).unwrap();
    assert_eq!(
        copy_custom_client_settings(Some(target.to_str().unwrap()), dir.join("nope.json").to_str().unwrap()).unwrap_err(),
        "Custom ClientAppSettings.json path does not exist"
    );
    let bad = dir.join("bad.json");
    std::fs::write(&bad, "not json").unwrap();
    let err = copy_custom_client_settings(Some(target.to_str().unwrap()), bad.to_str().unwrap()).unwrap_err();
    assert!(err.starts_with("Custom settings file is not valid JSON: "), "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- GlobalBasicSettings_13.xml ---------------------------------------------------------

#[test]
fn b04_the_xml_file_is_the_roblox_global_basic_settings_13() {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        assert_eq!(
            get_global_basic_settings_file().unwrap(),
            std::path::Path::new(&local).join("Roblox").join("GlobalBasicSettings_13.xml")
        );
    }
    assert_eq!(rewrite_global_basic_settings("<roblox></roblox>", Some(60), None, None, None, None, false), None);
}

#[test]
fn b04_only_the_user_game_settings_item_is_rewritten() {
    let out = rewrite(Some(240), None, None, None, None, false);
    assert!(out.contains("<int name=\"FramerateCap\">999</int>"), "other items stay");
    assert!(user_props(&out).contains("<int name=\"FramerateCap\">240</int>"));
    assert_eq!(out.matches("FramerateCap").count(), 2);
}

#[test]
fn b04_volume_and_graphics_are_written_in_the_roblox_format() {
    let out = rewrite(None, Some(1.7), None, None, None, false);
    assert!(user_props(&out).ends_with("\t\t\t<float name=\"MasterVolume\">1.000000</float>\n"), "{out}");
    let out = rewrite(None, Some(0.25), None, None, None, false);
    assert!(user_props(&out).contains("<float name=\"MasterVolume\">0.250000</float>"));

    let auto = user_props(&rewrite(None, None, Some(GraphicsQuality::Automatic), None, None, false)).to_string();
    assert!(auto.contains("<token name=\"SavedQualityLevel\">0</token>"));
    assert!(auto.contains("<bool name=\"MaxQualityEnabled\">false</bool>"));
    assert!(!auto.contains("GraphicsQualityLevel"), "automatic never writes a manual level");

    let fixed = user_props(&rewrite(None, None, Some(GraphicsQuality::Level(42)), None, None, false)).to_string();
    for want in [
        "<int name=\"GraphicsQualityLevel\">10</int>",
        "<token name=\"SavedQualityLevel\">10</token>",
        "<int name=\"QualityResetLevel\">10</int>",
        "<bool name=\"MaxQualityEnabled\">false</bool>",
    ] {
        assert!(fixed.contains(want), "{want} in {fixed}");
    }
    let low = user_props(&rewrite(None, None, Some(GraphicsQuality::Level(0)), None, None, false)).to_string();
    assert!(low.contains("<int name=\"GraphicsQualityLevel\">1</int>"));
}

#[test]
fn b04_window_mode_precedence_fullscreen_then_maximized_then_size() {
    let has = |xml: &str, name: &str, v: &str| user_props(xml).contains(&format!("<bool name=\"{name}\">{v}</bool>"));

    let full = rewrite(None, None, None, Some(true), Some((800, 600)), true);
    assert!(has(&full, "Fullscreen", "true") && has(&full, "StartMaximized", "false"));

    let max = rewrite(None, None, None, None, None, true);
    assert!(has(&max, "Fullscreen", "false") && has(&max, "StartMaximized", "true"));
    assert!(!max.contains("StartScreenSize"), "maximized has no size");

    let sized = rewrite(None, None, None, None, Some((100, 100)), false);
    assert!(has(&sized, "Fullscreen", "false") && has(&sized, "StartMaximized", "false"));
    assert!(user_props(&sized).contains(
        "<Vector2 name=\"StartScreenSize\">\n\t\t\t\t<X>320</X>\n\t\t\t\t<Y>240</Y>\n\t\t\t</Vector2>"
    ), "{sized}");

    let windowed = rewrite(None, None, None, Some(false), None, false);
    assert!(has(&windowed, "Fullscreen", "false"));

    let nothing = rewrite(None, None, None, None, None, false);
    assert!(!nothing.contains("Fullscreen") && !nothing.contains("StartMaximized"));
}

#[test]
fn b04_scalar_and_vector_properties_are_replaced_in_place_or_appended() {
    let mut props = String::from("\n\t\t\t<int name=\"FramerateCap\">60</int>");
    upsert_scalar_property(&mut props, "int", "FramerateCap", "120");
    assert_eq!(props, "\n\t\t\t<int name=\"FramerateCap\">120</int>");
    upsert_scalar_property(&mut props, "bool", "Fullscreen", "false");
    assert_eq!(props, "\n\t\t\t<int name=\"FramerateCap\">120</int>\n\t\t\t<bool name=\"Fullscreen\">false</bool>\n");
    upsert_vector2_property(&mut props, "StartScreenSize", 1280, 720);
    upsert_vector2_property(&mut props, "StartScreenSize", 1024, 768);
    assert_eq!(props.matches("StartScreenSize").count(), 1);
    assert!(props.ends_with("\t\t\t<Vector2 name=\"StartScreenSize\">\n\t\t\t\t<X>1024</X>\n\t\t\t\t<Y>768</Y>\n\t\t\t</Vector2>\n"));
}

// ---- the exception ledger -----------------------------------------------------------------

#[test]
fn b04_an_account_exception_is_undone_for_the_next_account() {
    let mut ledger = OverrideLedger::default();
    let main = AccountSourced { fps: true, volume: false, graphics: false, window: false };
    let after_main =
        rewrite_global_basic_settings_guarded(XML, Some(30), None, None, None, None, false, main, false, &mut ledger)
            .unwrap()
            .xml;
    assert!(user_props(&after_main).contains("<int name=\"FramerateCap\">30</int>"));
    assert!(!ledger.is_empty());
    let raw = serde_json::to_value(&ledger).unwrap();
    assert_eq!(
        raw,
        serde_json::json!({ "entries": { "xml:FramerateCap": {
            "original": "<int name=\"FramerateCap\">60</int>",
            "written": "<int name=\"FramerateCap\">30</int>"
        } } }),
        "ClientOverrideLedger.json shape"
    );

    // The next account asks nothing: the value from before the exception comes back.
    let alt = rewrite_global_basic_settings_guarded(
        &after_main,
        None,
        None,
        None,
        None,
        None,
        false,
        AccountSourced::default(),
        false,
        &mut ledger,
    )
    .unwrap()
    .xml;
    assert!(user_props(&alt).contains("<int name=\"FramerateCap\">60</int>"), "{alt}");
    assert!(ledger.is_empty(), "consumed with no client open");
}

#[test]
fn b04_the_fps_exception_in_the_json_is_keyed_by_file() {
    let mut ledger = OverrideLedger::default();
    let mut doc = serde_json::json!({ "DFIntTaskSchedulerTargetFps": 60 });
    merge_client_app_settings_guarded(&mut doc, Some(30), None, true, "C:/v1/ClientSettings/ClientAppSettings.json", &mut ledger);
    let raw = serde_json::to_value(&ledger).unwrap();
    assert_eq!(
        raw["entries"]["json:C:/v1/ClientSettings/ClientAppSettings.json:DFIntTaskSchedulerTargetFps"],
        serde_json::json!({ "original": "60", "written": "30" })
    );
    merge_client_app_settings_guarded(&mut doc, None, None, false, "C:/v1/ClientSettings/ClientAppSettings.json", &mut ledger);
    assert_eq!(doc, serde_json::json!({ "DFIntTaskSchedulerTargetFps": 60 }));
}

#[test]
fn b04_ledger_file_name_and_groups() {
    let lit = b04_literals(&b04_production(&b04_read("platform/windows/client_settings.rs")));
    for want in [
        "ClientOverrideLedger.json",
        "GlobalBasicSettings_13.xml",
        "Roblox",
        "LOCALAPPDATA",
        "DFIntTaskSchedulerTargetFps",
        "UserGameSettings",
    ] {
        assert!(lit.iter().any(|l| l.contains(want)), "missing literal {want:?}");
    }
    assert_eq!(FPS_PROPS, &["FramerateCap"]);
    assert_eq!(VOLUME_PROPS, &["MasterVolume"]);
    assert_eq!(GRAPHICS_PROPS, &["GraphicsQualityLevel", "SavedQualityLevel", "QualityResetLevel", "MaxQualityEnabled"]);
    assert_eq!(WINDOW_PROPS, &["Fullscreen", "StartMaximized", "StartScreenSize"]);
}

#[test]
fn b04_client_settings_never_close_a_client_or_touch_the_channel() {
    b04_assert_no_forbidden(
        "platform/windows/client_settings.rs",
        &b04_code_only(&b04_production(&b04_read("platform/windows/client_settings.rs"))),
    );
}

// Configurações avançadas do Roblox (Settings › Optimization, PRO
// `advanced_client_settings`, RAM+ onda 5): as propriedades escalares do
// `UserGameSettings` em `GlobalBasicSettings_13.xml` que a pessoa pode fixar e
// o launch grava antes de abrir (vale na próxima abertura).
//
// Só uma lista permitida, com tipo e faixa de cada uma. Fora dela: o que o
// launch já escreve (FPS, volume, qualidade, janela — ver client_settings.rs),
// textos livres, vetores, o servidor web do profiler e os campos internos do
// arquivo. A escrita é a mesma dos outros ajustes (`replace_roblox_file`: grava
// ao lado e troca), nunca cria o arquivo do Roblox, e a devolução ao fechar
// (settings_restore.rs) conhece estes nomes.
//
// A lista mora nas duas builds porque a devolução precisa dela mesmo depois de
// a licença acabar; só aplicar no launch e ler pela tela é PRO
// (commands/advanced_client_settings.rs).

/// Tipo de uma configuração avançada, como o XML a escreve.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AdvancedKind {
    Bool,
    Int { min: i64, max: i64 },
    /// `<token>`: um número de uma lista (modo de câmera, de movimento...).
    Token { min: i64, max: i64 },
    Float { min: f64, max: f64 },
}

impl AdvancedKind {
    fn tag(self) -> &'static str {
        match self {
            AdvancedKind::Bool => "bool",
            AdvancedKind::Int { .. } => "int",
            AdvancedKind::Token { .. } => "token",
            AdvancedKind::Float { .. } => "float",
        }
    }
}

/// Uma entrada da lista permitida.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedSetting {
    pub name: &'static str,
    #[serde(flatten)]
    pub kind: AdvancedKind,
}

const fn b(name: &'static str) -> AdvancedSetting {
    AdvancedSetting { name, kind: AdvancedKind::Bool }
}
const fn tok(name: &'static str, min: i64, max: i64) -> AdvancedSetting {
    AdvancedSetting { name, kind: AdvancedKind::Token { min, max } }
}
const fn int(name: &'static str, min: i64, max: i64) -> AdvancedSetting {
    AdvancedSetting { name, kind: AdvancedKind::Int { min, max } }
}
const fn float(name: &'static str, min: f64, max: f64) -> AdvancedSetting {
    AdvancedSetting { name, kind: AdvancedKind::Float { min, max } }
}

/// A lista permitida (nomes conferidos no `GlobalBasicSettings_13.xml` de um
/// cliente de 12/2026, que tem 76 propriedades no total).
pub const ADVANCED_CLIENT_SETTINGS: &[AdvancedSetting] = &[
    // Interface e informação na tela
    b("ChatVisible"),
    b("PlayerListVisible"),
    b("BadgeVisible"),
    b("PlayerNamesEnabled"),
    b("PerformanceStatsVisible"),
    b("OnScreenProfilerEnabled"),
    b("ReducedMotion"),
    b("ReadAloud"),
    b("UiNavigationKeyBindEnabled"),
    b("AllTutorialsDisabled"),
    int("UIScaleMultiplierHundredths", 0, 200),
    tok("PreferredTextSize", 1, 4),
    float("PreferredTransparency", 0.0, 1.0),
    tok("PeoplePageLayout", 0, 1),
    // Câmera e controles
    tok("CameraMode", 0, 1),
    b("CameraYInverted"),
    tok("ComputerCameraMovementMode", 0, 4),
    tok("ComputerMovementMode", 0, 2),
    tok("ControlMode", 0, 1),
    tok("TouchCameraMovementMode", 0, 4),
    tok("TouchMovementMode", 0, 4),
    float("MouseSensitivity", 0.0001, 4.0),
    float("GamepadCameraSensitivity", 0.0001, 4.0),
    float("HapticStrength", 0.0, 1.0),
    // Gráficos (fora a qualidade, que o launch já escreve)
    tok("GraphicsOptimizationMode", 0, 2),
    b("VignetteEnabled"),
    // Som e voz (fora o volume geral, que o launch já escreve)
    float("VoiceChatVolume", 0.0, 1.0),
    float("PartyVoiceVolume", 0.0, 1.0),
    // Chat
    b("ChatTranslationEnabled"),
    b("ChatTranslationToggleEnabled"),
    // VR
    b("VREnabled"),
    tok("VRComfortSetting", 0, 3),
    tok("VRSafetyBubbleMode", 0, 2),
    int("VRRotationIntensity", 1, 3),
    b("VRSmoothRotationEnabled"),
    b("VRThirdPersonFollowCamEnabled"),
    float("PlayerHeight", 2.0, 10.0),
];

/// A entrada da lista com este nome.
pub fn advanced_setting(name: &str) -> Option<&'static AdvancedSetting> {
    ADVANCED_CLIENT_SETTINGS.iter().find(|s| s.name == name)
}

/// Os nomes da lista (a devolução ao fechar os acompanha).
pub fn advanced_setting_names() -> impl Iterator<Item = &'static str> {
    ADVANCED_CLIENT_SETTINGS.iter().map(|s| s.name)
}

/// O valor como o XML o escreve, ou o motivo de recusar. Aceita texto, número
/// ou booleano do JSON da tela.
pub fn validate_advanced_value(name: &str, value: &serde_json::Value) -> Result<String, String> {
    let setting = advanced_setting(name).ok_or_else(|| format!("{name} is not an allowed setting"))?;
    let text = match value {
        serde_json::Value::String(s) => s.trim().to_string(),
        serde_json::Value::Bool(v) => v.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        _ => return Err(format!("{name}: unsupported value")),
    };
    match setting.kind {
        AdvancedKind::Bool => match text.to_ascii_lowercase().as_str() {
            "true" | "false" => Ok(text.to_ascii_lowercase()),
            _ => Err(format!("{name}: expected true or false")),
        },
        AdvancedKind::Int { min, max } | AdvancedKind::Token { min, max } => match text.parse::<i64>() {
            Ok(v) if (min..=max).contains(&v) => Ok(v.to_string()),
            _ => Err(format!("{name}: expected a whole number from {min} to {max}")),
        },
        AdvancedKind::Float { min, max } => match text.parse::<f64>() {
            Ok(v) if v.is_finite() && v >= min && v <= max => Ok(format!("{v}")),
            _ => Err(format!("{name}: expected a number from {min} to {max}")),
        },
    }
}

/// As entradas válidas do JSON gravado (`{nome: valor}`), em ordem de nome.
/// O que não está na lista ou está fora da faixa fica de fora (nunca chega ao
/// arquivo do Roblox).
pub fn parse_advanced_client_settings(raw: &str) -> Vec<(&'static AdvancedSetting, String)> {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let mut out: Vec<(&'static AdvancedSetting, String)> = map
        .iter()
        .filter_map(|(name, value)| Some((advanced_setting(name)?, validate_advanced_value(name, value).ok()?)))
        .collect();
    out.sort_by_key(|(s, _)| s.name);
    out
}

/// O XML com as configurações avançadas no bloco `UserGameSettings`. `None`
/// sem esse bloco. O resto do arquivo fica byte a byte como estava.
pub fn rewrite_advanced_client_settings(xml: &str, entries: &[(&'static AdvancedSetting, String)]) -> Option<String> {
    let (start, end) = find_user_game_settings_properties_range(xml)?;
    let mut props = xml[start..end].to_string();
    for (setting, value) in entries {
        upsert_scalar_property(&mut props, setting.kind.tag(), setting.name, value);
    }
    let mut out = String::with_capacity(xml.len() + 64);
    out.push_str(&xml[..start]);
    out.push_str(&props);
    out.push_str(&xml[end..]);
    Some(out)
}

/// O valor atual de cada configuração da lista no arquivo (texto de dentro da
/// tag), para a tela mostrar. Arquivo ausente = lista vazia.
pub fn current_advanced_values(xml: &str) -> std::collections::BTreeMap<&'static str, String> {
    let mut out = std::collections::BTreeMap::new();
    let Some((start, end)) = find_user_game_settings_properties_range(xml) else {
        return out;
    };
    let props = &xml[start..end];
    for setting in ADVANCED_CLIENT_SETTINGS {
        if let Some(element) = property_element(props, setting.name) {
            let open = format!("<{} name=\"{}\">", setting.kind.tag(), setting.name);
            let close = format!("</{}>", setting.kind.tag());
            if let Some(inner) = element.strip_prefix(&open).and_then(|e| e.strip_suffix(&close)) {
                out.insert(setting.name, inner.trim().to_string());
            }
        }
    }
    out
}

/// Grava as configurações avançadas em `file`. Arquivo ausente: nada (o app
/// nunca cria o arquivo do Roblox). Grava só quando o texto mudou.
/// Devolve quantas valeram.
fn apply_advanced_client_settings_to(file: Option<&std::path::Path>, raw: &str) -> Result<usize, String> {
    let entries = parse_advanced_client_settings(raw);
    if entries.is_empty() {
        return Ok(0);
    }
    let Some(file) = file.filter(|f| f.exists()) else {
        return Ok(0);
    };
    let current =
        std::fs::read_to_string(file).map_err(|e| format!("Failed to read GlobalBasicSettings_13.xml: {e}"))?;
    let Some(rewritten) = rewrite_advanced_client_settings(&current, &entries) else {
        return Ok(0);
    };
    if rewritten != current {
        replace_roblox_file(file, rewritten.as_bytes())
            .map_err(|e| format!("Failed to write GlobalBasicSettings_13.xml: {e}"))?;
    }
    Ok(entries.len())
}

/// Grava as configurações avançadas no `GlobalBasicSettings_13.xml` do usuário.
pub fn apply_advanced_client_settings(raw: &str) -> Result<usize, String> {
    apply_advanced_client_settings_to(get_global_basic_settings_file().as_deref(), raw)
}

/// O valor atual de cada configuração no arquivo do usuário.
pub fn read_advanced_client_values() -> std::collections::BTreeMap<&'static str, String> {
    get_global_basic_settings_file()
        .and_then(|file| std::fs::read_to_string(file).ok())
        .map(|xml| current_advanced_values(&xml))
        .unwrap_or_default()
}

#[cfg(test)]
mod win_advanced_client_settings_tests {
    use super::*;

    /// Pasta temporária própria do teste, apagada no fim.
    struct TestDir(std::path::PathBuf);
    impl TestDir {
        fn new(tag: &str) -> Self {
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("multialt-{tag}-{}-{nanos}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const XML: &str = "<roblox>\r\n\t<Item class=\"UserGameSettings\" referent=\"RBX0\">\r\n\t\t<Properties>\r\n\t\t\t<bool name=\"ChatVisible\">true</bool>\r\n\t\t\t<token name=\"CameraMode\">0</token>\r\n\t\t\t<int name=\"FramerateCap\">60</int>\r\n\t\t\t<float name=\"MouseSensitivity\">0.360000014</float>\r\n\t\t</Properties>\r\n\t</Item>\r\n</roblox>";

    #[test]
    fn what_the_launch_already_writes_is_never_in_the_list() {
        for name in FPS_PROPS
            .iter()
            .chain(VOLUME_PROPS)
            .chain(GRAPHICS_PROPS)
            .chain(WINDOW_PROPS)
            .chain(["StartScreenPosition", "MicroProfilerWebServerEnabled", "Name", "SourceAssetId", "Tags"].iter())
        {
            assert!(advanced_setting(name).is_none(), "{name} must stay out");
        }
        let mut names: Vec<&str> = advanced_setting_names().collect();
        let count = names.len();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), count, "duplicate names");
    }

    #[test]
    fn values_are_checked_against_the_type_and_range() {
        use serde_json::json;
        assert_eq!(validate_advanced_value("ChatVisible", &json!(false)).unwrap(), "false");
        assert_eq!(validate_advanced_value("ChatVisible", &json!("TRUE")).unwrap(), "true");
        assert!(validate_advanced_value("ChatVisible", &json!("yes")).is_err());
        assert_eq!(validate_advanced_value("CameraMode", &json!(1)).unwrap(), "1");
        assert!(validate_advanced_value("CameraMode", &json!(7)).is_err());
        assert_eq!(validate_advanced_value("MouseSensitivity", &json!("0.5")).unwrap(), "0.5");
        assert!(validate_advanced_value("MouseSensitivity", &json!(99)).is_err());
        assert!(validate_advanced_value("MouseSensitivity", &json!("NaN")).is_err());
        assert!(validate_advanced_value("FramerateCap", &json!(9999)).is_err(), "not in the list");
    }

    #[test]
    fn unknown_or_invalid_entries_never_reach_the_file() {
        let raw = r#"{"ChatVisible": false, "FramerateCap": 9999, "CameraMode": 9, "Evil\"><x": true, "MouseSensitivity": 1}"#;
        let entries = parse_advanced_client_settings(raw);
        let names: Vec<&str> = entries.iter().map(|(s, _)| s.name).collect();
        assert_eq!(names, vec!["ChatVisible", "MouseSensitivity"]);
        assert!(parse_advanced_client_settings("not json").is_empty());
    }

    #[test]
    fn the_rewrite_changes_only_the_listed_values_and_adds_missing_ones() {
        let entries = parse_advanced_client_settings(r#"{"ChatVisible": false, "VREnabled": false}"#);
        let out = rewrite_advanced_client_settings(XML, &entries).unwrap();
        assert!(out.contains("<bool name=\"ChatVisible\">false</bool>"));
        assert!(out.contains("<bool name=\"VREnabled\">false</bool>"));
        // O resto do arquivo como estava.
        assert!(out.contains("<int name=\"FramerateCap\">60</int>"));
        assert!(out.contains("<token name=\"CameraMode\">0</token>"));
        assert!(out.starts_with("<roblox>\r\n") && out.ends_with("</roblox>"));
        assert_eq!(rewrite_advanced_client_settings(XML, &[]).unwrap(), XML);
    }

    #[test]
    fn the_current_values_are_read_for_the_screen() {
        let values = current_advanced_values(XML);
        assert_eq!(values.get("ChatVisible").map(String::as_str), Some("true"));
        assert_eq!(values.get("MouseSensitivity").map(String::as_str), Some("0.360000014"));
        assert!(!values.contains_key("FramerateCap"));
    }

    #[test]
    fn a_missing_file_is_never_created() {
        let dir = TestDir::new("w5-1");
        let file = dir.path().join("GlobalBasicSettings_13.xml");
        assert_eq!(apply_advanced_client_settings_to(Some(&file), r#"{"ChatVisible": false}"#).unwrap(), 0);
        assert!(!file.exists());
    }

    #[test]
    fn the_write_goes_through_the_atomic_replace_and_only_when_it_changed() {
        let dir = TestDir::new("w5-2");
        let file = dir.path().join("GlobalBasicSettings_13.xml");
        std::fs::write(&file, XML).unwrap();
        assert_eq!(apply_advanced_client_settings_to(Some(&file), r#"{"ChatVisible": false}"#).unwrap(), 1);
        let written = std::fs::read_to_string(&file).unwrap();
        assert!(written.contains("<bool name=\"ChatVisible\">false</bool>"));
        assert!(!dir.path().join("GlobalBasicSettings_13.xml.multialt-tmp").exists());
        let source = include_str!("advanced_client_settings.rs");
        let body = &source[source.find("fn apply_advanced_client_settings_to").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("replace_roblox_file("), "same atomic write as the other client settings");
        assert!(!body.contains("std::fs::write("));
    }

    #[test]
    fn the_restore_on_close_knows_every_listed_name() {
        let before = XML.to_string();
        let after = rewrite_advanced_client_settings(XML, &parse_advanced_client_settings(r#"{"ChatVisible": false}"#)).unwrap();
        let mut journal = RestoreJournal::default();
        journal.record("x.xml", SettingsFileKind::Xml, Some(&before), Some(&after), None);
        match journal.restore_action("x.xml", Some(&after)) {
            RestoreAction::Write(back) => assert!(back.contains("<bool name=\"ChatVisible\">true</bool>"), "{back}"),
            other => panic!("expected the value to go back, got {other:?}"),
        }
    }
}

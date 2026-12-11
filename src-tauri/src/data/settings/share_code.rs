// Código de configurações (Settings › Home › "Share settings by code",
// 06/12/2026, lote de referência). Doc: docs/features/settings-share-code.md.
//
// Formato: `MACFG1:` + base64url sem padding de
// `{"format":"multialt-settings","version":1,"values":{"<Seção>.<Chave>":"<valor>"}}`.
//
// O código chega de fora (colado de um Discord, de um site): é entrada não
// confiável. Por isso:
// - só as chaves de `share_keys.json` entram e saem, com o tipo fixado pelo
//   controle que edita cada uma — cookie, senha, conta, caminho e webhook nunca;
// - tetos: tamanho do código antes de decodificar, bytes do JSON, número de
//   entradas e bytes de cada valor;
// - chave repetida no JSON recusa o código inteiro (o serde ficaria com a última);
// - FastFlags passam pela lista de nomes que o Roblox aceita e são regravadas
//   em JSON compacto (nada do texto colado vai cru para o arquivo);
// - as mensagens de erro são fixas e nunca repetem o que foi colado;
// - aplicar valida tudo de novo, sem confiar na prévia.

const SHARE_CODE_PREFIX: &str = "MACFG1:";
const SHARE_CODE_FORMAT: &str = "multialt-settings";
const SHARE_CODE_VERSION: u64 = 1;
pub const SHARE_CODE_MAX_CHARS: usize = 16_384;
pub const SHARE_JSON_MAX_BYTES: usize = 12_288;
pub const SHARE_MAX_ENTRIES: usize = 200;
pub const SHARE_VALUE_MAX_BYTES: usize = 4_096;

const SHARE_ERR_NOT_A_CODE: &str = "This is not a MultiAlt settings code.";
const SHARE_ERR_TOO_LONG: &str = "This code is too long.";
const SHARE_ERR_NEWER: &str = "This code comes from a newer MultiAlt.";

const SHARE_KEYS_JSON: &str = include_str!("share_keys.json");

/// Chaves que o código não muda enquanto outra opção desta máquina está
/// ligada, porque juntas fechariam clientes do Roblox (revisão de segurança,
/// 06/12/2026): com "fechar o cliente que fica acima do teto" ligado, baixar o
/// teto fecharia as janelas da pessoa; com "reiniciar o cliente que cresce na
/// memória" ligado, ligar a reconexão faria o monitor fechar e reabrir clientes
/// (portão, 06/12/2026). `(chave, seção da trava, chave da trava)`.
const SHARE_PROTECTED: &[(&str, &str, &str)] = &[
    ("Optimization.MemoryLimit", "Optimization", "CloseOverMemoryLimit"),
    ("General.AutoReconnect", "General", "MemoryGrowthRestart"),
];

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum ShareKeyType {
    Bool,
    Fastflags,
    Int([i64; 2]),
    Float([f64; 2]),
    Enum(Vec<String>),
}

#[derive(Debug, Clone, Deserialize)]
struct ShareKeySpec {
    key: String,
    #[serde(rename = "type")]
    kind: ShareKeyType,
    #[serde(default)]
    pro: bool,
    #[serde(default)]
    #[allow(dead_code)]
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ShareKeysFile {
    keys: Vec<ShareKeySpec>,
}

fn share_keys() -> &'static [ShareKeySpec] {
    static TABLE: std::sync::OnceLock<ShareKeysFile> = std::sync::OnceLock::new();
    &TABLE
        .get_or_init(|| serde_json::from_str(SHARE_KEYS_JSON).expect("share_keys.json is valid"))
        .keys
}

/// A chave existe nesta build? (as PRO ficam de fora da grátis)
fn share_key_in_this_build(spec: &ShareKeySpec) -> bool {
    !spec.pro || false
}

fn share_find_key(full: &str) -> Option<&'static ShareKeySpec> {
    share_keys().iter().find(|spec| spec.key == full)
}

fn share_split_key(full: &str) -> (&str, &str) {
    full.split_once('.').unwrap_or((full, ""))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ShareChange {
    pub section: String,
    pub key: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ShareSkip {
    pub key: String,
    /// "unknown" | "invalid" | "pro" | "same" | "protected"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SharePreview {
    pub changes: Vec<ShareChange>,
    pub skipped: Vec<ShareSkip>,
}

// ---- JSON sem chave repetida -------------------------------------------------

/// Um `serde_json::Value` que recusa chave repetida em qualquer nível (o
/// `Value` comum fica com a última, em silêncio).
struct ShareStrictValue(serde_json::Value);

impl<'de> Deserialize<'de> for ShareStrictValue {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct StrictVisitor;
        impl<'de> serde::de::Visitor<'de> for StrictVisitor {
            type Value = ShareStrictValue;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("JSON")
            }
            fn visit_bool<E>(self, v: bool) -> Result<Self::Value, E> {
                Ok(ShareStrictValue(serde_json::Value::Bool(v)))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
                Ok(ShareStrictValue(v.into()))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
                Ok(ShareStrictValue(v.into()))
            }
            fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Self::Value, E> {
                serde_json::Number::from_f64(v)
                    .map(|n| ShareStrictValue(serde_json::Value::Number(n)))
                    .ok_or_else(|| E::custom("number"))
            }
            fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
                Ok(ShareStrictValue(serde_json::Value::String(v.to_string())))
            }
            fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
                Ok(ShareStrictValue(serde_json::Value::String(v)))
            }
            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(ShareStrictValue(serde_json::Value::Null))
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some(ShareStrictValue(v)) = seq.next_element()? {
                    out.push(v);
                }
                Ok(ShareStrictValue(serde_json::Value::Array(out)))
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut out = serde_json::Map::new();
                while let Some(key) = map.next_key::<String>()? {
                    let ShareStrictValue(value) = map.next_value()?;
                    if out.insert(key, value).is_some() {
                        return Err(serde::de::Error::custom("duplicate key"));
                    }
                }
                Ok(ShareStrictValue(serde_json::Value::Object(out)))
            }
        }
        deserializer.deserialize_any(StrictVisitor)
    }
}

fn share_parse_strict(bytes: &[u8]) -> Option<serde_json::Value> {
    serde_json::from_slice::<ShareStrictValue>(bytes).ok().map(|v| v.0)
}

// ---- Decodificar ---------------------------------------------------------------

#[cfg(test)]
thread_local! {
    static SHARE_DECODE_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn share_base64_decode(body: &str) -> Option<Vec<u8>> {
    #[cfg(test)]
    SHARE_DECODE_CALLS.with(|c| c.set(c.get() + 1));
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body).ok()
}

/// As entradas do código, na ordem em que vieram. Recusa (com uma das três
/// mensagens fixas) o que não é um código válido.
fn share_decode(code: &str) -> Result<Vec<(String, serde_json::Value)>, String> {
    let code = code.trim();
    // O teto vem antes de qualquer decodificação (bytes >= caracteres).
    if code.len() > SHARE_CODE_MAX_CHARS {
        return Err(SHARE_ERR_TOO_LONG.to_string());
    }
    let body = code.strip_prefix(SHARE_CODE_PREFIX).ok_or_else(|| SHARE_ERR_NOT_A_CODE.to_string())?;
    let bytes = share_base64_decode(body).ok_or_else(|| SHARE_ERR_NOT_A_CODE.to_string())?;
    if bytes.len() > SHARE_JSON_MAX_BYTES {
        return Err(SHARE_ERR_TOO_LONG.to_string());
    }
    let root = share_parse_strict(&bytes).ok_or_else(|| SHARE_ERR_NOT_A_CODE.to_string())?;
    let serde_json::Value::Object(root) = root else {
        return Err(SHARE_ERR_NOT_A_CODE.to_string());
    };
    if root.len() != 3 || root.get("format").and_then(|v| v.as_str()) != Some(SHARE_CODE_FORMAT) {
        return Err(SHARE_ERR_NOT_A_CODE.to_string());
    }
    match root.get("version").and_then(|v| v.as_u64()) {
        Some(SHARE_CODE_VERSION) => {}
        Some(v) if v > SHARE_CODE_VERSION => return Err(SHARE_ERR_NEWER.to_string()),
        _ => return Err(SHARE_ERR_NOT_A_CODE.to_string()),
    }
    let Some(serde_json::Value::Object(values)) = root.get("values") else {
        return Err(SHARE_ERR_NOT_A_CODE.to_string());
    };
    if values.len() > SHARE_MAX_ENTRIES {
        return Err(SHARE_ERR_TOO_LONG.to_string());
    }
    Ok(values.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
}

// ---- Validar um valor ----------------------------------------------------------

fn share_fastflag_allowed(name: &str) -> bool {
    #[cfg(windows)]
    let builtin: &[&str] = crate::platform::windows::WINDOWS_FASTFLAG_ALLOWLIST;
    #[cfg(not(windows))]
    let builtin: &[&str] = &[];
    crate::api::fastflag_allowlist::is_allowed(name, builtin)
}

/// O valor como vai para o INI, ou `None` se não serve para a chave.
fn share_normalize(kind: &ShareKeyType, raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > SHARE_VALUE_MAX_BYTES {
        return None;
    }
    match kind {
        ShareKeyType::Bool => matches!(raw, "true" | "false").then(|| raw.to_string()),
        ShareKeyType::Int([lo, hi]) => {
            let n: i64 = raw.parse().ok()?;
            (n >= *lo && n <= *hi).then(|| n.to_string())
        }
        ShareKeyType::Float([lo, hi]) => {
            if !raw.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
                return None;
            }
            let n: f64 = raw.parse().ok()?;
            (n.is_finite() && n >= *lo && n <= *hi).then(|| n.to_string())
        }
        ShareKeyType::Enum(options) => options.iter().any(|o| o == raw).then(|| raw.to_string()),
        ShareKeyType::Fastflags => {
            let serde_json::Value::Object(flags) = share_parse_strict(raw.as_bytes())? else {
                return None;
            };
            for (name, value) in &flags {
                if !share_fastflag_allowed(name) {
                    return None;
                }
                if !matches!(value, serde_json::Value::String(_) | serde_json::Value::Number(_) | serde_json::Value::Bool(_)) {
                    return None;
                }
            }
            serde_json::to_string(&flags).ok()
        }
    }
}

// ---- Exportar / prévia / aplicar ---------------------------------------------

fn share_export_in(store: &SettingsStore) -> Result<String, String> {
    let mut values = serde_json::Map::new();
    for spec in share_keys().iter().filter(|s| share_key_in_this_build(s)) {
        let (section, key) = share_split_key(&spec.key);
        let current = store.get(section, key)?.unwrap_or_default();
        // Só o que a outra ponta aceitaria: vazio e lixo ficam de fora.
        if let Some(value) = share_normalize(&spec.kind, &current) {
            values.insert(spec.key.clone(), serde_json::Value::String(value));
        }
    }
    let body = serde_json::json!({ "format": SHARE_CODE_FORMAT, "version": SHARE_CODE_VERSION, "values": values });
    use base64::Engine;
    Ok(format!(
        "{}{}",
        SHARE_CODE_PREFIX,
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(body.to_string())
    ))
}

fn share_skip(key: &str, reason: &str) -> ShareSkip {
    // A chave desconhecida aparece só até um tamanho curto (não ecoa texto longo colado).
    let shown: String = key.chars().take(80).collect();
    ShareSkip { key: shown, reason: reason.to_string() }
}

fn share_preview_in(store: &SettingsStore, code: &str) -> Result<SharePreview, String> {
    let entries = share_decode(code)?;
    let mut preview = SharePreview { changes: Vec::new(), skipped: Vec::new() };
    for (full, value) in entries {
        let Some(spec) = share_find_key(&full) else {
            preview.skipped.push(share_skip(&full, "unknown"));
            continue;
        };
        if !share_key_in_this_build(spec) {
            preview.skipped.push(share_skip(&full, "pro"));
            continue;
        }
        let Some(after) = value.as_str().and_then(|raw| share_normalize(&spec.kind, raw)) else {
            preview.skipped.push(share_skip(&full, "invalid"));
            continue;
        };
        if SHARE_PROTECTED
            .iter()
            .any(|(k, guard_section, guard_key)| *k == spec.key && store.get_bool(guard_section, guard_key))
        {
            preview.skipped.push(share_skip(&full, "protected"));
            continue;
        }
        let (section, key) = share_split_key(&spec.key);
        let before = store.get(section, key)?.unwrap_or_default();
        if before == after {
            preview.skipped.push(share_skip(&full, "same"));
            continue;
        }
        preview.changes.push(ShareChange { section: section.to_string(), key: key.to_string(), before, after });
    }
    Ok(preview)
}

fn share_apply_in(store: &SettingsStore, code: &str) -> Result<Vec<String>, String> {
    // Valida tudo de novo: a prévia que a tela mostrou não vale como prova.
    let preview = share_preview_in(store, code)?;
    let mut changed = Vec::new();
    for change in preview.changes {
        store.set(&change.section, &change.key, &change.after)?;
        changed.push(format!("{}.{}", change.section, change.key));
    }
    Ok(changed)
}

#[tauri::command]
pub fn export_settings_code(state: SettingsState<'_>) -> Result<String, String> {
    share_export_in(&state)
}

#[tauri::command]
pub fn preview_settings_code(state: SettingsState<'_>, code: String) -> Result<SharePreview, String> {
    share_preview_in(&state, &code)
}

#[tauri::command]
pub fn apply_settings_code(state: SettingsState<'_>, code: String) -> Result<Vec<String>, String> {
    share_apply_in(&state, &code)
}

#[cfg(test)]
mod settings_share_code_tests {
    use super::*;

    struct ShareTestStore(SettingsStore);

    impl Drop for ShareTestStore {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0.file_path);
        }
    }

    impl std::ops::Deref for ShareTestStore {
        type Target = SettingsStore;
        fn deref(&self) -> &SettingsStore {
            &self.0
        }
    }

    fn store(tag: &str, contents: &str) -> ShareTestStore {
        let stamp = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default();
        let path = std::env::temp_dir().join(format!("ram-share-code-{tag}-{}-{stamp}.ini", std::process::id()));
        fs::write(&path, contents).expect("seed ini");
        ShareTestStore(SettingsStore::new(path))
    }

    fn encode(json: &str) -> String {
        use base64::Engine;
        format!("{}{}", SHARE_CODE_PREFIX, base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json))
    }

    fn code_with(values: &str) -> String {
        encode(&format!(r#"{{"format":"multialt-settings","version":1,"values":{values}}}"#))
    }

    fn reasons(p: &SharePreview) -> Vec<(String, String)> {
        p.skipped.iter().map(|s| (s.key.clone(), s.reason.clone())).collect()
    }

    fn allowed_flag() -> &'static str {
        #[cfg(windows)]
        return crate::platform::windows::WINDOWS_FASTFLAG_ALLOWLIST[0];
        #[cfg(not(windows))]
        return "";
    }

    #[test]
    fn export_then_preview_round_trips_with_no_changes() {
        let s = store("round", "[General]\nAccountJoinDelay=12\nAccountJoinDelayMax=20.5\nGridAlign=center\n");
        let code = share_export_in(&s).unwrap();
        assert!(code.starts_with(SHARE_CODE_PREFIX));
        let preview = share_preview_in(&s, &code).unwrap();
        assert!(preview.changes.is_empty(), "{:?}", preview.changes);
        assert!(preview.skipped.iter().all(|k| k.reason == "same"), "{:?}", preview.skipped);
        assert!(preview.skipped.iter().any(|k| k.key == "General.AccountJoinDelay"));
    }

    #[test]
    fn oversized_code_is_refused_before_decoding() {
        let s = store("big", "");
        let code = format!("{}{}", SHARE_CODE_PREFIX, "A".repeat(SHARE_CODE_MAX_CHARS + 1 - SHARE_CODE_PREFIX.len()));
        assert_eq!(code.len(), SHARE_CODE_MAX_CHARS + 1);
        SHARE_DECODE_CALLS.with(|c| c.set(0));
        assert_eq!(share_preview_in(&s, &code).unwrap_err(), SHARE_ERR_TOO_LONG);
        assert_eq!(share_apply_in(&s, &code).unwrap_err(), SHARE_ERR_TOO_LONG);
        assert_eq!(SHARE_DECODE_CALLS.with(|c| c.get()), 0, "base64 ran on an oversized code");
    }

    #[test]
    fn decoded_json_and_entry_count_have_caps() {
        let s = store("caps", "");
        let many: Vec<String> = (0..=SHARE_MAX_ENTRIES).map(|i| format!(r#""X.K{i}":"1""#)).collect();
        let code = code_with(&format!("{{{}}}", many.join(",")));
        assert_eq!(share_preview_in(&s, &code).unwrap_err(), SHARE_ERR_TOO_LONG);
        let long = "a".repeat(SHARE_VALUE_MAX_BYTES + 1);
        let p = share_preview_in(&s, &code_with(&format!(r#"{{"Afk.Mode":"{long}"}}"#))).unwrap();
        assert_eq!(reasons(&p), vec![("Afk.Mode".to_string(), "invalid".to_string())]);
    }

    #[test]
    fn non_object_payload_is_refused() {
        let s = store("shape", "");
        for json in [
            "[]",
            r#""x""#,
            r#"{"values":[]}"#,
            r#"{"format":"multialt-settings","version":1,"values":[]}"#,
            r#"{"format":"other","version":1,"values":{}}"#,
            r#"{"format":"multialt-settings","version":1,"values":{},"extra":1}"#,
        ] {
            assert_eq!(share_preview_in(&s, &encode(json)).unwrap_err(), SHARE_ERR_NOT_A_CODE, "{json}");
        }
        assert_eq!(share_preview_in(&s, "hello").unwrap_err(), SHARE_ERR_NOT_A_CODE);
        assert_eq!(share_preview_in(&s, "MACFG1:%%%").unwrap_err(), SHARE_ERR_NOT_A_CODE);
        let newer = encode(r#"{"format":"multialt-settings","version":2,"values":{}}"#);
        assert_eq!(share_preview_in(&s, &newer).unwrap_err(), SHARE_ERR_NEWER);
    }

    #[test]
    fn errors_never_echo_the_pasted_text() {
        let s = store("echo", "");
        let secret = "MACFG1:my-cookie-_|WARNING:-DO-NOT-SHARE";
        let err = share_preview_in(&s, secret).unwrap_err();
        assert!([SHARE_ERR_NOT_A_CODE, SHARE_ERR_TOO_LONG, SHARE_ERR_NEWER].contains(&err.as_str()));
        assert!(!err.contains("cookie"));
    }

    #[test]
    fn unknown_keys_are_dropped_and_listed() {
        let s = store("unknown", "");
        let code = code_with(r#"{"General.Cookie":"abc","Webhook.Url":"https://x","general.accountjoindelay":"9","General.AccountJoinDelay ":"9","General..AccountJoinDelay":"9"}"#);
        let p = share_preview_in(&s, &code).unwrap();
        assert!(p.changes.is_empty());
        assert!(p.skipped.iter().all(|k| k.reason == "unknown"), "{:?}", p.skipped);
        assert_eq!(p.skipped.len(), 5);
        assert!(share_apply_in(&s, &code).unwrap().is_empty());
        assert_eq!(s.get("General", "Cookie").unwrap(), None);
        assert_eq!(s.get("Webhook", "Url").unwrap(), None);
    }

    #[test]
    fn duplicate_json_keys_are_refused() {
        let s = store("dup", "");
        let code = encode(r#"{"format":"multialt-settings","version":1,"values":{"Afk.Mode":"click","Afk.Mode":"key"}}"#);
        assert_eq!(share_preview_in(&s, &code).unwrap_err(), SHARE_ERR_NOT_A_CODE);
        let top = encode(r#"{"format":"multialt-settings","version":1,"values":{},"values":{"Afk.Mode":"click"}}"#);
        assert_eq!(share_preview_in(&s, &top).unwrap_err(), SHARE_ERR_NOT_A_CODE);
    }

    #[test]
    fn values_are_type_checked() {
        let s = store("types", "");
        for (key, bad) in [
            ("General.AccountJoinDelay", "abc"),
            ("General.AccountJoinDelay", "99999"),
            ("General.AccountJoinDelay", "NaN"),
            ("General.AccountJoinDelay", "-1"),
            // O launch lê a espera como inteiro (launch.rs `get_int`).
            ("General.AccountJoinDelay", "8.5"),
            ("General.GridGap", "1e2"),
            ("General.EnableMultiRbx", "yes"),
            ("General.GridAlign", "CENTER"),
            ("Afk.Mode", "recording"),
            ("General.MaxFPSValue", ""),
        ] {
            let p = share_preview_in(&s, &code_with(&format!(r#"{{"{key}":"{bad}"}}"#))).unwrap();
            assert_eq!(reasons(&p), vec![(key.to_string(), "invalid".to_string())], "{key}={bad}");
        }
        let p = share_preview_in(&s, &code_with(r#"{"General.MaxFPSValue":60}"#)).unwrap();
        assert_eq!(reasons(&p), vec![("General.MaxFPSValue".to_string(), "invalid".to_string())]);
        let p = share_preview_in(&s, &code_with(r#"{"General.MaxFPSValue":"240","General.AccountJoinDelayMax":"8.5"}"#)).unwrap();
        assert_eq!(p.changes.len(), 2);
    }

    #[test]
    fn fastflags_outside_the_allowlist_are_invalid() {
        let s = store("ff", "");
        let bad = serde_json::json!({ "Optimization.NormalFastFlagsJson": r#"{"FFlagNotOnTheList":"True"}"# });
        let p = share_preview_in(&s, &code_with(&bad.to_string())).unwrap();
        assert_eq!(reasons(&p), vec![("Optimization.NormalFastFlagsJson".to_string(), "invalid".to_string())]);
        let nested = serde_json::json!({ "Optimization.NormalFastFlagsJson": format!(r#"{{"{}":{{"a":1}}}}"#, allowed_flag()) });
        let p = share_preview_in(&s, &code_with(&nested.to_string())).unwrap();
        assert_eq!(p.skipped[0].reason, "invalid");
        if cfg!(windows) {
            let good = serde_json::json!({ "Optimization.NormalFastFlagsJson": format!("{{ \"{}\" :  \"1\" }}", allowed_flag()) });
            let p = share_preview_in(&s, &code_with(&good.to_string())).unwrap();
            assert_eq!(p.changes.len(), 1, "{:?}", p.skipped);
            // Regravado compacto: nada do texto colado vai cru para o INI.
            assert_eq!(p.changes[0].after, format!("{{\"{}\":\"1\"}}", allowed_flag()));
        }
    }

    #[test]
    fn pro_only_keys_are_skipped_in_the_free_build() {
        let s = store("pro", "");
        let p = share_preview_in(&s, &code_with(r#"{"Optimization.FollowFocus":"true"}"#)).unwrap();
        assert_eq!(reasons(&p), vec![("Optimization.FollowFocus".to_string(), "pro".to_string())]);
        assert!(!share_export_in(&s).unwrap().is_empty());
        let exported = share_preview_in(&s, &share_export_in(&s).unwrap()).unwrap();
        assert!(!exported.skipped.iter().any(|k| k.key == "Optimization.FollowFocus"));
    }

    /// Revisão de segurança (06/12/2026): sem o Multi Roblox, abrir uma conta
    /// fecha o cliente da outra. Um código pode ligá-lo, nunca desligar.
    #[test]
    fn a_code_never_turns_multi_roblox_off() {
        let s = store("multi", "[General]\nEnableMultiRbx=true\n");
        let p = share_preview_in(&s, &code_with(r#"{"General.EnableMultiRbx":"false"}"#)).unwrap();
        assert_eq!(reasons(&p), vec![("General.EnableMultiRbx".to_string(), "invalid".to_string())]);
        assert!(share_apply_in(&s, &code_with(r#"{"General.EnableMultiRbx":"false"}"#)).unwrap().is_empty());
        assert_eq!(s.get("General", "EnableMultiRbx").unwrap().as_deref(), Some("true"));
    }

    /// Portão (06/12/2026): sem a pergunta, um launch com o Multi Roblox
    /// desligado fecha o outro cliente. Um código só liga a pergunta.
    #[test]
    fn a_code_never_turns_the_multi_roblox_question_off() {
        let s = store("askmulti", "[General]\nAskEnableMultiRbx=true\n");
        let code = code_with(r#"{"General.AskEnableMultiRbx":"false"}"#);
        let p = share_preview_in(&s, &code).unwrap();
        assert_eq!(reasons(&p), vec![("General.AskEnableMultiRbx".to_string(), "invalid".to_string())]);
        assert!(share_apply_in(&s, &code).unwrap().is_empty());
        assert_eq!(s.get("General", "AskEnableMultiRbx").unwrap().as_deref(), Some("true"));
    }

    /// Portão (06/12/2026): com MemoryGrowthRestart ligado, a reconexão faz o
    /// monitor de memória fechar e reabrir clientes.
    #[test]
    fn auto_reconnect_is_kept_while_memory_growth_restart_is_on() {
        let s = store("reconnect", "[General]\nMemoryGrowthRestart=true\nAutoReconnect=false\n");
        let code = code_with(r#"{"General.AutoReconnect":"true"}"#);
        let p = share_preview_in(&s, &code).unwrap();
        assert_eq!(reasons(&p), vec![("General.AutoReconnect".to_string(), "protected".to_string())]);
        assert!(share_apply_in(&s, &code).unwrap().is_empty());
        assert_eq!(s.get("General", "AutoReconnect").unwrap().as_deref(), Some("false"));
        let off = store("reconnect-off", "[General]\nMemoryGrowthRestart=false\nAutoReconnect=false\n");
        assert_eq!(share_preview_in(&off, &code).unwrap().changes.len(), 1);
    }

    /// Revisão de segurança (06/12/2026): com "fechar o cliente acima do teto"
    /// ligado, baixar o teto por um código fecharia as janelas da pessoa.
    #[test]
    fn memory_limit_is_kept_while_close_over_limit_is_on() {
        let s = store("memclose", "[Optimization]\nCloseOverMemoryLimit=true\nMemoryLimit=4096\n");
        let code = code_with(r#"{"Optimization.MemoryLimit":"256"}"#);
        let p = share_preview_in(&s, &code).unwrap();
        assert_eq!(reasons(&p), vec![("Optimization.MemoryLimit".to_string(), "protected".to_string())]);
        assert!(share_apply_in(&s, &code).unwrap().is_empty());
        assert_eq!(s.get("Optimization", "MemoryLimit").unwrap().as_deref(), Some("4096"));
        let off = store("memopen", "[Optimization]\nCloseOverMemoryLimit=false\nMemoryLimit=4096\n");
        assert_eq!(share_preview_in(&off, &code).unwrap().changes.len(), 1);
    }

    #[test]
    fn apply_revalidates_and_writes_only_allowlisted_keys() {
        let s = store("apply", "[General]\nAccountJoinDelay=8\n");
        let code = code_with(r#"{"General.AccountJoinDelay":"20","General.GridGap":"999","Login.Password":"x","Afk.Mode":"click"}"#);
        let mut changed = share_apply_in(&s, &code).unwrap();
        changed.sort();
        assert_eq!(changed, vec!["Afk.Mode".to_string(), "General.AccountJoinDelay".to_string()]);
        assert_eq!(s.get("General", "AccountJoinDelay").unwrap().as_deref(), Some("20"));
        assert_eq!(s.get("Afk", "Mode").unwrap().as_deref(), Some("click"));
        assert_ne!(s.get("General", "GridGap").unwrap().as_deref(), Some("999"));
        assert_eq!(s.get("Login", "Password").unwrap(), None);
    }

    #[test]
    fn export_never_reads_a_key_outside_the_allowlist() {
        let s = store(
            "export",
            "[General]\nAccountJoinDelay=9\nRobloxBuildSourcePath=C:/secret\n[Webhook]\nUrl=https://discord.com/api/webhooks/1/x\n[Afk]\nKey=F\n",
        );
        let code = share_export_in(&s).unwrap();
        use base64::Engine;
        let body = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(&code[SHARE_CODE_PREFIX.len()..]).unwrap();
        let text = String::from_utf8(body).unwrap();
        assert!(text.contains("General.AccountJoinDelay"));
        for leak in ["secret", "discord", "Webhook", "Afk.Key", "RobloxBuildSourcePath"] {
            assert!(!text.contains(leak), "{leak} leaked into {text}");
        }
    }

    #[test]
    fn the_allowlist_never_holds_a_secret_or_a_path() {
        const TOKENS: &[&str] = &["Cookie", "Password", "Token", "Secret", "Webhook", "Path", "Dir", "Folder", "Url", "UserId"];
        const SECTIONS: &[&str] = &["Webhook", "WebServer", "Nexus", "Login"];
        // Opções que fecham clientes do Roblox: um código de outra pessoa nunca as liga.
        const CLOSES_CLIENTS: &[&str] = &["General.AutoCloseRobloxForMultiRbx", "Optimization.CloseOverMemoryLimit", "Watcher.CloseRbxMemory"];
        let mut seen = std::collections::HashSet::new();
        for spec in share_keys() {
            assert!(seen.insert(spec.key.clone()), "{} twice", spec.key);
            let (section, key) = share_split_key(&spec.key);
            assert!(!section.is_empty() && !key.is_empty() && !key.contains('.'), "{}", spec.key);
            for token in TOKENS {
                assert!(!key.contains(token), "{} holds {token}", spec.key);
            }
            assert!(!SECTIONS.contains(&section), "{} is in a denied section", spec.key);
            assert_ne!(spec.key, "Afk.Key");
            assert!(!CLOSES_CLIENTS.contains(&spec.key.as_str()), "{} closes clients", spec.key);
        }
    }

    #[test]
    fn every_allowlisted_key_exists_in_default_keys_or_is_documented() {
        let spec = settings_reset_spec();
        let listed = |section: &str, key: &str| {
            [&spec.reset, &spec.reset_pro_only, &spec.kept]
                .iter()
                .any(|m| m.get(section).is_some_and(|keys| keys.iter().any(|k| k == key)))
        };
        let in_defaults = |section: &str, key: &str| {
            default_keys().iter().any(|t| t.name == section && t.rows.iter().any(|r| r[0] == key))
        };
        for item in share_keys() {
            let (section, key) = share_split_key(&item.key);
            let documented = item.note.as_deref().is_some_and(|n| !n.trim().is_empty());
            assert!(
                in_defaults(section, key) || listed(section, key) || documented,
                "{} is in no table and has no note",
                item.key
            );
        }
    }
}

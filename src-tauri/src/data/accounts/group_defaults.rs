// Padrões por grupo (05/12/2026, grátis nas duas edições): um grupo de contas
// guarda valores padrão para FPS, qualidade, FastFlags, teto de memória, CPU e
// reconexão. Cada conta usa o valor dela; sem valor próprio, o do grupo; sem
// os dois, o global de Settings. Ver docs/features/group-defaults.md e
// docs/superpowers/specs/2026-12-05-group-defaults-design.md.
//
// Onde mora: `General.GroupDefaults` do INI, um JSON
// `{"<grupo>": {"<campo da conta>": "<valor>"}}` com o **nome** do grupo como
// chave (o mesmo desenho de `General.GroupColors`). As chaves de dentro são os
// mesmos nomes dos campos da conta (`Account.fields`), então quem lê o valor
// resolvido continua lendo `ClientOverrideMaxFPS`, `MemoryLimit`... sem saber
// que o grupo existe.
//
// Regras:
// - Nada aqui grava conta nem toca credencial: o resultado é um mapa novo.
// - JSON estragado vale como "nenhum padrão" (regra nº 1: nunca trava um
//   launch) e devolve um aviso para o log do launch.
// - Valor que o leitor da conta não aceitaria não conta como valor: cai para o
//   próximo nível (conta → grupo → global).

/// Chave do INI (seção `General`).
pub const GROUP_DEFAULTS_KEY: &str = "GroupDefaults";

/// O interruptor das exceções de launch da conta (o mesmo de launch_shared.rs,
/// que só existe na build PRO hoje).
const GD_OVERRIDES_ENABLED: &str = "ClientOverridesEnabled";
const GD_MAX_FPS: &str = "ClientOverrideMaxFPS";
const GD_GRAPHICS: &str = "ClientOverrideGraphics";
const GD_FAST_FLAGS_MODE: &str = "ClientOverrideFastFlagsMode";
const GD_FAST_FLAGS: &str = "ClientOverrideFastFlags";
const GD_MEMORY_LIMIT: &str = "MemoryLimit";
const GD_CPU_PRIORITY: &str = "CpuPriority";
const GD_CPU_CAP: &str = "CpuCapCores";
const GD_AUTO_RECONNECT: &str = "AutoReconnect";

/// Os campos que um grupo pode ter como padrão. Qualquer outra chave do JSON é
/// ignorada (não deixa o INI mexer em versão do Roblox, senha, cookie...).
pub const GROUP_DEFAULT_FIELDS: [&str; 8] = [
    GD_MAX_FPS,
    GD_GRAPHICS,
    GD_FAST_FLAGS_MODE,
    GD_FAST_FLAGS,
    GD_MEMORY_LIMIT,
    GD_CPU_PRIORITY,
    GD_CPU_CAP,
    GD_AUTO_RECONNECT,
];

/// Os padrões de todos os grupos, já filtrados.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GroupDefaults {
    groups: std::collections::BTreeMap<String, HashMap<String, String>>,
}

/// O nome com que um grupo é guardado: aparado, e vazio/`Default` viram
/// `Default` (o grupo implícito).
pub fn group_defaults_key(group: &str) -> String {
    if is_default_group_name(group) {
        "Default".to_string()
    } else {
        group.trim().to_string()
    }
}

impl GroupDefaults {
    /// Lê o JSON do INI. Vazio = sem padrões. Estragado = sem padrões e um
    /// aviso (o texto vai para o log do launch).
    pub fn parse(raw: &str) -> (Self, Option<String>) {
        let raw = raw.trim();
        if raw.is_empty() {
            return (Self::default(), None);
        }
        let parsed: serde_json::Value = match serde_json::from_str(raw) {
            Ok(value) => value,
            Err(_) => {
                return (
                    Self::default(),
                    Some("Group defaults are unreadable; using the global settings".to_string()),
                )
            }
        };
        let Some(map) = parsed.as_object() else {
            return (
                Self::default(),
                Some("Group defaults are unreadable; using the global settings".to_string()),
            );
        };
        let mut groups = std::collections::BTreeMap::new();
        for (group, values) in map {
            let Some(values) = values.as_object() else { continue };
            let mut kept = HashMap::new();
            for key in GROUP_DEFAULT_FIELDS {
                if let Some(value) = values.get(key).and_then(|v| v.as_str()) {
                    let value = value.trim();
                    if !value.is_empty() {
                        kept.insert(key.to_string(), value.to_string());
                    }
                }
            }
            if !kept.is_empty() {
                groups.insert(group_defaults_key(group), kept);
            }
        }
        (Self { groups }, None)
    }

    /// Os padrões gravados agora, em silêncio: os laços de memória, CPU e
    /// reconexão chamam isto a cada 1–2 s, e um aviso aqui encheria o stderr.
    /// Só o launch avisa (`load_with_warning`, no log dele).
    pub fn load(settings: &crate::data::settings::SettingsStore) -> Self {
        Self::load_with_warning(settings).0
    }

    pub fn load_with_warning(settings: &crate::data::settings::SettingsStore) -> (Self, Option<String>) {
        Self::parse(&settings.get_string("General", GROUP_DEFAULTS_KEY))
    }

    /// Os padrões de um grupo (vazio se não tiver).
    pub fn for_group(&self, group: &str) -> Option<&HashMap<String, String>> {
        self.groups.get(&group_defaults_key(group))
    }

    /// Os campos da conta com os padrões do grupo dela por baixo — o que os
    /// leitores (launch, Auto Rejoin, teto de memória, CPU, reconexão) usam no
    /// lugar de `account.fields`.
    pub fn resolve(&self, account: &Account) -> HashMap<String, String> {
        self.resolve_fields(&account.group, &account.fields)
    }

    pub fn resolve_fields(&self, group: &str, fields: &HashMap<String, String>) -> HashMap<String, String> {
        let empty = HashMap::new();
        let defaults = self.for_group(group).unwrap_or(&empty);
        resolve_group_fields(fields, defaults)
    }
}

/// Os campos da conta (`fields`) por cima dos padrões do grupo (`defaults`).
/// Pura: é o coração da regra e o que os testes conferem.
pub fn resolve_group_fields(
    fields: &HashMap<String, String>,
    defaults: &HashMap<String, String>,
) -> HashMap<String, String> {
    let mut out = fields.clone();
    if defaults.is_empty() {
        return out;
    }

    // Exceções de launch: as da conta só valem com o interruptor dela ligado.
    // Desligado, os campos dela ficam guardados no arquivo mas não são "valor
    // próprio" — o grupo vale por cima.
    let own_client = gd_field(fields, GD_OVERRIDES_ENABLED)
        .is_some_and(|v| v.eq_ignore_ascii_case("true") || v == "1");
    // Todos os `ClientOverride*` dela saem do mapa (tela cheia, tamanho,
    // volume...): se o grupo ligar o interruptor abaixo, nenhum campo que a
    // conta deixou desligado pode voltar a valer junto.
    if !own_client {
        out.retain(|key, _| key == GD_OVERRIDES_ENABLED || !key.starts_with("ClientOverride"));
    }
    let mut client_from_group = false;
    for key in [GD_MAX_FPS, GD_GRAPHICS] {
        let own_ok = own_client && gd_value_is_set(key, fields);
        if !own_ok {
            out.remove(key);
            if let Some(value) = defaults.get(key).filter(|_| gd_value_is_set(key, defaults)) {
                out.insert(key.to_string(), value.clone());
                client_from_group = true;
            }
        }
    }
    // FastFlags: modo e JSON andam juntos (o modo `custom` da conta com o
    // JSON do grupo seria uma mistura que ninguém escreveu).
    let own_flags = own_client && gd_fast_flags_set(fields);
    if !own_flags {
        out.remove(GD_FAST_FLAGS_MODE);
        out.remove(GD_FAST_FLAGS);
        if gd_fast_flags_set(defaults) {
            for key in [GD_FAST_FLAGS_MODE, GD_FAST_FLAGS] {
                if let Some(value) = defaults.get(key) {
                    out.insert(key.to_string(), value.clone());
                }
            }
            client_from_group = true;
        }
    }
    if client_from_group {
        out.insert(GD_OVERRIDES_ENABLED.to_string(), "true".to_string());
    }

    // Teto de memória e reconexão: um campo cada.
    for key in [GD_MEMORY_LIMIT, GD_AUTO_RECONNECT] {
        if !gd_value_is_set(key, fields) {
            out.remove(key);
            if let Some(value) = defaults.get(key).filter(|_| gd_value_is_set(key, defaults)) {
                out.insert(key.to_string(), value.clone());
            }
        }
    }

    // CPU: prioridade e teto andam juntos (no Job são exclusivos). A conta com
    // qualquer um dos dois fica com o par dela.
    let own_cpu = gd_value_is_set(GD_CPU_PRIORITY, fields) || gd_value_is_set(GD_CPU_CAP, fields);
    if !own_cpu {
        out.remove(GD_CPU_PRIORITY);
        out.remove(GD_CPU_CAP);
        for key in [GD_CPU_PRIORITY, GD_CPU_CAP] {
            if let Some(value) = defaults.get(key).filter(|_| gd_value_is_set(key, defaults)) {
                out.insert(key.to_string(), value.clone());
            }
        }
    }
    out
}

fn gd_field<'a>(fields: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    fields.get(key).map(|v| v.trim()).filter(|v| !v.is_empty())
}

/// O leitor daquele campo aceitaria este valor? (Os mesmos parsers de
/// launch_shared.rs, memory_ceiling.rs, cpu_control.rs e reconnect.rs.)
fn gd_value_is_set(key: &str, fields: &HashMap<String, String>) -> bool {
    let Some(raw) = gd_field(fields, key) else { return false };
    match key {
        GD_MAX_FPS => raw.parse::<u32>().is_ok_and(|v| v > 0),
        GD_GRAPHICS => {
            raw.eq_ignore_ascii_case("auto")
                || raw.eq_ignore_ascii_case("automatic")
                || raw.parse::<u32>().is_ok_and(|lvl| (1..=10).contains(&lvl))
        }
        GD_MEMORY_LIMIT => raw.eq_ignore_ascii_case("off") || raw.parse::<u64>().is_ok(),
        GD_AUTO_RECONNECT => raw == "true" || raw == "false",
        GD_CPU_PRIORITY => matches!(raw.to_ascii_lowercase().as_str(), "high" | "normal" | "low"),
        GD_CPU_CAP => raw
            .replace(',', ".")
            .parse::<f64>()
            .is_ok_and(|cores| cores.is_finite() && cores > 0.0),
        _ => false,
    }
}

/// O par das FastFlags conta como valor: `off`, ou `custom` com um objeto
/// JSON não vazio (o mesmo que `account_fast_flags` aceita).
fn gd_fast_flags_set(fields: &HashMap<String, String>) -> bool {
    match gd_field(fields, GD_FAST_FLAGS_MODE).map(str::to_ascii_lowercase).as_deref() {
        Some("off") => true,
        Some("custom") => gd_field(fields, GD_FAST_FLAGS)
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
            .is_some_and(|v| v.as_object().is_some_and(|m| !m.is_empty())),
        _ => false,
    }
}

/// `General.GroupDefaults` depois de renomear `from` para `to`: os padrões vão
/// com o grupo. Se `to` já tem padrões (junção de grupos), os do destino
/// ficam. `None` quando não há o que mudar.
pub fn rename_group_in_defaults(raw: &str, from: &str, to: &str) -> Option<String> {
    let mut map: serde_json::Map<String, serde_json::Value> = serde_json::from_str(raw).ok()?;
    let from_key = map
        .keys()
        .find(|k| group_defaults_key(k) == group_defaults_key(from))
        .cloned()?;
    let values = map.remove(&from_key)?;
    let to_key = group_defaults_key(to);
    let exists = map.keys().any(|k| group_defaults_key(k) == to_key);
    if !exists {
        map.insert(to_key, values);
    }
    serde_json::to_string(&map).ok()
}

/// Os campos resolvidos de uma conta, lendo os padrões do INI agora. Atalho
/// para os leitores que já têm a conta e as settings na mão.
pub fn effective_account_fields(
    account: &Account,
    settings: &crate::data::settings::SettingsStore,
) -> HashMap<String, String> {
    GroupDefaults::load(settings).resolve(account)
}

#[cfg(test)]
mod group_defaults_tests {
    use super::*;

    fn map(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn an_account_without_values_takes_every_group_default() {
        let defaults = map(&[
            (GD_MAX_FPS, "60"),
            (GD_GRAPHICS, "3"),
            (GD_MEMORY_LIMIT, "2048"),
            (GD_AUTO_RECONNECT, "true"),
            (GD_CPU_PRIORITY, "low"),
        ]);
        let out = resolve_group_fields(&map(&[("Note", "x")]), &defaults);
        assert_eq!(out.get(GD_MAX_FPS).map(String::as_str), Some("60"));
        assert_eq!(out.get(GD_GRAPHICS).map(String::as_str), Some("3"));
        assert_eq!(out.get(GD_OVERRIDES_ENABLED).map(String::as_str), Some("true"));
        assert_eq!(out.get(GD_MEMORY_LIMIT).map(String::as_str), Some("2048"));
        assert_eq!(out.get(GD_AUTO_RECONNECT).map(String::as_str), Some("true"));
        assert_eq!(out.get(GD_CPU_PRIORITY).map(String::as_str), Some("low"));
        assert_eq!(out.get("Note").map(String::as_str), Some("x"));
    }

    #[test]
    fn the_accounts_own_value_beats_the_group() {
        let fields = map(&[
            (GD_OVERRIDES_ENABLED, "true"),
            (GD_MAX_FPS, "144"),
            (GD_MEMORY_LIMIT, "0"),
            (GD_AUTO_RECONNECT, "false"),
        ]);
        let defaults = map(&[
            (GD_MAX_FPS, "60"),
            (GD_GRAPHICS, "2"),
            (GD_MEMORY_LIMIT, "2048"),
            (GD_AUTO_RECONNECT, "true"),
        ]);
        let out = resolve_group_fields(&fields, &defaults);
        assert_eq!(out.get(GD_MAX_FPS).map(String::as_str), Some("144"));
        // O que a conta não tem vem do grupo, mesmo com exceções ligadas.
        assert_eq!(out.get(GD_GRAPHICS).map(String::as_str), Some("2"));
        assert_eq!(out.get(GD_MEMORY_LIMIT).map(String::as_str), Some("0"));
        assert_eq!(out.get(GD_AUTO_RECONNECT).map(String::as_str), Some("false"));
    }

    #[test]
    fn launch_exceptions_switched_off_are_not_own_values() {
        let fields = map(&[(GD_OVERRIDES_ENABLED, "false"), (GD_MAX_FPS, "144")]);
        let out = resolve_group_fields(&fields, &map(&[(GD_MAX_FPS, "60")]));
        assert_eq!(out.get(GD_MAX_FPS).map(String::as_str), Some("60"));
        assert_eq!(out.get(GD_OVERRIDES_ENABLED).map(String::as_str), Some("true"));
        // Sem padrão de cliente no grupo, o interruptor da conta fica como estava.
        let out = resolve_group_fields(&fields, &map(&[(GD_MEMORY_LIMIT, "2048")]));
        assert_eq!(out.get(GD_OVERRIDES_ENABLED).map(String::as_str), Some("false"));
    }

    #[test]
    fn switched_off_screen_fields_stay_off_when_the_group_turns_exceptions_on() {
        let fields = map(&[
            (GD_OVERRIDES_ENABLED, "false"),
            ("ClientOverrideFullscreen", "true"),
            ("ClientOverrideWindowWidth", "800"),
            ("ClientOverrideWindowHeight", "600"),
            ("ClientOverrideVolume", "0.2"),
        ]);
        let out = resolve_group_fields(&fields, &map(&[(GD_MAX_FPS, "60")]));
        assert_eq!(out.get(GD_OVERRIDES_ENABLED).map(String::as_str), Some("true"));
        for key in ["ClientOverrideFullscreen", "ClientOverrideWindowWidth", "ClientOverrideWindowHeight", "ClientOverrideVolume"] {
            assert!(!out.contains_key(key), "{key} came back on");
        }
    }

    #[test]
    fn no_group_defaults_leaves_the_fields_untouched() {
        let fields = map(&[(GD_OVERRIDES_ENABLED, "false"), (GD_MAX_FPS, "144"), ("Note", "n")]);
        assert_eq!(resolve_group_fields(&fields, &HashMap::new()), fields);
    }

    #[test]
    fn junk_values_fall_through_to_the_next_level() {
        // Conta com texto ilegível: vale o grupo.
        let fields = map(&[(GD_AUTO_RECONNECT, "maybe"), (GD_MEMORY_LIMIT, "lots")]);
        let out = resolve_group_fields(&fields, &map(&[(GD_AUTO_RECONNECT, "true"), (GD_MEMORY_LIMIT, "1024")]));
        assert_eq!(out.get(GD_AUTO_RECONNECT).map(String::as_str), Some("true"));
        assert_eq!(out.get(GD_MEMORY_LIMIT).map(String::as_str), Some("1024"));
        // Grupo com texto ilegível: vale o global (o campo some).
        let out = resolve_group_fields(&HashMap::new(), &map(&[(GD_MAX_FPS, "fast"), (GD_GRAPHICS, "11")]));
        assert!(!out.contains_key(GD_MAX_FPS));
        assert!(!out.contains_key(GD_GRAPHICS));
        assert!(!out.contains_key(GD_OVERRIDES_ENABLED));
    }

    #[test]
    fn fast_flags_mode_and_json_come_from_the_same_place() {
        let fields = map(&[(GD_OVERRIDES_ENABLED, "true"), (GD_FAST_FLAGS_MODE, "custom")]);
        let defaults = map(&[(GD_FAST_FLAGS_MODE, "custom"), (GD_FAST_FLAGS, r#"{"FFlagA":true}"#)]);
        let out = resolve_group_fields(&fields, &defaults);
        assert_eq!(out.get(GD_FAST_FLAGS).map(String::as_str), Some(r#"{"FFlagA":true}"#));
        let own = map(&[
            (GD_OVERRIDES_ENABLED, "true"),
            (GD_FAST_FLAGS_MODE, "off"),
            (GD_FAST_FLAGS, r#"{"FFlagB":1}"#),
        ]);
        let out = resolve_group_fields(&own, &defaults);
        assert_eq!(out.get(GD_FAST_FLAGS_MODE).map(String::as_str), Some("off"));
        assert_eq!(out.get(GD_FAST_FLAGS).map(String::as_str), Some(r#"{"FFlagB":1}"#));
    }

    #[test]
    fn cpu_priority_and_cap_come_as_a_pair() {
        let defaults = map(&[(GD_CPU_CAP, "0.5"), (GD_CPU_PRIORITY, "low")]);
        let out = resolve_group_fields(&map(&[(GD_CPU_PRIORITY, "high")]), &defaults);
        assert_eq!(out.get(GD_CPU_PRIORITY).map(String::as_str), Some("high"));
        assert!(!out.contains_key(GD_CPU_CAP), "the group's cap must not join the account's priority");
        let out = resolve_group_fields(&HashMap::new(), &defaults);
        assert_eq!(out.get(GD_CPU_CAP).map(String::as_str), Some("0.5"));
        assert_eq!(out.get(GD_CPU_PRIORITY).map(String::as_str), Some("low"));
    }

    #[test]
    fn parse_keeps_only_known_fields_and_normalizes_the_default_group() {
        let raw = r#"{"Farm":{"ClientOverrideMaxFPS":" 30 ","RobloxVersion":"x","Password":"p"},"":{"MemoryLimit":"1024"},"Empty":{}}"#;
        let (defaults, warning) = GroupDefaults::parse(raw);
        assert!(warning.is_none());
        let farm = defaults.for_group("Farm").unwrap();
        assert_eq!(farm.get(GD_MAX_FPS).map(String::as_str), Some("30"));
        assert_eq!(farm.len(), 1);
        assert_eq!(defaults.for_group("Default").unwrap().get(GD_MEMORY_LIMIT).map(String::as_str), Some("1024"));
        assert_eq!(defaults.for_group("").unwrap().get(GD_MEMORY_LIMIT).map(String::as_str), Some("1024"));
        assert!(defaults.for_group("Empty").is_none());
    }

    #[test]
    fn broken_json_means_no_defaults_and_a_warning() {
        for raw in ["{not json", "[1,2]", "\"text\""] {
            let (defaults, warning) = GroupDefaults::parse(raw);
            assert_eq!(defaults, GroupDefaults::default(), "{raw}");
            assert!(warning.is_some(), "{raw}");
        }
        assert_eq!(GroupDefaults::parse("  "), (GroupDefaults::default(), None));
    }

    #[test]
    fn an_account_moved_to_another_group_follows_the_new_group() {
        let (defaults, _) = GroupDefaults::parse(r#"{"A":{"MemoryLimit":"1024"},"B":{"MemoryLimit":"4096"}}"#);
        let mut account = Account::new("c".into(), "u".into(), 1);
        account.group = "A".into();
        assert_eq!(defaults.resolve(&account).get(GD_MEMORY_LIMIT).map(String::as_str), Some("1024"));
        account.group = "B".into();
        assert_eq!(defaults.resolve(&account).get(GD_MEMORY_LIMIT).map(String::as_str), Some("4096"));
        account.group = "Gone".into();
        assert!(!defaults.resolve(&account).contains_key(GD_MEMORY_LIMIT));
    }

    #[test]
    fn resolving_never_touches_credentials() {
        let (defaults, _) = GroupDefaults::parse(r#"{"A":{"ClientOverrideMaxFPS":"60"}}"#);
        let mut account = Account::new("cookie-value".into(), "u".into(), 1);
        account.group = "A".into();
        let before = serde_json::to_string(&account).unwrap();
        let out = defaults.resolve(&account);
        assert_eq!(serde_json::to_string(&account).unwrap(), before);
        // O mapa resolvido só tem campos; nada de cookie.
        assert!(out.values().all(|v| v != "cookie-value"));
    }

    #[test]
    fn renaming_a_group_moves_its_defaults_and_a_merge_keeps_the_destination() {
        let raw = r#"{"A":{"MemoryLimit":"1024"},"B":{"MemoryLimit":"4096"}}"#;
        let next = rename_group_in_defaults(raw, "A", "C").unwrap();
        let (d, _) = GroupDefaults::parse(&next);
        assert_eq!(d.for_group("C").unwrap().get(GD_MEMORY_LIMIT).map(String::as_str), Some("1024"));
        assert!(d.for_group("A").is_none());
        let merged = rename_group_in_defaults(raw, "A", "B").unwrap();
        let (d, _) = GroupDefaults::parse(&merged);
        assert_eq!(d.for_group("B").unwrap().get(GD_MEMORY_LIMIT).map(String::as_str), Some("4096"));
        assert!(d.for_group("A").is_none());
        assert_eq!(rename_group_in_defaults(raw, "Z", "Y"), None);
        assert_eq!(rename_group_in_defaults("", "A", "Y"), None);
    }

    #[test]
    fn group_defaults_survive_the_ini_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "ram-group-defaults-{}",
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("RAMSettings.ini");
        let flags = "{\"FFlagA\": \"x;y#z=w\",\n \"Quote\": \"\\\"q\\\"\"}";
        let value = serde_json::json!({
            "Farm; #1 = x": {
                "ClientOverrideFastFlagsMode": "custom",
                "ClientOverrideFastFlags": flags,
            }
        })
        .to_string();
        {
            let settings = crate::data::settings::SettingsStore::new(path.clone());
            settings.set("General", GROUP_DEFAULTS_KEY, &value).unwrap();
        }
        let settings = crate::data::settings::SettingsStore::new(path);
        let (defaults, warning) = GroupDefaults::load_with_warning(&settings);
        assert!(warning.is_none());
        let farm = defaults.for_group("Farm; #1 = x").expect("group survives");
        assert_eq!(farm.get(GD_FAST_FLAGS).map(String::as_str), Some(flags));
        let _ = std::fs::remove_dir_all(dir);
    }
}

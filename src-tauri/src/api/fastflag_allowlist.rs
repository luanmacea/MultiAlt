//! A lista de FastFlags que o cliente do Roblox aceita do `ClientAppSettings.json`,
//! lida do próprio Roblox (ideia 62 de `docs/ideias-de-outros-gerenciadores.md`).
//!
//! Desde 29/09/2025 o cliente só aplica as FastFlags locais de uma allowlist
//! ("Allowlist for local client configuration via Fast Flags", DevForum). A
//! lista oficial mora na configuração pública do cliente:
//! `clientsettingscdn.roblox.com/v2/settings/application/PCDesktopClient`, campo
//! `applicationSettings.DFStringAllowedPublicFlags` — um base64 de
//! `{"Signature": "...", "Allowed": ["DFFlag...", ...]}`. Conferido em
//! 14/11/2026: 18 nomes, os mesmos da lista fixa `WINDOWS_FASTFLAG_ALLOWLIST`.
//!
//! Ordem de confiança: a lista que acabou de vir do Roblox; senão a última que
//! veio dele (cache em disco, `FastFlagAllowlist.json`, mesmo velho); senão a
//! lista fixa do app. Resposta quebrada, vazia ou com um nome que não tem cara
//! de FastFlag é descartada inteira — nunca uma lista "meio lida".
//!
//! Nada aqui roda no caminho do launch: a consulta é em segundo plano (boot e
//! uma vez por dia) e o launch só lê o que já está na memória.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::Duration;

/// O campo da configuração do cliente que traz a lista.
pub const ALLOWLIST_SETTING: &str = "DFStringAllowedPublicFlags";

/// Rota da configuração pública do cliente de PC (no host `clientsettingscdn`).
const SETTINGS_ROUTE: &str = "/v2/settings/application/PCDesktopClient";

/// Teto do corpo. A resposta inteira tinha ~1,5 MB em 14/11/2026; 16 MB é
/// folga de 10x, e corta um servidor que mande lixo sem fim.
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

/// Mais nomes que isso não é a allowlist (ela tem 18).
const MAX_FLAGS: usize = 2000;

/// Nome de FastFlag mais comprido que isso não é nome de FastFlag.
const MAX_FLAG_NAME: usize = 200;

/// A lista em cache vale um dia; depois o app tenta de novo (e, se a consulta
/// falhar, continua com ela).
pub const CACHE_MAX_AGE_SECS: u64 = 24 * 60 * 60;

/// Teto da consulta. É segundo plano, nada espera por ela.
const FETCH_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const FETCH_TOTAL_TIMEOUT: Duration = Duration::from_secs(30);

/// Os prefixos de tipo de FastFlag (F = fast, DF = dynamic, SF = synchronized).
const FLAG_PREFIXES: &[&str] = &[
    "FFlag", "DFFlag", "SFFlag", "FInt", "DFInt", "SFInt", "FString", "DFString", "SFString",
    "FLog", "DFLog", "SFLog",
];

/// De onde veio a lista em uso.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AllowlistSource {
    /// Consultada agora há pouco no Roblox.
    Roblox,
    /// A última que veio do Roblox, guardada em disco.
    Cache,
    /// A lista fixa do app (nunca houve resposta do Roblox nesta máquina).
    Builtin,
}

/// O arquivo de cache (`FastFlagAllowlist.json`, na pasta de dados).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedAllowlist {
    /// Segundos desde 1970 (UTC) em que a lista veio do Roblox.
    pub fetched_at: u64,
    pub flags: Vec<String>,
}

/// O que a tela recebe (`get_fastflag_allowlist`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AllowlistSnapshot {
    pub flags: Vec<String>,
    pub source: AllowlistSource,
    pub fetched_at: Option<u64>,
}

#[derive(Debug, Clone)]
struct Installed {
    flags: Arc<Vec<String>>,
    source: AllowlistSource,
    fetched_at: u64,
}

/// A lista lida do Roblox (ou do cache) em uso. `None` = a fixa do app.
static CURRENT: RwLock<Option<Installed>> = RwLock::new(None);

/// URL da configuração do cliente, pelo `endpoints::host` (mockável).
pub fn settings_url() -> String {
    format!("{}{}", crate::api::endpoints::host("clientsettingscdn"), SETTINGS_ROUTE)
}

/// Tem cara de nome de FastFlag: prefixo de tipo, depois só letra, número ou `_`.
fn is_valid_flag_name(name: &str) -> bool {
    if name.is_empty() || name.len() > MAX_FLAG_NAME {
        return false;
    }
    if !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return false;
    }
    FLAG_PREFIXES
        .iter()
        .any(|prefix| name.len() > prefix.len() && name.starts_with(prefix))
}

/// Confere uma lista de nomes: não vazia, com teto, todos válidos. Volta
/// ordenada e sem repetição; `None` se qualquer nome for estranho.
fn validate_flags(names: Vec<String>) -> Option<Vec<String>> {
    if names.is_empty() || names.len() > MAX_FLAGS {
        return None;
    }
    if !names.iter().all(|n| is_valid_flag_name(n)) {
        return None;
    }
    let mut names = names;
    names.sort();
    names.dedup();
    Some(names)
}

/// O valor de `DFStringAllowedPublicFlags`: base64 de `{"Allowed": [...]}`.
pub fn parse_allowlist_value(encoded: &str) -> Option<Vec<String>> {
    use base64::Engine;
    #[derive(Deserialize)]
    struct Decoded {
        #[serde(rename = "Allowed")]
        allowed: Vec<String>,
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .ok()?;
    let decoded: Decoded = serde_json::from_slice(&bytes).ok()?;
    validate_flags(decoded.allowed)
}

/// A resposta inteira da configuração do cliente.
pub fn parse_settings_payload(body: &[u8]) -> Option<Vec<String>> {
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    let encoded = value
        .get("applicationSettings")?
        .get(ALLOWLIST_SETTING)?
        .as_str()?;
    parse_allowlist_value(encoded)
}

/// Lê o cache; arquivo ausente, quebrado ou com nome estranho = `None`.
pub fn read_cache(path: &Path) -> Option<CachedAllowlist> {
    let text = std::fs::read(path).ok()?;
    let cached: CachedAllowlist = serde_json::from_slice(&text).ok()?;
    let flags = validate_flags(cached.flags)?;
    Some(CachedAllowlist {
        fetched_at: cached.fetched_at,
        flags,
    })
}

/// Grava o cache (arquivo temporário e troca, para nunca ficar meio escrito).
pub fn write_cache(path: &Path, cached: &CachedAllowlist) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_vec_pretty(cached).map_err(std::io::Error::other)?;
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

/// O cache ainda vale (menos de um dia; data no futuro não vale).
pub fn cache_is_fresh(cached: &CachedAllowlist, now: u64) -> bool {
    now >= cached.fetched_at && now - cached.fetched_at < CACHE_MAX_AGE_SECS
}

/// Consulta a lista em `url`, com teto de tempo e de tamanho. Pedido ao
/// Roblox: vai com a reserva de TLS (gêmeo rustls com os mesmos tetos).
pub async fn fetch_allowlist_from(client: &reqwest::Client, url: &str) -> Result<Vec<String>, String> {
    let twin = || crate::api::http_client::shared_twin_with(FETCH_CONNECT_TIMEOUT, FETCH_TOTAL_TIMEOUT);
    let mut resp = crate::api::http_client::send_with_twin(client.get(url), twin)
        .await
        .map_err(|e| crate::api::http_client::describe_error(&e))?;
    if !resp.status().is_success() {
        return Err(format!("Roblox answered HTTP {}", resp.status().as_u16()));
    }
    if resp.content_length().is_some_and(|len| len as usize > MAX_BODY_BYTES) {
        return Err("Roblox client settings response is too large".into());
    }
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| crate::api::http_client::describe_error(&e))?
    {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("Roblox client settings response is too large".into());
        }
        body.extend_from_slice(&chunk);
    }
    parse_settings_payload(&body)
        .ok_or_else(|| format!("{} is missing or unreadable", ALLOWLIST_SETTING))
}

/// Decide a lista: cache novo vale sem rede; senão consulta `url` e, se der
/// certo, grava o cache; se falhar, fica o cache (mesmo velho). `None` = a
/// lista fixa do app.
async fn resolve(
    cache_path: &Path,
    url: &str,
    now: u64,
    force: bool,
) -> Option<(CachedAllowlist, AllowlistSource)> {
    let cached = read_cache(cache_path);
    if !force {
        if let Some(cached) = cached.as_ref().filter(|c| cache_is_fresh(c, now)) {
            return Some((cached.clone(), AllowlistSource::Cache));
        }
    }
    let client = crate::api::http_client::builder_with(FETCH_CONNECT_TIMEOUT, FETCH_TOTAL_TIMEOUT)
        .build()
        .ok();
    let fetched = match client {
        Some(client) => fetch_allowlist_from(&client, url).await,
        None => Err("HTTP client unavailable".into()),
    };
    match fetched {
        Ok(flags) => {
            let fresh = CachedAllowlist { fetched_at: now, flags };
            if let Err(err) = write_cache(cache_path, &fresh) {
                eprintln!("FastFlag allowlist cache was not saved: {}", err);
            }
            Some((fresh, AllowlistSource::Roblox))
        }
        Err(err) => {
            eprintln!("FastFlag allowlist from Roblox unavailable, keeping the last known list: {}", err);
            cached.map(|c| (c, AllowlistSource::Cache))
        }
    }
}

fn install(cached: CachedAllowlist, source: AllowlistSource) {
    if let Ok(mut current) = CURRENT.write() {
        *current = Some(Installed {
            flags: Arc::new(cached.flags),
            source,
            fetched_at: cached.fetched_at,
        });
    }
}

fn now_secs() -> u64 {
    std::time::UNIX_EPOCH
        .elapsed()
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg_attr(test, allow(dead_code))]
fn cache_path() -> std::path::PathBuf {
    crate::data::settings::get_runtime_data_dir().join("FastFlagAllowlist.json")
}

/// Atualiza a lista em uso (boot, depois uma vez por dia). Nunca falha: no
/// pior caso fica a lista fixa.
#[cfg_attr(test, allow(dead_code))]
pub async fn refresh(force: bool) -> AllowlistSource {
    match resolve(&cache_path(), &settings_url(), now_secs(), force).await {
        Some((cached, source)) => {
            install(cached, source);
            source
        }
        None => AllowlistSource::Builtin,
    }
}

/// Laço de segundo plano: atualiza no boot e a cada `CACHE_MAX_AGE_SECS`.
#[cfg_attr(test, allow(dead_code))]
pub async fn refresh_daily() {
    loop {
        refresh(false).await;
        tokio::time::sleep(Duration::from_secs(CACHE_MAX_AGE_SECS)).await;
    }
}

/// A regra pura: com uma lista do Roblox, só ela vale; sem, vale a fixa.
pub fn allowed_in(current: Option<&[String]>, builtin: &[&str], key: &str) -> bool {
    match current {
        Some(list) => list.iter().any(|k| k == key),
        None => builtin.contains(&key),
    }
}

/// A chave pode ir para o `ClientAppSettings.json`?
pub fn is_allowed(key: &str, builtin: &[&str]) -> bool {
    let current = CURRENT.read().ok().and_then(|c| c.as_ref().map(|i| i.flags.clone()));
    allowed_in(current.as_deref().map(|v| v.as_slice()), builtin, key)
}

/// A lista em uso, para a tela.
pub fn snapshot(builtin: &[&str]) -> AllowlistSnapshot {
    let current = CURRENT.read().ok().and_then(|c| c.clone());
    match current {
        Some(installed) => AllowlistSnapshot {
            flags: installed.flags.as_ref().clone(),
            source: installed.source,
            fetched_at: Some(installed.fetched_at),
        },
        None => AllowlistSnapshot {
            flags: builtin.iter().map(|s| s.to_string()).collect(),
            source: AllowlistSource::Builtin,
            fetched_at: None,
        },
    }
}

#[cfg(test)]
mod fastflag_allowlist_tests {
    use super::*;
    use base64::Engine;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, ResponseTemplate};

    fn temp_cache(tag: &str) -> std::path::PathBuf {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("ram4-ffallow-{}-{}-{}", tag, std::process::id(), n));
        // A pasta fica no disco depois do teste; um processo antigo com o mesmo PID deixava um cache "fresco" ali e o
        // `a_fresh_fetch_wins_and_is_cached` lia Cache em vez de Roblox (falha intermitente, 28/11/2026).
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("FastFlagAllowlist.json")
    }

    fn encoded(allowed: &[&str]) -> String {
        let inner = serde_json::json!({ "Signature": "abc", "Allowed": allowed });
        base64::engine::general_purpose::STANDARD.encode(inner.to_string())
    }

    fn payload(allowed: &[&str]) -> String {
        serde_json::json!({
            "applicationSettings": {
                "FFlagSomethingElse": "True",
                ALLOWLIST_SETTING: encoded(allowed),
            }
        })
        .to_string()
    }

    async fn mount(route: &str, status: u16, body: String) -> String {
        let server = crate::api::endpoints::test_support::mock_server().await;
        Mock::given(method("GET"))
            .and(path(route.to_string()))
            .respond_with(ResponseTemplate::new(status).set_body_string(body))
            .mount(server)
            .await;
        format!("{}{}", server.uri(), route)
    }

    /// O formato real (conferido em 14/11/2026 no `clientsettingscdn`).
    #[test]
    fn reads_the_allowed_list_from_the_client_settings() {
        let flags = parse_settings_payload(payload(&["FFlagDebugSkyGray", "DFIntTextureQualityOverride"]).as_bytes())
            .expect("valid payload");
        assert_eq!(flags, vec!["DFIntTextureQualityOverride", "FFlagDebugSkyGray"]);
    }

    #[test]
    fn a_broken_or_suspicious_list_is_discarded_whole() {
        // Sem o campo, JSON quebrado, base64 quebrado, lista vazia.
        assert!(parse_settings_payload(br#"{"applicationSettings":{}}"#).is_none());
        assert!(parse_settings_payload(b"{oops").is_none());
        assert!(parse_allowlist_value("%%%not base64").is_none());
        assert!(parse_allowlist_value(&encoded(&[])).is_none());
        // Um nome sem cara de FastFlag derruba a lista inteira.
        assert!(parse_allowlist_value(&encoded(&["FFlagDebugSkyGray", "rm -rf"])).is_none());
        assert!(parse_allowlist_value(&encoded(&["FFlagDebugSkyGray", "Flag"])).is_none());
        assert!(parse_allowlist_value(&encoded(&["FFlag"])).is_none());
    }

    #[test]
    fn with_a_list_from_roblox_only_it_counts() {
        let builtin = ["FFlagDebugSkyGray"];
        let remote = vec!["DFIntNewFlag".to_string()];
        assert!(allowed_in(Some(&remote), &builtin, "DFIntNewFlag"));
        // A fixa não alarga a do Roblox: flag que ele tirou nunca é gravada.
        assert!(!allowed_in(Some(&remote), &builtin, "FFlagDebugSkyGray"));
        // Sem lista do Roblox, vale a fixa.
        assert!(allowed_in(None, &builtin, "FFlagDebugSkyGray"));
        assert!(!allowed_in(None, &builtin, "DFIntNewFlag"));
    }

    #[test]
    fn the_url_goes_through_endpoints_host() {
        assert!(settings_url().ends_with("/v2/settings/application/PCDesktopClient"));
        assert!(settings_url().contains("clientsettingscdn"));
    }

    #[test]
    fn the_cache_round_trips_and_ages_out_after_a_day() {
        let path = temp_cache("roundtrip");
        let cached = CachedAllowlist { fetched_at: 1000, flags: vec!["FFlagDebugSkyGray".into()] };
        write_cache(&path, &cached).unwrap();
        assert_eq!(read_cache(&path), Some(cached.clone()));
        assert!(cache_is_fresh(&cached, 1000 + CACHE_MAX_AGE_SECS - 1));
        assert!(!cache_is_fresh(&cached, 1000 + CACHE_MAX_AGE_SECS));
        assert!(!cache_is_fresh(&cached, 999));
        // Cache adulterado com nome estranho não vale.
        std::fs::write(&path, r#"{"fetchedAt":1,"flags":["FFlagOk","bad name"]}"#).unwrap();
        assert!(read_cache(&path).is_none());
    }

    #[tokio::test]
    async fn a_fresh_fetch_wins_and_is_cached() {
        let url = mount("/ffallow/ok", 200, payload(&["FFlagDebugSkyGray", "DFIntBrandNew"])).await;
        let path = temp_cache("ok");
        let (list, source) = resolve(&path, &url, 5000, false).await.expect("list");
        assert_eq!(source, AllowlistSource::Roblox);
        assert_eq!(list.flags, vec!["DFIntBrandNew", "FFlagDebugSkyGray"]);
        assert_eq!(read_cache(&path).unwrap().flags, list.flags);
    }

    #[tokio::test]
    async fn a_fresh_cache_skips_the_network() {
        let path = temp_cache("fresh");
        let cached = CachedAllowlist { fetched_at: 5000, flags: vec!["FFlagCached".into()] };
        write_cache(&path, &cached).unwrap();
        // URL que não responde: se fosse à rede, falharia e cairia no cache do
        // mesmo jeito — por isso a prova é a fonte `Cache` com o cache novo.
        let (list, source) = resolve(&path, "http://127.0.0.1:9/nothing", 5001, false).await.unwrap();
        assert_eq!(source, AllowlistSource::Cache);
        assert_eq!(list, cached);
    }

    #[tokio::test]
    async fn offline_or_malformed_keeps_the_last_list_and_never_overwrites_it() {
        let path = temp_cache("offline");
        let old = CachedAllowlist { fetched_at: 10, flags: vec!["FFlagOld".into()] };
        write_cache(&path, &old).unwrap();

        let bad = mount("/ffallow/bad", 200, r#"{"applicationSettings":{}}"#.into()).await;
        let (list, source) = resolve(&path, &bad, 10 + CACHE_MAX_AGE_SECS * 3, false).await.unwrap();
        assert_eq!((list.clone(), source), (old.clone(), AllowlistSource::Cache));

        let down = mount("/ffallow/down", 503, String::new()).await;
        let (list, source) = resolve(&path, &down, 10 + CACHE_MAX_AGE_SECS * 3, false).await.unwrap();
        assert_eq!((list, source), (old.clone(), AllowlistSource::Cache));
        assert_eq!(read_cache(&path), Some(old));
    }

    #[tokio::test]
    async fn offline_without_cache_falls_back_to_the_builtin_list() {
        let path = temp_cache("nocache");
        let down = mount("/ffallow/down2", 500, String::new()).await;
        assert!(resolve(&path, &down, 100, false).await.is_none());
        assert!(!path.exists());
    }

    /// Auditoria T1-c (08/12/2026): a lista de FastFlags também é pedido ao
    /// Roblox, então com a reserva ligada vai pelo gêmeo rustls. O caminho
    /// normal aponta para uma porta fechada; só o gêmeo, levado ao servidor
    /// local, responde. Nada sai do PC.
    #[cfg(feature = "rustls-pq")]
    #[tokio::test]
    async fn with_the_fallback_on_the_fastflag_list_goes_through_rustls() {
        let server = wiremock::MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v2/settings/application/PCDesktopClient"))
            .respond_with(ResponseTemplate::new(200).set_body_string(payload(&["FFlagDebugSkyGray"])))
            .mount(&server)
            .await;
        let _on = crate::api::http_client::fallback_test_support::fallback_on_via(&server.uri());
        let normal = crate::api::http_client::builder_with(FETCH_CONNECT_TIMEOUT, FETCH_TOTAL_TIMEOUT)
            .proxy(reqwest::Proxy::all("http://127.0.0.1:1").unwrap())
            .build()
            .unwrap();
        let flags = fetch_allowlist_from(&normal, "http://clientsettingscdn.roblox.com/v2/settings/application/PCDesktopClient")
            .await
            .expect("the rustls twin carries the FastFlag list");
        assert_eq!(flags, vec!["FFlagDebugSkyGray"]);
    }
}

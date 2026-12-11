//! DNS seguro (DNS-over-HTTPS) do cliente HTTP do app — Settings › App › Network.
//!
//! Origem: ticket 0051 (05/12/2026). Na Turquia o Roblox é bloqueado pelo DNS do
//! provedor (a resposta vem envenenada, e a porta 53 é interceptada mesmo com
//! outro DNS escolhido). O Chrome da pessoa passava com o DNS seguro dele; o
//! MultiAlt não, porque toda chamada nossa resolve o nome pelo Windows. A
//! checagem "Reaching Roblox over the internet" falhava e o login também (salvar
//! a conta confere o cookie pelo nosso cliente).
//!
//! Com a opção ligada, o nome é perguntado a um servidor DoH **pelo IP**
//! (`1.1.1.1`, depois `8.8.8.8`), por HTTPS: o provedor não vê nem troca a
//! resposta. Se nenhum dos dois responder, cai no DNS do Windows (regra nº 1:
//! nunca deixar de tentar). Desligada (o padrão), é o mesmo DNS do Windows de
//! sempre.
//!
//! Sem crate novo de propósito: um resolvedor DoH é um GET com JSON, e
//! dependência nova entra no binário e pode reacender falso positivo de
//! antivírus (`docs/development.md`).
//!
//! O que isto **não** cobre: o próprio cliente do Roblox resolve os nomes pelo
//! Windows. Para o jogo, o caminho é o DNS criptografado do Windows 11
//! (`docs/features/network.md`).

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::dns::{Addrs, Name, Resolve, Resolving};

/// Seção e chave do INI.
pub const SETTING_SECTION: &str = "General";
pub const SETTING_KEY: &str = "SecureDns";

/// Servidores DoH com API JSON, pelo IP (achar o servidor não pode depender do
/// DNS que está envenenado). Os dois servem certificado válido para o IP.
const PROVIDERS: &[&str] = &["https://1.1.1.1/dns-query", "https://8.8.8.8/resolve"];

/// Teto de cada pergunta DoH. Dois servidores × 3 s ainda deixam o DNS do
/// Windows caber no `CONNECT_TIMEOUT` (10 s) do cliente.
const DOH_CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const DOH_REQUEST_TIMEOUT: Duration = Duration::from_secs(3);

/// Quanto tempo uma resposta fica guardada: o TTL do servidor, dentro destes
/// limites (um TTL de 5 s faria uma pergunta por chamada; um de um dia guardaria
/// um IP que o Roblox já trocou).
const MIN_TTL_SECS: u64 = 30;
const MAX_TTL_SECS: u64 = 600;

static ENABLED: AtomicBool = AtomicBool::new(false);

/// Liga/desliga para as próximas conexões (vale na hora: o resolvedor confere a
/// cada nome). Chamado na abertura do app e quando a opção muda.
pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
    if !on {
        if let Some(resolver) = APP_RESOLVER.get() {
            resolver.clear_cache();
        }
    }
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

/// O valor do INI ("true"/"false") vira o estado do resolvedor.
pub fn apply_setting(value: &str) {
    set_enabled(value.trim() == "true");
}

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// O resolvedor de nomes de todo cliente que sai de `http_client::builder_with`.
/// Clonar é barato: o estado (cache, cliente DoH) fica num `Arc`.
#[derive(Clone)]
pub struct AppResolver {
    inner: Arc<Inner>,
}

struct Inner {
    providers: Vec<String>,
    enabled: fn() -> bool,
    cache: Mutex<HashMap<String, (Vec<IpAddr>, Instant)>>,
    client: OnceLock<Option<reqwest::Client>>,
}

static APP_RESOLVER: OnceLock<AppResolver> = OnceLock::new();

/// O resolvedor compartilhado (um cache só para o app inteiro).
pub fn app_resolver() -> AppResolver {
    APP_RESOLVER
        .get_or_init(|| AppResolver::new(PROVIDERS.iter().map(|p| p.to_string()).collect(), enabled))
        .clone()
}

impl AppResolver {
    fn new(providers: Vec<String>, enabled: fn() -> bool) -> Self {
        Self {
            inner: Arc::new(Inner { providers, enabled, cache: Mutex::new(HashMap::new()), client: OnceLock::new() }),
        }
    }

    fn clear_cache(&self) {
        if let Ok(mut cache) = self.inner.cache.lock() {
            cache.clear();
        }
    }

    /// O cliente das perguntas DoH. Montado direto (não por `builder_with`):
    /// ele não pode usar este resolvedor, e nem precisa — a URL é um IP.
    fn doh_client(&self) -> Option<&reqwest::Client> {
        self.inner
            .client
            .get_or_init(|| {
                reqwest::Client::builder()
                    .connect_timeout(DOH_CONNECT_TIMEOUT)
                    .timeout(DOH_REQUEST_TIMEOUT)
                    .build()
                    .ok()
            })
            .as_ref()
    }

    fn cached(&self, host: &str) -> Option<Vec<IpAddr>> {
        let cache = self.inner.cache.lock().ok()?;
        let (ips, until) = cache.get(host)?;
        (Instant::now() < *until).then(|| ips.clone())
    }

    /// Pergunta aos servidores DoH, na ordem. `None` = nenhum deu resposta.
    async fn doh_lookup(&self, host: &str) -> Option<Vec<IpAddr>> {
        if !wants_doh(host) {
            return None;
        }
        if let Some(ips) = self.cached(host) {
            return Some(ips);
        }
        let client = self.doh_client()?;
        for provider in &self.inner.providers {
            let response = client
                .get(provider)
                .query(&[("name", host), ("type", "A")])
                .header("accept", "application/dns-json")
                .send()
                .await;
            let Ok(response) = response else { continue };
            if !response.status().is_success() {
                continue;
            }
            let Ok(body) = response.text().await else { continue };
            if let Some((ips, ttl)) = parse_doh_answer(&body) {
                let ttl = ttl.clamp(MIN_TTL_SECS, MAX_TTL_SECS);
                if let Ok(mut cache) = self.inner.cache.lock() {
                    cache.insert(host.to_string(), (ips.clone(), Instant::now() + Duration::from_secs(ttl)));
                }
                return Some(ips);
            }
        }
        None
    }

    /// O endereço de `host`: pelo DoH quando ligado (com o DNS do Windows de
    /// reserva), senão só pelo DNS do Windows.
    pub async fn resolve_host(&self, host: &str) -> Result<Vec<IpAddr>, BoxError> {
        if (self.inner.enabled)() {
            if let Some(ips) = self.doh_lookup(host).await {
                return Ok(ips);
            }
        }
        system_lookup(host).await
    }
}

impl Resolve for AppResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let resolver = self.clone();
        Box::pin(async move {
            let ips = resolver.resolve_host(&host).await?;
            // A porta é a da URL: o conector troca o 0 por ela.
            let addrs: Addrs = Box::new(ips.into_iter().map(|ip| SocketAddr::new(ip, 0)));
            Ok(addrs)
        })
    }
}

/// Nome que vale perguntar ao DoH: tem ponto e não é local.
/// Sufixos de rede local, de casa ou de empresa (e os reservados pela IANA):
/// esses nomes só existem no DNS de dentro da rede e nunca vão ao DoH público
/// — lá não resolvem, e mandar o nome interno a terceiros vaza a rede.
const PRIVATE_SUFFIXES: &[&str] = &[
    ".localhost", ".local", ".lan", ".home.arpa", ".internal", ".corp",
    ".localdomain", ".home", ".intranet", ".private", ".test", ".invalid", ".example",
];

fn wants_doh(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host.contains('.')
        && host.parse::<IpAddr>().is_err()
        && !PRIVATE_SUFFIXES.iter().any(|suffix| host.ends_with(suffix))
}

async fn system_lookup(host: &str) -> Result<Vec<IpAddr>, BoxError> {
    let ips: Vec<IpAddr> = tokio::net::lookup_host((host, 0)).await?.map(|addr| addr.ip()).collect();
    if ips.is_empty() {
        return Err(format!("no address for {host}").into());
    }
    Ok(ips)
}

/// A resposta JSON do DoH (formato do Cloudflare e do Google:
/// `{"Status":0,"Answer":[{"type":1,"TTL":300,"data":"1.2.3.4"}]}`). Só os
/// registros A/AAAA contam (o CNAME do caminho vem junto e é ignorado). `None`
/// para erro do servidor (`Status` ≠ 0) ou nenhum endereço.
fn parse_doh_answer(body: &str) -> Option<(Vec<IpAddr>, u64)> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    if value.get("Status")?.as_u64()? != 0 {
        return None;
    }
    let mut ips = Vec::new();
    let mut ttl = u64::MAX;
    for answer in value.get("Answer")?.as_array()? {
        let kind = answer.get("type").and_then(|t| t.as_u64());
        if !matches!(kind, Some(1) | Some(28)) {
            continue;
        }
        let Some(ip) = answer.get("data").and_then(|d| d.as_str()).and_then(|d| d.parse::<IpAddr>().ok()) else {
            continue;
        };
        ips.push(ip);
        ttl = ttl.min(answer.get("TTL").and_then(|t| t.as_u64()).unwrap_or(MIN_TTL_SECS));
    }
    (!ips.is_empty()).then_some((ips, ttl))
}

#[cfg(test)]
mod secure_dns_tests {
    use super::*;
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn on() -> bool {
        true
    }
    fn off() -> bool {
        false
    }

    #[test]
    fn the_answer_keeps_only_addresses_and_the_shortest_ttl() {
        let body = r#"{"Status":0,"Answer":[
            {"name":"www.roblox.com","type":5,"TTL":60,"data":"www.roblox.com.cdn.cloudflare.net."},
            {"name":"x","type":1,"TTL":300,"data":"128.116.1.2"},
            {"name":"x","type":1,"TTL":120,"data":"128.116.1.3"}]}"#;
        let (ips, ttl) = parse_doh_answer(body).expect("addresses");
        assert_eq!(ips, vec!["128.116.1.2".parse::<IpAddr>().unwrap(), "128.116.1.3".parse().unwrap()]);
        assert_eq!(ttl, 120);
    }

    #[test]
    fn a_server_error_or_an_empty_answer_is_no_answer() {
        assert_eq!(parse_doh_answer(r#"{"Status":3,"Answer":[{"type":1,"data":"1.2.3.4"}]}"#), None);
        assert_eq!(parse_doh_answer(r#"{"Status":0,"Answer":[]}"#), None);
        assert_eq!(parse_doh_answer(r#"{"Status":0}"#), None);
        assert_eq!(parse_doh_answer("<html>blocked</html>"), None);
    }

    #[test]
    fn local_names_and_ips_never_go_to_doh() {
        assert!(wants_doh("www.roblox.com"));
        assert!(!wants_doh("localhost"));
        assert!(!wants_doh("127.0.0.1"));
        assert!(!wants_doh("printer.local"));
        assert!(!wants_doh("app.localhost"));
    }

    /// Nome de rede da casa ou da empresa não pode vazar para um DNS público:
    /// além de não resolver lá, entregaria o nome interno a terceiros.
    #[test]
    fn lan_and_corporate_names_never_go_to_doh() {
        for host in [
            "nas.lan",
            "router.home.arpa",
            "git.internal",
            "proxy.corp",
            "box.localdomain",
            "pc.home",
            "wiki.intranet",
            "srv.private",
            "app.test",
            "x.invalid",
            "proxy.example",
            "NAS.LAN.",
        ] {
            assert!(!wants_doh(host), "{host} went to DoH");
        }
        assert!(wants_doh("api.multialt.net"));
        assert!(wants_doh("setup.rbxcdn.com"));
    }

    async fn doh_server(answer_ip: &str, status: u16) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/dns-query"))
            .and(query_param("type", "A"))
            .respond_with(ResponseTemplate::new(status).set_body_string(format!(
                r#"{{"Status":0,"Answer":[{{"type":1,"TTL":300,"data":"{answer_ip}"}}]}}"#
            )))
            .mount(&server)
            .await;
        server
    }

    #[tokio::test]
    async fn when_on_the_name_comes_from_doh_and_the_second_server_covers_the_first() {
        let broken = doh_server("10.0.0.1", 500).await;
        let good = doh_server("127.0.0.1", 200).await;
        let resolver = AppResolver::new(
            vec![format!("{}/dns-query", broken.uri()), format!("{}/dns-query", good.uri())],
            on,
        );
        let ips = resolver.resolve_host("doh-test.example.com").await.expect("resolved");
        assert_eq!(ips, vec!["127.0.0.1".parse::<IpAddr>().unwrap()]);
    }

    #[tokio::test]
    async fn when_off_doh_is_never_asked() {
        let server = doh_server("127.0.0.1", 200).await;
        let resolver = AppResolver::new(vec![format!("{}/dns-query", server.uri())], off);
        // Um nome que o DNS do Windows não conhece: desligado, falha (não foi ao DoH).
        assert!(resolver.resolve_host("doh-test.example.com").await.is_err());
        assert!(server.received_requests().await.unwrap_or_default().is_empty(), "off must not ask the DoH server");
    }

    #[tokio::test]
    async fn when_no_doh_server_answers_the_windows_dns_is_the_fallback() {
        let resolver = AppResolver::new(vec!["http://127.0.0.1:9/dns-query".to_string()], on);
        let ips = resolver.resolve_host("localhost").await.expect("system DNS still works");
        assert!(!ips.is_empty());
    }

    /// Ponta a ponta: um cliente com o resolvedor chega a um host cujo nome só
    /// o DoH conhece.
    #[tokio::test]
    async fn a_client_with_the_resolver_reaches_a_host_only_doh_knows() {
        let doh = doh_server("127.0.0.1", 200).await;
        let site = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/users/1"))
            .respond_with(ResponseTemplate::new(200).set_body_string("ok"))
            .mount(&site)
            .await;
        let resolver = Arc::new(AppResolver::new(vec![format!("{}/dns-query", doh.uri())], on));
        let client = reqwest::Client::builder().dns_resolver(resolver).no_proxy().build().expect("client");
        let port = site.address().port();
        let body = client
            .get(format!("http://doh-test.example.com:{port}/v1/users/1"))
            .send()
            .await
            .expect("reached through DoH")
            .text()
            .await
            .unwrap();
        assert_eq!(body, "ok");
    }
}

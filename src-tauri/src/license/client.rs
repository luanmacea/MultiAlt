//! Conversa com o servidor de licenças (Cloudflare Worker, `server/license/`).
//!
//! Duas chamadas, as duas `POST` com JSON: ativar (key → passe) e renovar
//! (passe → passe novo). O servidor responde `{ "pass": "...", "data": "..." }`
//! (o passe e os dados assinados das funções PRO, ver `data.rs`) ou
//! `{ "error": "<código>" }`. O passe que volta só é aceito se trouxer o mesmo
//! nonce que foi mandado — uma resposta antiga regravada não serve. A recusa
//! que muda o que está guardado vem com o campo `refusal`, assinado pelo
//! servidor (`refusal.rs`); quem confere é o `LicenseService`.
//!
//! O cliente HTTP daqui não segue redirecionamento e, fora dos testes, só fala
//! HTTPS: a key e o passe nunca vão para outro endereço nem em texto puro.
//!
//! Não existe "desativar neste PC" (14/11/2026): a key fica presa a um PC, e
//! só o dono libera a troca pelo painel do servidor.

use serde::{Deserialize, Serialize};

/// Endereço do servidor de licenças: o Worker da Cloudflare do dono, no domínio
/// dele (multialt.net, comprado em 14/11/2026; server/license/README.md). Só HTTPS
/// e só esse host: as keys nunca vão para um endereço que não é nosso.
pub const LICENSE_API_BASE: &str = "https://api.multialt.net";

/// A loja (comprar, renovar, "Upgrade"), servida pelo mesmo Worker. Abre no
/// navegador padrão; o `src=app` é só uma etiqueta anônima de onde a pessoa
/// veio — nada pessoal vai no endereço. Com a loja ainda desligada no servidor
/// (`STORE_ENABLED`), só o dono, com a sessão do Cloudflare Access, vê a página.
pub const LICENSE_STORE_URL: &str = "https://api.multialt.net/store?src=app";

/// Quarto pedaço da chave pública da licença (fiscalização v3, F-03; a
/// montagem e o porquê estão em `mod.rs`, `public_key`).
pub(crate) const KEY_PIECE_3: [u8; 8] = [0x28, 0x82, 0xc4, 0xc0, 0x9a, 0xb3, 0x62, 0x26];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientError {
    /// O servidor recusou, com um código (`key_refused`, `key_blocked`,
    /// `license_expired`, `update_required`, `rate_limited`, `pass_invalid`...).
    Refused(String),
    /// Recusa que veio com o campo `refusal` (o código e a prova assinada, ainda
    /// **não conferida**: quem confere é `refusal::verify`, no serviço).
    RefusedWithProof(String, String),
    /// Sem conexão, tempo esgotado, resposta ilegível.
    Network(String),
}

impl ClientError {
    pub fn code(&self) -> String {
        match self {
            ClientError::Refused(code) | ClientError::RefusedWithProof(code, _) => code.clone(),
            ClientError::Network(_) => "network".into(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ActivateRequest<'a> {
    key: &'a str,
    machine: &'a str,
    app_version: &'a str,
    nonce: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RefreshRequest<'a> {
    pass: &'a str,
    machine: &'a str,
    app_version: &'a str,
    nonce: &'a str,
}

#[derive(Deserialize, Default)]
struct ServerReply {
    #[serde(default)]
    pass: Option<String>,
    /// Dados assinados das funções PRO (o servidor de antes não mandava).
    #[serde(default)]
    data: Option<String>,
    #[serde(default)]
    error: Option<String>,
    /// A recusa assinada pelo servidor (`refusal.rs`), quando ele manda.
    #[serde(default)]
    refusal: Option<String>,
    /// Avisos que o dono mandou só para esta chave (servidor de 28/11/2026 em
    /// diante). Crus aqui: quem confere é `get_key_notices`, com as regras dos
    /// avisos para todos.
    #[serde(default)]
    notices: Option<serde_json::Value>,
}

/// O que a ativação/renovação devolve: o passe e, quando o servidor manda, os
/// dados das funções PRO (conferidos depois, em `LicenseService::accept`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub pass: String,
    pub data: Option<String>,
    pub notices: Option<serde_json::Value>,
}

/// Alfabeto Crockford da key (sem I, L, O, U), o mesmo do servidor.
const KEY_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn gf32_mul(mut a: u8, mut b: u8) -> u8 {
    let mut out = 0u8;
    for _ in 0..5 {
        if b & 1 == 1 {
            out ^= a;
        }
        b >>= 1;
        a <<= 1;
        if a & 32 != 0 {
            a ^= 0b100101;
        }
    }
    out
}

/// Dígito verificador da key: os 15 símbolos pesados por potências de α em
/// GF(32) (x⁵ + x² + 1). Pega toda troca de um símbolo e toda inversão de dois
/// vizinhos. Mesma conta do servidor (`keyCheckSymbol`, server/license/src/crypto.ts).
pub fn key_check_symbol(body: &str) -> Option<char> {
    let mut sum = 0u8;
    let mut power = 1u8;
    for ch in body.bytes() {
        let value = KEY_ALPHABET.iter().position(|c| *c == ch)? as u8;
        power = gf32_mul(power, 2);
        sum ^= gf32_mul(value, power);
    }
    Some(KEY_ALPHABET[sum as usize] as char)
}

/// Key no formato `MA-XXXX-XXXX-XXXX-XXXX`, normalizada (maiúsculas, sem
/// espaços, O→0 e I/L→1) e com o dígito verificador conferido. Erro de
/// digitação nem sai do PC (nem gasta tentativa no servidor).
pub fn normalize_key(raw: &str) -> Option<String> {
    if raw.len() > 64 {
        return None;
    }
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        })
        .collect();
    let parts: Vec<&str> = cleaned.split('-').collect();
    let shaped = parts.len() == 5
        && parts[0] == "MA"
        && parts[1..].iter().all(|p| p.len() == 4 && p.bytes().all(|c| KEY_ALPHABET.contains(&c)));
    if !shaped {
        return None;
    }
    let symbols: String = parts[1..].concat();
    (key_check_symbol(&symbols[..15]) == symbols.chars().nth(15)).then_some(cleaned)
}

pub fn new_nonce() -> String {
    crate::data::crypto::random_bytes(16).iter().map(|b| format!("{b:02x}")).collect()
}

/// Fora dos testes, o cliente da licença só fala HTTPS (os testes usam um
/// servidor de mentira em HTTP puro, em 127.0.0.1).
const HTTPS_ONLY: bool = !cfg!(test);

/// O cliente HTTP da licença: nunca segue redirecionamento (o corpo leva a key
/// ou o passe; um 30x não pode mandá-los para outro endereço) e, com
/// `https_only`, recusa qualquer endereço que não seja HTTPS.
fn http_client(https_only: bool) -> Result<reqwest::Client, ClientError> {
    crate::api::http_client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .https_only(https_only)
        .build()
        .map_err(|e| ClientError::Network(e.to_string()))
}

async fn post<T: Serialize>(base: &str, path: &str, body: &T) -> Result<ServerReply, ClientError> {
    let client = http_client(HTTPS_ONLY)?;
    let url = format!("{}{}", base.trim_end_matches('/'), path);
    let response = client
        .post(&url)
        .json(body)
        .send()
        .await
        .map_err(|e| ClientError::Network(crate::api::http_client::describe_error(&e)))?;
    // A hora do servidor de licenças também é piso (`trusted_time.rs`).
    super::trusted_time::observe_response(&response);
    let status = response.status();
    let reply: ServerReply = response.json().await.unwrap_or_default();
    if let Some(code) = reply.error.clone() {
        return Err(match reply.refusal.filter(|proof| !proof.trim().is_empty()) {
            Some(proof) => ClientError::RefusedWithProof(code, proof),
            None => ClientError::Refused(code),
        });
    }
    if !status.is_success() {
        return Err(ClientError::Network(format!("HTTP {}", status.as_u16())));
    }
    Ok(reply)
}

fn grant_from(reply: ServerReply) -> Result<Grant, ClientError> {
    let pass = reply
        .pass
        .filter(|p| !p.trim().is_empty())
        .ok_or_else(|| ClientError::Network("empty reply".into()))?;
    Ok(Grant { pass, data: reply.data.filter(|d| !d.trim().is_empty()), notices: reply.notices })
}

pub async fn activate(base: &str, key: &str, machine: &str, app_version: &str, nonce: &str) -> Result<Grant, ClientError> {
    let body = ActivateRequest { key, machine, app_version, nonce };
    grant_from(post(base, "/v1/activate", &body).await?)
}

pub async fn refresh(base: &str, pass: &str, machine: &str, app_version: &str, nonce: &str) -> Result<Grant, ClientError> {
    let body = RefreshRequest { pass, machine, app_version, nonce };
    grant_from(post(base, "/v1/refresh", &body).await?)
}

#[cfg(test)]
mod license_client_tests {
    use super::*;
    use wiremock::matchers::{body_partial_json, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn keys_are_normalized_and_typos_are_caught_locally() {
        assert_eq!(normalize_key(" ma-ab12-CD34-ef56-789b "), Some("MA-AB12-CD34-EF56-789B".into()));
        assert_eq!(normalize_key("MA-AB12 -CD34-EF56-789B"), Some("MA-AB12-CD34-EF56-789B".into()));
        // Crockford: O vale 0, I e L valem 1.
        assert_eq!(normalize_key("MA-OOOO-OOOO-OOOO-OOOO"), Some("MA-0000-0000-0000-0000".into()));
        assert_eq!(normalize_key("MA-ABl2-CD34-EF56-789B"), Some("MA-AB12-CD34-EF56-789B".into()));
        for bad in [
            "",
            "MA-AB12-CD34-EF56",
            "XX-AB12-CD34-EF56-789B",
            "MA-AB1-CD34-EF56-789B",
            "MA-AB12-CD34-EF56-78!B",
            // Dígito verificador errado, um símbolo trocado, dois vizinhos invertidos.
            "MA-AB12-CD34-EF56-789C",
            "MA-AB12-CD35-EF56-789B",
            "MA-BA12-CD34-EF56-789B",
            // U não existe no alfabeto.
            "MA-AU12-CD34-EF56-789B",
        ] {
            assert_eq!(normalize_key(bad), None, "{bad}");
        }
    }

    /// Mesmos vetores do servidor (license.test.ts, "matches the check digit the app computes").
    #[test]
    fn the_check_digit_matches_the_server() {
        assert_eq!(key_check_symbol("AAAABBBBCCCCDDD"), Some('P'));
        assert_eq!(key_check_symbol("AB12CD34EF56789"), Some('B'));
        assert_eq!(key_check_symbol("000000000000000"), Some('0'));
    }

    /// Toda troca de um símbolo e toda inversão de vizinhos é pega.
    #[test]
    fn every_single_typo_is_caught() {
        let good = "AB12CD34EF56789B";
        let fmt = |s: &[u8]| {
            let s = std::str::from_utf8(s).unwrap();
            format!("MA-{}-{}-{}-{}", &s[0..4], &s[4..8], &s[8..12], &s[12..16])
        };
        assert!(normalize_key(&fmt(good.as_bytes())).is_some());
        for i in 0..16 {
            for sym in KEY_ALPHABET {
                let mut typo = good.as_bytes().to_vec();
                if typo[i] == *sym {
                    continue;
                }
                typo[i] = *sym;
                assert_eq!(normalize_key(&fmt(&typo)), None, "{}", fmt(&typo));
            }
        }
        for i in 0..14 {
            let mut swapped = good.as_bytes().to_vec();
            if swapped[i] == swapped[i + 1] {
                continue;
            }
            swapped.swap(i, i + 1);
            assert_eq!(normalize_key(&fmt(&swapped)), None);
        }
    }

    #[test]
    fn nonces_are_random_hex() {
        let a = new_nonce();
        assert_eq!(a.len(), 32);
        assert_ne!(a, new_nonce());
    }

    #[tokio::test]
    async fn activation_sends_the_key_machine_version_and_nonce() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .and(body_partial_json(serde_json::json!({
                "key": "MA-AAAA-BBBB-CCCC-DDDP", "machine": "m1", "appVersion": "2.1.0", "nonce": "n1"
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "pass": "p.s", "data": "d.s" })))
            .mount(&server)
            .await;
        let got = activate(&server.uri(), "MA-AAAA-BBBB-CCCC-DDDP", "m1", "2.1.0", "n1").await;
        assert_eq!(got, Ok(Grant { pass: "p.s".into(), data: Some("d.s".into()), notices: None }));
    }

    /// Servidor de antes, sem os dados: o passe vale do mesmo jeito.
    #[tokio::test]
    async fn a_reply_without_data_still_carries_the_pass() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "pass": "p.s" })))
            .mount(&server)
            .await;
        let got = refresh(&server.uri(), "p", "m", "2.1.0", "n").await;
        assert_eq!(got, Ok(Grant { pass: "p.s".into(), data: None, notices: None }));
    }

    /// Os avisos só desta chave vêm crus junto do passe (quem confere é `get_key_notices`).
    #[tokio::test]
    async fn a_renewal_carries_the_key_notices() {
        let server = MockServer::start().await;
        let notices = serde_json::json!([{ "id": "ann_1", "text": { "en": "Hi" }, "url": null, "endsAt": null }]);
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "pass": "p.s", "notices": notices.clone() })))
            .mount(&server)
            .await;
        let got = refresh(&server.uri(), "p", "m", "2.1.0", "n").await.unwrap();
        assert_eq!(got.notices, Some(notices));
    }

    #[tokio::test]
    async fn an_old_app_hears_update_required() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(
                ResponseTemplate::new(426).set_body_json(serde_json::json!({ "error": "update_required", "minVersion": "2.2.0" })),
            )
            .mount(&server)
            .await;
        let got = refresh(&server.uri(), "p", "m", "2.1.0", "n").await;
        assert_eq!(got, Err(ClientError::Refused("update_required".into())));
    }

    #[tokio::test]
    async fn a_refusal_comes_back_with_the_servers_code() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "key_refused" })))
            .mount(&server)
            .await;
        let got = activate(&server.uri(), "k", "m", "2.1.0", "n").await;
        assert_eq!(got, Err(ClientError::Refused("key_refused".into())));
    }

    /// A recusa assinada chega inteira ao serviço (que é quem confere a assinatura).
    #[tokio::test]
    async fn a_refusal_carries_the_servers_signed_proof_when_there_is_one() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "key_blocked", "refusal": "p.s" })))
            .mount(&server)
            .await;
        let got = refresh(&server.uri(), "p", "m", "2.1.0", "n").await;
        assert_eq!(got, Err(ClientError::RefusedWithProof("key_blocked".into(), "p.s".into())));
        assert_eq!(got.unwrap_err().code(), "key_blocked");
        // Campo vazio é o mesmo que campo nenhum.
        let empty = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "key_blocked", "refusal": " " })))
            .mount(&empty)
            .await;
        assert_eq!(refresh(&empty.uri(), "p", "m", "2.1.0", "n").await, Err(ClientError::Refused("key_blocked".into())));
    }

    /// Auditoria de 19/11/2026, S-02: o cliente da licença não segue
    /// redirecionamento — o corpo leva a key ou o passe.
    #[tokio::test]
    async fn the_license_client_never_follows_a_redirect() {
        let elsewhere = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "pass": "stolen.pass" })))
            .mount(&elsewhere)
            .await;
        let server = MockServer::start().await;
        for code in [301u16, 302, 307, 308] {
            Mock::given(method("POST"))
                .and(path(format!("/r{code}/v1/activate")))
                .respond_with(ResponseTemplate::new(code).insert_header("location", format!("{}/v1/activate", elsewhere.uri())))
                .mount(&server)
                .await;
            let got = activate(&format!("{}/r{code}", server.uri()), "MA-AAAA-BBBB-CCCC-DDDP", "m", "2.1.0", "n").await;
            assert!(matches!(got, Err(ClientError::Network(_))), "{code}: {got:?}");
        }
        assert!(elsewhere.received_requests().await.unwrap().is_empty(), "the key was sent to another address");
    }

    /// Fora dos testes o cliente só fala HTTPS: um endereço `http://` nem sai do PC.
    #[tokio::test]
    async fn the_license_client_refuses_plain_http_outside_tests() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).respond_with(ResponseTemplate::new(200)).mount(&server).await;
        let strict = http_client(true).unwrap();
        let err = strict.post(format!("{}/v1/activate", server.uri())).body("{}").send().await.unwrap_err();
        assert!(err.is_builder() || err.is_request() || err.is_connect(), "{err:?}");
        assert!(server.received_requests().await.unwrap().is_empty(), "plain HTTP must not leave the PC");
        // O mesmo cliente, sem a trava, fala com o servidor de mentira dos testes.
        assert!(http_client(false).unwrap().post(format!("{}/v1/activate", server.uri())).body("{}").send().await.is_ok());
        let source = include_str!("client.rs");
        assert!(source.contains(&["const HTTPS_ONLY: bool = !cfg!(", "test);"].concat()), "production must be HTTPS only");
        assert!(source.contains("let client = http_client(HTTPS_ONLY)?;"), "post must use the license client");
    }

    #[tokio::test]
    async fn a_server_error_without_a_code_is_a_network_problem() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(502).set_body_string("bad gateway"))
            .mount(&server)
            .await;
        let got = refresh(&server.uri(), "p", "m", "2.1.0", "n").await;
        assert!(matches!(got, Err(ClientError::Network(_))), "{got:?}");
    }

    #[tokio::test]
    async fn an_unreachable_server_is_a_network_problem() {
        let got = refresh("http://127.0.0.1:9", "p", "m", "2.1.0", "n").await;
        assert_eq!(got.map_err(|e| e.code()), Err("network".to_string()));
    }

    /// O endereço vai para `cmd /C start` (`open_url_in_browser`): nada que o
    /// `cmd` interprete, só HTTPS, só o nosso domínio, nada pessoal.
    #[test]
    fn the_store_is_our_own_https_store_page() {
        assert_eq!(LICENSE_STORE_URL, "https://api.multialt.net/store?src=app");
        let url = reqwest::Url::parse(LICENSE_STORE_URL).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("api.multialt.net"));
        assert!(LICENSE_STORE_URL.starts_with(LICENSE_API_BASE));
        for bad in ['&', '|', '^', '<', '>', '"', ' ', '%'] {
            assert!(!LICENSE_STORE_URL.contains(bad), "{bad:?} em {LICENSE_STORE_URL}");
        }
    }

    #[test]
    fn the_license_server_is_our_own_domain_over_https() {
        assert_eq!(LICENSE_API_BASE, "https://api.multialt.net", "o servidor de licenças só pode ser o domínio do dono");
    }
}

//! Recusa assinada da renovação (auditoria de 19/11/2026, S-02).
//!
//! Antes, qualquer corpo JSON com `"error":"key_blocked"` ou `"pass_invalid"`,
//! com qualquer status HTTP, apagava o passe e os dados de quem pagou — e a key
//! em texto não é guardada. Um erro passageiro do servidor, um proxy ou um
//! antivírus com inspeção de TLS bastavam para trancar a pessoa fora.
//!
//! Agora a recusa que muda o que está guardado vem **assinada pelo servidor**,
//! no campo `refusal` da mesma resposta: o formato do passe
//! (`base64url(JSON) "." base64url(assinatura Ed25519)`), com domínio próprio
//! ([`REFUSAL_DOMAIN`]) e a mesma chave. Presa ao pedido: leva o `nonce` que o
//! app mandou, o PC e o código do erro. Sem assinatura que confira, a resposta
//! conta como erro de rede: nada é apagado e o passe guardado segue valendo
//! até os 2 dias.

use super::pass::verify_signed_json;
use serde::Deserialize;

/// Prefixo assinado junto com o payload da recusa (o passe e os dados usam outros).
pub const REFUSAL_DOMAIN: &[u8] = b"multialt-refusal-v1.";

/// Segundo pedaço da chave pública da licença (fiscalização v3, F-03; a
/// montagem e o porquê estão em `mod.rs`, `public_key`).
pub(crate) const KEY_PIECE_1: [u8; 8] = [0x27, 0x1f, 0x7d, 0x32, 0x6f, 0xa4, 0x3d, 0xaa];

/// Uma recusa tem uns 200 bytes.
const MAX_REFUSAL_LEN: usize = 2048;

/// As recusas da renovação que mexem no que está guardado. Só valem assinadas.
pub const STATE_CHANGING: &[&str] = &["key_blocked", "pass_invalid", "license_expired", "update_required", "version_too_old"];

/// Esta recusa muda o que está guardado (e por isso precisa de assinatura)?
pub fn changes_stored_state(code: &str) -> bool {
    STATE_CHANGING.contains(&code)
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct RefusalPayload {
    pub v: u32,
    /// O mesmo código do campo `error` da resposta.
    pub e: String,
    /// O PC do pedido.
    pub m: String,
    /// O nonce do pedido.
    pub nonce: String,
    /// A licença, quando o servidor conseguiu ler o passe.
    #[serde(default)]
    pub lid: Option<String>,
    /// Hora do servidor (segundos Unix).
    pub iat: i64,
}

/// O que o app sabe do pedido que fez.
#[derive(Clone, Copy)]
pub struct Request<'a> {
    pub public_key: &'a [u8],
    /// O código que veio no campo `error`.
    pub code: &'a str,
    pub machine: &'a str,
    /// O nonce mandado **neste** pedido.
    pub nonce: &'a str,
    /// A licença do passe mandado, quando ele pôde ser lido aqui.
    pub license_id: Option<&'a str>,
}

/// Confere a recusa: assinatura do servidor, versão, e se é a resposta deste
/// pedido (código, PC, nonce e, quando os dois lados sabem, a licença).
pub fn verify(token: &str, request: &Request<'_>) -> Option<RefusalPayload> {
    let json = verify_signed_json(token, REFUSAL_DOMAIN, MAX_REFUSAL_LEN, request.public_key).ok()?;
    let payload: RefusalPayload = serde_json::from_slice(&json).ok()?;
    let same_license = match (payload.lid.as_deref(), request.license_id) {
        (Some(theirs), Some(ours)) => theirs == ours,
        _ => true,
    };
    (payload.v == 1 && payload.e == request.code && payload.m == request.machine && payload.nonce == request.nonce && same_license)
        .then_some(payload)
}

#[cfg(test)]
pub mod license_refusal_tests {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine as _;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn keypair() -> Ed25519KeyPair {
        let rng = ring::rand::SystemRandom::new();
        Ed25519KeyPair::from_pkcs8(Ed25519KeyPair::generate_pkcs8(&rng).unwrap().as_ref()).unwrap()
    }

    /// Uma recusa como o servidor assina (também usada pelos testes do serviço).
    pub fn sign_refusal(kp: &Ed25519KeyPair, domain: &[u8], value: &serde_json::Value) -> String {
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(value).unwrap());
        let mut signed = domain.to_vec();
        signed.extend_from_slice(body.as_bytes());
        format!("{body}.{}", URL_SAFE_NO_PAD.encode(kp.sign(&signed).as_ref()))
    }

    fn payload() -> serde_json::Value {
        serde_json::json!({ "v": 1, "e": "key_blocked", "m": "pc-1", "nonce": "n-1", "lid": "lic_1", "iat": 1_800_000_000 })
    }

    fn request<'a>(pk: &'a [u8]) -> Request<'a> {
        Request { public_key: pk, code: "key_blocked", machine: "pc-1", nonce: "n-1", license_id: Some("lic_1") }
    }

    #[test]
    fn a_refusal_signed_by_the_server_for_this_request_is_accepted() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let got = verify(&sign_refusal(&kp, REFUSAL_DOMAIN, &payload()), &request(&pk)).unwrap();
        assert_eq!((got.e.as_str(), got.lid.as_deref(), got.iat), ("key_blocked", Some("lic_1"), 1_800_000_000));
    }

    /// O servidor não soube a licença (passe ilegível, de outro PC): `lid` nulo vale.
    #[test]
    fn a_refusal_without_a_license_id_is_accepted() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let mut p = payload();
        p["lid"] = serde_json::Value::Null;
        p["e"] = serde_json::json!("pass_invalid");
        let mut req = request(&pk);
        req.code = "pass_invalid";
        assert!(verify(&sign_refusal(&kp, REFUSAL_DOMAIN, &p), &req).is_some());
        req.license_id = None;
        assert!(verify(&sign_refusal(&kp, REFUSAL_DOMAIN, &payload()), &Request { code: "key_blocked", ..req }).is_some());
    }

    #[test]
    fn anything_that_is_not_the_servers_answer_to_this_request_is_ignored() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let good = sign_refusal(&kp, REFUSAL_DOMAIN, &payload());
        // Outra chave; assinatura feita para um passe ou para os dados (outro domínio).
        assert!(verify(&sign_refusal(&keypair(), REFUSAL_DOMAIN, &payload()), &request(&pk)).is_none());
        assert!(verify(&sign_refusal(&kp, crate::license::pass::PASS_DOMAIN, &payload()), &request(&pk)).is_none());
        assert!(verify(&sign_refusal(&kp, crate::license::data::DATA_DOMAIN, &payload()), &request(&pk)).is_none());
        // Resposta regravada de outro pedido, de outro PC, de outra licença, com outro código.
        assert!(verify(&good, &Request { nonce: "n-2", ..request(&pk) }).is_none());
        assert!(verify(&good, &Request { machine: "pc-2", ..request(&pk) }).is_none());
        assert!(verify(&good, &Request { license_id: Some("lic_2"), ..request(&pk) }).is_none());
        assert!(verify(&good, &Request { code: "pass_invalid", ..request(&pk) }).is_none());
        // Versão desconhecida, lixo, vazio, grande demais.
        let mut v2 = payload();
        v2["v"] = serde_json::json!(2);
        assert!(verify(&sign_refusal(&kp, REFUSAL_DOMAIN, &v2), &request(&pk)).is_none());
        for junk in ["", "abc", "a.b", &"a".repeat(MAX_REFUSAL_LEN + 1)] {
            assert!(verify(junk, &request(&pk)).is_none(), "{junk:.20}");
        }
        // Payload editado depois de assinado.
        let (_, sig) = good.split_once('.').unwrap();
        let mut other = payload();
        other["nonce"] = serde_json::json!("n-2");
        let forged = format!("{}.{sig}", URL_SAFE_NO_PAD.encode(serde_json::to_vec(&other).unwrap()));
        assert!(verify(&forged, &Request { nonce: "n-2", ..request(&pk) }).is_none());
    }

    #[test]
    fn only_refusals_that_touch_stored_state_need_a_signature() {
        for code in ["key_blocked", "pass_invalid", "license_expired", "update_required", "version_too_old"] {
            assert!(changes_stored_state(code), "{code}");
        }
        for code in ["rate_limited", "bad_request", "server_error", "key_refused", "network", ""] {
            assert!(!changes_stored_state(code), "{code}");
        }
    }

    /// Recusa gerada pelo servidor de licenças (server/license/test/license.test.ts,
    /// "produces the refusal the Rust side expects (fixed vector)"): o formato
    /// dos dois lados tem que bater byte a byte.
    #[test]
    fn a_refusal_signed_by_the_license_server_is_accepted() {
        const PUBLIC_KEY: &str = "79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664";
        const TOKEN: &str = "eyJ2IjoxLCJlIjoia2V5X2Jsb2NrZWQiLCJtIjoibWFjaGluZS12ZWN0b3IiLCJub25jZSI6Im5vbmNlLXZlY3RvciIsImxpZCI6ImxpY192ZWN0b3IiLCJpYXQiOjE4MDAwMDAwMDB9.O7vmJN7qf-Nja4m3-75LGr--UKL4FHoEZ-hJrSxiwNFVxYtYFEAjYhpzPXIQfrQlmHEfEsM-FdndLqokkeBUDg";
        let pk: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&PUBLIC_KEY[i * 2..i * 2 + 2], 16).unwrap()).collect();
        let req = Request { public_key: &pk, code: "key_blocked", machine: "machine-vector", nonce: "nonce-vector", license_id: Some("lic_vector") };
        let got = verify(TOKEN, &req).expect("the server's refusal must verify");
        assert_eq!(
            got,
            RefusalPayload {
                v: 1,
                e: "key_blocked".into(),
                m: "machine-vector".into(),
                nonce: "nonce-vector".into(),
                lid: Some("lic_vector".into()),
                iat: 1_800_000_000,
            }
        );
        // O mesmo token não serve de recusa para outro pedido.
        assert!(verify(TOKEN, &Request { nonce: "another", ..req }).is_none());
    }
}

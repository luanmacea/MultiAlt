//! Dados das funções PRO que vêm do servidor, não do exe (anti-crack, 14/11/2026).
//!
//! Alguns valores de que as funções PRO precisam — os padrões prontos de
//! FastFlags, a eficiência extrema e a margem do "Find my maximum" do Easy
//! setup — **não** são compilados no app: o servidor os manda assinados junto
//! com cada passe (`server/license/src/featureData.json`). Um exe PRO burlado,
//! sem passe válido, fica sem eles e essas funções aparecem desligadas.
//!
//! Formato igual ao do passe (`base64url(JSON) "." assinatura Ed25519`), com
//! domínio próprio (`DATA_DOMAIN`): um nunca vale como o outro. Os dados ficam
//! presos à mesma licença e ao mesmo PC do passe e valem até o fim dele — por
//! isso funcionam offline enquanto o passe guardado valer. Faltando ou
//! inválidos, a função degrada com uma mensagem; nunca trava launch nem nada
//! do que é grátis (regra nº 1).

use super::pass::{verify_signed_json, MAX_OFFLINE_SECS};
use serde::Deserialize;

/// Prefixo assinado junto com o payload dos dados (o passe usa outro).
pub const DATA_DOMAIN: &[u8] = b"multialt-data-v1.";

/// Terceiro pedaço da chave pública da licença (fiscalização v3, F-03; a
/// montagem e o porquê estão em `mod.rs`, `public_key`).
pub(crate) const KEY_PIECE_2: [u8; 8] = [0xd9, 0xef, 0xdd, 0x12, 0x63, 0xaa, 0xe6, 0x51];

/// Os dados são maiores que o passe (listas de FastFlags); 64 KB sobra.
const MAX_DATA_LEN: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct DataPayload {
    pub v: u32,
    /// A licença do passe que veio junto.
    pub lid: String,
    /// O PC do passe que veio junto.
    pub m: String,
    pub iat: i64,
    /// Fim da validade (o mesmo `pexp` do passe).
    pub exp: i64,
    /// Versão do conjunto de dados (`version` do featureData.json).
    pub dv: u32,
    /// Os valores em si (um objeto JSON; a tela confere o formato de cada um).
    pub d: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DataError {
    Malformed,
    BadSignature,
    UnsupportedVersion,
    /// Emitidos para outro PC ou outra licença (dados de um passe que não é o guardado).
    WrongOwner,
    Expired,
}

impl From<super::pass::PassError> for DataError {
    fn from(err: super::pass::PassError) -> Self {
        match err {
            super::pass::PassError::BadSignature => DataError::BadSignature,
            _ => DataError::Malformed,
        }
    }
}

/// Confere a assinatura, o dono (licença e PC do passe guardado) e a validade.
pub fn verify_data(token: &str, public_key: &[u8], machine: &str, license_id: &str, now: i64) -> Result<DataPayload, DataError> {
    let json = verify_signed_json(token, DATA_DOMAIN, MAX_DATA_LEN, public_key)?;
    let payload: DataPayload = serde_json::from_slice(&json).map_err(|_| DataError::Malformed)?;
    if payload.v != 1 {
        return Err(DataError::UnsupportedVersion);
    }
    if !payload.d.is_object() {
        return Err(DataError::Malformed);
    }
    if payload.m != machine || payload.lid != license_id {
        return Err(DataError::WrongOwner);
    }
    if now >= payload.exp.min(payload.iat.saturating_add(MAX_OFFLINE_SECS)) {
        return Err(DataError::Expired);
    }
    Ok(payload)
}

/// O que a tela recebe: `{ "version": dv, ...d }`.
pub fn for_screen(payload: &DataPayload) -> serde_json::Value {
    let mut out = payload.d.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.insert("version".into(), serde_json::json!(payload.dv));
    }
    out
}

#[cfg(test)]
mod license_data_tests {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine as _;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    const NOW: i64 = 1_800_000_000;

    fn keypair() -> Ed25519KeyPair {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    fn sign_with(kp: &Ed25519KeyPair, domain: &[u8], value: &serde_json::Value) -> String {
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(value).unwrap());
        let mut signed = domain.to_vec();
        signed.extend_from_slice(body.as_bytes());
        format!("{body}.{}", URL_SAFE_NO_PAD.encode(kp.sign(&signed).as_ref()))
    }

    fn payload() -> serde_json::Value {
        serde_json::json!({ "v": 1, "lid": "lic_1", "m": "pc-1", "iat": NOW - 60, "exp": NOW + 86_400, "dv": 3, "d": { "a": 1 } })
    }

    #[test]
    fn valid_data_is_accepted_and_shown_with_its_version() {
        let kp = keypair();
        let token = sign_with(&kp, DATA_DOMAIN, &payload());
        let got = verify_data(&token, kp.public_key().as_ref(), "pc-1", "lic_1", NOW).unwrap();
        assert_eq!(for_screen(&got), serde_json::json!({ "a": 1, "version": 3 }));
    }

    #[test]
    fn data_for_another_pc_or_license_is_refused() {
        let kp = keypair();
        let token = sign_with(&kp, DATA_DOMAIN, &payload());
        let pk = kp.public_key().as_ref().to_vec();
        assert_eq!(verify_data(&token, &pk, "pc-2", "lic_1", NOW), Err(DataError::WrongOwner));
        assert_eq!(verify_data(&token, &pk, "pc-1", "lic_2", NOW), Err(DataError::WrongOwner));
    }

    #[test]
    fn a_forged_or_edited_token_is_refused() {
        let ours = keypair();
        let theirs = keypair();
        let pk = ours.public_key().as_ref().to_vec();
        let forged = sign_with(&theirs, DATA_DOMAIN, &payload());
        assert_eq!(verify_data(&forged, &pk, "pc-1", "lic_1", NOW), Err(DataError::BadSignature));
        let token = sign_with(&ours, DATA_DOMAIN, &payload());
        let (_, sig) = token.split_once('.').unwrap();
        let mut edited = payload();
        edited["d"] = serde_json::json!({ "a": 2 });
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&edited).unwrap());
        assert_eq!(verify_data(&format!("{body}.{sig}"), &pk, "pc-1", "lic_1", NOW), Err(DataError::BadSignature));
    }

    /// A mesma chave assina o passe: um passe nunca vale como dados.
    #[test]
    fn a_token_signed_for_the_pass_domain_is_not_data() {
        let kp = keypair();
        let token = sign_with(&kp, super::super::pass::PASS_DOMAIN, &payload());
        assert_eq!(verify_data(&token, kp.public_key().as_ref(), "pc-1", "lic_1", NOW), Err(DataError::BadSignature));
    }

    #[test]
    fn data_ends_with_its_pass_and_never_lasts_more_than_two_days() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let token = sign_with(&kp, DATA_DOMAIN, &payload());
        assert_eq!(verify_data(&token, &pk, "pc-1", "lic_1", NOW + 86_400), Err(DataError::Expired));
        let mut long = payload();
        long["exp"] = serde_json::json!(NOW + 30 * 86_400);
        let token = sign_with(&kp, DATA_DOMAIN, &long);
        assert!(verify_data(&token, &pk, "pc-1", "lic_1", NOW + MAX_OFFLINE_SECS - 61).is_ok());
        assert_eq!(verify_data(&token, &pk, "pc-1", "lic_1", NOW + MAX_OFFLINE_SECS), Err(DataError::Expired));
    }

    #[test]
    fn garbage_and_non_object_data_are_malformed() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        for token in ["", "abc", "a.b.c", "!!!.???"] {
            assert_eq!(verify_data(token, &pk, "pc-1", "lic_1", NOW), Err(DataError::Malformed), "{token:?}");
        }
        let mut list = payload();
        list["d"] = serde_json::json!([1, 2]);
        assert_eq!(verify_data(&sign_with(&kp, DATA_DOMAIN, &list), &pk, "pc-1", "lic_1", NOW), Err(DataError::Malformed));
        let mut v2 = payload();
        v2["v"] = serde_json::json!(2);
        assert_eq!(verify_data(&sign_with(&kp, DATA_DOMAIN, &v2), &pk, "pc-1", "lic_1", NOW), Err(DataError::UnsupportedVersion));
    }

    /// Token gerado pelo servidor de licenças (license.test.ts, "produces the
    /// data token the Rust side expects"): os dois lados batem byte a byte.
    #[test]
    fn data_signed_by_the_license_server_is_accepted() {
        const PUBLIC_KEY: &str = "79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664";
        const TOKEN: &str = "eyJ2IjoxLCJsaWQiOiJsaWNfdmVjdG9yIiwibSI6Im1hY2hpbmUtdmVjdG9yIiwiaWF0IjoxODAwMDAwMDAwLCJleHAiOjE4MDAxNzI4MDAsImR2IjoxLCJkIjp7ImZhc3RGbGFnUHJlc2V0cyI6eyJmcHMiOnsiRkludERlYnVnRm9yY2VNU0FBU2FtcGxlcyI6IjAifX19fQ.uukUW5aSx5HEy1F_7QdVT_ChafxlVcjr5iLO629xyNbb6jnxJD1yR-7Iocy3xbUBUmh9iS3Q7aRkPfGrxJT1AQ";
        let pk: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&PUBLIC_KEY[i * 2..i * 2 + 2], 16).unwrap()).collect();
        let got = verify_data(TOKEN, &pk, "machine-vector", "lic_vector", 1_800_000_100).unwrap();
        assert_eq!(
            for_screen(&got),
            serde_json::json!({ "version": 1, "fastFlagPresets": { "fps": { "FIntDebugForceMSAASamples": "0" } } })
        );
    }
}

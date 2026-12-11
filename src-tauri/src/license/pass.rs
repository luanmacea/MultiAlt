//! O passe da licença PRO: o que o servidor de licenças assina e o app confere.
//!
//! Formato: `base64url(payload JSON) "." base64url(assinatura Ed25519)`. A
//! assinatura cobre `PASS_DOMAIN` + a parte do payload **como texto base64**
//! (não o JSON reinterpretado), então não há ambiguidade de serialização entre
//! o Worker (TypeScript) e o Rust. O prefixo de domínio impede que uma
//! assinatura feita para outra coisa com a mesma chave valha como passe.
//!
//! Tudo aqui é puro: a chave pública, o relógio e a versão do app entram como
//! argumentos — é o que deixa os testes cobrirem cada recusa sem rede nem
//! Windows. Ver "Passe" em `docs/superpowers/specs/2026-11-12-pro-licensing-design.md`.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};

/// Prefixo assinado junto com o payload (separação de domínio).
pub const PASS_DOMAIN: &[u8] = b"multialt-pass-v1.";

/// Quanto o relógio do PC pode estar atrás do horário de emissão do servidor
/// antes de contar como relógio mexido (fuso errado e relógio sem sincronizar
/// acontecem; dias de diferença, não).
pub const CLOCK_SKEW_TOLERANCE_SECS: i64 = 24 * 60 * 60;

/// Quanto tempo, no máximo, um passe vale sem renovar, contado da emissão:
/// **2 dias** (14/11/2026; eram 7). O servidor emite com esse prazo
/// (`PASS_TTL` em server/license/src/app.ts); o app aplica o mesmo teto por
/// conta própria, então nem um passe antigo de 7 dias nem um servidor mal
/// configurado estendem o PRO sem internet.
pub const MAX_OFFLINE_SECS: i64 = 2 * 24 * 60 * 60;

/// Teto do payload: um passe tem uns 300 bytes; qualquer coisa muito maior é
/// lixo ou ataque, e não vale decodificar.
const MAX_PASS_LEN: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Plan {
    Week,
    Month,
    Lifetime,
}

/// O conteúdo assinado. Nomes curtos de propósito: o passe viaja em cabeçalho.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PassPayload {
    /// Versão do formato.
    pub v: u32,
    /// Id da licença no servidor (nunca a key).
    pub lid: String,
    /// Hash do PC para o qual o passe foi emitido (`machine::machine_id`).
    pub m: String,
    pub plan: Plan,
    /// Quando a licença vence (segundos Unix). `None` = vitalícia.
    #[serde(default)]
    pub lexp: Option<i64>,
    /// Quando este passe para de valer sem renovação (segundos Unix).
    pub pexp: i64,
    /// Emissão, pelo relógio do servidor (segundos Unix).
    pub iat: i64,
    /// Versão mínima do app que o servidor ainda aceita.
    pub minv: String,
    /// Nonce mandado pelo app no pedido; volta assinado.
    pub nonce: String,
    /// Key beta tester (versões de teste da PRO, docs/pro/beta-testers.md). O
    /// servidor só manda o campo quando é `true`; passe antigo = `false`. Só
    /// mostra a marca na tela: quem decide a entrega é o servidor.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub beta: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PassError {
    /// Não tem o formato de um passe.
    Malformed,
    /// A assinatura não confere com a chave do app.
    BadSignature,
    /// Versão de formato que este app não entende.
    UnsupportedVersion,
    /// O passe foi emitido para outro PC.
    WrongMachine,
    /// O relógio do PC voltou (ou está muito atrás do servidor).
    ClockTampered,
    /// A licença venceu.
    LicenseExpired,
    /// O passe precisa ser renovado no servidor.
    PassExpired,
    /// O servidor não aceita mais esta versão do app.
    VersionTooOld,
    /// Key suspensa por um pedido de reembolso (marca do servidor, não do passe).
    RefundRequested,
}

impl PassError {
    /// Código estável que vai para a tela (a tradução fica no frontend).
    pub fn code(&self) -> &'static str {
        match self {
            PassError::Malformed => "malformed",
            PassError::BadSignature => "bad_signature",
            PassError::UnsupportedVersion => "unsupported_version",
            PassError::WrongMachine => "wrong_machine",
            PassError::ClockTampered => "clock_tampered",
            PassError::LicenseExpired => "license_expired",
            PassError::PassExpired => "pass_expired",
            PassError::VersionTooOld => "version_too_old",
            PassError::RefundRequested => "refund_requested",
        }
    }
}

/// O que a conferência precisa saber do lado do app.
pub struct VerifyContext<'a> {
    /// Chave pública Ed25519 crua (32 bytes).
    pub public_key: &'a [u8],
    /// Id deste PC.
    pub machine: &'a str,
    /// Agora, em segundos Unix, pelo relógio do PC.
    pub now: i64,
    /// Maior horário já visto por este app (0 se nunca).
    pub last_seen: i64,
    /// Piso de hora confiável (`trusted_time.rs`): a maior hora ouvida de fora
    /// (respostas HTTPS, passe do servidor), 0 se nenhuma. Os prazos contam
    /// pelo maior entre ele, o relógio e o `last_seen`.
    pub trusted_floor: i64,
    /// Versão do app que está rodando.
    pub app_version: &'a str,
}

impl VerifyContext<'_> {
    /// O "agora" dos prazos: nunca anda para trás e não depende só do relógio
    /// do Windows (auditoria de 19/11/2026, L-01).
    pub fn effective_now(&self) -> i64 {
        self.now.max(self.trusted_floor).max(self.last_seen)
    }
}

/// `base64url(JSON) "." base64url(assinatura)` com a assinatura cobrindo
/// `domain` + a parte do JSON em base64: confere e devolve os bytes do JSON.
/// O domínio separa o passe dos dados das funções PRO (`data.rs`): a mesma
/// chave assina os dois, e um nunca vale como o outro.
pub(crate) fn verify_signed_json(token: &str, domain: &[u8], max_len: usize, public_key: &[u8]) -> Result<Vec<u8>, PassError> {
    let token = token.trim();
    if token.is_empty() || token.len() > max_len {
        return Err(PassError::Malformed);
    }
    let (payload_b64, sig_b64) = token.split_once('.').ok_or(PassError::Malformed)?;
    if payload_b64.is_empty() || sig_b64.is_empty() || sig_b64.contains('.') {
        return Err(PassError::Malformed);
    }
    let signature = URL_SAFE_NO_PAD.decode(sig_b64).map_err(|_| PassError::Malformed)?;
    if signature.len() != 64 {
        return Err(PassError::Malformed);
    }
    let mut signed = Vec::with_capacity(domain.len() + payload_b64.len());
    signed.extend_from_slice(domain);
    signed.extend_from_slice(payload_b64.as_bytes());
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, public_key)
        .verify(&signed, &signature)
        .map_err(|_| PassError::BadSignature)?;
    URL_SAFE_NO_PAD.decode(payload_b64).map_err(|_| PassError::Malformed)
}

/// A chave pública montada é a do servidor? Conferência guardada longe dos
/// pedaços (fiscalização v3, F-03; `mod.rs`, `public_key`): FNV-1a de 64 bits
/// dos 32 bytes contra um número fixo. Não é segredo nem cifra — só obriga quem
/// remenda o exe a achar e trocar também isto. Puro.
pub(crate) fn key_is_intact(key: &[u8; 32]) -> bool {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash == 0xa350_4d4b_aada_7b2e
}

/// Separa e confere a assinatura, sem olhar datas nem PC. Usado por quem só
/// precisa saber o que o passe diz (ex.: mostrar o plano de um passe vencido).
pub fn decode_signed(token: &str, public_key: &[u8]) -> Result<PassPayload, PassError> {
    let json = verify_signed_json(token, PASS_DOMAIN, MAX_PASS_LEN, public_key)?;
    let payload: PassPayload = serde_json::from_slice(&json).map_err(|_| PassError::Malformed)?;
    if payload.v != 1 {
        return Err(PassError::UnsupportedVersion);
    }
    Ok(payload)
}

/// Confere tudo: assinatura, PC, relógio, vencimentos e versão mínima.
///
/// A ordem importa para a mensagem: um passe de outro PC é "outro PC" mesmo
/// que também esteja vencido, e licença vencida vem antes de "renovar o passe"
/// (renovar não adianta).
pub fn verify(token: &str, ctx: &VerifyContext<'_>) -> Result<PassPayload, PassError> {
    let payload = decode_signed(token, ctx.public_key)?;
    if payload.m != ctx.machine {
        return Err(PassError::WrongMachine);
    }
    // O relógio do PC é comparado com o que já se sabe (emissão do servidor,
    // maior horário visto): muito atrás disso, está errado ou foi voltado.
    if ctx.now + CLOCK_SKEW_TOLERANCE_SECS < payload.iat
        || ctx.now + CLOCK_SKEW_TOLERANCE_SECS < ctx.last_seen
    {
        return Err(PassError::ClockTampered);
    }
    // Os prazos contam pelo "agora" que não volta: voltar o relógio dentro da
    // tolerância não estica o passe nem a licença.
    let now = ctx.effective_now();
    if let Some(lexp) = payload.lexp {
        if now >= lexp {
            return Err(PassError::LicenseExpired);
        }
    }
    if now >= payload.pexp.min(payload.iat.saturating_add(MAX_OFFLINE_SECS)) {
        return Err(PassError::PassExpired);
    }
    if version_below(ctx.app_version, &payload.minv) {
        return Err(PassError::VersionTooOld);
    }
    Ok(payload)
}

/// `current < minimum` em semver. Versão ilegível do lado do servidor não
/// trava ninguém (erro de quem publicou não pode tirar o PRO de quem pagou);
/// versão ilegível do app conta como velha.
fn version_below(current: &str, minimum: &str) -> bool {
    let Ok(min) = semver::Version::parse(minimum.trim().trim_start_matches('v')) else {
        return false;
    };
    match semver::Version::parse(current.trim().trim_start_matches('v')) {
        Ok(cur) => cur < min,
        Err(_) => true,
    }
}

#[cfg(test)]
mod license_pass_tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    const MACHINE: &str = "machine-a";
    const NOW: i64 = 1_800_000_000;

    fn keypair() -> Ed25519KeyPair {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    fn payload() -> PassPayload {
        PassPayload {
            v: 1,
            lid: "lic_1".into(),
            m: MACHINE.into(),
            plan: Plan::Month,
            lexp: Some(NOW + 20 * 86_400),
            pexp: NOW + 7 * 86_400,
            iat: NOW - 60,
            minv: "2.0.0".into(),
            nonce: "n1".into(),
            beta: false,
        }
    }

    fn sign(kp: &Ed25519KeyPair, p: &PassPayload) -> String {
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(p).unwrap());
        let mut signed = PASS_DOMAIN.to_vec();
        signed.extend_from_slice(body.as_bytes());
        format!("{body}.{}", URL_SAFE_NO_PAD.encode(kp.sign(&signed).as_ref()))
    }

    fn ctx<'a>(pk: &'a [u8]) -> VerifyContext<'a> {
        VerifyContext { public_key: pk, machine: MACHINE, now: NOW, last_seen: NOW - 3600, trusted_floor: 0, app_version: "2.1.0" }
    }

    #[test]
    fn a_valid_pass_is_accepted() {
        let kp = keypair();
        let token = sign(&kp, &payload());
        let got = verify(&token, &ctx(kp.public_key().as_ref())).unwrap();
        assert_eq!(got, payload());
    }

    #[test]
    fn a_pass_signed_by_another_key_is_refused() {
        let ours = keypair();
        let theirs = keypair();
        let token = sign(&theirs, &payload());
        assert_eq!(verify(&token, &ctx(ours.public_key().as_ref())), Err(PassError::BadSignature));
    }

    #[test]
    fn editing_the_payload_breaks_the_signature() {
        let kp = keypair();
        let token = sign(&kp, &payload());
        let (_, sig) = token.split_once('.').unwrap();
        let mut forged = payload();
        forged.plan = Plan::Lifetime;
        forged.lexp = None;
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&forged).unwrap());
        let tampered = format!("{body}.{sig}");
        assert_eq!(verify(&tampered, &ctx(kp.public_key().as_ref())), Err(PassError::BadSignature));
    }

    #[test]
    fn a_signature_without_the_domain_prefix_is_refused() {
        let kp = keypair();
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload()).unwrap());
        let sig = URL_SAFE_NO_PAD.encode(kp.sign(body.as_bytes()).as_ref());
        assert_eq!(
            verify(&format!("{body}.{sig}"), &ctx(kp.public_key().as_ref())),
            Err(PassError::BadSignature)
        );
    }

    #[test]
    fn garbage_is_malformed() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        for token in ["", "abc", "a.b.c", ".", "x.", ".y", "!!!.???"] {
            assert_eq!(verify(token, &ctx(&pk)), Err(PassError::Malformed), "{token:?}");
        }
        let huge = "a".repeat(MAX_PASS_LEN + 1);
        assert_eq!(verify(&huge, &ctx(&pk)), Err(PassError::Malformed));
    }

    #[test]
    fn a_pass_for_another_machine_is_refused() {
        let kp = keypair();
        let mut p = payload();
        p.m = "machine-b".into();
        assert_eq!(verify(&sign(&kp, &p), &ctx(kp.public_key().as_ref())), Err(PassError::WrongMachine));
    }

    #[test]
    fn an_expired_license_is_refused_even_with_a_fresh_pass() {
        let kp = keypair();
        let mut p = payload();
        p.lexp = Some(NOW - 1);
        assert_eq!(verify(&sign(&kp, &p), &ctx(kp.public_key().as_ref())), Err(PassError::LicenseExpired));
    }

    #[test]
    fn a_lifetime_license_never_expires_but_its_pass_does() {
        let kp = keypair();
        let mut p = payload();
        p.plan = Plan::Lifetime;
        p.lexp = None;
        let pk = kp.public_key().as_ref().to_vec();
        assert!(verify(&sign(&kp, &p), &ctx(&pk)).is_ok());
        p.pexp = NOW;
        assert_eq!(verify(&sign(&kp, &p), &ctx(&pk)), Err(PassError::PassExpired));
    }

    #[test]
    fn a_pass_past_its_offline_window_must_be_renewed() {
        let kp = keypair();
        let mut p = payload();
        p.pexp = NOW - 1;
        assert_eq!(verify(&sign(&kp, &p), &ctx(kp.public_key().as_ref())), Err(PassError::PassExpired));
    }

    /// O PRO aguenta 2 dias sem internet, contados da emissão — mesmo que o
    /// passe diga mais (um passe antigo de 7 dias, um servidor mal configurado).
    #[test]
    fn a_pass_is_good_for_two_days_offline_at_most() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let mut p = payload();
        p.iat = NOW - MAX_OFFLINE_SECS + 1;
        p.pexp = p.iat + 7 * 86_400;
        let mut c = ctx(&pk);
        c.last_seen = p.iat;
        assert!(verify(&sign(&kp, &p), &c).is_ok(), "1 s antes dos 2 dias ainda vale");
        p.iat = NOW - MAX_OFFLINE_SECS;
        p.pexp = p.iat + 7 * 86_400;
        assert_eq!(verify(&sign(&kp, &p), &c), Err(PassError::PassExpired));
        assert_eq!(MAX_OFFLINE_SECS, 2 * 86_400);
    }

    #[test]
    fn turning_the_clock_back_is_caught() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let token = sign(&kp, &payload());
        // Relógio dois dias atrás do maior horário já visto.
        let mut c = ctx(&pk);
        c.last_seen = NOW + 2 * 86_400;
        assert_eq!(verify(&token, &c), Err(PassError::ClockTampered));
        // Relógio dois dias atrás da emissão do servidor.
        let mut p = payload();
        p.iat = NOW + 2 * 86_400;
        p.pexp = NOW + 9 * 86_400;
        assert_eq!(verify(&sign(&kp, &p), &ctx(&pk)), Err(PassError::ClockTampered));
    }

    /// Auditoria de 19/11/2026, L-01: a key de 7 dias virava PRO sem fim voltando
    /// o relógio do Windows 23 h por dia (cabe na tolerância) com o servidor de
    /// licenças bloqueado. A hora ouvida de fora (o `Date` das respostas do
    /// Roblox) não volta com o relógio: o passe de 2 dias acaba em 2 dias.
    #[test]
    fn rolling_the_clock_back_every_day_does_not_stretch_the_pass() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let mut p = payload();
        p.iat = NOW;
        p.pexp = NOW + MAX_OFFLINE_SECS;
        let token = sign(&kp, &p);
        // Dia após dia de verdade; o relógio do PC nunca passa de iat + 47 h e
        // nunca fica mais de 23 h atrás do maior horário que o app anotou.
        for day in 2..10 {
            let real = NOW + day * 86_400;
            let c = VerifyContext {
                public_key: &pk,
                machine: MACHINE,
                now: NOW + 47 * 3600 - 23 * 3600,
                last_seen: NOW + 47 * 3600,
                trusted_floor: real,
                app_version: "2.1.0",
            };
            assert_eq!(verify(&token, &c), Err(PassError::PassExpired), "day {day}");
        }
        // Sem hora de fora (nada respondeu ainda nesta abertura), o maior
        // horário visto segura: o tempo não anda para trás.
        let mut c = ctx(&pk);
        c.now = NOW + 30 * 3600;
        c.last_seen = NOW + MAX_OFFLINE_SECS;
        assert_eq!(verify(&token, &c), Err(PassError::PassExpired));
        // A licença também: `lexp` conta pela hora de fora.
        p.lexp = Some(NOW + 86_400);
        let mut c = ctx(&pk);
        c.trusted_floor = NOW + 86_400;
        assert_eq!(verify(&sign(&kp, &p), &c), Err(PassError::LicenseExpired));
    }

    /// O piso só adianta: relógio certo e piso velho (resposta em cache, app
    /// recém-aberto) não mudam nada.
    #[test]
    fn an_older_trusted_time_changes_nothing() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let mut c = ctx(&pk);
        c.trusted_floor = NOW - 5 * 86_400;
        assert_eq!(verify(&sign(&kp, &payload()), &c).unwrap(), payload());
        assert_eq!(c.effective_now(), NOW);
    }

    #[test]
    fn a_few_hours_of_clock_drift_is_tolerated() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let mut p = payload();
        p.iat = NOW + 5 * 3600;
        let mut c = ctx(&pk);
        c.last_seen = NOW + 5 * 3600;
        assert!(verify(&sign(&kp, &p), &c).is_ok());
    }

    #[test]
    fn an_app_below_the_minimum_version_is_refused() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let mut p = payload();
        p.minv = "2.2.0".into();
        assert_eq!(verify(&sign(&kp, &p), &ctx(&pk)), Err(PassError::VersionTooOld));
        p.minv = "v2.1.0".into();
        assert!(verify(&sign(&kp, &p), &ctx(&pk)).is_ok());
    }

    #[test]
    fn an_unreadable_minimum_version_never_locks_a_paying_user_out() {
        let kp = keypair();
        let mut p = payload();
        p.minv = "".into();
        assert!(verify(&sign(&kp, &p), &ctx(kp.public_key().as_ref())).is_ok());
    }

    #[test]
    fn an_unknown_format_version_is_refused() {
        let kp = keypair();
        let mut p = payload();
        p.v = 2;
        assert_eq!(verify(&sign(&kp, &p), &ctx(kp.public_key().as_ref())), Err(PassError::UnsupportedVersion));
    }

    /// Passe gerado pelo servidor de licenças (server/license, teste "fixed
    /// vector"): o formato dos dois lados tem que bater byte a byte.
    #[test]
    fn a_pass_signed_by_the_license_server_is_accepted() {
        const PUBLIC_KEY: &str = "79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664";
        const TOKEN: &str = "eyJ2IjoxLCJsaWQiOiJsaWNfdmVjdG9yIiwibSI6Im1hY2hpbmUtdmVjdG9yIiwicGxhbiI6Im1vbnRoIiwibGV4cCI6MTkwMDAwMDAwMCwicGV4cCI6MTgwMDYwNDgwMCwiaWF0IjoxODAwMDAwMDAwLCJtaW52IjoiMi4wLjAiLCJub25jZSI6Im5vbmNlLXZlY3RvciJ9.inWkBP8_EUymP2KGDbmxA-NfrmsfG5X988Dn9SBD25df-jvaygUrO-tvGGO1K17W3RgfFRdq_hBNkQs3f7yWAQ";
        let pk: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&PUBLIC_KEY[i * 2..i * 2 + 2], 16).unwrap()).collect();
        let ctx = VerifyContext { public_key: &pk, machine: "machine-vector", now: 1_800_000_100, last_seen: 0, trusted_floor: 0, app_version: "2.1.0" };
        let p = verify(TOKEN, &ctx).unwrap();
        assert_eq!((p.lid.as_str(), p.plan, p.lexp, p.pexp, p.nonce.as_str()), ("lic_vector", Plan::Month, Some(1_900_000_000), 1_800_604_800, "nonce-vector"));
    }

    #[test]
    fn the_beta_tester_mark_is_read_and_old_passes_have_none() {
        let kp = keypair();
        let pk = kp.public_key().as_ref().to_vec();
        let mut p = payload();
        assert!(!verify(&sign(&kp, &p), &ctx(&pk)).unwrap().beta);
        // Sem a marca o JSON fica igual ao de antes (o vetor fixo do servidor continua valendo).
        assert!(!String::from_utf8(serde_json::to_vec(&p).unwrap()).unwrap().contains("beta"));
        p.beta = true;
        assert!(verify(&sign(&kp, &p), &ctx(&pk)).unwrap().beta);
    }

    #[test]
    fn error_codes_are_stable() {
        assert_eq!(PassError::WrongMachine.code(), "wrong_machine");
        assert_eq!(PassError::VersionTooOld.code(), "version_too_old");
    }
}

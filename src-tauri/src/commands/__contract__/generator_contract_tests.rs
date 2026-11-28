//! Contrato do lote B10 (gerador de contas pago, BloxGen).
//!
//! Spec: docs/gpl-rewrite/specs/B10-generator.md. Estes testes prendem o
//! comportamento de hoje pela superfície que a reescrita mantém: os comandos
//! Tauri que não precisam de `AppHandle` (`get_generator_status`,
//! `generator_test_key`) e os ganchos `b10_*` de `commands/generators.rs`
//! (§9 da spec). Nada aqui fala com a rede de verdade: o BloxGen e o
//! `validate_cookie` do Roblox respondem por um wiremock local.
//!
//! O mais grave é a §5 da spec (gravação da conta e da senha): ver os testes
//! `save_*`.

use super::*;
use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
use crate::data::accounts::{Account, AccountStore};
use wiremock::matchers::{body_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

// ---------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------

/// Base de um "BloxGen" falso só deste teste, no servidor compartilhado: cada
/// teste usa o seu prefixo, então os mocks nunca se cruzam.
async fn bloxgen(prefix: &str) -> (&'static MockServer, String) {
    let server = mock_server().await;
    (server, format!("{}/{}", server.uri(), prefix))
}

async fn mount_generate(server: &MockServer, prefix: &str, response: ResponseTemplate) {
    Mock::given(method("POST"))
        .and(path(format!("/{prefix}/api/generate")))
        .respond_with(response)
        .mount(server)
        .await;
}

async fn mount_balance(server: &MockServer, prefix: &str, response: ResponseTemplate) {
    Mock::given(method("GET"))
        .and(path(format!("/{prefix}/api/balance")))
        .respond_with(response)
        .mount(server)
        .await;
}

/// O `validate_cookie` do Roblox (`www/my/account/json`) para um cookie.
async fn mount_cookie_owner(cookie: &str, user_id: i64, name: &str) {
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/my/account/json")))
        .and(header("cookie", cookie_of(cookie)))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "UserId": user_id,
            "Name": name,
            "DisplayName": name,
        })))
        .mount(mock_server().await)
        .await;
}

async fn mount_cookie_rejected(cookie: &str) {
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/my/account/json")))
        .and(header("cookie", cookie_of(cookie)))
        .respond_with(ResponseTemplate::new(401))
        .mount(mock_server().await)
        .await;
}

fn temp_store(tag: &str) -> AccountStore {
    crate::data::crypto::init();
    let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
    AccountStore::new(std::env::temp_dir().join(format!("ram-b10-contract-{tag}-{nanos}.json")))
}

fn only(store: &AccountStore) -> Account {
    let all = store.get_all().unwrap();
    assert_eq!(all.len(), 1, "esperava uma conta, há {}", all.len());
    all.into_iter().next().unwrap()
}

async fn requests_with_cookie(cookie: &str) -> usize {
    let wanted = cookie_of(cookie);
    mock_server()
        .await
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| r.headers.get("cookie").and_then(|v| v.to_str().ok()) == Some(wanted.as_str()))
        .count()
}

async fn generate(prefix: &str, response: ResponseTemplate) -> serde_json::Value {
    let (server, base) = bloxgen(prefix).await;
    mount_generate(server, prefix, response).await;
    b10_generate_once("bloxgen", &base, "key", "alt").await.unwrap()
}

fn transient(message: &str) -> serde_json::Value {
    serde_json::json!({ "kind": "transient", "message": message })
}

fn fatal(message: &str) -> serde_json::Value {
    serde_json::json!({ "kind": "fatal", "message": message })
}

// ---------------------------------------------------------------------------
// §3 / §8 — get_generator_status sem sessão
// ---------------------------------------------------------------------------

#[test]
fn status_without_a_session_is_the_all_empty_payload() {
    // Nenhum teste deste binário abre sessão (start_generator exige AppHandle).
    let status = serde_json::to_value(get_generator_status().unwrap()).unwrap();
    assert_eq!(
        status,
        serde_json::json!({
            "active": false,
            "startedAtMs": null,
            "provider": "",
            "endpoint": "",
            "accountType": "",
            "extraDelaySeconds": 0,
            "targetGroup": "",
            "maxAccounts": 0,
            "phase": "",
            "nextAttemptAtMs": null,
            "totalGenerated": 0,
            "lastUsername": null,
            "lastUserId": null,
            "lastError": null,
            "lastGeneratedAtMs": null,
        })
    );
}

// ---------------------------------------------------------------------------
// §3 — argumentos de start_generator e o status que a sessão publica
// ---------------------------------------------------------------------------

#[test]
fn start_refuses_an_unknown_provider_and_names_it() {
    let err = b10_status_at_start("nope", "", "k", "", 1, "", 0, None, false, "").unwrap_err();
    assert_eq!(err, "Unknown generator provider: nope");
    // O nome sai minúsculo e sem espaços (é o que foi comparado).
    let err = b10_status_at_start("  OTHER ", "", "k", "", 1, "", 0, None, false, "").unwrap_err();
    assert_eq!(err, "Unknown generator provider: other");
    let err = b10_status_at_start("", "", "k", "", 1, "", 0, None, false, "").unwrap_err();
    assert_eq!(err, "Unknown generator provider: ");
}

#[test]
fn start_refuses_a_blank_api_key_after_the_provider_check() {
    for key in ["", "   ", "\t\n"] {
        let err = b10_status_at_start("bloxgen", "", key, "", 1, "", 0, None, false, "").unwrap_err();
        assert_eq!(err, "Type an API key first");
    }
    // Provedor errado vence a chave vazia.
    let err = b10_status_at_start("x", "", "", "", 1, "", 0, None, false, "").unwrap_err();
    assert_eq!(err, "Unknown generator provider: x");
}

#[test]
fn the_status_at_start_has_every_key_and_the_normalized_config() {
    let status = b10_status_at_start(
        "  BloxGen ",
        "  https://gen.example.test///  ",
        "  secret-key  ",
        "  +1 year old ",
        7,
        "  My Alts  ",
        25,
        Some(3),
        false,
        "",
    )
    .unwrap();
    assert_eq!(
        status,
        serde_json::json!({
            "active": true,
            "startedAtMs": 1_700_000_000_000_i64,
            "provider": "bloxgen",
            "endpoint": "https://gen.example.test",
            "accountType": "+1 year old",
            "extraDelaySeconds": 7,
            "targetGroup": "My Alts",
            "maxAccounts": 25,
            "phase": "starting",
            "nextAttemptAtMs": null,
            "totalGenerated": 0,
            "lastUsername": null,
            "lastUserId": null,
            "lastError": null,
            "lastGeneratedAtMs": null,
        })
    );
}

#[test]
fn the_status_never_carries_the_api_key() {
    let status = b10_status_at_start("bloxgen", "", "TOPSECRET-KEY", "", 1, "", 0, None, false, "").unwrap();
    assert!(!status.to_string().contains("TOPSECRET"), "{status}");
}

#[test]
fn blank_endpoint_and_type_fall_back_to_the_bloxgen_defaults() {
    for blank in ["", "   ", "/", "///"] {
        let status = b10_status_at_start("bloxgen", blank, "k", "  ", 1, "", 0, None, false, "").unwrap();
        assert_eq!(status["endpoint"], "https://core.bloxgen.net", "endpoint {blank:?}");
        assert_eq!(status["accountType"], "alt");
    }
}

#[test]
fn the_endpoint_in_the_status_only_loses_spaces_and_trailing_slashes() {
    // A troca de "/api/generate" colado só acontece na hora do pedido (§4.1).
    let status = b10_status_at_start("bloxgen", " http://h.test/api/generate/ ", "k", "", 1, "", 0, None, false, "")
        .unwrap();
    assert_eq!(status["endpoint"], "http://h.test/api/generate");
}

#[test]
fn numbers_are_clamped_and_the_group_is_trimmed_but_never_defaulted_here() {
    let status = b10_status_at_start("bloxgen", "", "k", "", -5, "   ", -3, None, false, "").unwrap();
    assert_eq!(status["extraDelaySeconds"], 0);
    assert_eq!(status["maxAccounts"], 0);
    // Grupo em branco fica "" no status; quem troca por "Default" é a gravação (§5).
    assert_eq!(status["targetGroup"], "");

    let status = b10_status_at_start("bloxgen", "", "k", "", 999_999, "", 10_000, None, false, "").unwrap();
    assert_eq!(status["extraDelaySeconds"], 3600);
    assert_eq!(status["maxAccounts"], 10_000);
}

// ---------------------------------------------------------------------------
// §3.3 — pausa extra (fixa ou Random) e orçamento de falhas
// ---------------------------------------------------------------------------

#[test]
fn the_extra_delay_is_whole_seconds_clamped_to_one_hour() {
    assert_eq!(b10_extra_delay_range_ms(0, false, ""), (0, 0));
    assert_eq!(b10_extra_delay_range_ms(1, false, ""), (1_000, 0));
    assert_eq!(b10_extra_delay_range_ms(-50, false, ""), (0, 0));
    assert_eq!(b10_extra_delay_range_ms(3_600, false, ""), (3_600_000, 0));
    assert_eq!(b10_extra_delay_range_ms(i64::MAX, false, ""), (3_600_000, 0));
    assert_eq!(b10_extra_delay_range_ms(i64::MIN, false, ""), (0, 0));
}

#[test]
fn the_random_top_only_exists_when_on_numeric_positive_and_above_the_minimum() {
    assert_eq!(b10_extra_delay_range_ms(5, false, "30").1, 0, "switch off");
    assert_eq!(b10_extra_delay_range_ms(5, true, "").1, 0, "no top");
    assert_eq!(b10_extra_delay_range_ms(5, true, "x").1, 0, "not a number");
    assert_eq!(b10_extra_delay_range_ms(5, true, "-9").1, 0, "negative");
    assert_eq!(b10_extra_delay_range_ms(5, true, "5").1, 0, "equal to the minimum");
    assert_eq!(b10_extra_delay_range_ms(5, true, "2").1, 0, "below the minimum");
    assert_eq!(b10_extra_delay_range_ms(5, true, " 30 ").1, 30_000);
    assert_eq!(b10_extra_delay_range_ms(5, true, "999999").1, 3_600_000, "same one-hour cap");
    // O mínimo preso a 0 conta: teto 1 s acima de um mínimo negativo vale.
    assert_eq!(b10_extra_delay_range_ms(-10, true, "1"), (0, 1_000));
}

#[test]
fn a_fixed_pause_always_rolls_the_minimum_and_a_range_rolls_inside_it() {
    for _ in 0..50 {
        assert_eq!(b10_roll_extra_delay_ms(5, false, "60"), 5_000);
        assert_eq!(b10_roll_extra_delay_ms(5, true, "5"), 5_000);
    }
    let rolls: Vec<i64> = (0..300).map(|_| b10_roll_extra_delay_ms(1, true, "60")).collect();
    assert!(rolls.iter().all(|v| (1_000..=60_000).contains(v)), "{rolls:?}");
    assert!(rolls.iter().any(|v| *v != rolls[0]), "a faixa tem que variar");
}

#[test]
fn the_failure_budget_stops_at_the_limit_and_zero_or_less_means_forever() {
    assert!(!b10_gives_up_after(1, 3));
    assert!(!b10_gives_up_after(2, 3));
    assert!(b10_gives_up_after(3, 3));
    assert!(b10_gives_up_after(4, 3));
    assert!(b10_gives_up_after(1, 1));
    assert!(!b10_gives_up_after(10_000, 0));
    assert!(!b10_gives_up_after(10_000, -1));
}

#[test]
fn a_transient_failure_waits_fifteen_seconds_before_the_extra_pause() {
    assert_eq!(B10_TRANSIENT_BACKOFF_MS, 15_000);
}

// ---------------------------------------------------------------------------
// §4.1 — pedido de conta ao BloxGen e a classificação da resposta
// ---------------------------------------------------------------------------

#[tokio::test]
async fn generate_posts_the_trimmed_key_and_the_type_as_json() {
    let prefix = "b10-gen-body";
    let (server, base) = bloxgen(prefix).await;
    Mock::given(method("POST"))
        .and(path(format!("/{prefix}/api/generate")))
        .and(body_json(serde_json::json!({ "apiKey": "BLOX-1", "type": "+30 days old" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": true,
            "data": { "username": "u", "password": "p", "cookie": "c", "id": 1 }
        })))
        .mount(server)
        .await;
    let out = b10_generate_once("bloxgen", &format!("  {base}/  "), "  BLOX-1  ", " +30 days old ")
        .await
        .unwrap();
    assert_eq!(out["kind"], "account");
}

#[tokio::test]
async fn generate_sends_alt_when_the_type_is_blank() {
    let prefix = "b10-gen-alt";
    let (server, base) = bloxgen(prefix).await;
    Mock::given(method("POST"))
        .and(path(format!("/{prefix}/api/generate")))
        .and(body_json(serde_json::json!({ "apiKey": "k", "type": "alt" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": true,
            "data": { "username": "u", "password": "p", "cookie": "c" }
        })))
        .mount(server)
        .await;
    let out = b10_generate_once("bloxgen", &base, "k", "   ").await.unwrap();
    assert_eq!(out["kind"], "account");
}

#[tokio::test]
async fn generate_accepts_an_endpoint_pasted_with_the_generate_path() {
    let prefix = "b10-gen-pasted";
    let (server, base) = bloxgen(prefix).await;
    mount_generate(
        server,
        prefix,
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": true,
            "data": { "username": "u", "password": "p", "cookie": "c", "id": 2 }
        })),
    )
    .await;
    for pasted in [format!("{base}/api/generate"), format!("{base}/api/generate/"), format!(" {base}/api/generate// ")] {
        let out = b10_generate_once("bloxgen", &pasted, "k", "alt").await.unwrap();
        assert_eq!(out["kind"], "account", "{pasted}");
    }
}

#[tokio::test]
async fn generate_refuses_bad_arguments_before_any_request() {
    assert_eq!(
        b10_generate_once("other", "http://127.0.0.1:1", "k", "alt").await.unwrap_err(),
        "Unknown generator provider: other"
    );
    assert_eq!(
        b10_generate_once("bloxgen", "http://127.0.0.1:1", "  ", "alt").await.unwrap_err(),
        "Type an API key first"
    );
}

#[tokio::test]
async fn a_200_with_success_and_data_is_an_account_with_every_field() {
    let out = generate(
        "b10-gen-ok",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": true,
            "data": {
                "username": "alt_42",
                "password": "hunter2:with:colons",
                "cookie": "_|WARNING:-DO-NOT-SHARE|_TOKEN",
                "id": 12345,
                "extra": "ignored"
            }
        })),
    )
    .await;
    assert_eq!(
        out,
        serde_json::json!({
            "kind": "account",
            "username": "alt_42",
            "password": "hunter2:with:colons",
            "cookie": "_|WARNING:-DO-NOT-SHARE|_TOKEN",
            "userId": 12345,
        })
    );
}

#[tokio::test]
async fn missing_fields_in_the_account_become_empty_and_no_id() {
    let out = generate(
        "b10-gen-sparse",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": true,
            "data": { "cookie": "only-cookie" }
        })),
    )
    .await;
    assert_eq!(
        out,
        serde_json::json!({ "kind": "account", "username": "", "password": "", "cookie": "only-cookie", "userId": null })
    );
}

#[tokio::test]
async fn an_account_without_a_cookie_is_transient() {
    let out = generate(
        "b10-gen-nocookie",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": true,
            "data": { "username": "u", "password": "p", "cookie": "", "id": 1 }
        })),
    )
    .await;
    assert_eq!(out, transient("Generated account did not include a cookie"));
}

#[tokio::test]
async fn success_without_data_is_transient() {
    let out = generate(
        "b10-gen-nodata",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": true })),
    )
    .await;
    assert_eq!(out, transient("API returned success but no account data"));
}

#[tokio::test]
async fn success_false_on_200_is_transient_with_message_then_error_then_a_default() {
    let out = generate(
        "b10-gen-msg",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": false, "message": "No stock available", "error": "ignored"
        })),
    )
    .await;
    assert_eq!(out, transient("No stock available"));

    let out = generate(
        "b10-gen-err",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": false, "error": "Out of balance" })),
    )
    .await;
    assert_eq!(out, transient("Out of balance"));

    // `success` ausente conta como false.
    let out = generate("b10-gen-none", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
    assert_eq!(out, transient("Account generation failed"));

    // Owner decision on spec §11 Q5: an empty `message` never hides `error`.
    let out = generate(
        "b10-gen-emptymsg",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": false, "message": "", "error": "x" })),
    )
    .await;
    assert_eq!(out, transient("x"));

    // Both blank: the default, never an empty message.
    let out = generate(
        "b10-gen-blankboth",
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": false, "message": " ", "error": "" })),
    )
    .await;
    assert_eq!(out, transient("Account generation failed"));
}

#[tokio::test]
async fn a_200_that_is_not_json_is_transient_with_a_body_snippet() {
    let out = generate("b10-gen-html", ResponseTemplate::new(200).set_body_string("  <html>nope</html>\n")).await;
    assert_eq!(out, transient("<html>nope</html>"));

    let out = generate("b10-gen-empty", ResponseTemplate::new(200).set_body_string("  \n ")).await;
    assert_eq!(out, transient("Empty response"));

    let long = "é".repeat(500);
    let out = generate("b10-gen-long", ResponseTemplate::new(200).set_body_string(long)).await;
    assert_eq!(out["message"].as_str().unwrap().chars().count(), 200);
}

#[tokio::test]
async fn a_429_with_time_remaining_is_a_cooldown_of_that_many_ms() {
    let out = generate(
        "b10-gen-429",
        ResponseTemplate::new(429).set_body_json(serde_json::json!({
            "success": false, "message": "Rate limited", "timeRemaining": 42_000
        })),
    )
    .await;
    assert_eq!(out, serde_json::json!({ "kind": "cooldown", "ms": 42_000 }));
}

#[tokio::test]
async fn a_429_without_a_positive_time_remaining_is_transient() {
    let out = generate(
        "b10-gen-429-zero",
        ResponseTemplate::new(429).set_body_json(serde_json::json!({ "message": "Slow down", "timeRemaining": 0 })),
    )
    .await;
    assert_eq!(out, transient("Slow down"));

    let out = generate(
        "b10-gen-429-none",
        ResponseTemplate::new(429).set_body_json(serde_json::json!({ "error": "Too many" })),
    )
    .await;
    assert_eq!(out, transient("Too many"));

    let out = generate("b10-gen-429-text", ResponseTemplate::new(429).set_body_string("slow")).await;
    assert_eq!(out, transient("slow"));
}

#[tokio::test]
async fn not_found_and_server_errors_are_transient() {
    for status in [404_u16, 500, 502, 503, 504] {
        let out = generate(
            &format!("b10-gen-{status}"),
            ResponseTemplate::new(status).set_body_json(serde_json::json!({ "error": "boom" })),
        )
        .await;
        assert_eq!(out, transient("boom"), "status {status}");
    }
}

#[tokio::test]
async fn any_other_status_is_fatal() {
    for status in [400_u16, 401, 402, 403, 405, 418, 501] {
        let out = generate(
            &format!("b10-gen-fatal-{status}"),
            ResponseTemplate::new(status).set_body_json(serde_json::json!({ "message": "Invalid API key" })),
        )
        .await;
        assert_eq!(out, fatal("Invalid API key"), "status {status}");
    }
}

#[tokio::test]
async fn an_error_status_message_skips_empty_values_and_falls_back_to_the_body() {
    // Fora do 200: a primeira não vazia entre message e error, senão o trecho do corpo (Q5).
    let out = generate(
        "b10-gen-401-err",
        ResponseTemplate::new(401).set_body_json(serde_json::json!({ "error": "Key expired" })),
    )
    .await;
    assert_eq!(out, fatal("Key expired"));

    let out = generate("b10-gen-401-text", ResponseTemplate::new(401).set_body_string(" denied ")).await;
    assert_eq!(out, fatal("denied"));

    let out = generate(
        "b10-gen-500-emptymsg",
        ResponseTemplate::new(500).set_body_string(r#"{"message":"","error":"e"}"#),
    )
    .await;
    assert_eq!(out, transient("e"));

    let out = generate(
        "b10-gen-500-blankboth",
        ResponseTemplate::new(500).set_body_string(r#"{"message":"","error":""}"#),
    )
    .await;
    assert_eq!(out, transient(r#"{"message":"","error":""}"#));

    let out = generate("b10-gen-500-blank", ResponseTemplate::new(500)).await;
    assert_eq!(out, transient("Empty response"));
}

#[tokio::test]
async fn a_connection_failure_is_transient_and_says_request_failed() {
    // Auditoria A-05 (20/11/2026): `http://` e rede local são recusados antes
    // do pedido (generator_endpoint_tests); a falha de conexão usa um https
    // que nunca resolve (`.invalid`, RFC 2606).
    let out = b10_generate_once("bloxgen", "https://multialt-b10.invalid", "k", "alt").await.unwrap();
    assert_eq!(out["kind"], "transient");
    assert!(out["message"].as_str().unwrap().starts_with("Request failed: "), "{out}");
}

// ---------------------------------------------------------------------------
// §4.2 — Test API key (generator_test_key)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_key_reads_the_balance_with_the_trimmed_key_header() {
    let prefix = "b10-bal-ok";
    let (server, base) = bloxgen(prefix).await;
    Mock::given(method("GET"))
        .and(path(format!("/{prefix}/api/balance")))
        .and(header("x-api-key", "BLOX-KEY"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "success": true, "data": { "balance": 12.5 }
        })))
        .mount(server)
        .await;
    let balance = generator_test_key(" BloxGen ".into(), format!("{base}/api/generate/"), "  BLOX-KEY ".into())
        .await
        .unwrap();
    assert_eq!(balance, 12.5);
}

#[tokio::test]
async fn test_key_refuses_bad_arguments_before_any_request() {
    assert_eq!(
        generator_test_key("nope".into(), "http://127.0.0.1:1".into(), "k".into()).await.unwrap_err(),
        "Unknown generator provider: nope"
    );
    for key in ["", "  "] {
        assert_eq!(
            generator_test_key("bloxgen".into(), "http://127.0.0.1:1".into(), key.into()).await.unwrap_err(),
            "Type an API key first"
        );
    }
}

#[tokio::test]
async fn test_key_errors_on_success_false_or_missing_balance() {
    let prefix = "b10-bal-false";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(
        server,
        prefix,
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": false, "error": "Unknown key" })),
    )
    .await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "Unknown key");

    let prefix = "b10-bal-nodata";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(server, prefix, ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": true })))
        .await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "Failed to read balance");

    let prefix = "b10-bal-msg";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(
        server,
        prefix,
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": false, "message": "Banned key", "error": "x" })),
    )
    .await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "Banned key");
}

#[tokio::test]
async fn test_key_a_success_without_json_returns_the_body_snippet() {
    let prefix = "b10-bal-html";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(server, prefix, ResponseTemplate::new(200).set_body_string("<html>hi</html>")).await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "<html>hi</html>");

    let prefix = "b10-bal-blank";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(server, prefix, ResponseTemplate::new(204)).await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "Empty response");
}

#[tokio::test]
async fn test_key_an_error_status_uses_the_message_or_says_the_status() {
    let prefix = "b10-bal-403";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(server, prefix, ResponseTemplate::new(403).set_body_string("forbidden")).await;
    assert_eq!(
        generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(),
        "Balance check failed (status 403)"
    );

    let prefix = "b10-bal-401";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(server, prefix, ResponseTemplate::new(401).set_body_json(serde_json::json!({ "error": "Bad key" })))
        .await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "Bad key");

    // Q5: uma `message` vazia não esconde o `error`.
    let prefix = "b10-bal-emptymsg";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(
        server,
        prefix,
        ResponseTemplate::new(500).set_body_json(serde_json::json!({ "message": "", "error": "e" })),
    )
    .await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "e");

    // As duas vazias: sobra o status.
    let prefix = "b10-bal-blankboth";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(
        server,
        prefix,
        ResponseTemplate::new(500).set_body_json(serde_json::json!({ "message": "", "error": "" })),
    )
    .await;
    assert_eq!(
        generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(),
        "Balance check failed (status 500)"
    );

    // Num 2xx recusado, também.
    let prefix = "b10-bal-2xx-emptymsg";
    let (server, base) = bloxgen(prefix).await;
    mount_balance(
        server,
        prefix,
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "success": false, "message": "", "error": "Bad key" })),
    )
    .await;
    assert_eq!(generator_test_key("bloxgen".into(), base, "k".into()).await.unwrap_err(), "Bad key");
}

#[tokio::test]
async fn test_key_a_connection_failure_says_request_failed() {
    // Auditoria A-05 (20/11/2026): endpoint `http://` ou da rede local é
    // recusado antes do pedido (generator_endpoint_tests); a falha de conexão
    // agora é testada com um https que nunca resolve (`.invalid`, RFC 2606).
    let err = generator_test_key("bloxgen".into(), "https://multialt-b10.invalid".into(), "k".into()).await.unwrap_err();
    assert!(err.starts_with("Request failed: "), "{err}");
}

// ---------------------------------------------------------------------------
// §5 — gravação da conta gerada (senha e cookie: o ponto mais grave)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn save_uses_the_identity_of_the_cookie_and_the_password_of_the_provider() {
    let cookie = "b10-save-new";
    mount_cookie_owner(cookie, 7001, "real_name").await;
    let store = temp_store("new");

    let saved = b10_save_generated(&store, cookie, "provider-pass", "provider_name", Some(7001), "  Alts  ", false)
        .await
        .unwrap();

    assert_eq!(saved, Some((7001, "real_name".to_string())));
    let a = only(&store);
    assert_eq!(a.user_id, 7001);
    assert_eq!(a.username, "real_name", "o nome vem do cookie, não do provedor");
    assert_eq!(a.security_token, cookie);
    assert_eq!(a.password, "provider-pass");
    assert!(a.password_history.is_empty());
    assert_eq!(a.group, "Alts", "grupo aparado");
    assert!(a.valid);
    assert_eq!(a.alias, "");
}

/// F-08 (fiscalização v3): a conta veio do provedor e a gravação recusou
/// (backup restaurado, antes de reiniciar). Usuário e senha vão para o arquivo
/// de resgate e para a tela; antes a senha só existia na memória e sumia.
#[tokio::test]
async fn save_with_writes_locked_rescues_the_generated_account() {
    let cookie = "b10-save-locked";
    mount_cookie_owner(cookie, 7040, "locked_owner").await;
    let store = temp_store("locked");
    store.lock_writes_until_restart("the account file was restored from a backup");

    let outcome = b10_save_generated_outcome(&store, cookie, "provider-pass", "x", Some(7040), "", false).await;

    let lost = match outcome {
        Err(GeneratorSaveError::NotStored(lost)) => lost,
        other => panic!("esperava NotStored, veio {other:?}"),
    };
    assert_eq!(lost.username, "locked_owner");
    assert_eq!(lost.password, "provider-pass");
    assert_eq!(lost.user_id, Some(7040));
    assert!(lost.reason.contains("restored from a backup"), "{}", lost.reason);
    let text = std::fs::read_to_string(store.unsaved_accounts_path()).unwrap();
    assert!(text.contains(&format!("\nlocked_owner:provider-pass:{cookie}\n")), "{text}");
    assert!(lost.rescue_file.is_some());
}

/// As recusas de propósito (cookie de outra conta, conta já salva) não são
/// conta perdida: nada vai para o resgate.
#[tokio::test]
async fn a_deliberate_refusal_is_not_rescued() {
    let cookie = "b10-save-refusal";
    mount_cookie_owner(cookie, 7041, "owner").await;
    let store = temp_store("refusal");
    let outcome = b10_save_generated_outcome(&store, cookie, "p", "x", Some(9998), "", false).await;
    assert!(matches!(outcome, Err(GeneratorSaveError::Refused(_))), "{outcome:?}");
    assert!(!store.unsaved_accounts_path().exists());
}

#[tokio::test]
async fn save_a_blank_target_group_goes_to_default() {
    let cookie = "b10-save-default";
    mount_cookie_owner(cookie, 7002, "n").await;
    let store = temp_store("default");
    b10_save_generated(&store, cookie, "p", "n", Some(7002), "   ", false).await.unwrap();
    assert_eq!(only(&store).group, "Default");
}

#[tokio::test]
async fn save_skips_an_account_whose_cookie_belongs_to_another_id_than_the_provider_claims() {
    // Owner decision on spec §11 Q2 (15/11/2026, CLAUDE.md password rule 3):
    // the password the provider sent is for the id it claims; when the cookie
    // opens another account, that password is not this account's. Skip it.
    let cookie = "b10-save-mismatch";
    mount_cookie_owner(cookie, 7003, "cookie_owner").await;
    let store = temp_store("mismatch");
    let err = b10_save_generated(&store, cookie, "p3", "claimed", Some(9999), "G", false).await.unwrap_err();
    assert!(err.contains("7003") && err.contains("9999"), "{err}");
    assert!(store.get_all().unwrap().is_empty());
}

#[tokio::test]
async fn save_without_a_claimed_id_takes_the_cookie_owner() {
    // No claim (missing, zero or negative id) = nothing to contradict the cookie.
    for (i, claimed) in [None, Some(0), Some(-3)].into_iter().enumerate() {
        let cookie = format!("b10-save-noclaim-{i}");
        mount_cookie_owner(&cookie, 7020 + i as i64, "owner").await;
        let store = temp_store(&format!("noclaim-{i}"));
        let saved = b10_save_generated(&store, &cookie, "p", "x", claimed, "", false).await.unwrap();
        assert_eq!(saved, Some((7020 + i as i64, "owner".to_string())), "case {i}");
        assert_eq!(only(&store).password, "p");
    }
}

#[tokio::test]
async fn save_refuses_an_account_that_is_already_saved_and_leaves_it_untouched() {
    // Owner decision on spec §11 Q3 (15/11/2026): a cookie of an account that
    // is already in the vault (the provider resold it) is refused, like the
    // free creator does (`cookie_is_from_a_saved_account`). Nothing changes:
    // cookie, name, password, history, group and alias stay as they were.
    let cookie = "b10-save-existing";
    mount_cookie_owner(cookie, 7004, "renamed").await;
    let store = temp_store("existing");
    let mut existing = Account::new("old-cookie".into(), "old_name".into(), 7004);
    existing.replace_password("old-pass");
    existing.group = "Mains".into();
    existing.alias = "my main".into();
    store.add(existing).unwrap();

    let err = b10_save_generated(&store, cookie, "new-pass", "x", Some(7004), "BloxGen", false).await.unwrap_err();

    assert!(err.contains("already saved"), "{err}");
    let a = only(&store);
    assert_eq!(a.password, "old-pass");
    assert!(a.password_history.is_empty());
    assert_eq!(a.security_token, "old-cookie");
    assert_eq!(a.username, "old_name");
    assert_eq!(a.group, "Mains");
    assert_eq!(a.alias, "my main");
}

#[tokio::test]
async fn save_refuses_an_already_saved_account_even_with_an_empty_provider_password() {
    let cookie = "b10-save-emptypass";
    mount_cookie_owner(cookie, 7005, "n5").await;
    let store = temp_store("emptypass");
    let mut existing = Account::new("c".into(), "n5".into(), 7005);
    existing.replace_password("kept");
    store.add(existing).unwrap();

    b10_save_generated(&store, cookie, "", "n5", Some(7005), "", false).await.unwrap_err();

    let a = only(&store);
    assert_eq!(a.password, "kept");
    assert_eq!(a.security_token, "c");
    assert!(a.password_history.is_empty());
}

#[tokio::test]
async fn save_a_new_account_without_a_password_is_saved_with_an_empty_one() {
    let cookie = "b10-save-nopass";
    mount_cookie_owner(cookie, 7006, "n6").await;
    let store = temp_store("nopass");
    b10_save_generated(&store, cookie, "", "n6", None, "", false).await.unwrap();
    let a = only(&store);
    assert_eq!(a.password, "");
    assert_eq!(a.user_id, 7006);
}

#[tokio::test]
async fn save_a_rejected_cookie_without_a_provider_identity_is_an_error_and_saves_nothing() {
    let store = temp_store("rejected");
    for (i, (id, name)) in [(None, "name"), (Some(0), "name"), (Some(-1), "name"), (Some(7007), "")].into_iter().enumerate() {
        let cookie = format!("b10-save-rejected-{i}");
        mount_cookie_rejected(&cookie).await;
        let err = b10_save_generated(&store, &cookie, "p", name, id, "", false).await.unwrap_err();
        assert_eq!(err, "Generated cookie failed validation: Invalid cookie (status 401)", "case {i}");
    }
    assert!(store.get_all().unwrap().is_empty());
}

#[tokio::test]
async fn save_a_rejected_cookie_is_never_saved_even_with_a_provider_identity() {
    // Owner decision on spec §11 Q1 (15/11/2026, CLAUDE.md password rule 3):
    // a cookie Roblox refuses proves nothing about whose account it is, so the
    // provider's id/name are not a fallback. Nothing is saved and the attempt
    // counts as a failure.
    let cookie = "b10-save-fallback";
    mount_cookie_rejected(cookie).await;
    let store = temp_store("fallback");
    let err = b10_save_generated(&store, cookie, "fp", "prov_name", Some(7008), "", false).await.unwrap_err();
    assert_eq!(err, "Generated cookie failed validation: Invalid cookie (status 401)");
    assert!(store.get_all().unwrap().is_empty());
}

#[tokio::test]
async fn save_a_rejected_cookie_never_touches_the_saved_account_with_the_claimed_id() {
    // Q1: the provider claims an id that is already saved; the dead cookie
    // must not replace that account's cookie nor push its password away.
    let cookie = "b10-save-fallback-existing";
    mount_cookie_rejected(cookie).await;
    let store = temp_store("fallback-existing");
    let mut existing = Account::new("kept-cookie".into(), "kept_name".into(), 7011);
    existing.replace_password("kept-pass");
    store.add(existing).unwrap();

    b10_save_generated(&store, cookie, "provider-pass", "kept_name", Some(7011), "", false)
        .await
        .unwrap_err();

    let a = only(&store);
    assert_eq!(a.security_token, "kept-cookie");
    assert_eq!(a.password, "kept-pass");
    assert!(a.password_history.is_empty());
}

#[tokio::test]
async fn save_a_cookie_that_names_no_valid_user_saves_nothing() {
    // Q1: Roblox answered, but without a real account behind the cookie.
    let cookie = "b10-save-no-user";
    mount_cookie_owner(cookie, 0, "").await;
    let store = temp_store("no-user");
    let err = b10_save_generated(&store, cookie, "p", "prov", Some(7012), "", false).await.unwrap_err();
    assert!(err.starts_with("Generated cookie failed validation: "), "{err}");
    assert!(store.get_all().unwrap().is_empty());
}

#[tokio::test]
async fn save_after_stop_saves_nothing_and_never_asks_roblox() {
    let cookie = "b10-save-stopped";
    mount_cookie_owner(cookie, 7009, "n9").await;
    let store = temp_store("stopped");
    let saved = b10_save_generated(&store, cookie, "p", "n9", Some(7009), "", true).await.unwrap();
    assert_eq!(saved, None);
    assert!(store.get_all().unwrap().is_empty());
    assert_eq!(requests_with_cookie(cookie).await, 0, "parado não valida o cookie");
}

#[tokio::test]
async fn save_validates_the_cookie_once_per_account() {
    let cookie = "b10-save-once";
    mount_cookie_owner(cookie, 7010, "n10").await;
    let store = temp_store("once");
    b10_save_generated(&store, cookie, "p", "n10", Some(7010), "", false).await.unwrap();
    assert_eq!(requests_with_cookie(cookie).await, 1);
}

/// A trava de `model.rs` (`every_write_of_a_saved_password_goes_through_replace_password`)
/// lista a única escrita direta de senha deste arquivo, numa conta **nova**.
/// A reescrita mantém a gravação por `Account::new` + `AccountStore::add` (que
/// leva conta existente a `replace_password`) e não cria outra escrita.
#[test]
fn the_generator_writes_a_password_in_exactly_one_place() {
    let src = include_str!("../generators.rs");
    let production = src.split("#[cfg(test)]").next().unwrap_or("");
    let writes: Vec<&str> = production
        .lines()
        .map(str::trim)
        .filter(|l| !l.starts_with("//") && l.contains(".password = "))
        .collect();
    assert_eq!(writes, vec!["model.password = account.password.clone();"]);
}

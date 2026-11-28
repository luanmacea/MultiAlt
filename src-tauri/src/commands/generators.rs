// Paid account generator (BloxGen). Spec: docs/gpl-rewrite/specs/B10-generator.md.
//
// One session at a time asks the provider for ready-made accounts, saves each
// one in the vault and publishes its progress to the screen (`generator-status`,
// `generator-account-added`, `generator-stopped`). The only thing written to
// disk is the generated account, and it goes through `AccountStore::add` so a
// stored password is never lost (CLAUDE.md, "Senha guardada nunca se perde").
//
// This file is pulled into the crate root by `include!` in lib.rs, so it has no
// `use` lines of its own: everything outside it is named by its full path, and
// every item carries a `generator` prefix to stay unique at the root.

const GENERATOR_PROVIDER_BLOXGEN: &str = "bloxgen";
const GENERATOR_DEFAULT_ENDPOINT: &str = "https://core.bloxgen.net";
const GENERATOR_DEFAULT_ACCOUNT_TYPE: &str = "alt";
const GENERATOR_DEFAULT_GROUP: &str = "Default";
/// Path the BloxGen docs show; people paste the whole URL into the endpoint.
const GENERATOR_GENERATE_PATH: &str = "/api/generate";
const GENERATOR_BALANCE_PATH: &str = "/api/balance";
/// Upper bound of the extra pause, in seconds (one hour).
const GENERATOR_EXTRA_DELAY_CAP_SECONDS: i64 = 3_600;
/// `Generator.MaxConsecutiveFailures` when the INI has nothing readable.
const GENERATOR_DEFAULT_FAILURE_BUDGET: i64 = 3;
/// Wait after a transient failure, before the extra pause is added.
const GENERATOR_RETRY_AFTER_FAILURE_MS: i64 = 15_000;
/// How often an interruptible wait looks at the stop flag.
const GENERATOR_STOP_CHECK_MS: i64 = 250;
/// How long `start_generator` lets the previous session wind down.
const GENERATOR_PREVIOUS_SESSION_GRACE_MS: u64 = 2_000;
/// How much of a body that is not the expected JSON goes into a message.
const GENERATOR_BODY_SNIPPET_CHARS: usize = 200;

// ---------------------------------------------------------------------------
// Status published to the screen and to scripts (never holds the API key)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GeneratorStatus {
    active: bool,
    started_at_ms: Option<i64>,
    provider: String,
    endpoint: String,
    account_type: String,
    extra_delay_seconds: i64,
    target_group: String,
    max_accounts: i64,
    phase: String,
    next_attempt_at_ms: Option<i64>,
    total_generated: i64,
    last_username: Option<String>,
    last_user_id: Option<i64>,
    last_error: Option<String>,
    last_generated_at_ms: Option<i64>,
}

fn generator_now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

// ---------------------------------------------------------------------------
// Session configuration: validation and normalization of the start arguments
// ---------------------------------------------------------------------------

/// What one session runs with. Copied once at start: editing the INI while it
/// runs does not change it.
#[derive(Debug, Clone, PartialEq)]
struct GeneratorConfig {
    endpoint: String,
    api_key: String,
    account_type: String,
    /// The minimum extra pause, in ms.
    extra_delay_min_ms: i64,
    /// The top of the random extra pause, in ms; 0 = the pause is fixed.
    extra_delay_max_ms: i64,
    target_group: String,
    max_accounts: i64,
    /// Give up after this many failures in a row; 0 = never.
    failure_budget: i64,
}

/// The three keys the backend reads from the INI itself (the rest arrives as
/// arguments of `start_generator`).
#[derive(Debug, Clone, Default)]
struct GeneratorIniKnobs {
    max_consecutive_failures: Option<i64>,
    extra_delay_random: bool,
    extra_delay_max_raw: String,
}

impl GeneratorIniKnobs {
    fn read(settings: &SettingsStore) -> Self {
        Self {
            max_consecutive_failures: settings
                .get_string("Generator", "MaxConsecutiveFailures")
                .trim()
                .parse::<i64>()
                .ok(),
            extra_delay_random: settings.get_bool("Generator", "ExtraDelayRandom"),
            extra_delay_max_raw: settings.get_string("Generator", "ExtraDelayMaxSeconds"),
        }
    }
}

/// Refuses an unknown provider first, then a blank key. Returns the trimmed key.
fn generator_check_provider_and_key(provider: &str, api_key: &str) -> Result<String, String> {
    let provider = provider.trim().to_lowercase();
    if provider != GENERATOR_PROVIDER_BLOXGEN {
        return Err(format!("Unknown generator provider: {provider}"));
    }
    let key = api_key.trim();
    if key.is_empty() {
        return Err("Type an API key first".to_string());
    }
    Ok(key.to_string())
}

/// The endpoint as the status shows it: no outer spaces, no trailing slashes,
/// and the BloxGen address when nothing is left.
fn generator_normalize_endpoint(endpoint: &str) -> String {
    let cleaned = endpoint.trim().trim_end_matches('/');
    if cleaned.is_empty() {
        GENERATOR_DEFAULT_ENDPOINT.to_string()
    } else {
        cleaned.to_string()
    }
}

/// The root every request is built on: the normalized endpoint without a
/// pasted `/api/generate` (and the slashes left before it).
fn generator_base_url(endpoint: &str) -> String {
    let normalized = generator_normalize_endpoint(endpoint);
    match normalized.strip_suffix(GENERATOR_GENERATE_PATH) {
        Some(root) => generator_normalize_endpoint(root),
        None => normalized,
    }
}

fn generator_clamp_delay_seconds(seconds: i64) -> i64 {
    seconds.clamp(0, GENERATOR_EXTRA_DELAY_CAP_SECONDS)
}

/// `(minimum, top)` of the extra pause in ms; a top of 0 means a fixed pause.
fn generator_extra_delay_range(extra_delay_seconds: i64, random_on: bool, max_raw: &str) -> (i64, i64) {
    let min_ms = generator_clamp_delay_seconds(extra_delay_seconds) * 1_000;
    let top_ms = crate::data::random_timing::max_from_settings(random_on, max_raw)
        .map(|seconds| generator_clamp_delay_seconds(i64::try_from(seconds).unwrap_or(i64::MAX)) * 1_000)
        .filter(|top| *top > min_ms)
        .unwrap_or(0);
    (min_ms, top_ms)
}

/// One extra pause: the minimum when fixed, otherwise a value in [min, top].
fn generator_roll_extra_delay(min_ms: i64, top_ms: i64) -> i64 {
    if top_ms <= min_ms {
        return min_ms;
    }
    let span = crate::data::random_timing::Span::new(min_ms.max(0) as u64, Some(top_ms as u64));
    i64::try_from(span.pick()).unwrap_or(top_ms)
}

/// `true` when the failures in a row have used up the budget (0 = never).
fn generator_budget_spent(consecutive_failures: i64, budget: i64) -> bool {
    budget > 0 && consecutive_failures >= budget
}

#[allow(clippy::too_many_arguments)]
fn generator_build_config(
    provider: &str,
    endpoint: &str,
    api_key: &str,
    account_type: &str,
    extra_delay_seconds: i64,
    target_group: &str,
    max_accounts: i64,
    knobs: &GeneratorIniKnobs,
) -> Result<GeneratorConfig, String> {
    let api_key = generator_check_provider_and_key(provider, api_key)?;
    let account_type = match account_type.trim() {
        "" => GENERATOR_DEFAULT_ACCOUNT_TYPE.to_string(),
        other => other.to_string(),
    };
    let (extra_delay_min_ms, extra_delay_max_ms) =
        generator_extra_delay_range(extra_delay_seconds, knobs.extra_delay_random, &knobs.extra_delay_max_raw);
    Ok(GeneratorConfig {
        endpoint: generator_normalize_endpoint(endpoint),
        api_key,
        account_type,
        extra_delay_min_ms,
        extra_delay_max_ms,
        target_group: target_group.trim().to_string(),
        max_accounts: max_accounts.max(0),
        failure_budget: knobs
            .max_consecutive_failures
            .unwrap_or(GENERATOR_DEFAULT_FAILURE_BUDGET)
            .max(0),
    })
}

/// The status a session publishes the moment it opens.
fn generator_opening_status(config: &GeneratorConfig, started_at_ms: i64) -> GeneratorStatus {
    GeneratorStatus {
        active: true,
        started_at_ms: Some(started_at_ms),
        provider: GENERATOR_PROVIDER_BLOXGEN.to_string(),
        endpoint: config.endpoint.clone(),
        account_type: config.account_type.clone(),
        extra_delay_seconds: config.extra_delay_min_ms / 1_000,
        target_group: config.target_group.clone(),
        max_accounts: config.max_accounts,
        phase: "starting".to_string(),
        ..GeneratorStatus::default()
    }
}

// ---------------------------------------------------------------------------
// BloxGen over HTTP
// ---------------------------------------------------------------------------

/// What came back from the provider for one account request.
#[derive(Debug, Clone, PartialEq)]
enum GeneratorReply {
    Account(GeneratorAccount),
    /// The provider asked to wait this many ms (not a failure).
    Cooldown(i64),
    /// Worth trying again after a while.
    Transient(String),
    /// Trying again will not help (bad key, no balance...).
    Fatal(String),
}

/// An account as the provider handed it over. Its identity is only a claim:
/// what is saved comes from the cookie (see `generator_save_account`).
#[derive(Debug, Clone, PartialEq)]
struct GeneratorAccount {
    username: String,
    password: String,
    cookie: String,
    user_id: Option<i64>,
}

/// The project's client: 10 s to connect, 30 s for the whole request (spec Q9).
fn generator_http_client() -> Result<reqwest::Client, String> {
    // Um redirecionamento passa pela mesma regra do endpoint: um BloxGen (ou
    // quem se passa por ele) não leva a chave para a rede local nem para http.
    let redirects = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 10 {
            attempt.error("Too many redirects")
        } else if let Some(reason) = generator_endpoint_refusal(attempt.url().as_str()) {
            attempt.error(reason)
        } else {
            attempt.follow()
        }
    });
    crate::api::http_client::builder()
        .redirect(redirects)
        .build()
        .map_err(|e| format!("Request failed: {e}"))
}

/// IPv4 que não é da internet: loopback, rede privada, link-local (inclui o
/// 169.254.169.254 das nuvens), CGNAT, `0.x`, broadcast e multicast.
fn generator_ipv4_is_local(ip: std::net::Ipv4Addr) -> bool {
    let [first, second, ..] = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || first == 0
        || (first == 100 && (second & 0xC0) == 64)
}

/// IPv6 que não é da internet: loopback, `::`, ULA (`fc00::/7`), link-local
/// (`fe80::/10`), multicast e o IPv4 mapeado que for local.
fn generator_ipv6_is_local(ip: std::net::Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return generator_ipv4_is_local(v4);
    }
    let first = ip.segments()[0];
    ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || (first & 0xFE00) == 0xFC00 || (first & 0xFFC0) == 0xFE80
}

/// Por que este endereço não pode receber a chave do BloxGen (auditoria A-05),
/// ou `None` se pode: só `https://` de um host público. Um endpoint próprio
/// (proxy) continua valendo desde que seja https e esteja na internet;
/// `localhost`, IP de rede local e `http://` são recusados — a chave iria em
/// claro, e um script JS conseguiria usar o Rust para alcançar a rede local.
/// (Um nome público que resolve para IP local não é pego aqui.)
fn generator_endpoint_refusal(url: &str) -> Option<String> {
    if generator_is_test_mock(url) {
        return None;
    }
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return Some("The generator endpoint is not a valid address".to_string());
    };
    if parsed.scheme() != "https" {
        return Some("The generator endpoint must start with https:// (the API key would travel unencrypted)".to_string());
    }
    let Some(host) = parsed.host_str() else {
        return Some("The generator endpoint is not a valid address".to_string());
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let local = match bare.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => generator_ipv4_is_local(ip),
        Ok(std::net::IpAddr::V6(ip)) => generator_ipv6_is_local(ip),
        Err(_) => host == "localhost" || host.ends_with(".localhost"),
    };
    local.then(|| "The generator endpoint must be an internet address, not this PC or the local network".to_string())
}

/// Nos testes, o servidor wiremock compartilhado (`http://127.0.0.1:<porta>`)
/// faz o papel do BloxGen; só ele escapa da regra. Fora dos testes, sempre
/// `false` (sem atributo `cfg` aqui: o contrato B10 lê a parte de produção
/// deste arquivo até o primeiro deles).
fn generator_is_test_mock(url: &str) -> bool {
    if !cfg!(test) {
        return false;
    }
    let probe = crate::api::endpoints::host("generator");
    match probe.strip_suffix("/generator") {
        Some(base) => url == base || url.starts_with(&format!("{base}/")),
        None => false,
    }
}

/// The body as a message: trimmed, at most 200 characters, never empty.
fn generator_body_snippet(body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        "Empty response".to_string()
    } else {
        trimmed.chars().take(GENERATOR_BODY_SNIPPET_CHARS).collect()
    }
}

/// The body as a JSON object, or `None` when it is anything else.
fn generator_json_object(body: &str) -> Option<serde_json::Map<String, serde_json::Value>> {
    match serde_json::from_str::<serde_json::Value>(body) {
        Ok(serde_json::Value::Object(map)) => Some(map),
        _ => None,
    }
}

fn generator_text<'a>(map: &'a serde_json::Map<String, serde_json::Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(serde_json::Value::as_str)
}

fn generator_number(map: &serde_json::Map<String, serde_json::Value>, key: &str) -> Option<i64> {
    let value = map.get(key)?;
    value.as_i64().or_else(|| value.as_f64().map(|f| f as i64))
}

/// The provider's own explanation: `message`, else `error`. A blank one is
/// skipped, so an empty `message` never hides the `error` (owner decision on
/// spec Q5).
fn generator_provider_message(map: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    ["message", "error"]
        .into_iter()
        .filter_map(|key| generator_text(map, key))
        .find(|text| !text.trim().is_empty())
        .map(str::to_string)
}

/// The data object of a reply, when there is one.
fn generator_reply_data(
    map: &serde_json::Map<String, serde_json::Value>,
) -> Option<&serde_json::Map<String, serde_json::Value>> {
    map.get("data").and_then(serde_json::Value::as_object)
}

/// Reads what `POST /api/generate` answered.
fn generator_read_generate_reply(status: u16, body: &str) -> GeneratorReply {
    let json = generator_json_object(body);

    if status == 200 {
        let Some(map) = json else {
            return GeneratorReply::Transient(generator_body_snippet(body));
        };
        let succeeded = map.get("success").and_then(serde_json::Value::as_bool).unwrap_or(false);
        if !succeeded {
            return GeneratorReply::Transient(
                generator_provider_message(&map).unwrap_or_else(|| "Account generation failed".to_string()),
            );
        }
        let Some(data) = generator_reply_data(&map) else {
            return GeneratorReply::Transient("API returned success but no account data".to_string());
        };
        let cookie = generator_text(data, "cookie").unwrap_or("").to_string();
        if cookie.is_empty() {
            return GeneratorReply::Transient("Generated account did not include a cookie".to_string());
        }
        return GeneratorReply::Account(GeneratorAccount {
            username: generator_text(data, "username").unwrap_or("").to_string(),
            password: generator_text(data, "password").unwrap_or("").to_string(),
            cookie,
            user_id: generator_number(data, "id"),
        });
    }

    let message = json
        .as_ref()
        .and_then(generator_provider_message)
        .unwrap_or_else(|| generator_body_snippet(body));

    match status {
        429 => match json.as_ref().and_then(|m| generator_number(m, "timeRemaining")) {
            Some(wait_ms) if wait_ms > 0 => GeneratorReply::Cooldown(wait_ms),
            _ => GeneratorReply::Transient(message),
        },
        404 | 500 | 502 | 503 | 504 => GeneratorReply::Transient(message),
        _ => GeneratorReply::Fatal(message),
    }
}

/// Asks the provider for one account.
async fn generator_request_account(config: &GeneratorConfig) -> GeneratorReply {
    let base = generator_base_url(&config.endpoint);
    if let Some(reason) = generator_endpoint_refusal(&base) {
        return GeneratorReply::Fatal(reason);
    }
    let client = match generator_http_client() {
        Ok(client) => client,
        Err(message) => return GeneratorReply::Transient(message),
    };
    let url = format!("{base}{GENERATOR_GENERATE_PATH}");
    let payload = serde_json::json!({ "apiKey": config.api_key, "type": config.account_type });
    let response = match client.post(url).json(&payload).send().await {
        Ok(response) => response,
        Err(e) => return GeneratorReply::Transient(format!("Request failed: {e}")),
    };
    let status = response.status().as_u16();
    let body = response.text().await;
    body.map_or_else(
        |e| GeneratorReply::Transient(format!("Request failed: {e}")),
        |text| generator_read_generate_reply(status, &text),
    )
}

/// Reads what `GET /api/balance` answered.
fn generator_read_balance_reply(status: u16, body: &str) -> Result<f64, String> {
    let json = generator_json_object(body);

    if !(200..300).contains(&status) {
        return Err(json
            .as_ref()
            .and_then(generator_provider_message)
            .unwrap_or_else(|| format!("Balance check failed (status {status})")));
    }

    let Some(map) = json else {
        return Err(generator_body_snippet(body));
    };
    let succeeded = map.get("success").and_then(serde_json::Value::as_bool).unwrap_or(false);
    match generator_reply_data(&map) {
        Some(data) if succeeded => Ok(data.get("balance").and_then(serde_json::Value::as_f64).unwrap_or(0.0)),
        _ => Err(generator_provider_message(&map).unwrap_or_else(|| "Failed to read balance".to_string())),
    }
}

// ---------------------------------------------------------------------------
// Saving a generated account (the password lives here: handle with care)
// ---------------------------------------------------------------------------

/// Logs why a generated account was not saved and hands the reason back (it
/// becomes the session's `lastError`). Never logs the cookie or the password.
fn generator_refuse(reason: &str) -> String {
    eprintln!("[generator] account not saved: {reason}");
    reason.to_string()
}

/// Why a generated account did not end up in the vault.
#[derive(Debug, Clone, PartialEq)]
enum GeneratorSaveError {
    /// Refused on purpose (a cookie that opens nobody or another account, or an
    /// account already saved): the round failed and nothing was written.
    Refused(String),
    /// The account is real and its own, but the vault refused the write
    /// (F-08). It was written to the rescue file before this was returned.
    NotStored(crate::data::accounts::UnsavedAccount),
}

impl GeneratorSaveError {
    fn message(&self) -> String {
        match self {
            Self::Refused(message) => message.clone(),
            Self::NotStored(lost) => generator_not_stored_message(lost),
        }
    }
}

/// The session's `lastError` for an account that was created and not saved.
/// Names the rescue file (or says it could not be written); never carries the
/// password, because scripts can read the status.
fn generator_not_stored_message(lost: &crate::data::accounts::UnsavedAccount) -> String {
    match &lost.rescue_file {
        Some(file) => format!(
            "Generated account {} was created but could not be saved: {}. Its username and password were written to {file}. Restart the app and import that file.",
            lost.username, lost.reason
        ),
        None => format!(
            "Generated account {} was created but could not be saved: {}. The rescue file could not be written either ({}): copy its username and password from the warning now.",
            lost.username,
            lost.reason,
            lost.rescue_error.as_deref().unwrap_or("unknown error")
        ),
    }
}

/// Saves one generated account. `Ok(None)` = the session was stopped and
/// nothing was written; `Err(Refused)` = this attempt failed and nothing was
/// written; `Err(NotStored)` = the vault refused the write and the account
/// went to the rescue file instead.
///
/// The cookie decides whose account it is, and the only write is a brand-new
/// `Account` handed to `AccountStore::add`, which routes an existing id
/// through `Account::replace_password`.
async fn generator_save_account(
    store: &AccountStore,
    account: &GeneratorAccount,
    target_group: &str,
    stop: &std::sync::atomic::AtomicBool,
) -> Result<Option<(i64, String)>, GeneratorSaveError> {
    use std::sync::atomic::Ordering;
    let refuse = |reason: &str| GeneratorSaveError::Refused(generator_refuse(reason));

    if stop.load(Ordering::SeqCst) {
        return Ok(None);
    }

    // Only Roblox can say whose account a cookie opens. A cookie it refuses (or
    // that names nobody) is never saved: the provider's claim is not proof
    // (owner decision on spec Q1, CLAUDE.md password rule 3).
    let (user_id, username) = match crate::api::auth::validate_cookie(&account.cookie).await {
        Ok(owner) if owner.user_id > 0 => (owner.user_id, owner.name),
        Ok(_) => return Err(refuse("Generated cookie failed validation: Roblox named no account for it")),
        Err(reason) => return Err(refuse(&format!("Generated cookie failed validation: {reason}"))),
    };

    // The provider's password belongs to the id it claims. If the cookie opens
    // another account, that password is not this account's: skip it (owner
    // decision on spec Q2).
    if let Some(claimed) = account.user_id.filter(|id| *id > 0) {
        if claimed != user_id {
            return Err(refuse(&format!(
                "Generated cookie belongs to user {user_id}, not to the account the provider sent ({claimed}); nothing was saved"
            )));
        }
    }

    if stop.load(Ordering::SeqCst) {
        return Ok(None);
    }

    // From here the account is known to be real and this cookie's own: a write
    // the vault refuses must not cost its password (F-08).
    let lost = |reason: &str| {
        GeneratorSaveError::NotStored(store.rescue_unsaved_account(
            &username,
            &account.password,
            &account.cookie,
            Some(user_id),
            reason,
        ))
    };

    // An account that is already in the vault (the provider resold it) is
    // refused, like the free creator does: it is not a new account, and its
    // saved cookie and password stay as they are (owner decision on spec Q3).
    let saved = store.get_all().map_err(|e| lost(&e))?;
    if saved.iter().any(|saved| saved.user_id == user_id) {
        return Err(refuse(&format!(
            "Generated account {username} ({user_id}) is already saved; it was left as it was"
        )));
    }

    let group = match target_group.trim() {
        "" => GENERATOR_DEFAULT_GROUP.to_string(),
        named => named.to_string(),
    };
    let mut model = crate::data::accounts::Account::new(account.cookie.clone(), username.clone(), user_id);
    model.password = account.password.clone();
    model.group = group;
    store.add(model).map_err(|e| lost(&e))?;
    Ok(Some((user_id, username)))
}

// ---------------------------------------------------------------------------
// The session loop
// ---------------------------------------------------------------------------

/// How one round of the loop ended.
#[derive(Debug, Clone, PartialEq)]
enum GeneratorRound {
    Saved,
    Cooldown(i64),
    Failed(String),
    Fatal(String),
    /// The account exists (at the provider and on Roblox) but could not be
    /// written to the vault. It was rescued to the rescue file; the session
    /// ends at once (F-08).
    NotStored(String),
}

/// What the loop does after a round.
#[derive(Debug, Clone, PartialEq)]
enum GeneratorNext {
    /// Ask for the next account right away.
    Again,
    /// Wait `base_ms` plus an extra pause, showing `phase` (and `error`, if any).
    Wait { base_ms: i64, phase: &'static str, error: Option<String> },
    /// The session is over.
    End { phase: &'static str, error: Option<String> },
}

/// The counters a session carries from round to round.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct GeneratorTally {
    consecutive_failures: i64,
    total_generated: i64,
}

/// The loop's decision after a round, kept apart from the I/O so it can be tested.
fn generator_decide(round: &GeneratorRound, tally: &mut GeneratorTally, config: &GeneratorConfig) -> GeneratorNext {
    match round {
        GeneratorRound::Saved => {
            tally.consecutive_failures = 0;
            tally.total_generated += 1;
            if config.max_accounts > 0 && tally.total_generated >= config.max_accounts {
                GeneratorNext::End { phase: "completed", error: None }
            } else {
                GeneratorNext::Again
            }
        }
        GeneratorRound::Cooldown(ms) => {
            tally.consecutive_failures = 0;
            GeneratorNext::Wait { base_ms: *ms, phase: "cooldown", error: None }
        }
        GeneratorRound::Failed(message) => {
            tally.consecutive_failures += 1;
            if generator_budget_spent(tally.consecutive_failures, config.failure_budget) {
                GeneratorNext::End {
                    phase: "error",
                    error: Some(format!(
                        "Stopped after {} consecutive failures: {message}",
                        tally.consecutive_failures
                    )),
                }
            } else {
                GeneratorNext::Wait {
                    base_ms: GENERATOR_RETRY_AFTER_FAILURE_MS,
                    phase: "waiting",
                    error: Some(message.clone()),
                }
            }
        }
        GeneratorRound::Fatal(message) => GeneratorNext::End { phase: "error", error: Some(message.clone()) },
        GeneratorRound::NotStored(message) => GeneratorNext::End { phase: "error", error: Some(message.clone()) },
    }
}

/// One session: its stop flag, its live status, and the signal that it ended.
struct GeneratorSession {
    stop: std::sync::atomic::AtomicBool,
    finished: std::sync::atomic::AtomicBool,
    finished_signal: tokio::sync::Notify,
    status: std::sync::Mutex<GeneratorStatus>,
}

impl GeneratorSession {
    fn new(status: GeneratorStatus) -> Self {
        Self {
            stop: std::sync::atomic::AtomicBool::new(false),
            finished: std::sync::atomic::AtomicBool::new(false),
            finished_signal: tokio::sync::Notify::new(),
            status: std::sync::Mutex::new(status),
        }
    }

    fn stopping(&self) -> bool {
        self.stop.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn snapshot(&self) -> GeneratorStatus {
        self.status.lock().map(|s| s.clone()).unwrap_or_default()
    }

    fn update(&self, change: impl FnOnce(&mut GeneratorStatus)) {
        if let Ok(mut status) = self.status.lock() {
            change(&mut status);
        }
    }

    /// Marks the status as no longer running, keeping a final phase.
    fn settle(&self) {
        self.update(|status| {
            status.active = false;
            if status.phase != "completed" && status.phase != "error" {
                status.phase = "stopped".to_string();
            }
            status.next_attempt_at_ms = None;
        });
    }
}

/// The one place the status is read from. A finished session stays here (with
/// its final phase) until the next one opens.
static GENERATOR_CURRENT: std::sync::Mutex<Option<std::sync::Arc<GeneratorSession>>> = std::sync::Mutex::new(None);

fn generator_current() -> Option<std::sync::Arc<GeneratorSession>> {
    GENERATOR_CURRENT.lock().ok().and_then(|slot| slot.clone())
}

fn generator_current_status() -> GeneratorStatus {
    generator_current().map(|session| session.snapshot()).unwrap_or_default()
}

fn generator_emit_status(app: &AppHandle, status: &GeneratorStatus) {
    let _ = app.emit("generator-status", status);
}

/// Sleeps up to `ms`, returning early as soon as `stop` is raised (checked at
/// least every 250 ms). Shared at the crate root: the AFK loop uses it too.
async fn sleep_interruptible(stop: &std::sync::atomic::AtomicBool, ms: i64) {
    let deadline = generator_now_ms().saturating_add(ms);
    while !stop.load(std::sync::atomic::Ordering::SeqCst) {
        let left = deadline - generator_now_ms();
        if left <= 0 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(left.min(GENERATOR_STOP_CHECK_MS) as u64)).await;
    }
}

async fn generator_run(app: AppHandle, session: std::sync::Arc<GeneratorSession>, config: GeneratorConfig) {
    let mut tally = GeneratorTally::default();

    loop {
        if session.stopping() {
            break;
        }
        session.update(|status| {
            status.phase = "generating".to_string();
            status.next_attempt_at_ms = None;
        });
        generator_emit_status(&app, &session.snapshot());

        // The account is born at the provider (and paid for) before it is
        // saved: never ask for one the vault would refuse (F-08). A backup
        // restored mid-session locks the writes until restart.
        if let Err(blocked) = app.state::<AccountStore>().ensure_new_accounts_can_be_saved() {
            session.update(|status| {
                status.active = false;
                status.phase = "error".to_string();
                status.last_error = Some(blocked);
                status.next_attempt_at_ms = None;
            });
            break;
        }

        let reply = generator_request_account(&config).await;
        if session.stopping() {
            break;
        }

        let mut saved: Option<(i64, String)> = None;
        let round = match reply {
            GeneratorReply::Account(account) => {
                session.update(|status| status.phase = "adding".to_string());
                generator_emit_status(&app, &session.snapshot());
                let store = app.state::<AccountStore>();
                match generator_save_account(&store, &account, &config.target_group, &session.stop).await {
                    Ok(Some(identity)) => {
                        saved = Some(identity);
                        GeneratorRound::Saved
                    }
                    Ok(None) => break,
                    Err(GeneratorSaveError::NotStored(lost)) => {
                        // The rescue file is already written; now the screen gets
                        // the username and password (an event, not the status:
                        // scripts can read the status, never the events).
                        let _ = app.emit("account-not-saved", &lost);
                        GeneratorRound::NotStored(generator_not_stored_message(&lost))
                    }
                    Err(refused) => GeneratorRound::Failed(refused.message()),
                }
            }
            GeneratorReply::Cooldown(ms) => GeneratorRound::Cooldown(ms),
            GeneratorReply::Transient(message) => GeneratorRound::Failed(message),
            GeneratorReply::Fatal(message) => GeneratorRound::Fatal(message),
        };

        let next = generator_decide(&round, &mut tally, &config);

        if let Some((user_id, username)) = saved {
            let total = tally.total_generated;
            session.update(|status| {
                status.total_generated = total;
                status.last_user_id = Some(user_id);
                status.last_username = Some(username.clone());
                status.last_error = None;
                status.last_generated_at_ms = Some(generator_now_ms());
                status.phase = "cooldown".to_string();
            });
            let _ = app.emit(
                "generator-account-added",
                serde_json::json!({ "userId": user_id, "username": username }),
            );
            generator_emit_status(&app, &session.snapshot());
        }

        match next {
            GeneratorNext::Again => continue,
            GeneratorNext::Wait { base_ms, phase, error } => {
                let wait_ms = base_ms
                    .saturating_add(generator_roll_extra_delay(config.extra_delay_min_ms, config.extra_delay_max_ms));
                session.update(|status| {
                    status.phase = phase.to_string();
                    status.last_error = error;
                    status.next_attempt_at_ms = Some(generator_now_ms().saturating_add(wait_ms));
                });
                generator_emit_status(&app, &session.snapshot());
                sleep_interruptible(&session.stop, wait_ms).await;
            }
            GeneratorNext::End { phase, error } => {
                session.update(|status| {
                    status.active = false;
                    status.phase = phase.to_string();
                    if error.is_some() {
                        status.last_error = error;
                    }
                    status.next_attempt_at_ms = None;
                });
                break;
            }
        }
    }

    session.settle();
    session.finished.store(true, std::sync::atomic::Ordering::SeqCst);
    session.finished_signal.notify_waiters();
    let _ = app.emit("generator-stopped", serde_json::json!({}));
    generator_emit_status(&app, &generator_current_status());
}

// ---------------------------------------------------------------------------
// Tauri commands (names and arguments are a contract with the store and scripts)
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn start_generator(
    app: AppHandle,
    provider: String,
    endpoint: String,
    api_key: String,
    account_type: String,
    extra_delay_seconds: i64,
    target_group: String,
    max_accounts: i64,
) -> Result<GeneratorStatus, String> {
    let knobs = GeneratorIniKnobs::read(&app.state::<SettingsStore>());
    let config = generator_build_config(
        &provider,
        &endpoint,
        &api_key,
        &account_type,
        extra_delay_seconds,
        &target_group,
        max_accounts,
        &knobs,
    )?;
    // Each account is born (and paid for) at the provider before it is saved:
    // with the vault refusing writes, no session starts (F-08).
    app.state::<AccountStore>().ensure_new_accounts_can_be_saved()?;

    if let Some(previous) = generator_current() {
        previous.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        let ended = previous.finished_signal.notified();
        if !previous.finished.load(std::sync::atomic::Ordering::SeqCst) {
            let grace = std::time::Duration::from_millis(GENERATOR_PREVIOUS_SESSION_GRACE_MS);
            let _ = tokio::time::timeout(grace, ended).await;
        }
    }

    let status = generator_opening_status(&config, generator_now_ms());
    let session = std::sync::Arc::new(GeneratorSession::new(status.clone()));
    if let Ok(mut slot) = GENERATOR_CURRENT.lock() {
        *slot = Some(session.clone());
    }
    generator_emit_status(&app, &status);
    tauri::async_runtime::spawn(generator_run(app, session, config));
    Ok(status)
}

#[tauri::command]
async fn stop_generator(app: AppHandle) -> Result<(), String> {
    if let Some(session) = generator_current() {
        session.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        session.settle();
    }
    let _ = app.emit("generator-stopped", serde_json::json!({}));
    generator_emit_status(&app, &generator_current_status());
    Ok(())
}

#[tauri::command]
fn get_generator_status() -> Result<GeneratorStatus, String> {
    Ok(generator_current_status())
}

#[tauri::command]
async fn generator_test_key(provider: String, endpoint: String, api_key: String) -> Result<f64, String> {
    let key = generator_check_provider_and_key(&provider, &api_key)?;
    let base = generator_base_url(&endpoint);
    if let Some(reason) = generator_endpoint_refusal(&base) {
        return Err(reason);
    }
    let client = generator_http_client()?;
    let url = format!("{base}{GENERATOR_BALANCE_PATH}");
    let response = client
        .get(url)
        .header("x-api-key", key)
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(|e| format!("Request failed: {e}"))?;
    generator_read_balance_reply(status, &body)
}

#[cfg(test)]
#[path = "__contract__/generator_contract_tests.rs"]
mod generator_contract_tests;

// ---------------------------------------------------------------------------
// Test hooks used by the contract (spec §9): same code paths as the session
// ---------------------------------------------------------------------------

#[cfg(test)]
const B10_TRANSIENT_BACKOFF_MS: i64 = GENERATOR_RETRY_AFTER_FAILURE_MS;

#[cfg(test)]
fn b10_knobs(max_consecutive_failures: Option<i64>, extra_delay_random: bool, extra_delay_max_raw: &str) -> GeneratorIniKnobs {
    GeneratorIniKnobs {
        max_consecutive_failures,
        extra_delay_random,
        extra_delay_max_raw: extra_delay_max_raw.to_string(),
    }
}

#[cfg(test)]
fn b10_reply_json(reply: GeneratorReply) -> serde_json::Value {
    match reply {
        GeneratorReply::Account(a) => serde_json::json!({
            "kind": "account",
            "username": a.username,
            "password": a.password,
            "cookie": a.cookie,
            "userId": a.user_id,
        }),
        GeneratorReply::Cooldown(ms) => serde_json::json!({ "kind": "cooldown", "ms": ms }),
        GeneratorReply::Transient(message) => serde_json::json!({ "kind": "transient", "message": message }),
        GeneratorReply::Fatal(message) => serde_json::json!({ "kind": "fatal", "message": message }),
    }
}

#[cfg(test)]
async fn b10_generate_once(
    provider: &str,
    endpoint: &str,
    api_key: &str,
    account_type: &str,
) -> Result<serde_json::Value, String> {
    let config = generator_build_config(
        provider,
        endpoint,
        api_key,
        account_type,
        0,
        "",
        0,
        &GeneratorIniKnobs::default(),
    )?;
    Ok(b10_reply_json(generator_request_account(&config).await))
}

#[cfg(test)]
async fn b10_save_generated(
    store: &AccountStore,
    cookie: &str,
    password: &str,
    username: &str,
    user_id: Option<i64>,
    target_group: &str,
    stopped: bool,
) -> Result<Option<(i64, String)>, String> {
    let account = GeneratorAccount {
        username: username.to_string(),
        password: password.to_string(),
        cookie: cookie.to_string(),
        user_id,
    };
    let stop = std::sync::atomic::AtomicBool::new(stopped);
    generator_save_account(store, &account, target_group, &stop).await.map_err(|e| e.message())
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
async fn b10_save_generated_outcome(
    store: &AccountStore,
    cookie: &str,
    password: &str,
    username: &str,
    user_id: Option<i64>,
    target_group: &str,
    stopped: bool,
) -> Result<Option<(i64, String)>, GeneratorSaveError> {
    let account = GeneratorAccount {
        username: username.to_string(),
        password: password.to_string(),
        cookie: cookie.to_string(),
        user_id,
    };
    let stop = std::sync::atomic::AtomicBool::new(stopped);
    generator_save_account(store, &account, target_group, &stop).await
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn b10_status_at_start(
    provider: &str,
    endpoint: &str,
    api_key: &str,
    account_type: &str,
    extra_delay_seconds: i64,
    target_group: &str,
    max_accounts: i64,
    max_consecutive_failures: Option<i64>,
    extra_delay_random: bool,
    extra_delay_max_raw: &str,
) -> Result<serde_json::Value, String> {
    let config = generator_build_config(
        provider,
        endpoint,
        api_key,
        account_type,
        extra_delay_seconds,
        target_group,
        max_accounts,
        &b10_knobs(max_consecutive_failures, extra_delay_random, extra_delay_max_raw),
    )?;
    serde_json::to_value(generator_opening_status(&config, 1_700_000_000_000)).map_err(|e| e.to_string())
}

#[cfg(test)]
fn b10_extra_delay_range_ms(extra_delay_seconds: i64, extra_delay_random: bool, extra_delay_max_raw: &str) -> (i64, i64) {
    generator_extra_delay_range(extra_delay_seconds, extra_delay_random, extra_delay_max_raw)
}

#[cfg(test)]
fn b10_roll_extra_delay_ms(extra_delay_seconds: i64, extra_delay_random: bool, extra_delay_max_raw: &str) -> i64 {
    let (min_ms, top_ms) = generator_extra_delay_range(extra_delay_seconds, extra_delay_random, extra_delay_max_raw);
    generator_roll_extra_delay(min_ms, top_ms)
}

#[cfg(test)]
fn b10_gives_up_after(consecutive: i64, budget: i64) -> bool {
    generator_budget_spent(consecutive, budget)
}

// ---------------------------------------------------------------------------
// Internal tests (pieces the contract cannot reach from outside)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod generator_failure_budget_tests {
    use super::*;

    fn config(max_accounts: i64, failure_budget: i64) -> GeneratorConfig {
        let mut config = generator_build_config("bloxgen", "", "k", "", 0, "", max_accounts, &GeneratorIniKnobs::default())
            .unwrap();
        config.failure_budget = failure_budget;
        config
    }

    #[test]
    fn the_default_budget_is_three_and_a_negative_one_means_forever() {
        assert_eq!(config(0, 3).failure_budget, 3);
        let read = |raw: Option<i64>| {
            generator_build_config("bloxgen", "", "k", "", 0, "", 0, &b10_knobs(raw, false, "")).unwrap().failure_budget
        };
        assert_eq!(read(None), 3);
        assert_eq!(read(Some(5)), 5);
        assert_eq!(read(Some(0)), 0);
        assert_eq!(read(Some(-4)), 0);
    }

    #[test]
    fn the_third_failure_in_a_row_ends_the_session_with_the_count_and_the_reason() {
        let config = config(0, 3);
        let mut tally = GeneratorTally::default();
        let failed = GeneratorRound::Failed("No stock".into());
        for _ in 0..2 {
            assert_eq!(
                generator_decide(&failed, &mut tally, &config),
                GeneratorNext::Wait { base_ms: 15_000, phase: "waiting", error: Some("No stock".into()) }
            );
        }
        assert_eq!(
            generator_decide(&failed, &mut tally, &config),
            GeneratorNext::End {
                phase: "error",
                error: Some("Stopped after 3 consecutive failures: No stock".into())
            }
        );
    }

    #[test]
    fn a_saved_account_or_a_provider_cooldown_resets_the_count() {
        let config = config(0, 2);
        let mut tally = GeneratorTally::default();
        let failed = GeneratorRound::Failed("x".into());
        generator_decide(&failed, &mut tally, &config);
        assert_eq!(generator_decide(&GeneratorRound::Saved, &mut tally, &config), GeneratorNext::Again);
        assert_eq!(tally.consecutive_failures, 0);
        generator_decide(&failed, &mut tally, &config);
        assert_eq!(
            generator_decide(&GeneratorRound::Cooldown(42_000), &mut tally, &config),
            GeneratorNext::Wait { base_ms: 42_000, phase: "cooldown", error: None }
        );
        assert_eq!(tally.consecutive_failures, 0);
        // Still one short of the budget after the reset.
        assert!(matches!(generator_decide(&failed, &mut tally, &config), GeneratorNext::Wait { .. }));
    }

    #[test]
    fn a_budget_of_zero_retries_forever() {
        let config = config(0, 0);
        let mut tally = GeneratorTally::default();
        for _ in 0..500 {
            assert!(matches!(
                generator_decide(&GeneratorRound::Failed("x".into()), &mut tally, &config),
                GeneratorNext::Wait { .. }
            ));
        }
    }

    /// F-08 (fiscalização v3): uma conta gerada que não pôde ser gravada para a
    /// sessão na hora, mesmo com tentativas sobrando — pedir outra ao provedor
    /// só criaria mais uma conta sem lugar para ficar.
    #[test]
    fn an_account_that_could_not_be_saved_ends_the_session_at_once() {
        let config = config(0, 0);
        let mut tally = GeneratorTally::default();
        assert_eq!(
            generator_decide(&GeneratorRound::NotStored("disk said no".into()), &mut tally, &config),
            GeneratorNext::End { phase: "error", error: Some("disk said no".into()) }
        );
    }

    /// F-08: o gerador confere a gravação antes de ligar e antes de cada pedido
    /// ao provedor (a conta paga nasce lá e não teria onde ficar).
    #[test]
    fn the_generator_checks_that_accounts_can_be_saved_before_asking_for_one() {
        let source = include_str!("generators.rs");
        let start = &source[source.find("async fn start_generator(").expect("start")..];
        let check = start.find("ensure_new_accounts_can_be_saved").expect("start confere a gravação");
        assert!(check < start.find("generator_opening_status").unwrap(), "antes de abrir a sessão");
        let run = &source[source.find("async fn generator_run(").expect("run")..];
        let check = run.find("ensure_new_accounts_can_be_saved").expect("cada pedido confere a gravação");
        assert!(check < run.find("generator_request_account(").unwrap(), "antes de pedir a conta");
    }

    #[test]
    fn a_fatal_reply_ends_at_once_with_its_message() {
        let config = config(0, 0);
        let mut tally = GeneratorTally::default();
        assert_eq!(
            generator_decide(&GeneratorRound::Fatal("Invalid API key".into()), &mut tally, &config),
            GeneratorNext::End { phase: "error", error: Some("Invalid API key".into()) }
        );
    }

    #[test]
    fn reaching_stop_after_completes_the_session_and_zero_never_does() {
        let limited = config(2, 3);
        let mut tally = GeneratorTally::default();
        assert_eq!(generator_decide(&GeneratorRound::Saved, &mut tally, &limited), GeneratorNext::Again);
        assert_eq!(
            generator_decide(&GeneratorRound::Saved, &mut tally, &limited),
            GeneratorNext::End { phase: "completed", error: None }
        );
        assert_eq!(tally.total_generated, 2);

        let open = config(0, 3);
        let mut tally = GeneratorTally::default();
        for _ in 0..100 {
            assert_eq!(generator_decide(&GeneratorRound::Saved, &mut tally, &open), GeneratorNext::Again);
        }
    }
}

#[cfg(test)]
mod generator_random_tests {
    use super::*;

    #[tokio::test]
    async fn a_pause_returns_at_once_when_stopped_or_not_positive() {
        let stop = std::sync::atomic::AtomicBool::new(false);
        let started = std::time::Instant::now();
        sleep_interruptible(&stop, 0).await;
        sleep_interruptible(&stop, -5).await;
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        sleep_interruptible(&stop, 60_000).await;
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }

    #[tokio::test]
    async fn a_pause_notices_a_stop_within_a_quarter_second() {
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stopper = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            stopper.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        let started = std::time::Instant::now();
        sleep_interruptible(&stop, 60_000).await;
        assert!(started.elapsed() < std::time::Duration::from_millis(1_000));
    }

    #[test]
    fn a_range_without_room_above_the_minimum_rolls_the_minimum() {
        assert_eq!(generator_roll_extra_delay(4_000, 0), 4_000);
        assert_eq!(generator_roll_extra_delay(4_000, 4_000), 4_000);
        assert_eq!(generator_roll_extra_delay(0, 0), 0);
    }
}

#[cfg(test)]
mod generator_command_tests {
    use super::*;

    #[test]
    fn the_request_root_drops_a_pasted_generate_path_but_keeps_a_proxy_prefix() {
        assert_eq!(generator_base_url(""), "https://core.bloxgen.net");
        assert_eq!(generator_base_url("https://x/api/generate/"), "https://x");
        assert_eq!(generator_base_url(" https://x/api/generate// "), "https://x");
        assert_eq!(generator_base_url("https://x/"), "https://x");
        assert_eq!(generator_base_url("http://h:1/proxy/"), "http://h:1/proxy");
        assert_eq!(generator_base_url("http://h:1/proxy/api/generate"), "http://h:1/proxy");
    }

    #[test]
    fn stopping_settles_the_status_but_keeps_a_final_phase() {
        for (phase, expected) in [("cooldown", "stopped"), ("completed", "completed"), ("error", "error")] {
            let session = GeneratorSession::new(GeneratorStatus {
                active: true,
                phase: phase.into(),
                next_attempt_at_ms: Some(5),
                ..GeneratorStatus::default()
            });
            session.settle();
            let status = session.snapshot();
            assert!(!status.active);
            assert_eq!(status.phase, expected);
            assert_eq!(status.next_attempt_at_ms, None);
        }
    }

    #[test]
    fn the_extra_delay_in_the_status_is_whole_seconds_of_the_minimum() {
        let config = generator_build_config("bloxgen", "", "k", "", 7, "", 0, &b10_knobs(None, true, "60")).unwrap();
        assert_eq!((config.extra_delay_min_ms, config.extra_delay_max_ms), (7_000, 60_000));
        assert_eq!(generator_opening_status(&config, 1).extra_delay_seconds, 7);
    }
}

#[cfg(test)]
mod generator_http_tests {
    use super::*;

    /// Spec Q9 / CLAUDE.md: every new HTTP client comes from
    /// `http_client::builder()` (10 s to connect, 30 s in all), never a bare
    /// reqwest builder that only bounds the whole request.
    #[test]
    fn the_bloxgen_client_comes_from_the_shared_builder() {
        let src = include_str!("generators.rs");
        let production = src.split("#[cfg(test)]").next().unwrap_or("");
        assert!(production.contains("crate::api::http_client::builder()"));
        assert!(!production.contains("reqwest::Client::builder()"));
        assert!(!production.contains("reqwest::Client::new()"));
    }

    #[test]
    fn a_body_snippet_counts_characters_not_bytes() {
        let body = "ç".repeat(300);
        let snippet = generator_body_snippet(&body);
        assert_eq!(snippet.chars().count(), 200);
        assert_eq!(generator_body_snippet(" \n "), "Empty response");
    }

    #[test]
    fn a_json_body_that_is_not_an_object_reads_as_plain_text() {
        assert_eq!(
            generator_read_generate_reply(200, "[1,2]"),
            GeneratorReply::Transient("[1,2]".into())
        );
    }

    #[test]
    fn a_balance_without_a_number_reads_as_zero() {
        assert_eq!(generator_read_balance_reply(200, r#"{"success":true,"data":{}}"#), Ok(0.0));
    }
}

// Auditoria A-05 (19/11/2026): um script JS confiável chamava
// `generator_test_key` com um endpoint qualquer, e o Rust ia a localhost e à
// rede local por ele; um endpoint `http://` mandava a chave do BloxGen em
// claro. O endpoint agora precisa ser `https://` de um host público, na
// sessão e no teste da chave, e um redirecionamento para fora disso é recusado.
#[cfg(test)]
mod generator_endpoint_tests {
    use super::*;

    #[test]
    fn only_https_on_a_public_host_is_accepted() {
        for ok in [
            "https://core.bloxgen.net",
            "https://core.bloxgen.net/api/balance",
            "https://gen.example.test/proxy",
            "HTTPS://Core.BloxGen.net:8443/x",
            "https://172.32.0.1",
            "https://8.8.8.8",
        ] {
            assert_eq!(generator_endpoint_refusal(ok), None, "{ok}");
        }
        for refused in [
            "http://core.bloxgen.net",
            "ftp://core.bloxgen.net",
            "not a url",
            "https://localhost:8080",
            "https://LOCALHOST",
            "https://api.localhost",
            "https://127.0.0.1",
            "https://127.9.9.9:1",
            "https://0.0.0.0",
            "https://10.0.0.5",
            "https://172.16.0.1",
            "https://172.31.255.255",
            "https://192.168.1.10",
            "https://169.254.169.254",
            "https://100.64.0.1",
            "https://[::1]",
            "https://[::]",
            "https://[fd00::1]",
            "https://[fe80::1]",
            "https://[::ffff:127.0.0.1]",
            "https://[::ffff:192.168.0.1]",
        ] {
            assert!(generator_endpoint_refusal(refused).is_some(), "{refused}");
        }
        let http = generator_endpoint_refusal("http://core.bloxgen.net").unwrap();
        assert!(http.contains("https://"), "{http}");
    }

    #[tokio::test]
    async fn the_key_test_refuses_a_local_or_plain_http_endpoint_before_any_request() {
        for endpoint in ["http://127.0.0.1:1", "https://127.0.0.1:1", "http://192.168.0.10/api/generate", "http://core.bloxgen.net"] {
            let err = generator_test_key("bloxgen".into(), endpoint.into(), "BLOX-KEY".into()).await.unwrap_err();
            assert!(!err.starts_with("Request failed"), "{endpoint}: refused before any request, got {err}");
            assert_eq!(Some(err), generator_endpoint_refusal(&generator_base_url(endpoint)), "{endpoint}");
        }
        // O vazio continua sendo o BloxGen de sempre (nada recusado de cara).
        assert_eq!(generator_endpoint_refusal(&generator_base_url("")), None);
    }

    #[tokio::test]
    async fn a_session_refuses_a_local_endpoint_as_fatal_without_asking() {
        let reply = b10_generate_once("bloxgen", "http://10.0.0.1/api/generate", "BLOX-KEY", "alt").await.unwrap();
        assert_eq!(reply["kind"], "fatal", "{reply}");
        assert_eq!(reply["message"], serde_json::json!(generator_endpoint_refusal("http://10.0.0.1").unwrap()));
    }

    /// Um BloxGen (aqui o mock) que redireciona para a rede local: o cliente
    /// não segue, e a chave não chega lá.
    #[tokio::test]
    async fn a_redirect_to_a_refused_host_is_not_followed() {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, ResponseTemplate};
        let server = crate::api::endpoints::test_support::mock_server().await;
        Mock::given(method("GET"))
            .and(path("/a05-redirect/api/balance"))
            .respond_with(ResponseTemplate::new(302).insert_header("location", "http://192.168.0.10/api/balance"))
            .mount(server)
            .await;
        let err = generator_test_key("bloxgen".into(), format!("{}/a05-redirect", server.uri()), "BLOX-KEY".into())
            .await
            .unwrap_err();
        assert!(err.starts_with("Request failed: "), "{err}");
    }

    /// O cliente do gerador leva a política de redirecionamento.
    #[test]
    fn the_generator_client_checks_every_redirect() {
        let source = include_str!("generators.rs");
        let body = &source[source.find("fn generator_http_client").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("redirect(") && body.contains("generator_endpoint_refusal("), "{body}");
    }
}

// Checagens automáticas (lote RAM+, onda 6; regra 1 do lote e decisão D1 do
// dono, 04/12/2026): além da conferência das sessões (session_watch.rs, a única
// ligada por padrão), duas checagens que o app pode fazer sozinho, de tempos em
// tempos, e que **nascem desligadas**:
//
// - **Termos pendentes** (`General.AutoTermsCheck`, intervalo em
//   `General.AutoTermsCheckMinutes`, padrão 360, de 60 a 10080): lê os acordos
//   de cada conta e avisa a tela (`account-terms`, o mesmo evento do "Check
//   terms") e o Console quando alguma tem termo para aceitar. Nunca aceita nada.
// - **Varredura das contas** (`General.AutoAccountScan`, intervalo em
//   `General.AutoAccountScanMinutes`, padrão 1440, de 60 a 10080): o mesmo
//   "Check accounts" (sessão + banimento, `check_one_account`), uma conta por
//   vez, e uma linha de resumo no Console.
//
// Ver docs/features/accounts.md, "Checagens automáticas". Grátis nas duas builds.
//
// Regras que não podem se perder:
// - **Só leitura e sem refresh** (`read_without_refresh` dentro de
//   `fetch_terms`/`check_one_account`): o refresh derruba as sessões abertas.
// - **Desligada por padrão**: só o texto "true" liga (`auto_check_runs`).
// - Nunca tranca o clique da pessoa: não pega a trava do "Check accounts" nem a
//   do "Check terms" manuais; se um deles estiver rodando, a rodada nem começa,
//   e se começar no meio, ela para na próxima conta.
// - Devagar: uma conta por vez, com respiro; pula a conta que está na espera
//   depois de recusas 403 (`READ_BACKOFF`); "não deu para conferir" (429, rede)
//   encerra a rodada da varredura. Três falhas seguidas encerram a dos termos.
// - Nunca atrasa nem bloqueia launch (regra nº 1): tarefa à parte, sem trava
//   que o launch use.

/// Respiro depois de abrir o app: a primeira rodada não disputa com os launches do começo.
const AUTO_CHECK_FIRST_DELAY: std::time::Duration = std::time::Duration::from_secs(5 * 60);
/// De quanto em quanto tempo o laço olha se está na hora (opção e intervalo valem sem reiniciar).
const AUTO_CHECK_TICK: std::time::Duration = std::time::Duration::from_secs(60);
/// Entre uma conta e a próxima.
const AUTO_CHECK_PACE: std::time::Duration = std::time::Duration::from_secs(3);
const AUTO_CHECK_MIN_MINUTES: u64 = 60;
const AUTO_CHECK_MAX_MINUTES: u64 = 10080;
const AUTO_TERMS_DEFAULT_MINUTES: u64 = 360;
const AUTO_SCAN_DEFAULT_MINUTES: u64 = 1440;
/// Falhas seguidas na leitura dos termos que encerram a rodada.
const AUTO_TERMS_ERROR_STREAK: u32 = 3;
/// Passo das linhas do Console.
const AUTO_TERMS_STEP: &str = "auto-terms";
const AUTO_SCAN_STEP: &str = "auto-scan";

/// Liga? Desligada por padrão: só "true" liga (o contrário da conferência de sessões).
fn auto_check_runs(setting: &str) -> bool {
    setting.trim() == "true"
}

/// Intervalo em minutos (vazio ou ilegível: o padrão), dentro da faixa.
fn auto_check_minutes(raw: &str, default: u64) -> u64 {
    raw.trim()
        .parse::<u64>()
        .map(|n| n.clamp(AUTO_CHECK_MIN_MINUTES, AUTO_CHECK_MAX_MINUTES))
        .unwrap_or(default)
}

/// Está na hora? A primeira rodada (sem `last`) vale assim que a opção liga.
fn auto_check_due(last: Option<std::time::Instant>, minutes: u64, now: std::time::Instant) -> bool {
    last.is_none_or(|at| now.saturating_duration_since(at) >= std::time::Duration::from_secs(minutes * 60))
}

/// Resultado de uma rodada da varredura.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct AutoScanRound {
    checked: usize,
    banned: usize,
    warned: usize,
    invalid: usize,
    /// Contas que passaram de válidas a inválidas nesta rodada.
    dead: Vec<i64>,
    /// Contas inválidas que voltaram a abrir sessão.
    revived: Vec<i64>,
    /// Parou antes do fim (opção desligada, check manual, Roblox limitando).
    stopped: bool,
}

fn account_valid(state: &AccountStore, user_id: i64) -> Option<bool> {
    state.get_all().ok()?.into_iter().find(|a| a.user_id == user_id).map(|a| a.valid)
}

/// Uma rodada da varredura: o mesmo "Check accounts", uma conta por vez.
async fn auto_scan_round(
    state: &AccountStore,
    app: Option<&tauri::AppHandle>,
    targets: Vec<i64>,
    client: reqwest::Client,
    pace: std::time::Duration,
    keep_going: impl Fn() -> bool,
) -> AutoScanRound {
    let mut round = AutoScanRound::default();
    let mut first = true;
    for user_id in targets {
        if !keep_going() {
            round.stopped = true;
            break;
        }
        if READ_BACKOFF.waiting(user_id, std::time::Instant::now()) {
            continue;
        }
        if !first {
            tokio::time::sleep(pace).await;
        }
        first = false;
        let before = account_valid(state, user_id);
        let outcome = check_one_account(state, app, user_id, &client).await;
        if outcome == AccountCheckOutcome::Unknown {
            // O Roblox limitou ou a rede caiu: a próxima rodada vem no intervalo.
            round.stopped = true;
            break;
        }
        round.checked += 1;
        match outcome {
            AccountCheckOutcome::Banned => round.banned += 1,
            AccountCheckOutcome::Warned => round.warned += 1,
            AccountCheckOutcome::Invalid => round.invalid += 1,
            _ => {}
        }
        let after = account_valid(state, user_id);
        match (before, after) {
            (Some(true), Some(false)) => round.dead.push(user_id),
            (Some(false), Some(true)) => round.revived.push(user_id),
            _ => {}
        }
    }
    round
}

/// Resultado de uma rodada dos termos.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct AutoTermsRound {
    checked: usize,
    /// Contas com termo para aceitar.
    pending: Vec<i64>,
    stopped: bool,
}

/// Uma rodada dos termos: lê, avisa a tela a cada conta (`on_entry`) e nunca aceita.
async fn auto_terms_round(
    state: &AccountStore,
    app: Option<&tauri::AppHandle>,
    targets: Vec<i64>,
    client: reqwest::Client,
    pace: std::time::Duration,
    keep_going: impl Fn() -> bool,
    mut on_entry: impl FnMut(&TermsCheckEntry),
) -> AutoTermsRound {
    let mut round = AutoTermsRound::default();
    let mut errors = 0u32;
    let mut first = true;
    for user_id in targets {
        if !keep_going() {
            round.stopped = true;
            break;
        }
        if READ_BACKOFF.waiting(user_id, std::time::Instant::now()) {
            continue;
        }
        if !first {
            tokio::time::sleep(pace).await;
        }
        first = false;
        let entry = terms_entry(user_id, fetch_terms(state, app, user_id, client.clone()).await);
        on_entry(&entry);
        match &entry.status {
            Some(status) => {
                errors = 0;
                round.checked += 1;
                if !status.pending.is_empty() {
                    round.pending.push(user_id);
                }
            }
            None => {
                errors += 1;
                if errors >= AUTO_TERMS_ERROR_STREAK {
                    round.stopped = true;
                    break;
                }
            }
        }
    }
    round
}

/// As contas que valem conferir: com cookie guardado, na ordem da lista.
fn auto_check_targets(accounts: &[crate::data::accounts::Account]) -> Vec<i64> {
    accounts
        .iter()
        .filter(|a| !a.security_token.trim().is_empty())
        .map(|a| a.user_id)
        .collect()
}

/// As contas da rodada dos termos: com cookie e com a sessão válida. A de
/// sessão morta só responderia 401, e três seguidas encerrariam a rodada antes
/// das contas que vêm depois (quem traz a conta de volta é a varredura).
fn auto_terms_targets(accounts: &[crate::data::accounts::Account]) -> Vec<i64> {
    accounts
        .iter()
        .filter(|a| a.valid && !a.security_token.trim().is_empty())
        .map(|a| a.user_id)
        .collect()
}

/// A linha de resumo da varredura no Console.
fn auto_scan_summary_line(round: &AutoScanRound) -> LogMsg {
    log_msg!(
        "Automatic account scan: {{checked}} checked, {{banned}} banned, {{invalid}} signed out, {{warned}} need attention",
        checked = round.checked,
        banned = round.banned,
        invalid = round.invalid,
        warned = round.warned
    )
}

/// A linha de uma conta com termo pendente.
fn auto_terms_console_line() -> LogMsg {
    log_msg!("The automatic terms check found terms to accept on this account. Open Check terms to accept them.")
}

fn auto_setting(app: &tauri::AppHandle, key: &str) -> String {
    app.state::<SettingsStore>().get_string("General", key)
}

fn auto_scan_enabled(app: &tauri::AppHandle) -> bool {
    auto_check_runs(&auto_setting(app, "AutoAccountScan"))
}

fn auto_terms_enabled(app: &tauri::AppHandle) -> bool {
    auto_check_runs(&auto_setting(app, "AutoTermsCheck"))
}

/// O laço das duas checagens. Lê as opções a cada volta.
fn start_auto_checks(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(AUTO_CHECK_FIRST_DELAY).await;
        let mut last_scan: Option<std::time::Instant> = None;
        let mut last_terms: Option<std::time::Instant> = None;
        loop {
            let scan_minutes = auto_check_minutes(&auto_setting(&app, "AutoAccountScanMinutes"), AUTO_SCAN_DEFAULT_MINUTES);
            if auto_scan_enabled(&app)
                && auto_check_due(last_scan, scan_minutes, std::time::Instant::now())
                && !ACCOUNT_CHECK_RUNNING.load(Ordering::SeqCst)
            {
                last_scan = Some(std::time::Instant::now());
                let store = app.state::<AccountStore>();
                let targets = auto_check_targets(&store.get_all().unwrap_or_default());
                let keep_app = app.clone();
                let round = auto_scan_round(
                    store.inner(),
                    Some(&app),
                    targets,
                    api::http_client::client(),
                    AUTO_CHECK_PACE,
                    move || auto_scan_enabled(&keep_app) && !ACCOUNT_CHECK_RUNNING.load(Ordering::SeqCst),
                )
                .await;
                for user_id in &round.dead {
                    let _ = app.emit("account-session-dead", serde_json::json!({ "userId": user_id }));
                }
                for user_id in &round.revived {
                    let _ = app.emit("account-session-alive", serde_json::json!({ "userId": user_id }));
                }
                if round.checked > 0 {
                    let level = if round.banned + round.invalid + round.warned > 0 { "warn" } else { "info" };
                    emit_session_log(&app, level, AUTO_SCAN_STEP, auto_scan_summary_line(&round));
                }
            }

            let terms_minutes = auto_check_minutes(&auto_setting(&app, "AutoTermsCheckMinutes"), AUTO_TERMS_DEFAULT_MINUTES);
            if auto_terms_enabled(&app)
                && auto_check_due(last_terms, terms_minutes, std::time::Instant::now())
                && !TERMS_CHECK_RUNNING.load(Ordering::SeqCst)
            {
                last_terms = Some(std::time::Instant::now());
                let store = app.state::<AccountStore>();
                let targets = auto_terms_targets(&store.get_all().unwrap_or_default());
                let keep_app = app.clone();
                let event_app = app.clone();
                let round = auto_terms_round(
                    store.inner(),
                    Some(&app),
                    targets,
                    api::http_client::client(),
                    AUTO_CHECK_PACE,
                    move || auto_terms_enabled(&keep_app) && !TERMS_CHECK_RUNNING.load(Ordering::SeqCst),
                    move |entry| {
                        let _ = event_app.emit("account-terms", entry);
                    },
                )
                .await;
                for user_id in &round.pending {
                    emit_launch_log(&app, *user_id, "warn", AUTO_TERMS_STEP, auto_terms_console_line());
                }
            }
            tokio::time::sleep(AUTO_CHECK_TICK).await;
        }
    });
}

#[cfg(test)]
mod auto_checks_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = crate::unix_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-auto-{tag}-{nanos}.json")))
    }

    fn add(store: &AccountStore, id: i64, token: &str, valid: bool) {
        let mut account = crate::data::accounts::Account::new(token.into(), format!("u{id}"), id);
        account.valid = valid;
        store.add(account).unwrap();
    }

    async fn mount(path_host: &str, path_str: &str, token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path(path_host, path_str)))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    fn me(id: i64) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": id, "name": "x", "displayName": "x" }))
    }

    /// Regra 1 do lote + D1: só a conferência das sessões nasce ligada.
    #[test]
    fn the_new_checks_are_off_unless_turned_on() {
        assert!(!auto_check_runs(""));
        assert!(!auto_check_runs("false"));
        assert!(!auto_check_runs("yes"));
        assert!(auto_check_runs("true"));
        assert!(auto_check_runs(" true "));
    }

    #[test]
    fn the_interval_falls_back_to_the_default_and_stays_in_range() {
        assert_eq!(auto_check_minutes("", AUTO_TERMS_DEFAULT_MINUTES), 360);
        assert_eq!(auto_check_minutes("abc", AUTO_SCAN_DEFAULT_MINUTES), 1440);
        assert_eq!(auto_check_minutes("5", 360), AUTO_CHECK_MIN_MINUTES);
        assert_eq!(auto_check_minutes("999999", 360), AUTO_CHECK_MAX_MINUTES);
        assert_eq!(auto_check_minutes("120", 360), 120);
    }

    #[test]
    fn a_round_is_due_first_time_and_then_after_the_interval() {
        let now = std::time::Instant::now();
        assert!(auto_check_due(None, 60, now));
        assert!(!auto_check_due(Some(now), 60, now + std::time::Duration::from_secs(59 * 60)));
        assert!(auto_check_due(Some(now), 60, now + std::time::Duration::from_secs(60 * 60)));
    }

    /// Defaults de fábrica: nenhuma das duas está no default_keys com "true".
    #[test]
    fn no_factory_default_turns_them_on() {
        let defaults = include_str!("../data/settings/default_keys.json");
        for key in ["AutoTermsCheck", "AutoAccountScan"] {
            assert!(!defaults.contains(&format!("[\"{key}\", \"true\"")), "{key} must be off by default");
        }
    }

    #[test]
    fn the_loop_starts_with_the_app_and_never_takes_the_manual_locks() {
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("include!(\"commands/auto_checks.rs\");"));
        assert!(lib.contains("start_auto_checks(app.handle().clone());"));
        let source = include_str!("auto_checks.rs");
        let production = &source[..source.find(concat!("mod auto_checks", "_tests {")).unwrap()];
        assert!(!production.contains(concat!("try_begin_account", "_check(")), "never locks out a manual check");
        assert!(!production.contains(concat!("try_begin_terms", "_check(")), "never locks out a manual terms check");
        assert!(!production.contains(concat!("run_with_session", "_retry")));
        assert!(!production.contains(concat!("refresh_account", "_session")));
        assert!(!production.contains(concat!("accept_terms", "_of(")), "the automatic check never accepts terms");
    }

    #[tokio::test]
    async fn the_scan_marks_a_dead_session_and_a_revived_one_and_counts_them() {
        mount("usermoderation", "/v1/not-approved", "auto-dead", ResponseTemplate::new(401)).await;
        mount("users", "/v1/users/authenticated", "auto-dead", ResponseTemplate::new(401)).await;
        mount("usermoderation", "/v1/not-approved", "auto-back", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        mount("users", "/v1/users/authenticated", "auto-back", me(8702)).await;
        let store = temp_store("scan");
        add(&store, 8701, "auto-dead", true);
        add(&store, 8702, "auto-back", false);

        let round = auto_scan_round(
            &store,
            None,
            vec![8701, 8702],
            api::http_client::client(),
            std::time::Duration::ZERO,
            || true,
        )
        .await;
        assert_eq!(round.checked, 2, "{round:?}");
        assert_eq!(round.invalid, 1);
        assert_eq!(round.dead, vec![8701]);
        assert_eq!(round.revived, vec![8702]);
        assert!(!round.stopped);
    }

    #[tokio::test]
    async fn the_scan_stops_when_roblox_limits_and_when_a_manual_check_starts() {
        mount("usermoderation", "/v1/not-approved", "auto-429", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        mount("users", "/v1/users/authenticated", "auto-429", ResponseTemplate::new(429)).await;
        let store = temp_store("scan429");
        add(&store, 8711, "auto-429", true);
        add(&store, 8712, "auto-never", true);
        let round = auto_scan_round(
            &store,
            None,
            vec![8711, 8712],
            api::http_client::client(),
            std::time::Duration::ZERO,
            || true,
        )
        .await;
        assert!(round.stopped);
        assert_eq!(round.checked, 0, "429 is not a result and ends the round");
        assert_eq!(account_valid(&store, 8711), Some(true), "a 429 never marks an account invalid");

        let stopped = auto_scan_round(&store, None, vec![8712], api::http_client::client(), std::time::Duration::ZERO, || false).await;
        assert!(stopped.stopped);
        assert_eq!(stopped.checked, 0);
    }

    #[tokio::test]
    async fn the_terms_round_reports_pending_accounts_and_tells_the_screen() {
        mount(
            "apis",
            "/user-agreements/v1/agreements-resolution/Web",
            "auto-terms-yes",
            ResponseTemplate::new(200).set_body_json(serde_json::json!([
                { "agreementId": "a1", "title": "Terms of Use" }
            ])),
        )
        .await;
        mount(
            "apis",
            "/user-agreements/v1/agreements-resolution/Web",
            "auto-terms-no",
            ResponseTemplate::new(200).set_body_json(serde_json::json!([])),
        )
        .await;
        let store = temp_store("terms");
        add(&store, 8721, "auto-terms-yes", true);
        add(&store, 8722, "auto-terms-no", true);
        let mut seen = Vec::new();
        let round = auto_terms_round(
            &store,
            None,
            vec![8721, 8722],
            api::http_client::client(),
            std::time::Duration::ZERO,
            || true,
            |entry| seen.push(entry.user_id),
        )
        .await;
        assert_eq!(seen, vec![8721, 8722]);
        assert_eq!(round.checked, 2, "{round:?}");
        assert_eq!(round.pending, vec![8721]);
    }

    /// Conta com a sessão morta (cookie guardado, `valid = false`) responde 401
    /// aos termos: três seguidas no começo da lista encerravam toda rodada e as
    /// contas depois delas nunca eram conferidas. A rodada dos termos pula as
    /// inválidas; a varredura não (é ela que traz a conta de volta).
    #[test]
    fn the_terms_round_skips_signed_out_accounts_and_the_scan_keeps_them() {
        let mut accounts = Vec::new();
        for (id, valid) in [(1, false), (2, false), (3, false), (4, true)] {
            let mut a = crate::data::accounts::Account::new(format!("tok{id}"), format!("u{id}"), id);
            a.valid = valid;
            accounts.push(a);
        }
        assert_eq!(auto_terms_targets(&accounts), vec![4]);
        assert_eq!(auto_check_targets(&accounts), vec![1, 2, 3, 4]);
    }

    #[test]
    fn the_scan_summary_names_every_count() {
        let round = AutoScanRound { checked: 9, banned: 1, warned: 2, invalid: 3, ..Default::default() };
        assert_eq!(
            auto_scan_summary_line(&round).render(),
            "Automatic account scan: 9 checked, 1 banned, 3 signed out, 2 need attention"
        );
    }
}

// Conferir as sessões sozinho (pedido do dono, 02/12/2026): "arrume para que
// seja checado se as sessões das contas ainda estão válidas para evitar eu ter
// que checar todas o tempo todo manualmente". Ao abrir o app (depois de um
// respiro) e de tempos em tempos, o app pergunta ao Roblox se o cookie
// guardado de cada conta ainda abre sessão e põe (ou tira) a marca de
// inválida na lista, sem esperar um launch. Ver docs/features/accounts.md,
// "Conferir as sessões sozinho".
//
// **Grátis e PRO** desde 03/12/2026 (dono: "pode deixar isso no gratuito
// tbm"; nasceu PRO na e1336499). Roda nas duas builds sem perguntar à licença.
// Ligado por padrão (`General.AutoSessionCheck`), intervalo em
// `General.AutoSessionCheckMinutes` (padrão 60, de 15 a 1440).
//
// Regras que não podem se perder:
// - **Só leitura e sem refresh** (`read_without_refresh` + `check_session`): o
//   refresh derruba as sessões abertas da conta.
// - Só a resposta certa muda a conta: 401 → inválida; 200 **da mesma conta**
//   → válida. Moderação, cookie de outra conta, rede e 5xx não mexem em nada
//   ("não sei" nunca vira inválida).
// - Devagar: uma conta por vez, com respiro; o 429 encerra a rodada (o Roblox
//   pediu calma; a próxima vem no intervalo); rede caída também.
// - Nunca atrasa nem bloqueia launch (regra nº 1): roda numa tarefa à parte,
//   sem trava que o launch use, e cede a vez ao "Check accounts" manual.
//
// Compila nas duas builds.

/// Rodada do "Check accounts" manual (account_check.rs, as duas builds desde
/// 03/12/2026) em andamento: a conferência automática cede a vez.
static ACCOUNT_CHECK_RUNNING: AtomicBool = AtomicBool::new(false);

/// Respiro depois de abrir o app: a primeira rodada não disputa com os launches do começo.
const SESSION_WATCH_FIRST_DELAY: std::time::Duration = std::time::Duration::from_secs(90);
/// De quanto em quanto tempo o laço olha se está na hora (o intervalo vale sem reiniciar).
const SESSION_WATCH_TICK: std::time::Duration = std::time::Duration::from_secs(60);
/// Entre uma conta e a próxima.
const SESSION_WATCH_PACE: std::time::Duration = std::time::Duration::from_secs(2);
const SESSION_WATCH_DEFAULT_MINUTES: u64 = 60;
const SESSION_WATCH_MIN_MINUTES: u64 = 15;
const SESSION_WATCH_MAX_MINUTES: u64 = 1440;
/// Respostas "não sei" seguidas (rede, 5xx) que encerram a rodada.
const SESSION_WATCH_UNKNOWN_STREAK: u32 = 3;

/// `General.AutoSessionCheckMinutes` → minutos (vazio ou ilegível: o padrão).
fn session_watch_minutes(raw: &str) -> u64 {
    raw.trim()
        .parse::<u64>()
        .map(|n| n.clamp(SESSION_WATCH_MIN_MINUTES, SESSION_WATCH_MAX_MINUTES))
        .unwrap_or(SESSION_WATCH_DEFAULT_MINUTES)
}

/// Roda? Ligado por padrão: só "false" desliga. Não depende da licença.
fn session_watch_runs(setting: &str) -> bool {
    setting.trim() != "false"
}

/// O que uma resposta faz com a conta.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WatchStep {
    /// 200 da própria conta: válida.
    Alive,
    /// 401: a sessão guardada morreu.
    Dead,
    /// Moderação ou cookie de outra conta: não mexe.
    Leave,
    /// 429: o Roblox pediu calma; a rodada para.
    Stop,
    /// Rede, 5xx: não sei; segue, mas conta para a sequência.
    Unknown,
}

fn session_watch_step(user_id: i64, check: &api::roblox::SessionCheck) -> WatchStep {
    use api::roblox::SessionCheck;
    match check {
        SessionCheck::Valid(id) if *id == user_id => WatchStep::Alive,
        SessionCheck::Valid(_) | SessionCheck::Moderated => WatchStep::Leave,
        SessionCheck::Invalid => WatchStep::Dead,
        SessionCheck::RateLimited => WatchStep::Stop,
        SessionCheck::Unknown(_) => WatchStep::Unknown,
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct WatchRound {
    checked: usize,
    /// Contas que esta rodada marcou inválidas.
    dead: Vec<i64>,
    /// Contas inválidas que voltaram a abrir sessão.
    revived: Vec<i64>,
    /// A rodada parou antes do fim (429, rede, opção desligada, check manual).
    stopped: bool,
}

/// Uma rodada: confere `user_ids` um por vez. `keep_going` é lido antes de cada
/// conta (opção desligada, licença caiu ou o "Check accounts" começou → para).
async fn session_watch_round(
    state: &AccountStore,
    user_ids: Vec<i64>,
    client: reqwest::Client,
    pace: std::time::Duration,
    keep_going: impl Fn() -> bool,
) -> WatchRound {
    let mut round = WatchRound::default();
    let mut unknown_streak = 0u32;
    for (index, user_id) in user_ids.into_iter().enumerate() {
        if !keep_going() {
            round.stopped = true;
            break;
        }
        if index > 0 {
            tokio::time::sleep(pace).await;
        }
        let client = client.clone();
        let check = read_without_refresh(state, user_id, |cookie| async move {
            Ok(api::roblox::check_session(&cookie, &client).await)
        })
        .await;
        let Ok(check) = check else {
            continue;
        };
        round.checked += 1;
        match session_watch_step(user_id, &check) {
            WatchStep::Alive => {
                unknown_streak = 0;
                if state.set_valid(user_id, true).unwrap_or(false) {
                    round.revived.push(user_id);
                }
            }
            WatchStep::Dead => {
                unknown_streak = 0;
                if state.set_valid(user_id, false).unwrap_or(false) {
                    round.dead.push(user_id);
                }
            }
            WatchStep::Leave => unknown_streak = 0,
            WatchStep::Stop => {
                round.stopped = true;
                break;
            }
            WatchStep::Unknown => {
                unknown_streak += 1;
                if unknown_streak >= SESSION_WATCH_UNKNOWN_STREAK {
                    round.stopped = true;
                    break;
                }
            }
        }
    }
    round
}

/// As contas que valem conferir: com cookie guardado, na ordem da lista.
fn session_watch_targets(accounts: &[crate::data::accounts::Account]) -> Vec<i64> {
    accounts
        .iter()
        .filter(|a| !a.security_token.trim().is_empty())
        .map(|a| a.user_id)
        .collect()
}

/// Passo das linhas do Console desta conferência.
const SESSION_WATCH_STEP: &str = "session-watch";

/// Linha do Console de uma conta que a conferência marcou (`dead`) ou desmarcou.
fn session_watch_console_line(dead: bool) -> LogMsg {
    if dead {
        log_msg!("The automatic session check found this account signed out. Sign in again to use it.")
    } else {
        log_msg!("The automatic session check found this account signed in again.")
    }
}

fn session_watch_enabled(app: &tauri::AppHandle) -> bool {
    let settings = app.state::<SettingsStore>();
    session_watch_runs(&settings.get_string("General", "AutoSessionCheck"))
}

/// O laço: espera o respiro do começo e, depois, a cada `SESSION_WATCH_TICK`
/// olha se passou o intervalo. Lê a opção e o intervalo a cada volta.
fn start_session_watch(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SESSION_WATCH_FIRST_DELAY).await;
        let mut last_round: Option<std::time::Instant> = None;
        loop {
            let minutes = session_watch_minutes(&app.state::<SettingsStore>().get_string("General", "AutoSessionCheckMinutes"));
            let due = last_round.is_none_or(|at| at.elapsed() >= std::time::Duration::from_secs(minutes * 60));
            if due && session_watch_enabled(&app) && !ACCOUNT_CHECK_RUNNING.load(Ordering::SeqCst) {
                last_round = Some(std::time::Instant::now());
                let store = app.state::<AccountStore>();
                let targets = session_watch_targets(&store.get_all().unwrap_or_default());
                let keep_app = app.clone();
                let round = session_watch_round(
                    store.inner(),
                    targets,
                    api::http_client::client(),
                    SESSION_WATCH_PACE,
                    move || session_watch_enabled(&keep_app) && !ACCOUNT_CHECK_RUNNING.load(Ordering::SeqCst),
                )
                .await;
                // A lista muda na hora: a mesma bolinha vermelha do launch, e ela some quando a sessão volta.
                for user_id in &round.dead {
                    let _ = app.emit("account-session-dead", serde_json::json!({ "userId": user_id }));
                    emit_launch_log(&app, *user_id, "warn", SESSION_WATCH_STEP, session_watch_console_line(true));
                }
                for user_id in &round.revived {
                    let _ = app.emit("account-session-alive", serde_json::json!({ "userId": user_id }));
                    emit_launch_log(&app, *user_id, "info", SESSION_WATCH_STEP, session_watch_console_line(false));
                }
            }
            tokio::time::sleep(SESSION_WATCH_TICK).await;
        }
    });
}

#[cfg(test)]
mod session_watch_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = crate::unix_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-watch-{tag}-{nanos}.json")))
    }

    async fn mount_session(token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path("users", "/v1/users/authenticated")))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    fn me(id: i64) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": id, "name": "x", "displayName": "x" }))
    }

    fn valid_of(store: &AccountStore, user_id: i64) -> bool {
        store.get_all().unwrap().into_iter().find(|a| a.user_id == user_id).unwrap().valid
    }

    fn add(store: &AccountStore, id: i64, token: &str, valid: bool) {
        let mut account = crate::data::accounts::Account::new(token.into(), format!("u{id}"), id);
        account.valid = valid;
        store.add(account).unwrap();
    }

    #[test]
    /// Grátis desde 03/12/2026 (dono: "pode deixar isso no gratuito tbm"):
    /// ligado por padrão nas duas builds, sem perguntar à licença.
    fn on_by_default_in_every_edition_without_a_license() {
        assert!(session_watch_runs(""));
        assert!(session_watch_runs("true"));
        assert!(!session_watch_runs("false"));
        assert!(!session_watch_runs(" false "));
        let src = include_str!("session_watch.rs");
        let production = &src[..src.find(concat!("mod session_watch", "_tests {")).unwrap()];
        assert!(!production.contains(concat!("is_pro", "_active")), "the watch never asks the licence");
    }

    #[test]
    fn the_interval_defaults_to_an_hour_and_stays_between_15_minutes_and_a_day() {
        assert_eq!(session_watch_minutes(""), 60);
        assert_eq!(session_watch_minutes("abc"), 60);
        assert_eq!(session_watch_minutes("5"), 15);
        assert_eq!(session_watch_minutes("30"), 30);
        assert_eq!(session_watch_minutes("99999"), 1440);
    }

    #[test]
    fn only_a_clear_answer_changes_the_account() {
        use api::roblox::SessionCheck;
        assert_eq!(session_watch_step(7, &SessionCheck::Valid(7)), WatchStep::Alive);
        assert_eq!(session_watch_step(7, &SessionCheck::Invalid), WatchStep::Dead);
        assert_eq!(session_watch_step(7, &SessionCheck::Valid(8)), WatchStep::Leave, "another account's cookie");
        assert_eq!(session_watch_step(7, &SessionCheck::Moderated), WatchStep::Leave);
        assert_eq!(session_watch_step(7, &SessionCheck::RateLimited), WatchStep::Stop);
        assert_eq!(session_watch_step(7, &SessionCheck::Unknown("x".into())), WatchStep::Unknown);
    }

    #[test]
    fn accounts_without_a_saved_cookie_are_not_asked_about() {
        let with = crate::data::accounts::Account::new("tok".into(), "a".into(), 1);
        let without = crate::data::accounts::Account::new(String::new(), "b".into(), 2);
        assert_eq!(session_watch_targets(&[with, without]), vec![1]);
    }

    #[tokio::test]
    async fn a_round_marks_dead_sessions_and_clears_revived_ones_and_leaves_the_rest() {
        mount_session("watch-alive", me(9101)).await;
        mount_session("watch-dead", ResponseTemplate::new(401)).await;
        mount_session("watch-back", me(9103)).await;
        mount_session("watch-other", me(1)).await;
        mount_session("watch-5xx", ResponseTemplate::new(503)).await;
        let store = temp_store("round");
        add(&store, 9101, "watch-alive", true);
        add(&store, 9102, "watch-dead", true);
        add(&store, 9103, "watch-back", false);
        add(&store, 9104, "watch-other", false);
        add(&store, 9105, "watch-5xx", true);

        let round = session_watch_round(
            &store,
            vec![9101, 9102, 9103, 9104, 9105],
            api::http_client::client(),
            std::time::Duration::ZERO,
            || true,
        )
        .await;

        assert_eq!(round.dead, vec![9102]);
        assert_eq!(round.revived, vec![9103]);
        assert!(!round.stopped);
        assert!(valid_of(&store, 9101));
        assert!(!valid_of(&store, 9102), "401 marks the account invalid");
        assert!(valid_of(&store, 9103), "a live session clears the mark");
        assert!(!valid_of(&store, 9104), "another account's cookie changes nothing");
        assert!(valid_of(&store, 9105), "a 5xx is 'don't know', never invalid");
    }

    #[tokio::test]
    async fn a_429_ends_the_round_without_touching_anyone() {
        mount_session("watch-429", ResponseTemplate::new(429)).await;
        mount_session("watch-after-429", ResponseTemplate::new(401)).await;
        let store = temp_store("ratelimit");
        add(&store, 9201, "watch-429", true);
        add(&store, 9202, "watch-after-429", true);

        let round = session_watch_round(&store, vec![9201, 9202], api::http_client::client(), std::time::Duration::ZERO, || true).await;

        assert!(round.stopped);
        assert_eq!(round.checked, 1);
        assert!(valid_of(&store, 9201));
        assert!(valid_of(&store, 9202), "the round stopped before this account");
    }

    #[tokio::test]
    async fn the_round_stops_when_told_to() {
        mount_session("watch-stop", ResponseTemplate::new(401)).await;
        let store = temp_store("stop");
        add(&store, 9301, "watch-stop", true);
        let round = session_watch_round(&store, vec![9301], api::http_client::client(), std::time::Duration::ZERO, || false).await;
        assert!(round.stopped);
        assert_eq!(round.checked, 0);
        assert!(valid_of(&store, 9301));
    }

    /// Leitura pura: nunca o refresh (que derruba as sessões abertas), e cede
    /// a vez ao "Check accounts" manual.
    #[test]
    fn the_watch_only_reads_and_yields_to_the_manual_check() {
        let src = include_str!("session_watch.rs");
        let production = &src[..src.find(concat!("mod session_watch", "_tests {")).unwrap()];
        assert!(production.contains("read_without_refresh("));
        for forbidden in ["run_with_", "session_retry", "refresh_account_", "session("] {
            let hits = production.matches(forbidden).count();
            let allowed = if forbidden == "session(" { production.matches("check_session(").count() } else { 0 };
            assert_eq!(hits, allowed, "{forbidden}");
        }
        assert!(production.contains("!ACCOUNT_CHECK_RUNNING.load(Ordering::SeqCst)"));
    }

    /// Cada conta que a conferência marcou ou desmarcou ganha uma linha no
    /// Console (passo `session-watch`).
    #[test]
    fn every_change_gets_a_console_line_with_its_own_step() {
        assert_eq!(SESSION_WATCH_STEP, "session-watch");
        let dead = session_watch_console_line(true);
        let alive = session_watch_console_line(false);
        assert_ne!(dead.key(), alive.key());
        assert!(dead.key().contains("signed out"));
        assert!(alive.key().contains("signed in again"));
    }
}

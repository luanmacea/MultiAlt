// Tentativas automáticas do launch (onda 3 do lote RAM+). Ver
// docs/features/launch.md ("Limite de tentativas" e "403 no ticket").
//
// Duas coisas que andam juntas:
//
// 1. **Limite de tentativas** (`General.LaunchRetryLimit`, 0 = sem limite, o
//    padrão). Vale só para as tentativas **automáticas** da fila e do Auto
//    Rejoin (decisão D4 do dono). A reconexão PRO continua sem limite: nada
//    aqui é lido por commands/reconnect.rs.
// 2. **403 no ticket, corrigido sozinho.** Um 403 "seco" ao pedir o auth
//    ticket (não é conta moderada nem verificação pedida) é pedido de novo:
//    espera um pouco e pede o ticket outra vez, com um token CSRF novo
//    (`get_auth_ticket` sempre busca um). **Nunca** com refresh de sessão: a
//    nova tentativa vai por `auth_ticket_without_refresh`, porque o refresh
//    derruba as outras sessões da conta (CLAUDE.md). Cada passo vira linha no
//    log do launch, explicando o que aconteceu.

/// Teto do limite que a tela aceita.
const LAUNCH_RETRY_LIMIT_MAX: i64 = 50;

/// Quantas vezes o 403 do ticket é pedido de novo, sem limite configurado.
const TICKET_403_RETRIES: u32 = 2;

/// A espera antes de cada nova tentativa do 403 (o "cooldown" do Roblox).
/// Curta: é o launch que está parado esperando (regra nº 1).
#[cfg(not(test))]
const TICKET_403_COOLDOWNS: [std::time::Duration; 2] =
    [std::time::Duration::from_secs(5), std::time::Duration::from_secs(15)];
#[cfg(test)]
const TICKET_403_COOLDOWNS: [std::time::Duration; 2] =
    [std::time::Duration::from_millis(1), std::time::Duration::from_millis(1)];

/// O limite lido do INI: 0 (ou ausente, ou inválido) = sem limite.
fn launch_retry_limit(settings: &SettingsStore) -> u32 {
    settings
        .get_int("General", "LaunchRetryLimit")
        .unwrap_or(0)
        .clamp(0, LAUNCH_RETRY_LIMIT_MAX) as u32
}

/// A conta já falhou `failures` vezes seguidas: chegou ao limite? Sem limite
/// (0), nunca.
fn retry_limit_reached(failures: u32, limit: u32) -> bool {
    limit > 0 && failures >= limit
}

/// Quantas vezes o ticket do Auto Rejoin tenta no total quando o Roblox
/// limita (429): as 5 de sempre, ou menos com o limite.
fn rejoin_ticket_attempts(limit: u32) -> u64 {
    if limit == 0 {
        5
    } else {
        u64::from(limit.saturating_add(1)).min(5)
    }
}

/// Quantas vezes o 403 do ticket é pedido de novo, com o limite.
fn ticket_403_retries(limit: u32) -> u32 {
    if limit == 0 {
        TICKET_403_RETRIES
    } else {
        limit.min(TICKET_403_RETRIES)
    }
}

/// O corpo da recuperação, sem janela nem conta: `fetch` pede o ticket (sem
/// refresh), `log` recebe as linhas, `cancelled` interrompe a espera.
async fn recover_ticket_403_with<F, Fut>(
    first_error: String,
    retries: u32,
    cancelled: impl Fn() -> bool,
    mut fetch: F,
    mut log: impl FnMut(&'static str, LogMsg),
) -> Result<String, String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    if !api::auth::is_plain_ticket_refusal(&first_error) || retries == 0 {
        return Err(first_error);
    }
    let mut last_error = first_error;
    for attempt in 0..retries {
        let wait = TICKET_403_COOLDOWNS[(attempt as usize).min(TICKET_403_COOLDOWNS.len() - 1)];
        log(
            "warn",
            log_msg!(
                "Roblox refused the ticket (403). Waiting {{seconds}}s, then asking again with a fresh token (attempt {{attempt}} of {{total}}). The session is not refreshed, so no other client is signed out.",
                seconds = wait.as_secs().max(1),
                attempt = attempt + 1,
                total = retries
            ),
        );
        let deadline = std::time::Instant::now() + wait;
        while std::time::Instant::now() < deadline {
            if cancelled() {
                return Err(last_error);
            }
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            tokio::time::sleep(left.min(std::time::Duration::from_millis(250))).await;
        }
        if cancelled() {
            return Err(last_error);
        }
        match fetch().await {
            Ok(ticket) => {
                log("success", log_msg!("Authentication ticket obtained after the 403"));
                return Ok(ticket);
            }
            Err(e) if api::auth::is_plain_ticket_refusal(&e) => last_error = e,
            // Outra resposta (moderada, verificação, rede): volta como veio.
            Err(e) => return Err(e),
        }
    }
    log(
        "error",
        log_msg!("Roblox still refuses the ticket (403) after a fresh token. Open the account in the browser to check it, then try again."),
    );
    Err(last_error)
}

/// Recupera o 403 do ticket de uma conta no launch, com as linhas no log
/// dela. Erro que não é o 403 seco volta na hora, sem esperar nada.
async fn recover_ticket_403(
    app: &tauri::AppHandle,
    store: &AccountStore,
    user_id: i64,
    first_error: String,
    retries: u32,
    cancelled: impl Fn() -> bool,
) -> Result<String, String> {
    recover_ticket_403_with(
        first_error,
        retries,
        cancelled,
        || auth_ticket_without_refresh(store, user_id),
        |level, line| emit_launch_log(app, user_id, level, "auth", line),
    )
    .await
}

#[cfg(test)]
mod launch_retry_tests {
    use super::*;
    use std::cell::RefCell;

    const PLAIN_403: &str = "Failed to get authentication ticket (status 403): ";

    fn settings_with(value: Option<&str>) -> SettingsStore {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let store = SettingsStore::new(std::env::temp_dir().join(format!("ram-launch-retry-{unique}.ini")));
        if let Some(value) = value {
            store.set("General", "LaunchRetryLimit", value).expect("set");
        }
        store
    }

    #[test]
    fn the_limit_defaults_to_unlimited() {
        assert_eq!(launch_retry_limit(&settings_with(None)), 0);
        assert_eq!(launch_retry_limit(&settings_with(Some("abc"))), 0);
        assert_eq!(launch_retry_limit(&settings_with(Some("-3"))), 0);
        assert_eq!(launch_retry_limit(&settings_with(Some("3"))), 3);
        assert_eq!(launch_retry_limit(&settings_with(Some("999"))), LAUNCH_RETRY_LIMIT_MAX as u32);
    }

    #[test]
    fn without_a_limit_nothing_ever_gives_up() {
        assert!(!retry_limit_reached(1_000, 0));
        assert!(!retry_limit_reached(2, 3));
        assert!(retry_limit_reached(3, 3));
        assert!(retry_limit_reached(4, 3));
    }

    #[test]
    fn the_limit_caps_the_automatic_ticket_retries() {
        assert_eq!(rejoin_ticket_attempts(0), 5);
        assert_eq!(rejoin_ticket_attempts(1), 2);
        assert_eq!(rejoin_ticket_attempts(10), 5);
        assert_eq!(ticket_403_retries(0), TICKET_403_RETRIES);
        assert_eq!(ticket_403_retries(1), 1);
        assert_eq!(ticket_403_retries(9), TICKET_403_RETRIES);
    }

    /// A reconexão PRO fica sem limite (D4): o limite não é lido lá.
    #[test]
    fn the_pro_reconnect_never_reads_the_limit() {
        let source = include_str!("reconnect.rs");
        assert!(!source.contains("LaunchRetryLimit"));
        assert!(!source.contains("launch_retry_limit"));
    }

    /// O Auto Rejoin confere o limite nas duas falhas que contam tentativa:
    /// o ciclo que falhou e o cliente anterior que não fechou.
    #[test]
    fn auto_rejoin_checks_the_limit_on_every_counted_failure() {
        let source = include_str!("botting.rs");
        let production = source.split("#[cfg(test)]
mod ").next().unwrap_or_default();
        assert_eq!(production.matches("botting_give_up_if_limit(").count(), 3, "definição + 2 chamadas");
        assert!(production.contains("rejoin_ticket_attempts(retry_limit)"));
    }

    #[tokio::test]
    async fn a_plain_403_is_asked_again_and_explained() {
        let lines = RefCell::new(Vec::new());
        let calls = RefCell::new(0);
        let result = recover_ticket_403_with(
            PLAIN_403.to_string(),
            2,
            || false,
            || {
                *calls.borrow_mut() += 1;
                async { Ok("ticket".to_string()) }
            },
            |level, line| lines.borrow_mut().push((level, line.key().to_string())),
        )
        .await;
        assert_eq!(result.as_deref(), Ok("ticket"));
        assert_eq!(*calls.borrow(), 1);
        let lines = lines.into_inner();
        assert_eq!(lines[0].0, "warn");
        assert!(lines[0].1.contains("not refreshed"), "{lines:?}");
        assert_eq!(lines.last().map(|l| l.0), Some("success"));
    }

    #[tokio::test]
    async fn a_moderated_or_verification_refusal_is_never_retried() {
        for error in [
            crate::api::auth::account_moderated_error("Failed to get authentication ticket (status 403): User is moderated"),
            "Roblox wants to verify this account (a CAPTCHA). Open it in the browser".to_string(),
            "Failed to get authentication ticket (status 401): ".to_string(),
        ] {
            let calls = RefCell::new(0);
            let result = recover_ticket_403_with(
                error.clone(),
                2,
                || false,
                || {
                    *calls.borrow_mut() += 1;
                    async { Ok("ticket".to_string()) }
                },
                |_, _| {},
            )
            .await;
            assert_eq!(result, Err(error));
            assert_eq!(*calls.borrow(), 0);
        }
    }

    #[tokio::test]
    async fn it_gives_up_after_the_retries_with_an_explanation() {
        let lines = RefCell::new(Vec::new());
        let calls = RefCell::new(0);
        let result = recover_ticket_403_with(
            PLAIN_403.to_string(),
            2,
            || false,
            || {
                *calls.borrow_mut() += 1;
                async { Err(PLAIN_403.to_string()) }
            },
            |level, line| lines.borrow_mut().push((level, line.key().to_string())),
        )
        .await;
        assert!(result.is_err());
        assert_eq!(*calls.borrow(), 2);
        assert_eq!(lines.into_inner().last().map(|l| l.0), Some("error"));
    }

    #[tokio::test]
    async fn cancelling_stops_the_wait_without_asking_again() {
        let calls = RefCell::new(0);
        let result = recover_ticket_403_with(
            PLAIN_403.to_string(),
            2,
            || true,
            || {
                *calls.borrow_mut() += 1;
                async { Ok("ticket".to_string()) }
            },
            |_, _| {},
        )
        .await;
        assert!(result.is_err());
        assert_eq!(*calls.borrow(), 0);
    }

    /// A nova tentativa nunca renova a sessão (o refresh derruba as outras
    /// sessões da conta).
    #[test]
    fn the_recovery_never_refreshes_the_session() {
        let source = include_str!("launch_retry.rs");
        let production = source.split("#[cfg(test)]\nmod launch_retry_tests").next().unwrap_or_default();
        assert!(!production.contains("run_with_session_retry("));
        assert!(!production.contains("refresh_account_session("));
        assert!(production.contains("auth_ticket_without_refresh(store, user_id)"));
    }
}

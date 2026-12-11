// "Check emails" em lote (lote RAM+, onda 6): de cada conta selecionada, se
// tem e-mail e se ele está verificado, com o endereço mascarado (`a***@x.com`).
// Grátis nas duas builds. Ver docs/features/accounts.md, "Conferir e-mails".
//
// Regras:
// - **Só leitura e sem refresh** (`read_without_refresh`): nunca desloga.
// - Mesmo ritmo do "Check accounts" (`CHECK_CONCURRENCY`, `CHECK_PACE`,
//   `CHECK_BACKOFF` de account_check.rs) e a mesma trava: um lote por vez, e a
//   conferência automática das sessões cede a vez.
// - O endereço sai daqui só mascarado (`api::roblox::mask_email`) e **nunca**
//   vai para o Console (o anel do log alimenta o visor e a cópia) nem para o
//   relatório de problema: o resultado só volta para a tela que pediu.
// - 401 = sessão morta, mas este lote **não** marca a conta inválida: quem
//   decide isso é o "Check accounts" (que confere o user id da resposta).

/// O resultado de uma conta.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum EmailCheckState {
    Verified,
    Unverified,
    /// Sem e-mail cadastrado.
    None,
    /// A sessão guardada não abre mais (401).
    SignedOut,
    /// Não deu para conferir agora (429, rede, resposta estranha).
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EmailCheckResult {
    user_id: i64,
    state: EmailCheckState,
    /// `a***@x.com`; nunca o endereço inteiro.
    masked: Option<String>,
    /// O motivo de "não deu para conferir".
    error: Option<String>,
}

const EMAIL_SIGNED_OUT: &str = "This account's session is no longer valid.";

fn email_result(user_id: i64, read: Result<api::roblox::EmailStatus, String>) -> EmailCheckResult {
    match read {
        Ok(status) => {
            let state = if !status.present {
                EmailCheckState::None
            } else if status.verified {
                EmailCheckState::Verified
            } else {
                EmailCheckState::Unverified
            };
            EmailCheckResult { user_id, state, masked: status.masked, error: None }
        }
        Err(e) if e == EMAIL_SIGNED_OUT => {
            EmailCheckResult { user_id, state: EmailCheckState::SignedOut, masked: None, error: None }
        }
        Err(e) => EmailCheckResult { user_id, state: EmailCheckState::Unknown, masked: None, error: Some(e) },
    }
}

async fn check_one_email(state: &AccountStore, user_id: i64, client: reqwest::Client) -> EmailCheckResult {
    match get_cookie(state, user_id) {
        Ok(token) if token.trim().is_empty() => {
            return EmailCheckResult { user_id, state: EmailCheckState::SignedOut, masked: None, error: None };
        }
        Ok(_) => {}
        Err(e) => return EmailCheckResult { user_id, state: EmailCheckState::Unknown, masked: None, error: Some(e) },
    }
    let read = read_without_refresh(state, user_id, |cookie| async move {
        api::roblox::get_email_masked(&cookie, &client).await
    })
    .await;
    email_result(user_id, read)
}

/// Confere `user_ids` no ritmo do "Check accounts", chamando `on_progress(feitas, total)`.
async fn run_email_checks(
    state: &AccountStore,
    user_ids: Vec<i64>,
    client: reqwest::Client,
    pace: std::time::Duration,
    backoff: std::time::Duration,
    mut on_progress: impl FnMut(usize, usize),
) -> Vec<EmailCheckResult> {
    use futures_util::StreamExt;

    let total = user_ids.len();
    let slow_down = std::sync::Arc::new(AtomicBool::new(false));
    let mut results = Vec::new();
    on_progress(0, total);
    let mut checks = futures_util::stream::iter(user_ids.into_iter().enumerate())
        .map(|(index, user_id)| {
            let client = client.clone();
            let slow_down = slow_down.clone();
            async move {
                if index >= CHECK_CONCURRENCY {
                    tokio::time::sleep(pace).await;
                }
                if slow_down.load(Ordering::SeqCst) {
                    tokio::time::sleep(backoff).await;
                }
                let result = check_one_email(state, user_id, client).await;
                if result.state == EmailCheckState::Unknown {
                    slow_down.store(true, Ordering::SeqCst);
                }
                result
            }
        })
        .buffer_unordered(CHECK_CONCURRENCY);
    while let Some(result) = checks.next().await {
        results.push(result);
        on_progress(results.len(), total);
    }
    results
}

#[tauri::command]
async fn check_accounts_email(
    user_ids: Vec<i64>,
    state: tauri::State<'_, AccountStore>,
    app: tauri::AppHandle,
) -> Result<Vec<EmailCheckResult>, String> {
    let _guard = try_begin_account_check()?;
    let mut ids = Vec::new();
    for id in user_ids {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let progress_app = app.clone();
    Ok(run_email_checks(
        state.inner(),
        ids,
        api::http_client::client(),
        CHECK_PACE,
        CHECK_BACKOFF,
        move |done, total| {
            let _ = progress_app.emit("account-email-progress", serde_json::json!({ "done": done, "total": total }));
        },
    )
    .await)
}

#[cfg(test)]
mod email_check_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = crate::unix_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-email-{tag}-{nanos}.json")))
    }

    async fn mount_email(token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path("accountsettings", "/v1/email")))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    fn email(address: Option<&str>, verified: bool) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "emailAddress": address, "verified": verified }))
    }

    #[tokio::test]
    async fn a_batch_reads_every_state_masks_the_address_and_never_marks_invalid() {
        mount_email("em-ok", email(Some("alice@example.com"), true)).await;
        mount_email("em-unv", email(Some("b***@y.com"), false)).await;
        mount_email("em-none", email(None, false)).await;
        mount_email("em-dead", ResponseTemplate::new(401)).await;
        mount_email("em-429", ResponseTemplate::new(429)).await;
        let store = temp_store("batch");
        for (id, token) in [(8801, "em-ok"), (8802, "em-unv"), (8803, "em-none"), (8804, "em-dead"), (8805, "em-429")] {
            store.add(crate::data::accounts::Account::new(token.into(), format!("u{id}"), id)).unwrap();
        }
        store.add(crate::data::accounts::Account::new(String::new(), "nocookie".into(), 8806)).unwrap();

        let mut progress = Vec::new();
        let mut results = run_email_checks(
            &store,
            vec![8801, 8802, 8803, 8804, 8805, 8806],
            api::http_client::client(),
            std::time::Duration::ZERO,
            std::time::Duration::ZERO,
            |done, total| progress.push((done, total)),
        )
        .await;
        results.sort_by_key(|r| r.user_id);
        let states: Vec<_> = results.iter().map(|r| r.state).collect();
        assert_eq!(
            states,
            vec![
                EmailCheckState::Verified,
                EmailCheckState::Unverified,
                EmailCheckState::None,
                EmailCheckState::SignedOut,
                EmailCheckState::Unknown,
                EmailCheckState::SignedOut,
            ]
        );
        assert_eq!(results[0].masked.as_deref(), Some("a***@example.com"));
        assert_eq!(results[1].masked.as_deref(), Some("b***@y.com"));
        assert_eq!(results[2].masked, None);
        let dump = serde_json::to_string(&results).unwrap();
        assert!(!dump.contains("alice"), "{dump}");
        assert_eq!(progress.first(), Some(&(0, 6)));
        assert_eq!(progress.last(), Some(&(6, 6)));
        assert!(
            store.get_all().unwrap().iter().all(|a| a.valid),
            "the email check never decides that a session died"
        );
    }

    #[tokio::test]
    async fn the_email_check_never_signs_anyone_out() {
        mount_email("em-norefresh", ResponseTemplate::new(401)).await;
        let store = temp_store("norefresh");
        store.add(crate::data::accounts::Account::new("em-norefresh".into(), "u".into(), 8811)).unwrap();
        run_email_checks(&store, vec![8811], api::http_client::client(), std::time::Duration::ZERO, std::time::Duration::ZERO, |_, _| {}).await;
        let signouts = mock_server()
            .await
            .received_requests()
            .await
            .unwrap_or_default()
            .iter()
            .filter(|r| {
                r.url.path().contains("signoutfromallsessions")
                    && r.headers.get("cookie").map(|c| c.as_bytes() == cookie_of("em-norefresh").as_bytes()).unwrap_or(false)
            })
            .count();
        assert_eq!(signouts, 0);
        assert_eq!(store.get_all().unwrap()[0].security_token, "em-norefresh");
    }

    #[test]
    fn reads_only_without_refresh_and_never_logs_the_address() {
        let source = include_str!("email_check.rs");
        let production = &source[..source.find(concat!("mod email_check", "_tests {")).unwrap()];
        assert!(production.contains("read_without_refresh("));
        assert!(!production.contains(concat!("run_with_session", "_retry")));
        assert!(!production.contains(concat!("refresh_account", "_session")));
        assert!(!production.contains(concat!("emit_launch", "_log")), "the address never goes to the Console");
        assert!(!production.contains(concat!("log_msg", "!(")), "the address never goes to the Console");
        assert!(production.contains("try_begin_account_check()"), "one batch at a time, like Check accounts");
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("include!(\"commands/email_check.rs\");"));
        assert!(lib.contains("            check_accounts_email,"));
    }
}

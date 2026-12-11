// "Re-check signed-out accounts" (ideia 66): confere de novo, uma por uma, as
// contas marcadas inválidas (o ponto vermelho) e tira a marca de quem voltou a
// abrir sessão. Nas duas builds — é a versão enxuta do "Check accounts" (PRO):
// só a sessão, e a página pública do usuário para dizer "banida" em vez de
// "inválida" quando a sessão não abre.
//
// Regras:
// - **Só leitura e sem refresh** (`read_without_refresh`): conferir nunca
//   desloga a conta nem derruba cliente aberto.
// - `Valid` só muda com resposta certa: 200 do **mesmo** usuário (ou 403 "User
//   is moderated", que é cookie vivo) → válida; 401 → continua inválida. 429,
//   rede, 5xx e cookie de outra conta não mexem na conta.
// - Quem decide o ritmo é a tela (uma conta por vez, com respiro), como no
//   "Refresh cookies".

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum RecheckOutcome {
    /// A sessão abre de novo: a marca de inválida saiu.
    Valid,
    /// Continua sem sessão (401 ou conta sem cookie): precisa de login.
    Invalid,
    /// Sem sessão e a página pública diz que a conta foi banida.
    Banned,
    /// O cookie abre a sessão de **outra** conta: continua marcada.
    OtherAccount,
    /// Não deu para conferir agora (429, rede, 5xx).
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RecheckResult {
    user_id: i64,
    outcome: RecheckOutcome,
    /// `true` quando a sessão abre, mas o Roblox restringe a conta.
    moderated: bool,
    detail: Option<String>,
}

async fn invalid_or_banned(user_id: i64) -> RecheckOutcome {
    match api::roblox::get_user_info(None, user_id).await {
        Ok(info) if info.is_banned => RecheckOutcome::Banned,
        _ => RecheckOutcome::Invalid,
    }
}

async fn recheck_one_session(state: &AccountStore, user_id: i64, client: reqwest::Client) -> Result<RecheckResult, String> {
    let result = |outcome, moderated, detail: Option<String>| RecheckResult { user_id, outcome, moderated, detail };
    let cookie = get_cookie(state, user_id)?;
    if cookie.trim().is_empty() {
        return Ok(result(invalid_or_banned(user_id).await, false, None));
    }
    let session = read_without_refresh(state, user_id, |cookie| async move {
        Ok(api::roblox::check_session(&cookie, &client).await)
    })
    .await?;
    Ok(match session {
        api::roblox::SessionCheck::Valid(id) if id == user_id => {
            state.set_valid(user_id, true)?;
            READ_BACKOFF.note_answered(user_id);
            result(RecheckOutcome::Valid, false, None)
        }
        api::roblox::SessionCheck::Valid(_) => result(RecheckOutcome::OtherAccount, false, None),
        api::roblox::SessionCheck::Moderated => {
            state.set_valid(user_id, true)?;
            result(RecheckOutcome::Valid, true, None)
        }
        api::roblox::SessionCheck::Invalid => {
            state.set_valid(user_id, false)?;
            result(invalid_or_banned(user_id).await, false, None)
        }
        api::roblox::SessionCheck::RateLimited => result(
            RecheckOutcome::Unknown,
            false,
            Some("Roblox is limiting requests right now. Try again in a minute.".to_string()),
        ),
        api::roblox::SessionCheck::Unknown(e) => result(RecheckOutcome::Unknown, false, Some(e)),
    })
}

/// Uma conta marcada inválida, conferida agora. A tela chama uma por vez.
#[tauri::command]
async fn recheck_account_session(state: tauri::State<'_, AccountStore>, user_id: i64) -> Result<RecheckResult, String> {
    recheck_one_session(state.inner(), user_id, api::http_client::client()).await
}

#[cfg(test)]
mod recheck_invalid_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = crate::unix_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-recheck-{tag}-{nanos}.json")))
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

    fn invalid_account(store: &AccountStore, token: &str, id: i64) {
        let mut account = crate::data::accounts::Account::new(token.into(), format!("u{id}"), id);
        account.valid = false;
        store.add(account).unwrap();
    }

    fn valid_of(store: &AccountStore, id: i64) -> bool {
        store.get_all().unwrap().into_iter().find(|a| a.user_id == id).unwrap().valid
    }

    async fn recheck(store: &AccountStore, id: i64) -> RecheckResult {
        recheck_one_session(store, id, api::http_client::client()).await.unwrap()
    }

    #[tokio::test]
    async fn a_session_that_works_again_loses_the_invalid_mark() {
        mount_session("rck-back", me(8501)).await;
        let store = temp_store("back");
        invalid_account(&store, "rck-back", 8501);
        assert_eq!(recheck(&store, 8501).await.outcome, RecheckOutcome::Valid);
        assert!(valid_of(&store, 8501));
    }

    #[tokio::test]
    async fn a_dead_session_stays_invalid_and_a_terminated_account_says_banned() {
        mount_session("rck-dead", ResponseTemplate::new(401)).await;
        mount_session("rck-gone", ResponseTemplate::new(401)).await;
        Mock::given(method("GET"))
            .and(path(mock_path("users", "/v1/users/8503")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "id": 8503, "name": "gone", "displayName": "gone", "isBanned": true
            })))
            .mount(mock_server().await)
            .await;
        let store = temp_store("dead");
        invalid_account(&store, "rck-dead", 8502);
        invalid_account(&store, "rck-gone", 8503);
        assert_eq!(recheck(&store, 8502).await.outcome, RecheckOutcome::Invalid);
        assert_eq!(recheck(&store, 8503).await.outcome, RecheckOutcome::Banned);
        assert!(!valid_of(&store, 8502) && !valid_of(&store, 8503));
    }

    /// 429 e cookie de outra conta não dizem nada desta: a marca fica.
    #[tokio::test]
    async fn rate_limits_and_a_cookie_of_another_account_change_nothing() {
        mount_session("rck-429", ResponseTemplate::new(429)).await;
        mount_session("rck-other", me(1)).await;
        let store = temp_store("unknown");
        invalid_account(&store, "rck-429", 8504);
        invalid_account(&store, "rck-other", 8505);
        assert_eq!(recheck(&store, 8504).await.outcome, RecheckOutcome::Unknown);
        assert_eq!(recheck(&store, 8505).await.outcome, RecheckOutcome::OtherAccount);
        assert!(!valid_of(&store, 8504) && !valid_of(&store, 8505));
    }

    /// 403 "User is moderated": o cookie vive, a conta é que está restrita.
    #[tokio::test]
    async fn a_moderated_account_has_a_live_session() {
        mount_session(
            "rck-mod",
            ResponseTemplate::new(403).set_body_json(serde_json::json!({ "errors": [{ "code": 0, "message": "User is moderated" }] })),
        )
        .await;
        let store = temp_store("mod");
        invalid_account(&store, "rck-mod", 8506);
        let result = recheck(&store, 8506).await;
        assert_eq!((result.outcome, result.moderated), (RecheckOutcome::Valid, true));
        assert!(valid_of(&store, 8506));
    }

    /// Conta sem cookie: não manda cookie nenhum ao Roblox e continua inválida.
    #[tokio::test]
    async fn an_account_without_a_cookie_stays_invalid() {
        let store = temp_store("nocookie");
        invalid_account(&store, "", 8507);
        assert_eq!(recheck(&store, 8507).await.outcome, RecheckOutcome::Invalid);
    }

    /// Nunca renova a sessão nem escreve no Roblox.
    #[test]
    fn the_recheck_only_reads() {
        let source = include_str!("recheck_invalid.rs");
        let code = source.split("#[cfg(test)]").next().unwrap_or_default();
        for forbidden in ["run_with_session_retry", "refresh_account_session", ".post(", ".patch(", ".delete("] {
            assert!(!code.contains(forbidden), "the recheck must stay read-only: found {forbidden}");
        }
    }
}

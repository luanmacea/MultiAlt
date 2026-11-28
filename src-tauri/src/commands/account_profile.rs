// Leituras da página de perfil do Account Utilities que não cabiam nos
// comandos de sempre (account_api.rs). Nas duas builds.
//
// Regras: tudo aqui é **leitura sem refresh** (`read_without_refresh`): abrir o
// perfil nunca desloga a conta nem derruba um cliente aberto. Cada leitura
// falha sozinha (o erro vai para aquela linha, as outras aparecem).

/// Uma leitura do perfil: o valor, ou por que não deu.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileCheck<T> {
    value: Option<T>,
    error: Option<String>,
}

impl<T> ProfileCheck<T> {
    fn of(result: Result<T, String>) -> Self {
        match result {
            Ok(value) => Self { value: Some(value), error: None },
            Err(error) => Self { value: None, error: Some(error) },
        }
    }

    fn no_session() -> Self {
        Self { value: None, error: Some(PROFILE_NO_SESSION.to_string()) }
    }
}

const PROFILE_NO_SESSION: &str = "This account has no saved session.";

/// Faixa etária, chat de voz e idade verificada (ideia 47).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountAgeVoice {
    age_group: ProfileCheck<api::roblox::AgeGroup>,
    voice: ProfileCheck<api::roblox::VoiceStatus>,
    age_verified: ProfileCheck<bool>,
}

async fn read_age_voice(state: &AccountStore, user_id: i64, client: reqwest::Client) -> Result<AccountAgeVoice, String> {
    let cookie = get_cookie(state, user_id)?;
    if cookie.trim().is_empty() {
        return Ok(AccountAgeVoice {
            age_group: ProfileCheck::no_session(),
            voice: ProfileCheck::no_session(),
            age_verified: ProfileCheck::no_session(),
        });
    }
    let today = chrono::Local::now().date_naive();
    let age_group = read_without_refresh(state, user_id, |cookie| {
        let client = client.clone();
        async move { api::roblox::get_age_group(&cookie, &client, today).await }
    });
    let voice = read_without_refresh(state, user_id, |cookie| {
        let client = client.clone();
        async move { api::roblox::get_voice_status(&cookie, &client).await }
    });
    let age_verified = read_without_refresh(state, user_id, |cookie| {
        let client = client.clone();
        async move { api::roblox::get_age_verified(&cookie, &client).await }
    });
    let (age_group, voice, age_verified) = tokio::join!(age_group, voice, age_verified);
    Ok(AccountAgeVoice {
        age_group: ProfileCheck::of(age_group),
        voice: ProfileCheck::of(voice),
        age_verified: ProfileCheck::of(age_verified),
    })
}

#[tauri::command]
async fn get_account_age_voice(state: tauri::State<'_, AccountStore>, user_id: i64) -> Result<AccountAgeVoice, String> {
    read_age_voice(state.inner(), user_id, api::http_client::client()).await
}

/// As sessões ativas da conta (aparelho, lugar, último uso), sem token nem IP.
/// Só leitura: nada aqui encerra sessão.
async fn read_sessions(state: &AccountStore, user_id: i64, client: reqwest::Client) -> Result<Vec<api::roblox::AccountSession>, String> {
    let cookie = get_cookie(state, user_id)?;
    if cookie.trim().is_empty() {
        return Err(PROFILE_NO_SESSION.to_string());
    }
    read_without_refresh(state, user_id, |cookie| async move { api::roblox::get_account_sessions(&cookie, &client).await }).await
}

#[tauri::command]
async fn get_account_sessions(state: tauri::State<'_, AccountStore>, user_id: i64) -> Result<Vec<api::roblox::AccountSession>, String> {
    read_sessions(state.inner(), user_id, api::http_client::client()).await
}

#[cfg(test)]
mod account_profile_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = crate::unix_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-profile-{tag}-{nanos}.json")))
    }

    async fn mount(sub: &str, route: &str, token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path(sub, route)))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    /// Uma leitura que falha não esconde as outras, e a data de nascimento não
    /// aparece na resposta (só a faixa).
    #[tokio::test]
    async fn one_failing_read_never_hides_the_others_and_the_birthday_stays_inside() {
        let token = "prof-mixed";
        mount("voice", "/v1/settings", token, ResponseTemplate::new(200).set_body_json(serde_json::json!({ "isVoiceEnabled": false }))).await;
        mount(
            "accountinformation",
            "/v1/birthdate",
            token,
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "birthMonth": 3, "birthDay": 9, "birthYear": 1999 })),
        )
        .await;
        mount("apis", "/age-verification-service/v1/age-verification/verified-age", token, ResponseTemplate::new(500)).await;
        let store = temp_store("mixed");
        store.add(crate::data::accounts::Account::new(token.into(), "mixed".into(), 9201)).unwrap();

        let read = read_age_voice(&store, 9201, api::http_client::client()).await.unwrap();

        assert_eq!(read.age_group.value, Some(api::roblox::AgeGroup::Over21));
        assert_eq!(read.voice.value, Some(api::roblox::VoiceStatus { enabled: false, banned: false }));
        assert!(read.age_verified.value.is_none() && read.age_verified.error.is_some());
        let json = serde_json::to_string(&read).unwrap();
        assert!(!json.contains("1999") && !json.contains("birth"), "{json}");
    }

    /// Conta sem cookie: nenhuma leitura sai, cada linha diz por quê.
    #[tokio::test]
    async fn an_account_without_a_session_reads_nothing() {
        let store = temp_store("nocookie");
        store.add(crate::data::accounts::Account::new(String::new(), "empty".into(), 9202)).unwrap();
        let read = read_age_voice(&store, 9202, api::http_client::client()).await.unwrap();
        assert_eq!(read.voice.error.as_deref(), Some(PROFILE_NO_SESSION));
        assert_eq!(read.age_group.error.as_deref(), Some(PROFILE_NO_SESSION));
        assert_eq!(read.age_verified.error.as_deref(), Some(PROFILE_NO_SESSION));
    }

    #[tokio::test]
    async fn sessions_of_an_account_without_a_cookie_are_not_asked() {
        let store = temp_store("sess-nocookie");
        store.add(crate::data::accounts::Account::new(String::new(), "empty".into(), 9203)).unwrap();
        let read = read_sessions(&store, 9203, api::http_client::client()).await;
        assert_eq!(read.unwrap_err(), PROFILE_NO_SESSION);
    }

    /// Nada daqui renova a sessão nem escreve no Roblox.
    #[test]
    fn the_profile_reads_never_refresh_or_write() {
        let source = include_str!("account_profile.rs");
        let code = source.split("#[cfg(test)]").next().unwrap_or_default();
        for forbidden in ["run_with_session_retry", "refresh_account_session", ".post(", ".patch(", ".delete("] {
            assert!(!code.contains(forbidden), "profile reads must stay read-only: found {forbidden}");
        }
    }
}

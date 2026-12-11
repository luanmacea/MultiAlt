// Detalhes da conta para o relatório "Check account" do painel (as duas builds
// desde 03/12/2026): e-mail, telefone, verificação em duas etapas, Premium e as
// contagens (pedidos de amizade, mensagens não lidas). `include!` de roblox.rs.
//
// Regras:
// - Só `GET` com o cookie: nada aqui grava, aceita ou pede código, e nenhum
//   destes endereços abre desafio de segurança. Quem chama passa por
//   `read_without_refresh` (nunca o refresh que desloga a conta).
// - Resposta que não tem o campo esperado é erro ("não deu para conferir"),
//   nunca um "não" inventado.

/// E-mail da conta: `GET accountsettings.roblox.com/v1/email` →
/// `{ "emailAddress": "a***@x.com" | null, "verified": bool }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactStatus {
    /// Há um e-mail (ou telefone) cadastrado.
    pub present: bool,
    pub verified: bool,
}

/// Verificação em duas etapas: os métodos ligados (`Email`, `Authenticator`…).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TwoStepStatus {
    pub enabled: bool,
    pub methods: Vec<String>,
}

async fn security_get(
    url: String,
    security_token: &str,
    client: &reqwest::Client,
) -> Result<serde_json::Value, String> {
    let response = client
        .get(url)
        .with_account(security_token)
        .accept_json()
        .send_noting()
        .await
        .map_err(|e| http_client::describe_error(&e))?;
    match response.status().as_u16() {
        200..=299 => {}
        401 => return Err("This account's session is no longer valid.".to_string()),
        429 => return Err("Roblox is limiting requests right now. Try again in a minute.".to_string()),
        status => return Err(format!("Roblox answered with status {status}")),
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|_| "Unexpected response".to_string())
}

fn unexpected<T>() -> Result<T, String> {
    Err("Unexpected response".to_string())
}

fn contact_of(body: &serde_json::Value, value_key: &str, verified_key: &str) -> Result<ContactStatus, String> {
    let Some(verified) = body.get(verified_key).and_then(|v| v.as_bool()) else {
        return unexpected();
    };
    let present = body
        .get(value_key)
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.trim().is_empty());
    Ok(ContactStatus { present, verified: present && verified })
}

pub async fn get_email_status(security_token: &str, client: &reqwest::Client) -> Result<ContactStatus, String> {
    let body = security_get(
        format!("{}/v1/email", endpoints::host("accountsettings")),
        security_token,
        client,
    )
    .await?;
    contact_of(&body, "emailAddress", "verified")
}

/// O e-mail para o "Check emails" em lote (lote RAM+, onda 6): tem, verificado,
/// e o endereço **já mascarado** (`a***@x.com`). O endereço inteiro nunca sai
/// daqui (o Roblox já costuma mandar mascarado; mascarar de novo é a garantia).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailStatus {
    pub present: bool,
    pub verified: bool,
    pub masked: Option<String>,
}

/// `alice@example.com` → `a***@example.com`; o que já vem mascarado fica igual;
/// texto que não parece e-mail vira `***` (nada do original aparece).
pub fn mask_email(raw: &str) -> String {
    let raw = raw.trim();
    let Some((user, domain)) = raw.split_once('@') else {
        return "***".to_string();
    };
    if domain.is_empty() || !domain.contains('.') || domain.contains('@') {
        return "***".to_string();
    }
    let first: String = user.chars().take(1).filter(|c| *c != '*').collect();
    format!("{first}***@{domain}")
}

pub async fn get_email_masked(security_token: &str, client: &reqwest::Client) -> Result<EmailStatus, String> {
    let body = security_get(
        format!("{}/v1/email", endpoints::host("accountsettings")),
        security_token,
        client,
    )
    .await?;
    let contact = contact_of(&body, "emailAddress", "verified")?;
    let masked = body
        .get("emailAddress")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(mask_email);
    Ok(EmailStatus { present: contact.present, verified: contact.verified, masked })
}

#[cfg(test)]
mod email_mask_tests {
    use super::*;

    #[test]
    fn the_address_never_comes_out_whole() {
        assert_eq!(mask_email("alice@example.com"), "a***@example.com");
        assert_eq!(mask_email("a***@x.com"), "a***@x.com");
        assert_eq!(mask_email("***@x.com"), "***@x.com");
        assert_eq!(mask_email("not an email"), "***");
        assert_eq!(mask_email("bob@localhost"), "***");
        assert!(!mask_email("secretname@mail.com").contains("secretname"));
    }
}

/// Telefone: `GET accountinformation.roblox.com/v1/phone` →
/// `{ "phone": "***1234" | null, "isVerified": bool, ... }`.
pub async fn get_phone_status(security_token: &str, client: &reqwest::Client) -> Result<ContactStatus, String> {
    let body = security_get(
        format!("{}/v1/phone", endpoints::host("accountinformation")),
        security_token,
        client,
    )
    .await?;
    contact_of(&body, "phone", "isVerified")
}

/// `GET twostepverification.roblox.com/v1/users/{id}/configuration` →
/// `{ "methods": [{ "mediaType": "Email", "enabled": true }, ...] }`.
pub async fn get_two_step_status(
    security_token: &str,
    user_id: i64,
    client: &reqwest::Client,
) -> Result<TwoStepStatus, String> {
    let body = security_get(
        format!("{}/v1/users/{}/configuration", endpoints::host("twostepverification"), user_id),
        security_token,
        client,
    )
    .await?;
    let Some(methods) = body.get("methods").and_then(|m| m.as_array()) else {
        return unexpected();
    };
    let methods: Vec<String> = methods
        .iter()
        .filter(|m| m.get("enabled").and_then(|e| e.as_bool()) == Some(true))
        .filter_map(|m| m.get("mediaType").and_then(|t| t.as_str()).map(str::to_string))
        .collect();
    Ok(TwoStepStatus { enabled: !methods.is_empty(), methods })
}

/// `GET premiumfeatures.roblox.com/v1/users/{id}/validate-membership` → `true`/`false`.
pub async fn get_premium_status(
    security_token: &str,
    user_id: i64,
    client: &reqwest::Client,
) -> Result<bool, String> {
    let body = security_get(
        format!("{}/v1/users/{}/validate-membership", endpoints::host("premiumfeatures"), user_id),
        security_token,
        client,
    )
    .await?;
    body.as_bool().map_or_else(unexpected, Ok)
}

/// `{ "count": N }` de uma contagem; sem o número é erro, nunca zero.
fn count_of(body: &serde_json::Value) -> Result<i64, String> {
    body.get("count").and_then(|c| c.as_i64()).map_or_else(unexpected, Ok)
}

/// Pedidos de amizade esperando resposta:
/// `GET friends.roblox.com/v1/user/friend-requests/count` → `{ "count": N }`.
pub async fn get_friend_request_count(security_token: &str, client: &reqwest::Client) -> Result<i64, String> {
    let body = security_get(
        format!("{}/v1/user/friend-requests/count", endpoints::host("friends")),
        security_token,
        client,
    )
    .await?;
    count_of(&body)
}

/// Mensagens não lidas:
/// `GET privatemessages.roblox.com/v1/messages/unread/count` → `{ "count": N }`.
pub async fn get_unread_message_count(security_token: &str, client: &reqwest::Client) -> Result<i64, String> {
    let body = security_get(
        format!("{}/v1/messages/unread/count", endpoints::host("privatemessages")),
        security_token,
        client,
    )
    .await?;
    count_of(&body)
}

#[cfg(test)]
mod account_security_http_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    async fn mount(sub: &str, route: &str, token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path(sub, route)))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    fn client() -> reqwest::Client {
        http_client::client()
    }

    #[tokio::test]
    async fn an_email_without_address_is_never_verified() {
        mount(
            "accountsettings",
            "/v1/email",
            "sec-mail-none",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "emailAddress": null, "verified": true })),
        )
        .await;
        let status = get_email_status("sec-mail-none", &client()).await.unwrap();
        assert_eq!(status, ContactStatus { present: false, verified: false });
    }

    #[tokio::test]
    async fn a_verified_email_reads_as_verified() {
        mount(
            "accountsettings",
            "/v1/email",
            "sec-mail-ok",
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "emailAddress": "a***@x.com", "verified": true })),
        )
        .await;
        let status = get_email_status("sec-mail-ok", &client()).await.unwrap();
        assert_eq!(status, ContactStatus { present: true, verified: true });
    }

    #[tokio::test]
    async fn a_phone_answer_without_the_flag_is_an_error_not_a_no() {
        mount(
            "accountinformation",
            "/v1/phone",
            "sec-phone-odd",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "phone": "***12" })),
        )
        .await;
        assert!(get_phone_status("sec-phone-odd", &client()).await.is_err());
    }

    #[tokio::test]
    async fn two_step_lists_only_the_enabled_methods() {
        mount(
            "twostepverification",
            "/v1/users/77/configuration",
            "sec-2sv",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "primaryMediaType": "Authenticator",
                "methods": [
                    { "mediaType": "Email", "enabled": false },
                    { "mediaType": "Authenticator", "enabled": true }
                ]
            })),
        )
        .await;
        let status = get_two_step_status("sec-2sv", 77, &client()).await.unwrap();
        assert_eq!(status, TwoStepStatus { enabled: true, methods: vec!["Authenticator".into()] });
    }

    #[tokio::test]
    async fn the_counts_read_the_number_and_never_make_up_a_zero() {
        mount(
            "friends",
            "/v1/user/friend-requests/count",
            "sec-count",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "count": 4 })),
        )
        .await;
        mount(
            "privatemessages",
            "/v1/messages/unread/count",
            "sec-count",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "other": 1 })),
        )
        .await;
        assert_eq!(get_friend_request_count("sec-count", &client()).await, Ok(4));
        assert!(get_unread_message_count("sec-count", &client()).await.is_err());
    }

    #[tokio::test]
    async fn premium_reads_the_bare_boolean_and_a_401_is_an_error() {
        mount(
            "premiumfeatures",
            "/v1/users/78/validate-membership",
            "sec-prem",
            ResponseTemplate::new(200).set_body_string("true"),
        )
        .await;
        assert_eq!(get_premium_status("sec-prem", 78, &client()).await, Ok(true));
        mount(
            "premiumfeatures",
            "/v1/users/79/validate-membership",
            "sec-prem-dead",
            ResponseTemplate::new(401),
        )
        .await;
        assert!(get_premium_status("sec-prem-dead", 79, &client()).await.is_err());
    }
}

// Situação da conta ("Account status"): nas duas builds desde 03/12/2026 (o
// relatório "Check account" virou grátis). `include!` de roblox.rs.

/// A situação da conta que o Roblox mostra em "Account status" (a barra de
/// "Banned" a "All good"): `GET usermoderation.roblox.com/v1/account-standing`.
/// `status` vai como o Roblox escreve (`all_good`, `critical`…): nome novo
/// aparece na tela como veio, em vez de virar um "tudo certo" inventado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStanding {
    pub status: String,
    /// A frase do Roblox para essa situação, quando há.
    pub description: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StandingInfo {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    status_description: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StandingBody {
    #[serde(default)]
    status_info: Option<StandingInfo>,
}

/// Lê a situação da conta. Leitura pura, como [`get_moderation_status`]. Resposta
/// sem `statusInfo.status` é erro: não dá para dizer que a conta está bem.
pub async fn get_account_standing(
    security_token: &str,
    client: &reqwest::Client,
) -> Result<AccountStanding, ModerationFailure> {
    let response = client
        .get(format!("{}/v1/account-standing", endpoints::host("usermoderation")))
        .header(COOKIE, cookie_header(security_token))
        .header("Accept", "application/json")
        .send_noting()
        .await
        .map_err(|e| ModerationFailure::Other(http_client::describe_error(&e)))?;

    match response.status().as_u16() {
        200..=299 => {}
        401 => return Err(ModerationFailure::Unauthorized),
        429 => return Err(ModerationFailure::RateLimited),
        status => return Err(ModerationFailure::Other(format!("Account status check failed (status {status})"))),
    }

    let unexpected = || ModerationFailure::Other("Unexpected account status response".to_string());
    let text = response
        .text()
        .await
        .map_err(|e| ModerationFailure::Other(format!("Failed to read the account status: {e}")))?;
    let body: StandingBody = serde_json::from_str(&text).map_err(|_| unexpected())?;
    let info = body.status_info.ok_or_else(unexpected)?;
    let status = non_empty(info.status).ok_or_else(unexpected)?;
    Ok(AccountStanding { status, description: non_empty(info.status_description) })
}

// Presence: where users are right now (website, in a game, in Studio).

/// One entry of `presence/v1/presence/users`.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPresence {
    pub user_presence_type: i32,
    #[serde(default)]
    pub last_location: String,
    pub place_id: Option<i64>,
    pub root_place_id: Option<i64>,
    pub game_id: Option<String>,
    pub universe_id: Option<i64>,
    pub user_id: i64,
    #[serde(default)]
    pub last_online: String,
}

/// Presence read without an account.
pub async fn get_presence(user_ids: &[i64]) -> Result<Vec<UserPresence>, String> {
    get_presence_as(None, user_ids).await
}

/// Presence read as an account (it sees the games of its friends). Never
/// retried: on a 429 the message carries the `Retry-After` so the Follow tab
/// waits that long itself.
pub async fn get_presence_as(security_token: Option<&str>, user_ids: &[i64]) -> Result<Vec<UserPresence>, String> {
    let request = http_client::client()
        .post(format!("{}/v1/presence/users", endpoints::host("presence")))
        .maybe_account(security_token)
        .json(&serde_json::json!({ "userIds": user_ids.to_vec() }));
    let response = send_once(request).await?;
    let status = response.status();
    if !status.is_success() {
        let wait = (status == reqwest::StatusCode::TOO_MANY_REQUESTS)
            .then(|| response.headers().get(reqwest::header::RETRY_AFTER))
            .flatten()
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok());
        return Err(match wait {
            Some(secs) => format!("Failed to get presence (status {}, retry after {secs} s)", status.as_u16()),
            None => format!("Failed to get presence (status {})", status.as_u16()),
        });
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse").await?;
    Ok(decodable_items(body.get("userPresences")))
}

// Thumbnails asked straight from the API (the batched, cached path is
// `api::batch::ImageCache`) and avatar faces by player token.

/// One item of `thumbnails/v1/batch`. Accepts `thumbnailType` as well as
/// `type` on the way in; always writes `type`.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailRequest {
    pub request_id: String,
    #[serde(rename = "type", alias = "thumbnailType")]
    pub thumbnail_type: String,
    pub target_id: i64,
    pub size: String,
    pub format: String,
}

/// One thumbnail as the API answers it.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailResponse {
    pub target_id: i64,
    pub image_url: Option<String>,
    #[serde(default)]
    pub error_code: i32,
    #[serde(default)]
    pub request_id: String,
    #[serde(default)]
    pub state: String,
}

/// An avatar face for a server's player token.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenHeadshot {
    pub token: String,
    pub image_url: String,
}

/// Items per `thumbnails/v1/batch` request.
const THUMBNAIL_BATCH_CHUNK: usize = 100;

/// POSTs one batch body (no cookie, throttle retried) and returns its `data`.
async fn post_thumbnail_batch<T: Serialize>(client: &reqwest::Client, items: &[T]) -> Result<serde_json::Value, String> {
    let url = format!("{}/v1/batch", endpoints::host("thumbnails"));
    let response = send_with_retry(|| client.post(&url).json(items)).await?;
    if !response.status().is_success() {
        return Err(status_failure("Batch request failed", &response));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse").await?;
    Ok(body.get("data").cloned().unwrap_or(serde_json::Value::Null))
}

pub async fn batch_thumbnails(requests: Vec<ThumbnailRequest>) -> Result<Vec<ThumbnailResponse>, String> {
    let client = http_client::client();
    let mut answers = Vec::new();
    for chunk in requests.chunks(THUMBNAIL_BATCH_CHUNK) {
        let data = post_thumbnail_batch(&client, chunk).await?;
        answers.extend(decodable_items::<ThumbnailResponse>(Some(&data)));
    }
    Ok(answers)
}

/// Headshots of many users in one GET.
pub async fn get_avatar_headshots(user_ids: &[i64], size: &str) -> Result<Vec<ThumbnailResponse>, String> {
    if user_ids.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<String> = user_ids.iter().map(i64::to_string).collect();
    let url = format!(
        "{}/v1/users/avatar-headshot?size={}&format=png&userIds={}",
        endpoints::host("thumbnails"),
        size,
        ids.join(",")
    );
    let client = http_client::client();
    let response = send_with_retry(|| client.get(&url)).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get headshots", &response));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse").await?;
    Ok(decodable_items(body.get("data")))
}

/// Asset thumbnails, with a placeholder for the ones still being made.
pub async fn get_asset_thumbnails(
    asset_ids: &[i64],
    size: &str,
    security_token: Option<&str>,
) -> Result<Vec<ThumbnailResponse>, String> {
    if asset_ids.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<String> = asset_ids.iter().map(i64::to_string).collect();
    let url = format!(
        "{}/v1/assets?assetIds={}&returnPolicy=PlaceHolder&size={}&format=Png&isCircular=false",
        endpoints::host("thumbnails"),
        ids.join(","),
        size
    );
    let response = send_once(http_client::client().get(url).maybe_account(security_token)).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get asset thumbnails", &response));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse").await?;
    Ok(decodable_items(body.get("data")))
}

/// Faces for player tokens (the server list knows tokens, not user ids).
/// Tokens are trimmed, blanks dropped and repeats asked once; only finished
/// faces of tokens that were asked come back.
pub async fn get_token_headshots(tokens: &[String], size: &str) -> Result<Vec<TokenHeadshot>, String> {
    let mut unique: Vec<&str> = Vec::new();
    for token in tokens.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
        if !unique.contains(&token) {
            unique.push(token);
        }
    }

    let client = http_client::client();
    let mut faces = Vec::new();
    for chunk in unique.chunks(THUMBNAIL_BATCH_CHUNK) {
        let items: Vec<serde_json::Value> = chunk
            .iter()
            .map(|token| {
                serde_json::json!({
                    "requestId": token,
                    "token": token,
                    "targetId": 0,
                    "type": "AvatarHeadShot",
                    "size": size,
                    "format": "png",
                })
            })
            .collect();
        let data = post_thumbnail_batch(&client, &items).await?;
        for item in data.as_array().into_iter().flatten() {
            let request_id = item["requestId"].as_str().unwrap_or_default();
            let image_url = item["imageUrl"].as_str().unwrap_or_default();
            let done = item["state"].as_str() == Some("Completed");
            if done && !image_url.is_empty() && chunk.contains(&request_id) {
                faces.push(TokenHeadshot { token: request_id.to_string(), image_url: image_url.to_string() });
            }
        }
    }
    Ok(faces)
}

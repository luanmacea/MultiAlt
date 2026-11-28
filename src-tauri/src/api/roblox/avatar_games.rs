// Avatar (wear, outfits), places, server lists, joining a game, game search
// and the places of a universe.

/// One saved outfit of a user.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct OutfitInfo {
    pub id: i64,
    pub name: String,
}

/// `games/v1/games/multiget-place-details`, one place.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceDetails {
    pub place_id: i64,
    pub universe_id: i64,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub source_name: String,
    #[serde(default)]
    pub source_description: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub reason_prohibited: String,
}

/// One running server of a place.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerData {
    pub id: String,
    pub max_players: i32,
    pub playing: i32,
    #[serde(default)]
    pub player_tokens: Vec<String>,
    #[serde(default)]
    pub fps: f64,
    pub ping: Option<f64>,
    pub name: Option<String>,
    pub vip_server_id: Option<i64>,
    pub access_code: Option<String>,
}

/// A page of servers, in the order the API sorted them.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServersResponse {
    pub data: Vec<ServerData>,
    pub next_page_cursor: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateServerOwner {
    #[serde(default)]
    pub id: i64,
    pub name: Option<String>,
    pub display_name: Option<String>,
}

/// A private server the account can see. `id` (the Job ID) is null while the
/// server is empty.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateServerData {
    pub id: Option<String>,
    pub name: Option<String>,
    pub vip_server_id: Option<i64>,
    pub access_code: Option<String>,
    #[serde(default)]
    pub max_players: i32,
    #[serde(default)]
    pub playing: i32,
    pub owner: Option<PrivateServerOwner>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateServersResponse {
    #[serde(default)]
    pub data: Vec<PrivateServerData>,
    pub next_page_cursor: Option<String>,
}

/// One place of a universe.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct UniversePlace {
    pub id: i64,
    #[serde(default)]
    pub name: String,
}

/// Places per `multiget-place-details` request.
const PLACE_DETAILS_CHUNK: usize = 50;

/// `&cursor=<value>` with the value percent-encoded, or nothing for an absent
/// or empty cursor. A Roblox cursor can carry `+`, `/` and `=`, which a raw
/// query string would change (`+` reads as a space).
fn cursor_query(cursor: Option<&str>) -> String {
    match cursor.filter(|c| !c.is_empty()) {
        Some(c) => format!("&cursor={}", urlencoding::encode(c)),
        None => String::new(),
    }
}

/// POSTs one part of the avatar. Its status is not checked (only the assets
/// step can fail the whole change); a transport error stops everything.
async fn avatar_step(security_token: &str, csrf: &str, path: &str, body: &serde_json::Value) -> Result<reqwest::Response, String> {
    let request = http_client::client()
        .post(format!("{}{}", endpoints::host("avatar"), path))
        .with_account(security_token)
        .json(body);
    crate::api::auth::send_with_csrf_retry(request, csrf).await
}

/// Applies an avatar description (`playerAvatarType`, `scales`/`scale`,
/// `bodyColors`, `assets`, each only when present) and returns the asset ids
/// Roblox refused to wear.
pub async fn set_avatar(security_token: &str, avatar_json: serde_json::Value) -> Result<Vec<i64>, String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;

    if let Some(kind) = avatar_json.get("playerAvatarType") {
        let body = serde_json::json!({ "playerAvatarType": kind });
        avatar_step(security_token, &csrf, "/v1/avatar/set-player-avatar-type", &body).await?;
    }
    if let Some(scales) = avatar_json.get("scales").or_else(|| avatar_json.get("scale")) {
        avatar_step(security_token, &csrf, "/v1/avatar/set-scales", scales).await?;
    }
    if let Some(colors) = avatar_json.get("bodyColors") {
        avatar_step(security_token, &csrf, "/v1/avatar/set-body-colors", colors).await?;
    }

    let Some(assets) = avatar_json.get("assets") else {
        return Ok(Vec::new());
    };
    let body = serde_json::json!({ "assets": assets });
    let response = avatar_step(security_token, &csrf, "/v2/avatar/set-wearing-assets", &body).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to wear assets", &response));
    }
    let answer: serde_json::Value = response.json().await.unwrap_or_default();
    Ok(answer["invalidAssetIds"]
        .as_array()
        .map(|ids| ids.iter().filter_map(|id| id.as_i64()).collect())
        .unwrap_or_default())
}

/// The first 50 outfits of a user (public read).
pub async fn get_outfits(user_id: i64) -> Result<Vec<OutfitInfo>, String> {
    let url = format!("{}/v1/users/{}/outfits?page=1&itemsPerPage=50", endpoints::host("avatar"), user_id);
    let response = send_once(http_client::client().get(url)).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get outfits", &response));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse outfits").await?;
    Ok(decodable_items(body.get("data")))
}

pub async fn get_outfit_details(outfit_id: i64) -> Result<serde_json::Value, String> {
    let url = format!("{}/v1/outfits/{}/details", endpoints::host("avatar"), outfit_id);
    let response = send_once(http_client::client().get(url)).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get outfit details", &response));
    }
    decode_json(response, "Failed to parse outfit details").await
}

/// Details of many places, 50 per request. A refused chunk is skipped.
pub async fn get_place_details(place_ids: &[i64], security_token: Option<&str>) -> Result<Vec<PlaceDetails>, String> {
    let client = http_client::client();
    let base = format!("{}/v1/games/multiget-place-details", endpoints::host("games"));
    let mut details = Vec::new();
    for chunk in place_ids.chunks(PLACE_DETAILS_CHUNK) {
        let query: Vec<String> = chunk.iter().map(|id| format!("placeIds={id}")).collect();
        let request = client.get(format!("{base}?{}", query.join("&"))).maybe_account(security_token);
        let response = send_once(request).await?;
        if !response.status().is_success() {
            continue;
        }
        let page: Vec<PlaceDetails> = decode_json(response, "Failed to parse").await?;
        details.extend(page);
    }
    Ok(details)
}

/// Public servers, ascending, full ones included.
#[cfg(any(test, feature = "webserver"))]
pub async fn get_servers(
    place_id: i64,
    server_type: &str,
    cursor: Option<&str>,
    security_token: Option<&str>,
) -> Result<ServersResponse, String> {
    get_servers_page(place_id, server_type, cursor, security_token, "Asc", false).await
}

/// One page of servers. The order comes from the API (`sortOrder`): `desc` in
/// any case is descending, anything else ascending.
pub async fn get_servers_page(
    place_id: i64,
    server_type: &str,
    cursor: Option<&str>,
    security_token: Option<&str>,
    sort_order: &str,
    exclude_full: bool,
) -> Result<ServersResponse, String> {
    let order = if sort_order.eq_ignore_ascii_case("desc") { "Desc" } else { "Asc" };
    let vip = server_type == "VIP";
    let mut url = format!(
        "{}/v1/games/{}/servers/{}?sortOrder={}&limit={}",
        endpoints::host("games"),
        place_id,
        server_type,
        order,
        if vip { 25 } else { 100 }
    );
    if exclude_full {
        url.push_str("&excludeFullGames=true");
    }
    url.push_str(&cursor_query(cursor));

    let client = http_client::client();
    let response = send_with_retry(|| {
        let request = client.get(&url).maybe_account(security_token);
        if vip {
            request.accept_json()
        } else {
            request
        }
    })
    .await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get servers", &response));
    }
    decode_json(response, "Failed to parse servers").await
}

/// The private servers of a place the account can see, 25 per page.
pub async fn get_private_servers(
    place_id: i64,
    cursor: Option<&str>,
    security_token: &str,
) -> Result<PrivateServersResponse, String> {
    let url = format!(
        "{}/v1/games/{}/private-servers?sortOrder=Asc&limit=25{}",
        endpoints::host("games"),
        place_id,
        cursor_query(cursor)
    );
    let client = http_client::client();
    let response = send_with_retry(|| client.get(&url).with_account(security_token).accept_json()).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get private servers", &response));
    }
    decode_json(response, "Failed to parse private servers").await
}

/// POST to a `gamejoin/v1` endpoint as the Roblox client, with CSRF.
async fn post_game_join(security_token: &str, path: &str, body: serde_json::Value) -> Result<reqwest::Response, String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    let request = game_join_client()
        .post(format!("{}{}", endpoints::host("gamejoin"), path))
        .with_account(security_token)
        .json(&body);
    crate::api::auth::send_with_csrf_retry(request, &csrf).await
}

/// Join a specific server (Job ID). Only a 2xx body is trusted: a 403 also
/// comes with JSON that looks like a join.
pub async fn join_game_instance(
    security_token: &str,
    place_id: i64,
    game_id: &str,
    teleport: bool,
) -> Result<serde_json::Value, String> {
    let mut body = serde_json::json!({ "gameId": game_id, "placeId": place_id });
    if teleport {
        body["isTeleport"] = serde_json::Value::Bool(true);
    }
    let response = post_game_join(security_token, "/v1/join-game-instance", body).await?;
    if !response.status().is_success() {
        return Err(format!("Failed to join game instance: {}", body_text(response).await));
    }
    decode_json(response, "Failed to parse join response").await
}

/// Join any server of a place.
pub async fn join_game(security_token: &str, place_id: i64) -> Result<serde_json::Value, String> {
    let response = post_game_join(security_token, "/v1/join-game", serde_json::json!({ "placeId": place_id })).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let excerpt = body_excerpt(response, 200).await;
        return Err(format!("Failed to join game (status {status}) {excerpt}"));
    }
    decode_json(response, "Failed to parse join response").await
}

/// A fresh hex session id for the explore/search APIs.
fn search_session_id() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        let nanos = std::time::UNIX_EPOCH
            .elapsed()
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        bytes.copy_from_slice(&nanos.to_le_bytes());
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Without a keyword: the home sorts. With one: the omni search.
pub async fn search_games(security_token: Option<&str>, keyword: &str, _start: i32) -> Result<serde_json::Value, String> {
    let session = search_session_id();
    let apis = endpoints::host("apis");
    let (url, failure) = if keyword.is_empty() {
        (format!("{apis}/explore-api/v1/get-sorts?sessionId={session}"), "Failed to get games")
    } else {
        (
            format!(
                "{apis}/search-api/omni-search?searchQuery={}&sessionId={session}",
                urlencoding::encode(keyword)
            ),
            "Failed to search games",
        )
    };
    let client = http_client::client();
    let response = send_with_retry(|| client.get(&url).maybe_account(security_token)).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let excerpt = body_excerpt(response, 200).await;
        return Err(format!("{failure} (status {status}) {excerpt}"));
    }
    decode_json(response, "Failed to parse").await
}

/// Every place of a universe, page after page. A refused page ends the walk
/// with what was already read.
pub async fn get_universe_places(universe_id: i64, security_token: Option<&str>) -> Result<Vec<UniversePlace>, String> {
    let client = http_client::client();
    let base = format!("{}/v1/universes/{}/places?sortOrder=Asc&limit=100", endpoints::host("develop"), universe_id);
    let mut places = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let url = format!("{base}{}", cursor_query(cursor.as_deref()));
        let response = send_once(client.get(url).maybe_account(security_token)).await?;
        if !response.status().is_success() {
            break;
        }
        let page: serde_json::Value = decode_json(response, "Failed to parse").await?;
        places.extend(decodable_items::<UniversePlace>(page.get("data")));
        match page["nextPageCursor"].as_str().filter(|c| !c.is_empty()) {
            Some(next) => cursor = Some(next.to_string()),
            None => break,
        }
    }
    Ok(places)
}

#[cfg(test)]
mod page_cursor_encoding_tests {
    //! Owner decision D6: a page cursor reaches Roblox exactly as it came,
    //! even with `+`, `/` and `=` in it (a raw `+` reads as a space).
    use super::*;
    use crate::api::endpoints::test_support::{mock_path, mock_server};
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, ResponseTemplate};

    const CURSOR: &str = "b09rw+page/2==";
    const ENCODED: &str = "cursor=b09rw%2Bpage%2F2%3D%3D";

    async fn queries_to(route: &str) -> Vec<String> {
        mock_server()
            .await
            .received_requests()
            .await
            .unwrap_or_default()
            .into_iter()
            .filter(|r| r.url.path() == route)
            .map(|r| r.url.query().unwrap_or_default().to_string())
            .collect()
    }

    #[tokio::test]
    async fn a_server_list_cursor_is_percent_encoded() {
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games/9119001/servers/Public")))
            .and(query_param("cursor", CURSOR))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "data": [], "nextPageCursor": null })))
            .mount(mock_server().await)
            .await;

        get_servers_page(9119001, "Public", Some(CURSOR), Some("b09rw-cursor"), "Asc", false)
            .await
            .expect("the cursor must arrive unchanged");
        let sent = queries_to("/games/v1/games/9119001/servers/Public").await;
        assert!(sent.iter().all(|q| q.contains(ENCODED)), "{sent:?}");
    }

    #[tokio::test]
    async fn a_universe_places_cursor_is_percent_encoded() {
        let server = mock_server().await;
        Mock::given(method("GET"))
            .and(path(mock_path("develop", "/v1/universes/9119002/places")))
            .and(|r: &wiremock::Request| !r.url.query_pairs().any(|(k, _)| k == "cursor"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(serde_json::json!({ "data": [{ "id": 1 }], "nextPageCursor": CURSOR })),
            )
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path(mock_path("develop", "/v1/universes/9119002/places")))
            .and(query_param("cursor", CURSOR))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "data": [{ "id": 2 }] })))
            .mount(server)
            .await;

        let ids: Vec<i64> = get_universe_places(9119002, None).await.unwrap().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, vec![1, 2], "the second page is only reached with the cursor intact");
        let sent = queries_to("/develop/v1/universes/9119002/places").await;
        assert!(sent.iter().any(|q| q.contains(ENCODED)), "{sent:?}");
    }
}

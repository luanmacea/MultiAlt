// Private server links and share links: turning whatever the user pasted
// (a code, a URL, an encoded URL, `vip:<code>`) into the link code, and the
// link code into the access code the launcher needs.

/// Percent-decodes `value`; text that does not decode stays as it was.
fn decode_url_component(value: &str) -> String {
    match urlencoding::decode(value) {
        Ok(decoded) => decoded.into_owned(),
        Err(_) => value.to_string(),
    }
}

/// A value that actually names something: not empty, `null` or `undefined`.
fn is_present_value(value: &str) -> bool {
    !(value.is_empty() || value.eq_ignore_ascii_case("null") || value.eq_ignore_ascii_case("undefined"))
}

/// The first meaningful value of the query parameter `key` (name compared
/// without case) in `input`. The text after `#` is ignored; `?` and `&` both
/// separate parameters, so a URL nested in another one is searched too.
fn query_param_value(input: &str, key: &str) -> Option<String> {
    let before_fragment = input.split('#').next().unwrap_or_default();
    before_fragment
        .split(['?', '&'])
        .filter_map(|pair| pair.split_once('='))
        .filter(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, raw)| decode_url_component(raw).trim().to_string())
        .find(|value| is_present_value(value))
}

/// [`query_param_value`] on the text as given, then once on its decoded form
/// (a whole URL pasted already percent-encoded).
fn extract_query_param_value_recursive(input: &str, key: &str) -> Option<String> {
    if let Some(found) = query_param_value(input, key) {
        return Some(found);
    }
    let decoded = decode_url_component(input);
    if decoded == input {
        return None;
    }
    query_param_value(&decoded, key)
}

/// Markers of a share link, whose code travels in the `code` parameter.
const SHARE_LINK_MARKERS: [&str; 5] = ["/share?", "/share-links", "navigation/share_links", "type=server", "pid=server"];

/// The private server link code inside whatever the user pasted.
fn normalize_private_link_code(input: &str) -> String {
    let text = input.trim();
    if text.is_empty() {
        return String::new();
    }
    if let Some(code) = ["privateServerLinkCode", "linkCode"]
        .iter()
        .find_map(|key| extract_query_param_value_recursive(text, key))
    {
        return code;
    }
    let lower = text.to_ascii_lowercase();
    if lower.starts_with("code=") || SHARE_LINK_MARKERS.iter().any(|m| lower.contains(m)) {
        if let Some(code) = extract_query_param_value_recursive(text, "code") {
            return code;
        }
    }
    let rest = if lower.starts_with("vip:") { &text[4..] } else { text };
    decode_url_component(rest).trim().to_string()
}

/// Cleans a candidate access code: trimmed, quotes at the ends removed.
fn clean_access_code(raw: &str) -> Option<String> {
    let value = raw.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    is_present_value(value).then(|| value.to_string())
}

/// The text after the first `marker` up to `end`, if both are there.
fn text_between<'a>(page: &'a str, marker: &str, end: char) -> Option<&'a str> {
    let start = page.find(marker)? + marker.len();
    let tail = &page[start..];
    tail.find(end).map(|stop| &tail[..stop])
}

/// The first quoted argument of `Roblox.GameLauncher.joinPrivateGame(`.
fn launcher_access_code(page: &str) -> Option<&str> {
    let marker = "Roblox.GameLauncher.joinPrivateGame(";
    let tail = &page[page.find(marker)? + marker.len()..];
    let open = tail.find(['\'', '"'])?;
    let quote = tail[open..].chars().next()?;
    let inner = &tail[open + 1..];
    inner.find(quote).map(|stop| &inner[..stop])
}

/// The access code in a game or share page. Each shape is looked for once, at
/// its first occurrence; an empty or `null` value there moves on to the next
/// shape.
fn find_access_code(page: &str) -> Option<String> {
    if let Some(code) = launcher_access_code(page).and_then(clean_access_code) {
        return Some(code);
    }
    let shapes: [(&str, char); 4] = [
        ("\"accessCode\":\"", '"'),
        ("\\\"accessCode\\\":\\\"", '\\'),
        ("accessCode=\"", '"'),
        ("accessCode='", '\''),
    ];
    shapes
        .iter()
        .find_map(|(marker, end)| text_between(page, marker, *end).and_then(clean_access_code))
}

/// The access code of a private server link. Asks the pages that render it,
/// in order, until one shows the code.
pub async fn parse_private_server_link_code(
    security_token: &str,
    place_id: i64,
    link_code: &str,
) -> Result<String, String> {
    const NOT_FOUND: &str = "Failed to parse private server access code";
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    let code = normalize_private_link_code(link_code);
    if code.is_empty() {
        return Err(NOT_FOUND.to_string());
    }

    let encoded = urlencoding::encode(&code);
    let www = endpoints::host("www");
    let web = endpoints::host("web");
    let pages = [
        format!("{www}/games/{place_id}?privateServerLinkCode={encoded}"),
        format!("{www}/share-links?code={encoded}&type=Server"),
        format!("{www}/share?code={encoded}&type=Server"),
        format!("{web}/games/{place_id}?privateServerLinkCode={encoded}"),
        format!("{web}/share-links?code={encoded}&type=Server"),
    ];
    let referer = format!("{www}/games/{place_id}");
    let client = game_join_client();
    for page in pages {
        let request = client
            .get(page)
            .with_account(security_token)
            .header(reqwest::header::REFERER, referer.as_str());
        let response = crate::api::auth::send_with_csrf_retry(request, &csrf).await?;
        if !response.status().is_success() {
            continue;
        }
        let html = response.text().await.map_err(|e| format!("Failed to read response: {e}"))?;
        if let Some(access) = find_access_code(&html) {
            return Ok(access);
        }
    }
    Err(NOT_FOUND.to_string())
}

/// Resolves a share link (`code` of a share URL, or the bare id) through the
/// share links API.
pub async fn resolve_share_link_payload(
    security_token: &str,
    link_id: &str,
    link_type: &str,
) -> Result<serde_json::Value, String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    let id = extract_query_param_value_recursive(link_id, "code")
        .unwrap_or_else(|| decode_url_component(link_id).trim().to_string());
    if id.is_empty() {
        return Err("Missing share link code".to_string());
    }

    let www = endpoints::host("www");
    let request = game_join_client()
        .post(format!("{}/sharelinks/v1/resolve-link", endpoints::host("apis")))
        .with_account(security_token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ORIGIN, www.as_str())
        .header(reqwest::header::REFERER, format!("{www}/share-links"))
        .json(&serde_json::json!({ "linkId": id, "linkType": link_type }));
    let response = crate::api::auth::send_with_csrf_retry(request, &csrf).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = body_text(response).await;
        return Err(format!("Failed to resolve share link (status {status}): {}", body.trim()));
    }
    decode_json(response, "Failed to parse response").await
}

/// The root place of a universe, read as the account.
async fn root_place_of_universe(security_token: &str, universe_id: i64) -> Result<Option<i64>, String> {
    let request = game_join_client()
        .get(format!("{}/v1/games?universeIds={}", endpoints::host("games"), universe_id))
        .with_account(security_token);
    let response = send_once(request).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = body_text(response).await;
        return Err(format!(
            "Failed to resolve root place from universe (status {status}): {}",
            body.trim()
        ));
    }
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    Ok(body["data"][0]["rootPlaceId"].as_i64())
}

/// A server share link as `(place, link code)`. The place is `None` when the
/// link names neither a place nor a universe.
pub async fn resolve_share_server_link(security_token: &str, link_id: &str) -> Result<(Option<i64>, String), String> {
    let payload = resolve_share_link_payload(security_token, link_id, "Server").await?;
    let data = match &payload["privateServerInviteData"] {
        invite @ serde_json::Value::Object(_) => invite,
        _ => &payload["serverData"],
    };

    let link_code = data["linkCode"].as_str().map(str::trim).unwrap_or_default();
    if link_code.is_empty() {
        let refused = data["status"]
            .as_str()
            .map(|s| !s.eq_ignore_ascii_case("valid") && !s.eq_ignore_ascii_case("expired"))
            .unwrap_or(false);
        return Err(if refused {
            "Share link is not valid for server launch".to_string()
        } else {
            "Share link did not return a private server link code".to_string()
        });
    }

    let place = match (data["placeId"].as_i64(), data["universeId"].as_i64()) {
        (Some(place), _) => Some(place),
        (None, Some(universe)) => root_place_of_universe(security_token, universe).await?,
        (None, None) => None,
    };
    Ok((place, link_code.to_string()))
}

#[cfg(test)]
mod private_link_normalize_tests {
    use super::*;

    #[test]
    fn link_codes_come_out_of_every_pasted_shape() {
        let cases = [
            ("ABC", "ABC"),
            ("vip:XYZ", "XYZ"),
            ("VIP: spaced ", "spaced"),
            ("https://www.roblox.com/games/1/x?privateServerLinkCode=P1#frag", "P1"),
            ("https://www.roblox.com/share?code=S1&type=Server", "S1"),
            ("code=C1", "C1"),
            ("privateServerLinkCode=undefined&linkCode=L2", "L2"),
            ("A%20B", "A B"),
        ];
        for (input, expected) in cases {
            assert_eq!(normalize_private_link_code(input), expected, "{input:?}");
        }
        assert_eq!(normalize_private_link_code("   "), "");
    }

    #[test]
    fn the_access_code_ignores_null_values_at_a_marker() {
        assert_eq!(find_access_code("{\"accessCode\":\"null\"}"), None);
        assert_eq!(find_access_code("{\"accessCode\":\"\"} accessCode='AC'"), Some("AC".to_string()));
        assert_eq!(find_access_code("joinPrivateGame nothing"), None);
    }
}

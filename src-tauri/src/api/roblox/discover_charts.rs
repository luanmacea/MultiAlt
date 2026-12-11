// As fileiras do Descobrir no formato da página Charts do Roblox
// (roblox.com/charts): `explore-api/v1/get-sorts` com aparelho e país, e
// `explore-api/v1/get-sort-content` para uma fileira só. Público, sem cookie:
// nada aqui pode renovar sessão. Ver docs/features/server-list.md, "Descobrir".

/// Os aparelhos que o filtro da página Charts oferece (`filterType: device`).
pub const DISCOVER_DEVICES: &[&str] = &[
    "all",
    "computer",
    "high_end_phone",
    "low_end_phone",
    "high_end_tablet",
    "low_end_tablet",
    "console",
    "vr",
];

fn discover_device(device: &str) -> Result<&str, String> {
    DISCOVER_DEVICES
        .iter()
        .copied()
        .find(|known| *known == device)
        .ok_or_else(|| format!("Unknown device: {device}"))
}

/// `all` ou um código de país de duas letras.
fn discover_country(country: &str) -> Result<String, String> {
    let lower = country.trim().to_ascii_lowercase();
    if lower == "all" || (lower.len() == 2 && lower.chars().all(|c| c.is_ascii_lowercase())) {
        Ok(lower)
    } else {
        Err(format!("Unknown country: {country}"))
    }
}

/// Ids do Roblox (`sortId`, sessão): letras, números, `-` e `_`, sem espaço.
fn discover_token(value: &str, what: &str) -> Result<String, String> {
    let value = value.trim();
    if !value.is_empty() && value.len() <= 128 && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(value.to_string())
    } else {
        Err(format!("Invalid {what}"))
    }
}

/// O token de página vem do próprio Roblox (base64): passa adiante como veio.
fn discover_page_token(value: Option<&str>) -> Result<Option<String>, String> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(v) if v.len() <= 2048 && v.chars().all(|c| c.is_ascii_alphanumeric() || "+/=-_".contains(c)) => {
            Ok(Some(v.to_string()))
        }
        Some(_) => Err("Invalid page token".to_string()),
    }
}

async fn get_discover_json(url: &str, failure: &str) -> Result<serde_json::Value, String> {
    let client = http_client::client();
    // Sem cookie: a página Charts é pública. O 429 já é repetido aqui (400 ms,
    // 800 ms); se continuar, o erro leva "status 429" e a tela espera mais.
    let response = send_with_retry(|| client.get(url)).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let excerpt = body_excerpt(response, 200).await;
        return Err(format!("{failure} (status {status}) {excerpt}").trim_end().to_string());
    }
    decode_json(response, "Failed to parse").await
}

/// Uma página de fileiras da Charts. `sorts_page_token` é o
/// `nextSortsPageToken` da página anterior, como veio.
pub async fn get_discover_sorts(
    device: &str,
    country: &str,
    session_id: &str,
    sorts_page_token: Option<&str>,
) -> Result<serde_json::Value, String> {
    let device = discover_device(device)?;
    let country = discover_country(country)?;
    let session = discover_token(session_id, "session id")?;
    let token = discover_page_token(sorts_page_token)?;
    let mut url = format!(
        "{}/explore-api/v1/get-sorts?sessionId={session}&device={device}&country={country}",
        endpoints::host("apis")
    );
    if let Some(token) = token {
        url.push_str(&format!("&sortsPageToken={}", urlencoding::encode(&token)));
    }
    get_discover_json(&url, "Failed to get the charts").await
}

/// Os jogos de uma fileira só (a seta "→" e as fileiras que vêm sem jogos).
pub async fn get_discover_sort_content(
    sort_id: &str,
    device: &str,
    country: &str,
    session_id: &str,
    page_token: Option<&str>,
) -> Result<serde_json::Value, String> {
    let sort = discover_token(sort_id, "sort id")?;
    let device = discover_device(device)?;
    let country = discover_country(country)?;
    let session = discover_token(session_id, "session id")?;
    let token = discover_page_token(page_token)?;
    let mut url = format!(
        "{}/explore-api/v1/get-sort-content?sessionId={session}&sortId={sort}&device={device}&country={country}",
        endpoints::host("apis")
    );
    if let Some(token) = token {
        url.push_str(&format!("&pageToken={}", urlencoding::encode(&token)));
    }
    get_discover_json(&url, "Failed to get the chart").await
}

#[cfg(test)]
mod discover_charts_tests {
    use super::*;
    use crate::api::endpoints::test_support::{mock_path, mock_server};
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, Request, ResponseTemplate};

    fn no_cookie(req: &Request) -> bool {
        !req.headers.contains_key("cookie")
    }

    #[test]
    fn inputs_are_checked_before_any_request() {
        assert!(discover_device("computer").is_ok());
        assert!(discover_device("toaster").is_err());
        assert_eq!(discover_country("BR").unwrap(), "br");
        assert_eq!(discover_country("all").unwrap(), "all");
        assert!(discover_country("bra").is_err());
        assert!(discover_country("b&").is_err());
        assert!(discover_token("top-trending", "sort id").is_ok());
        assert!(discover_token("top trending&x=1", "sort id").is_err());
        assert!(discover_token("", "sort id").is_err());
        assert_eq!(discover_page_token(Some("eyJz+/==")).unwrap().as_deref(), Some("eyJz+/=="));
        assert!(discover_page_token(Some("a&b")).is_err());
        assert_eq!(discover_page_token(Some("  ")).unwrap(), None);
    }

    #[tokio::test]
    async fn sorts_go_with_device_country_and_session_and_without_a_cookie() {
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/explore-api/v1/get-sorts")))
            .and(query_param("sessionId", "dc-session-1"))
            .and(query_param("device", "computer"))
            .and(query_param("country", "br"))
            .and(no_cookie)
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "sorts": ["dc1"] })))
            .expect(1)
            .mount(mock_server().await)
            .await;
        let body = get_discover_sorts("computer", "BR", "dc-session-1", None).await.expect("sorts");
        assert_eq!(body, serde_json::json!({ "sorts": ["dc1"] }));
    }

    #[tokio::test]
    async fn the_next_page_token_is_passed_through_as_it_came() {
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/explore-api/v1/get-sorts")))
            .and(query_param("sessionId", "dc-session-2"))
            .and(query_param("sortsPageToken", "eyJzdGFydCI6Nn0="))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "sorts": ["page2"] })))
            .expect(1)
            .mount(mock_server().await)
            .await;
        let body = get_discover_sorts("all", "all", "dc-session-2", Some("eyJzdGFydCI6Nn0=")).await.expect("page 2");
        assert_eq!(body["sorts"][0], "page2");
    }

    #[tokio::test]
    async fn one_row_is_read_with_its_sort_id_and_page_token() {
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/explore-api/v1/get-sort-content")))
            .and(query_param("sessionId", "dc-session-3"))
            .and(query_param("sortId", "top-revisited"))
            .and(query_param("device", "console"))
            .and(query_param("country", "us"))
            .and(query_param("pageToken", "next1"))
            .and(no_cookie)
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "sortId": "top-revisited", "games": [] })))
            .expect(1)
            .mount(mock_server().await)
            .await;
        let body = get_discover_sort_content("top-revisited", "console", "us", "dc-session-3", Some("next1"))
            .await
            .expect("row");
        assert_eq!(body["sortId"], "top-revisited");
    }

    #[tokio::test]
    async fn a_short_429_is_retried_and_succeeds() {
        let server = mock_server().await;
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/explore-api/v1/get-sorts")))
            .and(query_param("sessionId", "dc-session-4"))
            .respond_with(ResponseTemplate::new(429))
            .up_to_n_times(1)
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/explore-api/v1/get-sorts")))
            .and(query_param("sessionId", "dc-session-4"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "sorts": [] })))
            .mount(server)
            .await;
        assert!(get_discover_sorts("computer", "all", "dc-session-4", None).await.is_ok());
    }

    #[tokio::test]
    async fn a_lasting_429_comes_back_as_an_error_the_screen_can_read() {
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/explore-api/v1/get-sort-content")))
            .and(query_param("sessionId", "dc-session-5"))
            .respond_with(ResponseTemplate::new(429))
            .mount(mock_server().await)
            .await;
        let err = get_discover_sort_content("top-trending", "computer", "all", "dc-session-5", None)
            .await
            .unwrap_err();
        assert!(err.contains("status 429"), "{err}");
    }

    #[tokio::test]
    async fn a_bad_input_makes_no_request() {
        assert!(get_discover_sorts("toaster", "br", "dc-session-6", None).await.is_err());
        assert!(get_discover_sort_content("a b", "computer", "br", "dc-session-6", None).await.is_err());
    }
}

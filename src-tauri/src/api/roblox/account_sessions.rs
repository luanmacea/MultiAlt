// Sessões ativas da conta (ideia 66), para a aba Security do Account
// Utilities. Nas duas builds. `include!` de roblox.rs.
//
// `GET apis.roblox.com/token-metadata-service/v1/sessions?desiredLimit=25[&nextCursor=..]`
// → `{ sessions: [{ token, agent: { type, value, os }, location: { city,
// subdivision, country }, lastAccessedIp, lastAccessedTimestampEpochMilliseconds,
// isCurrentSession }], hasMore, nextCursor }` (formato do `sleaze5/RobloxAccountManager`,
// que diz tê-lo conferido logado em 07/11/2026).
//
// Regras:
// - Só leitura (`GET`), por `read_without_refresh`. "Sair das outras" **não**
//   mora aqui: o único jeito é o refresh, que já existe (e desloga tudo).
// - O `token` e o IP de cada sessão **não saem** do backend: o token só serve
//   para tirar repetidas, e a tela pode estar sendo transmitida.
// - "Unknown" do Roblox vira vazio (a tela diz "Unknown device").

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSession {
    /// "App", "Browser"... (`agent.type`).
    pub kind: String,
    /// Navegador ou app (`agent.value`).
    pub agent: String,
    pub os: String,
    pub city: String,
    pub subdivision: String,
    pub country: String,
    /// Último uso, em ms desde 1970 (`None` quando o Roblox não diz).
    pub last_used_ms: Option<i64>,
    /// A sessão do próprio cookie que o app guarda.
    pub current: bool,
}

/// Teto de páginas: conta com centenas de sessões não prende a tela.
const SESSION_PAGES_MAX: usize = 10;

fn session_text(value: Option<&serde_json::Value>) -> String {
    let text = value.and_then(|v| v.as_str()).unwrap_or("").trim();
    if text.eq_ignore_ascii_case("unknown") || text.chars().count() > 256 {
        return String::new();
    }
    text.to_string()
}

fn session_millis(value: Option<&serde_json::Value>) -> Option<i64> {
    let value = value?;
    let ms = value.as_i64().or_else(|| value.as_str().and_then(|s| s.trim().parse::<i64>().ok()))?;
    (ms > 0).then_some(ms)
}

fn parse_sessions_page(body: &serde_json::Value, seen: &mut std::collections::HashSet<String>, out: &mut Vec<AccountSession>) -> Result<Option<String>, String> {
    let Some(items) = body.get("sessions").and_then(|s| s.as_array()) else {
        return Err("Unexpected response".to_string());
    };
    for item in items {
        // Sem token não dá para saber se é repetida; com token já visto, é.
        let token = item.get("token").and_then(|t| t.as_str()).unwrap_or("");
        if token.is_empty() || !seen.insert(token.to_string()) {
            continue;
        }
        let agent = item.get("agent");
        let location = item.get("location");
        out.push(AccountSession {
            kind: session_text(agent.and_then(|a| a.get("type"))),
            agent: session_text(agent.and_then(|a| a.get("value"))),
            os: session_text(agent.and_then(|a| a.get("os"))),
            city: session_text(location.and_then(|l| l.get("city"))),
            subdivision: session_text(location.and_then(|l| l.get("subdivision"))),
            country: session_text(location.and_then(|l| l.get("country"))),
            last_used_ms: session_millis(item.get("lastAccessedTimestampEpochMilliseconds")),
            current: item.get("isCurrentSession").and_then(|c| c.as_bool()).unwrap_or(false),
        });
    }
    let more = body.get("hasMore").and_then(|m| m.as_bool()).unwrap_or(false);
    let next = body.get("nextCursor").and_then(|c| c.as_str()).unwrap_or("").trim();
    Ok((more && !next.is_empty()).then(|| next.to_string()))
}

pub async fn get_account_sessions(security_token: &str, client: &reqwest::Client) -> Result<Vec<AccountSession>, String> {
    let url = format!("{}/token-metadata-service/v1/sessions", endpoints::host("apis"));
    let mut seen = std::collections::HashSet::new();
    let mut sessions = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..SESSION_PAGES_MAX {
        let mut query: Vec<(&str, String)> = vec![("desiredLimit", "25".to_string())];
        if let Some(c) = &cursor {
            query.push(("nextCursor", c.clone()));
        }
        let response = client
            .get(&url)
            .query(&query)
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
        let body = response.json::<serde_json::Value>().await.map_err(|_| "Unexpected response".to_string())?;
        match parse_sessions_page(&body, &mut seen, &mut sessions)? {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    // A desta conta primeiro, depois a usada por último.
    sessions.sort_by(|a, b| b.current.cmp(&a.current).then(b.last_used_ms.cmp(&a.last_used_ms)));
    Ok(sessions)
}

#[cfg(test)]
mod account_sessions_http_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path, query_param};
    use wiremock::{Mock, ResponseTemplate};

    fn route() -> String {
        mock_path("apis", "/token-metadata-service/v1/sessions")
    }

    #[tokio::test]
    async fn sessions_follow_the_cursor_skip_repeats_and_never_carry_the_token_or_ip() {
        let token = "sess-list";
        Mock::given(method("GET"))
            .and(path(route()))
            .and(header("cookie", cookie_of(token)))
            .and(query_param("nextCursor", "page2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "sessions": [
                    { "token": "t-old", "agent": { "type": "App", "value": "Roblox", "os": "Android" },
                      "location": { "city": "Unknown", "subdivision": "", "country": "Brazil" },
                      "lastAccessedTimestampEpochMilliseconds": 1700000000000_i64 },
                    { "token": "t-now", "agent": { "type": "Browser", "value": "Chrome", "os": "Windows" } }
                ],
                "hasMore": false, "nextCursor": null
            })))
            .with_priority(1)
            .mount(mock_server().await)
            .await;
        Mock::given(method("GET"))
            .and(path(route()))
            .and(header("cookie", cookie_of(token)))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "sessions": [
                    { "token": "t-now", "agent": { "type": "Browser", "value": "Chrome", "os": "Windows" },
                      "location": { "city": "Recife", "subdivision": "Pernambuco", "country": "Brazil" },
                      "lastAccessedIp": "203.0.113.9",
                      "lastAccessedTimestampEpochMilliseconds": "1763000000000", "isCurrentSession": true },
                    { "token": "", "agent": { "type": "App" } }
                ],
                "hasMore": true, "nextCursor": "page2"
            })))
            .with_priority(2)
            .mount(mock_server().await)
            .await;

        let sessions = get_account_sessions(token, &http_client::client()).await.unwrap();

        assert_eq!(sessions.len(), 2, "{sessions:?}");
        assert!(sessions[0].current);
        assert_eq!(sessions[0].city, "Recife");
        assert_eq!(sessions[0].last_used_ms, Some(1_763_000_000_000));
        assert_eq!(sessions[1].os, "Android");
        assert_eq!(sessions[1].city, "", "Roblox's \"Unknown\" becomes empty");
        let json = serde_json::to_string(&sessions).unwrap();
        assert!(!json.contains("203.0.113.9") && !json.contains("t-now"), "{json}");
    }

    #[tokio::test]
    async fn a_dead_session_and_an_odd_answer_are_errors() {
        Mock::given(method("GET"))
            .and(path(route()))
            .and(header("cookie", cookie_of("sess-dead")))
            .respond_with(ResponseTemplate::new(401))
            .mount(mock_server().await)
            .await;
        Mock::given(method("GET"))
            .and(path(route()))
            .and(header("cookie", cookie_of("sess-odd")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "other": [] })))
            .mount(mock_server().await)
            .await;
        assert!(get_account_sessions("sess-dead", &http_client::client()).await.is_err());
        assert!(get_account_sessions("sess-odd", &http_client::client()).await.is_err());
    }
}

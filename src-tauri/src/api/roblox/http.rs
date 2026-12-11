// Shared plumbing of the Roblox client: how a request carries the account,
// the special-purpose clients and the throttle-aware sender. Everything here is
// private to `api::roblox`; the sibling files use it through the `include!`.

/// Value of the `Cookie` header that signs a request in as an account.
fn cookie_header(security_token: &str) -> String {
    let mut value = String::with_capacity(security_token.len() + 15);
    value.push_str(".ROBLOSECURITY=");
    value.push_str(security_token);
    value
}

/// Decorations every request of this module picks from.
trait RobloxRequest: Sized {
    /// Signs the request in as the account of `security_token`.
    fn with_account(self, security_token: &str) -> Self;
    /// Signs in only when a token is given; an absent (or blank) token sends no
    /// `Cookie` header at all.
    fn maybe_account(self, security_token: Option<&str>) -> Self;
    /// Asks the service for JSON explicitly.
    fn accept_json(self) -> Self;
}

impl RobloxRequest for reqwest::RequestBuilder {
    fn with_account(self, security_token: &str) -> Self {
        self.header(COOKIE, cookie_header(security_token))
    }

    fn maybe_account(self, security_token: Option<&str>) -> Self {
        match security_token.filter(|t| !t.trim().is_empty()) {
            Some(token) => self.with_account(token),
            None => self,
        }
    }

    fn accept_json(self) -> Self {
        self.header(reqwest::header::ACCEPT, "application/json")
    }
}

/// The client the join endpoints expect: they answer the Roblox player, so the
/// requests say they come from it.
fn game_join_client() -> reqwest::Client {
    http_client::builder_for(http_client::ClientKind::PlayerAgent)
        .build()
        .expect("TLS backend for the game join client")
}

/// A client that hands a 3xx back instead of following it.
fn no_redirect_client() -> reqwest::Client {
    http_client::builder_for(http_client::ClientKind::NoRedirect)
        .build()
        .expect("TLS backend for the no-redirect client")
}

/// How many times [`send_with_retry`] sends the same request.
const THROTTLE_ATTEMPTS: u32 = 3;

/// Pause after attempt `n` (counted from 0): 400 ms, then 800 ms.
fn throttle_pause(n: u32) -> Duration {
    Duration::from_millis(400u64 << n)
}

/// Sends the request built by `make_request`, trying again on a 429 or a
/// transport error. The last 429 is handed back as a normal response (the
/// caller turns its status into a message); other statuses are never repeated.
/// Every attempt notes a rotated `.ROBLOSECURITY`.
async fn send_with_retry<F: FnMut() -> reqwest::RequestBuilder>(mut make_request: F) -> Result<reqwest::Response, String> {
    let mut n = 0;
    loop {
        let final_try = n + 1 >= THROTTLE_ATTEMPTS;
        match crate::api::cookie_rotation::send(make_request()).await {
            Err(e) if final_try => return Err(http_client::describe_error(&e)),
            Err(_) => {}
            Ok(response) if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS && !final_try => {}
            Ok(response) => return Ok(response),
        }
        sleep(throttle_pause(n)).await;
        n += 1;
    }
}

/// Sends once, noting a rotated cookie, with the transport error made readable.
async fn send_once(request: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
    request.send_noting().await.map_err(|e| http_client::describe_error(&e))
}

/// `"<what> (status N)"`: the shape of the plain status errors.
fn status_failure(what: &str, response: &reqwest::Response) -> String {
    format!("{what} (status {})", response.status().as_u16())
}

/// The first `limit` characters of the body, for an error message.
async fn body_excerpt(response: reqwest::Response, limit: usize) -> String {
    let text = response.text().await.unwrap_or_default();
    text.chars().take(limit).collect()
}

/// The whole body as text (empty when it cannot be read).
async fn body_text(response: reqwest::Response) -> String {
    response.text().await.unwrap_or_default()
}

/// Reads the body as JSON; a body that does not decode becomes
/// `"<label>: <reason>"`.
async fn decode_json<T: serde::de::DeserializeOwned>(response: reqwest::Response, label: &str) -> Result<T, String> {
    let bytes = response.bytes().await.map_err(|e| format!("{label}: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{label}: {e}"))
}

/// Keeps the entries of a JSON array that decode as `T`, dropping the rest.
fn decodable_items<T: serde::de::DeserializeOwned>(list: Option<&serde_json::Value>) -> Vec<T> {
    list.and_then(|v| v.as_array())
        .map(|items| items.iter().filter_map(|item| T::deserialize(item).ok()).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod roblox_http_helpers_tests {
    use super::*;

    #[test]
    fn the_cookie_header_names_the_security_cookie() {
        assert_eq!(cookie_header("abc"), ".ROBLOSECURITY=abc");
    }

    #[test]
    fn the_throttle_pause_doubles() {
        assert_eq!(throttle_pause(0), Duration::from_millis(400));
        assert_eq!(throttle_pause(1), Duration::from_millis(800));
    }

    #[test]
    fn only_decodable_items_are_kept() {
        let list = serde_json::json!([1, "x", 3]);
        let kept: Vec<i64> = decodable_items(Some(&list));
        assert_eq!(kept, vec![1, 3]);
        assert!(decodable_items::<i64>(None).is_empty());
    }
}

#[cfg(test)]
mod roblox_http_agent_tests {
    use super::*;

    /// O join fala com o Roblox como o player: o agente honesto do app não
    /// pode trocar o `Roblox/WinInet` dele (regra nº 1).
    #[tokio::test]
    async fn the_game_join_client_still_says_roblox_wininet() {
        let seen = crate::api::http_client::http_user_agent_tests::agent_seen(&game_join_client(), "/ua-probe/join").await;
        assert_eq!(seen.as_deref(), Some("Roblox/WinInet"));
    }
}

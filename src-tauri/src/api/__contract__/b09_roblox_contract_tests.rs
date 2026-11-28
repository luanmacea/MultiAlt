//! Contrato do cliente da API do Roblox (lote B09 da reescrita GPL).
//!
//! Ver `docs/gpl-rewrite/specs/B09-roblox-api.md`. Este arquivo **não** é
//! reescrito: ele prende, pela superfície pública de `crate::api::roblox`, o
//! que cada chamada manda (método, caminho, query, corpo, cookie, CSRF,
//! user agent), o que ela devolve e o texto exato dos erros que a tela mostra.
//!
//! Servidor falso compartilhado (`endpoints::test_support`): todo teste usa ids
//! na faixa 909xxxx e cookies `b09-...` só dele, para os mocks nunca se
//! cruzarem com os de outros testes do binário.

use super::*;
use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server, mount_csrf};
use serde_json::{json, Value};
use wiremock::matchers::{body_json, header, method, path, query_param};
use wiremock::{Mock, Request, ResponseTemplate};

// ---------------------------------------------------------------- helpers

async fn recorded(pred: impl Fn(&Request) -> bool) -> Vec<Request> {
    mock_server()
        .await
        .received_requests()
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|r| pred(r))
        .collect()
}

fn header_of<'a>(req: &'a Request, name: &str) -> Option<&'a str> {
    req.headers.get(name).and_then(|v| v.to_str().ok())
}

fn has_cookie(req: &Request, token: &str) -> bool {
    header_of(req, "cookie") == Some(cookie_of(token).as_str())
}

fn cookie_is(token: &str) -> impl Fn(&Request) -> bool + Send + Sync + 'static {
    let expected = cookie_of(token);
    move |req: &Request| header_of(req, "cookie") == Some(expected.as_str())
}

fn no_cookie(req: &Request) -> bool {
    !req.headers.contains_key("cookie")
}

fn body_has(needle: &str) -> impl Fn(&Request) -> bool + Send + Sync + 'static {
    let needle = needle.to_string();
    move |req: &Request| String::from_utf8_lossy(&req.body).contains(&needle)
}

fn body_value(req: &Request) -> Value {
    serde_json::from_slice(&req.body).unwrap_or(Value::Null)
}

fn ok_json(v: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(v)
}

/// A `.ROBLOSECURITY` that `cookie_rotation` accepts as a real one.
fn rotated_cookie(tag: &str) -> String {
    format!("_|WARNING:-DO-NOT-SHARE-THIS.--b09-{}-{}", tag, "R".repeat(80))
}

// ---------------------------------------------------------------- users

#[tokio::test]
async fn get_user_id_posts_the_name_and_returns_the_first_match() {
    Mock::given(method("POST"))
        .and(path(mock_path("users", "/v1/usernames/users")))
        .and(body_json(json!({ "usernames": ["b09_lookup_one"] })))
        .and(cookie_is("b09-lookup"))
        .respond_with(ok_json(json!({ "data": [
            { "id": 9090001, "name": "b09_lookup_one", "displayName": "One" },
            { "id": 9090002, "name": "other", "displayName": "Other" }
        ]})))
        .mount(mock_server().await)
        .await;

    let user = get_user_id(Some("b09-lookup"), "b09_lookup_one").await.unwrap();
    assert_eq!(user.id, 9090001);
    assert_eq!(user.name, "b09_lookup_one");
    assert_eq!(user.display_name, "One");
}

#[tokio::test]
async fn get_user_id_without_a_cookie_sends_none_and_defaults_the_display_name() {
    Mock::given(method("POST"))
        .and(path(mock_path("users", "/v1/usernames/users")))
        .and(body_json(json!({ "usernames": ["b09_lookup_anon"] })))
        .and(no_cookie)
        .respond_with(ok_json(json!({ "data": [{ "id": 9090003, "name": "b09_lookup_anon" }] })))
        .mount(mock_server().await)
        .await;

    let user = get_user_id(None, "b09_lookup_anon").await.unwrap();
    assert_eq!(user.id, 9090003);
    assert_eq!(user.display_name, "");
}

#[tokio::test]
async fn get_user_id_errors_for_an_unknown_name_and_for_a_failed_status() {
    let server = mock_server().await;
    Mock::given(method("POST"))
        .and(path(mock_path("users", "/v1/usernames/users")))
        .and(body_json(json!({ "usernames": ["b09_nobody"] })))
        .respond_with(ok_json(json!({ "data": [] })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("users", "/v1/usernames/users")))
        .and(body_json(json!({ "usernames": ["b09_lookup_down"] })))
        .respond_with(ResponseTemplate::new(503))
        .mount(server)
        .await;

    assert_eq!(get_user_id(None, "b09_nobody").await.unwrap_err(), "User 'b09_nobody' not found");
    assert_eq!(
        get_user_id(None, "b09_lookup_down").await.unwrap_err(),
        "Failed to look up user (status 503)"
    );
}

#[tokio::test]
async fn get_user_info_reads_the_profile_and_defaults_the_optional_fields() {
    Mock::given(method("GET"))
        .and(path(mock_path("users", "/v1/users/9090010")))
        .and(no_cookie)
        .respond_with(ok_json(json!({ "id": 9090010, "name": "b09u", "displayName": "B09 U" })))
        .mount(mock_server().await)
        .await;

    let info = get_user_info(None, 9090010).await.unwrap();
    assert_eq!(info.id, 9090010);
    assert_eq!(info.name, "b09u");
    assert_eq!(info.display_name, "B09 U");
    assert_eq!(info.description, "");
    assert_eq!(info.created, "");
    assert!(!info.is_banned);
    assert!(!info.has_verified_badge);

    let json = serde_json::to_value(&info).unwrap();
    for key in ["id", "name", "displayName", "description", "created", "isBanned", "hasVerifiedBadge"] {
        assert!(json.get(key).is_some(), "UserInfo JSON lost `{key}`: {json}");
    }
}

#[tokio::test]
async fn get_user_info_sends_the_cookie_when_given_and_reports_the_status() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("users", "/v1/users/9090011")))
        .and(cookie_is("b09-info"))
        .respond_with(ok_json(json!({
            "id": 9090011, "name": "b", "displayName": "B", "description": "hi",
            "created": "2019-05-01T00:00:00Z", "isBanned": true, "hasVerifiedBadge": true
        })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("users", "/v1/users/9090012")))
        .respond_with(ResponseTemplate::new(404))
        .mount(server)
        .await;

    let info = get_user_info(Some("b09-info"), 9090011).await.unwrap();
    assert!(info.is_banned && info.has_verified_badge);
    assert_eq!(info.created, "2019-05-01T00:00:00Z");
    assert_eq!(get_user_info(None, 9090012).await.unwrap_err(), "Failed to get user info (status 404)");
}

#[tokio::test]
async fn get_user_info_without_a_display_name_is_a_parse_error() {
    Mock::given(method("GET"))
        .and(path(mock_path("users", "/v1/users/9090013")))
        .respond_with(ok_json(json!({ "id": 9090013, "name": "x" })))
        .mount(mock_server().await)
        .await;
    let err = get_user_info(None, 9090013).await.unwrap_err();
    assert!(err.starts_with("Failed to parse user info: "), "{err}");
}

#[tokio::test]
async fn the_profile_card_reads_four_public_endpoints_without_a_cookie() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("users", "/v1/users/9090020")))
        .respond_with(ok_json(json!({ "id": 9090020, "name": "c", "displayName": "C", "created": "2018-01-02T00:00:00Z" })))
        .mount(server)
        .await;
    for (kind, n) in [("friends", 5), ("followers", 7), ("followings", 3)] {
        Mock::given(method("GET"))
            .and(path(mock_path("friends", &format!("/v1/users/9090020/{kind}/count"))))
            .respond_with(ok_json(json!({ "count": n })))
            .mount(server)
            .await;
    }

    let card = get_user_profile_card(9090020).await.unwrap();
    assert_eq!(
        card,
        UserProfileCard {
            user_id: 9090020,
            created: Some("2018-01-02T00:00:00Z".into()),
            friends: Some(5),
            followers: Some(7),
            following: Some(3),
        }
    );
    let json = serde_json::to_value(&card).unwrap();
    assert_eq!(
        json,
        json!({ "userId": 9090020, "created": "2018-01-02T00:00:00Z", "friends": 5, "followers": 7, "following": 3 })
    );

    let sent = recorded(|r| r.url.path().contains("9090020")).await;
    assert_eq!(sent.len(), 4);
    assert!(sent.iter().all(no_cookie), "the profile card is a public read: no cookie, no refresh");
}

#[tokio::test]
async fn the_profile_card_keeps_what_answered_and_fails_only_when_nothing_did() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("friends", "/v1/users/9090021/followers/count")))
        .respond_with(ok_json(json!({ "count": 12 })))
        .mount(server)
        .await;
    // 9090022: everything fails. 9090023: the profile answers with an empty
    // `created`, which counts as missing.
    Mock::given(method("GET"))
        .and(path(mock_path("users", "/v1/users/9090023")))
        .respond_with(ok_json(json!({ "id": 9090023, "name": "e", "displayName": "E", "created": "" })))
        .mount(server)
        .await;

    let partial = get_user_profile_card(9090021).await.unwrap();
    assert_eq!(partial.created, None);
    assert_eq!(partial.friends, None);
    assert_eq!(partial.followers, Some(12));
    assert_eq!(partial.following, None);

    assert_eq!(
        get_user_profile_card(9090022).await.unwrap_err(),
        "Could not load the profile of user 9090022"
    );
    assert_eq!(
        get_user_profile_card(9090023).await.unwrap_err(),
        "Could not load the profile of user 9090023"
    );
}

#[tokio::test]
async fn get_robux_reads_the_currency_endpoint_with_the_cookie() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v1/user/currency")))
        .and(cookie_is("b09-robux"))
        .respond_with(ok_json(json!({ "robux": 42 })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v1/user/currency")))
        .and(cookie_is("b09-robux-zero"))
        .respond_with(ok_json(json!({})))
        .mount(server)
        .await;

    assert_eq!(get_robux("b09-robux").await.unwrap(), 42);
    assert_eq!(get_robux("b09-robux-zero").await.unwrap(), 0);
}

#[tokio::test]
async fn get_robux_falls_back_to_the_mobile_userinfo() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v1/user/currency")))
        .and(cookie_is("b09-robux-fb"))
        .respond_with(ResponseTemplate::new(401))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/mobileapi/userinfo")))
        .and(cookie_is("b09-robux-fb"))
        .and(header("accept", "application/json"))
        .respond_with(ok_json(json!({ "RobuxBalance": 77 })))
        .mount(server)
        .await;

    assert_eq!(get_robux("b09-robux-fb").await.unwrap(), 77);
}

#[tokio::test]
async fn get_robux_reports_the_fallback_status_and_does_not_follow_redirects() {
    let server = mock_server().await;
    for token in ["b09-robux-bad", "b09-robux-302"] {
        Mock::given(method("GET"))
            .and(path(mock_path("economy", "/v1/user/currency")))
            .and(cookie_is(token))
            .respond_with(ResponseTemplate::new(401))
            .mount(server)
            .await;
    }
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/mobileapi/userinfo")))
        .and(cookie_is("b09-robux-bad"))
        .respond_with(ResponseTemplate::new(403).set_body_string("x".repeat(300)))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/mobileapi/userinfo")))
        .and(cookie_is("b09-robux-302"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", "/login"))
        .mount(server)
        .await;

    assert_eq!(
        get_robux("b09-robux-bad").await.unwrap_err(),
        format!("Failed to get robux (status 403) {}", "x".repeat(200))
    );
    assert_eq!(get_robux("b09-robux-302").await.unwrap_err(), "Failed to get robux (status 302) ");
}

#[tokio::test]
async fn a_rotated_cookie_in_any_response_is_noted_for_the_account() {
    let fresh = rotated_cookie("rot");
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v1/user/currency")))
        .and(cookie_is("b09-robux-rot"))
        .respond_with(
            ok_json(json!({ "robux": 1 }))
                .insert_header("set-cookie", format!(".ROBLOSECURITY={fresh}; domain=.roblox.com; path=/").as_str()),
        )
        .mount(mock_server().await)
        .await;

    assert_eq!(get_robux("b09-robux-rot").await.unwrap(), 1);
    assert_eq!(crate::api::cookie_rotation::take_rotated("b09-robux-rot").as_deref(), Some(fresh.as_str()));
}

#[tokio::test]
async fn reads_never_refresh_the_session() {
    // Reads that fail with 401 must not call the session refresh: it logs the
    // account out of every open session (CLAUDE.md).
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v1/user/currency")))
        .and(cookie_is("b09-noref"))
        .respond_with(ResponseTemplate::new(401))
        .mount(server)
        .await;
    let _ = get_robux("b09-noref").await;
    let _ = get_blocked_users("b09-noref").await;
    let _ = get_private_server_invite_privacy("b09-noref").await;
    let _ = get_private_servers(9091399, None, "b09-noref").await;
    let _ = get_presence_as(Some("b09-noref"), &[9092099]).await;

    let auth_calls = recorded(|r| has_cookie(r, "b09-noref") && r.url.path().starts_with("/auth/")).await;
    assert!(auth_calls.is_empty(), "a read reached auth: {:?}", auth_calls.iter().map(|r| r.url.path().to_string()).collect::<Vec<_>>());
}

#[tokio::test]
async fn a_hung_response_is_cut_by_the_shared_ceiling_with_a_readable_error() {
    let _gate = crate::api::http_client::test_support::gate().await;
    let _short = crate::api::http_client::test_support::shorten(None, Some(std::time::Duration::from_millis(300)));
    Mock::given(method("GET"))
        .and(path(mock_path("users", "/v1/users/9090014")))
        .respond_with(ok_json(json!({ "id": 9090014, "name": "s", "displayName": "S" })).set_delay(std::time::Duration::from_secs(3)))
        .mount(mock_server().await)
        .await;

    assert_eq!(
        get_user_info(None, 9090014).await.unwrap_err(),
        "Roblox took too long to answer and the request was cancelled. Check your internet connection and try again."
    );
}

// ------------------------------------------------- friends, block, privacy

#[tokio::test]
async fn send_friend_request_fetches_a_csrf_token_and_posts_with_it() {
    let server = mock_server().await;
    mount_csrf("b09-friend", "csrf-b09-friend").await;
    Mock::given(method("POST"))
        .and(path(mock_path("friends", "/v1/users/9090030/request-friendship")))
        .and(cookie_is("b09-friend"))
        .and(header("x-csrf-token", "csrf-b09-friend"))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("friends", "/v1/users/9090031/request-friendship")))
        .and(cookie_is("b09-friend"))
        .respond_with(ResponseTemplate::new(400).set_body_string("too many"))
        .mount(server)
        .await;

    send_friend_request("b09-friend", 9090030).await.unwrap();
    assert_eq!(
        send_friend_request("b09-friend", 9090031).await.unwrap_err(),
        "Failed to send friend request (status 400): too many"
    );
}

#[tokio::test]
async fn send_friend_request_with_csrf_reuses_the_given_token() {
    Mock::given(method("POST"))
        .and(path(mock_path("friends", "/v1/users/9090032/request-friendship")))
        .and(cookie_is("b09-friend-batch"))
        .and(header("x-csrf-token", "given-token"))
        .respond_with(ResponseTemplate::new(200))
        .mount(mock_server().await)
        .await;

    send_friend_request_with_csrf("b09-friend-batch", "given-token", 9090032).await.unwrap();
    let ticket_calls = recorded(|r| has_cookie(r, "b09-friend-batch") && r.url.path().starts_with("/auth/")).await;
    assert!(ticket_calls.is_empty(), "the batch variant must not fetch its own CSRF token");
}

#[tokio::test]
async fn block_user_retries_once_with_the_token_the_service_hands_back() {
    let server = mock_server().await;
    mount_csrf("b09-block", "stale-b09").await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/9090040/block-user")))
        .and(header("x-csrf-token", "stale-b09"))
        .respond_with(ResponseTemplate::new(403).insert_header("x-csrf-token", "fresh-b09"))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/9090040/block-user")))
        .and(header("x-csrf-token", "fresh-b09"))
        .and(cookie_is("b09-block"))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;

    block_user("b09-block", 9090040).await.unwrap();
}

#[tokio::test]
async fn block_and_unblock_report_the_status() {
    let server = mock_server().await;
    mount_csrf("b09-unblock", "csrf-b09-unblock").await;
    for (action, id) in [("block-user", 9090041), ("unblock-user", 9090042), ("unblock-user", 9090043)] {
        let status = if id == 9090043 { 200 } else { 500 };
        Mock::given(method("POST"))
            .and(path(mock_path("apis", &format!("/user-blocking-api/v1/users/{id}/{action}"))))
            .and(header("x-csrf-token", "csrf-b09-unblock"))
            .respond_with(ResponseTemplate::new(status))
            .mount(server)
            .await;
    }

    assert_eq!(block_user("b09-unblock", 9090041).await.unwrap_err(), "Failed to block user (status 500)");
    assert_eq!(unblock_user("b09-unblock", 9090042).await.unwrap_err(), "Failed to unblock user (status 500)");
    unblock_user("b09-unblock", 9090043).await.unwrap();
}

#[tokio::test]
async fn get_blocked_users_reads_the_list_and_skips_entries_without_an_id() {
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/get-blocked-users")))
        .and(cookie_is("b09-blocked"))
        .respond_with(ok_json(json!({ "blockedUsers": [
            { "userId": 9090050, "name": "a", "displayName": "A" },
            { "name": "no id" }
        ]})))
        .mount(mock_server().await)
        .await;

    let users = get_blocked_users("b09-blocked").await.unwrap();
    assert_eq!(users.len(), 1);
    assert_eq!((users[0].user_id, users[0].name.as_str(), users[0].display_name.as_str()), (9090050, "a", "A"));
    assert_eq!(serde_json::to_value(&users[0]).unwrap(), json!({ "userId": 9090050, "name": "a", "displayName": "A" }));
}

#[tokio::test]
async fn get_blocked_users_looks_the_names_up_when_none_came() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/get-blocked-users")))
        .and(cookie_is("b09-blocked-names"))
        .respond_with(ok_json(json!({ "blockedUsers": [{ "userId": 9090051 }, { "userId": 9090052 }] })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("users", "/v1/users")))
        .and(body_json(json!({ "userIds": [9090051, 9090052] })))
        .respond_with(ok_json(json!({ "data": [
            { "id": 9090052, "name": "two", "displayName": "Two" },
            { "id": 9090051, "name": "one", "displayName": "One" }
        ]})))
        .mount(server)
        .await;

    let users = get_blocked_users("b09-blocked-names").await.unwrap();
    let pairs: Vec<(i64, String, String)> = users.into_iter().map(|u| (u.user_id, u.name, u.display_name)).collect();
    assert_eq!(
        pairs,
        vec![(9090051, "one".into(), "One".into()), (9090052, "two".into(), "Two".into())]
    );
}

#[tokio::test]
async fn get_blocked_users_without_the_key_is_empty_and_a_failure_carries_the_body() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/get-blocked-users")))
        .and(cookie_is("b09-blocked-empty"))
        .respond_with(ok_json(json!({ "other": 1 })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/get-blocked-users")))
        .and(cookie_is("b09-blocked-err"))
        .respond_with(ResponseTemplate::new(401).set_body_string("denied"))
        .mount(server)
        .await;

    assert!(get_blocked_users("b09-blocked-empty").await.unwrap().is_empty());
    assert_eq!(
        get_blocked_users("b09-blocked-err").await.unwrap_err(),
        "Failed to get blocked users (status 401) denied"
    );
}

#[tokio::test]
async fn unblock_all_counts_only_the_unblocks_that_worked() {
    let server = mock_server().await;
    mount_csrf("b09-unblock-all", "csrf-b09-all").await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/get-blocked-users")))
        .and(cookie_is("b09-unblock-all"))
        .respond_with(ok_json(json!({ "blockedUsers": [
            { "userId": 9090060, "name": "a", "displayName": "A" },
            { "userId": 9090061, "name": "b", "displayName": "B" }
        ]})))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/9090060/unblock-user")))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/9090061/unblock-user")))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;

    assert_eq!(unblock_all_users("b09-unblock-all").await.unwrap(), 1);
}

#[tokio::test]
async fn set_follow_privacy_posts_the_legacy_form() {
    let server = mock_server().await;
    mount_csrf("b09-follow-priv", "csrf-b09-fp").await;
    mount_csrf("b09-follow-priv-bad", "csrf-b09-fpb").await;
    Mock::given(method("POST"))
        .and(path(mock_path("www", "/account/settings/follow-me-privacy")))
        .and(cookie_is("b09-follow-priv"))
        .and(header("x-csrf-token", "csrf-b09-fp"))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("www", "/account/settings/follow-me-privacy")))
        .and(cookie_is("b09-follow-priv-bad"))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;

    set_follow_privacy("b09-follow-priv", "Friends").await.unwrap();
    let sent = recorded(|r| has_cookie(r, "b09-follow-priv") && r.url.path().ends_with("/follow-me-privacy")).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(String::from_utf8_lossy(&sent[0].body), "FollowMePrivacy=Friends");
    assert_eq!(header_of(&sent[0], "content-type"), Some("application/x-www-form-urlencoded"));
    assert_eq!(header_of(&sent[0], "referer").map(str::to_string), Some(format!("{}/my/account", endpoints::host("www"))));

    assert_eq!(
        set_follow_privacy("b09-follow-priv-bad", "NoOne").await.unwrap_err(),
        "Failed to set follow privacy (status 500)"
    );
}

#[tokio::test]
async fn private_server_invite_privacy_is_read_and_written() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("accountsettings", "/v1/privacy")))
        .and(cookie_is("b09-psi"))
        .respond_with(ok_json(json!({ "privateServerInvitePrivacy": "Friends" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("accountsettings", "/v1/privacy")))
        .and(cookie_is("b09-psi-raw"))
        .respond_with(ok_json(json!({ "other": 1 })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("accountsettings", "/v1/privacy")))
        .and(cookie_is("b09-psi-err"))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
    mount_csrf("b09-psi-set", "csrf-b09-psi").await;
    Mock::given(method("PATCH"))
        .and(path(mock_path("accountsettings", "/v1/privacy")))
        .and(cookie_is("b09-psi-set"))
        .and(header("x-csrf-token", "csrf-b09-psi"))
        .and(body_json(json!({ "privateServerInvitePrivacy": "NoOne" })))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;
    Mock::given(method("PATCH"))
        .and(path(mock_path("accountsettings", "/v1/privacy")))
        .and(cookie_is("b09-psi-set"))
        .and(body_json(json!({ "privateServerInvitePrivacy": "Bogus" })))
        .respond_with(ResponseTemplate::new(400).set_body_string("bad value"))
        .mount(server)
        .await;

    assert_eq!(get_private_server_invite_privacy("b09-psi").await.unwrap(), "Friends");
    // Without the field the whole body comes back as text.
    assert_eq!(get_private_server_invite_privacy("b09-psi-raw").await.unwrap(), "{\"other\":1}");
    assert_eq!(
        get_private_server_invite_privacy("b09-psi-err").await.unwrap_err(),
        "Failed to get privacy settings (status 500)"
    );
    set_private_server_invite_privacy("b09-psi-set", "NoOne").await.unwrap();
    assert_eq!(
        set_private_server_invite_privacy("b09-psi-set", "Bogus").await.unwrap_err(),
        "Failed to set privacy: bad value"
    );
}

#[tokio::test]
async fn get_friend_ids_lists_the_ids_of_the_friends() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("friends", "/v1/users/9090070/friends")))
        .and(cookie_is("b09-friend-ids"))
        .respond_with(ok_json(json!({ "data": [{ "id": 1 }, { "id": 2 }, { "name": "no id" }] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("friends", "/v1/users/9090071/friends")))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;

    assert_eq!(get_friend_ids("b09-friend-ids", 9090070).await.unwrap(), vec![1, 2]);
    assert_eq!(
        get_friend_ids("b09-friend-ids", 9090071).await.unwrap_err(),
        "Failed to get friends (status 500)"
    );
}

// ---------------------------------------------------------------- avatar

#[tokio::test]
async fn set_avatar_sends_each_present_part_in_order_and_returns_the_invalid_assets() {
    let server = mock_server().await;
    mount_csrf("b09-avatar-full", "csrf-b09-av").await;
    for p in ["/v1/avatar/set-player-avatar-type", "/v1/avatar/set-scales", "/v1/avatar/set-body-colors"] {
        Mock::given(method("POST"))
            .and(path(mock_path("avatar", p)))
            .and(cookie_is("b09-avatar-full"))
            .and(header("x-csrf-token", "csrf-b09-av"))
            .respond_with(ResponseTemplate::new(200))
            .mount(server)
            .await;
    }
    Mock::given(method("POST"))
        .and(path(mock_path("avatar", "/v2/avatar/set-wearing-assets")))
        .and(cookie_is("b09-avatar-full"))
        .respond_with(ok_json(json!({ "invalidAssetIds": [5, 6], "success": true })))
        .mount(server)
        .await;

    let avatar = json!({
        "playerAvatarType": "R15",
        "scales": { "height": 1.0, "width": 0.9 },
        "bodyColors": { "headColorId": 194 },
        "assets": [{ "id": 101 }, { "id": 102 }]
    });
    assert_eq!(set_avatar("b09-avatar-full", avatar).await.unwrap(), vec![5, 6]);

    let sent = recorded(|r| has_cookie(r, "b09-avatar-full") && r.url.path().starts_with("/avatar/")).await;
    let paths: Vec<&str> = sent.iter().map(|r| r.url.path()).collect();
    assert_eq!(
        paths,
        vec![
            "/avatar/v1/avatar/set-player-avatar-type",
            "/avatar/v1/avatar/set-scales",
            "/avatar/v1/avatar/set-body-colors",
            "/avatar/v2/avatar/set-wearing-assets",
        ]
    );
    assert_eq!(body_value(&sent[0]), json!({ "playerAvatarType": "R15" }));
    assert_eq!(body_value(&sent[1]), json!({ "height": 1.0, "width": 0.9 }));
    assert_eq!(body_value(&sent[2]), json!({ "headColorId": 194 }));
    assert_eq!(body_value(&sent[3]), json!({ "assets": [{ "id": 101 }, { "id": 102 }] }));
}

#[tokio::test]
async fn set_avatar_accepts_scale_and_skips_what_is_missing() {
    let server = mock_server().await;
    mount_csrf("b09-avatar-scale", "csrf-b09-avs").await;
    Mock::given(method("POST"))
        .and(path(mock_path("avatar", "/v1/avatar/set-scales")))
        .and(cookie_is("b09-avatar-scale"))
        .respond_with(ResponseTemplate::new(200))
        .mount(server)
        .await;

    assert!(set_avatar("b09-avatar-scale", json!({ "scale": { "height": 1.05 } })).await.unwrap().is_empty());
    let sent = recorded(|r| has_cookie(r, "b09-avatar-scale") && r.url.path().starts_with("/avatar/")).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(body_value(&sent[0]), json!({ "height": 1.05 }));
}

#[tokio::test]
async fn set_avatar_fails_only_when_wearing_the_assets_is_refused() {
    let server = mock_server().await;
    mount_csrf("b09-avatar-fail", "csrf-b09-avf").await;
    mount_csrf("b09-avatar-typefail", "csrf-b09-avt").await;
    Mock::given(method("POST"))
        .and(path(mock_path("avatar", "/v2/avatar/set-wearing-assets")))
        .and(cookie_is("b09-avatar-fail"))
        .respond_with(ResponseTemplate::new(400))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("avatar", "/v1/avatar/set-player-avatar-type")))
        .and(cookie_is("b09-avatar-typefail"))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("avatar", "/v2/avatar/set-wearing-assets")))
        .and(cookie_is("b09-avatar-typefail"))
        .respond_with(ok_json(json!({})))
        .mount(server)
        .await;

    assert_eq!(
        set_avatar("b09-avatar-fail", json!({ "assets": [] })).await.unwrap_err(),
        "Failed to wear assets (status 400)"
    );
    // A refused avatar type (or scales/colors) does not stop the rest.
    assert!(set_avatar("b09-avatar-typefail", json!({ "playerAvatarType": "R6", "assets": [] }))
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn outfits_are_listed_publicly_and_the_details_pass_through() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("avatar", "/v1/users/9090080/outfits")))
        .and(query_param("page", "1"))
        .and(query_param("itemsPerPage", "50"))
        .and(no_cookie)
        .respond_with(ok_json(json!({ "data": [{ "id": 1, "name": "Main" }, { "id": "bad" }] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("avatar", "/v1/users/9090081/outfits")))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("avatar", "/v1/outfits/9090082/details")))
        .respond_with(ok_json(json!({ "id": 9090082, "assets": [1, 2] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("avatar", "/v1/outfits/9090083/details")))
        .respond_with(ResponseTemplate::new(404))
        .mount(server)
        .await;

    let outfits = get_outfits(9090080).await.unwrap();
    assert_eq!(outfits.len(), 1);
    assert_eq!((outfits[0].id, outfits[0].name.as_str()), (1, "Main"));
    assert_eq!(get_outfits(9090081).await.unwrap_err(), "Failed to get outfits (status 500)");
    assert_eq!(get_outfit_details(9090082).await.unwrap(), json!({ "id": 9090082, "assets": [1, 2] }));
    assert_eq!(get_outfit_details(9090083).await.unwrap_err(), "Failed to get outfit details (status 404)");
}

// ---------------------------------------------------------------- games

fn place_ids_of(req: &Request) -> Vec<i64> {
    req.url
        .query_pairs()
        .filter(|(k, _)| k == "placeIds")
        .filter_map(|(_, v)| v.parse().ok())
        .collect()
}

#[tokio::test]
async fn place_details_are_fetched_in_chunks_of_fifty() {
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/multiget-place-details")))
        .and(|req: &Request| {
            let ids = place_ids_of(req);
            !ids.is_empty() && ids.iter().all(|id| (9091000..9091051).contains(id))
        })
        .and(cookie_is("b09-places"))
        .respond_with(|req: &Request| {
            let items: Vec<Value> = place_ids_of(req)
                .into_iter()
                .map(|id| json!({ "placeId": id, "universeId": id + 1, "name": format!("P{id}") }))
                .collect();
            ok_json(Value::Array(items))
        })
        .mount(mock_server().await)
        .await;

    let ids: Vec<i64> = (9091000..9091051).collect();
    let details = get_place_details(&ids, Some("b09-places")).await.unwrap();
    assert_eq!(details.len(), 51);
    assert_eq!(details[0].place_id, 9091000);
    assert_eq!(details[0].universe_id, 9091001);
    assert_eq!(details[0].description, "");
    assert_eq!(details[0].reason_prohibited, "");

    let sent = recorded(|r| r.url.path().ends_with("/multiget-place-details") && has_cookie(r, "b09-places")).await;
    let sizes: Vec<usize> = sent.iter().map(|r| place_ids_of(r).len()).collect();
    assert_eq!(sizes, vec![50, 1]);
}

#[tokio::test]
async fn place_details_skip_a_failed_chunk_and_skip_the_call_when_empty() {
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/multiget-place-details")))
        .and(query_param("placeIds", "9091100"))
        .respond_with(ResponseTemplate::new(500))
        .mount(mock_server().await)
        .await;

    assert!(get_place_details(&[9091100], None).await.unwrap().is_empty());
    assert!(get_place_details(&[], None).await.unwrap().is_empty());
}

#[tokio::test]
async fn the_server_list_asks_the_api_for_order_size_and_filters() {
    let server = mock_server().await;
    let page = json!({
        "data": [{ "id": "job-b09", "maxPlayers": 12, "playing": 3 }],
        "nextPageCursor": "next-b09"
    });
    // Public, ascending, no filter, no cursor.
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091200/servers/Public")))
        .and(query_param("sortOrder", "Asc"))
        .and(query_param("limit", "100"))
        .and(|r: &Request| !r.url.query_pairs().any(|(k, _)| k == "excludeFullGames" || k == "cursor"))
        .and(no_cookie)
        .respond_with(ok_json(page.clone()))
        .mount(server)
        .await;
    // Descending (any case), only non-full, second page, with cookie.
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091201/servers/Public")))
        .and(query_param("sortOrder", "Desc"))
        .and(query_param("limit", "100"))
        .and(query_param("excludeFullGames", "true"))
        .and(query_param("cursor", "next-b09"))
        .and(cookie_is("b09-servers"))
        .respond_with(ok_json(page.clone()))
        .mount(server)
        .await;
    // Anything that is not "desc" is Asc.
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091202/servers/Public")))
        .and(query_param("sortOrder", "Asc"))
        .respond_with(ok_json(page.clone()))
        .mount(server)
        .await;
    // VIP: 25 per page and an explicit JSON Accept.
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091203/servers/VIP")))
        .and(query_param("limit", "25"))
        .and(header("accept", "application/json"))
        .respond_with(ok_json(json!({ "data": [], "nextPageCursor": null })))
        .mount(server)
        .await;

    let first = get_servers_page(9091200, "Public", None, None, "Asc", false).await.unwrap();
    assert_eq!(first.next_page_cursor.as_deref(), Some("next-b09"));
    let s = &first.data[0];
    assert_eq!((s.id.as_str(), s.max_players, s.playing), ("job-b09", 12, 3));
    assert!(s.player_tokens.is_empty());
    assert_eq!(s.fps, 0.0);
    assert_eq!((s.ping, s.name.clone(), s.vip_server_id, s.access_code.clone()), (None, None, None, None));

    get_servers_page(9091201, "Public", Some("next-b09"), Some("b09-servers"), "dEsC", true).await.unwrap();
    get_servers_page(9091202, "Public", None, None, "sideways", false).await.unwrap();
    let vip = get_servers_page(9091203, "VIP", None, None, "Asc", false).await.unwrap();
    assert!(vip.data.is_empty() && vip.next_page_cursor.is_none());
    // `get_servers` = ascending, full servers included.
    get_servers(9091200, "Public", None, None).await.unwrap();

    let json = serde_json::to_value(&first).unwrap();
    assert_eq!(json["nextPageCursor"], "next-b09");
    for key in ["id", "maxPlayers", "playing", "playerTokens", "fps", "ping", "name", "vipServerId", "accessCode"] {
        assert!(json["data"][0].get(key).is_some(), "ServerData JSON lost `{key}`");
    }
}

#[tokio::test]
async fn the_server_list_retries_a_throttle_and_reports_other_failures() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091210/servers/Public")))
        .respond_with(ResponseTemplate::new(429))
        .up_to_n_times(1)
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091210/servers/Public")))
        .respond_with(ok_json(json!({ "data": [], "nextPageCursor": null })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091211/servers/Public")))
        .respond_with(ResponseTemplate::new(429))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091212/servers/Public")))
        .respond_with(ResponseTemplate::new(403))
        .mount(server)
        .await;

    get_servers_page(9091210, "Public", None, None, "Asc", false).await.unwrap();
    assert_eq!(recorded(|r| r.url.path().contains("/9091210/")).await.len(), 2);

    assert_eq!(
        get_servers_page(9091211, "Public", None, None, "Asc", false).await.unwrap_err(),
        "Failed to get servers (status 429)"
    );
    assert_eq!(recorded(|r| r.url.path().contains("/9091211/")).await.len(), 3, "three attempts, then give up");

    assert_eq!(
        get_servers_page(9091212, "Public", None, None, "Asc", false).await.unwrap_err(),
        "Failed to get servers (status 403)"
    );
    assert_eq!(recorded(|r| r.url.path().contains("/9091212/")).await.len(), 1, "only 429 is retried");
}

#[tokio::test]
async fn a_retried_list_still_notes_a_rotated_cookie() {
    let fresh = rotated_cookie("servers");
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091213/servers/Public")))
        .respond_with(
            ok_json(json!({ "data": [], "nextPageCursor": null }))
                .insert_header("set-cookie", format!(".ROBLOSECURITY={fresh}; path=/").as_str()),
        )
        .mount(mock_server().await)
        .await;

    get_servers_page(9091213, "Public", None, Some("b09-servers-rot"), "Asc", false).await.unwrap();
    assert_eq!(crate::api::cookie_rotation::take_rotated("b09-servers-rot").as_deref(), Some(fresh.as_str()));
}

#[tokio::test]
async fn private_servers_are_listed_with_the_account_cookie() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091300/private-servers")))
        .and(query_param("sortOrder", "Asc"))
        .and(query_param("limit", "25"))
        .and(|r: &Request| !r.url.query_pairs().any(|(k, _)| k == "cursor"))
        .and(cookie_is("b09-ps"))
        .and(header("accept", "application/json"))
        .respond_with(ok_json(json!({
            "data": [{
                "id": null, "name": "VIP b09", "vipServerId": 55, "accessCode": "ac-b09",
                "maxPlayers": 10, "owner": { "id": 1, "name": "owner", "displayName": "Owner" }
            }],
            "nextPageCursor": "p/2 b09"
        })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091300/private-servers")))
        .and(query_param("cursor", "p/2 b09"))
        .and(cookie_is("b09-ps"))
        .respond_with(ok_json(json!({ "data": [] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/9091301/private-servers")))
        .respond_with(ResponseTemplate::new(401))
        .mount(server)
        .await;

    let first = get_private_servers(9091300, None, "b09-ps").await.unwrap();
    let s = &first.data[0];
    assert_eq!(s.id, None);
    assert_eq!(s.playing, 0);
    assert_eq!(s.access_code.as_deref(), Some("ac-b09"));
    assert_eq!(s.owner.as_ref().map(|o| o.id), Some(1));
    // An empty cursor is the same as none.
    get_private_servers(9091300, Some(""), "b09-ps").await.unwrap();
    let second = get_private_servers(9091300, first.next_page_cursor.as_deref(), "b09-ps").await.unwrap();
    assert!(second.data.is_empty() && second.next_page_cursor.is_none());

    let raw = recorded(|r| r.url.path().ends_with("/9091300/private-servers") && r.url.query().unwrap_or("").contains("cursor=")).await;
    assert!(
        raw.iter().all(|r| r.url.query().unwrap().contains("cursor=p%2F2%20b09")),
        "the private-server cursor is URL-encoded"
    );

    assert_eq!(
        get_private_servers(9091301, None, "b09-ps").await.unwrap_err(),
        "Failed to get private servers (status 401)"
    );
}

#[tokio::test]
async fn join_game_instance_posts_the_job_as_the_roblox_client() {
    let server = mock_server().await;
    mount_csrf("b09-jgi", "csrf-b09-jgi").await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game-instance")))
        .and(cookie_is("b09-jgi"))
        .and(header("x-csrf-token", "csrf-b09-jgi"))
        .and(header("user-agent", "Roblox/WinInet"))
        .respond_with(ok_json(json!({ "status": 2, "joinScript": {} })))
        .mount(server)
        .await;

    let joined = join_game_instance("b09-jgi", 9091400, "job-b09", false).await.unwrap();
    assert_eq!(joined["status"], 2);
    join_game_instance("b09-jgi", 9091400, "job-b09-tp", true).await.unwrap();

    let sent = recorded(|r| has_cookie(r, "b09-jgi") && r.url.path().ends_with("/join-game-instance")).await;
    assert_eq!(body_value(&sent[0]), json!({ "gameId": "job-b09", "placeId": 9091400 }));
    assert_eq!(body_value(&sent[1]), json!({ "gameId": "job-b09-tp", "placeId": 9091400, "isTeleport": true }));
}

#[tokio::test]
async fn join_failures_carry_the_roblox_body() {
    let server = mock_server().await;
    mount_csrf("b09-join-bad", "csrf-b09-jb").await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game-instance")))
        .and(cookie_is("b09-join-bad"))
        .respond_with(ResponseTemplate::new(403).set_body_string("denied"))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game")))
        .and(cookie_is("b09-join-bad"))
        .respond_with(ResponseTemplate::new(403).set_body_string("y".repeat(250)))
        .mount(server)
        .await;

    assert_eq!(
        join_game_instance("b09-join-bad", 9091401, "job", false).await.unwrap_err(),
        "Failed to join game instance: denied"
    );
    assert_eq!(
        join_game("b09-join-bad", 9091401).await.unwrap_err(),
        format!("Failed to join game (status 403) {}", "y".repeat(200))
    );
}

#[tokio::test]
async fn join_game_posts_the_place_as_the_roblox_client() {
    let server = mock_server().await;
    mount_csrf("b09-join", "csrf-b09-join").await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game")))
        .and(cookie_is("b09-join"))
        .and(header("user-agent", "Roblox/WinInet"))
        .and(header("x-csrf-token", "csrf-b09-join"))
        .and(body_json(json!({ "placeId": 9091402 })))
        .respond_with(ok_json(json!({ "status": 2 })))
        .mount(server)
        .await;

    assert_eq!(join_game("b09-join", 9091402).await.unwrap()["status"], 2);
}

fn session_id_is_hex(req: &Request) -> bool {
    req.url
        .query_pairs()
        .find(|(k, _)| k == "sessionId")
        .map(|(_, v)| !v.is_empty() && v.chars().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or(false)
}

#[tokio::test]
async fn search_games_uses_the_sorts_without_a_keyword_and_omni_search_with_one() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/explore-api/v1/get-sorts")))
        .and(cookie_is("b09-search"))
        .and(session_id_is_hex)
        .respond_with(ok_json(json!({ "sorts": ["b09"] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/search-api/omni-search")))
        .and(query_param("searchQuery", "b09 fun&games"))
        .and(session_id_is_hex)
        .and(no_cookie)
        .respond_with(ok_json(json!({ "searchResults": [] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/explore-api/v1/get-sorts")))
        .and(cookie_is("b09-search-bad"))
        .respond_with(ResponseTemplate::new(500).set_body_string("sorts down"))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/search-api/omni-search")))
        .and(query_param("searchQuery", "b09 broken"))
        .respond_with(ResponseTemplate::new(500).set_body_string("search down"))
        .mount(server)
        .await;

    assert_eq!(search_games(Some("b09-search"), "", 0).await.unwrap(), json!({ "sorts": ["b09"] }));
    assert_eq!(search_games(None, "b09 fun&games", 0).await.unwrap(), json!({ "searchResults": [] }));
    assert_eq!(
        search_games(Some("b09-search-bad"), "", 0).await.unwrap_err(),
        "Failed to get games (status 500) sorts down"
    );
    assert_eq!(
        search_games(None, "b09 broken", 0).await.unwrap_err(),
        "Failed to search games (status 500) search down"
    );
}

#[tokio::test]
async fn universe_places_follow_the_cursor_and_stop_quietly_on_failure() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("develop", "/v1/universes/9091500/places")))
        .and(query_param("sortOrder", "Asc"))
        .and(query_param("limit", "100"))
        .and(|r: &Request| !r.url.query_pairs().any(|(k, _)| k == "cursor"))
        .and(cookie_is("b09-universe"))
        .respond_with(ok_json(json!({ "data": [{ "id": 1, "name": "Start" }, { "bad": true }], "nextPageCursor": "u2" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("develop", "/v1/universes/9091500/places")))
        .and(query_param("cursor", "u2"))
        .respond_with(ok_json(json!({ "data": [{ "id": 2 }], "nextPageCursor": "" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("develop", "/v1/universes/9091501/places")))
        .and(|r: &Request| !r.url.query_pairs().any(|(k, _)| k == "cursor"))
        .respond_with(ok_json(json!({ "data": [{ "id": 3 }], "nextPageCursor": "u3" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("develop", "/v1/universes/9091501/places")))
        .and(query_param("cursor", "u3"))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("develop", "/v1/universes/9091502/places")))
        .respond_with(ResponseTemplate::new(403))
        .mount(server)
        .await;

    let places = get_universe_places(9091500, Some("b09-universe")).await.unwrap();
    let got: Vec<(i64, String)> = places.into_iter().map(|p| (p.id, p.name)).collect();
    assert_eq!(got, vec![(1, "Start".into()), (2, String::new())]);
    let partial: Vec<i64> = get_universe_places(9091501, None).await.unwrap().into_iter().map(|p| p.id).collect();
    assert_eq!(partial, vec![3]);
    assert!(get_universe_places(9091502, None).await.unwrap().is_empty());
}

// ------------------------------------------------------- private links

/// Mounts the first candidate page (`www/games/<place>?privateServerLinkCode=`)
/// for `token`, answering `body`.
async fn mount_game_page(token: &str, place: i64, link_code: &str, body: &str) {
    Mock::given(method("GET"))
        .and(path(mock_path("www", &format!("/games/{place}"))))
        .and(query_param("privateServerLinkCode", link_code))
        .and(cookie_is(token))
        .respond_with(ResponseTemplate::new(200).set_body_string(body.to_string()))
        .mount(mock_server().await)
        .await;
}

#[tokio::test]
async fn the_private_link_code_is_read_from_the_game_page() {
    mount_csrf("b09-pl-1", "csrf-b09-pl1").await;
    mount_game_page(
        "b09-pl-1",
        9091600,
        "LC1",
        "<script>Roblox.GameLauncher.joinPrivateGame(9091600, 'ACCESS-1', 'LC1')</script>",
    )
    .await;

    assert_eq!(parse_private_server_link_code("b09-pl-1", 9091600, "LC1").await.unwrap(), "ACCESS-1");
    let sent = recorded(|r| has_cookie(r, "b09-pl-1") && r.url.path() == "/www/games/9091600").await;
    assert_eq!(header_of(&sent[0], "x-csrf-token"), Some("csrf-b09-pl1"));
    assert_eq!(
        header_of(&sent[0], "referer").map(str::to_string),
        Some(format!("{}/games/9091600", endpoints::host("www")))
    );
}

#[tokio::test]
async fn the_private_link_tries_the_candidates_in_order() {
    let server = mock_server().await;
    mount_csrf("b09-pl-2", "csrf-b09-pl2").await;
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/games/9091601")))
        .and(cookie_is("b09-pl-2"))
        .respond_with(ResponseTemplate::new(404))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/share-links")))
        .and(query_param("code", "LC2"))
        .and(query_param("type", "Server"))
        .and(cookie_is("b09-pl-2"))
        .respond_with(ResponseTemplate::new(200).set_body_string("<html>nothing here</html>"))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/share")))
        .and(query_param("code", "LC2"))
        .and(query_param("type", "Server"))
        .and(cookie_is("b09-pl-2"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{\"accessCode\":\"ACCESS-2\"}"))
        .mount(server)
        .await;

    assert_eq!(parse_private_server_link_code("b09-pl-2", 9091601, "LC2").await.unwrap(), "ACCESS-2");
    let order: Vec<String> = recorded(|r| has_cookie(r, "b09-pl-2") && r.url.path().starts_with("/www/"))
        .await
        .iter()
        .map(|r| r.url.path().to_string())
        .collect();
    assert_eq!(order, vec!["/www/games/9091601", "/www/share-links", "/www/share"]);
}

#[tokio::test]
async fn the_private_link_gives_up_after_the_five_candidates() {
    mount_csrf("b09-pl-3", "csrf-b09-pl3").await;
    // Nothing mounted for the pages: every candidate answers 404.
    assert_eq!(
        parse_private_server_link_code("b09-pl-3", 9091602, "LC3").await.unwrap_err(),
        "Failed to parse private server access code"
    );
    let sent: Vec<String> = recorded(|r| has_cookie(r, "b09-pl-3") && !r.url.path().starts_with("/auth/"))
        .await
        .iter()
        .map(|r| r.url.path().to_string())
        .collect();
    assert_eq!(
        sent,
        vec!["/www/games/9091602", "/www/share-links", "/www/share", "/web/games/9091602", "/web/share-links"]
    );
}

#[tokio::test]
async fn the_private_link_input_is_normalized_before_asking() {
    let cases: [(i64, &str, &str); 7] = [
        (9091610, "https://www.roblox.com/games/1/x?privateServerLinkCode=NORM1", "NORM1"),
        (9091611, "vip:NORM2", "NORM2"),
        (9091612, "https://www.roblox.com/share?code=NORM3&type=Server", "NORM3"),
        (9091613, "   NORM4  ", "NORM4"),
        (9091614, "linkCode=NORM5", "NORM5"),
        (
            9091615,
            "https%3A%2F%2Fwww.roblox.com%2Fgames%2F1%3FprivateServerLinkCode%3DNORM6",
            "NORM6",
        ),
        (9091616, "privateServerLinkCode=null&linkCode=NORM7", "NORM7"),
    ];
    mount_csrf("b09-pl-norm", "csrf-b09-norm").await;
    for (place, _, code) in cases {
        let body = format!("{{\"accessCode\":\"AC-{code}\"}}");
        mount_game_page("b09-pl-norm", place, code, &body).await;
    }
    for (place, input, code) in cases {
        assert_eq!(
            parse_private_server_link_code("b09-pl-norm", place, input).await.unwrap(),
            format!("AC-{code}"),
            "input {input:?}"
        );
    }
}

#[tokio::test]
async fn the_access_code_is_found_in_every_page_shape() {
    let cases: [(i64, &str, &str); 6] = [
        (9091620, "Roblox.GameLauncher.joinPrivateGame(1, \"AC-DQ\", \"x\")", "AC-DQ"),
        (9091621, "var d = {\"accessCode\":\"AC-JSON\"};", "AC-JSON"),
        (9091622, "data-json=\"{\\\"accessCode\\\":\\\"AC-ESC\\\"}\"", "AC-ESC"),
        (9091623, "<div accessCode=\"AC-ATTR\"></div>", "AC-ATTR"),
        (9091624, "<div accessCode='AC-SQ'></div>", "AC-SQ"),
        // The launcher call wins over a JSON field elsewhere on the page.
        (
            9091625,
            "{\"accessCode\":\"AC-LATER\"} Roblox.GameLauncher.joinPrivateGame(1, 'AC-FIRST', 'x')",
            "AC-FIRST",
        ),
    ];
    mount_csrf("b09-pl-shape", "csrf-b09-shape").await;
    for (place, body, _) in cases {
        mount_game_page("b09-pl-shape", place, "SHAPE", body).await;
    }
    for (place, body, expected) in cases {
        assert_eq!(
            parse_private_server_link_code("b09-pl-shape", place, "SHAPE").await.unwrap(),
            expected,
            "page {body:?}"
        );
    }
}

#[tokio::test]
async fn a_null_access_code_or_an_empty_link_is_not_a_code() {
    mount_csrf("b09-pl-null", "csrf-b09-null").await;
    mount_game_page("b09-pl-null", 9091630, "NULLC", "{\"accessCode\":\"null\"}").await;

    assert_eq!(
        parse_private_server_link_code("b09-pl-null", 9091630, "NULLC").await.unwrap_err(),
        "Failed to parse private server access code"
    );
    assert_eq!(
        parse_private_server_link_code("b09-pl-null", 9091631, "   ").await.unwrap_err(),
        "Failed to parse private server access code"
    );
}

#[tokio::test]
async fn share_links_are_resolved_with_the_link_id_and_the_site_headers() {
    let server = mock_server().await;
    mount_csrf("b09-sl", "csrf-b09-sl").await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/sharelinks/v1/resolve-link")))
        .and(cookie_is("b09-sl"))
        .and(header("x-csrf-token", "csrf-b09-sl"))
        .respond_with(|req: &Request| ok_json(json!({ "echo": body_value(req) })))
        .mount(server)
        .await;

    let resolved = resolve_share_link_payload("b09-sl", "SL1", "Server").await.unwrap();
    assert_eq!(resolved["echo"], json!({ "linkId": "SL1", "linkType": "Server" }));
    let from_url = resolve_share_link_payload("b09-sl", "https://www.roblox.com/share?code=SL2&type=Server", "ExperienceInvite")
        .await
        .unwrap();
    assert_eq!(from_url["echo"], json!({ "linkId": "SL2", "linkType": "ExperienceInvite" }));
    let decoded = resolve_share_link_payload("b09-sl", " SL%203 ", "Server").await.unwrap();
    assert_eq!(decoded["echo"]["linkId"], "SL 3");

    let sent = recorded(|r| has_cookie(r, "b09-sl") && r.url.path().ends_with("/resolve-link")).await;
    assert_eq!(header_of(&sent[0], "origin").map(str::to_string), Some(endpoints::host("www")));
    assert_eq!(
        header_of(&sent[0], "referer").map(str::to_string),
        Some(format!("{}/share-links", endpoints::host("www")))
    );
}

#[tokio::test]
async fn share_link_resolution_errors() {
    let server = mock_server().await;
    mount_csrf("b09-sl-bad", "csrf-b09-slb").await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/sharelinks/v1/resolve-link")))
        .and(cookie_is("b09-sl-bad"))
        .respond_with(ResponseTemplate::new(400).set_body_string("  bad link \n"))
        .mount(server)
        .await;

    assert_eq!(
        resolve_share_link_payload("b09-sl-bad", "   ", "Server").await.unwrap_err(),
        "Missing share link code"
    );
    assert_eq!(
        resolve_share_link_payload("b09-sl-bad", "SLX", "Server").await.unwrap_err(),
        "Failed to resolve share link (status 400): bad link"
    );
}

async fn mount_share(token: &str, payload: Value) {
    mount_csrf(token, &format!("csrf-{token}")).await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/sharelinks/v1/resolve-link")))
        .and(cookie_is(token))
        .respond_with(ok_json(payload))
        .mount(mock_server().await)
        .await;
}

#[tokio::test]
async fn a_server_share_link_gives_the_place_and_link_code() {
    mount_share(
        "b09-ssl-1",
        json!({ "privateServerInviteData": { "status": "Valid", "linkCode": " LCX ", "placeId": 9091700 },
                "serverData": { "linkCode": "IGNORED", "placeId": 1 } }),
    )
    .await;
    mount_share("b09-ssl-2", json!({ "serverData": { "linkCode": "LCY", "placeId": 9091703 } })).await;
    mount_share("b09-ssl-3", json!({ "privateServerInviteData": { "linkCode": "LCN" } })).await;

    assert_eq!(resolve_share_server_link("b09-ssl-1", "x").await.unwrap(), (Some(9091700), "LCX".to_string()));
    assert_eq!(resolve_share_server_link("b09-ssl-2", "x").await.unwrap(), (Some(9091703), "LCY".to_string()));
    assert_eq!(resolve_share_server_link("b09-ssl-3", "x").await.unwrap(), (None, "LCN".to_string()));
}

#[tokio::test]
async fn a_server_share_link_with_only_a_universe_asks_for_the_root_place() {
    let server = mock_server().await;
    mount_share("b09-ssl-u", json!({ "privateServerInviteData": { "linkCode": "LCZ", "universeId": 9091701 } })).await;
    mount_share("b09-ssl-ubad", json!({ "privateServerInviteData": { "linkCode": "LCW", "universeId": 9091704 } })).await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games")))
        .and(query_param("universeIds", "9091701"))
        .and(cookie_is("b09-ssl-u"))
        .respond_with(ok_json(json!({ "data": [{ "id": 9091701, "rootPlaceId": 9091702 }] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games")))
        .and(query_param("universeIds", "9091704"))
        .respond_with(ResponseTemplate::new(500).set_body_string(" boom "))
        .mount(server)
        .await;

    assert_eq!(resolve_share_server_link("b09-ssl-u", "x").await.unwrap(), (Some(9091702), "LCZ".to_string()));
    assert_eq!(
        resolve_share_server_link("b09-ssl-ubad", "x").await.unwrap_err(),
        "Failed to resolve root place from universe (status 500): boom"
    );
}

#[tokio::test]
async fn a_server_share_link_without_a_code_is_refused_by_status() {
    mount_share("b09-ssl-inv", json!({ "privateServerInviteData": { "status": "Invalid" } })).await;
    mount_share("b09-ssl-exp", json!({ "privateServerInviteData": { "status": "Expired" } })).await;
    mount_share("b09-ssl-none", json!({})).await;

    assert_eq!(
        resolve_share_server_link("b09-ssl-inv", "x").await.unwrap_err(),
        "Share link is not valid for server launch"
    );
    assert_eq!(
        resolve_share_server_link("b09-ssl-exp", "x").await.unwrap_err(),
        "Share link did not return a private server link code"
    );
    assert_eq!(
        resolve_share_server_link("b09-ssl-none", "x").await.unwrap_err(),
        "Share link did not return a private server link code"
    );
}

// ---------------------------------------------------------------- presence

#[tokio::test]
async fn presence_is_read_with_or_without_a_cookie() {
    let server = mock_server().await;
    let entry = json!({
        "userPresenceType": 2, "lastLocation": "Game", "placeId": 1, "rootPlaceId": 1,
        "gameId": "job-b09", "universeId": 3, "userId": 9092001, "lastOnline": "2026-01-01"
    });
    Mock::given(method("POST"))
        .and(path(mock_path("presence", "/v1/presence/users")))
        .and(body_json(json!({ "userIds": [9092001] })))
        .and(cookie_is("b09-pres"))
        .respond_with(ok_json(json!({ "userPresences": [entry.clone(), { "bad": 1 }] })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("presence", "/v1/presence/users")))
        .and(body_json(json!({ "userIds": [9092002] })))
        .and(no_cookie)
        .respond_with(ok_json(json!({ "userPresences": [{ "userPresenceType": 0, "userId": 9092002 }] })))
        .mount(server)
        .await;

    let with_cookie = get_presence_as(Some("b09-pres"), &[9092001]).await.unwrap();
    assert_eq!(with_cookie.len(), 1);
    assert_eq!(with_cookie[0].game_id.as_deref(), Some("job-b09"));
    assert_eq!(serde_json::to_value(&with_cookie[0]).unwrap(), entry);

    let anon = get_presence(&[9092002]).await.unwrap();
    assert_eq!(anon[0].user_presence_type, 0);
    assert_eq!((anon[0].place_id, anon[0].game_id.clone()), (None, None));
    assert_eq!(anon[0].last_location, "");
}

#[tokio::test]
async fn presence_errors_carry_the_retry_after_of_a_throttle_and_are_not_retried() {
    let server = mock_server().await;
    for (id, template) in [
        (9092010, ResponseTemplate::new(429).insert_header("retry-after", "7")),
        (9092011, ResponseTemplate::new(429)),
        (9092012, ResponseTemplate::new(500)),
    ] {
        Mock::given(method("POST"))
            .and(path(mock_path("presence", "/v1/presence/users")))
            .and(body_json(json!({ "userIds": [id] })))
            .respond_with(template)
            .mount(server)
            .await;
    }

    assert_eq!(get_presence(&[9092010]).await.unwrap_err(), "Failed to get presence (status 429, retry after 7 s)");
    assert_eq!(get_presence(&[9092011]).await.unwrap_err(), "Failed to get presence (status 429)");
    assert_eq!(get_presence(&[9092012]).await.unwrap_err(), "Failed to get presence (status 500)");
    assert_eq!(recorded(body_has("9092010")).await.len(), 1);
}

// ---------------------------------------------------------------- thumbnails

fn batch_items(req: &Request) -> Vec<Value> {
    body_value(req).as_array().cloned().unwrap_or_default()
}

fn batch_targets_in(lo: i64, hi: i64) -> impl Fn(&Request) -> bool + Send + Sync + 'static {
    move |req: &Request| {
        let items = batch_items(req);
        !items.is_empty()
            && items
                .iter()
                .all(|i| i["targetId"].as_i64().is_some_and(|t| (lo..hi).contains(&t)))
    }
}

fn echo_batch(req: &Request) -> ResponseTemplate {
    let data: Vec<Value> = batch_items(req)
        .into_iter()
        .map(|i| {
            json!({
                "requestId": i["requestId"], "targetId": i["targetId"], "state": "Completed", "errorCode": 0,
                "imageUrl": format!("https://img.b09/{}/{}/{}", i["targetId"], i["type"].as_str().unwrap_or(""), i["size"].as_str().unwrap_or(""))
            })
        })
        .collect();
    ok_json(json!({ "data": data }))
}

#[tokio::test]
async fn batch_thumbnails_posts_chunks_of_one_hundred() {
    Mock::given(method("POST"))
        .and(path(mock_path("thumbnails", "/v1/batch")))
        .and(batch_targets_in(9093000, 9093150))
        .and(no_cookie)
        .respond_with(echo_batch)
        .mount(mock_server().await)
        .await;

    let requests: Vec<ThumbnailRequest> = (9093000..9093150)
        .map(|id| ThumbnailRequest {
            request_id: format!("r{id}"),
            thumbnail_type: "AvatarHeadShot".into(),
            target_id: id,
            size: "150x150".into(),
            format: "png".into(),
        })
        .collect();
    let out = batch_thumbnails(requests).await.unwrap();
    assert_eq!(out.len(), 150);
    assert_eq!(out[0].target_id, 9093000);
    assert_eq!(out[0].request_id, "r9093000");
    assert_eq!(out[0].state, "Completed");
    assert_eq!(out[0].image_url.as_deref(), Some("https://img.b09/9093000/AvatarHeadShot/150x150"));

    let sent = recorded(|r| r.url.path() == "/thumbnails/v1/batch" && batch_targets_in(9093000, 9093150)(r)).await;
    let sizes: Vec<usize> = sent.iter().map(|r| batch_items(r).len()).collect();
    assert_eq!(sizes, vec![100, 50]);
    let first = &batch_items(&sent[0])[0];
    assert_eq!(
        first,
        &json!({ "requestId": "r9093000", "type": "AvatarHeadShot", "targetId": 9093000, "size": "150x150", "format": "png" })
    );
}

#[tokio::test]
async fn batch_thumbnails_reports_a_failure_and_skips_the_call_when_empty() {
    Mock::given(method("POST"))
        .and(path(mock_path("thumbnails", "/v1/batch")))
        .and(batch_targets_in(9093160, 9093161))
        .respond_with(ResponseTemplate::new(500))
        .mount(mock_server().await)
        .await;

    let one = vec![ThumbnailRequest {
        request_id: "x".into(),
        thumbnail_type: "Asset".into(),
        target_id: 9093160,
        size: "420x420".into(),
        format: "png".into(),
    }];
    assert_eq!(batch_thumbnails(one).await.unwrap_err(), "Batch request failed (status 500)");
    assert!(batch_thumbnails(Vec::new()).await.unwrap().is_empty());
}

#[test]
fn thumbnail_request_reads_type_or_thumbnail_type_and_writes_type() {
    let a: ThumbnailRequest = serde_json::from_value(
        json!({ "requestId": "1", "type": "GameIcon", "targetId": 1, "size": "50x50", "format": "png" }),
    )
    .unwrap();
    let b: ThumbnailRequest = serde_json::from_value(
        json!({ "requestId": "1", "thumbnailType": "GameIcon", "targetId": 1, "size": "50x50", "format": "png" }),
    )
    .unwrap();
    assert_eq!(a.thumbnail_type, "GameIcon");
    assert_eq!(b.thumbnail_type, "GameIcon");
    assert_eq!(
        serde_json::to_value(&a).unwrap(),
        json!({ "requestId": "1", "type": "GameIcon", "targetId": 1, "size": "50x50", "format": "png" })
    );

    let r: ThumbnailResponse = serde_json::from_value(json!({ "targetId": 4, "imageUrl": null })).unwrap();
    assert_eq!((r.error_code, r.request_id.as_str(), r.state.as_str(), r.image_url.clone()), (0, "", "", None));
    assert_eq!(
        serde_json::to_value(&r).unwrap(),
        json!({ "targetId": 4, "imageUrl": null, "errorCode": 0, "requestId": "", "state": "" })
    );
}

#[tokio::test]
async fn headshots_are_one_get_with_the_ids_joined_and_a_throttle_is_retried() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("thumbnails", "/v1/users/avatar-headshot")))
        .and(query_param("userIds", "9093200,9093201"))
        .and(query_param("size", "48x48"))
        .and(query_param("format", "png"))
        .respond_with(ResponseTemplate::new(429))
        .up_to_n_times(1)
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("thumbnails", "/v1/users/avatar-headshot")))
        .and(query_param("userIds", "9093200,9093201"))
        .respond_with(ok_json(json!({ "data": [
            { "targetId": 9093200, "imageUrl": "u1", "state": "Completed" },
            { "targetId": "bad" }
        ]})))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("thumbnails", "/v1/users/avatar-headshot")))
        .and(query_param("userIds", "9093202"))
        .respond_with(ResponseTemplate::new(400))
        .mount(server)
        .await;

    let got = get_avatar_headshots(&[9093200, 9093201], "48x48").await.unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].image_url.as_deref(), Some("u1"));
    assert_eq!(get_avatar_headshots(&[9093202], "48x48").await.unwrap_err(), "Failed to get headshots (status 400)");
    assert!(get_avatar_headshots(&[], "48x48").await.unwrap().is_empty());
}

#[tokio::test]
async fn asset_thumbnails_use_a_placeholder_policy_and_an_optional_cookie() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("thumbnails", "/v1/assets")))
        .and(query_param("assetIds", "9093300,9093301"))
        .and(query_param("returnPolicy", "PlaceHolder"))
        .and(query_param("size", "420x420"))
        .and(query_param("format", "Png"))
        .and(query_param("isCircular", "false"))
        .and(cookie_is("b09-asset-thumbs"))
        .respond_with(ok_json(json!({ "data": [{ "targetId": 9093300, "imageUrl": "a" }] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("thumbnails", "/v1/assets")))
        .and(query_param("assetIds", "9093302"))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;

    let got = get_asset_thumbnails(&[9093300, 9093301], "420x420", Some("b09-asset-thumbs")).await.unwrap();
    assert_eq!(got[0].image_url.as_deref(), Some("a"));
    assert_eq!(
        get_asset_thumbnails(&[9093302], "420x420", None).await.unwrap_err(),
        "Failed to get asset thumbnails (status 500)"
    );
    assert!(get_asset_thumbnails(&[], "420x420", None).await.unwrap().is_empty());
}

#[tokio::test]
async fn token_headshots_dedupe_and_keep_only_completed_faces() {
    let server = mock_server().await;
    Mock::given(method("POST"))
        .and(path(mock_path("thumbnails", "/v1/batch")))
        .and(body_has("T-b09-1"))
        .and(no_cookie)
        .respond_with(ok_json(json!({ "data": [
            { "requestId": "T-b09-1", "state": "Completed", "imageUrl": "face1" },
            { "requestId": "T-b09-2", "state": "Pending", "imageUrl": "face2" },
            { "requestId": "T-b09-3", "state": "Completed", "imageUrl": "" },
            { "requestId": "T-b09-unknown", "state": "Completed", "imageUrl": "stranger" }
        ]})))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("thumbnails", "/v1/batch")))
        .and(body_has("T-b09-err"))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;

    let tokens: Vec<String> = [" T-b09-1 ", "T-b09-1", "", "  ", "T-b09-2", "T-b09-3"].iter().map(|s| s.to_string()).collect();
    let faces = get_token_headshots(&tokens, "150x150").await.unwrap();
    assert_eq!(faces, vec![TokenHeadshot { token: "T-b09-1".into(), image_url: "face1".into() }]);
    assert_eq!(serde_json::to_value(&faces[0]).unwrap(), json!({ "token": "T-b09-1", "imageUrl": "face1" }));

    let sent = recorded(|r| r.url.path() == "/thumbnails/v1/batch" && body_has("T-b09-1")(r)).await;
    assert_eq!(
        batch_items(&sent[0]),
        vec![
            json!({ "requestId": "T-b09-1", "token": "T-b09-1", "targetId": 0, "type": "AvatarHeadShot", "size": "150x150", "format": "png" }),
            json!({ "requestId": "T-b09-2", "token": "T-b09-2", "targetId": 0, "type": "AvatarHeadShot", "size": "150x150", "format": "png" }),
            json!({ "requestId": "T-b09-3", "token": "T-b09-3", "targetId": 0, "type": "AvatarHeadShot", "size": "150x150", "format": "png" }),
        ]
    );

    assert!(get_token_headshots(&["".to_string(), " ".to_string()], "150x150").await.unwrap().is_empty());
    assert_eq!(
        get_token_headshots(&["T-b09-err".to_string()], "150x150").await.unwrap_err(),
        "Batch request failed (status 500)"
    );
}

// ---------------------------------------------------------------- economy

#[tokio::test]
async fn asset_details_come_from_economy_v2() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v2/assets/9093400/details")))
        .and(header("accept", "application/json"))
        .and(cookie_is("b09-asset"))
        .respond_with(ok_json(json!({
            "Id": 9093400, "Name": "Hat", "IsForSale": true, "PriceInRobux": 5, "ProductId": 77, "Creator": { "Id": 1, "Name": "x" }
        })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v2/assets/9093401/details")))
        .respond_with(ok_json(json!({ "Id": 9093401, "PriceInRobux": null, "ProductId": null, "Creator": { "Id": 2 } })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("economy", "/v2/assets/9093402/details")))
        .respond_with(ResponseTemplate::new(404))
        .mount(server)
        .await;

    let d = get_asset_details(9093400, Some("b09-asset")).await.unwrap();
    assert_eq!((d.id, d.name.as_str(), d.is_for_sale, d.price_in_robux, d.product_id, d.creator.id), (9093400, "Hat", true, Some(5), Some(77), 1));
    assert_eq!(
        serde_json::to_value(&d).unwrap(),
        json!({ "Id": 9093400, "Name": "Hat", "IsForSale": true, "PriceInRobux": 5, "ProductId": 77, "Creator": { "Id": 1 } })
    );
    let free = get_asset_details(9093401, None).await.unwrap();
    assert_eq!((free.name.as_str(), free.is_for_sale, free.price_in_robux), ("", false, None));
    assert_eq!(get_asset_details(9093402, None).await.unwrap_err(), "Failed to get asset details (status 404)");
}

#[tokio::test]
async fn a_purchase_states_the_expected_price_and_seller() {
    let server = mock_server().await;
    mount_csrf("b09-buy", "csrf-b09-buy").await;
    Mock::given(method("POST"))
        .and(path(mock_path("economy", "/v1/purchases/products/9093410")))
        .and(cookie_is("b09-buy"))
        .and(header("x-csrf-token", "csrf-b09-buy"))
        .and(body_json(json!({ "expectedCurrency": 1, "expectedPrice": 5, "expectedSellerId": 1 })))
        .respond_with(ok_json(json!({ "purchased": true, "errorMsg": null, "title": "Bought" })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("economy", "/v1/purchases/products/9093411")))
        .respond_with(ResponseTemplate::new(400).set_body_string("Insufficient funds"))
        .mount(server)
        .await;

    let bought = purchase_product("b09-buy", 9093410, 5, 1).await.unwrap();
    assert!(bought.purchased);
    assert_eq!(bought.title.as_deref(), Some("Bought"));
    assert_eq!(
        serde_json::to_value(&bought).unwrap(),
        json!({ "purchased": true, "errorMsg": null, "title": "Bought" })
    );
    assert_eq!(
        purchase_product("b09-buy", 9093411, 5, 1).await.unwrap_err(),
        "Purchase failed: Insufficient funds"
    );
}

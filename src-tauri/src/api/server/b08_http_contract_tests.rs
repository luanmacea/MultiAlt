//! B08 contract: the local web API (feature `webserver`) as a script sees it
//! (docs/gpl-rewrite/specs/B08-nexus-webapi.md, "API web local").
//!
//! Black box: every request goes through `contract_router` (the real routes and
//! middleware, minus the two launch routes) and only the status, the headers
//! and the body are checked. The Roblox API is the shared wiremock server of
//! `endpoints::test_support`. Must keep passing after the rewrite.

use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server, mount_csrf};
use crate::data::{accounts::{Account, AccountStore}, settings::SettingsStore};
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::Request;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use tower::ServiceExt;
use wiremock::matchers::{body_string_contains, header, method, path};
use wiremock::{Mock, ResponseTemplate};

const PW: &str = "sup3rsecret";
const PW_401: &str = "Invalid Password, make sure your password contains 6 or more characters";

static COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_path(tag: &str, ext: &str) -> PathBuf {
    let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    std::env::temp_dir().join(format!("b08-http-{tag}-{nanos}-{n}.{ext}"))
}

struct Reply {
    status: u16,
    content_type: Option<String>,
    ws_error: Option<String>,
    body: String,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body)
            .unwrap_or_else(|_| panic!("expected JSON, got {:?}", self.body))
    }
    fn pair(&self) -> (u16, &str) {
        (self.status, self.body.as_str())
    }
}

/// One isolated API: its own settings INI and account file (leaked stores,
/// like the app's `'static` ones). The temp files are removed on drop.
struct Api {
    settings: &'static SettingsStore,
    accounts: &'static AccountStore,
    files: Vec<PathBuf>,
}

impl Api {
    fn new(tag: &str) -> Self {
        let ini = temp_path(tag, "ini");
        let json = temp_path(tag, "json");
        let settings: &'static SettingsStore = Box::leak(Box::new(SettingsStore::new(ini.clone())));
        let accounts: &'static AccountStore = Box::leak(Box::new(AccountStore::new(json.clone())));
        Api { settings, accounts, files: vec![ini, json] }
    }

    fn set(&self, key: &str, value: &str) -> &Self {
        self.settings.set("WebServer", key, value).unwrap();
        self
    }
    fn on(&self, key: &str) -> &Self {
        self.set(key, "true")
    }
    fn off(&self, key: &str) -> &Self {
        self.set(key, "false")
    }
    fn password(&self) -> &Self {
        self.set("Password", PW)
    }

    fn add(&self, username: &str, user_id: i64, token: &str) {
        self.accounts
            .add(Account::new(token.to_string(), username.to_string(), user_id))
            .unwrap();
    }

    fn account(&self, user_id: i64) -> Account {
        self.accounts
            .get_all()
            .unwrap()
            .into_iter()
            .find(|a| a.user_id == user_id)
            .expect("account exists")
    }

    fn edit(&self, user_id: i64, f: impl FnOnce(&mut Account)) {
        let mut account = self.account(user_id);
        f(&mut account);
        self.accounts.update(account).unwrap();
    }

    async fn call(
        &self,
        verb: &str,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
        peer: Option<SocketAddr>,
    ) -> Reply {
        let router = crate::api::server::contract_router(self.accounts, self.settings);
        let mut builder = Request::builder().method(verb).uri(uri);
        for (k, v) in headers {
            builder = builder.header(*k, *v);
        }
        let mut request = builder
            .body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty))
            .unwrap();
        if let Some(addr) = peer {
            request.extensions_mut().insert(ConnectInfo(addr));
        }
        let response = router.oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        let header_of = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        let content_type = header_of("content-type");
        let ws_error = header_of("ws-error");
        let bytes = http_body_util::BodyExt::collect(response.into_body())
            .await
            .unwrap()
            .to_bytes();
        Reply { status, content_type, ws_error, body: String::from_utf8_lossy(&bytes).to_string() }
    }

    async fn get(&self, uri: &str) -> Reply {
        self.call("GET", uri, &[], None, None).await
    }
    async fn post(&self, uri: &str, body: &str) -> Reply {
        self.call("POST", uri, &[], Some(body), None).await
    }
}

impl Drop for Api {
    fn drop(&mut self) {
        for f in &self.files {
            let _ = std::fs::remove_file(f);
        }
    }
}

const GET_ROUTES: &[&str] = &[
    "Running",
    "GetAccounts",
    "GetAccountsJson",
    "ImportCookie",
    "GetCookie",
    "GetCSRFToken",
    "SetServer",
    "SetRecommendedServer",
    "GetAlias",
    "GetDescription",
    "GetField",
    "GetBlockedList",
];

const POST_ROUTES: &[&str] = &[
    "SetField",
    "RemoveField",
    "SetAlias",
    "SetDescription",
    "AppendDescription",
    "SetAvatar",
    "BlockUser",
    "UnblockUser",
    "UnblockEveryone",
];

// ---------------------------------------------------------------------------
// Routing and the reply formats
// ---------------------------------------------------------------------------

#[tokio::test]
async fn every_route_exists_under_v1_and_v2_with_its_verb() {
    let api = Api::new("routes");
    for name in GET_ROUTES {
        for prefix in ["/", "/v2/"] {
            let uri = format!("{prefix}{name}");
            let get = api.get(&uri).await;
            assert!(get.status != 404 && get.status != 405, "GET {uri} -> {}", get.status);
            assert_eq!(api.post(&uri, "").await.status, 405, "POST {uri}");
        }
    }
    for name in POST_ROUTES {
        for prefix in ["/", "/v2/"] {
            let uri = format!("{prefix}{name}");
            let post = api.post(&uri, "x").await;
            assert!(post.status != 404 && post.status != 405, "POST {uri} -> {}", post.status);
            assert_eq!(api.get(&uri).await.status, 405, "GET {uri}");
        }
    }
}

#[tokio::test]
async fn unknown_paths_are_404_and_paths_are_case_sensitive() {
    let api = Api::new("unknown");
    assert_eq!(api.get("/Nope").await.status, 404);
    assert_eq!(api.get("/v2/Nope").await.status, 404);
    assert_eq!(api.get("/running").await.status, 404);
    assert_eq!(api.get("/v2/getaccounts").await.status, 404);
    assert_eq!(api.get("/v3/Running").await.status, 404);
}

#[tokio::test]
async fn v1_replies_are_plain_text_and_errors_repeat_the_message_in_ws_error() {
    let api = Api::new("v1fmt");
    let ok = api.get("/Running").await;
    assert_eq!(ok.pair(), (200, "true"));
    assert_eq!(ok.content_type.as_deref(), Some("text/plain; charset=utf-8"));
    assert_eq!(ok.ws_error, None);

    api.password().on("AllowGetCookie");
    let err = api.get(&format!("/GetCookie?Account=ghost&Password={PW}")).await;
    assert_eq!(err.pair(), (404, "Account not found"));
    assert_eq!(err.content_type.as_deref(), Some("text/plain; charset=utf-8"));
    assert_eq!(err.ws_error.as_deref(), Some("Account not found"));
}

#[tokio::test]
async fn v2_replies_are_a_success_envelope_without_ws_error() {
    let api = Api::new("v2fmt");
    let ok = api.get("/v2/Running").await;
    assert_eq!(ok.status, 200);
    assert_eq!(ok.content_type.as_deref(), Some("application/json; charset=utf-8"));
    assert_eq!(ok.json(), json!({ "Success": true, "Message": "Roblox Account Manager is running" }));

    api.password().on("AllowGetCookie");
    let err = api.get(&format!("/v2/GetCookie?Account=ghost&Password={PW}")).await;
    assert_eq!(err.status, 404);
    assert_eq!(err.ws_error, None);
    assert_eq!(err.json(), json!({ "Success": false, "Message": "Account not found" }));
}

// ---------------------------------------------------------------------------
// The gate in front of every route
// ---------------------------------------------------------------------------

#[tokio::test]
async fn requests_from_web_pages_are_refused_with_403() {
    let api = Api::new("csrf");
    for headers in [
        vec![("origin", "https://evil.example")],
        vec![("origin", "null")],
        vec![("origin", "http://localhost:1420")],
        vec![("sec-fetch-site", "cross-site")],
        vec![("sec-fetch-site", "same-site")],
        vec![("sec-fetch-site", "same-origin")],
    ] {
        let v1 = api.call("GET", "/Running", &headers, None, None).await;
        assert_eq!(v1.pair(), (403, "Requests from web pages are not allowed"), "{headers:?}");
        assert_eq!(v1.ws_error.as_deref(), Some("Requests from web pages are not allowed"));
        let v2 = api.call("GET", "/v2/Running", &headers, None, None).await;
        assert_eq!(v2.status, 403);
        assert_eq!(v2.json(), json!({ "Success": false, "Message": "Requests from web pages are not allowed" }));
    }
}

#[tokio::test]
async fn sec_fetch_site_none_and_plain_clients_get_through() {
    let api = Api::new("csrf-none");
    for headers in [vec![], vec![("sec-fetch-site", "none")], vec![("sec-fetch-site", "NONE")]] {
        assert_eq!(api.call("GET", "/Running", &headers, None, None).await.pair(), (200, "true"));
    }
}

#[tokio::test]
async fn the_web_page_check_comes_before_the_password_check() {
    let api = Api::new("csrf-order");
    api.password().on("EveryRequestRequiresPassword").on("AllowGetAccounts");
    let r = api
        .call("GET", "/GetAccounts", &[("origin", "https://evil.example")], None, None)
        .await;
    assert_eq!(r.pair(), (403, "Requests from web pages are not allowed"));
}

#[tokio::test]
async fn non_loopback_callers_are_refused_unless_external_connections_are_allowed() {
    let api = Api::new("external");
    let lan: SocketAddr = "192.168.1.50:40000".parse().unwrap();
    let r = api.call("GET", "/Running", &[], None, Some(lan)).await;
    assert_eq!(r.pair(), (403, "External connections are not allowed"));
    let r2 = api.call("GET", "/v2/Running", &[], None, Some(lan)).await;
    assert_eq!(r2.json()["Message"], json!("External connections are not allowed"));

    for local in ["127.0.0.1:5000", "[::1]:5000"] {
        let addr: SocketAddr = local.parse().unwrap();
        assert_eq!(api.call("GET", "/Running", &[], None, Some(addr)).await.status, 200, "{local}");
    }

    api.on("AllowExternalConnections");
    assert_eq!(api.call("GET", "/Running", &[], None, Some(lan)).await.pair(), (200, "true"));
}

#[tokio::test]
async fn every_request_requires_password_guards_all_routes_but_running() {
    let api = Api::new("every");
    api.password().on("EveryRequestRequiresPassword").on("AllowGetAccounts");
    api.add("alt_one", 111, "tok-every");

    for uri in ["/GetAccounts", "/GetAccounts?Password=wrong", "/GetAccounts?Password=SUP3RSECRET"] {
        let r = api.get(uri).await;
        assert_eq!(r.pair(), (401, PW_401), "{uri}");
    }
    assert_eq!(api.get("/v2/GetAccounts").await.json()["Message"], json!(PW_401));
    assert_eq!(api.get(&format!("/GetAccounts?Password={PW}")).await.pair(), (200, "alt_one"));
    assert_eq!(api.get(&format!("/GetAccounts?password={PW}")).await.status, 200);
    // The gate reads the key in any casing; the handlers only know `Password`
    // and `password`, so `PASSWORD` passes the gate and then fails the route.
    let upper = api.get(&format!("/GetAccounts?PASSWORD={PW}")).await;
    assert_eq!(upper.pair(), (401, "Invalid password"));
    // `/Running` never asks.
    assert_eq!(api.get("/Running").await.pair(), (200, "true"));
    assert_eq!(api.get("/v2/Running").await.status, 200);
}

#[tokio::test]
async fn every_request_password_is_url_decoded() {
    let api = Api::new("every-decode");
    api.set("Password", "a b&c+d").on("EveryRequestRequiresPassword").on("AllowGetAccounts");
    assert_eq!(api.get("/GetAccounts?Password=a+b%26c%2Bd").await.status, 200);
    assert_eq!(api.get("/GetAccounts?Password=a%20b%26c%2Bd").await.status, 200);
    assert_eq!(api.get("/GetAccounts?Password=a+b&c+d").await.status, 401);
}

#[tokio::test]
async fn a_short_password_locks_everything_when_every_request_needs_it() {
    let api = Api::new("every-short");
    api.set("Password", "12345").on("EveryRequestRequiresPassword").on("AllowGetAccounts");
    assert_eq!(api.get("/GetAccounts?Password=12345").await.pair(), (401, PW_401));
    assert_eq!(api.get("/Running").await.status, 200);
}

#[tokio::test]
async fn a_locked_pro_build_refuses_everything_even_running() {
    crate::license::gate::set_test_gate(Some(false));
    let api = Api::new("locked");
    let v1 = api.get("/Running").await;
    let v2 = api.get("/v2/Running").await;
    let from_page = api
        .call("GET", "/Running", &[("origin", "https://evil.example")], None, None)
        .await;
    crate::license::gate::set_test_gate(None);
    if crate::license::PRO_BUILD {
        assert_eq!(v1.pair(), (403, "MultiAlt PRO needs a valid key on this PC"));
        assert_eq!(v2.json()["Message"], json!("MultiAlt PRO needs a valid key on this PC"));
        // The web-page refusal still comes first.
        assert_eq!(from_page.body, "Requests from web pages are not allowed");
    } else {
        assert_eq!(v1.pair(), (200, "true"));
    }
}

// ---------------------------------------------------------------------------
// Password rules of the handlers
// ---------------------------------------------------------------------------

#[tokio::test]
async fn without_a_six_character_password_protected_routes_answer_401() {
    for configured in ["", "12345"] {
        let api = Api::new("nopw");
        if !configured.is_empty() {
            api.set("Password", configured);
        }
        api.on("AllowGetAccounts").on("AllowAccountEditing");
        api.add("alt_one", 111, "tok-nopw");
        for uri in ["/GetAccounts", "/GetAccountsJson", "/GetAlias?Account=alt_one", "/GetCSRFToken?Account=alt_one"] {
            assert_eq!(api.get(uri).await.pair(), (401, "Invalid password"), "{uri} [{configured}]");
            let with = format!("{uri}{}Password={configured}", if uri.contains('?') { "&" } else { "?" });
            assert_eq!(api.get(&with).await.pair(), (401, "Invalid password"), "{with}");
        }
        assert_eq!(api.post("/SetAlias?Account=alt_one", "x").await.pair(), (401, "Invalid password"));
    }
}

#[tokio::test]
async fn the_password_is_optional_but_must_match_when_sent() {
    let api = Api::new("optional");
    api.password().on("AllowGetAccounts");
    api.add("alt_one", 111, "tok-opt");
    assert_eq!(api.get("/GetAccounts").await.pair(), (200, "alt_one"));
    assert_eq!(api.get(&format!("/GetAccounts?Password={PW}")).await.pair(), (200, "alt_one"));
    assert_eq!(api.get("/GetAccounts?Password=wrong").await.pair(), (401, "Invalid password"));
    assert_eq!(api.get("/GetAccounts?Password=SUP3RSECRET").await.pair(), (401, "Invalid password"));
    assert_eq!(api.get("/GetAccounts?Password=").await.pair(), (401, "Invalid password"));
}

// ---------------------------------------------------------------------------
// Reading accounts
// ---------------------------------------------------------------------------

#[tokio::test]
async fn get_accounts_checks_the_flag_before_the_password() {
    let api = Api::new("ga-flag");
    api.password();
    let r = api.get("/GetAccounts?Password=wrong").await;
    assert_eq!(r.pair(), (401, "AllowGetAccounts is disabled"));
    assert_eq!(api.get("/v2/GetAccounts").await.json()["Message"], json!("AllowGetAccounts is disabled"));
}

#[tokio::test]
async fn get_accounts_lists_usernames_comma_separated_and_filters_by_group() {
    let api = Api::new("ga-list");
    api.password().on("AllowGetAccounts");
    assert_eq!(api.get("/GetAccounts").await.pair(), (200, ""));
    api.add("alt_one", 111, "tok-ga1");
    api.add("alt_two", 222, "tok-ga2");
    api.add("alt_three", 333, "tok-ga3");
    api.edit(222, |a| a.group = "Bots".into());
    api.edit(333, |a| a.group = "Bots".into());

    assert_eq!(api.get("/GetAccounts").await.pair(), (200, "alt_one,alt_two,alt_three"));
    assert_eq!(api.get("/GetAccounts?Group=Bots").await.pair(), (200, "alt_two,alt_three"));
    assert_eq!(api.get("/GetAccounts?group=Default").await.pair(), (200, "alt_one"));
    assert_eq!(api.get("/GetAccounts?Group=bots").await.pair(), (200, ""));
    assert_eq!(
        api.get("/v2/GetAccounts?Group=Bots").await.json(),
        json!({ "Success": true, "Message": "alt_two,alt_three" })
    );
}

#[tokio::test]
async fn get_accounts_json_returns_exactly_the_documented_fields() {
    let api = Api::new("gaj");
    api.password().on("AllowGetAccounts");
    api.add("alt_one", 111, "tok-gaj");
    api.edit(111, |a| {
        a.alias = "Main".into();
        a.description = "desc".into();
        a.set_field("Note".into(), "hi".into());
    });

    let r = api.get("/GetAccountsJson").await;
    assert_eq!(r.status, 200);
    assert_eq!(r.content_type.as_deref(), Some("application/json; charset=utf-8"));
    assert_eq!(
        r.json(),
        json!([{
            "Username": "alt_one",
            "UserID": 111,
            "Alias": "Main",
            "Description": "desc",
            "Group": "Default",
            "Fields": { "Note": "hi" }
        }])
    );

    let v2 = api.get("/v2/GetAccountsJson").await.json();
    assert_eq!(v2["Success"], json!(true));
    assert_eq!(v2["Message"][0]["Username"], json!("alt_one"));
    assert!(v2["Message"].is_array());

    assert_eq!(api.get("/GetAccountsJson?Group=Other").await.json(), json!([]));
    api.off("AllowGetAccounts");
    assert_eq!(api.get("/GetAccountsJson").await.pair(), (401, "AllowGetAccounts is disabled"));
}

#[tokio::test]
async fn get_accounts_json_adds_the_cookie_only_when_asked_allowed_and_authenticated() {
    let api = Api::new("gaj-cookie");
    api.password().on("AllowGetAccounts");
    api.add("alt_one", 111, "tok-gaj-cookie");
    let has_cookie = |r: &Reply| r.json()[0].get("Cookie").is_some();

    assert!(!has_cookie(&api.get(&format!("/GetAccountsJson?IncludeCookies=true&Password={PW}")).await));
    api.on("AllowGetCookie");
    assert!(!has_cookie(&api.get("/GetAccountsJson?IncludeCookies=true").await));
    assert!(!has_cookie(&api.get(&format!("/GetAccountsJson?Password={PW}")).await));
    assert!(!has_cookie(&api.get(&format!("/GetAccountsJson?IncludeCookies=yes&Password={PW}")).await));

    let r = api.get(&format!("/GetAccountsJson?IncludeCookies=TRUE&Password={PW}")).await;
    assert_eq!(r.json()[0]["Cookie"], json!("tok-gaj-cookie"));
    let v2 = api.get(&format!("/v2/GetAccountsJson?includeCookies=true&password={PW}")).await;
    assert_eq!(v2.json()["Message"][0]["Cookie"], json!("tok-gaj-cookie"));
}

#[tokio::test]
async fn get_cookie_needs_its_flag_and_always_the_password() {
    let api = Api::new("cookie");
    api.password();
    api.add("alt_one", 111, "tok-cookie");
    assert_eq!(api.get(&format!("/GetCookie?Account=alt_one&Password={PW}")).await.pair(), (401, "AllowGetCookie is disabled"));

    api.on("AllowGetCookie");
    assert_eq!(api.get("/GetCookie?Account=alt_one").await.pair(), (401, "Invalid password"));
    assert_eq!(api.get("/GetCookie?Account=alt_one&Password=wrong").await.pair(), (401, "Invalid password"));
    assert_eq!(api.get(&format!("/GetCookie?Password={PW}")).await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.get(&format!("/GetCookie?Account=&Password={PW}")).await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.get(&format!("/GetCookie?Account=alt_one&Password={PW}")).await.pair(), (200, "tok-cookie"));
    assert_eq!(api.get(&format!("/GetCookie?account=111&password={PW}")).await.pair(), (200, "tok-cookie"));
    assert_eq!(
        api.get(&format!("/v2/GetCookie?Account=alt_one&Password={PW}")).await.json(),
        json!({ "Success": true, "Message": "tok-cookie" })
    );
}

#[tokio::test]
async fn accounts_are_found_by_exact_username_or_user_id_never_by_alias() {
    let api = Api::new("lookup");
    api.password().on("AllowGetCookie");
    api.add("alt_one", 111, "tok-lookup");
    api.edit(111, |a| a.alias = "Main".into());
    for who in ["Main", "ALT_ONE", "alt_one%20", "112", "nobody"] {
        let r = api.get(&format!("/GetCookie?Account={who}&Password={PW}")).await;
        assert_eq!(r.pair(), (404, "Account not found"), "{who}");
    }
}

#[tokio::test]
async fn alias_description_and_fields_are_readable_behind_get_accounts() {
    let api = Api::new("read-fields");
    api.password();
    api.add("alt_one", 111, "tok-read");
    api.edit(111, |a| {
        a.alias = "Main".into();
        a.description = "Line".into();
        a.set_field("Note".into(), "v1".into());
    });
    for uri in ["/GetAlias?Account=alt_one", "/GetDescription?Account=alt_one", "/GetField?Account=alt_one&Field=Note"] {
        assert_eq!(api.get(uri).await.pair(), (401, "AllowGetAccounts is disabled"), "{uri}");
    }
    api.on("AllowGetAccounts");
    assert_eq!(api.get("/GetAlias?Account=alt_one").await.pair(), (200, "Main"));
    assert_eq!(api.get("/GetDescription?Account=111").await.pair(), (200, "Line"));
    assert_eq!(api.get("/GetField?Account=alt_one&Field=Note").await.pair(), (200, "v1"));
    assert_eq!(api.get("/GetField?Account=alt_one&Field=Missing").await.pair(), (200, ""));
    assert_eq!(api.get("/GetField?Account=alt_one").await.pair(), (400, "Missing Field parameter"));
    assert_eq!(api.get("/GetField?Account=alt_one&Field=").await.pair(), (400, "Missing Field parameter"));
    assert_eq!(api.get("/GetAlias").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.get("/GetDescription?Account=ghost").await.pair(), (404, "Account not found"));
    assert_eq!(api.get("/GetAlias?Account=alt_one&Password=bad").await.pair(), (401, "Invalid password"));
    assert_eq!(api.get("/v2/GetAlias?Account=alt_one").await.json(), json!({ "Success": true, "Message": "Main" }));
}

// ---------------------------------------------------------------------------
// Editing what the app stores
// ---------------------------------------------------------------------------

#[tokio::test]
async fn editing_checks_the_password_before_the_flag() {
    let api = Api::new("edit-order");
    api.password();
    api.add("alt_one", 111, "tok-edit-order");
    assert_eq!(api.post("/SetAlias?Account=alt_one&Password=bad", "x").await.pair(), (401, "Invalid password"));
    for (uri, body) in [
        ("/SetField?Account=alt_one&Field=a&Value=b", ""),
        ("/RemoveField?Account=alt_one&Field=a", ""),
        ("/SetAlias?Account=alt_one", "x"),
        ("/SetDescription?Account=alt_one", "x"),
        ("/AppendDescription?Account=alt_one", "x"),
        ("/SetAvatar?Account=alt_one", "{}"),
        ("/BlockUser?Account=alt_one&UserId=5", ""),
        ("/UnblockUser?Account=alt_one&UserId=5", ""),
        ("/UnblockEveryone?Account=alt_one", ""),
    ] {
        assert_eq!(api.post(uri, body).await.pair(), (401, "AllowAccountEditing is disabled"), "{uri}");
    }
}

#[tokio::test]
async fn set_and_remove_field_change_the_stored_account() {
    let api = Api::new("fields");
    api.password().on("AllowAccountEditing");
    api.add("alt_one", 111, "tok-fields");

    assert_eq!(api.post("/SetField?Field=a&Value=b", "").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.post("/SetField?Account=alt_one&Value=b", "").await.pair(), (400, "Missing Field parameter"));
    assert_eq!(api.post("/SetField?Account=alt_one&Field=a", "").await.pair(), (400, "Missing Value parameter"));
    assert_eq!(api.post("/SetField?Account=ghost&Field=a&Value=b", "").await.pair(), (404, "Account not found"));

    assert_eq!(api.post("/SetField?Account=alt_one&Field=My%20Key&Value=hello+world", "").await.pair(), (200, "Field set successfully"));
    assert_eq!(api.account(111).fields.get("My Key").map(String::as_str), Some("hello world"));
    // An empty value is a value.
    assert_eq!(api.post("/SetField?Account=111&Field=Empty&Value=", "").await.pair(), (200, "Field set successfully"));
    assert_eq!(api.account(111).fields.get("Empty").map(String::as_str), Some(""));

    assert_eq!(api.post("/RemoveField?Account=alt_one", "").await.pair(), (400, "Missing Field parameter"));
    assert_eq!(api.post("/RemoveField?Account=alt_one&Field=My%20Key", "").await.pair(), (200, "Field removed successfully"));
    assert!(api.account(111).fields.get("My Key").is_none());
    // Removing what is not there still succeeds.
    assert_eq!(api.post("/RemoveField?Account=alt_one&Field=Never", "").await.pair(), (200, "Field removed successfully"));
    assert_eq!(
        api.post("/v2/SetField?Account=alt_one&Field=x&Value=y", "").await.json(),
        json!({ "Success": true, "Message": "Field set successfully" })
    );
}

#[tokio::test]
async fn alias_and_description_come_from_the_request_body() {
    let api = Api::new("body");
    api.password().on("AllowAccountEditing");
    api.add("alt_one", 111, "tok-body");

    for route in ["SetAlias", "SetDescription", "AppendDescription"] {
        assert_eq!(api.post(&format!("/{route}?Account=alt_one"), "").await.pair(), (400, "Missing body"), "{route}");
        assert_eq!(api.post(&format!("/{route}"), "x").await.pair(), (400, "Missing Account parameter"));
        assert_eq!(api.post(&format!("/{route}?Account=ghost"), "x").await.pair(), (404, "Account not found"));
    }

    assert_eq!(api.post("/SetAlias?Account=alt_one", "New Alias").await.pair(), (200, "Alias set successfully"));
    assert_eq!(api.account(111).alias, "New Alias");
    assert_eq!(api.post("/SetDescription?Account=111", "First").await.pair(), (200, "Description set successfully"));
    assert_eq!(api.post("/AppendDescription?Account=alt_one", " + more").await.pair(), (200, "Description appended successfully"));
    assert_eq!(api.account(111).description, "First + more");
    assert_eq!(
        api.post("/v2/SetAlias?Account=alt_one", "v2").await.json(),
        json!({ "Success": true, "Message": "Alias set successfully" })
    );
    // Editing through the API never touches the credentials.
    assert_eq!(api.account(111).security_token, "tok-body");
}

// ---------------------------------------------------------------------------
// Routes that call Roblox with the stored cookie
// ---------------------------------------------------------------------------

#[tokio::test]
async fn import_cookie_validates_the_cookie_and_adds_the_account() {
    let server = mock_server().await;
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/my/account/json")))
        .and(header("cookie", cookie_of("b08-import-ok")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "UserId": 7101, "Name": "imported_b08", "DisplayName": "I" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("www", "/my/account/json")))
        .and(header("cookie", cookie_of("b08-import-bad")))
        .respond_with(ResponseTemplate::new(401))
        .mount(server)
        .await;

    let api = Api::new("import");
    api.password();
    assert_eq!(api.get("/ImportCookie?Cookie=b08-import-ok&Password=bad").await.pair(), (401, "Invalid password"));
    assert_eq!(api.get("/ImportCookie").await.pair(), (400, "Missing Cookie parameter"));
    assert_eq!(api.get("/ImportCookie?Cookie=").await.pair(), (400, "Missing Cookie parameter"));

    let bad = api.get("/ImportCookie?Cookie=b08-import-bad").await;
    assert_eq!(bad.status, 400);
    assert!(bad.body.starts_with("Invalid cookie: "), "{}", bad.body);
    assert!(api.accounts.get_all().unwrap().is_empty());

    assert_eq!(api.get("/ImportCookie?cookie=b08-import-ok").await.pair(), (200, "Imported imported_b08"));
    let account = api.account(7101);
    assert_eq!(account.username, "imported_b08");
    assert_eq!(account.security_token, "b08-import-ok");
    assert_eq!(api.get("/v2/ImportCookie?Cookie=b08-import-ok").await.json(), json!({ "Success": true, "Message": "Imported imported_b08" }));
    // Importing the same user again does not duplicate it.
    assert_eq!(api.accounts.get_all().unwrap().len(), 1);
}

#[tokio::test]
async fn get_csrf_token_returns_the_token_for_the_stored_cookie() {
    let server = mock_server().await;
    mount_csrf("b08-csrf-ok", "csrf-b08").await;
    Mock::given(method("POST"))
        .and(path(mock_path("auth", "/v1/authentication-ticket/")))
        .and(header("cookie", cookie_of("b08-csrf-bad")))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;

    let api = Api::new("csrf-token");
    api.password();
    api.add("alt_csrf", 7201, "b08-csrf-ok");
    api.add("alt_csrf_bad", 7202, "b08-csrf-bad");
    assert_eq!(api.get("/GetCSRFToken").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.get("/GetCSRFToken?Account=ghost").await.pair(), (404, "Account not found"));
    assert_eq!(api.get("/GetCSRFToken?Account=alt_csrf").await.pair(), (200, "csrf-b08"));
    assert_eq!(api.get("/GetCSRFToken?Account=7201&Password=bad").await.pair(), (401, "Invalid password"));
    assert_eq!(api.get("/GetCSRFToken?Account=alt_csrf_bad").await.status, 400);
}

#[tokio::test]
async fn set_server_reserves_the_given_instance() {
    let server = mock_server().await;
    mount_csrf("b08-setserver", "csrf-b08-setserver").await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game-instance")))
        .and(header("cookie", cookie_of("b08-setserver")))
        .and(body_string_contains("job-b08"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "status": 2 })))
        .mount(server)
        .await;

    let api = Api::new("setserver");
    api.password();
    api.add("alt_set", 7301, "b08-setserver");
    assert_eq!(api.get("/SetServer?PlaceId=1&JobId=j").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.get("/SetServer?Account=alt_set&JobId=j").await.pair(), (400, "Missing or invalid PlaceId parameter"));
    assert_eq!(api.get("/SetServer?Account=alt_set&PlaceId=abc&JobId=j").await.pair(), (400, "Missing or invalid PlaceId parameter"));
    assert_eq!(api.get("/SetServer?Account=alt_set&PlaceId=1").await.pair(), (400, "Missing JobId parameter"));
    assert_eq!(api.get("/SetServer?Account=ghost&PlaceId=1&JobId=j").await.pair(), (404, "Account not found"));
    assert_eq!(api.get("/SetServer?Account=alt_set&placeid=7300&jobid=job-b08").await.pair(), (200, "Server set successfully"));
}

#[tokio::test]
async fn set_recommended_server_tries_public_servers_from_the_last_one() {
    let server = mock_server().await;
    mount_csrf("b08-rec", "csrf-b08-rec").await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/7400/servers/Public")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": [
                { "id": "b08-first", "maxPlayers": 10, "playing": 1 },
                { "id": "b08-middle", "maxPlayers": 10, "playing": 1 },
                { "id": "b08-last", "maxPlayers": 10, "playing": 1 }
            ],
            "nextPageCursor": null
        })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game-instance")))
        .and(header("cookie", cookie_of("b08-rec")))
        .and(body_string_contains("b08-middle"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "status": 2 })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game-instance")))
        .and(header("cookie", cookie_of("b08-rec")))
        .and(body_string_contains("b08-last"))
        .respond_with(ResponseTemplate::new(403).set_body_string("full"))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/7401/servers/Public")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [], "nextPageCursor": null })))
        .mount(server)
        .await;

    let api = Api::new("recommended");
    api.password();
    api.add("alt_rec", 7401, "b08-rec");
    assert_eq!(api.get("/SetRecommendedServer?PlaceId=1").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.get("/SetRecommendedServer?Account=alt_rec").await.pair(), (400, "Missing or invalid PlaceId parameter"));
    assert_eq!(api.get("/SetRecommendedServer?Account=ghost&PlaceId=1").await.pair(), (404, "Account not found"));
    assert_eq!(api.get("/SetRecommendedServer?Account=alt_rec&PlaceId=7401").await.pair(), (400, "No servers available"));
    assert_eq!(
        api.get("/SetRecommendedServer?Account=alt_rec&PlaceId=7400").await.pair(),
        (200, "Recommended server set successfully")
    );
}

#[tokio::test]
async fn set_recommended_server_reports_listing_and_join_failures() {
    let server = mock_server().await;
    mount_csrf("b08-rec-none", "csrf-b08-rec-none").await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/7410/servers/Public")))
        .respond_with(ResponseTemplate::new(503))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/7411/servers/Public")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": [{ "id": "b08-full-a", "maxPlayers": 1, "playing": 1 }],
            "nextPageCursor": null
        })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("gamejoin", "/v1/join-game-instance")))
        .and(header("cookie", cookie_of("b08-rec-none")))
        .respond_with(ResponseTemplate::new(403).set_body_string("full"))
        .mount(server)
        .await;

    let api = Api::new("recommended-fail");
    api.password();
    api.add("alt_none", 7410, "b08-rec-none");
    let listing = api.get("/SetRecommendedServer?Account=alt_none&PlaceId=7410").await;
    assert_eq!(listing.status, 400);
    assert!(listing.body.starts_with("Failed to get servers: "), "{}", listing.body);
    assert_eq!(
        api.get("/SetRecommendedServer?Account=alt_none&PlaceId=7411").await.pair(),
        (400, "Failed to join any available server")
    );
}

#[tokio::test]
async fn set_avatar_needs_a_json_body() {
    let api = Api::new("avatar");
    api.password().on("AllowAccountEditing");
    api.add("alt_one", 111, "tok-avatar");
    assert_eq!(api.post("/SetAvatar", "{}").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.post("/SetAvatar?Account=alt_one", "not json").await.pair(), (400, "Invalid JSON body"));
    assert_eq!(api.post("/SetAvatar?Account=alt_one", "").await.pair(), (400, "Invalid JSON body"));
    assert_eq!(api.post("/SetAvatar?Account=ghost", "{}").await.pair(), (404, "Account not found"));
}

#[tokio::test]
async fn block_and_unblock_one_user() {
    let server = mock_server().await;
    mount_csrf("b08-block", "csrf-b08-block").await;
    for action in ["block-user", "unblock-user"] {
        Mock::given(method("POST"))
            .and(path(mock_path("apis", &format!("/user-blocking-api/v1/users/9501/{action}"))))
            .and(header("cookie", cookie_of("b08-block")))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
            .mount(server)
            .await;
        Mock::given(method("POST"))
            .and(path(mock_path("apis", &format!("/user-blocking-api/v1/users/9502/{action}"))))
            .and(header("cookie", cookie_of("b08-block")))
            .respond_with(ResponseTemplate::new(400))
            .mount(server)
            .await;
    }

    let api = Api::new("block");
    api.password().on("AllowAccountEditing");
    api.add("alt_block", 7501, "b08-block");
    for route in ["BlockUser", "UnblockUser"] {
        assert_eq!(api.post(&format!("/{route}?UserId=1"), "").await.pair(), (400, "Missing Account parameter"));
        assert_eq!(api.post(&format!("/{route}?Account=alt_block"), "").await.pair(), (400, "Missing or invalid UserId parameter"));
        assert_eq!(api.post(&format!("/{route}?Account=alt_block&UserId=x"), "").await.pair(), (400, "Missing or invalid UserId parameter"));
        assert_eq!(api.post(&format!("/{route}?Account=ghost&UserId=1"), "").await.pair(), (404, "Account not found"));
        assert_eq!(api.post(&format!("/{route}?Account=alt_block&UserId=9502"), "").await.status, 500, "{route}");
    }
    assert_eq!(api.post("/BlockUser?Account=alt_block&UserId=9501", "").await.pair(), (200, "User blocked successfully"));
    assert_eq!(api.post("/UnblockUser?Account=alt_block&userid=9501", "").await.pair(), (200, "User unblocked successfully"));
}

#[tokio::test]
async fn blocked_list_and_unblock_everyone() {
    let server = mock_server().await;
    mount_csrf("b08-blocked", "csrf-b08-blocked").await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/get-blocked-users")))
        .and(header("cookie", cookie_of("b08-blocked")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "blockedUsers": [
                { "userId": 9601, "name": "one", "displayName": "One" },
                { "userId": 9602, "name": "two", "displayName": "Two" }
            ]
        })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/9601/unblock-user")))
        .and(header("cookie", cookie_of("b08-blocked")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/9602/unblock-user")))
        .and(header("cookie", cookie_of("b08-blocked")))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(mock_path("apis", "/user-blocking-api/v1/users/get-blocked-users")))
        .and(header("cookie", cookie_of("b08-blocked-err")))
        .respond_with(ResponseTemplate::new(503))
        .mount(server)
        .await;

    let api = Api::new("blocked");
    api.password();
    api.add("alt_blocked", 7601, "b08-blocked");
    api.add("alt_blocked_err", 7602, "b08-blocked-err");

    // Reading the list needs no flag.
    assert_eq!(api.get("/GetBlockedList").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.get("/GetBlockedList?Account=ghost").await.pair(), (404, "Account not found"));
    assert_eq!(api.get("/GetBlockedList?Account=alt_blocked&Password=bad").await.pair(), (401, "Invalid password"));
    let list = api.get("/GetBlockedList?Account=alt_blocked").await;
    assert_eq!(list.status, 200);
    assert_eq!(list.content_type.as_deref(), Some("application/json; charset=utf-8"));
    assert_eq!(
        list.json(),
        json!([
            { "userId": 9601, "name": "one", "displayName": "One" },
            { "userId": 9602, "name": "two", "displayName": "Two" }
        ])
    );
    let v2 = api.get("/v2/GetBlockedList?Account=alt_blocked").await.json();
    assert_eq!(v2["Success"], json!(true));
    assert_eq!(v2["Message"][1]["userId"], json!(9602));
    assert_eq!(api.get("/GetBlockedList?Account=alt_blocked_err").await.status, 500);

    api.on("AllowAccountEditing");
    assert_eq!(api.post("/UnblockEveryone", "").await.pair(), (400, "Missing Account parameter"));
    assert_eq!(api.post("/UnblockEveryone?Account=ghost", "").await.pair(), (404, "Account not found"));
    // Counts only the ones Roblox accepted.
    assert_eq!(api.post("/UnblockEveryone?Account=alt_blocked", "").await.pair(), (200, "Unblocked 1 users"));
    assert_eq!(api.post("/UnblockEveryone?Account=alt_blocked_err", "").await.status, 500);
}

// ---------------------------------------------------------------------------
// Lifecycle that does not need a bound socket
// ---------------------------------------------------------------------------

#[test]
fn stopping_a_server_that_is_not_running_is_an_error() {
    assert!(!crate::api::server::is_running());
    assert_eq!(crate::api::server::get_port(), 0);
    assert_eq!(crate::api::server::stop(), Err("Web server is not running".to_string()));
}

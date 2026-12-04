//! Contrato do CDP e da linha de comando do navegador (lote B09).
//!
//! Ver `docs/gpl-rewrite/specs/B09-roblox-api.md` §5. Este arquivo **não** é
//! reescrito. Filho de `chromium::cdp`: além da API pública (`CdpClient`,
//! `prepare_profile`, constantes), usa dois pontos privados que a reescrita
//! mantém com o mesmo nome e assinatura: `chrome_args` e `parse_active_port`.
//!
//! O `CdpClient` é exercido contra um navegador falso local: um `wiremock`
//! próprio responde o `GET /json` e um servidor WebSocket em 127.0.0.1 faz o
//! papel da página. Nenhum navegador de verdade abre.

use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

// ------------------------------------------------------------ command line

#[test]
fn the_browser_starts_with_a_clean_quiet_profile_and_the_url_last() {
    let profile = std::path::PathBuf::from("C:/b09/profile");
    let args = chrome_args(&profile, "https://www.roblox.com/home", false, false);
    for flag in [
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-infobars",
        "--disable-sync",
        "--hide-crash-restore-bubble",
        "--disable-search-engine-choice-screen",
        "--disable-extensions",
        "--disable-features=Translate,PasswordLeakDetection",
    ] {
        assert!(args.iter().any(|a| a == flag), "missing {flag}: {args:?}");
    }
    assert!(args.contains(&format!("--user-data-dir={}", profile.to_string_lossy())));
    assert_eq!(args.last().map(String::as_str), Some("https://www.roblox.com/home"));
    assert!(!args.iter().any(|a| a.starts_with("--remote-debugging")), "no debug port unless asked");
    assert!(!args.iter().any(|a| a.starts_with("--lang")), "no forced language unless stealth");
}

#[test]
fn the_debug_port_is_random_and_bound_to_loopback_only() {
    let args = chrome_args(std::path::Path::new("p"), "about:blank", true, true);
    assert!(args.contains(&"--remote-debugging-port=0".to_string()));
    let addresses: Vec<&String> = args.iter().filter(|a| a.starts_with("--remote-debugging-address=")).collect();
    assert_eq!(addresses, vec!["--remote-debugging-address=127.0.0.1"]);
    assert!(args.contains(&"--lang=en-US".to_string()));
    assert_eq!(args.last().map(String::as_str), Some("about:blank"));
    assert!(!args.iter().any(|a| a.contains("remote-allow-origins")));
}

#[test]
fn the_active_port_is_the_first_line_of_the_file() {
    assert_eq!(parse_active_port("9222\n/devtools/browser/abc"), Some(9222));
    assert_eq!(parse_active_port(" 51234 \r\n/devtools/browser/x"), Some(51234));
    assert_eq!(parse_active_port(""), None);
    assert_eq!(parse_active_port("not a port\n1"), None);
    assert_eq!(parse_active_port("70000"), None);
}

#[test]
fn the_did_not_open_phrase_is_the_one_the_ui_translates() {
    // src/utils/chromiumErrors.ts and its test read this exact text.
    assert_eq!(
        BROWSER_DID_NOT_OPEN,
        "The browser did not open in time. Check your antivirus and firewall, then try Reinstall in Settings > Accounts."
    );
}

#[test]
fn a_planted_cookie_lives_one_year() {
    assert_eq!(persistent_cookie_expiry(1_000.0), 1_000.0 + 365.0 * 24.0 * 3600.0);
}

// ------------------------------------------------------------ profile prep

fn temp_profile(tag: &str) -> std::path::PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "b09-cdp-{}-{}-{}",
        tag,
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn read_prefs(profile: &std::path::Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(profile.join("Default").join("Preferences")).unwrap()).unwrap()
}

#[test]
fn preparing_a_profile_drops_the_last_session_and_turns_off_the_prompts() {
    let profile = temp_profile("prep");
    let default = profile.join("Default");
    std::fs::create_dir_all(default.join("Sessions")).unwrap();
    std::fs::write(default.join("Sessions").join("Session_1"), "x").unwrap();
    for legacy in ["Current Session", "Current Tabs", "Last Session", "Last Tabs"] {
        std::fs::write(default.join(legacy), "x").unwrap();
    }
    std::fs::write(default.join("Cookies"), "keep").unwrap();
    std::fs::write(
        default.join("Preferences"),
        r#"{"homepage":"keep","profile":{"name":"B09","exit_type":"Crashed"},"autofill":5}"#,
    )
    .unwrap();

    prepare_profile(&profile);

    assert!(!default.join("Sessions").exists());
    for legacy in ["Current Session", "Current Tabs", "Last Session", "Last Tabs"] {
        assert!(!default.join(legacy).exists(), "{legacy} survived");
    }
    assert_eq!(std::fs::read_to_string(default.join("Cookies")).unwrap(), "keep", "cookies stay");

    let prefs = read_prefs(&profile);
    assert_eq!(prefs["homepage"], "keep");
    assert_eq!(prefs["profile"]["name"], "B09");
    assert_eq!(prefs["credentials_enable_service"], false);
    assert_eq!(prefs["profile"]["password_manager_enabled"], false);
    assert_eq!(prefs["profile"]["password_manager_leak_detection"], false);
    assert_eq!(prefs["autofill"]["profile_enabled"], false, "a non-object parent becomes an object");
    assert_eq!(prefs["autofill"]["credit_card_enabled"], false);
    assert_eq!(prefs["profile"]["default_content_setting_values"]["notifications"], 2);
    assert_eq!(prefs["translate"]["enabled"], false);
    assert_eq!(prefs["profile"]["exit_type"], "Normal");
    assert_eq!(prefs["profile"]["exited_cleanly"], true);
    let _ = std::fs::remove_dir_all(&profile);
}

#[test]
fn a_new_profile_gets_the_preferences_file() {
    let profile = temp_profile("fresh");
    prepare_profile(&profile);
    let prefs = read_prefs(&profile);
    assert_eq!(prefs["credentials_enable_service"], false);
    assert_eq!(prefs["profile"]["exit_type"], "Normal");
    let _ = std::fs::remove_dir_all(&profile);
}

#[test]
fn preferences_that_cannot_be_read_as_an_object_are_left_alone() {
    for content in ["{not json", "[1,2]"] {
        let profile = temp_profile("bad");
        let default = profile.join("Default");
        std::fs::create_dir_all(&default).unwrap();
        std::fs::write(default.join("Preferences"), content).unwrap();
        prepare_profile(&profile);
        assert_eq!(std::fs::read_to_string(default.join("Preferences")).unwrap(), content);
        let _ = std::fs::remove_dir_all(&profile);
    }
}

// ------------------------------------------------------------ login hook

#[test]
fn the_login_user_is_taken_only_when_stored_after_the_watch_began() {
    let stored = Value::String(r#"{"id":9095001,"name":"b09","at":2000}"#.into());
    assert_eq!(parse_login_user(&stored, 1999), Some((9095001, "b09".to_string())));
    assert_eq!(parse_login_user(&stored, 2000), Some((9095001, "b09".to_string())));
    assert_eq!(parse_login_user(&stored, 2001), None, "a login from before this window is someone else's");
    assert_eq!(
        parse_login_user(&Value::String(r#"{"id":9095002,"at":5}"#.into()), 0),
        Some((9095002, String::new()))
    );
    assert_eq!(parse_login_user(&Value::String(r#"{"id":0,"name":"x","at":5}"#.into()), 0), None);
    assert_eq!(parse_login_user(&Value::String(r#"{"name":"x","at":5}"#.into()), 0), None);
    assert_eq!(parse_login_user(&Value::String(r#"{"id":3,"name":"x"}"#.into()), 0), None);
    assert_eq!(parse_login_user(&Value::String("garbage".into()), 0), None);
    assert_eq!(parse_login_user(&Value::Null, 0), None);
}

#[test]
fn the_hook_and_its_reader_agree_on_the_storage_key() {
    assert!(LOGIN_USER_HOOK.contains("__ramLoginUser"));
    assert!(LOGIN_USER_HOOK.contains(r"v2\/login"), "the hook watches the v2 login response");
    assert!(LOGIN_USER_HOOK.contains("localStorage.setItem"));
    assert_eq!(READ_LOGIN_USER_SCRIPT, "localStorage.getItem('__ramLoginUser')");
}

// ------------------------------------------------------------ fake browser

/// What the fake page does with one command.
enum Reply {
    Result(Value),
    Error(Value),
    /// Closes the socket instead of answering.
    Close,
}

type Script = Arc<dyn Fn(&Value) -> Reply + Send + Sync>;

struct FakeBrowser {
    http_port: u16,
    frames: Arc<Mutex<Vec<Value>>>,
    _http: MockServer,
}

impl FakeBrowser {
    fn sent(&self) -> Vec<Value> {
        self.frames.lock().unwrap().clone()
    }

    fn methods(&self) -> Vec<String> {
        self.sent().iter().map(|f| f["method"].as_str().unwrap_or("").to_string()).collect()
    }
}

/// Starts the fake browser: `/json` lists a non-page target first and then the
/// page, and every command is preceded by noise the client must skip (an
/// event, an answer to another id, a non-JSON text frame and a binary frame).
async fn fake_browser(script: impl Fn(&Value) -> Reply + Send + Sync + 'static) -> FakeBrowser {
    let script: Script = Arc::new(script);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws_port = listener.local_addr().unwrap().port();
    let frames = Arc::new(Mutex::new(Vec::new()));
    let recorded = frames.clone();
    tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else { return };
        let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else { return };
        while let Some(Ok(frame)) = ws.next().await {
            let Message::Text(text) = frame else { continue };
            let request: Value = match serde_json::from_str(text.as_str()) {
                Ok(v) => v,
                Err(_) => continue,
            };
            recorded.lock().unwrap().push(request.clone());
            let id = request["id"].as_i64().unwrap_or(0);
            let noise = [
                json!({ "method": "Page.frameNavigated", "params": {} }).to_string(),
                json!({ "id": id + 1000, "result": { "wrong": true } }).to_string(),
                "not json".to_string(),
            ];
            for n in noise {
                if ws.send(Message::Text(n.into())).await.is_err() {
                    return;
                }
            }
            let _ = ws.send(Message::Binary(vec![1u8, 2, 3].into())).await;
            let answer = match script(&request) {
                Reply::Result(result) => json!({ "id": id, "result": result }),
                Reply::Error(error) => json!({ "id": id, "error": error }),
                Reply::Close => {
                    let _ = ws.close(None).await;
                    return;
                }
            };
            if ws.send(Message::Text(answer.to_string().into())).await.is_err() {
                return;
            }
        }
    });

    let http = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/json"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([
            { "type": "service_worker", "webSocketDebuggerUrl": "ws://127.0.0.1:9/not-this-one" },
            { "type": "page", "webSocketDebuggerUrl": format!("ws://127.0.0.1:{ws_port}/devtools/page/B09") }
        ])))
        .mount(&http)
        .await;
    FakeBrowser { http_port: http.address().port(), frames, _http: http }
}

/// The default page: every command succeeds with an empty result.
fn ok_all(_: &Value) -> Reply {
    Reply::Result(json!({}))
}

#[tokio::test]
async fn connecting_attaches_to_the_page_and_enables_the_network_domain() {
    let fake = fake_browser(ok_all).await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    cdp.send("Target.getTargets", json!({ "x": 1 })).await.unwrap();
    cdp.send("Target.getTargets", json!({})).await.unwrap();

    let sent = fake.sent();
    assert_eq!(sent[0]["method"], "Network.enable");
    assert_eq!(sent[1], json!({ "id": sent[1]["id"], "method": "Target.getTargets", "params": { "x": 1 } }));
    let ids: Vec<i64> = sent.iter().map(|f| f["id"].as_i64().unwrap()).collect();
    assert!(ids.windows(2).all(|w| w[1] > w[0]), "ids are unique and increasing: {ids:?}");
}

#[tokio::test]
async fn without_a_page_target_the_attach_fails() {
    let http = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/json"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{ "type": "service_worker", "webSocketDebuggerUrl": "ws://x" }])))
        .mount(&http)
        .await;
    let err = CdpClient::connect(http.address().port()).await.err().unwrap();
    assert_eq!(err, "Could not attach to the browser");
}

#[tokio::test]
async fn a_command_returns_its_result_and_maps_errors() {
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "B09.result" => Reply::Result(json!({ "value": 7 })),
        "B09.error" => Reply::Error(json!({ "code": -32000, "message": "No node found" })),
        "B09.bareError" => Reply::Error(json!({ "code": -1 })),
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();

    assert_eq!(cdp.send("B09.result", json!({})).await.unwrap(), json!({ "value": 7 }));
    assert_eq!(cdp.send("B09.error", json!({})).await.unwrap_err(), "No node found");
    assert_eq!(cdp.send("B09.bareError", json!({})).await.unwrap_err(), "Browser command failed");
}

#[tokio::test]
async fn a_closed_socket_is_a_connection_error() {
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Runtime.evaluate" => Reply::Close,
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    let err = cdp.eval("1").await.unwrap_err();
    assert!(err.starts_with("Browser connection"), "{err}");
    assert!(err.contains("closed") || err.contains("lost"), "{err}");
}

#[tokio::test]
async fn eval_runs_by_value_awaiting_promises_and_returns_the_value() {
    let fake = fake_browser(|req| match req["params"]["expression"].as_str().unwrap_or("") {
        "1+1" => Reply::Result(json!({ "result": { "type": "number", "value": 2 } })),
        _ => Reply::Result(json!({ "result": { "type": "undefined" } })),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();

    assert_eq!(cdp.eval("1+1").await.unwrap(), json!(2));
    assert_eq!(cdp.eval("void 0").await.unwrap(), Value::Null);
    let evals: Vec<Value> = fake.sent().into_iter().filter(|f| f["method"] == "Runtime.evaluate").collect();
    assert_eq!(evals[0]["params"], json!({ "expression": "1+1", "returnByValue": true, "awaitPromise": true }));
}

#[tokio::test]
async fn navigate_reports_a_page_that_did_not_load() {
    let fake = fake_browser(|req| match req["params"]["url"].as_str().unwrap_or("") {
        "https://b09.invalid/" => Reply::Result(json!({ "frameId": "F", "errorText": "net::ERR_NAME_NOT_RESOLVED" })),
        "https://b09.empty/" => Reply::Result(json!({ "frameId": "F", "errorText": "" })),
        _ => Reply::Result(json!({ "frameId": "F" })),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();

    cdp.navigate("https://www.roblox.com/login").await.unwrap();
    cdp.navigate("https://b09.empty/").await.unwrap();
    assert_eq!(
        cdp.navigate("https://b09.invalid/").await.unwrap_err(),
        "The page did not load: net::ERR_NAME_NOT_RESOLVED"
    );
    let navs: Vec<Value> = fake.sent().into_iter().filter(|f| f["method"] == "Page.navigate").collect();
    assert_eq!(navs[0]["params"], json!({ "url": "https://www.roblox.com/login" }));
}

#[tokio::test]
async fn the_session_cookie_is_read_planted_and_deleted() {
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Network.getAllCookies" => Reply::Result(json!({ "cookies": [
            { "name": "RBXEventTrackerV2", "value": "x" },
            { "name": ".ROBLOSECURITY", "value": "" },
            { "name": ".ROBLOSECURITY", "value": "COOKIE-B09" }
        ]})),
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();

    assert_eq!(cdp.get_roblosecurity().await.unwrap().as_deref(), Some("COOKIE-B09"));
    cdp.set_roblosecurity("TOKEN-B09", ".roblox.com", Some(1234.5)).await.unwrap();
    cdp.set_roblosecurity("TOKEN-B09", "www.roblox.com", None).await.unwrap();
    cdp.delete_roblosecurity(".roblox.com").await.unwrap();

    let sent = fake.sent();
    let sets: Vec<&Value> = sent.iter().filter(|f| f["method"] == "Network.setCookie").collect();
    assert_eq!(
        sets[0]["params"],
        json!({ "name": ".ROBLOSECURITY", "value": "TOKEN-B09", "domain": ".roblox.com", "path": "/",
                "secure": true, "httpOnly": true, "sameSite": "None", "expires": 1234.5 })
    );
    assert_eq!(
        sets[1]["params"],
        json!({ "name": ".ROBLOSECURITY", "value": "TOKEN-B09", "domain": "www.roblox.com", "path": "/",
                "secure": true, "httpOnly": true, "sameSite": "None" })
    );
    let delete = sent.iter().find(|f| f["method"] == "Network.deleteCookies").unwrap();
    assert_eq!(delete["params"], json!({ "name": ".ROBLOSECURITY", "domain": ".roblox.com", "path": "/" }));
}

#[tokio::test]
async fn no_session_cookie_is_none() {
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Network.getAllCookies" => Reply::Result(json!({ "cookies": [{ "name": ".ROBLOSECURITY", "value": "" }] })),
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    assert_eq!(cdp.get_roblosecurity().await.unwrap(), None);
}

#[tokio::test]
async fn closing_asks_the_browser_and_falls_back_to_closing_the_page() {
    // Browser.close answers: graceful exit, nothing else sent.
    let fake = fake_browser(ok_all).await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    cdp.close_browser().await.unwrap();
    assert_eq!(fake.methods(), vec!["Network.enable", "Browser.close"]);

    // Browser.close is refused: Page.close; the socket dropping is success.
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Browser.close" => Reply::Error(json!({ "message": "'Browser.close' wasn't found" })),
        "Page.close" => Reply::Close,
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    cdp.close_browser().await.unwrap();
    assert_eq!(fake.methods(), vec!["Network.enable", "Browser.close", "Page.close"]);

    // The socket dropping on Browser.close is success too.
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Browser.close" => Reply::Close,
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    cdp.close_browser().await.unwrap();

    // Both refused: the Page.close error comes back.
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Browser.close" => Reply::Error(json!({ "message": "no browser" })),
        "Page.close" => Reply::Error(json!({ "message": "no page" })),
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    assert_eq!(cdp.close_browser().await.unwrap_err(), "no page");
}

#[tokio::test]
async fn the_login_form_is_filled_with_json_escaped_credentials() {
    // Both fields already hold our values: two looks in a row, then one press
    // (03/12/2026: the values have to stick before the button is pressed).
    let fake = fake_browser(|req| {
        let expr = req["params"]["expression"].as_str().unwrap_or("");
        let value = if expr.contains("var look") { json!("ours,ours") } else { json!(true) };
        Reply::Result(json!({ "result": { "value": value } }))
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    let user = "b09_user";
    let pass = "p\"a\\ss');alert(1)//\n";
    assert!(cdp.fill_login(user, pass).await.unwrap(), "the button was pressed");

    let evals: Vec<Value> = fake.sent().into_iter().filter(|f| f["method"] == "Runtime.evaluate").collect();
    assert_eq!(evals.len(), 3, "look, look, press");
    let expr = evals[0]["params"]["expression"].as_str().unwrap();
    assert!(expr.contains(&serde_json::to_string(user).unwrap()));
    assert!(expr.contains(&serde_json::to_string(pass).unwrap()), "the password goes in as a JSON string literal");
    assert!(!expr.contains("p\"a\\ss')"), "the raw password must never be pasted into the script");
    for selector in ["#login-username", "#login-password"] {
        assert!(expr.contains(selector), "{selector}");
    }
    let press = evals[2]["params"]["expression"].as_str().unwrap();
    assert!(press.contains("#login-button") && press.contains("button[type=submit]"));
    assert!(!press.contains("b09_user"), "the press carries no credential");
}

/// Auditoria N2 (03/12/2026): fechada a janela (ou o Cancelar) durante o
/// preenchimento, o `fill_login` olhava 60 vezes (~18 s) antes de largar, e a
/// fila só via a janela fechada depois disso.
#[tokio::test]
async fn the_fill_gives_up_at_once_when_the_browser_goes_away() {
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Runtime.evaluate" => Reply::Close,
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    let started = std::time::Instant::now();
    assert!(cdp.fill_login("u", "p").await.is_err(), "the closed browser comes back as an error");
    assert!(started.elapsed() < std::time::Duration::from_secs(2), "took {:?}", started.elapsed());
}

#[tokio::test]
async fn waiting_for_the_form_stops_at_once_when_the_browser_goes_away() {
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Runtime.evaluate" => Reply::Close,
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    let started = std::time::Instant::now();
    assert!(!cdp.wait_for_selector("#login-username", 40).await);
    assert!(started.elapsed() < std::time::Duration::from_secs(2), "took {:?}", started.elapsed());
}

#[tokio::test]
async fn waiting_for_a_selector_polls_until_it_exists() {
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = calls.clone();
    let fake = fake_browser(move |req| {
        if req["method"] == "Runtime.evaluate" {
            let n = counter.fetch_add(1, Ordering::SeqCst);
            Reply::Result(json!({ "result": { "value": n >= 2 } }))
        } else {
            Reply::Result(json!({}))
        }
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    assert!(cdp.wait_for_selector("#login-username[data-b09=\"x\"]", 5).await);
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    let expr = fake.sent().into_iter().find(|f| f["method"] == "Runtime.evaluate").unwrap()["params"]["expression"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(expr.contains(&serde_json::to_string("#login-username[data-b09=\"x\"]").unwrap()));

    let never = fake_browser(|req| {
        if req["method"] == "Runtime.evaluate" {
            Reply::Result(json!({ "result": { "value": false } }))
        } else {
            Reply::Result(json!({}))
        }
    })
    .await;
    let mut cdp = CdpClient::connect(never.http_port).await.unwrap();
    assert!(!cdp.wait_for_selector("#missing", 2).await);
    assert_eq!(never.sent().iter().filter(|f| f["method"] == "Runtime.evaluate").count(), 2);
}

#[tokio::test]
async fn typing_focuses_the_field_then_inserts_text_like_a_keyboard() {
    let fake = fake_browser(|req| match req["method"].as_str().unwrap_or("") {
        "Runtime.evaluate" => {
            let found = req["params"]["expression"].as_str().unwrap_or("").contains("#present");
            Reply::Result(json!({ "result": { "value": found } }))
        }
        _ => Reply::Result(json!({})),
    })
    .await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();

    assert!(cdp.type_into("#present", "hello b09").await.unwrap());
    assert!(!cdp.type_into("#absent", "nope").await.unwrap());

    let sent = fake.sent();
    let inserts: Vec<&Value> = sent.iter().filter(|f| f["method"] == "Input.insertText").collect();
    assert_eq!(inserts.len(), 1, "a missing field gets no keystrokes");
    assert_eq!(inserts[0]["params"], json!({ "text": "hello b09" }));
}

#[tokio::test]
async fn stealth_hides_webdriver_on_every_new_document() {
    let fake = fake_browser(ok_all).await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    cdp.inject_stealth().await.unwrap();
    let sent = fake.sent();
    assert_eq!(fake.methods(), vec!["Network.enable", "Page.enable", "Page.addScriptToEvaluateOnNewDocument"]);
    assert!(sent[2]["params"]["source"].as_str().unwrap().contains("webdriver"));
}

#[tokio::test]
async fn watching_the_login_installs_the_hook_now_and_on_new_documents() {
    let fake = fake_browser(ok_all).await;
    let mut cdp = CdpClient::connect(fake.http_port).await.unwrap();
    cdp.watch_login_response().await.unwrap();
    let sent = fake.sent();
    assert_eq!(
        fake.methods(),
        vec!["Network.enable", "Page.enable", "Page.addScriptToEvaluateOnNewDocument", "Runtime.evaluate"]
    );
    assert_eq!(sent[2]["params"]["source"], LOGIN_USER_HOOK);
    assert_eq!(sent[3]["params"]["expression"], LOGIN_USER_HOOK);
}

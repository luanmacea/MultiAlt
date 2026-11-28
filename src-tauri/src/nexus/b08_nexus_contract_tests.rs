//! B08 contract: the Nexus WebSocket server as `Nexus.lua` and the Nexus page
//! see it (docs/gpl-rewrite/specs/B08-nexus-webapi.md, "Nexus").
//!
//! Black box: a real server on `127.0.0.1:<free port>` and real WebSocket
//! clients. Each test gets its own server (`contract_server`) with its own
//! `AccountControlData.json` in the temp folder — never the user's file — and
//! collects the events the app would forward to the page. Must keep passing
//! after the rewrite.

use crate::nexus::websocket::NexusServer;
use futures_util::{StreamExt, SinkExt};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

static COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_file(tag: &str) -> PathBuf {
    let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    std::env::temp_dir().join(format!("b08-nexus-{tag}-{nanos}-{n}.json"))
}

struct Nexus {
    server: &'static NexusServer,
    port: u16,
    events: Arc<Mutex<Vec<(String, Value)>>>,
    file: PathBuf,
}

impl Nexus {
    /// A server that is not started yet, reading `file` if it exists.
    fn idle_at(file: PathBuf) -> (&'static NexusServer, PathBuf) {
        (NexusServer::contract_server(file.clone()), file)
    }

    async fn start(tag: &str, accounts: &[&str]) -> Nexus {
        let (server, file) = Self::idle_at(temp_file(tag));
        for name in accounts {
            server.add_account(name).unwrap();
        }
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let port = server
            .start_for_contract(
                0,
                false,
                Arc::new(move |event: &str, payload: Value| {
                    sink.lock().unwrap().push((event.to_string(), payload));
                }),
            )
            .await
            .expect("server starts");
        Nexus { server, port, events, file }
    }

    fn url(&self, query: &str) -> String {
        format!("ws://127.0.0.1:{}/Nexus?{}", self.port, query)
    }

    async fn connect_with(&self, query: &str, origin: Option<&str>) -> Result<Ws, String> {
        let mut request = self.url(query).into_client_request().unwrap();
        if let Some(origin) = origin {
            request.headers_mut().insert("origin", origin.parse().unwrap());
        }
        match tokio::time::timeout(Duration::from_secs(5), tokio_tungstenite::connect_async(request)).await {
            Ok(Ok((ws, _))) => Ok(ws),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("timeout".into()),
        }
    }

    /// Connects like Nexus.lua and waits until the server has it Online.
    async fn join(&self, name: &str, job: &str) -> Ws {
        let ws = self
            .connect_with(&format!("name={name}&id=1&jobId={job}"), None)
            .await
            .expect("handshake");
        let server = self.server;
        let name = name.to_string();
        wait_for(|| account(server, &name)["status"] == json!("Online")).await;
        ws
    }

    fn events_named(&self, name: &str) -> Vec<Value> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter(|(e, _)| e == name)
            .map(|(_, p)| p.clone())
            .collect()
    }

    fn saved(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(&self.file).expect("file written")).unwrap()
    }
}

impl Drop for Nexus {
    fn drop(&mut self) {
        self.server.stop();
        let _ = std::fs::remove_file(&self.file);
    }
}

fn account(server: &NexusServer, name: &str) -> Value {
    serde_json::to_value(server.get_accounts())
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["username"] == json!(name))
        .cloned()
        .unwrap_or(Value::Null)
}

async fn wait_for(mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "condition not reached in 5 s");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Next text frame, or `None` if nothing arrives in `ms` (or the socket ends).
async fn recv(ws: &mut Ws, ms: u64) -> Option<String> {
    let deadline = Instant::now() + Duration::from_millis(ms);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, ws.next()).await {
            Ok(Some(Ok(Message::Text(text)))) => return Some(text.to_string()),
            Ok(Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_)))) => continue,
            _ => return None,
        }
    }
}

/// The server ended the socket (close frame, reset or EOF) within 3 s.
async fn closed_by_server(ws: &mut Ws) -> bool {
    match tokio::time::timeout(Duration::from_secs(3), ws.next()).await {
        Ok(None) | Ok(Some(Err(_))) | Ok(Some(Ok(Message::Close(_)))) => true,
        _ => false,
    }
}

async fn send(ws: &mut Ws, value: Value) {
    ws.send(Message::Text(value.to_string().into())).await.unwrap();
}

async fn ping(ws: &mut Ws) {
    send(ws, json!({ "Name": "ping" })).await;
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

#[tokio::test]
async fn status_reports_running_port_and_connections() {
    let nexus = Nexus::start("status", &["alice"]).await;
    assert!(nexus.server.is_running());
    assert_eq!(
        serde_json::to_value(nexus.server.get_status()).unwrap(),
        json!({ "running": true, "port": nexus.port, "connected_count": 0 })
    );
    let _ws = nexus.join("alice", "job-1").await;
    assert_eq!(nexus.server.get_status().connected_count, 1);

    nexus.server.stop();
    assert_eq!(
        serde_json::to_value(nexus.server.get_status()).unwrap(),
        json!({ "running": false, "port": null, "connected_count": 0 })
    );
}

#[tokio::test]
async fn starting_twice_is_an_error_and_a_busy_port_is_reported() {
    let nexus = Nexus::start("twice", &[]).await;
    let again = nexus
        .server
        .start_for_contract(0, false, Arc::new(|_: &str, _: Value| {}))
        .await;
    assert_eq!(again, Err("Nexus server is already running".to_string()));

    let busy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let busy_port = busy.local_addr().unwrap().port();
    let (other, file) = Nexus::idle_at(temp_file("busy"));
    let err = other
        .start_for_contract(busy_port, false, Arc::new(|_: &str, _: Value| {}))
        .await
        .unwrap_err();
    assert!(err.starts_with(&format!("Failed to bind port {busy_port}")), "{err}");
    assert!(!other.is_running());
    let _ = std::fs::remove_file(file);
}

#[tokio::test]
async fn stop_drops_every_client_and_marks_everyone_offline() {
    let nexus = Nexus::start("stop", &["alice", "bob"]).await;
    let mut a = nexus.join("alice", "j").await;
    let mut b = nexus.join("bob", "j").await;
    nexus.server.stop();
    assert!(closed_by_server(&mut a).await);
    assert!(closed_by_server(&mut b).await);
    for name in ["alice", "bob"] {
        assert_eq!(account(nexus.server, name)["status"], json!("Offline"));
    }
    assert!(!nexus.server.is_running());

    // It can be started again.
    let port = nexus
        .server
        .start_for_contract(0, false, Arc::new(|_: &str, _: Value| {}))
        .await
        .unwrap();
    assert!(port > 0);
}

// ---------------------------------------------------------------------------
// Handshake
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_listed_account_connects_and_goes_online() {
    let nexus = Nexus::start("join", &["alice"]).await;
    assert_eq!(account(nexus.server, "alice")["status"], json!("Offline"));
    let _ws = nexus.join("alice", "abc-123").await;
    let view = account(nexus.server, "alice");
    assert_eq!(view["status"], json!("Online"));
    assert_eq!(view["in_game_job_id"], json!("abc-123"));
    assert_eq!(nexus.events_named("nexus-account-connected"), vec![json!({ "username": "alice" })]);
}

#[tokio::test]
async fn a_missing_job_id_is_recorded_as_unknown() {
    let nexus = Nexus::start("nojob", &["alice"]).await;
    let _ws = nexus.connect_with("name=alice&id=42", None).await.unwrap();
    wait_for(|| account(nexus.server, "alice")["status"] == json!("Online")).await;
    assert_eq!(account(nexus.server, "alice")["in_game_job_id"], json!("UNKNOWN"));
}

#[tokio::test]
async fn unknown_or_malformed_clients_are_dropped_without_a_word() {
    let nexus = Nexus::start("reject", &["alice"]).await;
    for query in [
        "name=stranger&id=1&jobId=j",
        "name=ALICE&id=1&jobId=j",
        "id=1&jobId=j",
        "name=&id=1",
        "name=alice&jobId=j",
        "name=alice&id=&jobId=j",
        "name=alice&id=12ab&jobId=j",
    ] {
        let mut ws = nexus.connect_with(query, None).await.expect("the upgrade itself succeeds");
        assert!(closed_by_server(&mut ws).await, "{query} must be closed");
    }
    assert_eq!(account(nexus.server, "alice")["status"], json!("Offline"));
    assert_eq!(nexus.server.get_status().connected_count, 0);
    assert!(nexus.events_named("nexus-account-connected").is_empty());
}

#[tokio::test]
async fn web_pages_are_refused_but_executors_get_in() {
    let nexus = Nexus::start("origin", &["alice"]).await;
    for origin in ["https://evil.example", "http://example.com:5242", "https://localhost.evil.example"] {
        let err = nexus
            .connect_with("name=alice&id=1&jobId=j", Some(origin))
            .await
            .expect_err(origin);
        assert!(err.contains("403"), "{origin}: {err}");
    }
    assert_eq!(account(nexus.server, "alice")["status"], json!("Offline"));
    let logs = nexus.events_named("nexus-log");
    assert!(
        logs.contains(&json!({ "message": "Refused a connection from a web page (Origin: https://evil.example)" })),
        "{logs:?}"
    );

    for origin in [None, Some("null"), Some("roblox-player"), Some("http://localhost:3000"), Some("http://127.0.0.1"), Some("https://[::1]:8080")] {
        let mut ws = nexus
            .connect_with("name=alice&id=1&jobId=j", origin)
            .await
            .unwrap_or_else(|e| panic!("{origin:?}: {e}"));
        wait_for(|| account(nexus.server, "alice")["status"] == json!("Online")).await;
        ws.close(None).await.ok();
        wait_for(|| account(nexus.server, "alice")["status"] == json!("Offline")).await;
    }
}

#[tokio::test]
async fn a_locked_pro_build_refuses_the_handshake_and_ignores_messages() {
    if !crate::license::PRO_BUILD {
        return;
    }
    let nexus = Nexus::start("locked", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;

    crate::license::gate::set_test_gate(Some(false));
    send(&mut ws, json!({ "Name": "Log", "Payload": { "Content": "while locked" } })).await;
    let refused = nexus.connect_with("name=alice&id=1&jobId=j", None).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    crate::license::gate::set_test_gate(None);

    let err = refused.expect_err("locked handshake");
    assert!(err.contains("403"), "{err}");
    assert!(nexus.server.get_log().is_empty());
    send(&mut ws, json!({ "Name": "Log", "Payload": { "Content": "unlocked" } })).await;
    wait_for(|| nexus.server.get_log() == vec!["unlocked".to_string()]).await;
}

#[tokio::test]
async fn disconnecting_marks_the_account_offline() {
    let nexus = Nexus::start("leave", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    ws.close(None).await.unwrap();
    wait_for(|| account(nexus.server, "alice")["status"] == json!("Offline")).await;
    wait_for(|| !nexus.events_named("nexus-account-disconnected").is_empty()).await;
    assert_eq!(nexus.events_named("nexus-account-disconnected"), vec![json!({ "username": "alice" })]);
    assert_eq!(nexus.server.get_status().connected_count, 0);
}

#[tokio::test]
async fn a_rejoin_replaces_the_old_socket_and_the_old_one_closing_changes_nothing() {
    let nexus = Nexus::start("rejoin", &["alice"]).await;
    let mut old = nexus.join("alice", "job-old").await;
    let mut new = nexus.connect_with("name=alice&id=1&jobId=job-new", None).await.unwrap();
    wait_for(|| account(nexus.server, "alice")["in_game_job_id"] == json!("job-new")).await;
    assert_eq!(nexus.server.get_status().connected_count, 1);

    old.close(None).await.unwrap();
    // tempo para o servidor notar o socket antigo fechando
    let settle = Duration::from_millis(300);
    tokio::time::sleep(settle).await;
    assert_eq!(account(nexus.server, "alice")["status"], json!("Online"));
    assert!(nexus.events_named("nexus-account-disconnected").is_empty());

    // Commands now reach the new socket.
    ping(&mut new).await;
    nexus.server.send_to_all("hello");
    assert_eq!(recv(&mut new, 2000).await.as_deref(), Some("hello"));
}

// ---------------------------------------------------------------------------
// Client -> server messages
// ---------------------------------------------------------------------------

#[tokio::test]
async fn auto_execute_waits_for_the_first_ping_and_is_sent_once() {
    let nexus = Nexus::start("autoexec", &["alice"]).await;
    let mut view = nexus.server.get_accounts().remove(0);
    view.auto_execute = "print('hi')".into();
    nexus.server.update_account(view);

    let mut ws = nexus.join("alice", "j").await;
    assert_eq!(recv(&mut ws, 400).await, None, "nothing before the first ping");
    ping(&mut ws).await;
    assert_eq!(recv(&mut ws, 3000).await.as_deref(), Some("execute print('hi')"));
    ping(&mut ws).await;
    assert_eq!(recv(&mut ws, 400).await, None, "sent once per connection");
}

#[tokio::test]
async fn no_auto_execute_means_nothing_is_sent() {
    let nexus = Nexus::start("noautoexec", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    ping(&mut ws).await;
    assert_eq!(recv(&mut ws, 500).await, None);
}

#[tokio::test]
async fn log_messages_reach_the_log_and_the_page() {
    let nexus = Nexus::start("log", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    send(&mut ws, json!({ "Name": "Log", "Payload": { "Content": "first line" } })).await;
    send(&mut ws, json!({ "Name": "Log", "Payload": {} })).await;
    send(&mut ws, json!({ "Name": "Log", "Payload": { "Content": "second" } })).await;
    wait_for(|| nexus.server.get_log().len() == 2).await;
    assert_eq!(nexus.server.get_log(), vec!["first line".to_string(), "second".to_string()]);
    assert_eq!(
        nexus.events_named("nexus-log"),
        vec![json!({ "message": "first line" }), json!({ "message": "second" })]
    );
    nexus.server.clear_log();
    assert!(nexus.server.get_log().is_empty());
}

#[tokio::test]
async fn per_account_settings_sent_by_the_client_are_saved() {
    let nexus = Nexus::start("settings", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    send(&mut ws, json!({ "Name": "SetRelaunch", "Payload": { "Seconds": "12.5" } })).await;
    send(&mut ws, json!({ "Name": "SetAutoRelaunch", "Payload": { "Content": "true" } })).await;
    send(&mut ws, json!({ "Name": "SetPlaceId", "Payload": { "Content": "606849621" } })).await;
    send(&mut ws, json!({ "Name": "SetJobId", "Payload": { "Content": "job-xyz" } })).await;
    wait_for(|| account(nexus.server, "alice")["job_id"] == json!("job-xyz")).await;

    let view = account(nexus.server, "alice");
    assert_eq!(view["relaunch_delay"], json!(12.5));
    assert_eq!(view["auto_relaunch"], json!(true));
    assert_eq!(view["place_id"], json!(606849621));
    let saved = &nexus.saved()[0];
    assert_eq!(saved["RelaunchDelay"], json!(12.5));
    assert_eq!(saved["AutoRelaunch"], json!(true));
    assert_eq!(saved["PlaceId"], json!(606849621));
    assert_eq!(saved["JobId"], json!("job-xyz"));

    // Values that do not parse are ignored.
    send(&mut ws, json!({ "Name": "SetRelaunch", "Payload": { "Seconds": "soon" } })).await;
    send(&mut ws, json!({ "Name": "SetAutoRelaunch", "Payload": { "Content": "yes" } })).await;
    send(&mut ws, json!({ "Name": "SetPlaceId", "Payload": { "Content": "abc" } })).await;
    send(&mut ws, json!({ "Name": "SetJobId", "Payload": { "Content": "job-2" } })).await;
    wait_for(|| account(nexus.server, "alice")["job_id"] == json!("job-2")).await;
    let view = account(nexus.server, "alice");
    assert_eq!(view["relaunch_delay"], json!(12.5));
    assert_eq!(view["auto_relaunch"], json!(true));
    assert_eq!(view["place_id"], json!(606849621));
}

/// Decision D2 (15/11/2026): `Nexus:SetPlaceId(123)` and `Nexus:SetRelaunch(30)`
/// send JSON numbers; the server takes numbers and booleans as their text.
#[tokio::test]
async fn numeric_payload_values_are_taken_as_text() {
    let nexus = Nexus::start("numbers", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    send(&mut ws, json!({ "Name": "SetPlaceId", "Payload": { "Content": 606849621 } })).await;
    send(&mut ws, json!({ "Name": "SetRelaunch", "Payload": { "Seconds": 30 } })).await;
    send(&mut ws, json!({ "Name": "CreateNumeric", "Payload": { "Name": "N", "Content": 5, "DecimalPlaces": 2, "Increment": 0.5 } })).await;
    send(&mut ws, json!({ "Name": "SetJobId", "Payload": { "Content": "after-numbers" } })).await;
    wait_for(|| account(nexus.server, "alice")["job_id"] == json!("after-numbers")).await;

    let view = account(nexus.server, "alice");
    assert_eq!(view["place_id"], json!(606849621));
    assert_eq!(view["relaunch_delay"], json!(30.0));
    let elements = serde_json::to_value(nexus.server.get_elements()).unwrap();
    assert_eq!(elements[0]["content"], json!("5"));
    assert_eq!(elements[0]["decimal_places"], json!(2));
    assert_eq!(elements[0]["increment"], json!("0.5"));
}

#[tokio::test]
async fn echo_goes_to_every_connected_client() {
    let nexus = Nexus::start("echo", &["alice", "bob"]).await;
    let mut a = nexus.join("alice", "j").await;
    let mut b = nexus.join("bob", "j").await;
    send(&mut a, json!({ "Name": "Echo", "Payload": { "Content": "hey all" } })).await;
    assert_eq!(recv(&mut a, 2000).await.as_deref(), Some("hey all"));
    assert_eq!(recv(&mut b, 2000).await.as_deref(), Some("hey all"));
}

// A-02 (auditoria 19/11/2026): o Nexus.lua de quem recebe roda como comando o
// texto cuja primeira palavra é um comando dele (`execute` → `loadstring`).
// O Echo não pode virar um jeito de um cliente rodar Lua em todas as contas.
#[tokio::test]
async fn echo_never_relays_text_the_receiving_nexus_lua_would_run_as_a_command() {
    let nexus = Nexus::start("echo-command", &["alice", "bob"]).await;
    let mut a = nexus.join("alice", "j").await;
    let mut b = nexus.join("bob", "j").await;
    for refused in [
        "execute print(1)",
        "EXECUTE print(1)",
        "execute",
        "teleport 1 abc",
        "rejoin now",
        "rejoin",
        "mute",
        "unmute x",
        "performance on",
        "ButtonClicked:Go",
    ] {
        send(&mut a, json!({ "Name": "Echo", "Payload": { "Content": refused } })).await;
    }
    // Texto comum continua indo; como chega depois, prova que os de cima
    // não foram repassados (a ordem do socket é preservada).
    send(&mut a, json!({ "Name": "Echo", "Payload": { "Content": "executed fine" } })).await;
    assert_eq!(recv(&mut b, 2000).await.as_deref(), Some("executed fine"));
    assert_eq!(recv(&mut a, 2000).await.as_deref(), Some("executed fine"));
}

#[tokio::test]
async fn custom_elements_are_created_once_and_read_back_with_get_text() {
    let nexus = Nexus::start("elements", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    send(&mut ws, json!({ "Name": "CreateButton", "Payload": { "Name": "Go", "Content": "Go!", "Size": "100, 20", "Margin": "1,2,3,4" } })).await;
    send(&mut ws, json!({ "Name": "CreateButton", "Payload": { "Name": "Go", "Content": "again" } })).await;
    send(&mut ws, json!({ "Name": "NewLine" })).await;
    send(&mut ws, json!({ "Name": "CreateTextBox", "Payload": { "Name": "Box", "Content": "start", "Size": "1,2,3" } })).await;
    send(&mut ws, json!({ "Name": "CreateNumeric", "Payload": { "Name": "Num", "Content": "5", "DecimalPlaces": "2", "Increment": "0.5" } })).await;
    send(&mut ws, json!({ "Name": "CreateLabel", "Payload": { "Content": "no name" } })).await;
    send(&mut ws, json!({ "Name": "CreateLabel", "Payload": { "Name": "Lbl" } })).await;
    wait_for(|| nexus.server.get_elements().len() == 5).await;

    assert_eq!(
        serde_json::to_value(nexus.server.get_elements()).unwrap(),
        json!([
            { "name": "Go", "element_type": "Button", "content": "Go!", "size": [100, 20], "margin": [1, 2, 3, 4],
              "decimal_places": null, "increment": null, "value": "Go!", "is_newline": false },
            { "name": "__newline_1", "element_type": "NewLine", "content": "", "size": null, "margin": null,
              "decimal_places": null, "increment": null, "value": "", "is_newline": true },
            { "name": "Box", "element_type": "TextBox", "content": "start", "size": null, "margin": null,
              "decimal_places": null, "increment": null, "value": "start", "is_newline": false },
            { "name": "Num", "element_type": "Numeric", "content": "5", "size": null, "margin": null,
              "decimal_places": 2, "increment": "0.5", "value": "5", "is_newline": false },
            { "name": "Lbl", "element_type": "Label", "content": "", "size": null, "margin": null,
              "decimal_places": null, "increment": null, "value": "", "is_newline": false }
        ])
    );
    assert_eq!(
        nexus.events_named("nexus-element-created"),
        vec![
            json!({ "name": "Go", "elementType": "Button", "content": "Go!" }),
            json!({ "name": "Box", "elementType": "TextBox", "content": "start" }),
            json!({ "name": "Num", "elementType": "Numeric", "content": "5" }),
            json!({ "name": "Lbl", "elementType": "Label", "content": "" }),
        ]
    );
    assert_eq!(nexus.events_named("nexus-element-newline"), vec![json!({})]);

    send(&mut ws, json!({ "Name": "GetText", "Payload": { "Name": "Box" } })).await;
    assert_eq!(recv(&mut ws, 2000).await.as_deref(), Some("ElementText:start"));
    nexus.server.set_element_value("Box", "typed by the user");
    send(&mut ws, json!({ "Name": "GetText", "Payload": { "Name": "Box" } })).await;
    assert_eq!(recv(&mut ws, 2000).await.as_deref(), Some("ElementText:typed by the user"));
    send(&mut ws, json!({ "Name": "GetText", "Payload": { "Name": "Nope" } })).await;
    assert_eq!(recv(&mut ws, 2000).await.as_deref(), Some("ElementText:"));
    // Setting an element that does not exist does nothing.
    nexus.server.set_element_value("Nope", "x");
    assert_eq!(nexus.server.get_elements().len(), 5);
}

#[tokio::test]
async fn elements_outlive_the_client_that_created_them() {
    let nexus = Nexus::start("elements-stay", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    send(&mut ws, json!({ "Name": "CreateButton", "Payload": { "Name": "Keep", "Content": "K" } })).await;
    wait_for(|| nexus.server.get_elements().len() == 1).await;
    ws.close(None).await.unwrap();
    wait_for(|| account(nexus.server, "alice")["status"] == json!("Offline")).await;
    assert_eq!(nexus.server.get_elements().len(), 1);
}

#[tokio::test]
async fn garbage_and_unknown_messages_are_ignored_and_the_socket_stays_open() {
    let nexus = Nexus::start("garbage", &["alice"]).await;
    let mut ws = nexus.join("alice", "j").await;
    ws.send(Message::Text("not json".into())).await.unwrap();
    ws.send(Message::Text("".into())).await.unwrap();
    send(&mut ws, json!({ "Name": "NoSuchCommand", "Payload": { "Content": "x" } })).await;
    send(&mut ws, json!({ "Payload": { "Content": "x" } })).await;
    ws.send(Message::Binary(vec![1, 2, 3].into())).await.unwrap();
    send(&mut ws, json!({ "Name": "Log", "Payload": { "Content": "still here" } })).await;
    wait_for(|| nexus.server.get_log() == vec!["still here".to_string()]).await;
    assert_eq!(account(nexus.server, "alice")["status"], json!("Online"));
}

// ---------------------------------------------------------------------------
// Server -> client commands
// ---------------------------------------------------------------------------

#[tokio::test]
async fn commands_go_only_to_ticked_accounts_that_are_online() {
    let nexus = Nexus::start("commands", &["alice", "bob", "carol"]).await;
    for name in ["alice", "carol"] {
        let mut view = nexus.server.get_accounts().into_iter().find(|a| a.username == name).unwrap();
        view.is_checked = true;
        nexus.server.update_account(view);
    }
    let mut alice = nexus.join("alice", "j").await;
    let mut bob = nexus.join("bob", "j").await;

    nexus.server.send_command("teleport 1818 some-job");
    assert_eq!(recv(&mut alice, 2000).await.as_deref(), Some("teleport 1818 some-job"));
    assert_eq!(recv(&mut bob, 400).await, None);

    nexus.server.send_to_all("ButtonClicked:Go");
    assert_eq!(recv(&mut alice, 2000).await.as_deref(), Some("ButtonClicked:Go"));
    assert_eq!(recv(&mut bob, 2000).await.as_deref(), Some("ButtonClicked:Go"));
}

// ---------------------------------------------------------------------------
// The control list and AccountControlData.json
// ---------------------------------------------------------------------------

#[tokio::test]
async fn the_control_list_is_saved_in_the_documented_format() {
    let nexus = Nexus::start("file", &["alice"]).await;
    assert_eq!(
        nexus.server.add_account("alice"),
        Err("alice is already in the control list".to_string())
    );
    nexus.server.add_account("Alice").expect("names are case-sensitive");
    nexus.server.add_account("bob").unwrap();

    let text = std::fs::read_to_string(&nexus.file).unwrap();
    assert!(text.contains("\n  "), "pretty-printed");
    assert_eq!(
        nexus.saved(),
        json!([
            { "Username": "alice", "AutoExecute": "", "PlaceId": 0, "JobId": "", "RelaunchDelay": 30.0, "AutoRelaunch": false, "IsChecked": false },
            { "Username": "Alice", "AutoExecute": "", "PlaceId": 0, "JobId": "", "RelaunchDelay": 30.0, "AutoRelaunch": false, "IsChecked": false },
            { "Username": "bob", "AutoExecute": "", "PlaceId": 0, "JobId": "", "RelaunchDelay": 30.0, "AutoRelaunch": false, "IsChecked": false }
        ])
    );
    assert_eq!(
        account(nexus.server, "bob"),
        json!({ "username": "bob", "auto_execute": "", "place_id": 0, "job_id": "", "relaunch_delay": 30.0,
                "auto_relaunch": false, "is_checked": false, "status": "Offline", "in_game_job_id": "" })
    );

    nexus.server.remove_accounts(&["alice".to_string(), "bob".to_string(), "ghost".to_string()]);
    let names: Vec<_> = nexus.server.get_accounts().into_iter().map(|a| a.username).collect();
    assert_eq!(names, vec!["Alice".to_string()]);
    assert_eq!(nexus.saved().as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn update_changes_only_the_editable_fields_of_a_known_account() {
    let nexus = Nexus::start("update", &["alice"]).await;
    let _ws = nexus.join("alice", "live-job").await;
    let mut view = nexus.server.get_accounts().remove(0);
    view.auto_execute = "x()".into();
    view.place_id = 99;
    view.job_id = "j9".into();
    view.relaunch_delay = 7.0;
    view.auto_relaunch = true;
    view.is_checked = true;
    view.status = "Offline".into();
    view.in_game_job_id = "forged".into();
    nexus.server.update_account(view.clone());

    let now = account(nexus.server, "alice");
    assert_eq!(now["auto_execute"], json!("x()"));
    assert_eq!(now["place_id"], json!(99));
    assert_eq!(now["job_id"], json!("j9"));
    assert_eq!(now["relaunch_delay"], json!(7.0));
    assert_eq!(now["auto_relaunch"], json!(true));
    assert_eq!(now["is_checked"], json!(true));
    assert_eq!(now["status"], json!("Online"));
    assert_eq!(now["in_game_job_id"], json!("live-job"));
    assert_eq!(nexus.saved()[0]["IsChecked"], json!(true));

    view.username = "ghost".into();
    nexus.server.update_account(view);
    assert_eq!(nexus.server.get_accounts().len(), 1);
}

#[test]
fn an_existing_file_loads_with_defaults_for_missing_fields() {
    let file = temp_file("load");
    std::fs::write(
        &file,
        r#"[{"Username":"old_alt"},{"Username":"full","AutoExecute":"a","PlaceId":5,"JobId":"j","RelaunchDelay":2.5,"AutoRelaunch":true,"IsChecked":true,"Extra":1}]"#,
    )
    .unwrap();
    let (server, file) = Nexus::idle_at(file);
    assert_eq!(
        serde_json::to_value(server.get_accounts()).unwrap(),
        json!([
            { "username": "old_alt", "auto_execute": "", "place_id": 0, "job_id": "", "relaunch_delay": 30.0,
              "auto_relaunch": false, "is_checked": false, "status": "Offline", "in_game_job_id": "" },
            { "username": "full", "auto_execute": "a", "place_id": 5, "job_id": "j", "relaunch_delay": 2.5,
              "auto_relaunch": true, "is_checked": true, "status": "Offline", "in_game_job_id": "" }
        ])
    );
    assert!(!server.is_running());
    assert!(server.get_log().is_empty());
    assert!(server.get_elements().is_empty());
    let _ = std::fs::remove_file(file);
}

#[test]
fn a_missing_or_unreadable_file_starts_an_empty_list() {
    let (server, _) = Nexus::idle_at(temp_file("missing"));
    assert!(server.get_accounts().is_empty());

    let file = temp_file("broken");
    std::fs::write(&file, "{ not json").unwrap();
    let (server, file) = Nexus::idle_at(file);
    assert!(server.get_accounts().is_empty());
    // Reading alone never rewrites the user's file.
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "{ not json");
    let _ = std::fs::remove_file(file);
}

// ---------------------------------------------------------------------------
// Nexus.lua as shipped inside the binary: the protocol strings it must speak
// ---------------------------------------------------------------------------

#[test]
fn the_embedded_nexus_lua_speaks_the_protocol() {
    let lua = crate::nexus_lua_asset();
    for needle in [
        // Connection URL and default host.
        "/Nexus?name=",
        "&id=",
        "&jobId=",
        "localhost:5242",
        // Client -> server envelope and message names.
        "Name",
        "Payload",
        "'ping'",
        "Log",
        "Echo",
        "SetAutoRelaunch",
        "SetPlaceId",
        "SetJobId",
        "SetRelaunch",
        "GetText",
        "CreateButton",
        "CreateTextBox",
        "CreateNumeric",
        "CreateLabel",
        "NewLine",
        // Server -> client prefixes and default commands.
        "ButtonClicked:",
        "ElementText:",
        "execute",
        "teleport",
        "rejoin",
        "mute",
        "unmute",
        "performance",
        // Globals other scripts rely on.
        "Nexus_Version",
        "NoShutdown",
        "getgenv",
    ] {
        assert!(lua.contains(needle), "Nexus.lua must contain {needle:?}");
    }
}

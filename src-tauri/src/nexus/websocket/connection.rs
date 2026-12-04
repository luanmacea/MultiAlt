//! One client socket: the HTTP upgrade (with the refusals that happen before
//! it), the checks after it, the session loop and the client's messages.

use super::server_impl::{shown_executor, NexusServer, Outgoing, ReadyFlag, RefusalReason};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

const LOCKED: &str = "MultiAlt PRO needs a valid key on this PC";
const FROM_WEB_PAGE: &str = "Connections from web pages are not allowed";
const WRONG_PASSWORD: &str = "Wrong Nexus password";
/// What a refused script is told before the socket closes (`refused <text>`; the shipped Nexus.lua prints it and
/// waits before trying again, an older one ignores it). Never echoes what the client sent.
const NOT_LISTED_TEXT: &str =
    "This account is not on the Nexus list in MultiAlt. Add it on the Nexus page (Setup, Choose the accounts).";
const NO_IDENTITY_TEXT: &str =
    "Nexus.lua did not send the account name and user id. Save Nexus.lua again from MultiAlt.";
/// The largest message a client may send that the app reads (ideia 71, 02/12/2026). Bigger ones are skipped with a
/// line in the Output; the connection stays.
pub(super) const MAX_CLIENT_MESSAGE: usize = 64 * 1024;
/// The largest message the WebSocket accepts at all (tungstenite's default was 64 MiB). Past it the socket closes.
pub(super) const MAX_WIRE_MESSAGE: usize = 1024 * 1024;

fn socket_config() -> tokio_tungstenite::tungstenite::protocol::WebSocketConfig {
    tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(MAX_WIRE_MESSAGE))
        .max_frame_size(Some(MAX_WIRE_MESSAGE))
}

/// How long the refusal message and the close frame may take before the socket is simply dropped.
const REFUSAL_SEND_WINDOW: Duration = Duration::from_secs(2);
/// How long a client has to send its first `ping` before Auto Execute gives up.
const AUTO_EXECUTE_WINDOW: Duration = Duration::from_secs(60);

fn refusal(text: &str) -> ErrorResponse {
    let mut response = ErrorResponse::new(Some(text.to_string()));
    *response.status_mut() = StatusCode::FORBIDDEN;
    response
}

/// An `Origin` that a browser page would send: http(s) from a host other than
/// this PC. Executors send none, `null` or their own scheme.
pub(super) fn is_web_page_origin(origin: &str) -> bool {
    let origin = origin.trim().to_ascii_lowercase();
    let rest = match origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")) {
        Some(rest) => rest,
        None => return false,
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let host = match authority.strip_prefix('[') {
        Some(bracketed) => bracketed.split(']').next().unwrap_or(""),
        None => authority.split(':').next().unwrap_or(""),
    };
    !matches!(host, "localhost" | "127.0.0.1" | "::1")
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// `%xx` decoding (a stray `%` stays as it is).
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                out.push(hi * 16 + lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `name=a&id=1`: pairs without `=` are skipped, the value is everything after
/// the first `=`, and a repeated key keeps the last value.
pub(super) fn parse_query(query: &str) -> HashMap<String, String> {
    let mut pairs = HashMap::new();
    for part in query.split('&') {
        if let Some((key, value)) = part.split_once('=') {
            pairs.insert(percent_decode(key), percent_decode(value));
        }
    }
    pairs
}

/// The `Payload` object as text values. Numbers and booleans are written out
/// (`Nexus:SetPlaceId(123)` sends a number); anything else is left out.
fn payload_text(payload: Option<&Value>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(Value::Object(map)) = payload {
        for (key, value) in map {
            let text = match value {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            out.insert(key.clone(), text);
        }
    }
    out
}

fn parse_place_id(text: &str) -> Option<i64> {
    let text = text.trim();
    if let Ok(id) = text.parse::<i64>() {
        return Some(id);
    }
    // `123.0` (a number that went through a float) is still a whole id.
    let value: f64 = text.parse().ok()?;
    (value.is_finite() && value.fract() == 0.0 && value.abs() < 9.0e15).then_some(value as i64)
}

/// The handshake password (auditoria A-02): with none set (`expected` empty)
/// everyone gets in as before; with one set, the client has to send exactly
/// it (`password=` in the query), compared in constant time.
fn password_accepted(expected: &str, sent: Option<&str>) -> bool {
    expected.is_empty() || sent.is_some_and(|sent| crate::api::secret::password_matches(expected, sent))
}

pub(super) async fn serve(server: &'static NexusServer, stream: TcpStream, mut stop: watch::Receiver<bool>) {
    let mut query: Option<String> = None;
    let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        if !crate::license::gate::app_unlocked() {
            return Err(refusal(LOCKED));
        }
        if let Some(origin) = request.headers().get("origin") {
            let origin = String::from_utf8_lossy(origin.as_bytes()).into_owned();
            if is_web_page_origin(&origin) {
                server.emit(
                    "nexus-log",
                    serde_json::json!({ "message": format!("Refused a connection from a web page (Origin: {origin})") }),
                );
                return Err(refusal(FROM_WEB_PAGE));
            }
        }
        let raw_query = request.uri().query().unwrap_or("").to_string();
        let mut sent_query = parse_query(&raw_query);
        let sent = sent_query.remove("password");
        if !password_accepted(&server.expected_password(), sent.as_deref()) {
            // In the log (it stays after a reload of the page) and in the Setup diagnosis; once a minute per name.
            server.note_refused(sent_query.get("name").map(String::as_str).unwrap_or(""), RefusalReason::WrongPassword);
            return Err(refusal(WRONG_PASSWORD));
        }
        query = Some(raw_query);
        Ok(response)
    };
    let ws = match tokio_tungstenite::accept_hdr_async_with_config(stream, check, Some(socket_config())).await {
        Ok(ws) => ws,
        Err(_) => return,
    };

    // After the upgrade, a client that does not identify itself as a listed
    // account is told why and closed (until 02/12/2026 it was dropped without a
    // word, and "Nexus does not connect" had no explanation anywhere). The name
    // is compared ignoring case, like Roblox does; the session uses the listed
    // spelling.
    let params = parse_query(query.as_deref().unwrap_or(""));
    // "Test connection" of the Setup (ideia 76): it got past the password check; answer and close, nothing else.
    if params.get("probe").is_some_and(|v| v == "1") {
        answer_probe(ws).await;
        return;
    }
    let sent_name = params.get("name").map(|n| n.trim().to_string()).unwrap_or_default();
    let has_id = params.get("id").and_then(|id| id.parse::<i64>().ok()).is_some();
    let listed = if sent_name.is_empty() || !has_id { None } else { server.listed_name(&sent_name) };
    let Some(name) = listed else {
        let (reason, text) = if sent_name.is_empty() || !has_id {
            (RefusalReason::NoIdentity, NO_IDENTITY_TEXT)
        } else {
            (RefusalReason::NotListed, NOT_LISTED_TEXT)
        };
        server.note_refused(&sent_name, reason);
        refuse_after_upgrade(ws, text).await;
        return;
    };
    let job_id = params.get("jobId").cloned().unwrap_or_else(|| "UNKNOWN".to_string());

    let (outbox, mut inbox) = mpsc::channel::<Outgoing>(super::server_impl::OUTBOX_CAPACITY);
    let ready: ReadyFlag = Arc::new(AtomicBool::new(false));
    let auto_executes = server.auto_executes_of(&name);
    let executor = params.get("executor").and_then(|e| shown_executor(e));
    let id = server.register(&name, &job_id, outbox.clone(), executor);
    if !auto_executes.is_empty() {
        tokio::spawn(run_auto_execute(outbox, ready.clone(), auto_executes));
    } else {
        drop(outbox);
    }

    let (mut sink, mut stream) = ws.split();
    let mut inbox_open = true;
    let mut too_big_logged: Option<Instant> = None;
    loop {
        tokio::select! {
            incoming = stream.next() => match incoming {
                Some(Ok(Message::Text(text))) if text.len() > MAX_CLIENT_MESSAGE => {
                    if too_big_logged.is_none_or(|at| at.elapsed() >= Duration::from_secs(60)) {
                        too_big_logged = Some(Instant::now());
                        server.append_log(&format!(
                            "Ignored a message from {name}: {} KB, more than the {} KB limit.",
                            text.len().div_ceil(1024),
                            MAX_CLIENT_MESSAGE / 1024
                        ));
                    }
                }
                Some(Ok(Message::Text(text))) => {
                    if let Some(reply) = handle_message(server, &name, &ready, text.as_str()) {
                        if sink.send(Message::Text(reply.into())).await.is_err() {
                            break;
                        }
                    }
                }
                Some(Err(tokio_tungstenite::tungstenite::Error::Capacity(_))) => {
                    server.append_log(&format!(
                        "Closed {name}: it sent a message over {} KB.",
                        MAX_WIRE_MESSAGE / 1024
                    ));
                    break;
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            outgoing = inbox.recv(), if inbox_open => match outgoing {
                Some(Outgoing::Text(text)) => {
                    if sink.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                Some(Outgoing::Close) => {
                    let _ = sink.send(Message::Close(None)).await;
                    break;
                }
                // Replaced by a newer socket of the same name: this one stays
                // open until the client closes it, but gets nothing more.
                None => inbox_open = false,
            },
            _ = stop.changed() => {
                let _ = sink.send(Message::Close(None)).await;
                break;
            }
        }
    }
    server.session_ended(&name, id);
}

/// Answers the app's own connection test with `ok` and closes.
async fn answer_probe(mut ws: tokio_tungstenite::WebSocketStream<TcpStream>) {
    let goodbye = async {
        ws.send(Message::Text("ok".into())).await?;
        ws.send(Message::Close(None)).await
    };
    let _ = tokio::time::timeout(REFUSAL_SEND_WINDOW, goodbye).await;
}

/// Tells the client why it is turned away (`refused <text>`), then closes with a policy close frame. A client that
/// stops reading only delays this by `REFUSAL_SEND_WINDOW`.
async fn refuse_after_upgrade(mut ws: tokio_tungstenite::WebSocketStream<TcpStream>, text: &str) {
    use tokio_tungstenite::tungstenite::protocol::frame::{coding::CloseCode, CloseFrame};
    let goodbye = async {
        ws.send(Message::Text(format!("refused {text}").into())).await?;
        ws.send(Message::Close(Some(CloseFrame { code: CloseCode::Policy, reason: "Not allowed by MultiAlt".into() })))
            .await
    };
    let _ = tokio::time::timeout(REFUSAL_SEND_WINDOW, goodbye).await;
}

/// Sends one `execute <script>` per script, in order, once, after the client's first `ping`.
async fn run_auto_execute(outbox: mpsc::Sender<Outgoing>, ready: ReadyFlag, scripts: Vec<String>) {
    let deadline = Instant::now() + AUTO_EXECUTE_WINDOW;
    loop {
        if outbox.is_closed() || Instant::now() >= deadline {
            return;
        }
        if ready.load(Ordering::SeqCst) {
            for script in scripts {
                if outbox.send(Outgoing::Text(format!("execute {script}"))).await.is_err() {
                    return;
                }
            }
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// One client message. Returns what goes back to this client only.
fn handle_message(server: &NexusServer, username: &str, ready: &ReadyFlag, text: &str) -> Option<String> {
    if !server.accepts_client_messages() {
        return None;
    }
    let message: Value = serde_json::from_str(text).ok()?;
    let command = message.get("Name")?.as_str()?;
    let payload = payload_text(message.get("Payload"));
    let content = payload.get("Content");

    match command {
        "ping" => ready.store(true, Ordering::SeqCst),
        "Log" => {
            if let Some(content) = content {
                server.append_log(content);
            }
        }
        "GetText" => {
            let element = payload.get("Name")?;
            return Some(format!("ElementText:{}", server.element_value(element)));
        }
        "SetRelaunch" => {
            let seconds: f64 = payload.get("Seconds")?.trim().parse().ok()?;
            if seconds.is_finite() {
                server.edit_account(username, |a| a.relaunch_delay = seconds);
            }
        }
        "SetAutoRelaunch" => {
            let on = match content.map(String::as_str) {
                Some("true") => true,
                Some("false") => false,
                _ => return None,
            };
            server.edit_account(username, |a| a.auto_relaunch = on);
        }
        "SetPlaceId" => {
            let place_id = parse_place_id(content?)?;
            server.edit_account(username, |a| a.place_id = place_id);
        }
        "SetJobId" => {
            let job_id = content?.clone();
            server.edit_account(username, |a| a.job_id = job_id);
        }
        "Echo" => {
            let text = content?;
            if !echo_would_run_as_a_command(text) {
                server.send_to_all(text);
            }
        }
        "CreateButton" | "CreateTextBox" | "CreateNumeric" | "CreateLabel" => {
            server.create_element(&command["Create".len()..], &payload);
        }
        "NewLine" => server.add_newline(),
        _ => {}
    }
    None
}

/// Commands the shipped `Nexus.lua` registers itself (`Nexus:AddCommand`).
/// `nexus_echo_guard_tests` checks this list against the asset.
const NEXUS_LUA_COMMANDS: &[&str] = &["execute", "teleport", "rejoin", "mute", "unmute", "performance", "refused"];
/// Prefix `Nexus:OnButtonClick` registers its handlers under.
const BUTTON_CLICKED: &str = "buttonclicked:";

/// Whether the `dispatch` of the receiving `Nexus.lua` would run `text` as a
/// command: with a space, the first word lowercased (ASCII, like Lua's
/// `lower`); without one, the whole text. A button click is refused in any
/// casing. Commands that a user script adds with other names are unknown here.
fn echo_would_run_as_a_command(text: &str) -> bool {
    let key = match text.find(' ') {
        Some(space) => text[..space].to_ascii_lowercase(),
        None => text.to_string(),
    };
    NEXUS_LUA_COMMANDS.contains(&key.as_str()) || text.to_ascii_lowercase().starts_with(BUTTON_CLICKED)
}

#[cfg(test)]
mod nexus_echo_guard_tests {
    use super::*;

    #[test]
    fn the_command_list_matches_the_shipped_nexus_lua() {
        let lua = include_str!("../../../assets/Nexus.lua");
        let mut registered: Vec<&str> = lua
            .lines()
            .filter(|l| l.starts_with("Nexus:AddCommand(\""))
            .filter_map(|l| l["Nexus:AddCommand(\"".len()..].split('"').next())
            .collect();
        registered.sort_unstable();
        let mut known = NEXUS_LUA_COMMANDS.to_vec();
        known.sort_unstable();
        assert_eq!(registered, known);
    }

    #[test]
    fn echo_text_is_judged_like_the_lua_dispatch_does() {
        for command in ["execute x", "Execute x", "execute", "mute", "rejoin  ", "ButtonClicked:Go", "buttonclicked:go x"] {
            assert!(echo_would_run_as_a_command(command), "{command}");
        }
        // Sem espaço o Lua não abaixa a caixa; com espaço no começo a chave é "".
        for plain in ["", "hey all", "Mute", " execute x", "executed fine", "execute	x", "teleported 1"] {
            assert!(!echo_would_run_as_a_command(plain), "{plain}");
        }
    }
}

#[cfg(test)]
mod nexus_query_tests {
    use super::*;

    #[test]
    fn the_handshake_query_is_decoded_pair_by_pair() {
        let q = parse_query("name=a%20b&id=12&bare&jobId=x=y&name=last&empty=");
        assert_eq!(q.get("name").map(String::as_str), Some("last"));
        assert_eq!(q.get("id").map(String::as_str), Some("12"));
        assert_eq!(q.get("jobId").map(String::as_str), Some("x=y"));
        assert_eq!(q.get("empty").map(String::as_str), Some(""));
        assert!(!q.contains_key("bare"));
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz%41"), "%zzA");
    }

    #[test]
    fn web_page_origins_are_told_apart_from_executors() {
        for page in ["https://evil.example", "http://example.com:5242", "https://localhost.evil.example", " HTTPS://Evil.Example "] {
            assert!(is_web_page_origin(page), "{page}");
        }
        for local in ["", "null", "roblox-player", "http://localhost:3000", "http://127.0.0.1", "https://[::1]:8080", "HTTP://LOCALHOST/x"] {
            assert!(!is_web_page_origin(local), "{local}");
        }
    }

    #[test]
    fn payload_numbers_and_booleans_become_text() {
        let payload = serde_json::json!({ "Content": 123, "Seconds": 12.5, "On": true, "Skip": null, "Obj": {}, "S": "x" });
        let text = payload_text(Some(&payload));
        assert_eq!(text.get("Content").map(String::as_str), Some("123"));
        assert_eq!(text.get("Seconds").map(String::as_str), Some("12.5"));
        assert_eq!(text.get("On").map(String::as_str), Some("true"));
        assert_eq!(text.get("S").map(String::as_str), Some("x"));
        assert!(!text.contains_key("Skip") && !text.contains_key("Obj"));
        assert!(payload_text(Some(&serde_json::json!("not an object"))).is_empty());
    }

    #[test]
    fn place_ids_accept_whole_numbers_only() {
        assert_eq!(parse_place_id("606849621"), Some(606849621));
        assert_eq!(parse_place_id(" 7 "), Some(7));
        assert_eq!(parse_place_id("123.0"), Some(123));
        assert_eq!(parse_place_id("1.5"), None);
        assert_eq!(parse_place_id("abc"), None);
        assert_eq!(parse_place_id("nan"), None);
    }
}

// Auditoria A-02 (19/11/2026): o handshake só pedia um nome da lista; com
// "conexões externas" ligado, qualquer aparelho da rede entrava como uma
// conta. Com `AccountControl.NexusPassword` preenchida, toda conexão manda a
// senha (`password=` na query, ao lado do `name=`), comparada em tempo
// constante; sem ela, 403 antes do upgrade, sem comando nenhum. Vazia: nada
// muda (quem já usa não quebra).
#[cfg(test)]
mod nexus_password_tests {
    use super::*;
    use std::time::Duration;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    #[test]
    fn an_empty_password_lets_everyone_in_and_a_set_one_must_match() {
        assert!(password_accepted("", None));
        assert!(password_accepted("", Some("anything")));
        assert!(password_accepted("s3cret pw", Some("s3cret pw")));
        assert!(!password_accepted("s3cret pw", None));
        assert!(!password_accepted("s3cret pw", Some("")));
        assert!(!password_accepted("s3cret pw", Some("S3cret pw")));
        assert!(!password_accepted("s3cret pw", Some("s3cret pw ")));
    }

    #[test]
    fn the_handshake_compares_in_constant_time() {
        let source = include_str!("connection.rs");
        let code = &source[..source.find("#[cfg(test)]").unwrap()];
        let accepted = &code[code.find("fn password_accepted").expect("password_accepted")..];
        let accepted = &accepted[..accepted.find("\n}\n").unwrap()];
        assert!(accepted.contains("crate::api::secret::password_matches("), "{accepted}");
        // A senha é conferida antes do upgrade, no `check` do handshake.
        let serve = &code[code.find("pub(super) async fn serve").unwrap()..];
        let check = serve.find("password_accepted(").expect("serve checks the password");
        let upgrade = serve.find("accept_hdr_async").unwrap();
        assert!(check < upgrade);
    }

    struct Running {
        server: &'static NexusServer,
        port: u16,
        file: std::path::PathBuf,
    }

    impl Drop for Running {
        fn drop(&mut self) {
            self.server.stop();
            let _ = std::fs::remove_file(&self.file);
        }
    }

    async fn start(tag: &str, password: &'static str) -> Running {
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |d| d.as_nanos());
        let file = std::env::temp_dir().join(format!("a02-nexus-{tag}-{nanos}-{}.json", std::process::id()));
        let server = NexusServer::contract_server(file.clone());
        server.add_account("alice").unwrap();
        server.set_password_source_for_tests(Arc::new(move || password.to_string()));
        let port = server
            .start_for_contract(0, false, Arc::new(|_: &str, _: Value| {}))
            .await
            .expect("server starts");
        Running { server, port, file }
    }

    async fn connect(port: u16, query: &str) -> Result<(), String> {
        let request = format!("ws://127.0.0.1:{port}/Nexus?{query}").into_client_request().unwrap();
        match tokio::time::timeout(Duration::from_secs(5), tokio_tungstenite::connect_async(request)).await {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("timeout".into()),
        }
    }

    fn online(server: &NexusServer) -> bool {
        server.get_accounts().iter().any(|a| a.username == "alice" && a.status == "Online")
    }

    #[tokio::test]
    async fn with_a_password_the_handshake_needs_it() {
        let nexus = start("set", "p@ss word&1").await;
        for query in ["name=alice&id=1&jobId=j", "name=alice&id=1&jobId=j&password=wrong", "name=alice&id=1&password="] {
            let err = connect(nexus.port, query).await.expect_err(query);
            assert!(err.contains("403"), "{query}: {err}");
        }
        assert!(!online(nexus.server));
        assert_eq!(nexus.server.get_status().connected_count, 0);
        // A senha vai codificada na URL, como o Nexus.lua manda (UrlEncode).
        connect(nexus.port, "name=alice&id=1&jobId=j&password=p%40ss%20word%261").await.expect("right password");
    }

    #[tokio::test]
    async fn without_a_password_nothing_changes() {
        let nexus = start("empty", "").await;
        connect(nexus.port, "name=alice&id=1&jobId=j").await.expect("no password set");
        connect(nexus.port, "name=alice&id=1&jobId=j&password=whatever").await.expect("extra password is ignored");
    }
}

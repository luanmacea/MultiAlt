//! `NexusServer`: the listening socket, the registry of connected clients and
//! everything the page can ask (status, list, commands, log, client controls).

use super::connection;
use super::control_list::{AccountView, ControlList};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::atomic::{Ordering, AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::{mpsc, watch};

/// Where the server's events go: the Tauri event bus in the app, a closure in
/// the contract tests.
pub(super) type EventSink = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// Where the handshake password comes from (auditoria A-02): in the app,
/// `AccountControl.NexusPassword` read at each connection (a change applies
/// without restarting the server); empty = no password.
pub(super) type PasswordSource = Arc<dyn Fn() -> String + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
pub struct NexusStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub connected_count: usize,
}

/// A control a client created on the page (button, text box, number, label)
/// or a line break between them. Only in memory.
#[derive(Debug, Clone, Serialize)]
pub struct CustomElement {
    pub name: String,
    pub element_type: String,
    pub content: String,
    pub size: Option<(i32, i32)>,
    pub margin: Option<(i32, i32, i32, i32)>,
    pub decimal_places: Option<i32>,
    pub increment: Option<String>,
    pub value: String,
    pub is_newline: bool,
}

/// What a connection's writer is asked to do.
pub(super) enum Outgoing {
    Text(String),
    Close,
}

/// A registered connection (one per username).
pub(super) struct Client {
    pub id: u64,
    pub outbox: mpsc::UnboundedSender<Outgoing>,
}

struct Running {
    port: u16,
    stop: watch::Sender<bool>,
}

pub struct NexusServer {
    list: Mutex<ControlList>,
    clients: Mutex<HashMap<String, Client>>,
    log: Mutex<Vec<String>>,
    elements: Mutex<Vec<CustomElement>>,
    running: Mutex<Option<Running>>,
    events: Mutex<Option<EventSink>>,
    password: Mutex<Option<PasswordSource>>,
    next_id: AtomicU64,
}

/// A poisoned lock still holds usable data; the server never gives up on it.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn parse_pair(text: &str) -> Option<(i32, i32)> {
    let parts: Vec<i32> = text.split(',').map(|p| p.trim().parse().ok()).collect::<Option<_>>()?;
    match parts.as_slice() {
        [a, b] => Some((*a, *b)),
        _ => None,
    }
}

fn parse_quad(text: &str) -> Option<(i32, i32, i32, i32)> {
    let parts: Vec<i32> = text.split(',').map(|p| p.trim().parse().ok()).collect::<Option<_>>()?;
    match parts.as_slice() {
        [a, b, c, d] => Some((*a, *b, *c, *d)),
        _ => None,
    }
}

impl NexusServer {
    pub(super) fn new(data_path: PathBuf) -> Self {
        NexusServer {
            list: Mutex::new(ControlList::load(data_path)),
            clients: Mutex::new(HashMap::new()),
            log: Mutex::new(Vec::new()),
            elements: Mutex::new(Vec::new()),
            running: Mutex::new(None),
            events: Mutex::new(None),
            password: Mutex::new(None),
            next_id: AtomicU64::new(1),
        }
    }

    /// A server of its own for the contract tests, reading and writing the
    /// control list at `data_path` (never the user's file).
    #[cfg(test)]
    pub fn contract_server(data_path: PathBuf) -> &'static NexusServer {
        Box::leak(Box::new(NexusServer::new(data_path)))
    }

    // -- lifecycle -----------------------------------------------------------

    pub async fn start(&'static self, port: u16, allow_external: bool, app: tauri::AppHandle) -> Result<u16, String> {
        use tauri::{Emitter, Manager};
        let settings_app = app.clone();
        let password: PasswordSource = Arc::new(move || {
            settings_app
                .try_state::<crate::data::settings::SettingsStore>()
                .map(|settings| settings.get_string("AccountControl", "NexusPassword"))
                .unwrap_or_default()
        });
        *lock(&self.password) = Some(password);
        let sink: EventSink = Arc::new(move |name: &str, payload: Value| {
            let _ = app.emit(name, payload);
        });
        self.start_with(port, allow_external, sink).await
    }

    /// The password every handshake has to bring (`""` = none).
    pub(super) fn expected_password(&self) -> String {
        let source = lock(&self.password).clone();
        source.map(|read| read()).unwrap_or_default()
    }

    /// The contract tests pick the password instead of the app's settings.
    #[cfg(test)]
    pub fn set_password_source_for_tests(&self, source: PasswordSource) {
        *lock(&self.password) = Some(source);
    }

    /// `start` with the events going to `events(name, payload)`.
    #[cfg(test)]
    pub async fn start_for_contract(
        &'static self,
        port: u16,
        allow_external: bool,
        events: Arc<dyn Fn(&str, Value) + Send + Sync>,
    ) -> Result<u16, String> {
        self.start_with(port, allow_external, events).await
    }

    async fn start_with(&'static self, port: u16, allow_external: bool, sink: EventSink) -> Result<u16, String> {
        if self.is_running() {
            return Err("Nexus server is already running".to_string());
        }
        let ip = if allow_external { Ipv4Addr::UNSPECIFIED } else { Ipv4Addr::LOCALHOST };
        let listener = tokio::net::TcpListener::bind((ip, port))
            .await
            .map_err(|e| format!("Failed to bind port {port}: {e}"))?;
        let bound = listener.local_addr().map(|a| a.port()).unwrap_or(port);
        let (stop_tx, stop_rx) = watch::channel(false);
        {
            let mut running = lock(&self.running);
            if running.is_some() {
                return Err("Nexus server is already running".to_string());
            }
            *running = Some(Running { port: bound, stop: stop_tx });
        }
        *lock(&self.events) = Some(sink);
        let problem = lock(&self.list).problem();
        if let Some(problem) = problem {
            self.report(problem);
        }
        tokio::spawn(self.accept_loop(listener, stop_rx));
        Ok(bound)
    }

    async fn accept_loop(&'static self, listener: tokio::net::TcpListener, mut stop: watch::Receiver<bool>) {
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                accepted = listener.accept() => match accepted {
                    Ok((stream, _)) => {
                        tokio::spawn(connection::serve(self, stream, stop.clone()));
                    }
                    Err(_) => tokio::time::sleep(std::time::Duration::from_millis(50)).await,
                },
            }
        }
    }

    pub fn stop(&self) {
        let Some(running) = lock(&self.running).take() else {
            return;
        };
        let _ = running.stop.send(true);
        drop(running);
        let clients: Vec<Client> = lock(&self.clients).drain().map(|(_, c)| c).collect();
        for client in clients {
            let _ = client.outbox.send(Outgoing::Close);
        }
        lock(&self.list).set_all_offline();
    }

    pub fn is_running(&self) -> bool {
        lock(&self.running).is_some()
    }

    pub fn get_status(&self) -> NexusStatus {
        let port = lock(&self.running).as_ref().map(|r| r.port);
        NexusStatus { running: port.is_some(), port, connected_count: lock(&self.clients).len() }
    }

    /// A locked PRO build ignores every message, even from clients that were
    /// already connected.
    pub(super) fn accepts_client_messages(&self) -> bool {
        crate::license::gate::app_unlocked()
    }

    // -- control list ----------------------------------------------------------

    pub fn get_accounts(&self) -> Vec<AccountView> {
        lock(&self.list).views()
    }

    pub fn add_account(&self, username: &str) -> Result<(), String> {
        let result = lock(&self.list).add(username);
        if let Err(e) = &result {
            if lock(&self.list).problem().is_some() {
                self.report(e.clone());
            }
        }
        result
    }

    pub fn remove_accounts(&self, usernames: &[String]) {
        let result = lock(&self.list).remove(usernames);
        self.report_failure(result);
    }

    pub fn update_account(&self, update: AccountView) {
        let result = lock(&self.list).update(&update);
        self.report_failure(result);
    }

    pub(super) fn edit_account(&self, username: &str, edit: impl FnOnce(&mut super::control_list::SavedAccount)) {
        let result = lock(&self.list).edit(username, edit);
        self.report_failure(result);
    }

    pub(super) fn is_listed(&self, username: &str) -> bool {
        lock(&self.list).contains(username)
    }

    pub(super) fn auto_execute_of(&self, username: &str) -> String {
        lock(&self.list).auto_execute_of(username)
    }

    // -- connections -----------------------------------------------------------

    /// Registers a client that passed the handshake (replacing an older socket
    /// of the same name) and marks the account online. Returns its id.
    pub(super) fn register(&self, username: &str, job_id: &str, outbox: mpsc::UnboundedSender<Outgoing>) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        lock(&self.clients).insert(username.to_string(), Client { id, outbox });
        lock(&self.list).set_online(username, job_id);
        self.emit("nexus-account-connected", json!({ "username": username }));
        id
    }

    /// A session ended. Only the session still registered under the name
    /// cleans up; one that a rejoin replaced leaves everything alone.
    pub(super) fn session_ended(&self, username: &str, id: u64) {
        {
            let mut clients = lock(&self.clients);
            match clients.get(username) {
                Some(client) if client.id == id => {
                    clients.remove(username);
                }
                _ => return,
            }
        }
        lock(&self.list).set_offline(username);
        self.emit("nexus-account-disconnected", json!({ "username": username }));
    }

    fn send_to(&self, usernames: &[String], message: &str) {
        let clients = lock(&self.clients);
        for name in usernames {
            if let Some(client) = clients.get(name) {
                let _ = client.outbox.send(Outgoing::Text(message.to_string()));
            }
        }
    }

    /// To every ticked account that is online.
    pub fn send_command(&self, message: &str) {
        let targets = lock(&self.list).ticked_online();
        self.send_to(&targets, message);
    }

    /// To every connected client.
    pub fn send_to_all(&self, message: &str) {
        for client in lock(&self.clients).values() {
            let _ = client.outbox.send(Outgoing::Text(message.to_string()));
        }
    }

    // -- log and events --------------------------------------------------------

    pub(super) fn emit(&self, name: &str, payload: Value) {
        let sink = lock(&self.events).clone();
        if let Some(sink) = sink {
            sink(name, payload);
        }
    }

    pub(super) fn append_log(&self, message: &str) {
        lock(&self.log).push(message.to_string());
        self.emit("nexus-log", json!({ "message": message }));
    }

    /// A problem the user has to see: in the Output and in the app log.
    fn report(&self, message: String) {
        eprintln!("[nexus] {message}");
        self.append_log(&message);
    }

    fn report_failure(&self, result: Result<(), String>) {
        if let Err(e) = result {
            self.report(e);
        }
    }

    pub fn get_log(&self) -> Vec<String> {
        lock(&self.log).clone()
    }

    pub fn clear_log(&self) {
        lock(&self.log).clear();
    }

    // -- client controls -------------------------------------------------------

    pub fn get_elements(&self) -> Vec<CustomElement> {
        lock(&self.elements).clone()
    }

    pub fn set_element_value(&self, name: &str, value: &str) {
        if let Some(element) = lock(&self.elements).iter_mut().find(|e| e.name == name) {
            element.value = value.to_string();
        }
    }

    pub(super) fn element_value(&self, name: &str) -> String {
        lock(&self.elements)
            .iter()
            .find(|e| e.name == name)
            .map(|e| e.value.clone())
            .unwrap_or_default()
    }

    /// `kind` is the command name without `Create` (`Button`, `TextBox`...).
    pub(super) fn create_element(&self, kind: &str, payload: &HashMap<String, String>) {
        let Some(name) = payload.get("Name").filter(|n| !n.is_empty()) else {
            return;
        };
        let content = payload.get("Content").cloned().unwrap_or_default();
        {
            let mut elements = lock(&self.elements);
            if elements.iter().any(|e| &e.name == name) {
                return;
            }
            elements.push(CustomElement {
                name: name.clone(),
                element_type: kind.to_string(),
                content: content.clone(),
                size: payload.get("Size").and_then(|s| parse_pair(s)),
                margin: payload.get("Margin").and_then(|s| parse_quad(s)),
                decimal_places: payload.get("DecimalPlaces").and_then(|s| s.trim().parse().ok()),
                increment: payload.get("Increment").cloned(),
                value: content.clone(),
                is_newline: false,
            });
        }
        self.emit(
            "nexus-element-created",
            json!({ "name": name, "elementType": kind, "content": content }),
        );
    }

    pub(super) fn add_newline(&self) {
        {
            let mut elements = lock(&self.elements);
            let name = format!("__newline_{}", elements.len());
            elements.push(CustomElement {
                name,
                element_type: "NewLine".to_string(),
                content: String::new(),
                size: None,
                margin: None,
                decimal_places: None,
                increment: None,
                value: String::new(),
                is_newline: true,
            });
        }
        self.emit("nexus-element-newline", json!({}));
    }
}

/// Shared by a session and its Auto Execute task: set by the first `ping`.
pub(super) type ReadyFlag = Arc<AtomicBool>;

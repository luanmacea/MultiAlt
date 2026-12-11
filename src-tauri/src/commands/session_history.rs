// Histórico de sessões (ideia 6): o observador que transforma o retrato do
// monitor de quedas (client_health.rs) em eventos, e os comandos da tela. Ver
// docs/features/history.md.
//
// Nada aqui lê log nem processo: quem lê é o monitor, e a cada passada dele
// (2 s) o observador compara o retrato com o anterior e grava o que mudou —
// entrou, trocou de servidor, saiu, caiu, fechou.

// A conta do relatório de quedas só entra na build PRO (e nos testes).
#[cfg(test)]
use data::session_history::{drop_report, DropReport};
use data::session_history::{
    build_game_sessions, build_sessions, game_sessions_page, last_places, redact_log_excerpt,
    without_game_sessions, GameSessionsPage, HistoryEvent, HistoryEventKind, KnownAccount,
    LastPlace, OpenSessionsCheckpoint, SessionRecord,
};

/// De quanto em quanto tempo o "quem está em jogo" vai para o disco (é com ele
/// que uma sessão aberta ganha fim depois de o app fechar à força).
const SESSION_CHECKPOINT_EVERY_MS: i64 = 60_000;

/// O que o observador lembra de cada conta entre uma passada e outra.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ObservedClient {
    pid: u32,
    place_id: Option<i64>,
    job_id: Option<String>,
    /// Há uma sessão aberta (gravou `joined`/`teleported` e ainda não o fim).
    in_game: bool,
    /// Início da sessão aberta (o `at` do `joined`/`teleported`).
    since_ms: i64,
    /// Região já gravada para a sessão aberta (`region`), para não repetir.
    region: Option<String>,
}

/// O jogo em que uma conta está agora e desde quando (página Session). É a
/// sessão aberta do histórico — o mesmo início do "Playing now".
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentSession {
    pub user_id: i64,
    pub place_id: i64,
    pub job_id: Option<String>,
    pub since_ms: i64,
    /// Servidor privado/VIP? `None` = não se sabe (conta aberta pelo site, ou
    /// teleportada para outro place).
    pub private_server: Option<bool>,
}

/// Público ou privado. O `! Joining game` do log não diz; diz o launch que o
/// app fez (`remember_launch_target`), e só enquanto a conta continua no place
/// para onde foi mandada.
fn private_server_of(target: Option<&LaunchedTarget>, place_id: i64) -> Option<bool> {
    target.filter(|t| t.place_id == place_id).map(|t| t.private)
}

#[derive(Debug, Default)]
struct SessionHistoryObserver {
    clients: HashMap<i64, ObservedClient>,
    last_checkpoint_ms: i64,
    checkpoint_has_users: bool,
}

fn drop_kind_text(kind: DropKind) -> Option<String> {
    serde_json::to_value(kind).ok()?.as_str().map(str::to_string)
}

fn drop_reason_text(reason: DropReason) -> Option<String> {
    serde_json::to_value(reason).ok()?.as_str().map(str::to_string)
}

/// A região do servidor chegou (a geolocalização responde depois do join):
/// uma linha `region`, uma vez por sessão aberta e servidor.
fn region_event(client: &mut ObservedClient, snap: &ClientSessionSnapshot, uid: i64, now_ms: i64) -> Option<HistoryEvent> {
    let region = snap.region.as_deref().map(str::trim).filter(|r| !r.is_empty())?;
    if !client.in_game || client.region.as_deref() == Some(region) {
        return None;
    }
    client.region = Some(region.to_string());
    let mut event = HistoryEvent::new(now_ms, uid, HistoryEventKind::Region).at_place(snap.place_id, snap.job_id.clone());
    event.region = Some(region.to_string());
    Some(event)
}

fn dropped_event(at: i64, user_id: i64, snap: &ClientSessionSnapshot, drop: &ClientDrop) -> HistoryEvent {
    let mut event = HistoryEvent::new(at, user_id, HistoryEventKind::Dropped).at_place(snap.place_id, snap.job_id.clone());
    event.drop_kind = drop_kind_text(drop.kind);
    event.reason = drop.reason.and_then(drop_reason_text);
    event.code = drop.code;
    event.message = drop.message.clone();
    event.detected = snap
        .drop_detected
        .and_then(|d| serde_json::to_value(d).ok())
        .and_then(|v| v.as_str().map(str::to_string));
    // A autópsia (caixa de erro, fechou sozinho): só fatos, já limpos.
    if let Some(autopsy) = &snap.autopsy {
        event.dialog_title = autopsy.dialog_title.clone();
        event.dialog_text = autopsy.dialog_text.clone();
        event.last_log_error = autopsy.last_log_error.clone();
        event.ran_ms = autopsy.ran_ms;
        event.crash_dump = autopsy.crash_dump;
    }
    // As linhas do log em volta da queda (cruas aqui: `redact_drop_excerpts`
    // limpa com os nomes das contas antes de gravar, e o store limpa de novo).
    event.log_excerpt = snap.log_excerpt.clone();
    event
}

/// Limpa o trecho do log de cada queda antes de ir para o disco: cookie,
/// ticket, IP, caminho e — com a lista das contas salvas — o nome e o id de
/// cada uma viram `{acct:<id>}` (Report a problem).
fn redact_drop_excerpts(events: &mut [HistoryEvent], accounts: &[KnownAccount]) {
    for event in events.iter_mut().filter(|e| e.kind == HistoryEventKind::Dropped) {
        event.log_excerpt = event.log_excerpt.take().and_then(|lines| redact_log_excerpt(&lines, accounts));
    }
}

/// As contas salvas como o redator do trecho do log as conhece (id, usuário, alias).
fn known_accounts(app: &tauri::AppHandle) -> Vec<KnownAccount> {
    app.state::<AccountStore>()
        .get_all()
        .unwrap_or_default()
        .into_iter()
        .map(|a| KnownAccount {
            user_id: a.user_id,
            names: [a.username, a.alias].into_iter().filter(|n| !n.trim().is_empty()).collect(),
        })
        .collect()
}

/// A memória do Windows na hora vai junto de cada queda (relatório de quedas).
fn with_memory_at_drop(events: &mut [HistoryEvent], memory: Option<MemoryAtDrop>) {
    let Some(memory) = memory else { return };
    for event in events.iter_mut().filter(|e| e.kind == HistoryEventKind::Dropped) {
        event.free_memory_mb = Some(memory.free_mb);
        event.total_memory_mb = Some(memory.total_mb);
        event.low_memory = Some(memory.tight);
    }
}

impl SessionHistoryObserver {
    /// Compara o retrato novo com o anterior e devolve os eventos. Puro.
    fn observe(&mut self, snapshots: &HashMap<i64, ClientSessionSnapshot>, now_ms: i64) -> Vec<HistoryEvent> {
        let mut events = Vec::new();

        // Conta que sumiu do acompanhamento (cliente fechou e saiu do tracker).
        let gone: Vec<i64> = self
            .clients
            .keys()
            .copied()
            .filter(|uid| !snapshots.contains_key(uid))
            .collect();
        for uid in gone {
            if self.clients.remove(&uid).is_some_and(|c| c.in_game) {
                events.push(HistoryEvent::new(now_ms, uid, HistoryEventKind::Closed));
            }
        }

        let mut ordered: Vec<(&i64, &ClientSessionSnapshot)> = snapshots.iter().collect();
        ordered.sort_by_key(|(uid, _)| **uid);
        for (uid, snap) in ordered {
            let uid = *uid;
            let playing = snap.place_id.is_some() && snap.drop.is_none() && !snap.left && !snap.exited;

            let same_process = self.clients.get(&uid).is_some_and(|c| c.pid == snap.pid);
            if !same_process {
                // Cliente novo da conta: o anterior, se estava em jogo, acabou.
                if self.clients.remove(&uid).is_some_and(|c| c.in_game) {
                    events.push(HistoryEvent::new(now_ms, uid, HistoryEventKind::Closed));
                }
                if playing {
                    events.push(
                        HistoryEvent::new(now_ms, uid, HistoryEventKind::Joined)
                            .at_place(snap.place_id, snap.job_id.clone()),
                    );
                }
                self.clients.insert(
                    uid,
                    ObservedClient {
                        pid: snap.pid,
                        place_id: snap.place_id,
                        job_id: snap.job_id.clone(),
                        in_game: playing,
                        since_ms: now_ms,
                        region: None,
                    },
                );
                if let Some(client) = self.clients.get_mut(&uid) {
                    events.extend(region_event(client, snap, uid, now_ms));
                }
                continue;
            }

            let Some(client) = self.clients.get_mut(&uid) else { continue };
            if client.in_game {
                if let Some(drop) = &snap.drop {
                    events.push(dropped_event(now_ms, uid, snap, drop));
                    client.in_game = false;
                } else if snap.left {
                    events.push(HistoryEvent::new(now_ms, uid, HistoryEventKind::Left));
                    client.in_game = false;
                } else if snap.exited {
                    events.push(HistoryEvent::new(now_ms, uid, HistoryEventKind::Closed));
                    client.in_game = false;
                } else if (snap.place_id, &snap.job_id) != (client.place_id, &client.job_id) && snap.place_id.is_some() {
                    events.push(
                        HistoryEvent::new(now_ms, uid, HistoryEventKind::Teleported)
                            .at_place(snap.place_id, snap.job_id.clone()),
                    );
                    client.since_ms = now_ms;
                    client.region = None;
                }
            } else if playing {
                // Entrou de novo (depois de cair ou sair, no mesmo cliente).
                events.push(
                    HistoryEvent::new(now_ms, uid, HistoryEventKind::Joined)
                        .at_place(snap.place_id, snap.job_id.clone()),
                );
                client.in_game = true;
                client.since_ms = now_ms;
                client.region = None;
            }
            client.place_id = snap.place_id;
            client.job_id = snap.job_id.clone();
            events.extend(region_event(client, snap, uid, now_ms));
        }
        events
    }

    /// Quem está num jogo agora, onde e desde quando (sem o tipo de servidor:
    /// quem sabe isso é o launch, ver `get_current_sessions`).
    fn current_sessions(&self) -> Vec<CurrentSession> {
        let mut sessions: Vec<CurrentSession> = self
            .clients
            .iter()
            .filter(|(_, c)| c.in_game)
            .filter_map(|(uid, c)| {
                Some(CurrentSession {
                    user_id: *uid,
                    place_id: c.place_id?,
                    job_id: c.job_id.clone(),
                    since_ms: c.since_ms,
                    private_server: None,
                })
            })
            .collect();
        sessions.sort_by_key(|s| s.user_id);
        sessions
    }

    /// O começo de cada sessão aberta agora (entrada e região já gravada), na
    /// ordem das contas: o que o "Clear history" deixa no arquivo.
    fn open_session_lines(&self) -> Vec<HistoryEvent> {
        let mut open: Vec<(&i64, &ObservedClient)> = self.clients.iter().filter(|(_, c)| c.in_game).collect();
        open.sort_by_key(|(uid, _)| **uid);
        let mut lines = Vec::new();
        for (uid, client) in open {
            lines.push(
                HistoryEvent::new(client.since_ms, *uid, HistoryEventKind::Joined)
                    .at_place(client.place_id, client.job_id.clone()),
            );
            if let Some(region) = &client.region {
                let mut event = HistoryEvent::new(client.since_ms, *uid, HistoryEventKind::Region)
                    .at_place(client.place_id, client.job_id.clone());
                event.region = Some(region.clone());
                lines.push(event);
            }
        }
        lines
    }

    fn playing_set(&self) -> HashSet<i64> {
        self.clients.iter().filter(|(_, c)| c.in_game).map(|(u, _)| *u).collect()
    }

    fn playing_users(&self) -> Vec<i64> {
        let mut users: Vec<i64> = self.clients.iter().filter(|(_, c)| c.in_game).map(|(u, _)| *u).collect();
        users.sort_unstable();
        users
    }

    /// O checkpoint a gravar agora, se for hora (a cada minuto com gente em
    /// jogo, e uma vez quando ninguém mais está em jogo).
    fn checkpoint_due(&mut self, now_ms: i64, changed: bool) -> Option<OpenSessionsCheckpoint> {
        let users = self.playing_users();
        let due = if users.is_empty() {
            self.checkpoint_has_users
        } else {
            changed || now_ms - self.last_checkpoint_ms >= SESSION_CHECKPOINT_EVERY_MS
        };
        if !due {
            return None;
        }
        self.last_checkpoint_ms = now_ms;
        self.checkpoint_has_users = !users.is_empty();
        Some(OpenSessionsCheckpoint { at: now_ms, user_ids: users })
    }
}

static SESSION_HISTORY_OBSERVER: std::sync::LazyLock<std::sync::Mutex<SessionHistoryObserver>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(SessionHistoryObserver::default()));

/// Chamado pelo monitor de quedas a cada passada: grava o que mudou na hora e
/// avisa a tela.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn record_session_history(
    app: &tauri::AppHandle,
    snapshots: &HashMap<i64, ClientSessionSnapshot>,
    now_ms: i64,
    memory: Option<MemoryAtDrop>,
) {
    let (events, checkpoint) = {
        let Ok(mut observer) = SESSION_HISTORY_OBSERVER.lock() else {
            return;
        };
        let mut events = observer.observe(snapshots, now_ms);
        with_memory_at_drop(&mut events, memory);
        let checkpoint = observer.checkpoint_due(now_ms, !events.is_empty());
        (events, checkpoint)
    };
    let mut events = events;
    if events.iter().any(|e| e.log_excerpt.is_some()) {
        redact_drop_excerpts(&mut events, &known_accounts(app));
    }
    let store = app.state::<SessionHistoryStore>();
    if !events.is_empty() {
        if let Err(e) = store.append(&events, now_ms) {
            eprintln!("{e}");
        }
        let mut users: Vec<i64> = events.iter().map(|e| e.user_id).collect();
        users.sort_unstable();
        users.dedup();
        let _ = app.emit("session-history-changed", serde_json::json!({ "userIds": users }));
    }
    if let Some(checkpoint) = checkpoint {
        store.write_checkpoint(&checkpoint);
    }
}

/// O Roblox disse que a conta está moderada (launch): vira uma linha no histórico.
pub(crate) fn record_moderated_history(app: &tauri::AppHandle, user_id: i64) {
    let now = chrono::Utc::now().timestamp_millis();
    let store = app.state::<SessionHistoryStore>();
    if store
        .append(&[HistoryEvent::new(now, user_id, HistoryEventKind::Moderated)], now)
        .is_ok()
    {
        let _ = app.emit("session-history-changed", serde_json::json!({ "userIds": [user_id] }));
    }
}

/// Como a reconexão automática terminou, para o relatório de quedas: uma linha
/// `reconnect` por desfecho (voltou, voltou sozinha, desistiu, parou). Puro.
/// O nome que a linha do histórico usa para um motivo (o camelCase do serde).
fn camel_name(value: impl serde::Serialize) -> Option<String> {
    serde_json::to_value(value).ok()?.as_str().map(str::to_string)
}

/// Cada desfecho da reconexão vira uma linha `reconnect`, com a tentativa, o
/// motivo de parar e o último erro (Report a problem, 15/11/2026). `facts`
/// diz o que o livro da reconexão sabia da conta. Puro.
fn reconnect_history_events(
    notices: &[ReconnectNotice],
    facts: &HashMap<i64, ReconnectFacts>,
    now_ms: i64,
) -> Vec<HistoryEvent> {
    notices
        .iter()
        .filter_map(|notice| {
            let (user_id, outcome, stop_reason, attempts) = match notice {
                ReconnectNotice::Reconnected { user_id } => (*user_id, "reconnected", None, None),
                ReconnectNotice::BackByItself { user_id } => (*user_id, "backByItself", None, None),
                ReconnectNotice::GaveUp { user_id, attempts } => (*user_id, "gaveUp", None, Some(*attempts)),
                ReconnectNotice::Stopped { user_id, reason } => (*user_id, "stopped", camel_name(reason), None),
                // O Auto Rejoin assumiu ou a opção foi desligada no meio.
                ReconnectNotice::Cancelled { user_id } => (*user_id, "cancelled", None, None),
                _ => return None,
            };
            let known = facts.get(&user_id).cloned().unwrap_or_default();
            let mut event = HistoryEvent::new(now_ms, user_id, HistoryEventKind::Reconnect);
            event.outcome = Some(outcome.to_string());
            event.attempts = attempts.or(known.attempts);
            event.stop_reason = stop_reason;
            event.error = known.error;
            Some(event)
        })
        .collect()
}

/// A queda que nem entrou na reconexão: uma linha `notAttempted` com o porquê.
fn not_attempted_history_events(skipped: &[(i64, NotAttempted)], now_ms: i64) -> Vec<HistoryEvent> {
    skipped
        .iter()
        .map(|(user_id, why)| {
            let mut event = HistoryEvent::new(now_ms, *user_id, HistoryEventKind::Reconnect);
            event.outcome = Some("notAttempted".to_string());
            event.stop_reason = camel_name(why);
            event
        })
        .collect()
}

fn append_reconnect_lines(app: &tauri::AppHandle, events: &[HistoryEvent], now_ms: i64) {
    if events.is_empty() {
        return;
    }
    if let Err(e) = app.state::<SessionHistoryStore>().append(events, now_ms) {
        eprintln!("{e}");
    }
}

/// Chamado pela reconexão a cada aviso: grava o desfecho no histórico (as
/// duas builds: a reconexão é grátis desde 05/12/2026).
pub(crate) fn record_reconnect_history(
    app: &tauri::AppHandle,
    notices: &[ReconnectNotice],
    facts: &HashMap<i64, ReconnectFacts>,
) {
    let now = chrono::Utc::now().timestamp_millis();
    append_reconnect_lines(app, &reconnect_history_events(notices, facts, now), now);
}

/// As quedas que a reconexão não tentou, com o porquê (as duas builds).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn record_not_attempted_history(app: &tauri::AppHandle, skipped: &[(i64, NotAttempted)]) {
    let now = chrono::Utc::now().timestamp_millis();
    append_reconnect_lines(app, &not_attempted_history_events(skipped, now), now);
}

/// A pessoa clicou em Stop: a reconexão parou de propósito.
pub(crate) fn record_reconnect_stopped_by_user(app: &tauri::AppHandle, user_id: i64, facts: ReconnectFacts) {
    let now = chrono::Utc::now().timestamp_millis();
    let mut event = HistoryEvent::new(now, user_id, HistoryEventKind::Reconnect);
    event.outcome = Some("stopped".to_string());
    event.stop_reason = Some("userStopped".to_string());
    event.attempts = facts.attempts;
    event.error = facts.error;
    append_reconnect_lines(app, &[event], now);
}

/// Build grátis: o relatório de quedas é PRO e a conta dele (`drop_report`)
/// não vem nesta build. O comando continua registrado e responde o mesmo
/// `PRO_REQUIRED:drop_report` de sempre, sem ler o histórico (a tela grátis
/// mostra o desenho borrado e nem chega a chamar). Não devolve o tipo do
/// relatório de propósito: assim nem o molde do JSON dele entra no exe.
#[tauri::command]
fn get_drop_report(period_days: u32) -> Result<(), String> {
    let _ = period_days;
    Err(crate::license::pro_required_error(crate::license::ProFeature::DropReport))
}

#[cfg(test)]
fn licensed_drop_report(
    store: &SessionHistoryStore,
    playing: &HashSet<i64>,
    period_days: u32,
    now_ms: i64,
) -> Result<DropReport, String> {
    crate::license::require_pro(crate::license::ProFeature::DropReport)?;
    Ok(drop_report_of(store, playing, period_days, now_ms))
}

#[cfg(test)]
fn drop_report_of(store: &SessionHistoryStore, playing: &HashSet<i64>, period_days: u32, now_ms: i64) -> DropReport {
    let pro = crate::license::is_pro_active();
    drop_report(&store.read_all(), playing, period_days, pro, now_ms)
}

/// Sessões da conta, da mais nova para a mais velha (até 90 dias).
#[tauri::command]
fn get_session_history(
    store: tauri::State<'_, SessionHistoryStore>,
    user_id: i64,
) -> Result<Vec<SessionRecord>, String> {
    let playing = SESSION_HISTORY_OBSERVER
        .lock()
        .map(|o| o.clients.get(&user_id).is_some_and(|c| c.in_game))
        .unwrap_or(false);
    Ok(build_sessions(&store.read_all(), user_id, playing))
}

/// O último jogo de cada conta (lista de contas: o Play de uma conta parada
/// entra nele). Um arquivo lido para a lista inteira; a tela relê no
/// `session-history-changed`. Só disco local, nada de rede.
#[tauri::command]
fn get_last_places(store: tauri::State<'_, SessionHistoryStore>) -> Vec<LastPlace> {
    last_places(&store.read_all())
}

/// Contas em jogo agora, pelo observador (só memória).
fn playing_now() -> HashSet<i64> {
    SESSION_HISTORY_OBSERVER
        .lock()
        .map(|o| o.playing_set())
        .unwrap_or_default()
}

/// Sessões de jogo da página Session: PRO recebe todas com as contas; a
/// grátis (ou a PRO sem licença) só a última, em resumo. Ver
/// docs/features/history.md, "Histórico de sessões na página Session".
///
/// Na build grátis o corte é `false` escrito no código, sem pergunta à licença
/// (auditoria de 19/11/2026, A-06): a lista inteira nunca sai para a tela. O
/// detalhe de cada sessão (SessionHistoryDetails) só existe no pacote PRO.
fn game_sessions_of(store: &SessionHistoryStore, playing: &HashSet<i64>, now_ms: i64) -> GameSessionsPage {
    let sessions = build_game_sessions(&store.read_all(), playing, now_ms);
    let full = false;
    game_sessions_page(sessions, full, now_ms)
}

#[tauri::command]
fn get_game_sessions(store: tauri::State<'_, SessionHistoryStore>) -> GameSessionsPage {
    game_sessions_of(&store, &playing_now(), chrono::Utc::now().timestamp_millis())
}

/// O último X, para o "Undo" do toast (um lote só, como a remoção de contas).
static LAST_GAME_SESSION_DELETE: std::sync::Mutex<Option<(u64, Vec<HistoryEvent>)>> = std::sync::Mutex::new(None);
static NEXT_GAME_SESSION_DELETE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn remember_game_session_delete(removed: Vec<HistoryEvent>) -> u64 {
    let id = NEXT_GAME_SESSION_DELETE.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Ok(mut last) = LAST_GAME_SESSION_DELETE.lock() {
        *last = Some((id, removed));
    }
    id
}

/// As linhas do lote `batch_id`, se ele ainda é o último (e só uma vez).
fn take_game_session_delete(batch_id: u64) -> Option<Vec<HistoryEvent>> {
    let mut last = LAST_GAME_SESSION_DELETE.lock().ok()?;
    match last.as_ref() {
        Some((id, _)) if *id == batch_id => last.take().map(|(_, events)| events),
        _ => None,
    }
}

fn emit_history_changed(app: &tauri::AppHandle, events: &[HistoryEvent]) {
    let mut users: Vec<i64> = events.iter().map(|e| e.user_id).collect();
    users.sort_unstable();
    users.dedup();
    let _ = app.emit("session-history-changed", serde_json::json!({ "userIds": users }));
}

/// O X de uma sessão de jogo (as duas builds: apagar é sempre da pessoa).
/// Sessão em jogo agora não sai. Devolve o lote do "Undo", ou `None` quando
/// não havia o que apagar.
#[tauri::command]
fn delete_game_session(
    app: tauri::AppHandle,
    store: tauri::State<'_, SessionHistoryStore>,
    id: String,
) -> Result<Option<u64>, String> {
    let playing = playing_now();
    let now = chrono::Utc::now().timestamp_millis();
    let removed = store.remove_events(|events| without_game_sessions(events, &[id], &playing, now))?;
    if removed.is_empty() {
        return Ok(None);
    }
    emit_history_changed(&app, &removed);
    Ok(Some(remember_game_session_delete(removed)))
}

/// "Undo" do toast: as linhas do último X voltam ao arquivo.
#[tauri::command]
fn undo_delete_game_session(
    app: tauri::AppHandle,
    store: tauri::State<'_, SessionHistoryStore>,
    batch_id: u64,
) -> Result<bool, String> {
    let Some(events) = take_game_session_delete(batch_id) else {
        return Ok(false);
    };
    store.append(&events, chrono::Utc::now().timestamp_millis())?;
    emit_history_changed(&app, &events);
    Ok(true)
}

/// "Clear history" (página Session › History e Drop report, as duas builds,
/// com confirmação na tela): zera o `RAMSessionHistory.jsonl` — sessões,
/// quedas, reconexões, regiões e marcas de moderação — e o relatório de quedas
/// recomeça do zero. Só volta o começo das sessões em jogo agora (o observador
/// sabe onde e desde quando), para o "Playing now" e as próximas quedas
/// continuarem certos; o "In game" não muda. Nenhum outro arquivo é tocado.
/// Devolve quantas linhas saíram.
#[tauri::command]
fn clear_session_history(app: tauri::AppHandle, store: tauri::State<'_, SessionHistoryStore>) -> Result<usize, String> {
    let before = {
        // O observador fica parado enquanto o arquivo é regravado: um evento
        // novo entre a leitura de quem está em jogo e a regravação não some.
        let observer = SESSION_HISTORY_OBSERVER.lock().unwrap_or_else(|p| p.into_inner());
        store.reset(&observer.open_session_lines())?
    };
    // Um "Undo" pendente traria de volta uma sessão no meio do histórico vazio.
    if let Ok(mut last) = LAST_GAME_SESSION_DELETE.lock() {
        *last = None;
    }
    emit_history_changed(&app, &before);
    let kept = store.read_all().len();
    Ok(before.len().saturating_sub(kept))
}

/// Teto da pergunta "qual é o raiz deste jogo?" do Play: passou disso, o Play
/// abre a Choose Game em vez de esperar a rede.
const ROOT_PLACE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);

/// O place de entrada do jogo de um place do histórico (o Play da lista abre
/// este, nunca o place cru: ele pode ser um sub-place de teleporte em que o
/// Roblox não deixa entrar — ver `api/roblox/root_place.rs`). `None` quando
/// não deu para saber: a tela abre a Choose Game com a conta.
#[tauri::command]
async fn resolve_root_place(place_id: i64) -> Option<i64> {
    match tokio::time::timeout(ROOT_PLACE_TIMEOUT, api::roblox::get_root_place_of(place_id)).await {
        Ok(Ok(root)) => Some(root),
        Ok(Err(e)) => {
            eprintln!("Root place of {}: {}", place_id, e);
            None
        }
        Err(_) => {
            eprintln!("Root place of {}: timed out", place_id);
            None
        }
    }
}

/// Quem está num jogo agora, onde, desde quando e se o servidor é privado
/// (página Session → "In game"). Só memória: o observador já sabe, nada é lido
/// do disco nem do log. A tela relê no `session-history-changed`, que sai a
/// cada entrada, teleporte, queda ou saída — sem polling.
#[tauri::command]
fn get_current_sessions() -> Vec<CurrentSession> {
    let mut sessions = SESSION_HISTORY_OBSERVER
        .lock()
        .map(|o| o.current_sessions())
        .unwrap_or_default();
    for session in &mut sessions {
        session.private_server =
            private_server_of(launched_target_of(session.user_id).as_ref(), session.place_id);
    }
    sessions
}

/// Nome do arquivo exportado: só a conta (id) e a hora — nada vindo da tela.
fn history_export_file_name(user_id: i64, now: chrono::DateTime<chrono::Local>) -> String {
    format!("multialt-history-{user_id}-{}.csv", now.format("%Y%m%d-%H%M%S"))
}

const MAX_HISTORY_EXPORT_BYTES: usize = 8 * 1024 * 1024;

/// Grava o CSV (montado e protegido contra fórmula pela tela) em
/// `<pasta de dados>/exports/` e abre o Explorer com o arquivo selecionado.
/// Devolve o caminho.
#[tauri::command]
fn save_history_export(user_id: i64, csv: String) -> Result<String, String> {
    if csv.len() > MAX_HISTORY_EXPORT_BYTES {
        return Err("The export is too large.".into());
    }
    let dir = data::settings::get_runtime_data_dir().join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the exports folder: {e}"))?;
    let path = dir.join(history_export_file_name(user_id, chrono::Local::now()));
    // BOM: o Excel abre o UTF-8 com acentos certos.
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(csv.as_bytes());
    std::fs::write(&path, bytes).map_err(|e| format!("Could not save the file: {e}"))?;
    #[cfg(target_os = "windows")]
    {
        // `raw_arg` com aspas (reveal_in_explorer): com `arg` o Explorer abria Documentos quando o caminho tinha espaço.
        let _ = crate::platform::windows::reveal_in_explorer(&dir, Some(&path));
    }
    Ok(path.display().to_string())
}

/// Ao abrir o app: sessões que ficaram abertas ganham o fim e a retenção roda.
pub(crate) fn start_session_history(app: &tauri::AppHandle) {
    let store = app.state::<SessionHistoryStore>();
    let closed = store.recover(chrono::Utc::now().timestamp_millis());
    if closed > 0 {
        eprintln!("Session history: {closed} session(s) left open by the last run were closed");
    }
}

#[cfg(test)]
mod session_history_observer_tests {
    use super::*;

    fn snap(pid: u32, place: Option<i64>, job: Option<&str>) -> ClientSessionSnapshot {
        ClientSessionSnapshot {
            pid,
            place_id: place,
            job_id: job.map(str::to_string),
            drop: None,
            left: false,
            exited: false,
            region: None,
            drop_detected: None,
            autopsy: None,
            log_excerpt: None,
        }
    }

    fn one(uid: i64, s: ClientSessionSnapshot) -> HashMap<i64, ClientSessionSnapshot> {
        HashMap::from([(uid, s)])
    }

    fn kinds(events: &[HistoryEvent]) -> Vec<HistoryEventKind> {
        events.iter().map(|e| e.kind).collect()
    }

    #[test]
    fn joining_is_recorded_once_with_the_place_and_server() {
        let mut o = SessionHistoryObserver::default();
        // Cliente aberto, ainda no carregamento: nada.
        assert!(o.observe(&one(7, snap(100, None, None)), 1).is_empty());
        let events = o.observe(&one(7, snap(100, Some(10), Some("job-a"))), 2);
        assert_eq!(kinds(&events), vec![HistoryEventKind::Joined]);
        assert_eq!((events[0].place_id, events[0].job_id.as_deref()), (Some(10), Some("job-a")));
        assert!(o.observe(&one(7, snap(100, Some(10), Some("job-a"))), 3).is_empty());
    }

    #[test]
    fn a_new_server_in_the_same_client_is_a_teleport() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let events = o.observe(&one(7, snap(100, Some(11), Some("b"))), 2);
        assert_eq!(kinds(&events), vec![HistoryEventKind::Teleported]);
        assert_eq!(events[0].place_id, Some(11));
    }

    #[test]
    fn a_drop_carries_the_reason_from_the_log_and_rejoining_starts_again() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let mut dropped = snap(100, Some(10), Some("a"));
        dropped.drop = Some(ClientDrop {
            kind: DropKind::Disconnected,
            reason: Some(DropReason::ConnectionLost),
            code: Some(277),
            message: None,
            since_ms: 2,
        });
        let events = o.observe(&one(7, dropped.clone()), 2);
        assert_eq!(kinds(&events), vec![HistoryEventKind::Dropped]);
        assert_eq!(events[0].drop_kind.as_deref(), Some("disconnected"));
        assert_eq!(events[0].reason.as_deref(), Some("connectionLost"));
        assert_eq!(events[0].code, Some(277));
        // Ainda caído: não repete.
        assert!(o.observe(&one(7, dropped), 3).is_empty());
        // Entrou de novo (o monitor limpa a queda no `Joining game`).
        assert_eq!(kinds(&o.observe(&one(7, snap(100, Some(10), Some("c"))), 4)), vec![HistoryEventKind::Joined]);
    }

    #[test]
    fn leaving_and_the_client_closing_end_the_session() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let mut left = snap(100, Some(10), Some("a"));
        left.left = true;
        assert_eq!(kinds(&o.observe(&one(7, left), 2)), vec![HistoryEventKind::Left]);

        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        // Saiu do tracker (fechou): a sessão fecha.
        assert_eq!(kinds(&o.observe(&HashMap::new(), 2)), vec![HistoryEventKind::Closed]);
        // Uma conta fora de jogo que some não grava nada.
        o.observe(&one(8, snap(200, None, None)), 3);
        assert!(o.observe(&HashMap::new(), 4).is_empty());
    }

    #[test]
    fn a_new_process_for_the_account_closes_the_old_session_and_opens_a_new_one() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let events = o.observe(&one(7, snap(101, Some(10), Some("b"))), 2);
        assert_eq!(kinds(&events), vec![HistoryEventKind::Closed, HistoryEventKind::Joined]);
    }

    #[test]
    fn a_client_first_seen_already_dropped_has_no_session_to_end() {
        let mut o = SessionHistoryObserver::default();
        let mut dropped = snap(100, Some(10), Some("a"));
        dropped.drop = Some(ClientDrop {
            kind: DropKind::Crashed,
            reason: None,
            code: None,
            message: None,
            since_ms: 0,
        });
        assert!(o.observe(&one(7, dropped), 1).is_empty());
    }

    #[test]
    fn the_checkpoint_goes_out_every_minute_while_someone_plays_and_once_when_nobody_does() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1_000);
        let first = o.checkpoint_due(1_000, true).unwrap();
        assert_eq!(first.user_ids, vec![7]);
        assert!(o.checkpoint_due(30_000, false).is_none());
        assert!(o.checkpoint_due(61_000, false).is_some());
        o.observe(&HashMap::new(), 62_000);
        assert_eq!(o.checkpoint_due(62_000, true).unwrap().user_ids, Vec::<i64>::new());
        assert!(o.checkpoint_due(200_000, false).is_none());
    }

    #[test]
    fn the_log_session_remembers_where_it_joined() {
        let mut session = ClientLogSession::default();
        session.absorb("2026-10-10T01:00:00.000Z,1.0,abc,6 [FLog::Output] ! Joining game 'job-123' place 606849621 at 10.0.0.1\n", 1);
        assert_eq!(session.place_id, Some(606849621));
        assert_eq!(session.job_id.as_deref(), Some("job-123"));
    }

    /// A Sessão mostra o jogo e o tempo em jogo de cada conta: o mesmo início
    /// que o histórico grava ("Playing now"), sem ler nada de novo.
    #[test]
    fn the_current_session_says_where_and_since_when() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, None, None)), 500);
        assert!(o.current_sessions().is_empty(), "loading is not a session yet");

        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1_000);
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 5_000);
        assert_eq!(
            o.current_sessions(),
            vec![CurrentSession {
                user_id: 7,
                place_id: 10,
                job_id: Some("a".into()),
                since_ms: 1_000,
                private_server: None,
            }]
        );

        // Teleporte: sessão nova, como no histórico.
        o.observe(&one(7, snap(100, Some(11), Some("b"))), 6_000);
        let now = o.current_sessions();
        assert_eq!((now[0].place_id, now[0].since_ms), (11, 6_000));

        // Caiu: não está jogando.
        let mut dropped = snap(100, Some(11), Some("b"));
        dropped.drop = Some(ClientDrop {
            kind: DropKind::Crashed,
            reason: None,
            code: None,
            message: None,
            since_ms: 7_000,
        });
        o.observe(&one(7, dropped), 7_000);
        assert!(o.current_sessions().is_empty());

        // Entrou de novo: conta a partir de agora.
        o.observe(&one(7, snap(100, Some(11), Some("c"))), 9_000);
        assert_eq!(o.current_sessions()[0].since_ms, 9_000);

        // Cliente novo da conta: o início é o do processo novo.
        o.observe(&one(7, snap(101, Some(11), Some("d"))), 12_000);
        assert_eq!(o.current_sessions()[0].since_ms, 12_000);
    }

    #[test]
    fn current_sessions_come_in_account_order() {
        let mut o = SessionHistoryObserver::default();
        let both = HashMap::from([(9, snap(200, Some(5), None)), (3, snap(100, Some(6), None))]);
        o.observe(&both, 1);
        let ids: Vec<i64> = o.current_sessions().iter().map(|s| s.user_id).collect();
        assert_eq!(ids, vec![3, 9]);
    }

    /// Público ou privado: o log não diz; diz o launch que o app fez, e só
    /// enquanto a conta continua no place para onde foi mandada.
    #[test]
    fn the_server_kind_comes_from_where_the_app_sent_the_account() {
        let target = |place_id: i64, private: bool| LaunchedTarget {
            place_id,
            job_id: if private { "vip:abc".into() } else { String::new() },
            launch_data: String::new(),
            join_vip: private,
            link_code: String::new(),
            private,
        };
        assert_eq!(private_server_of(Some(&target(10, true)), 10), Some(true));
        assert_eq!(private_server_of(Some(&target(10, false)), 10), Some(false));
        // Teleportou para outro place: o launch não diz mais nada.
        assert_eq!(private_server_of(Some(&target(10, true)), 11), None);
        // Aberta fora do app: não se sabe.
        assert_eq!(private_server_of(None, 10), None);
    }

    /// A região do servidor (geolocalização, chega depois do join) vira uma
    /// linha `region`, uma vez por sessão; servidor novo, região nova.
    #[test]
    fn the_server_region_is_recorded_once_per_session() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let mut located = snap(100, Some(10), Some("a"));
        located.region = Some("Miami, US".into());
        let events = o.observe(&one(7, located.clone()), 2);
        assert_eq!(kinds(&events), vec![HistoryEventKind::Region]);
        assert_eq!(events[0].region.as_deref(), Some("Miami, US"));
        assert!(o.observe(&one(7, located), 3).is_empty(), "not repeated");

        // Teleporte para um servidor em outro lugar.
        let mut moved = snap(100, Some(11), Some("b"));
        moved.region = Some("Frankfurt, DE".into());
        let events = o.observe(&one(7, moved), 4);
        assert_eq!(kinds(&events), vec![HistoryEventKind::Teleported, HistoryEventKind::Region]);

        // Cliente novo que já chega localizado: entrada e região na mesma passada.
        let mut fresh = snap(101, Some(10), Some("c"));
        fresh.region = Some("Miami, US".into());
        let events = o.observe(&one(7, fresh), 5);
        assert_eq!(
            kinds(&events),
            vec![HistoryEventKind::Closed, HistoryEventKind::Joined, HistoryEventKind::Region]
        );

        // Fora de jogo (caiu) não grava região.
        let mut o = SessionHistoryObserver::default();
        let mut dropped = snap(100, Some(10), Some("a"));
        dropped.region = Some("Miami, US".into());
        dropped.drop = Some(ClientDrop {
            kind: DropKind::Crashed,
            reason: None,
            code: None,
            message: None,
            since_ms: 0,
        });
        assert!(o.observe(&one(7, dropped), 1).is_empty());
    }

    /// "Clear history": o que volta para o arquivo vazio é só o começo das
    /// sessões em jogo agora (onde, desde quando e a região já gravada), para
    /// o "Playing now" e as quedas seguintes continuarem certos. Quem saiu ou
    /// caiu não volta.
    #[test]
    fn clearing_the_history_keeps_only_where_the_accounts_in_game_are_now() {
        let mut o = SessionHistoryObserver::default();
        let mut located = snap(100, Some(10), Some("a"));
        located.region = Some("Miami, US".into());
        o.observe(&HashMap::from([(7, located), (8, snap(200, Some(20), Some("b")))]), 1_000);
        // 7 teleporta (a sessão aberta começa no teleporte); 8 sai.
        let mut moved = snap(100, Some(11), Some("c"));
        moved.region = Some("Frankfurt, DE".into());
        let mut left = snap(200, Some(20), Some("b"));
        left.left = true;
        o.observe(&HashMap::from([(7, moved.clone()), (8, left)]), 5_000);
        // 9 está aberto mas ainda não entrou num jogo.
        o.observe(&HashMap::from([(7, moved), (9, snap(300, None, None))]), 6_000);

        let lines = o.open_session_lines();
        let mut region = HistoryEvent::new(5_000, 7, HistoryEventKind::Region).at_place(Some(11), Some("c".into()));
        region.region = Some("Frankfurt, DE".into());
        assert_eq!(
            lines,
            vec![
                HistoryEvent::new(5_000, 7, HistoryEventKind::Joined).at_place(Some(11), Some("c".into())),
                region,
            ]
        );
        // O que fica forma a sessão em jogo, desde o mesmo instante do "In game".
        let sessions = build_sessions(&lines, 7, true);
        assert_eq!((sessions.len(), sessions[0].started_at), (1, 5_000));
        assert_eq!(o.current_sessions()[0].since_ms, 5_000);
        assert!(SessionHistoryObserver::default().open_session_lines().is_empty());
    }

    #[test]
    fn the_undo_of_a_deleted_game_session_works_once_and_only_for_the_last_delete() {
        let events = vec![HistoryEvent::new(1, 7, HistoryEventKind::Left)];
        let first = remember_game_session_delete(events.clone());
        let second = remember_game_session_delete(events.clone());
        assert_eq!(take_game_session_delete(first), None, "replaced by the newer delete");
        assert_eq!(take_game_session_delete(second), Some(events));
        assert_eq!(take_game_session_delete(second), None, "only once");
    }

    /// Grátis (ou PRO sem licença): só a última sessão, em resumo. PRO: todas.
    #[test]
    fn game_sessions_follow_the_license() {
        let nanos = crate::unix_nanos();
        let dir = std::env::temp_dir().join(format!("ram-game-sessions-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = SessionHistoryStore::new(dir.join("RAMSessionHistory.jsonl"));
        let joined = |at: i64, uid: i64, place: i64| {
            HistoryEvent::new(at, uid, HistoryEventKind::Joined).at_place(Some(place), Some("job".into()))
        };
        store
            .append(
                &[
                    joined(0, 1, 10),
                    HistoryEvent::new(60_000, 1, HistoryEventKind::Left),
                    joined(3_600_000, 1, 20),
                    joined(3_600_000, 2, 20),
                ],
                4_000_000,
            )
            .unwrap();
        let playing: HashSet<i64> = [1, 2].into();

        crate::license::set_test_pro(Some(false));
        let free = game_sessions_of(&store, &playing, 4_000_000);
        crate::license::set_test_pro(Some(true));
        let pro = game_sessions_of(&store, &playing, 4_000_000);
        crate::license::set_test_pro(None);
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!((free.full, free.total, free.sessions.len()), (false, 2, 1));
        assert!(free.sessions[0].accounts.is_empty());
        assert_eq!(free.sessions[0].account_count, 2);
        if crate::license::PRO_BUILD {
            assert_eq!((pro.full, pro.sessions.len(), pro.sessions[0].accounts.len()), (true, 2, 2));
        } else {
            // A build grátis nunca liga o PRO, nem com a licença forçada no teste.
            assert_eq!(pro, free);
        }
    }

    /// Relatório de quedas: a queda leva o jogo, como foi percebida e a
    /// memória do Windows na hora.
    #[test]
    fn a_drop_records_its_log_excerpt_without_the_account_name_or_secrets() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let mut dropped = snap(100, Some(10), Some("a"));
        dropped.drop = Some(ClientDrop {
            kind: DropKind::Disconnected,
            reason: Some(DropReason::JoinedElsewhere),
            code: Some(273),
            message: None,
            since_ms: 2,
        });
        dropped.log_excerpt = Some(vec![
            "[FLog::Output] userid:7 MyAltName joined at 128.116.21.33 ticket=XYZ".into(),
            "Sending disconnect with reason: 273".into(),
        ]);
        let mut events = o.observe(&one(7, dropped), 2);
        redact_drop_excerpts(&mut events, &[KnownAccount { user_id: 7, names: vec!["MyAltName".into()] }]);
        let excerpt = events[0].log_excerpt.as_ref().unwrap();
        assert_eq!(excerpt[0], "[FLog::Output] userid:{acct:7} {acct:7} joined at [ip] ticket=[secret]");
        assert_eq!(excerpt[1], "Sending disconnect with reason: 273");
    }

    #[test]
    fn a_drop_records_the_game_how_it_was_noticed_and_the_memory() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let mut crashed = snap(100, Some(10), Some("a"));
        crashed.drop = Some(ClientDrop {
            kind: DropKind::Crashed,
            reason: None,
            code: None,
            message: None,
            since_ms: 2,
        });
        crashed.drop_detected = Some(DropDetection::CrashDialog);
        let mut events = o.observe(&one(7, crashed), 2);
        with_memory_at_drop(&mut events, Some(MemoryAtDrop { free_mb: 700, total_mb: 16_000, tight: true }));
        let e = &events[0];
        assert_eq!((e.kind, e.place_id, e.job_id.as_deref()), (HistoryEventKind::Dropped, Some(10), Some("a")));
        assert_eq!(e.detected.as_deref(), Some("crashDialog"));
        assert_eq!((e.free_memory_mb, e.total_memory_mb, e.low_memory), (Some(700), Some(16_000), Some(true)));

        // Só as quedas levam a memória.
        let mut joined = vec![HistoryEvent::new(3, 7, HistoryEventKind::Joined)];
        with_memory_at_drop(&mut joined, Some(MemoryAtDrop { free_mb: 700, total_mb: 16_000, tight: true }));
        assert_eq!(joined[0].free_memory_mb, None);
    }

    /// Ideias 37 e 57: a caixa de erro e a autópsia vão junto da queda.
    #[test]
    fn a_drop_carries_the_error_dialog_and_the_autopsy() {
        let mut o = SessionHistoryObserver::default();
        o.observe(&one(7, snap(100, Some(10), Some("a"))), 1);
        let mut crashed = snap(100, Some(10), Some("a"));
        crashed.drop = Some(ClientDrop {
            kind: DropKind::Crashed,
            reason: None,
            code: None,
            message: None,
            since_ms: 2,
        });
        crashed.drop_detected = Some(DropDetection::ErrorDialog);
        crashed.autopsy = Some(DropAutopsy {
            dialog_title: Some("Roblox".into()),
            dialog_text: Some("Failed to load the game".into()),
            last_log_error: Some("Texture failed to load".into()),
            ran_ms: Some(3_600_000),
            crash_dump: Some(true),
        });
        let events = o.observe(&one(7, crashed), 2);
        let e = &events[0];
        assert_eq!(e.detected.as_deref(), Some("errorDialog"));
        assert_eq!(e.dialog_title.as_deref(), Some("Roblox"));
        assert_eq!(e.dialog_text.as_deref(), Some("Failed to load the game"));
        assert_eq!(e.last_log_error.as_deref(), Some("Texture failed to load"));
        assert_eq!(e.ran_ms, Some(3_600_000));
        assert_eq!(e.crash_dump, Some(true));
    }

    #[test]
    fn the_reconnect_outcome_becomes_a_history_line() {
        let facts = HashMap::from([
            (1, ReconnectFacts { attempts: Some(3), error: Some("Launch failed: timeout".into()) }),
            (4, ReconnectFacts { attempts: Some(1), error: None }),
        ]);
        let events = reconnect_history_events(
            &[
                ReconnectNotice::Scheduled { user_id: 1, attempt: 1, in_ms: 5_000 },
                ReconnectNotice::Reconnected { user_id: 1 },
                ReconnectNotice::GaveUp { user_id: 2, attempts: 5 },
                ReconnectNotice::BackByItself { user_id: 3 },
                ReconnectNotice::Stopped { user_id: 4, reason: ReconnectStopReason::JoinedElsewhere },
                ReconnectNotice::Cancelled { user_id: 5 },
            ],
            &facts,
            99,
        );
        let got: Vec<(i64, Option<&str>, Option<u32>, Option<&str>)> = events
            .iter()
            .map(|e| (e.user_id, e.outcome.as_deref(), e.attempts, e.stop_reason.as_deref()))
            .collect();
        assert_eq!(
            got,
            vec![
                (1, Some("reconnected"), Some(3), None),
                (2, Some("gaveUp"), Some(5), None),
                (3, Some("backByItself"), None, None),
                (4, Some("stopped"), Some(1), Some("joinedElsewhere")),
                (5, Some("cancelled"), None, None),
            ]
        );
        assert_eq!(events[0].error.as_deref(), Some("Launch failed: timeout"));
        assert!(events.iter().all(|e| e.kind == HistoryEventKind::Reconnect && e.at == 99));
    }

    #[test]
    fn a_drop_that_reconnect_skipped_says_why() {
        let events = not_attempted_history_events(
            &[(1, NotAttempted::NotPro), (2, NotAttempted::Off), (3, NotAttempted::AutoRejoin), (4, NotAttempted::OutsideApp)],
            50,
        );
        let got: Vec<(i64, Option<&str>, Option<&str>)> =
            events.iter().map(|e| (e.user_id, e.outcome.as_deref(), e.stop_reason.as_deref())).collect();
        assert_eq!(
            got,
            vec![
                (1, Some("notAttempted"), Some("notPro")),
                (2, Some("notAttempted"), Some("off")),
                (3, Some("notAttempted"), Some("autoRejoin")),
                (4, Some("notAttempted"), Some("outsideApp")),
            ]
        );
    }

    /// O relatório é PRO: sem licença (e sempre na grátis) o comando recusa com
    /// `PRO_REQUIRED:drop_report`, sem tocar no que foi gravado.
    #[test]
    fn the_drop_report_command_needs_pro() {
        let nanos = crate::unix_nanos();
        let dir = std::env::temp_dir().join(format!("ram-drop-gate-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("RAMSessionHistory.jsonl");
        let store = SessionHistoryStore::new(file.clone());
        let now = 1_800_000_000_000_i64;
        let mut drop = HistoryEvent::new(now - 3_600_000, 1, HistoryEventKind::Dropped);
        drop.drop_kind = Some("disconnected".into());
        let joined = HistoryEvent::new(now - 7_200_000, 1, HistoryEventKind::Joined).at_place(Some(10), None);
        store.append(&[joined, drop], now).unwrap();
        let before = std::fs::read(&file).unwrap();

        crate::license::set_test_pro(Some(false));
        let free = licensed_drop_report(&store, &HashSet::new(), 7, now);
        crate::license::set_test_pro(Some(true));
        let pro = licensed_drop_report(&store, &HashSet::new(), 7, now);
        crate::license::set_test_pro(None);
        let after = std::fs::read(&file).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(free.unwrap_err(), "PRO_REQUIRED:drop_report");
        assert_eq!(before, after, "refusing never rewrites the recorded drops");
        if crate::license::PRO_BUILD {
            assert_eq!(pro.expect("PRO with a license reads the report").total, 1);
        } else {
            assert!(pro.is_err(), "the free build has no PRO, even when a test forces it");
        }
    }

    /// Build grátis (auditoria de 19/11/2026, A-06): o comando é um molde que
    /// recusa sem ler o histórico — nem recebe o `SessionHistoryStore`.
    #[test]
    fn the_free_build_only_carries_a_stub_for_the_drop_report() {
        for forced in [Some(true), Some(false), None] {
            crate::license::set_test_pro(forced);
            assert_eq!(get_drop_report(7), Err("PRO_REQUIRED:drop_report".to_string()));
        }
        crate::license::set_test_pro(None);
    }

    /// O cálculo (`drop_report_of`, atrás do comando PRO): o diagnóstico só sai
    /// com a licença ativa.
    #[test]
    fn the_drop_diagnosis_follows_the_license() {
        let nanos = crate::unix_nanos();
        let dir = std::env::temp_dir().join(format!("ram-drop-report-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = SessionHistoryStore::new(dir.join("RAMSessionHistory.jsonl"));
        let now = 1_800_000_000_000_i64;
        let mut lines = Vec::new();
        for k in 0..6 {
            let base = now - 3 * 86_400_000 + k * 3_600_000;
            lines.push(HistoryEvent::new(base, 1, HistoryEventKind::Joined).at_place(Some(10), None));
            let mut drop = HistoryEvent::new(base + 600_000, 1, HistoryEventKind::Dropped);
            drop.drop_kind = Some("disconnected".into());
            drop.code = Some(277);
            lines.push(drop);
        }
        store.append(&lines, now).unwrap();

        crate::license::set_test_pro(Some(false));
        let free = drop_report_of(&store, &HashSet::new(), 7, now);
        crate::license::set_test_pro(Some(true));
        let pro = drop_report_of(&store, &HashSet::new(), 7, now);
        crate::license::set_test_pro(None);
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(free.total, 6, "the ranking itself is computed either way");
        assert_eq!(free.categories.len(), 1);
        assert!(free.diagnosis.is_none() && free.diagnosis_locked);
        if crate::license::PRO_BUILD {
            assert!(!pro.diagnosis_locked);
            assert!(pro.diagnosis.as_ref().is_some_and(|d| d.enough_data));
        } else {
            assert_eq!(pro, free);
        }
    }

    #[test]
    fn the_export_file_name_carries_only_the_account_id_and_the_time() {
        use chrono::TimeZone;
        let at = chrono::Local.with_ymd_and_hms(2026, 10, 10, 9, 5, 7).unwrap();
        assert_eq!(history_export_file_name(42, at), "multialt-history-42-20261010-090507.csv");
    }
}

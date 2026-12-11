// Rastreamento dos clientes do Roblox que o app abriu ou adotou: **um cliente
// por conta**. Guarda também os launches que ainda não têm PID (para a guarda
// de versão), os handles de Job da otimização e as bandeiras da fila (cancelar,
// próxima conta) e do Watcher. Fechar um cliente aqui é sempre da conta pedida
// e só depois de conferir que o PID ainda é um cliente do Roblox **e o mesmo
// processo** (hora de criação igual à anotada ao rastrear; o Windows reaproveita
// PIDs). Ver docs/features/launch.md.

/// Um cliente rastreado. Vai para a tela (Sessão, `get_running_instances`) em
/// snake_case.
#[derive(Debug, Clone, Serialize)]
pub struct TrackedProcess {
    pub pid: u32,
    pub user_id: i64,
    pub browser_tracker_id: String,
    /// Versão do catálogo em que o cliente abriu (`canal:hash`); `None` = a
    /// instalação normal do Roblox.
    #[serde(default)]
    pub version_id: Option<String>,
    /// Cliente aberto fora do app (pelo site) e reconhecido pelo log do
    /// Roblox ou identificado à mão — ver `external_clients.rs`.
    #[serde(default)]
    pub adopted: bool,
    /// Hora de criação do processo (ms desde 1970) lida ao rastrear. Um PID
    /// com outra hora é outro processo que herdou o número: não é desta conta
    /// (ideia 74, 02/12/2026). `None` = não deu para ler (vale só o PID, como
    /// antes).
    #[serde(skip)]
    pub started_ms: Option<i64>,
}

/// O processo que está no PID agora é o que foi rastreado? Com as duas horas
/// lidas, só se forem iguais; sem uma delas, fica valendo o PID (como era
/// antes desta checagem).
pub(crate) fn same_process(tracked: Option<i64>, now: Option<i64>) -> bool {
    match (tracked, now) {
        (Some(tracked), Some(now)) => tracked == now,
        _ => true,
    }
}

/// Um launch que já começou e ainda não achou o PID. Reserva a versão dele na
/// guarda de versão até `deadline`.
#[derive(Debug, Clone)]
pub struct PendingLaunch {
    pub id: u64,
    #[allow(dead_code)] // lido so por quem usa o rastreio de launch pendente (PRO/testes)
    pub user_id: i64,
    pub version_id: Option<String>,
    pub deadline: std::time::Instant,
}

/// Estado do Watcher: ligado ou não, e o número da sessão (cada partida ganha
/// um número novo; um laço antigo vê que o número mudou e para).
#[derive(Default)]
struct WatcherState {
    active: bool,
    session: u64,
}

pub struct ProcessTracker {
    clients: Mutex<HashMap<i64, TrackedProcess>>,
    pending: Mutex<Vec<PendingLaunch>>,
    last_pending_id: AtomicU64,
    job_handles: Mutex<HashMap<u32, SendHandle>>,
    watcher: Mutex<WatcherState>,
    launch_cancelled: AtomicBool,
    next_account: AtomicBool,
}

/// Trava que, envenenada por um pânico em outra thread, devolve o conteúdo
/// mesmo assim (cada escrita do tracker é uma operação só, nada fica pela
/// metade).
fn tracker_lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Fecha um handle de Job (não o processo dele).
fn close_job_handle(handle: HANDLE) {
    if !handle.is_null() {
        // SAFETY: o handle é nosso e já saiu do mapa.
        unsafe {
            CloseHandle(handle);
        }
    }
}

impl ProcessTracker {
    pub fn new() -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
            pending: Mutex::new(Vec::new()),
            last_pending_id: AtomicU64::new(0),
            job_handles: Mutex::new(HashMap::new()),
            watcher: Mutex::new(WatcherState::default()),
            launch_cancelled: AtomicBool::new(false),
            next_account: AtomicBool::new(false),
        }
    }

    // ── launches sem PID ainda ────────────────────────────────────────────

    /// Anota um launch que começou (ids a partir de 1). Aproveita para tirar
    /// os vencidos.
    pub fn add_pending_launch(&self, user_id: i64, version_id: Option<String>, timeout: Duration) -> u64 {
        let id = self.last_pending_id.fetch_add(1, Ordering::SeqCst) + 1;
        let now = std::time::Instant::now();
        let mut pending = tracker_lock(&self.pending);
        pending.retain(|launch| launch.deadline > now);
        pending.push(PendingLaunch {
            id,
            user_id,
            version_id,
            deadline: now + timeout,
        });
        id
    }

    pub fn clear_pending_launch(&self, id: u64) {
        tracker_lock(&self.pending).retain(|launch| launch.id != id);
    }

    fn prune_expired_pending(&self) {
        let now = std::time::Instant::now();
        tracker_lock(&self.pending).retain(|launch| launch.deadline > now);
    }

    // ── clientes rastreados ───────────────────────────────────────────────

    #[cfg(any(test, feature = "webserver"))]
    pub fn track(&self, user_id: i64, pid: u32, browser_tracker_id: String) {
        self.track_with_version(user_id, pid, browser_tracker_id, None);
    }

    /// Registra o cliente que o app acabou de abrir para a conta.
    pub fn track_with_version(&self, user_id: i64, pid: u32, browser_tracker_id: String, version_id: Option<String>) {
        self.insert_tracked(TrackedProcess {
            pid,
            user_id,
            browser_tracker_id,
            version_id,
            adopted: false,
            started_ms: process_created_ms(pid),
        });
    }

    /// Registra um cliente que o app não lançou (aberto pelo site). Daí em
    /// diante ele é igual a qualquer outro: Sessão, cliques AFK e Auto Rejoin
    /// o enxergam pelo mesmo `get_pid`.
    pub fn track_adopted(&self, user_id: i64, pid: u32, browser_tracker_id: String) {
        self.insert_tracked(TrackedProcess {
            pid,
            user_id,
            browser_tracker_id,
            version_id: None,
            adopted: true,
            started_ms: process_created_ms(pid),
        });
    }

    /// Um cliente por conta: o novo substitui o anterior, e o Job do PID
    /// antigo é solto (o processo antigo não é tocado).
    fn insert_tracked(&self, process: TrackedProcess) {
        let new_pid = process.pid;
        let replaced = tracker_lock(&self.clients).insert(process.user_id, process);
        if let Some(previous) = replaced {
            if previous.pid != new_pid {
                self.clear_job_handle_for_pid(previous.pid);
            }
        }
    }

    /// As versões em uso agora: a de cada cliente rastreado e a de cada launch
    /// ainda sem PID (os vencidos saem antes).
    pub fn running_version_keys(&self) -> HashSet<Option<String>> {
        self.prune_expired_pending();
        let mut keys: HashSet<Option<String>> = tracker_lock(&self.clients)
            .values()
            .map(|client| client.version_id.clone())
            .collect();
        keys.extend(tracker_lock(&self.pending).iter().map(|launch| launch.version_id.clone()));
        keys
    }

    /// Esquece a conta (e solta o Job do cliente dela). Não fecha nada.
    pub fn untrack(&self, user_id: i64) {
        let removed = tracker_lock(&self.clients).remove(&user_id);
        if let Some(client) = removed {
            self.clear_job_handle_for_pid(client.pid);
        }
    }

    pub fn get_pid(&self, user_id: i64) -> Option<u32> {
        tracker_lock(&self.clients).get(&user_id).map(|client| client.pid)
    }

    /// O PID da conta só se o processo nele ainda for o rastreado (mesma hora
    /// de criação): o Windows reaproveita PIDs, e um outro Roblox no mesmo
    /// número mostraria a janela de outra conta. Para quem captura janela.
    pub fn current_pid(&self, user_id: i64) -> Option<u32> {
        self.current_pid_with(user_id, process_created_ms)
    }

    fn current_pid_with(&self, user_id: i64, created_now: impl Fn(u32) -> Option<i64>) -> Option<u32> {
        let (pid, started) = tracker_lock(&self.clients).get(&user_id).map(|c| (c.pid, c.started_ms))?;
        same_process(started, created_now(pid)).then_some(pid)
    }

    pub fn get_tracked_pids(&self) -> Vec<u32> {
        tracker_lock(&self.clients).values().map(|client| client.pid).collect()
    }

    pub fn get_all(&self) -> Vec<TrackedProcess> {
        tracker_lock(&self.clients).values().cloned().collect()
    }

    // ── handles de Job (otimização) ───────────────────────────────────────

    /// Guarda o Job do PID (handle nulo é ignorado). Um Job anterior do mesmo
    /// PID é fechado.
    pub fn set_job_handle(&self, pid: u32, handle: HANDLE) {
        if handle.is_null() {
            return;
        }
        match self.job_handles.lock() {
            Ok(mut jobs) => {
                if let Some(SendHandle(previous)) = jobs.insert(pid, SendHandle(handle)) {
                    if previous != handle {
                        close_job_handle(previous);
                    }
                }
            }
            Err(_) => close_job_handle(handle),
        }
    }

    /// Usa o Job do PID com a trava presa: o handle não fecha no meio do uso
    /// (o `untrack` de outra thread espera). `None` = o PID não tem Job.
    pub fn with_job_handle<R>(&self, pid: u32, f: impl FnOnce(HANDLE) -> R) -> Option<R> {
        let jobs = self.job_handles.lock().ok()?;
        jobs.get(&pid).map(|SendHandle(handle)| f(*handle))
    }

    pub fn clear_job_handle_for_pid(&self, pid: u32) {
        let removed = tracker_lock(&self.job_handles).remove(&pid);
        if let Some(SendHandle(handle)) = removed {
            close_job_handle(handle);
        }
    }

    // ── fechar o cliente de UMA conta ─────────────────────────────────────

    /// A hora de criação anotada para o cliente da conta.
    fn tracked_started_ms(&self, user_id: i64) -> Option<i64> {
        tracker_lock(&self.clients).get(&user_id).and_then(|client| client.started_ms)
    }

    /// O cliente da conta ainda está no PID: é um Roblox vivo e o mesmo
    /// processo que foi rastreado.
    fn still_running(&self, user_id: i64, pid: u32) -> bool {
        is_roblox_pid_alive(pid) && same_process(self.tracked_started_ms(user_id), process_created_ms(pid))
    }

    /// O PID rastreado já não é o cliente da conta (saiu, e o Windows pode tê-lo
    /// dado a outro programa ou a outro cliente do Roblox, aberto pelo site):
    /// só esquece a conta.
    fn forget_if_gone(&self, user_id: i64, pid: u32) -> bool {
        // The tracked client may have exited long ago and Windows may have
        // reused its PID for an unrelated process, or for another account's
        // Roblox client: never kill that.
        if self.still_running(user_id, pid) {
            return false;
        }
        self.untrack(user_id);
        true
    }

    /// Depois de pedir para fechar: espera até `wait` o cliente sair. Saiu = a
    /// conta sai do rastreamento.
    fn settle_close(&self, user_id: i64, pid: u32, asked: Result<(), String>, wait: Duration) -> bool {
        let closed = match asked {
            Ok(()) => wait_for_process_exit(pid, wait),
            Err(_) => !is_roblox_pid_alive(pid),
        };
        if closed {
            self.untrack(user_id);
        }
        closed
    }

    /// Fecha o cliente da conta e espera até 1,2 s ele sair. Sem cliente
    /// rastreado: `false`.
    pub fn kill_for_user(&self, user_id: i64) -> bool {
        let Some(pid) = self.get_pid(user_id) else {
            return false;
        };
        if self.forget_if_gone(user_id, pid) {
            return true;
        }
        self.settle_close(user_id, pid, kill_process(pid), Duration::from_millis(1200))
    }

    /// Fecha um cliente doente (travado, memória, sem conexão). Igual ao
    /// `kill_for_user`, mas o monitor de quedas o vê como queda, e a reconexão
    /// traz a conta de volta se estiver ligada.
    pub fn close_unhealthy(&self, user_id: i64) -> bool {
        if let Some(pid) = self.get_pid(user_id) {
            note_closed_as_unhealthy(pid);
        }
        self.kill_for_user(user_id)
    }

    /// Fecha o cliente da conta e espera até `timeout_ms` (no mínimo 250 ms).
    /// Sem cliente rastreado não há o que fechar: `true`.
    pub fn kill_for_user_graceful(&self, user_id: i64, timeout_ms: u64) -> bool {
        let Some(pid) = self.get_pid(user_id) else {
            return true;
        };
        if self.forget_if_gone(user_id, pid) {
            return true;
        }
        let wait = Duration::from_millis(timeout_ms.max(250));
        self.settle_close(user_id, pid, kill_process(pid), wait)
    }

    /// `kill_for_user` fora do worker async (a espera bloqueia).
    pub async fn kill_for_user_async(&'static self, user_id: i64) -> bool {
        tokio::task::spawn_blocking(move || self.kill_for_user(user_id))
            .await
            .unwrap_or(false)
    }

    /// `kill_for_user_graceful` fora do worker async.
    pub async fn kill_for_user_graceful_async(&'static self, user_id: i64, timeout_ms: u64) -> bool {
        tokio::task::spawn_blocking(move || self.kill_for_user_graceful(user_id, timeout_ms))
            .await
            .unwrap_or(false)
    }

    // ── Watcher ───────────────────────────────────────────────────────────

    #[cfg(test)]
    pub fn is_watcher_active(&self) -> bool {
        tracker_lock(&self.watcher).active
    }

    #[cfg(test)]
    pub fn set_watcher_active(&self, active: bool) {
        let mut watcher = tracker_lock(&self.watcher);
        watcher.active = active;
        watcher.session += 1;
    }

    /// Liga o Watcher se ainda não está ligado e devolve o número da sessão
    /// nova (a primeira é 1). Já ligado: `None`.
    pub fn try_start_watcher(&self) -> Option<u64> {
        let mut watcher = tracker_lock(&self.watcher);
        if watcher.active {
            return None;
        }
        watcher.active = true;
        watcher.session += 1;
        Some(watcher.session)
    }

    pub fn stop_watcher(&self) {
        let mut watcher = tracker_lock(&self.watcher);
        watcher.active = false;
        watcher.session += 1;
    }

    pub fn is_watcher_session_active(&self, session: u64) -> bool {
        let watcher = tracker_lock(&self.watcher);
        watcher.active && watcher.session == session
    }

    // ── bandeiras da fila ─────────────────────────────────────────────────

    pub fn cancel_launch(&self) {
        self.launch_cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_launch_cancelled(&self) -> bool {
        self.launch_cancelled.load(Ordering::SeqCst)
    }

    pub fn reset_launch_cancelled(&self) {
        self.launch_cancelled.store(false, Ordering::SeqCst);
    }

    pub fn signal_next_account(&self) {
        self.next_account.store(true, Ordering::SeqCst);
    }

    pub fn is_next_account(&self) -> bool {
        self.next_account.load(Ordering::SeqCst)
    }

    pub fn reset_next_account(&self) {
        self.next_account.store(false, Ordering::SeqCst);
    }

    // ── limpeza ───────────────────────────────────────────────────────────

    /// Tira do rastreamento quem não é mais um cliente do Roblox aberto (e
    /// solta o Job deles), poda os launches pendentes vencidos e devolve as
    /// contas que saíram.
    pub fn cleanup_dead_processes(&self) -> Vec<i64> {
        self.cleanup_dead_processes_with(&get_roblox_pids(), process_created_ms)
    }

    /// `cleanup_dead_processes` com a lista de PIDs do Roblox e a leitura da
    /// hora de criação passadas de fora (os testes não tocam processo real).
    /// Sai quem não está mais vivo e quem está num PID que outro processo
    /// herdou.
    fn cleanup_dead_processes_with(&self, alive: &[u32], created: impl Fn(u32) -> Option<i64>) -> Vec<i64> {
        let gone: Vec<TrackedProcess> = {
            let mut clients = tracker_lock(&self.clients);
            let dead: Vec<i64> = clients
                .values()
                .filter(|client| !alive.contains(&client.pid) || !same_process(client.started_ms, created(client.pid)))
                .map(|client| client.user_id)
                .collect();
            dead.iter().filter_map(|user_id| clients.remove(user_id)).collect()
        };
        for client in &gone {
            self.clear_job_handle_for_pid(client.pid);
        }
        self.prune_expired_pending();
        gone.into_iter().map(|client| client.user_id).collect()
    }
}

impl Default for ProcessTracker {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod win_tracker_tests {
    use super::*;

    // Every test builds its own `ProcessTracker`, so nothing here touches the
    // process-wide tracker or any real Roblox client. `kill_for_user*` is not
    // covered: it calls OpenProcess/TerminateProcess.

    fn tracker_for_test() -> ProcessTracker {
        ProcessTracker::new()
    }

    // PIDs used purely as bookkeeping keys. They are never opened or killed.
    const FAKE_PID_A: u32 = 4_294_967_290;
    const FAKE_PID_B: u32 = 4_294_967_291;

    // ── track / untrack / lookup ───────────────────────────────────────────

    #[test]
    fn a_fresh_tracker_knows_nothing() {
        let tracker = tracker_for_test();
        assert!(tracker.get_pid(1).is_none());
        assert!(tracker.get_all().is_empty());
        assert!(tracker.get_tracked_pids().is_empty());
        assert!(!tracker.is_launch_cancelled());
        assert!(!tracker.is_next_account());
        assert!(!tracker.is_watcher_active());
    }

    #[test]
    fn track_records_the_pid_and_browser_tracker_id_per_account() {
        let tracker = tracker_for_test();
        tracker.track(11, FAKE_PID_A, "bt-11".into());
        tracker.track(22, FAKE_PID_B, "bt-22".into());

        assert_eq!(tracker.get_pid(11), Some(FAKE_PID_A));
        assert_eq!(tracker.get_pid(22), Some(FAKE_PID_B));
        assert_eq!(tracker.get_pid(33), None);

        let mut all = tracker.get_all();
        all.sort_by_key(|p| p.user_id);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].user_id, 11);
        assert_eq!(all[0].browser_tracker_id, "bt-11");
        assert_eq!(all[0].version_id, None);
        assert_eq!(all[1].user_id, 22);
    }

    #[test]
    fn track_with_version_stores_the_catalog_version() {
        let tracker = tracker_for_test();
        tracker.track_with_version(11, FAKE_PID_A, "bt".into(), Some("LIVE:version-aa".into()));
        let all = tracker.get_all();
        assert_eq!(all[0].version_id.as_deref(), Some("LIVE:version-aa"));
    }

    #[test]
    fn tracking_the_same_account_again_replaces_the_previous_entry() {
        let tracker = tracker_for_test();
        tracker.track_with_version(11, FAKE_PID_A, "old".into(), Some("LIVE:v1".into()));
        tracker.track_with_version(11, FAKE_PID_B, "new".into(), Some("LIVE:v2".into()));

        assert_eq!(tracker.get_all().len(), 1, "one entry per account");
        assert_eq!(tracker.get_pid(11), Some(FAKE_PID_B));
        assert_eq!(tracker.get_all()[0].browser_tracker_id, "new");
        assert_eq!(tracker.get_all()[0].version_id.as_deref(), Some("LIVE:v2"));
    }

    #[test]
    fn untrack_removes_only_the_named_account() {
        let tracker = tracker_for_test();
        tracker.track(11, FAKE_PID_A, "a".into());
        tracker.track(22, FAKE_PID_B, "b".into());

        tracker.untrack(11);
        assert!(tracker.get_pid(11).is_none());
        assert_eq!(tracker.get_pid(22), Some(FAKE_PID_B));

        tracker.untrack(11); // idempotent
        tracker.untrack(999); // unknown account is a no-op
        assert_eq!(tracker.get_all().len(), 1);
    }

    #[test]
    fn get_tracked_pids_lists_every_tracked_pid() {
        let tracker = tracker_for_test();
        tracker.track(11, FAKE_PID_A, "a".into());
        tracker.track(22, FAKE_PID_B, "b".into());
        let mut pids = tracker.get_tracked_pids();
        pids.sort_unstable();
        assert_eq!(pids, vec![FAKE_PID_A, FAKE_PID_B]);
    }

    #[test]
    fn tracked_process_serializes_for_the_frontend() {
        let tracker = tracker_for_test();
        tracker.track_with_version(11, FAKE_PID_A, "bt".into(), Some("LIVE:v1".into()));
        let json = serde_json::to_value(&tracker.get_all()[0]).unwrap();
        assert_eq!(json["pid"], FAKE_PID_A);
        assert_eq!(json["user_id"], 11);
        assert_eq!(json["browser_tracker_id"], "bt");
        assert_eq!(json["version_id"], "LIVE:v1");
    }

    #[test]
    fn a_client_adopted_from_outside_is_tracked_and_marked() {
        let tracker = tracker_for_test();
        tracker.track(11, FAKE_PID_A, "a".into());
        tracker.track_adopted(22, FAKE_PID_B, "b".into());

        assert_eq!(tracker.get_pid(22), Some(FAKE_PID_B));
        let mut all = tracker.get_all();
        all.sort_by_key(|p| p.user_id);
        assert!(!all[0].adopted, "a client the app launched is not adopted");
        assert!(all[1].adopted);
        assert_eq!(all[1].version_id, None);

        // Um launch do app depois troca o registro e tira a marca.
        tracker.track(22, FAKE_PID_A, "b".into());
        assert!(!tracker.get_all().iter().any(|p| p.adopted));
    }

    // ── pending launches ───────────────────────────────────────────────────

    #[test]
    fn pending_launch_ids_are_unique_and_increasing() {
        let tracker = tracker_for_test();
        let a = tracker.add_pending_launch(11, None, Duration::from_secs(30));
        let b = tracker.add_pending_launch(22, None, Duration::from_secs(30));
        let c = tracker.add_pending_launch(33, None, Duration::from_secs(30));
        assert!(a < b && b < c, "ids must increase: {} {} {}", a, b, c);
    }

    #[test]
    fn a_pending_launch_reserves_its_version_before_a_pid_exists() {
        let tracker = tracker_for_test();
        tracker.add_pending_launch(11, Some("LIVE:v1".into()), Duration::from_secs(30));

        let keys = tracker.running_version_keys();
        assert!(keys.contains(&Some("LIVE:v1".to_string())));
        assert_eq!(keys.len(), 1);
    }

    #[test]
    fn clear_pending_launch_drops_only_that_launch() {
        let tracker = tracker_for_test();
        let a = tracker.add_pending_launch(11, Some("LIVE:v1".into()), Duration::from_secs(30));
        tracker.add_pending_launch(22, Some("LIVE:v2".into()), Duration::from_secs(30));

        tracker.clear_pending_launch(a);
        let keys = tracker.running_version_keys();
        assert!(!keys.contains(&Some("LIVE:v1".to_string())));
        assert!(keys.contains(&Some("LIVE:v2".to_string())));

        tracker.clear_pending_launch(a); // clearing twice is harmless
        tracker.clear_pending_launch(u64::MAX); // unknown id is harmless
        assert_eq!(tracker.running_version_keys().len(), 1);
    }

    #[test]
    fn an_expired_pending_launch_stops_reserving_its_version() {
        let tracker = tracker_for_test();
        tracker.add_pending_launch(11, Some("LIVE:expired".into()), Duration::from_millis(1));
        std::thread::sleep(Duration::from_millis(15));

        let keys = tracker.running_version_keys();
        assert!(
            !keys.contains(&Some("LIVE:expired".to_string())),
            "an expired launch must not block a new one"
        );
        assert!(keys.is_empty());
    }

    #[test]
    fn adding_a_pending_launch_prunes_the_expired_ones() {
        let tracker = tracker_for_test();
        tracker.add_pending_launch(11, Some("LIVE:expired".into()), Duration::from_millis(1));
        std::thread::sleep(Duration::from_millis(15));
        tracker.add_pending_launch(22, Some("LIVE:fresh".into()), Duration::from_secs(30));

        let keys = tracker.running_version_keys();
        assert_eq!(keys.len(), 1);
        assert!(keys.contains(&Some("LIVE:fresh".to_string())));
    }

    // ── running_version_keys ───────────────────────────────────────────────

    #[test]
    fn running_version_keys_is_empty_for_an_idle_tracker() {
        assert!(tracker_for_test().running_version_keys().is_empty());
    }

    #[test]
    fn running_version_keys_merges_tracked_clients_and_pending_launches() {
        let tracker = tracker_for_test();
        tracker.track_with_version(11, FAKE_PID_A, "a".into(), Some("LIVE:v1".into()));
        tracker.track_with_version(22, FAKE_PID_B, "b".into(), None);
        tracker.add_pending_launch(33, Some("LIVE:v2".into()), Duration::from_secs(30));

        let keys = tracker.running_version_keys();
        assert_eq!(keys.len(), 3);
        assert!(keys.contains(&Some("LIVE:v1".to_string())));
        assert!(keys.contains(&Some("LIVE:v2".to_string())));
        assert!(keys.contains(&None), "the default install is a key of its own");
    }

    #[test]
    fn running_version_keys_deduplicates_the_same_version() {
        let tracker = tracker_for_test();
        tracker.track_with_version(11, FAKE_PID_A, "a".into(), Some("LIVE:v1".into()));
        tracker.track_with_version(22, FAKE_PID_B, "b".into(), Some("LIVE:v1".into()));
        tracker.add_pending_launch(33, Some("LIVE:v1".into()), Duration::from_secs(30));

        assert_eq!(tracker.running_version_keys().len(), 1);
    }

    // ── launch cancellation / next-account signal ──────────────────────────

    #[test]
    fn the_launch_cancelled_flag_is_set_and_reset_explicitly() {
        let tracker = tracker_for_test();
        assert!(!tracker.is_launch_cancelled());

        tracker.cancel_launch();
        assert!(tracker.is_launch_cancelled());
        tracker.cancel_launch(); // setting twice stays set
        assert!(tracker.is_launch_cancelled());

        tracker.reset_launch_cancelled();
        assert!(!tracker.is_launch_cancelled());
        tracker.reset_launch_cancelled(); // resetting twice stays clear
        assert!(!tracker.is_launch_cancelled());
    }

    #[test]
    fn the_next_account_signal_is_independent_of_the_cancel_flag() {
        let tracker = tracker_for_test();
        tracker.signal_next_account();
        assert!(tracker.is_next_account());
        assert!(!tracker.is_launch_cancelled());

        tracker.reset_next_account();
        assert!(!tracker.is_next_account());

        tracker.cancel_launch();
        assert!(!tracker.is_next_account());
    }

    #[test]
    fn the_cancel_flag_is_visible_across_threads() {
        let tracker = std::sync::Arc::new(tracker_for_test());
        let writer = tracker.clone();
        std::thread::spawn(move || writer.cancel_launch())
            .join()
            .unwrap();
        assert!(tracker.is_launch_cancelled());
    }

    // ── watcher session bookkeeping ────────────────────────────────────────

    #[test]
    fn try_start_watcher_only_succeeds_once_until_it_is_stopped() {
        let tracker = tracker_for_test();
        let session = tracker.try_start_watcher().expect("first start wins");
        assert!(tracker.is_watcher_active());
        assert!(
            tracker.try_start_watcher().is_none(),
            "a second watcher must not start"
        );

        tracker.stop_watcher();
        assert!(!tracker.is_watcher_active());
        let restarted = tracker.try_start_watcher().expect("restart after stop");
        assert_ne!(
            restarted, session,
            "a restart never reuses the old session id"
        );
    }

    #[test]
    fn is_watcher_session_active_only_matches_the_current_session() {
        let tracker = tracker_for_test();
        let first = tracker.try_start_watcher().unwrap();
        assert!(tracker.is_watcher_session_active(first));

        tracker.stop_watcher();
        assert!(!tracker.is_watcher_session_active(first));

        let second = tracker.try_start_watcher().unwrap();
        assert_ne!(first, second);
        assert!(tracker.is_watcher_session_active(second));
        assert!(
            !tracker.is_watcher_session_active(first),
            "a stale session must not keep running"
        );
    }

    #[test]
    fn set_watcher_active_invalidates_the_running_session() {
        let tracker = tracker_for_test();
        let session = tracker.try_start_watcher().unwrap();
        tracker.set_watcher_active(true);
        assert!(tracker.is_watcher_active());
        assert!(
            !tracker.is_watcher_session_active(session),
            "the session counter must advance"
        );

        tracker.set_watcher_active(false);
        assert!(!tracker.is_watcher_active());
    }

    // ── cleanup_dead_processes ─────────────────────────────────────────────

    #[test]
    fn cleanup_dead_processes_drops_accounts_whose_client_is_gone() {
        // FAKE_PID_* are near u32::MAX and are never real Roblox PIDs, so this
        // only reads the process list; nothing is killed.
        let tracker = tracker_for_test();
        tracker.track(11, FAKE_PID_A, "a".into());
        tracker.track(22, FAKE_PID_B, "b".into());

        let mut dead = tracker.cleanup_dead_processes();
        dead.sort_unstable();
        assert_eq!(dead, vec![11, 22]);
        assert!(tracker.get_all().is_empty());

        assert!(
            tracker.cleanup_dead_processes().is_empty(),
            "a second sweep has nothing left to do"
        );
    }

    #[test]
    fn cleanup_dead_processes_also_prunes_expired_pending_launches() {
        let tracker = tracker_for_test();
        tracker.add_pending_launch(11, Some("LIVE:expired".into()), Duration::from_millis(1));
        tracker.add_pending_launch(22, Some("LIVE:fresh".into()), Duration::from_secs(30));
        std::thread::sleep(Duration::from_millis(15));

        tracker.cleanup_dead_processes();
        let keys = tracker.running_version_keys();
        assert_eq!(keys.len(), 1);
        assert!(keys.contains(&Some("LIVE:fresh".to_string())));
    }

    #[test]
    fn clear_job_handle_for_pid_is_safe_when_nothing_is_stored() {
        let tracker = tracker_for_test();
        tracker.clear_job_handle_for_pid(FAKE_PID_A);
        tracker.untrack(11);
        assert!(tracker.get_all().is_empty());
    }

    #[test]
    fn set_job_handle_ignores_a_null_handle() {
        let tracker = tracker_for_test();
        tracker.set_job_handle(FAKE_PID_A, std::ptr::null_mut());
        // Nothing was stored, so clearing it must not try to close anything.
        tracker.clear_job_handle_for_pid(FAKE_PID_A);
    }
}

// Contrato do lote B02 (docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md, §13.1).
#[cfg(test)]
#[path = "__contract__/b02_tracker_contract_tests.rs"]
mod b02_tracker_contract_tests;

// Ideia 74 (02/12/2026): fechar a conta conferia só "é um Roblox vivo". Se o
// cliente dela tinha saído e outro (de outra conta, aberto pelo site) herdou o
// PID, fechar a conta fechava o cliente errado. Agora vale também a hora de
// criação do processo.
#[cfg(test)]
mod reused_pid_tests {
    use super::*;

    /// Captura de janela (foto do AFK, Ao vivo do celular): PID que já é de
    /// outro processo (o Windows reaproveitou, até por outro Roblox) não é a
    /// conta; nunca mostrar a janela de outra conta no lugar dela.
    #[test]
    fn the_current_pid_is_only_the_process_that_was_tracked() {
        let tracker = ProcessTracker::new();
        tracked(&tracker, 1, 4_000_000_011, Some(100));
        tracked(&tracker, 2, 4_000_000_012, None);
        assert_eq!(tracker.current_pid_with(1, |_| Some(100)), Some(4_000_000_011));
        assert_eq!(tracker.current_pid_with(1, |_| Some(200)), None, "the PID now belongs to another process");
        assert_eq!(tracker.current_pid_with(1, |_| None), Some(4_000_000_011), "unreadable: the PID alone, as before");
        assert_eq!(tracker.current_pid_with(2, |_| Some(200)), Some(4_000_000_012), "nothing recorded: the PID alone");
        assert_eq!(tracker.current_pid_with(3, |_| Some(100)), None);
    }

    /// As duas capturas de janela de conta perguntam pelo processo, não só
    /// pelo PID.
    #[test]
    fn window_captures_check_the_process_not_just_the_pid() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let snapshot = std::fs::read_to_string(root.join("commands/window_snapshot.rs")).unwrap();
        let body = snapshot.split("#[cfg(test)]").next().unwrap();
        assert!(body.contains("tracker().current_pid(user_id)") && !body.contains("get_pid("), "window_snapshot");
        // O acesso remoto só existe na PRO (o repositório aberto não o tem).
        if let Ok(remote) = std::fs::read_to_string(root.join("commands/phone_remote.rs")) {
            let window = remote.split("fn phone_live_window(").nth(1).unwrap();
            let window = &window[..window.find("\n}\n").unwrap()];
            assert!(window.contains("tracker().current_pid(user_id)") && !window.contains("get_pid("), "phone_live_window");
        }
    }

    fn tracked(tracker: &ProcessTracker, user_id: i64, pid: u32, started_ms: Option<i64>) {
        tracker.insert_tracked(TrackedProcess {
            pid,
            user_id,
            browser_tracker_id: String::new(),
            version_id: None,
            adopted: false,
            started_ms,
        });
    }

    #[test]
    fn the_same_process_needs_the_same_start_time_when_both_are_known() {
        assert!(same_process(Some(1_000), Some(1_000)));
        assert!(!same_process(Some(1_000), Some(2_000)), "another process got the PID");
        assert!(same_process(None, Some(2_000)), "nothing recorded: the PID alone, as before");
        assert!(same_process(Some(1_000), None), "unreadable now: the PID alone, as before");
    }

    #[test]
    fn cleanup_forgets_an_account_whose_pid_now_belongs_to_another_process() {
        let tracker = ProcessTracker::new();
        tracked(&tracker, 1, 4_000_000_001, Some(100));
        tracked(&tracker, 2, 4_000_000_002, Some(200));
        tracked(&tracker, 3, 4_000_000_003, None);
        let alive = [4_000_000_001, 4_000_000_002, 4_000_000_003];
        // Conta 2: o PID está vivo, mas o processo nasceu em outra hora.
        let created = |pid: u32| match pid {
            4_000_000_001 => Some(100),
            4_000_000_002 => Some(999),
            _ => Some(300),
        };
        let gone = tracker.cleanup_dead_processes_with(&alive, created);
        assert_eq!(gone, vec![2]);
        assert_eq!(tracker.get_pid(1), Some(4_000_000_001));
        assert_eq!(tracker.get_pid(2), None);
        assert_eq!(tracker.get_pid(3), Some(4_000_000_003), "no time recorded: kept, like before");
    }

    #[test]
    fn closing_an_account_never_kills_a_pid_another_process_inherited() {
        let tracker = ProcessTracker::new();
        // O próprio processo do teste: vivo, mas não é Roblox; e uma hora
        // anotada que não bate. Nos dois casos a conta é só esquecida.
        let pid = std::process::id();
        tracked(&tracker, 7, pid, Some(1));
        assert!(tracker.forget_if_gone(7, pid));
        assert_eq!(tracker.get_pid(7), None);
    }

    #[test]
    fn tracking_reads_the_start_time_of_the_process() {
        let tracker = ProcessTracker::new();
        let pid = std::process::id();
        tracker.track_with_version(9, pid, String::new(), None);
        let started = tracker.get_all().into_iter().find(|c| c.user_id == 9).and_then(|c| c.started_ms);
        assert!(started.is_some(), "the test process has a start time");
        assert_eq!(started, process_created_ms(pid));
    }
}

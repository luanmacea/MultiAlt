// Teto de memória que libera RAM antes de fechar o cliente. Ver
// docs/features/watcher.md ("Teto de memória").
//
// Cada cliente **que o app abriu** pode ter um limite de memória: o padrão de
// todos (`Optimization.MemoryLimit`, MB, 0 = sem limite) ou o da conta (campo
// `MemoryLimit`, que a lista "Em jogo" da página Session grava). Passou do
// limite: primeiro o app pede ao Windows para tirar da RAM o que o cliente não
// está usando (`trim_working_set`, em platform/windows). Só se continuar acima
// um minuto depois **e** a opção própria de fechar estiver ligada
// (`Optimization.CloseOverMemoryLimit`, desligada por padrão), o cliente é
// fechado. Sem ela, o app pede de novo — no máximo a cada 5 minutos, e só com
// o cliente acima por um minuto seguido (histerese: nunca libera em laço). Até
// 11/10/2026 a opção era o "Close If Memory Low" do Watcher, que liga também a
// regra de memória baixa — coisa sem relação; agora as duas são separadas.
//
// Nunca toca cliente aberto pelo site (adotado), nem a janela que a pessoa está
// usando agora. A leitura de memória é a **memória privada** (o número da coluna
// "Memória" do Gerenciador de Tarefas, `get_process_memory_mb`), a mesma que a
// tela mostra e a mesma do Watcher.
//
// O pedido ao Windows só existe com a feature `memory-trim`; sem ela, o teto
// inteiro fica desligado e a tela não mostra a opção.
//
// **Grátis nas duas builds** desde 05/12/2026 (decisão do dono; foi PRO de
// 13/11 a 05/12/2026, `ProFeature::MemoryLimit`): o arquivo e a `memory-trim`
// entram pelo `standard`, e nenhum passo pede licença. Os limites gravados na
// época do PRO (INI e campo da conta) valem como estão.

/// Carência de um cliente recém-aberto: carregando, a memória sobe e desce.
const MEMORY_STARTUP_GRACE_MS: i64 = 30_000;
/// Depois de liberar, quanto esperar antes de conferir de novo (e fechar, se a
/// opção estiver ligada e o cliente continuar acima o tempo todo).
const MEMORY_TRIM_GRACE_MS: i64 = 60_000;
/// Intervalo mínimo entre duas liberações do mesmo cliente. Até 11/10/2026 era
/// um minuto, e com a leitura errada (working set inteiro, ver
/// `get_process_memory_mb`) o cliente nunca ficava abaixo: liberava em laço.
const MEMORY_RETRIM_INTERVAL_MS: i64 = 300_000;
/// Depois de uma liberação, quanto tempo seguido acima do limite antes de
/// liberar de novo (um pico curto não conta).
const MEMORY_RETRIM_SUSTAIN_MS: i64 = 60_000;
/// Limite mínimo aceito: abaixo disso o cliente nem joga, e o app ficaria
/// pedindo para liberar memória o tempo todo.
const MEMORY_LIMIT_MIN_MB: u64 = 256;
const MEMORY_LIMIT_MAX_MB: u64 = 65_536;

// ── Corte agendado (lote de referência, item 11; spec, resposta 6) ──
//
// Com o teto ligado (a chave opt-in de sempre; nenhuma chave nova liga sozinha),
// o app também corta a memória de cada cliente que abriu num intervalo fixo, como
// a referência: a reclamação era que a memória começa baixa e volta a subir. O
// intervalo é só um valor (`Optimization.MemoryTrimEveryMinutes`, vazio = 30,
// `0` = só o agendado desligado). Os tempos vêm da referência
// (`src-tauri/src/instances/limits.rs`): primeiro corte 120 s depois de abrir,
// corte recusado tenta de novo em 60 s, leituras de "depois" a 10, 60 e 300 s.
// Teto e agendado dividem o "último corte" do cliente: nunca cortam duas vezes
// seguidas. O agendado nunca fecha cliente.

/// Intervalo padrão: o do preset "Balanced" da referência (o padrão base dele é 0).
const MEMORY_TRIM_EVERY_DEFAULT_MIN: u64 = 30;
const MEMORY_TRIM_EVERY_MIN_MIN: u64 = 1;
const MEMORY_TRIM_EVERY_MAX_MIN: u64 = 1440;
/// Primeiro corte agendado: 120 s depois de o cliente abrir.
const SCHEDULED_FIRST_TRIM_MS: i64 = 120_000;
/// Windows recusou o corte agendado: tenta de novo em 1 min.
const SCHEDULED_RETRY_MS: i64 = 60_000;
/// Leituras da memória depois de um corte agendado (segundos).
const TRIM_FOLLOW_SECS: [u64; 3] = [10, 60, 300];

/// O intervalo escrito no INI, em minutos: vazio/ilegível = 30, `0` = desligado,
/// o resto entre 1 e 1440 (0.5 vira 1).
fn parse_trim_every(raw: &str) -> u64 {
    let raw = raw.trim();
    let Ok(value) = raw.parse::<f64>() else {
        return MEMORY_TRIM_EVERY_DEFAULT_MIN;
    };
    if !value.is_finite() || value < 0.0 {
        return MEMORY_TRIM_EVERY_DEFAULT_MIN;
    }
    if value == 0.0 {
        return 0;
    }
    (value.round() as u64).clamp(MEMORY_TRIM_EVERY_MIN_MIN, MEMORY_TRIM_EVERY_MAX_MIN)
}

/// Só os clientes que o app abriu: o aberto pelo site (adotado) nunca é cortado.
fn launched_clients(processes: impl IntoIterator<Item = (i64, u32, bool)>) -> Vec<(i64, u32)> {
    processes
        .into_iter()
        .filter(|(_, _, adopted)| !adopted)
        .map(|(user_id, pid, _)| (user_id, pid))
        .collect()
}

/// O pedido ao Windows existe neste binário?
fn memory_trim_supported() -> bool {
    cfg!(all(target_os = "windows", feature = "memory-trim"))
}

/// O teto roda nesta passada? Precisa do pedido ao Windows no binário.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn memory_ceiling_runs(trim_supported: bool) -> bool {
    trim_supported
}

/// Um valor de limite escrito (INI ou campo da conta): `Some(0)` = sem limite,
/// `Some(mb)` = limite, `None` = vazio ou ilegível.
fn parse_memory_limit(raw: &str) -> Option<u64> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if raw.eq_ignore_ascii_case("off") {
        return Some(0);
    }
    let mb = raw.parse::<u64>().ok()?;
    Some(if mb == 0 {
        0
    } else {
        mb.clamp(MEMORY_LIMIT_MIN_MB, MEMORY_LIMIT_MAX_MB)
    })
}

/// O limite que vale para a conta: o campo dela vence; sem ele, o padrão.
/// `None` = sem limite.
fn effective_memory_limit(account_field: Option<&str>, default_raw: &str) -> Option<u64> {
    let own = account_field.and_then(parse_memory_limit);
    let mb = own.or_else(|| parse_memory_limit(default_raw)).unwrap_or(0);
    (mb > 0).then_some(mb)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MemoryAction {
    Nothing,
    /// Pedir ao Windows para liberar a memória do cliente.
    Trim,
    /// O corte agendado chegou (só com limite e intervalo ligados).
    ScheduledTrim,
    /// Continuou acima depois de liberar, e fechar está permitido.
    Close,
}

/// O acompanhamento de um cliente.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MemoryWatch {
    pid: u32,
    first_seen_ms: i64,
    /// Quando o app pediu para liberar pela última vez. Fica guardado mesmo
    /// depois de a memória voltar para baixo: é dele que conta o intervalo
    /// mínimo até a próxima liberação.
    trimmed_at_ms: Option<i64>,
    /// Desde quando a memória está acima do limite sem parar (`None` = abaixo).
    over_since_ms: Option<i64>,
    /// Quando vence o próximo corte agendado (`None` = fora do agendamento).
    next_scheduled_ms: Option<i64>,
    /// O intervalo com que o cliente entrou no agendamento (para avisar a troca).
    scheduled_every_min: Option<u64>,
    /// Leituras de "depois" pendentes do último corte agendado: (segundos, quando).
    follow: Vec<(u64, i64)>,
    /// A memória na hora do último corte agendado.
    before_mb: Option<u64>,
}

/// O cliente deste retrato já foi liberado pelo teto (neste PID)? O "Close If
/// Memory Low" do Watcher não o julga: depois de liberar, a memória fica baixa
/// até o jogo precisar de novo, e a regra fecharia um cliente saudável.
fn view_was_trimmed(view: Option<&ClientMemoryView>) -> bool {
    view.is_some_and(|v| v.trimmed_at_ms.is_some())
}

/// `view_was_trimmed` do cliente da conta agora (para o Watcher).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn client_memory_was_trimmed(user_id: i64) -> bool {
    view_was_trimmed(client_memory_of(user_id).as_ref())
}

impl MemoryWatch {
    fn new(pid: u32, now_ms: i64) -> Self {
        Self {
            pid,
            first_seen_ms: now_ms,
            trimmed_at_ms: None,
            over_since_ms: None,
            next_scheduled_ms: None,
            scheduled_every_min: None,
            follow: Vec::new(),
            before_mb: None,
        }
    }

    /// Qualquer corte (teto ou agendado) em `now_ms` empurra o próximo agendado
    /// para um intervalo inteiro depois: os dois nunca cortam em seguida.
    fn push_schedule_after_trim(&mut self, now_ms: i64, every_min: u64) {
        if self.next_scheduled_ms.is_some() && every_min > 0 {
            self.next_scheduled_ms = Some(now_ms + minutes_ms(every_min));
        }
    }

    /// O resultado do corte agendado: certo marca o cliente como cortado (o
    /// Watcher não o julga por memória baixa) e agenda as leituras de "depois";
    /// recusado tenta de novo em 1 min.
    fn scheduled_trim_done(&mut self, now_ms: i64, every_min: u64, before_mb: u64, ok: bool) {
        if ok {
            self.trimmed_at_ms = Some(now_ms);
            self.next_scheduled_ms = Some(now_ms + minutes_ms(every_min));
            self.before_mb = Some(before_mb);
            self.follow = TRIM_FOLLOW_SECS.iter().map(|&secs| (secs, now_ms + secs as i64 * 1000)).collect();
        } else {
            self.next_scheduled_ms = Some(now_ms + SCHEDULED_RETRY_MS);
        }
    }
}

fn minutes_ms(minutes: u64) -> i64 {
    minutes as i64 * 60_000
}

/// O agendado de uma passada: entra/sai do agendamento e diz se o corte venceu.
/// Nunca corta a janela em uso (espera ela sair da frente) e nunca fecha nada.
fn memory_schedule_step(
    watch: &mut MemoryWatch,
    now_ms: i64,
    memory_mb: Option<u64>,
    limit_mb: Option<u64>,
    in_use: bool,
    every_min: u64,
) -> MemoryAction {
    if limit_mb.is_none() || every_min == 0 {
        watch.next_scheduled_ms = None;
        watch.scheduled_every_min = None;
        return MemoryAction::Nothing;
    }
    if watch.scheduled_every_min != Some(every_min) {
        // Entrou agora (ou o intervalo mudou): o primeiro corte espera 120 s do
        // cliente aberto e um intervalo inteiro depois do último corte.
        let first = watch.first_seen_ms + SCHEDULED_FIRST_TRIM_MS;
        let after_last = watch.trimmed_at_ms.map_or(first, |t| t + minutes_ms(every_min));
        watch.next_scheduled_ms = Some(first.max(after_last));
        watch.scheduled_every_min = Some(every_min);
    }
    let Some(due) = watch.next_scheduled_ms else {
        return MemoryAction::Nothing;
    };
    if now_ms < due || in_use || memory_mb.is_none() {
        return MemoryAction::Nothing;
    }
    MemoryAction::ScheduledTrim
}

/// A decisão de uma passada para um cliente. `in_use`: é a janela que a
/// pessoa está usando agora (nunca é tocada; o estado fica como estava).
fn memory_ceiling_step(
    watch: &mut MemoryWatch,
    now_ms: i64,
    memory_mb: Option<u64>,
    limit_mb: Option<u64>,
    in_use: bool,
    close_allowed: bool,
) -> MemoryAction {
    let (Some(memory), Some(limit)) = (memory_mb, limit_mb) else {
        // Sem leitura ou sem limite: a subida acaba, a última liberação fica
        // (tirar e pôr o limite de volta não libera de novo na hora).
        watch.over_since_ms = None;
        return MemoryAction::Nothing;
    };
    if now_ms.saturating_sub(watch.first_seen_ms) < MEMORY_STARTUP_GRACE_MS {
        return MemoryAction::Nothing;
    }
    if memory <= limit {
        watch.over_since_ms = None;
        return MemoryAction::Nothing;
    }
    let over_since = *watch.over_since_ms.get_or_insert(now_ms);
    if in_use {
        return MemoryAction::Nothing;
    }
    let Some(trimmed_at) = watch.trimmed_at_ms else {
        // Primeira vez acima: libera.
        watch.trimmed_at_ms = Some(now_ms);
        return MemoryAction::Trim;
    };
    let since_trim = now_ms.saturating_sub(trimmed_at);
    if trimmed_at >= over_since {
        // Liberou nesta subida e continua acima desde então.
        if since_trim < MEMORY_TRIM_GRACE_MS {
            return MemoryAction::Nothing;
        }
        if close_allowed {
            return MemoryAction::Close;
        }
    }
    // Liberar de novo (sem a opção de fechar, ou numa subida nova depois de uma
    // liberação antiga): só com a subida durando e o intervalo mínimo passado.
    if now_ms.saturating_sub(over_since) >= MEMORY_RETRIM_SUSTAIN_MS && since_trim >= MEMORY_RETRIM_INTERVAL_MS {
        watch.trimmed_at_ms = Some(now_ms);
        return MemoryAction::Trim;
    }
    MemoryAction::Nothing
}

// O que a tela recebe de cada cliente (`ClientMemoryView`) mora em launch.rs,
// ao lado do `RunningInstance`: existe nas duas builds (na grátis é sempre `None`).

/// Um cliente do app nesta passada.
#[derive(Debug, Clone)]
struct MemoryClient {
    user_id: i64,
    pid: u32,
    limit_mb: Option<u64>,
}

/// O que o monitor precisa do sistema (dublê nos testes).
trait MemoryOs {
    fn memory_mb(&self, pid: u32) -> Option<u64>;
    fn foreground_pid(&self) -> Option<u32>;
    fn trim(&self, pid: u32) -> bool;
    /// Fecha o cliente da conta (o mesmo `kill_for_user` do Watcher).
    fn close(&self, user_id: i64) -> bool;
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum MemoryNotice {
    Trimmed { user_id: i64, memory_mb: u64, limit_mb: u64, ok: bool },
    Closed { user_id: i64, memory_mb: u64, limit_mb: u64 },
    /// O cliente entrou no agendamento (ou o intervalo mudou).
    Scheduled { user_id: i64, every_min: u64, next_in_min: u64 },
    /// Corte agendado feito (`ok`) ou recusado pelo Windows.
    ScheduledTrimmed { user_id: i64, before_mb: u64, ok: bool },
    /// Leitura `secs` segundos depois do corte agendado.
    AfterTrim { user_id: i64, before_mb: u64, after_mb: u64, secs: u64 },
}

#[derive(Default)]
struct MemoryCeilingMonitor {
    watches: HashMap<i64, MemoryWatch>,
    views: HashMap<i64, ClientMemoryView>,
}

impl MemoryCeilingMonitor {
    fn tick(
        &mut self,
        os: &impl MemoryOs,
        clients: &[MemoryClient],
        close_allowed: bool,
        trim_every_min: u64,
        now_ms: i64,
    ) -> Vec<MemoryNotice> {
        let present: HashSet<i64> = clients.iter().map(|c| c.user_id).collect();
        self.watches.retain(|uid, _| present.contains(uid));
        self.views.retain(|uid, _| present.contains(uid));
        let foreground = os.foreground_pid();
        let mut notices = Vec::new();
        for client in clients {
            let watch = self
                .watches
                .entry(client.user_id)
                .or_insert_with(|| MemoryWatch::new(client.pid, now_ms));
            if watch.pid != client.pid {
                *watch = MemoryWatch::new(client.pid, now_ms);
            }
            let memory = os.memory_mb(client.pid);
            let in_use = foreground == Some(client.pid);
            // Leituras de "depois" do último corte agendado que venceram.
            if !watch.follow.is_empty() {
                let before_mb = watch.before_mb.unwrap_or(0);
                let (due, later): (Vec<_>, Vec<_>) = watch.follow.iter().partition(|(_, at)| *at <= now_ms);
                watch.follow = later;
                if let Some(after_mb) = memory {
                    for (secs, _) in due {
                        notices.push(MemoryNotice::AfterTrim { user_id: client.user_id, before_mb, after_mb, secs });
                    }
                }
            }
            let was_scheduled = watch.scheduled_every_min;
            // Um corte por passada: o teto primeiro; sem ele, o agendado.
            let mut action =
                memory_ceiling_step(watch, now_ms, memory, client.limit_mb, in_use, close_allowed);
            let schedule = memory_schedule_step(watch, now_ms, memory, client.limit_mb, in_use, trim_every_min);
            if action == MemoryAction::Nothing {
                action = schedule;
            }
            if let (Some(every_min), true) = (watch.scheduled_every_min, watch.scheduled_every_min != was_scheduled) {
                let next_ms = watch.next_scheduled_ms.unwrap_or(now_ms).saturating_sub(now_ms).max(0);
                notices.push(MemoryNotice::Scheduled {
                    user_id: client.user_id,
                    every_min,
                    next_in_min: ((next_ms + 59_999) / 60_000) as u64,
                });
            }
            let (memory_mb, limit_mb) = (memory.unwrap_or(0), client.limit_mb.unwrap_or(0));
            match action {
                MemoryAction::Nothing => {}
                MemoryAction::ScheduledTrim => {
                    let ok = os.trim(client.pid);
                    watch.scheduled_trim_done(now_ms, trim_every_min, memory_mb, ok);
                    notices.push(MemoryNotice::ScheduledTrimmed { user_id: client.user_id, before_mb: memory_mb, ok });
                }
                MemoryAction::Trim => {
                    watch.push_schedule_after_trim(now_ms, trim_every_min);
                    let ok = os.trim(client.pid);
                    notices.push(MemoryNotice::Trimmed {
                        user_id: client.user_id,
                        memory_mb,
                        limit_mb,
                        ok,
                    });
                }
                MemoryAction::Close => {
                    if os.close(client.user_id) {
                        notices.push(MemoryNotice::Closed {
                            user_id: client.user_id,
                            memory_mb,
                            limit_mb,
                        });
                        self.watches.remove(&client.user_id);
                        self.views.remove(&client.user_id);
                        continue;
                    }
                }
            }
            let over = matches!((memory, client.limit_mb), (Some(m), Some(l)) if m > l);
            let trimmed_at_ms = self.watches.get(&client.user_id).and_then(|w| w.trimmed_at_ms);
            self.views.insert(
                client.user_id,
                ClientMemoryView {
                    memory_mb: memory,
                    limit_mb: client.limit_mb,
                    over,
                    trimmed_at_ms,
                },
            );
        }
        notices
    }
}

/// Linha da Depuração de um aviso: (nível, frase). O agendamento e as leituras
/// de "depois" são `debug` (detalhe para o suporte, nunca contam como problema);
/// o corte agendado feito é `info`, o recusado é `warn`.
fn memory_console_line(notice: &MemoryNotice) -> (&'static str, LogMsg) {
    match notice {
        MemoryNotice::Trimmed { memory_mb, limit_mb, ok: true, .. } => (
            "info",
            log_msg!(
                "Memory at {{memory}} MB, above the {{limit}} MB limit: asked Windows to free some",
                memory = *memory_mb,
                limit = *limit_mb
            ),
        ),
        MemoryNotice::Trimmed { memory_mb, limit_mb, ok: false, .. } => (
            "info",
            log_msg!(
                "Memory at {{memory}} MB, above the {{limit}} MB limit: Windows refused to free it",
                memory = *memory_mb,
                limit = *limit_mb
            ),
        ),
        MemoryNotice::Closed { memory_mb, limit_mb, .. } => (
            "warn",
            log_msg!(
                "Client closed: memory stayed at {{memory}} MB, above the {{limit}} MB limit, after freeing",
                memory = *memory_mb,
                limit = *limit_mb
            ),
        ),
        MemoryNotice::Scheduled { every_min, next_in_min, .. } => (
            "debug",
            log_msg!(
                "Memory trim scheduled every {{minutes}} min (next in {{next}} min)",
                minutes = *every_min,
                next = *next_in_min
            ),
        ),
        MemoryNotice::ScheduledTrimmed { before_mb, ok: true, .. } => (
            "info",
            log_msg!("Scheduled memory trim: {{before}} MB before", before = *before_mb),
        ),
        MemoryNotice::ScheduledTrimmed { before_mb, ok: false, .. } => (
            "warn",
            log_msg!("Scheduled memory trim: Windows refused it ({{before}} MB)", before = *before_mb),
        ),
        MemoryNotice::AfterTrim { before_mb, after_mb, secs, .. } => (
            "debug",
            log_msg!(
                "Memory {{secs}} s after the trim: {{after}} MB (was {{before}} MB)",
                secs = *secs,
                after = *after_mb,
                before = *before_mb
            ),
        ),
    }
}

/// Último retrato, para o `get_running_instances`.
static CLIENT_MEMORY_VIEWS: LazyLock<Mutex<HashMap<i64, ClientMemoryView>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn client_memory_of(user_id: i64) -> Option<ClientMemoryView> {
    CLIENT_MEMORY_VIEWS.lock().ok()?.get(&user_id).cloned()
}

#[cfg(target_os = "windows")]
struct WindowsMemoryOs;

#[cfg(target_os = "windows")]
impl MemoryOs for WindowsMemoryOs {
    fn memory_mb(&self, pid: u32) -> Option<u64> {
        platform::windows::get_process_memory_mb(pid)
    }
    fn foreground_pid(&self) -> Option<u32> {
        platform::windows::window_pid(platform::windows::get_foreground_hwnd())
    }
    fn trim(&self, pid: u32) -> bool {
        platform::windows::trim_working_set(pid)
    }
    fn close(&self, user_id: i64) -> bool {
        platform::windows::tracker().close_unhealthy(user_id)
    }
}

#[cfg(target_os = "windows")]
static MEMORY_CEILING_MONITOR: LazyLock<Mutex<MemoryCeilingMonitor>> =
    LazyLock::new(|| Mutex::new(MemoryCeilingMonitor::default()));

/// Pode fechar o cliente que continua acima do limite depois de liberar?
/// `Optimization.CloseOverMemoryLimit`, desligado por padrão, ao lado do
/// limite. Não depende do Watcher: o teto roda com ele desligado, e o "Close
/// If Memory Low" dele é outra regra (memória **baixa**, cliente travado).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn memory_close_allowed(settings: &SettingsStore) -> bool {
    settings.get_bool("Optimization", "CloseOverMemoryLimit")
}

/// Uma passada (no laço do monitor de quedas, a cada 2 s). Só clientes que o
/// app abriu; sem cliente, só lê o tracker.
#[cfg(target_os = "windows")]
fn memory_ceiling_pass(app: &tauri::AppHandle) -> Vec<MemoryNotice> {
    if !memory_ceiling_runs(memory_trim_supported()) {
        // Sem o pedido ao Windows no binário: nada a acompanhar.
        if let Ok(mut monitor) = MEMORY_CEILING_MONITOR.lock() {
            *monitor = MemoryCeilingMonitor::default();
        }
        if let Ok(mut views) = CLIENT_MEMORY_VIEWS.lock() {
            views.clear();
        }
        return Vec::new();
    }
    let launched = launched_clients(
        platform::windows::tracker()
            .get_all()
            .into_iter()
            .map(|process| (process.user_id, process.pid, process.adopted)),
    );
    let settings = app.state::<SettingsStore>();
    let default_raw = settings.get_string("Optimization", "MemoryLimit");
    // Corte agendado: só um valor (vazio = 30 min); quem liga é o limite acima.
    let trim_every_min = parse_trim_every(&settings.get_string("Optimization", "MemoryTrimEveryMinutes"));
    let close_allowed = memory_close_allowed(&settings);
    let fields: HashMap<i64, String> = if launched.is_empty() {
        HashMap::new()
    } else {
        let group_defaults = data::accounts::GroupDefaults::load(&settings);
        app.state::<AccountStore>()
            .get_all()
            .unwrap_or_default()
            .into_iter()
            // Com os padrões do grupo da conta por baixo (group_defaults.rs).
            .filter_map(|a| group_defaults.resolve(&a).get("MemoryLimit").map(|v| (a.user_id, v.clone())))
            .collect()
    };
    let clients: Vec<MemoryClient> = launched
        .into_iter()
        .map(|(user_id, pid)| MemoryClient {
            user_id,
            pid,
            limit_mb: effective_memory_limit(fields.get(&user_id).map(String::as_str), &default_raw),
        })
        .collect();
    let Ok(mut monitor) = MEMORY_CEILING_MONITOR.lock() else {
        return Vec::new();
    };
    let notices = monitor.tick(&WindowsMemoryOs, &clients, close_allowed, trim_every_min, now_ms());
    if let Ok(mut views) = CLIENT_MEMORY_VIEWS.lock() {
        *views = monitor.views.clone();
    }
    notices
}

#[cfg(target_os = "windows")]
pub(crate) async fn memory_ceiling_tick(app: &tauri::AppHandle) {
    let handle = app.clone();
    let notices = tokio::task::spawn_blocking(move || memory_ceiling_pass(&handle))
        .await
        .unwrap_or_default();
    for notice in &notices {
        match notice {
            MemoryNotice::Trimmed { user_id, .. }
            | MemoryNotice::Scheduled { user_id, .. }
            | MemoryNotice::ScheduledTrimmed { user_id, .. }
            | MemoryNotice::AfterTrim { user_id, .. } => {
                let (level, line) = memory_console_line(notice);
                emit_launch_log(app, *user_id, level, "memory", line);
            }
            MemoryNotice::Closed { user_id, memory_mb, limit_mb } => {
                let _ = app.emit(
                    "roblox-memory-limit",
                    serde_json::json!({
                        "userId": user_id,
                        "memoryMb": memory_mb,
                        "limitMb": limit_mb,
                    }),
                );
                let (level, line) = memory_console_line(notice);
                emit_launch_log(app, *user_id, level, "memory", line);
                notify_webhook(
                    app,
                    WebhookEventKind::MemoryClosed,
                    *user_id,
                    Some(WebhookReason::MemoryOverLimit { memory_mb: *memory_mb, limit_mb: *limit_mb }),
                    webhook_place_of(*user_id),
                );
            }
        }
    }
}

#[cfg(test)]
mod memory_ceiling_tests {
    use super::*;
    use std::cell::RefCell;

    const START: i64 = 1_000_000;
    const AFTER_GRACE: i64 = START + MEMORY_STARTUP_GRACE_MS;

    #[test]
    fn the_group_memory_default_sits_between_the_account_and_the_global_settings() {
        let map = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<HashMap<_, _>>();
        let limit = |own: &[(&str, &str)], group: &[(&str, &str)], default_raw: &str| {
            let f = crate::data::accounts::resolve_group_fields(&map(own), &map(group));
            effective_memory_limit(f.get("MemoryLimit").map(String::as_str), default_raw)
        };
        assert_eq!(limit(&[], &[("MemoryLimit", "1500")], "1024"), Some(1500), "group beats global");
        assert_eq!(limit(&[("MemoryLimit", "3000")], &[("MemoryLimit", "1500")], "1024"), Some(3000), "account beats group");
        assert_eq!(limit(&[], &[], "1024"), Some(1024), "no group default follows global");
    }

    #[test]
    fn the_accounts_own_limit_wins_over_the_default() {
        assert_eq!(effective_memory_limit(Some("2048"), "1024"), Some(2048));
        assert_eq!(effective_memory_limit(None, "1024"), Some(1024));
        assert_eq!(effective_memory_limit(Some(""), "1536"), Some(1536), "empty field follows the default");
    }

    #[test]
    fn zero_or_off_means_no_limit_even_with_a_default() {
        assert_eq!(effective_memory_limit(Some("0"), "1024"), None);
        assert_eq!(effective_memory_limit(Some("off"), "1024"), None);
        assert_eq!(effective_memory_limit(None, "0"), None);
        assert_eq!(effective_memory_limit(None, ""), None, "off by default");
        assert_eq!(effective_memory_limit(Some("garbage"), "abc"), None);
    }

    #[test]
    fn a_limit_is_kept_between_256_mb_and_64_gb() {
        assert_eq!(effective_memory_limit(Some("10"), ""), Some(MEMORY_LIMIT_MIN_MB));
        assert_eq!(effective_memory_limit(Some("999999"), ""), Some(MEMORY_LIMIT_MAX_MB));
    }

    #[test]
    fn over_the_limit_it_frees_memory_first() {
        let mut watch = MemoryWatch::new(7, START);
        assert_eq!(
            memory_ceiling_step(&mut watch, AFTER_GRACE, Some(2500), Some(2048), false, true),
            MemoryAction::Trim
        );
    }

    #[test]
    fn a_client_that_just_opened_is_left_alone() {
        let mut watch = MemoryWatch::new(7, START);
        assert_eq!(
            memory_ceiling_step(&mut watch, START + 5_000, Some(4000), Some(2048), false, true),
            MemoryAction::Nothing
        );
    }

    #[test]
    fn it_closes_only_if_still_over_a_minute_later_and_closing_is_on() {
        let mut watch = MemoryWatch::new(7, START);
        let t0 = AFTER_GRACE;
        assert_eq!(memory_ceiling_step(&mut watch, t0, Some(2500), Some(2048), false, true), MemoryAction::Trim);
        // Dentro da carência depois de liberar: espera.
        assert_eq!(
            memory_ceiling_step(&mut watch, t0 + 30_000, Some(2500), Some(2048), false, true),
            MemoryAction::Nothing
        );
        assert_eq!(
            memory_ceiling_step(&mut watch, t0 + MEMORY_TRIM_GRACE_MS, Some(2500), Some(2048), false, true),
            MemoryAction::Close
        );
    }

    /// Sem a opção de fechar e continuando acima: pede de novo, mas só depois
    /// do intervalo mínimo (5 min) — nunca a cada minuto.
    #[test]
    fn without_the_close_option_it_frees_again_only_after_the_minimum_interval() {
        let mut watch = MemoryWatch::new(7, START);
        let t0 = AFTER_GRACE;
        assert_eq!(memory_ceiling_step(&mut watch, t0, Some(2500), Some(2048), false, false), MemoryAction::Trim);
        let mut t = t0 + 2_000;
        while t < t0 + MEMORY_RETRIM_INTERVAL_MS {
            assert_eq!(
                memory_ceiling_step(&mut watch, t, Some(2500), Some(2048), false, false),
                MemoryAction::Nothing,
                "trimmed again {} ms after the last one",
                t - t0
            );
            t += 2_000;
        }
        assert_eq!(
            memory_ceiling_step(&mut watch, t0 + MEMORY_RETRIM_INTERVAL_MS, Some(2500), Some(2048), false, false),
            MemoryAction::Trim
        );
    }

    /// Liberou e a memória caiu: subir de novo não libera na hora. Só depois de
    /// ficar acima por um tempo seguido **e** de passado o intervalo mínimo.
    #[test]
    fn going_back_over_after_a_trim_waits_for_a_sustained_rise_and_the_interval() {
        let mut watch = MemoryWatch::new(7, START);
        let t0 = AFTER_GRACE;
        memory_ceiling_step(&mut watch, t0, Some(2500), Some(2048), false, true);
        // Liberou e ficou abaixo.
        assert_eq!(
            memory_ceiling_step(&mut watch, t0 + 2_000, Some(400), Some(2048), false, true),
            MemoryAction::Nothing
        );
        assert_eq!(watch.over_since_ms, None);
        assert_eq!(watch.trimmed_at_ms, Some(t0), "the last trim is remembered");
        // Subiu de novo cedo (1 min depois): o intervalo mínimo ainda não passou.
        let mut t = t0 + 60_000;
        while t < t0 + MEMORY_RETRIM_INTERVAL_MS {
            assert_eq!(
                memory_ceiling_step(&mut watch, t, Some(2300), Some(2048), false, true),
                MemoryAction::Nothing,
                "acted {} ms after the last trim",
                t - t0
            );
            t += 2_000;
        }
        // Passou o intervalo e está acima há mais que o tempo seguido: libera
        // (não fecha: esta subida ainda não foi liberada).
        assert_eq!(
            memory_ceiling_step(&mut watch, t0 + MEMORY_RETRIM_INTERVAL_MS, Some(2300), Some(2048), false, true),
            MemoryAction::Trim
        );
    }

    /// Um pico curto depois do intervalo mínimo não basta: a subida tem que
    /// durar o tempo seguido.
    #[test]
    fn a_short_spike_after_the_interval_does_not_trim() {
        let mut watch = MemoryWatch::new(7, START);
        let t0 = AFTER_GRACE;
        memory_ceiling_step(&mut watch, t0, Some(2500), Some(2048), false, true);
        memory_ceiling_step(&mut watch, t0 + 2_000, Some(400), Some(2048), false, true);
        let late = t0 + 10 * 60_000;
        assert_eq!(memory_ceiling_step(&mut watch, late, Some(2300), Some(2048), false, true), MemoryAction::Nothing);
        assert_eq!(
            memory_ceiling_step(&mut watch, late + 20_000, Some(2300), Some(2048), false, true),
            MemoryAction::Nothing
        );
        // Caiu antes de completar: recomeça a contagem.
        memory_ceiling_step(&mut watch, late + 22_000, Some(1900), Some(2048), false, true);
        assert_eq!(
            memory_ceiling_step(&mut watch, late + 24_000, Some(2300), Some(2048), false, true),
            MemoryAction::Nothing
        );
        assert_eq!(
            memory_ceiling_step(
                &mut watch,
                late + 24_000 + MEMORY_RETRIM_SUSTAIN_MS - 2_000,
                Some(2300),
                Some(2048),
                false,
                true
            ),
            MemoryAction::Nothing
        );
        assert_eq!(
            memory_ceiling_step(
                &mut watch,
                late + 24_000 + MEMORY_RETRIM_SUSTAIN_MS,
                Some(2300),
                Some(2048),
                false,
                true
            ),
            MemoryAction::Trim
        );
    }

    /// Voltou a subir depois de liberar, com a opção de fechar ligada: libera
    /// de novo primeiro e só fecha se continuar acima um minuto depois disso.
    #[test]
    fn closing_needs_a_trim_in_the_same_rise() {
        let mut watch = MemoryWatch::new(7, START);
        let t0 = AFTER_GRACE;
        memory_ceiling_step(&mut watch, t0, Some(2500), Some(2048), false, true);
        memory_ceiling_step(&mut watch, t0 + 2_000, Some(400), Some(2048), false, true);
        let back = t0 + 20 * 60_000;
        // Acima de novo: nada até a subida durar; depois libera, não fecha.
        assert_eq!(memory_ceiling_step(&mut watch, back, Some(2500), Some(2048), false, true), MemoryAction::Nothing);
        let retrim = back + MEMORY_RETRIM_SUSTAIN_MS;
        assert_eq!(memory_ceiling_step(&mut watch, retrim, Some(2500), Some(2048), false, true), MemoryAction::Trim);
        assert_eq!(
            memory_ceiling_step(&mut watch, retrim + 30_000, Some(2500), Some(2048), false, true),
            MemoryAction::Nothing
        );
        assert_eq!(
            memory_ceiling_step(&mut watch, retrim + MEMORY_TRIM_GRACE_MS, Some(2500), Some(2048), false, true),
            MemoryAction::Close
        );
    }

    /// Liberou e caiu para baixo antes do minuto: não fecha, mesmo com a
    /// opção ligada e mesmo que volte a subir logo depois.
    #[test]
    fn going_under_after_a_trim_never_closes_without_a_new_trim() {
        let mut watch = MemoryWatch::new(7, START);
        let t0 = AFTER_GRACE;
        memory_ceiling_step(&mut watch, t0, Some(2500), Some(2048), false, true);
        memory_ceiling_step(&mut watch, t0 + 10_000, Some(600), Some(2048), false, true);
        let mut t = t0 + 12_000;
        while t < t0 + MEMORY_RETRIM_INTERVAL_MS {
            assert_eq!(
                memory_ceiling_step(&mut watch, t, Some(2500), Some(2048), false, true),
                MemoryAction::Nothing
            );
            t += 2_000;
        }
    }

    /// A sequência que o dono viu (11/10/2026): o número ficava acima do
    /// limite logo depois de cada liberação. Em 20 min de leituras acima, com
    /// a opção de fechar desligada, o app libera no máximo uma vez a cada 5 min.
    #[test]
    fn a_client_that_stays_over_is_trimmed_at_most_every_five_minutes() {
        let mut watch = MemoryWatch::new(7, START);
        let mut trims = Vec::new();
        let mut t = AFTER_GRACE;
        while t < AFTER_GRACE + 20 * 60_000 {
            if memory_ceiling_step(&mut watch, t, Some(4000), Some(2048), false, false) == MemoryAction::Trim {
                trims.push(t);
            }
            t += 2_000;
        }
        assert_eq!(trims.len(), 4, "{trims:?}");
        for pair in trims.windows(2) {
            assert!(pair[1] - pair[0] >= MEMORY_RETRIM_INTERVAL_MS);
        }
    }

    /// Tirar o limite esquece a subida, mas não a última liberação: pôr de
    /// novo logo depois não libera em seguida.
    #[test]
    fn removing_and_restoring_the_limit_does_not_trim_right_away() {
        let mut watch = MemoryWatch::new(7, START);
        let t0 = AFTER_GRACE;
        memory_ceiling_step(&mut watch, t0, Some(2500), Some(2048), false, false);
        assert_eq!(memory_ceiling_step(&mut watch, t0 + 2_000, Some(2500), None, false, false), MemoryAction::Nothing);
        assert_eq!(watch.over_since_ms, None);
        assert_eq!(
            memory_ceiling_step(&mut watch, t0 + 4_000, Some(2500), Some(2048), false, false),
            MemoryAction::Nothing
        );
    }

    /// O Watcher ("Close If Memory Low") não julga um cliente que o teto
    /// liberou: depois de liberar, a memória fica baixa até o jogo precisar.
    #[test]
    fn a_trimmed_client_is_known_to_the_low_memory_rule() {
        let os = FakeOs {
            memory: HashMap::from([(10, 2500)]),
            ..Default::default()
        };
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        monitor.tick(&os, &clients, false, 0, START);
        assert!(monitor.views[&1].trimmed_at_ms.is_none());
        monitor.tick(&os, &clients, false, 0, AFTER_GRACE);
        assert!(view_was_trimmed(monitor.views.get(&1)));
        assert!(!view_was_trimmed(None));
    }

    /// A leitura vai para a tela a cada passada (a cada 2 s), não só na
    /// primeira: o número da linha "Em jogo" acompanha o cliente.
    #[test]
    fn the_view_follows_every_reading() {
        let mut os = FakeOs {
            memory: HashMap::from([(10, 1200)]),
            ..Default::default()
        };
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        monitor.tick(&os, &clients, false, 0, START);
        assert_eq!(monitor.views[&1].memory_mb, Some(1200));
        os.memory.insert(10, 1350);
        monitor.tick(&os, &clients, false, 0, START + 2_000);
        assert_eq!(monitor.views[&1].memory_mb, Some(1350));
        os.memory.insert(10, 980);
        monitor.tick(&os, &clients, false, 0, AFTER_GRACE + 60_000);
        assert_eq!(monitor.views[&1].memory_mb, Some(980));
    }

    #[test]
    fn the_window_in_use_is_never_touched() {
        let mut watch = MemoryWatch::new(7, START);
        assert_eq!(
            memory_ceiling_step(&mut watch, AFTER_GRACE, Some(4000), Some(2048), true, true),
            MemoryAction::Nothing
        );
        assert_eq!(watch.trimmed_at_ms, None);
    }

    #[test]
    fn without_a_limit_nothing_happens() {
        let mut watch = MemoryWatch::new(7, START);
        assert_eq!(
            memory_ceiling_step(&mut watch, AFTER_GRACE, Some(9000), None, false, true),
            MemoryAction::Nothing
        );
    }

    /// Dublê do sistema: memória por PID, quem está em uso, e o que foi pedido.
    #[derive(Default)]
    struct FakeOs {
        memory: HashMap<u32, u64>,
        foreground: Option<u32>,
        trimmed: RefCell<Vec<u32>>,
        closed: RefCell<Vec<i64>>,
    }

    impl MemoryOs for FakeOs {
        fn memory_mb(&self, pid: u32) -> Option<u64> {
            self.memory.get(&pid).copied()
        }
        fn foreground_pid(&self) -> Option<u32> {
            self.foreground
        }
        fn trim(&self, pid: u32) -> bool {
            self.trimmed.borrow_mut().push(pid);
            true
        }
        fn close(&self, user_id: i64) -> bool {
            self.closed.borrow_mut().push(user_id);
            true
        }
    }

    fn client(user_id: i64, pid: u32, limit: Option<u64>) -> MemoryClient {
        MemoryClient { user_id, pid, limit_mb: limit }
    }

    #[test]
    fn the_monitor_frees_then_closes_only_the_client_over_its_limit() {
        let os = FakeOs {
            memory: HashMap::from([(10, 2500), (20, 900)]),
            ..Default::default()
        };
        let clients = [client(1, 10, Some(2048)), client(2, 20, Some(2048))];
        let mut monitor = MemoryCeilingMonitor::default();
        assert!(monitor.tick(&os, &clients, true, 0, START).is_empty());
        let notices = monitor.tick(&os, &clients, true, 0, AFTER_GRACE);
        assert_eq!(
            notices,
            vec![MemoryNotice::Trimmed { user_id: 1, memory_mb: 2500, limit_mb: 2048, ok: true }]
        );
        assert_eq!(*os.trimmed.borrow(), vec![10]);
        let view = monitor.views.get(&1).cloned().unwrap();
        assert!(view.over);
        assert_eq!(view.memory_mb, Some(2500));
        assert_eq!(view.trimmed_at_ms, Some(AFTER_GRACE));
        assert!(!monitor.views[&2].over);

        let notices = monitor.tick(&os, &clients, true, 0, AFTER_GRACE + MEMORY_TRIM_GRACE_MS);
        assert_eq!(
            notices,
            vec![MemoryNotice::Closed { user_id: 1, memory_mb: 2500, limit_mb: 2048 }]
        );
        assert_eq!(*os.closed.borrow(), vec![1]);
        assert!(!monitor.views.contains_key(&1));
    }

    #[test]
    fn the_monitor_skips_the_window_in_use_and_clients_that_left() {
        let os = FakeOs {
            memory: HashMap::from([(10, 4000)]),
            foreground: Some(10),
            ..Default::default()
        };
        let mut monitor = MemoryCeilingMonitor::default();
        monitor.tick(&os, &[client(1, 10, Some(1024))], true, 0, START);
        assert!(monitor.tick(&os, &[client(1, 10, Some(1024))], true, 0, AFTER_GRACE).is_empty());
        assert!(os.trimmed.borrow().is_empty());
        // A conta fechou: sai do retrato.
        monitor.tick(&os, &[], true, 0, AFTER_GRACE + 2_000);
        assert!(monitor.views.is_empty());
    }

    #[test]
    fn a_new_client_of_the_same_account_gets_a_new_grace() {
        let os = FakeOs {
            memory: HashMap::from([(10, 4000), (11, 4000)]),
            ..Default::default()
        };
        let mut monitor = MemoryCeilingMonitor::default();
        monitor.tick(&os, &[client(1, 10, Some(1024))], true, 0, START);
        assert!(monitor.tick(&os, &[client(1, 11, Some(1024))], true, 0, AFTER_GRACE).is_empty());
    }

    #[test]
    fn the_console_line_says_what_happened() {
        assert_eq!(
            memory_console_line(&MemoryNotice::Trimmed { user_id: 1, memory_mb: 2500, limit_mb: 2048, ok: true }).1.render(),
            "Memory at 2500 MB, above the 2048 MB limit: asked Windows to free some"
        );
        assert!(memory_console_line(&MemoryNotice::Closed { user_id: 1, memory_mb: 2500, limit_mb: 2048 })
            .1
            .render()
            .starts_with("Client closed"));
    }

    #[test]
    fn the_view_reaches_the_screen_in_camel_case() {
        let view = ClientMemoryView {
            memory_mb: Some(1200),
            limit_mb: Some(2048),
            over: false,
            trimmed_at_ms: None,
        };
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["memoryMb"], 1200);
        assert_eq!(json["limitMb"], 2048);
        assert_eq!(json["over"], false);
        assert!(json["trimmedAtMs"].is_null());
    }

    fn temp_settings(tag: &str) -> SettingsStore {
        let nanos = crate::unix_nanos();
        SettingsStore::new(std::env::temp_dir().join(format!("ram-memceil-{tag}-{nanos}.ini")))
    }

    /// Fechar acima do limite tem opção própria, desligada por padrão.
    #[test]
    fn closing_over_the_limit_is_off_by_default() {
        let settings = temp_settings("close-default");
        assert!(!memory_close_allowed(&settings));
    }

    /// Até 11/10/2026 o teto usava o "Close If Memory Low" do Watcher, que
    /// também liga a regra de memória **baixa** (outra coisa). Ligar a regra do
    /// Watcher não deixa mais o teto fechar ninguém.
    #[test]
    fn the_watchers_low_memory_switch_no_longer_allows_closing() {
        let settings = temp_settings("close-watcher");
        settings.set("Watcher", "Enabled", "true").unwrap();
        settings.set("Watcher", "CloseRbxMemory", "true").unwrap();
        assert!(!memory_close_allowed(&settings));
    }

    /// A opção própria vale sozinha: o teto roda com o Watcher desligado, e a
    /// opção mora ao lado do limite, não no Watcher.
    #[test]
    fn the_own_option_allows_closing_even_with_the_watcher_off() {
        let settings = temp_settings("close-own");
        settings.set("Optimization", "CloseOverMemoryLimit", "true").unwrap();
        assert!(memory_close_allowed(&settings));
        settings.set("Optimization", "CloseOverMemoryLimit", "false").unwrap();
        assert!(!memory_close_allowed(&settings));
    }

    /// Grátis desde 05/12/2026: sem licença nenhuma o teto roda, nas duas
    /// builds (a `memory-trim` vem pelo `standard`).
    #[test]
    fn the_memory_ceiling_runs_without_a_license() {
        assert!(memory_ceiling_runs(true));
        assert!(!memory_ceiling_runs(false));
        crate::license::set_test_pro(Some(false));
        assert_eq!(memory_ceiling_runs(memory_trim_supported()), cfg!(target_os = "windows"));
        crate::license::set_test_pro(None);
        let source = include_str!("memory_ceiling.rs");
        assert!(!source.contains(concat!("is_pro", "_active")));
        assert!(!include_str!("../lib.rs").contains("memory_ceiling_free_stub"));
    }

    #[test]
    fn the_memory_ceiling_follows_the_build_feature() {
        assert_eq!(
            memory_trim_supported(),
            cfg!(all(target_os = "windows", feature = "memory-trim"))
        );
    }
}

#[cfg(test)]
mod memory_trim_schedule_tests {
    use super::*;
    use std::cell::RefCell;

    const START: i64 = 5_000_000;
    const EVERY: u64 = 30;
    const EVERY_MS: i64 = 30 * 60_000;

    #[derive(Default)]
    struct Os {
        memory: RefCell<HashMap<u32, u64>>,
        foreground: Option<u32>,
        refuse: bool,
        trimmed: RefCell<Vec<u32>>,
        closed: RefCell<Vec<i64>>,
    }

    impl MemoryOs for Os {
        fn memory_mb(&self, pid: u32) -> Option<u64> {
            self.memory.borrow().get(&pid).copied()
        }
        fn foreground_pid(&self) -> Option<u32> {
            self.foreground
        }
        fn trim(&self, pid: u32) -> bool {
            self.trimmed.borrow_mut().push(pid);
            !self.refuse
        }
        fn close(&self, user_id: i64) -> bool {
            self.closed.borrow_mut().push(user_id);
            true
        }
    }

    fn os_with(pid: u32, mb: u64) -> Os {
        let os = Os::default();
        os.memory.borrow_mut().insert(pid, mb);
        os
    }

    fn client(user_id: i64, pid: u32, limit: Option<u64>) -> MemoryClient {
        MemoryClient { user_id, pid, limit_mb: limit }
    }

    fn scheduled_trims(notices: &[MemoryNotice]) -> usize {
        notices.iter().filter(|n| matches!(n, MemoryNotice::ScheduledTrimmed { .. })).count()
    }

    /// Escrito primeiro (plano, Task 5): depois do corte agendado, o Watcher
    /// ("Close If Memory Low") sabe que o cliente acabou de ser cortado.
    #[test]
    fn a_scheduled_trim_marks_the_client_as_just_trimmed() {
        let os = os_with(10, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        monitor.tick(&os, &clients, false, EVERY, START);
        assert!(!view_was_trimmed(monitor.views.get(&1)));
        let notices = monitor.tick(&os, &clients, false, EVERY, START + SCHEDULED_FIRST_TRIM_MS);
        assert_eq!(scheduled_trims(&notices), 1, "{notices:?}");
        assert!(view_was_trimmed(monitor.views.get(&1)));
    }

    #[test]
    fn only_clients_with_a_memory_limit_are_scheduled() {
        let os = os_with(10, 900);
        os.memory.borrow_mut().insert(20, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        // Conta 1 com limite próprio, conta 2 sem limite nenhum (global 0).
        let clients = [client(1, 10, Some(2048)), client(2, 20, None)];
        let mut t = START;
        while t <= START + 2 * EVERY_MS {
            monitor.tick(&os, &clients, false, EVERY, t);
            t += 2_000;
        }
        assert!(os.trimmed.borrow().iter().all(|&pid| pid == 10), "{:?}", os.trimmed.borrow());
        assert!(!os.trimmed.borrow().is_empty());
        assert!(monitor.watches[&2].next_scheduled_ms.is_none());
    }

    #[test]
    fn the_first_scheduled_trim_waits_120_seconds() {
        let os = os_with(10, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        let mut t = START;
        while t < START + SCHEDULED_FIRST_TRIM_MS {
            assert_eq!(scheduled_trims(&monitor.tick(&os, &clients, false, EVERY, t)), 0, "at {}", t - START);
            t += 2_000;
        }
        assert_eq!(scheduled_trims(&monitor.tick(&os, &clients, false, EVERY, START + SCHEDULED_FIRST_TRIM_MS)), 1);
    }

    #[test]
    fn then_it_repeats_every_interval() {
        let os = os_with(10, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        let first = START + SCHEDULED_FIRST_TRIM_MS;
        monitor.tick(&os, &clients, false, EVERY, START);
        monitor.tick(&os, &clients, false, EVERY, first);
        assert_eq!(monitor.watches[&1].next_scheduled_ms, Some(first + EVERY_MS));
        assert_eq!(scheduled_trims(&monitor.tick(&os, &clients, false, EVERY, first + EVERY_MS - 2_000)), 0);
        assert_eq!(scheduled_trims(&monitor.tick(&os, &clients, false, EVERY, first + EVERY_MS)), 1);
    }

    #[test]
    fn a_failed_scheduled_trim_retries_after_a_minute() {
        let os = Os { refuse: true, ..os_with(10, 900) };
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        let first = START + SCHEDULED_FIRST_TRIM_MS;
        monitor.tick(&os, &clients, false, EVERY, START);
        let notices = monitor.tick(&os, &clients, false, EVERY, first);
        assert!(notices.contains(&MemoryNotice::ScheduledTrimmed { user_id: 1, before_mb: 900, ok: false }), "{notices:?}");
        assert_eq!(monitor.watches[&1].next_scheduled_ms, Some(first + SCHEDULED_RETRY_MS));
        // Recusado não conta como cortado para o Watcher.
        assert!(!view_was_trimmed(monitor.views.get(&1)));
        assert_eq!(scheduled_trims(&monitor.tick(&os, &clients, false, EVERY, first + SCHEDULED_RETRY_MS)), 1);
    }

    #[test]
    fn the_ceiling_and_the_schedule_never_trim_twice_in_a_row() {
        // Teto cortou em T: o agendado empurra para T + intervalo.
        let os = os_with(10, 2500);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        monitor.tick(&os, &clients, false, EVERY, START);
        let t = START + MEMORY_STARTUP_GRACE_MS;
        let notices = monitor.tick(&os, &clients, false, EVERY, t);
        assert!(notices.iter().any(|n| matches!(n, MemoryNotice::Trimmed { .. })), "{notices:?}");
        assert_eq!(monitor.watches[&1].next_scheduled_ms, Some(t + EVERY_MS));
        os.memory.borrow_mut().insert(10, 900);
        let mut now = t + 2_000;
        while now < t + EVERY_MS {
            let notices = monitor.tick(&os, &clients, false, EVERY, now);
            assert!(
                notices.iter().all(|n| !matches!(n, MemoryNotice::ScheduledTrimmed { .. } | MemoryNotice::Trimmed { .. })),
                "{notices:?}"
            );
            now += 10_000;
        }

        // Agendado cortou em T: o teto respeita o intervalo mínimo a partir de T.
        let os = os_with(10, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        monitor.tick(&os, &clients, false, EVERY, START);
        let t = START + SCHEDULED_FIRST_TRIM_MS;
        assert_eq!(scheduled_trims(&monitor.tick(&os, &clients, false, EVERY, t)), 1);
        os.memory.borrow_mut().insert(10, 2500);
        let mut now = t + 2_000;
        while now < t + MEMORY_RETRIM_INTERVAL_MS {
            let notices = monitor.tick(&os, &clients, false, EVERY, now);
            assert!(
                notices.iter().all(|n| !matches!(n, MemoryNotice::Trimmed { .. } | MemoryNotice::ScheduledTrimmed { .. })),
                "trimmed again {} ms after the scheduled trim: {notices:?}",
                now - t
            );
            now += 2_000;
        }
        assert_eq!(os.trimmed.borrow().len(), 1);
    }

    #[test]
    fn the_foreground_and_adopted_clients_are_never_trimmed() {
        let os = Os { foreground: Some(10), ..os_with(10, 900) };
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        let mut t = START;
        while t <= START + EVERY_MS {
            monitor.tick(&os, &clients, false, EVERY, t);
            t += 10_000;
        }
        assert!(os.trimmed.borrow().is_empty());
        // Adotado (aberto pelo site) nunca entra na lista do monitor.
        let launched = launched_clients(vec![(1, 10, false), (2, 20, true)]);
        assert_eq!(launched, vec![(1, 10)]);
    }

    #[test]
    fn the_interval_is_clamped() {
        assert_eq!(parse_trim_every("0.5"), 1);
        assert_eq!(parse_trim_every("5000"), 1440);
        assert_eq!(parse_trim_every(""), 30);
        assert_eq!(parse_trim_every("abc"), 30);
        assert_eq!(parse_trim_every("0"), 0);
        assert_eq!(parse_trim_every(" 15 "), 15);
        assert_eq!(MEMORY_TRIM_EVERY_DEFAULT_MIN, 30);
        assert_eq!((MEMORY_TRIM_EVERY_MIN_MIN, MEMORY_TRIM_EVERY_MAX_MIN), (1, 1440));
        // "0" desliga só o agendado: o teto continua.
        let os = os_with(10, 2500);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        monitor.tick(&os, &clients, false, 0, START);
        let notices = monitor.tick(&os, &clients, false, 0, START + MEMORY_STARTUP_GRACE_MS);
        assert!(matches!(notices.as_slice(), [MemoryNotice::Trimmed { .. }]), "{notices:?}");
        assert!(monitor.watches[&1].next_scheduled_ms.is_none());
    }

    #[test]
    fn after_readings_come_at_10_60_and_300_seconds() {
        let os = os_with(10, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        monitor.tick(&os, &clients, false, EVERY, START);
        let t = START + SCHEDULED_FIRST_TRIM_MS;
        monitor.tick(&os, &clients, false, EVERY, t);
        os.memory.borrow_mut().insert(10, 400);
        let mut after = Vec::new();
        let mut now = t + 2_000;
        while now <= t + 310_000 {
            for n in monitor.tick(&os, &clients, false, EVERY, now) {
                if let MemoryNotice::AfterTrim { user_id, before_mb, after_mb, secs } = n {
                    after.push((user_id, before_mb, after_mb, secs, now - t));
                }
            }
            now += 2_000;
        }
        assert_eq!(after, vec![(1, 900, 400, 10, 10_000), (1, 900, 400, 60, 60_000), (1, 900, 400, 300, 300_000)]);
        assert_eq!(TRIM_FOLLOW_SECS, [10, 60, 300]);
    }

    #[test]
    fn the_schedule_is_announced_once_and_again_when_the_interval_changes() {
        let os = os_with(10, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        let count = |n: &[MemoryNotice]| n.iter().filter(|n| matches!(n, MemoryNotice::Scheduled { .. })).count();
        let first = monitor.tick(&os, &clients, false, EVERY, START);
        assert!(first.contains(&MemoryNotice::Scheduled { user_id: 1, every_min: 30, next_in_min: 2 }), "{first:?}");
        let mut total = 0;
        let mut t = START + 2_000;
        while t < START + 60_000 {
            total += count(&monitor.tick(&os, &clients, false, EVERY, t));
            t += 2_000;
        }
        assert_eq!(total, 0, "announced again without a change");
        let changed = monitor.tick(&os, &clients, false, 5, t);
        assert_eq!(count(&changed), 1, "{changed:?}");
    }

    #[test]
    fn the_scheduled_trim_never_closes_a_client() {
        let os = os_with(10, 900);
        let mut monitor = MemoryCeilingMonitor::default();
        let clients = [client(1, 10, Some(2048))];
        let mut t = START;
        while t <= START + 3 * EVERY_MS {
            monitor.tick(&os, &clients, true, EVERY, t);
            t += 10_000;
        }
        assert!(os.trimmed.borrow().len() >= 3);
        assert!(os.closed.borrow().is_empty());
    }
}

#[cfg(test)]
mod memory_trim_console_tests {
    use super::*;

    #[test]
    fn the_schedule_and_each_trim_have_a_console_line() {
        let (level, msg) = memory_console_line(&MemoryNotice::Scheduled { user_id: 1, every_min: 30, next_in_min: 2 });
        assert_eq!(level, "debug");
        assert_eq!(msg.key(), "Memory trim scheduled every {{minutes}} min (next in {{next}} min)");
        assert_eq!(msg.render(), "Memory trim scheduled every 30 min (next in 2 min)");

        let (level, msg) = memory_console_line(&MemoryNotice::ScheduledTrimmed { user_id: 1, before_mb: 1800, ok: true });
        assert_eq!(level, "info");
        assert_eq!(msg.key(), "Scheduled memory trim: {{before}} MB before");
        assert_eq!(msg.render(), "Scheduled memory trim: 1800 MB before");

        let (level, msg) = memory_console_line(&MemoryNotice::ScheduledTrimmed { user_id: 1, before_mb: 1800, ok: false });
        assert_eq!(level, "warn");
        assert_eq!(msg.key(), "Scheduled memory trim: Windows refused it ({{before}} MB)");

        let (level, msg) =
            memory_console_line(&MemoryNotice::AfterTrim { user_id: 1, before_mb: 1800, after_mb: 700, secs: 60 });
        assert_eq!(level, "debug");
        assert_eq!(msg.key(), "Memory {{secs}} s after the trim: {{after}} MB (was {{before}} MB)");
        assert_eq!(msg.render(), "Memory 60 s after the trim: 700 MB (was 1800 MB)");

        // As linhas do teto continuam com o nível de antes.
        assert_eq!(
            memory_console_line(&MemoryNotice::Trimmed { user_id: 1, memory_mb: 2500, limit_mb: 2048, ok: true }).0,
            "info"
        );
        assert_eq!(memory_console_line(&MemoryNotice::Closed { user_id: 1, memory_mb: 2500, limit_mb: 2048 }).0, "warn");
    }
}

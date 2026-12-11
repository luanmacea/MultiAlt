// Medição de uso das janelas do Roblox (pedido do dono de 17/11/2026,
// docs/features/usage-report.md).
//
// Settings › Privacy & security, "Record usage of Roblox windows"
// (`General.RecordUsage`), **desligada por padrão** e disponível nas duas
// builds. Ligada, a cada ~30 s cada cliente que o app abriu (os de fora, pelo
// site, não: não levam as configurações do app) vira uma leitura: memória do
// Gerenciador de Tarefas, memória confirmada (o que o Windows reserva), CPU em
// threads (fração do PC × threads lógicas, comparável entre PCs) e memória de
// vídeo quando dá para ler (hoje não: ver o doc), com as configurações que
// valiam para ele (FPS, gráficos, janela, FastFlags, teto de memória, perfil e
// prioridade de CPU) e o jogo.
//
// Não suja as médias: passada inteira pulada quando o PC está ocupado com
// outra coisa (a CPU fora do Roblox passa de 25% do PC) e cliente pulado
// enquanto abre ou carrega (fora do jogo, ou aberto há menos de 2 min).
//
// Guarda pouco e local: `RAMUsage.json` na pasta de dados, somas por hora ×
// configuração × jogo (nunca leitura por leitura), 90 dias no máximo, até 2000
// linhas e 512 KB — o que passar sai pelo mais antigo. Gravação a cada 5 min
// (temporário + troca). "Delete measurements" apaga o arquivo.
//
// Só lê: abre cada cliente com o acesso mínimo e lê contadores
// (platform/windows/usage_probe.rs). Nunca pausa, nunca escreve, nunca
// segura o laço do monitor (a passada roda fora dele, em `spawn_blocking`).
//
// Grátis × PRO (`ProFeature::UsageReport`): gravar e apagar valem nas duas;
// o resumo ("12 h recorded") também, para a grátis mostrar quanto já tem. Os
// dados do relatório (`get_usage_data`) são só PRO.

const USAGE_FILE_NAME: &str = "RAMUsage.json";
/// A chave do interruptor (seção `General`). Sem ela, desligado.
const USAGE_SETTING_KEY: &str = "RecordUsage";
const USAGE_FORMAT_VERSION: u32 = 1;
/// Uma leitura a cada 30 s.
const USAGE_SAMPLE_MS: i64 = 30_000;
/// Grava no disco no máximo a cada 5 min (e ao trocar de hora).
const USAGE_FLUSH_MS: i64 = 5 * 60_000;
/// Guarda até 90 dias.
const USAGE_RETENTION_HOURS: i64 = 90 * 24;
/// Teto de linhas (hora × configuração × jogo).
const USAGE_MAX_BUCKETS: usize = 2000;
/// Teto do arquivo.
const USAGE_MAX_FILE_BYTES: usize = 512 * 1024;
/// Quantos PIDs diferentes cada linha lembra (para "≥ 3 janelas").
const USAGE_MAX_PIDS: usize = 12;
/// Cliente aberto há menos que isso ainda está carregando.
const USAGE_LOADING_MS: i64 = 120_000;
/// O PC está ocupado com outra coisa quando a CPU fora do Roblox passa desta
/// fração das threads lógicas (e de 1 thread inteira, para PCs pequenos).
const USAGE_BUSY_SHARE: f64 = 0.25;
const USAGE_BUSY_MIN_THREADS: f64 = 1.0;

/// As configurações que valiam para um cliente na leitura. Vira um id curto
/// (`config_id`) para as linhas não repetirem tudo.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageConfig {
    /// Teto de FPS aplicado (`None` = o do Roblox).
    pub fps: Option<u32>,
    /// Nível de gráficos 1–10; `0` = automático; `None` = o do Roblox.
    pub graphics: Option<u32>,
    /// Tamanho da janela pedido (`None` = o do Roblox, tela cheia ou maximizada).
    pub window: Option<[u32; 2]>,
    /// Impressão das FastFlags aplicadas (8 hex) — `None` = nenhuma.
    pub fast_flags: Option<String>,
    pub fast_flag_count: u32,
    /// Teto de memória que valia (PRO); `None` = sem teto.
    pub memory_limit_mb: Option<u64>,
    /// Perfil de otimização: `normal`, `main` ou `alt` (Auto Rejoin).
    pub profile: String,
    /// Prioridade de CPU (PRO): `high`, `normal`, `low` ou `cap`; `None` = sem controle.
    pub cpu: Option<String>,
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// O id de uma configuração: o mesmo para as mesmas configurações, em
/// qualquer PC e versão (a ordem dos campos é a do struct).
pub fn usage_config_id(config: &UsageConfig) -> String {
    let text = serde_json::to_string(config).unwrap_or_default();
    format!("{:08x}", (fnv1a64(text.as_bytes()) & 0xffff_ffff) as u32)
}

/// A impressão de um conjunto de FastFlags: a mesma para as mesmas chaves e
/// valores, em qualquer ordem.
pub fn fast_flags_fingerprint(flags: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    if flags.is_empty() {
        return None;
    }
    let mut pairs: Vec<(String, String)> = flags.iter().map(|(k, v)| (k.clone(), v.to_string())).collect();
    pairs.sort();
    let text = pairs.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(";");
    Some(format!("{:08x}", (fnv1a64(text.as_bytes()) & 0xffff_ffff) as u32))
}

/// Uma linha: as leituras de uma hora, de uma configuração, num jogo, somadas.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct UsageBucket {
    /// A hora (segundos Unix ÷ 3600).
    pub h: i64,
    /// O id da configuração (`configs`).
    pub c: String,
    /// O jogo (placeId); `0` = não se sabe.
    pub p: i64,
    /// Leituras somadas.
    pub n: u32,
    /// Soma da memória do Gerenciador (MB).
    pub ram: u64,
    /// Soma da memória confirmada (MB).
    pub commit: u64,
    /// Soma da CPU em milésimos de thread.
    pub cpu: u64,
    /// Soma da memória de vídeo (MB) e quantas leituras a tinham.
    pub vram: u64,
    #[serde(rename = "vramN")]
    pub vram_n: u32,
    /// Os PIDs vistos (até `USAGE_MAX_PIDS`).
    pub pids: Vec<u32>,
}

/// O arquivo inteiro (`RAMUsage.json`).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageStore {
    pub v: u32,
    /// Segundos entre leituras (para converter leituras em horas).
    pub sample_secs: u32,
    pub configs: std::collections::BTreeMap<String, UsageConfig>,
    pub buckets: Vec<UsageBucket>,
}

impl Default for UsageStore {
    fn default() -> Self {
        Self {
            v: USAGE_FORMAT_VERSION,
            sample_secs: (USAGE_SAMPLE_MS / 1000) as u32,
            configs: Default::default(),
            buckets: Vec::new(),
        }
    }
}

/// Uma leitura de um cliente, pronta para somar.
#[derive(Debug, Clone, PartialEq)]
pub struct UsageReading {
    pub pid: u32,
    pub ram_mb: u64,
    pub commit_mb: u64,
    /// CPU em threads (0,5 = meia thread lógica).
    pub cpu_threads: f64,
    pub vram_mb: Option<u64>,
    pub place_id: Option<i64>,
    pub config: UsageConfig,
}

/// Soma uma leitura na linha da hora × configuração × jogo.
pub fn usage_add_reading(store: &mut UsageStore, hour: i64, reading: &UsageReading) {
    let id = usage_config_id(&reading.config);
    store.configs.entry(id.clone()).or_insert_with(|| reading.config.clone());
    let place = reading.place_id.unwrap_or(0);
    let index = match store.buckets.iter().position(|b| b.h == hour && b.c == id && b.p == place) {
        Some(i) => i,
        None => {
            store.buckets.push(UsageBucket { h: hour, c: id, p: place, ..Default::default() });
            store.buckets.len() - 1
        }
    };
    let bucket = &mut store.buckets[index];
    bucket.n = bucket.n.saturating_add(1);
    bucket.ram = bucket.ram.saturating_add(reading.ram_mb);
    bucket.commit = bucket.commit.saturating_add(reading.commit_mb);
    bucket.cpu = bucket.cpu.saturating_add((reading.cpu_threads.max(0.0) * 1000.0).round() as u64);
    if let Some(vram) = reading.vram_mb {
        bucket.vram = bucket.vram.saturating_add(vram);
        bucket.vram_n = bucket.vram_n.saturating_add(1);
    }
    if !bucket.pids.contains(&reading.pid) && bucket.pids.len() < USAGE_MAX_PIDS {
        bucket.pids.push(reading.pid);
    }
}

/// Mantém o arquivo pequeno: tira as linhas de mais de 90 dias, as mais antigas
/// além de `max_buckets` e, se ainda passar de `max_bytes`, mais antigas até
/// caber; depois as configurações que nenhuma linha usa.
pub fn usage_prune(store: &mut UsageStore, now_hour: i64, max_buckets: usize, max_bytes: usize) {
    store.buckets.retain(|b| now_hour - b.h < USAGE_RETENTION_HOURS);
    store.buckets.sort_by_key(|b| b.h);
    if store.buckets.len() > max_buckets {
        let extra = store.buckets.len() - max_buckets;
        store.buckets.drain(0..extra);
    }
    loop {
        let size = serde_json::to_string(store).map(|t| t.len()).unwrap_or(0);
        if size <= max_bytes || store.buckets.is_empty() {
            break;
        }
        let drop = (store.buckets.len() / 10).max(1);
        store.buckets.drain(0..drop);
    }
    let used: std::collections::HashSet<&str> = store.buckets.iter().map(|b| b.c.as_str()).collect();
    let keep: std::collections::BTreeMap<String, UsageConfig> =
        store.configs.iter().filter(|(id, _)| used.contains(id.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
    store.configs = keep;
}

/// O que as duas builds mostram: quanto já foi medido.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    /// O interruptor está ligado.
    pub enabled: bool,
    /// Leituras guardadas (somando todas as janelas).
    pub samples: u64,
    /// Horas de janela medidas (leituras × 30 s).
    pub window_hours: f64,
    /// Horas do relógio com alguma leitura.
    pub hours: u32,
    pub configs: u32,
    pub games: u32,
    /// Primeira e última hora (segundos Unix); `None` sem dado.
    pub first_at: Option<i64>,
    pub last_at: Option<i64>,
}

pub fn usage_summary(store: &UsageStore, enabled: bool) -> UsageSummary {
    let samples: u64 = store.buckets.iter().map(|b| b.n as u64).sum();
    let hours: std::collections::HashSet<i64> = store.buckets.iter().map(|b| b.h).collect();
    let games: std::collections::HashSet<i64> = store.buckets.iter().filter(|b| b.p != 0).map(|b| b.p).collect();
    UsageSummary {
        enabled,
        samples,
        window_hours: (samples as f64 * store.sample_secs.max(1) as f64 / 3600.0 * 10.0).round() / 10.0,
        hours: hours.len() as u32,
        configs: store.configs.len() as u32,
        games: games.len() as u32,
        first_at: store.buckets.iter().map(|b| b.h).min().map(|h| h * 3600),
        last_at: store.buckets.iter().map(|b| b.h).max().map(|h| h * 3600),
    }
}

/// O PC está ocupado com outra coisa? `other_threads` = a CPU do PC inteiro
/// menos a dos clientes do Roblox, em threads.
pub fn usage_pc_busy(other_threads: f64, logical_threads: u32) -> bool {
    other_threads > (logical_threads.max(1) as f64 * USAGE_BUSY_SHARE).max(USAGE_BUSY_MIN_THREADS)
}

/// O cliente já está jogando de verdade (e não abrindo ou carregando)?
pub fn usage_client_settled(in_game: bool, age_ms: i64) -> bool {
    in_game && age_ms >= USAGE_LOADING_MS
}

/// CPU em threads entre duas leituras do tempo de CPU (100 ns) separadas por
/// `wall_ms`. `None` sem intervalo válido (primeira leitura, relógio voltou).
pub fn usage_cpu_threads(prev_100ns: u64, now_100ns: u64, wall_ms: i64) -> Option<f64> {
    if wall_ms <= 0 || now_100ns < prev_100ns {
        return None;
    }
    Some((now_100ns - prev_100ns) as f64 / (wall_ms as f64 * 10_000.0))
}

/// O interruptor (`General.RecordUsage`): desligado sem nada escrito.
fn usage_recording_enabled(settings: &SettingsStore) -> bool {
    settings.get_bool("General", USAGE_SETTING_KEY)
}

fn usage_file_path() -> std::path::PathBuf {
    data::settings::get_runtime_data_dir().join(USAGE_FILE_NAME)
}

fn load_usage_store_from(path: &std::path::Path) -> UsageStore {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<UsageStore>(&text).ok())
        .filter(|s| s.v == USAGE_FORMAT_VERSION)
        .unwrap_or_default()
}

/// Grava em arquivo temporário e troca (um crash não deixa o arquivo pela metade).
fn save_usage_store_to(path: &std::path::Path, store: &UsageStore) {
    let tmp = path.with_extension("json.tmp");
    if let Ok(text) = serde_json::to_string(store) {
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

/// O estado do gravador (entre uma passada e outra).
#[derive(Default)]
struct UsageRecorder {
    /// Carregado do disco na primeira vez.
    store: Option<UsageStore>,
    dirty: bool,
    last_sample_ms: i64,
    last_flush_ms: i64,
    /// Última leitura do PC inteiro: (ms, ocioso, ocupado).
    prev_system: Option<(i64, u64, u64)>,
    /// Última leitura de cada cliente: pid → (ms, tempo de CPU).
    prev_cpu: std::collections::HashMap<u32, (i64, u64)>,
    /// As configurações de launch de cada cliente, lidas na primeira vez que ele aparece.
    configs: std::collections::HashMap<u32, UsageConfig>,
}

static USAGE_RECORDER: LazyLock<Mutex<UsageRecorder>> = LazyLock::new(|| Mutex::new(UsageRecorder::default()));

fn with_usage_store<R>(f: impl FnOnce(&mut UsageRecorder) -> R) -> Option<R> {
    let mut recorder = USAGE_RECORDER.lock().ok()?;
    if recorder.store.is_none() {
        recorder.store = Some(load_usage_store_from(&usage_file_path()));
    }
    Some(f(&mut recorder))
}

fn flush_usage(recorder: &mut UsageRecorder, now_ms: i64) {
    if !recorder.dirty {
        return;
    }
    if let Some(store) = recorder.store.as_mut() {
        usage_prune(store, now_ms / 3_600_000, USAGE_MAX_BUCKETS, USAGE_MAX_FILE_BYTES);
        save_usage_store_to(&usage_file_path(), store);
    }
    recorder.dirty = false;
    recorder.last_flush_ms = now_ms;
}

/// As configurações de launch de um cliente agora (o mesmo cálculo do launch:
/// perfil, exceções da conta, FastFlags). Lidas uma vez por PID, logo que ele
/// aparece — é o que ele recebeu ao abrir.
#[cfg(target_os = "windows")]
fn usage_launch_config(settings: &SettingsStore, fields: Option<&HashMap<String, String>>, user_id: i64) -> UsageConfig {
    let base_profile = BOTTING_MANAGER
        .get_session()
        .and_then(|session| {
            let config = session.config.lock().ok()?;
            if config.player_user_ids.contains(&user_id) {
                Some(LaunchClientProfile::BottingPlayer)
            } else if config.user_ids.contains(&user_id) {
                Some(LaunchClientProfile::BottingBot)
            } else {
                None
            }
        })
        .unwrap_or(LaunchClientProfile::Normal);
    let profile = effective_launch_profile(settings, base_profile);
    let account = fields.and_then(account_client_overrides);
    let custom = custom_client_settings_path(settings, profile);
    let custom_applies = !custom.trim().is_empty() && std::path::Path::new(custom.trim()).exists();
    let resolved = windows_client_overrides(settings, !custom_applies, profile, account.as_ref());
    let flags = resolved.fast_flags.unwrap_or_default();
    UsageConfig {
        fps: resolved.max_fps,
        graphics: resolved.graphics.map(|g| match g {
            GraphicsQuality::Automatic => 0,
            GraphicsQuality::Level(level) => level,
        }),
        window: resolved.window_size.map(|(w, h)| [w, h]),
        fast_flags: fast_flags_fingerprint(&flags),
        fast_flag_count: flags.len() as u32,
        memory_limit_mb: None,
        profile: match profile {
            LaunchClientProfile::Normal => "normal",
            LaunchClientProfile::BottingPlayer => "main",
            LaunchClientProfile::BottingBot => "alt",
        }
        .to_string(),
        cpu: None,
    }
}

/// Build grátis: não há controle de CPU (o código dele nem vem nesta build).
#[cfg(target_os = "windows")]
fn usage_cpu_label(_settings: &SettingsStore, _fields: Option<&HashMap<String, String>>) -> Option<String> {
    None
}

/// Uma passada do gravador. Só lê os clientes; nunca falha para fora.
#[cfg(target_os = "windows")]
fn usage_sample_pass(app: &tauri::AppHandle, now_ms: i64) {
    let settings = app.state::<SettingsStore>();
    let clients: Vec<(i64, u32)> = platform::windows::tracker()
        .get_all()
        .into_iter()
        .filter(|p| !p.adopted)
        .map(|p| (p.user_id, p.pid))
        .collect();
    let fields: HashMap<i64, HashMap<String, String>> = if clients.is_empty() {
        HashMap::new()
    } else {
        // Com os padrões do grupo da conta por baixo (group_defaults.rs), como o launch e o controle de CPU.
        let group_defaults = data::accounts::GroupDefaults::load(&settings);
        app.state::<AccountStore>()
            .get_all()
            .unwrap_or_default()
            .into_iter()
            .map(|a| (a.user_id, group_defaults.resolve(&a)))
            .collect()
    };
    let system = platform::windows::system_cpu_times();
    let threads = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1).max(1);

    let Ok(mut recorder) = USAGE_RECORDER.lock() else {
        return;
    };
    if recorder.store.is_none() {
        recorder.store = Some(load_usage_store_from(&usage_file_path()));
    }
    // CPU do PC inteiro desde a última passada.
    let total_threads = match (recorder.prev_system, system) {
        (Some((prev_ms, prev_idle, prev_busy)), Some((idle, busy))) => {
            let _ = (prev_idle, idle);
            usage_cpu_threads(prev_busy, busy, now_ms - prev_ms)
        }
        _ => None,
    };
    recorder.prev_system = system.map(|(idle, busy)| (now_ms, idle, busy));

    let alive: std::collections::HashSet<u32> = clients.iter().map(|(_, pid)| *pid).collect();
    recorder.prev_cpu.retain(|pid, _| alive.contains(pid));
    recorder.configs.retain(|pid, _| alive.contains(pid));

    let mut readings: Vec<(UsageReading, bool)> = Vec::new();
    let mut roblox_threads = 0.0;
    for (user_id, pid) in &clients {
        let account_fields = fields.get(user_id);
        if !recorder.configs.contains_key(pid) {
            let config = usage_launch_config(&settings, account_fields, *user_id);
            recorder.configs.insert(*pid, config);
        }
        let Some((cpu_now, created_ms)) = platform::windows::process_cpu_time(*pid) else {
            continue;
        };
        let cpu = recorder
            .prev_cpu
            .get(pid)
            .and_then(|(prev_ms, prev_cpu)| usage_cpu_threads(*prev_cpu, cpu_now, now_ms - prev_ms));
        recorder.prev_cpu.insert(*pid, (now_ms, cpu_now));
        let Some(cpu_threads) = cpu else {
            continue;
        };
        roblox_threads += cpu_threads;
        let Some((ram_mb, commit_mb)) = platform::windows::process_memory_detail_mb(*pid) else {
            continue;
        };
        let health = client_health_of(*user_id, *pid);
        let in_game = health.as_ref().is_some_and(|h| h.in_game);
        let place_id = health.as_ref().and_then(|h| h.destination.as_ref()).map(|d| d.place_id);
        let mut config = recorder.configs.get(pid).cloned().unwrap_or_default();
        config.memory_limit_mb = client_memory_of(*user_id).and_then(|m| m.limit_mb);
        config.cpu = usage_cpu_label(&settings, account_fields);
        let settled = usage_client_settled(in_game, now_ms - created_ms);
        readings.push((
            UsageReading { pid: *pid, ram_mb, commit_mb, cpu_threads, vram_mb: None, place_id, config },
            settled,
        ));
    }
    let busy = total_threads.is_some_and(|total| usage_pc_busy((total - roblox_threads).max(0.0), threads));
    if !busy && total_threads.is_some() {
        let hour = now_ms / 3_600_000;
        let recorder = &mut *recorder;
        if let Some(store) = recorder.store.as_mut() {
            for (reading, settled) in &readings {
                if *settled {
                    usage_add_reading(store, hour, reading);
                    recorder.dirty = true;
                }
            }
        }
    }
    let hour_changed = recorder.last_flush_ms / 3_600_000 != now_ms / 3_600_000;
    if now_ms - recorder.last_flush_ms >= USAGE_FLUSH_MS || (hour_changed && recorder.dirty) {
        flush_usage(&mut recorder, now_ms);
    }
}

/// No laço do monitor de quedas (a cada 2 s): uma passada a cada 30 s, fora
/// dele, só com o interruptor ligado.
#[cfg(target_os = "windows")]
pub(crate) async fn usage_recorder_tick(app: &tauri::AppHandle) {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let enabled = usage_recording_enabled(&app.state::<SettingsStore>());
    {
        let Ok(mut recorder) = USAGE_RECORDER.lock() else {
            return;
        };
        if !enabled {
            // Desligou: grava o que estava pendente e esquece as leituras de CPU.
            flush_usage(&mut recorder, now_ms);
            recorder.prev_system = None;
            recorder.prev_cpu.clear();
            recorder.configs.clear();
            return;
        }
        if now_ms - recorder.last_sample_ms < USAGE_SAMPLE_MS {
            return;
        }
        recorder.last_sample_ms = now_ms;
        if recorder.last_flush_ms == 0 {
            recorder.last_flush_ms = now_ms;
        }
    }
    let handle = app.clone();
    let _ = tokio::task::spawn_blocking(move || usage_sample_pass(&handle, now_ms)).await;
}

/// Ao fechar o app: o que ainda não foi para o disco.
pub(crate) fn flush_usage_on_exit() {
    if let Ok(mut recorder) = USAGE_RECORDER.lock() {
        flush_usage(&mut recorder, chrono::Utc::now().timestamp_millis());
    }
}

/// Quanto já foi medido (as duas builds).
#[tauri::command]
fn get_usage_summary(settings: tauri::State<'_, SettingsStore>) -> Result<UsageSummary, String> {
    let enabled = usage_recording_enabled(&settings);
    Ok(with_usage_store(|r| usage_summary(r.store.as_ref().expect("loaded"), enabled)).unwrap_or_default())
}

/// Build grátis: o relatório é PRO, e a grátis não entrega as medições à tela
/// (auditoria de 19/11/2026, A-06). O comando continua registrado e responde o
/// mesmo `PRO_REQUIRED:usage_report`; gravar, o resumo e apagar seguem valendo.
#[tauri::command]
fn get_usage_data() -> Result<UsageStore, String> {
    Err(crate::license::pro_required_error(crate::license::ProFeature::UsageReport))
}

/// "Delete measurements" (as duas builds): esquece tudo e apaga o arquivo.
#[tauri::command]
fn clear_usage_data() -> Result<(), String> {
    clear_usage_at(&usage_file_path());
    Ok(())
}

fn clear_usage_at(path: &std::path::Path) {
    if let Ok(mut recorder) = USAGE_RECORDER.lock() {
        recorder.store = Some(UsageStore::default());
        recorder.dirty = false;
    }
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(path.with_extension("json.tmp"));
}

#[cfg(test)]
mod usage_report_tests {
    use super::*;

    fn config(fps: u32) -> UsageConfig {
        UsageConfig { fps: Some(fps), graphics: Some(1), profile: "normal".into(), ..Default::default() }
    }

    fn reading(pid: u32, fps: u32, ram: u64, cpu: f64, place: Option<i64>) -> UsageReading {
        UsageReading { pid, ram_mb: ram, commit_mb: ram * 2, cpu_threads: cpu, vram_mb: None, place_id: place, config: config(fps) }
    }

    #[test]
    fn a_busy_pc_is_skipped_and_a_quiet_one_is_recorded() {
        // 28 threads: acima de 7 threads fora do Roblox é "ocupado".
        assert!(!usage_pc_busy(2.0, 28));
        assert!(!usage_pc_busy(7.0, 28));
        assert!(usage_pc_busy(7.5, 28));
        // PC pequeno: o piso de 1 thread inteira.
        assert!(!usage_pc_busy(0.9, 2));
        assert!(usage_pc_busy(1.2, 2));
    }

    #[test]
    fn a_client_still_opening_or_loading_is_skipped() {
        assert!(!usage_client_settled(false, 10 * 60_000));
        assert!(!usage_client_settled(true, 60_000));
        assert!(usage_client_settled(true, 3 * 60_000));
    }

    #[test]
    fn cpu_is_measured_in_threads_between_two_readings() {
        // 30 s de relógio, 15 s de CPU = meia thread.
        let threads = usage_cpu_threads(0, 150_000_000, 30_000).unwrap();
        assert!((threads - 0.5).abs() < 1e-9);
        assert_eq!(usage_cpu_threads(10, 5, 30_000), None);
        assert_eq!(usage_cpu_threads(0, 5, 0), None);
    }

    #[test]
    fn readings_add_up_per_hour_configuration_and_game() {
        let mut store = UsageStore::default();
        usage_add_reading(&mut store, 100, &reading(1, 20, 1000, 0.5, Some(42)));
        usage_add_reading(&mut store, 100, &reading(2, 20, 1100, 0.3, Some(42)));
        usage_add_reading(&mut store, 100, &reading(2, 60, 1200, 1.0, Some(42)));
        usage_add_reading(&mut store, 100, &reading(3, 20, 900, 0.2, Some(7)));
        usage_add_reading(&mut store, 101, &reading(1, 20, 1000, 0.5, Some(42)));
        assert_eq!(store.configs.len(), 2);
        assert_eq!(store.buckets.len(), 4);
        let first = store.buckets.iter().find(|b| b.h == 100 && b.p == 42 && b.c == usage_config_id(&config(20))).unwrap();
        assert_eq!(first.n, 2);
        assert_eq!(first.ram, 2100);
        assert_eq!(first.commit, 4200);
        assert_eq!(first.cpu, 800);
        assert_eq!(first.pids, vec![1, 2]);
    }

    #[test]
    fn the_same_settings_always_get_the_same_id() {
        assert_eq!(usage_config_id(&config(20)), usage_config_id(&config(20)));
        assert_ne!(usage_config_id(&config(20)), usage_config_id(&config(60)));
        let mut limited = config(20);
        limited.memory_limit_mb = Some(400);
        assert_ne!(usage_config_id(&config(20)), usage_config_id(&limited));
        let mut a = serde_json::Map::new();
        a.insert("FIntA".into(), serde_json::json!(1));
        a.insert("FFlagB".into(), serde_json::json!(true));
        let mut b = serde_json::Map::new();
        b.insert("FFlagB".into(), serde_json::json!(true));
        b.insert("FIntA".into(), serde_json::json!(1));
        assert_eq!(fast_flags_fingerprint(&a), fast_flags_fingerprint(&b));
        assert_eq!(fast_flags_fingerprint(&serde_json::Map::new()), None);
    }

    #[test]
    fn old_rows_leave_after_90_days_and_the_unused_configurations_with_them() {
        let mut store = UsageStore::default();
        usage_add_reading(&mut store, 1000, &reading(1, 60, 1000, 0.5, None));
        usage_add_reading(&mut store, 1000 + USAGE_RETENTION_HOURS, &reading(1, 20, 1000, 0.5, None));
        usage_prune(&mut store, 1000 + USAGE_RETENTION_HOURS, USAGE_MAX_BUCKETS, USAGE_MAX_FILE_BYTES);
        assert_eq!(store.buckets.len(), 1);
        assert_eq!(store.buckets[0].h, 1000 + USAGE_RETENTION_HOURS);
        assert_eq!(store.configs.len(), 1);
        assert!(store.configs.contains_key(&usage_config_id(&config(20))));
    }

    #[test]
    fn the_file_never_grows_past_its_row_and_size_caps() {
        let mut store = UsageStore::default();
        for h in 0..300 {
            for game in 0..10 {
                usage_add_reading(&mut store, 10_000 + h, &reading(h as u32, 20, 1000, 0.5, Some(game + 1)));
            }
        }
        assert_eq!(store.buckets.len(), 3000);
        usage_prune(&mut store, 10_300, 2000, usize::MAX);
        assert_eq!(store.buckets.len(), 2000);
        // As que ficaram são as mais novas.
        assert!(store.buckets.iter().all(|b| b.h >= 10_100));
        usage_prune(&mut store, 10_300, 2000, 50 * 1024);
        let size = serde_json::to_string(&store).unwrap().len();
        assert!(size <= 50 * 1024, "{size}");
        assert!(!store.buckets.is_empty());
        assert_eq!(store.buckets.iter().map(|b| b.h).max(), Some(10_299));
    }

    #[test]
    fn the_real_caps_hold_a_busy_quarter() {
        // 90 dias, 20 contas, 3 jogos, 2 configurações por hora: o teto de
        // linhas e o de tamanho seguram o arquivo.
        let mut store = UsageStore::default();
        for h in 0..(90 * 24) {
            for game in 0..3 {
                for fps in [20, 60] {
                    for pid in 0..2 {
                        usage_add_reading(&mut store, h, &reading(pid, fps, 1000, 0.5, Some(game + 1)));
                    }
                }
            }
        }
        usage_prune(&mut store, 90 * 24, USAGE_MAX_BUCKETS, USAGE_MAX_FILE_BYTES);
        assert!(store.buckets.len() <= USAGE_MAX_BUCKETS);
        assert!(serde_json::to_string(&store).unwrap().len() <= USAGE_MAX_FILE_BYTES);
    }

    #[test]
    fn the_summary_counts_window_hours_hours_and_games() {
        let mut store = UsageStore::default();
        for i in 0..240 {
            usage_add_reading(&mut store, 500 + (i / 120), &reading(i as u32 % 3, 20, 1000, 0.5, Some(9)));
        }
        let summary = usage_summary(&store, true);
        assert!(summary.enabled);
        assert_eq!(summary.samples, 240);
        // 240 leituras × 30 s = 2 h de janela.
        assert!((summary.window_hours - 2.0).abs() < 1e-9);
        assert_eq!(summary.hours, 2);
        assert_eq!(summary.games, 1);
        assert_eq!(summary.first_at, Some(500 * 3600));
        assert_eq!(usage_summary(&UsageStore::default(), false), UsageSummary::default());
    }

    #[test]
    fn the_store_goes_to_disk_and_comes_back_and_delete_removes_it() {
        let dir = std::env::temp_dir().join(format!("usage-report-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(USAGE_FILE_NAME);
        let mut store = UsageStore::default();
        usage_add_reading(&mut store, 1, &reading(1, 20, 1000, 0.5, Some(3)));
        save_usage_store_to(&path, &store);
        assert_eq!(load_usage_store_from(&path), store);
        // Arquivo estragado ou de outra versão: começa de novo, sem erro.
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(load_usage_store_from(&path), UsageStore::default());
        save_usage_store_to(&path, &store);
        clear_usage_at(&path);
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recording_is_off_until_the_person_turns_it_on() {
        let dir = std::env::temp_dir().join(format!("usage-report-setting-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let settings = SettingsStore::new(dir.join("RAMSettings.ini"));
        assert!(!usage_recording_enabled(&settings));
        settings.set("General", USAGE_SETTING_KEY, "true").unwrap();
        assert!(usage_recording_enabled(&settings));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_report_data_needs_a_license_and_the_summary_and_delete_do_not() {
        crate::license::set_test_pro(Some(false));
        let refused = get_usage_data();
        crate::license::set_test_pro(None);
        assert_eq!(refused.unwrap_err(), "PRO_REQUIRED:usage_report");
        // Resumo e apagar não perguntam pela licença (as duas builds).
        let source = include_str!("usage_report.rs");
        let summary = &source[source.find("fn get_usage_summary").unwrap()..source.find("fn get_usage_data").unwrap()];
        assert!(!summary.contains("require_pro"));
        let clear = &source[source.find("fn clear_usage_data").unwrap()..source.find("fn clear_usage_at").unwrap()];
        assert!(!clear.contains("require_pro"));
    }

    #[test]
    fn the_recorder_only_reads_the_clients() {
        let probe = include_str!("../platform/windows/usage_probe.rs");
        for forbidden in ["PROCESS_SET", "PROCESS_VM_WRITE", "SuspendThread", "TerminateProcess", "SetProcess", "WriteProcessMemory", "PROCESS_ALL_ACCESS"] {
            assert!(!probe.contains(forbidden), "{forbidden}");
        }
    }
}

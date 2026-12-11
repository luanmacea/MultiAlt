// Otimização que segue o foco (ideia 18 de docs/ideias-de-outros-gerenciadores.md).
//
// Com `Optimization.FollowFocus` ligado, os clientes que o usuário não está
// jogando (só os que o app abriu) **devolvem memória** ao Windows: uma
// liberação quando a pessoa sai da janela e prioridade de memória baixa. Eles
// continuam rodando a toda velocidade — até 11/10/2026 o fundo ficava abaixo do
// normal, com EcoQoS e o timer grosso, e o jogo atrasava: ao voltar para a
// janela o personagem "teleportava" (teste do dono). Ver
// docs/features/performance.md.
//
// Como o app sabe qual janela está em uso: **pergunta**, uma vez por segundo
// (`GetForegroundWindow` + `GetWindowThreadProcessId`, as duas já importadas
// pelo binário). Nada de gancho — nem o global, proibido no app inteiro, nem o
// de eventos de acessibilidade, que faria do módulo `windows` um "leitor de
// entrada" para o `afk_input_safety_tests` (ele reprova o AFK mode citar um
// módulo assim, e reprova até o nome da API aqui). A pergunta custa microssegundos;
// mudar prioridade (`OpenProcess` + `SetPriorityClass`...) só acontece quando
// o cliente em uso troca.
//
// Regras:
// - **Só clientes que o app abriu** (rastreados e não adotados). Cliente aberto
//   pelo site é só exibido — nunca recebe prioridade, teto nem nada.
// - O cliente "em uso" é o último cliente nosso que esteve em primeiro plano.
//   Trocar para o Discord ou para o próprio MultiAlt não derruba o jogo que o
//   usuário acabou de deixar.
// - Cliente novo tem 35 s de carência a toda velocidade (carregar o jogo é a
//   parte mais pesada). Os que já estavam abertos quando a opção ligou não têm.
// - Desligar a opção (ou fechar o app) devolve cada cliente ao que o launch
//   deu: a política do perfil, se ligada, senão o normal; o teto de CPU do Job
//   volta se o perfil o tiver.
// - **PRO** (`ProFeature::BackgroundWindows`, 13/11/2026): sem a licença valendo a
//   opção conta como desligada (`focus_follow_enabled`) — licença vencida no
//   meio do jogo devolve os clientes. O laço continua rodando nas duas builds:
//   ele também cuida da grade sem moldura, que é grátis.
// - **A parte que manda os clientes para o fundo só existe na build PRO**
//   (`#[cfg(feature = "pro")]`, auditoria de 19/11/2026, A-06): `speed_tick` e
//   as contas dele; na grátis `focus_follow_enabled` é `false` escrito no
//   código. Devolver os clientes ao estado do launch (`release_locked`) fica
//   nas duas builds. Testes: `focus_follow_free_build_tests`.

use std::time::Instant;

/// Carência de um cliente novo antes de ir para o fundo.
#[cfg(test)]
const FOCUS_FOLLOW_GRACE: Duration = Duration::from_secs(35);

/// A velocidade que o app quer para um cliente.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) enum ClientSpeed {
    /// Prioridade normal, sem economia de energia, sem teto de CPU.
    Full,
    /// A política de fundo (`background_process_policy`): roda normal, só a
    /// memória cede.
    Background,
}

/// O cliente em uso depois desta olhada. `foreground`: o PID dono da janela em
/// primeiro plano; `ours`: os clientes que o app abriu.
///
/// Janela de fora (Discord, o próprio app, um cliente aberto pelo site) não
/// troca o cliente em uso: o último nosso continua sendo ele, enquanto existir.
fn next_active_pid(
    previous: Option<u32>,
    foreground: Option<u32>,
    ours: &std::collections::HashSet<u32>,
) -> Option<u32> {
    if let Some(pid) = foreground.filter(|pid| ours.contains(pid)) {
        return Some(pid);
    }
    previous.filter(|pid| ours.contains(pid))
}

/// A velocidade de um cliente: o em uso e o que ainda está na carência vão a
/// toda velocidade; o resto, para o fundo.
#[cfg(test)]
fn desired_speed(
    pid: u32,
    active: Option<u32>,
    grace_until: Instant,
    now: Instant,
) -> ClientSpeed {
    if active == Some(pid) || now < grace_until {
        ClientSpeed::Full
    } else {
        ClientSpeed::Background
    }
}

/// O que mudar nesta olhada: só os clientes cuja velocidade desejada difere da
/// última aplicada (ou que nunca receberam nenhuma). Ordenado por PID.
#[cfg(test)]
fn plan_speed_changes(
    clients: &[(u32, Instant)],
    applied: &HashMap<u32, ClientSpeed>,
    active: Option<u32>,
    now: Instant,
) -> Vec<(u32, ClientSpeed)> {
    let mut out: Vec<(u32, ClientSpeed)> = clients
        .iter()
        .filter_map(|&(pid, grace_until)| {
            let want = desired_speed(pid, active, grace_until, now);
            (applied.get(&pid) != Some(&want)).then_some((pid, want))
        })
        .collect();
    out.sort_by_key(|(pid, _)| *pid);
    out
}

/// A política dos clientes de fundo: a mesma velocidade da janela em uso
/// (prioridade normal, sem EcoQoS, timer do Windows intacto) — só a prioridade
/// de memória baixa, para o Windows tirar deles primeiro quando faltar RAM.
/// Vale mesmo com a política do perfil ligada: desacelerar o fundo atrasa o
/// jogo, e o servidor vê a conta "teleportar" quando ela volta.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn background_process_policy(_launch: &WindowsProcessPolicy) -> WindowsProcessPolicy {
    WindowsProcessPolicy {
        memory_priority: WindowsMemoryPriority::Low,
        ..full_speed_process_policy()
    }
}

/// Ao ir para o fundo, o cliente libera a memória que não está usando
/// (`trim_working_set`, uma vez por troca — as páginas voltam quando o jogo
/// precisar, nada para). A janela em uso nunca é mexida.
#[cfg(test)]
fn frees_memory_on(speed: ClientSpeed) -> bool {
    speed == ClientSpeed::Background
}

/// A janela em uso: prioridade normal, economia de energia devolvida ao
/// Windows e memória normal — mesmo que o perfil peça `BackgroundMode`.
pub(crate) fn full_speed_process_policy() -> WindowsProcessPolicy {
    WindowsProcessPolicy {
        enabled: true,
        delay_ms: 0,
        // tudo no normal: sem modo de fundo, sem EcoQoS, timer como o cliente pedir
        priority_class: WindowsPriorityClass::Normal, memory_priority: WindowsMemoryPriority::Normal,
        background_mode: false, eco_qos: false, ignore_timer_resolution: false,
    }
}

/// O teto de CPU do Job: o laço não mexe nele (`None`). Um teto no fundo é o
/// mesmo atraso que a prioridade baixa; quem tem teto no perfil fica com o que
/// o launch deu.
#[cfg(test)]
fn cpu_cap_for(_speed: ClientSpeed, _experimental: &WindowsExperimentalPolicy) -> Option<Option<u32>> {
    None
}

/// O estado a devolver quando a opção desliga ou o app fecha: o que o launch
/// deu. Política do perfil se ligada, senão a toda velocidade; o teto do Job
/// volta se o perfil o tiver.
fn release_targets(launch: &WindowsOptimizationProfile) -> (WindowsProcessPolicy, Option<Option<u32>>) {
    let process = if launch.process.enabled {
        WindowsProcessPolicy {
            delay_ms: 0,
            ..launch.process.clone()
        }
    } else {
        full_speed_process_policy()
    };
    let cap = launch
        .experimental
        .enable_job_cpu_limit
        .then_some(Some(launch.experimental.job_cpu_limit_percent));
    (process, cap)
}

/// O perfil que o launch aplica quando a opção está ligada: a prioridade fica
/// com o laço (o cliente novo está na carência, a toda velocidade); o Job
/// (teto de CPU e de memória) continua sendo criado no launch.
pub(crate) fn launch_profile_under_focus_follow(
    profile: WindowsOptimizationProfile,
    follow_focus: bool,
) -> WindowsOptimizationProfile {
    let mut adjusted = profile;
    if follow_focus {
        // a prioridade passa a ser do laço; o resto do perfil fica igual
        adjusted.process.enabled = false;
    }
    adjusted
}

/// Build grátis: a opção é PRO e conta como desligada, com o que estiver
/// gravado (a chave nem é lida). Sem pergunta à licença: não há o que ligar.
pub(crate) fn focus_follow_enabled(_settings: &SettingsStore) -> bool {
    false
}

#[derive(Default)]
struct FocusFollowState {
    /// O laço já está valendo (a primeira olhada depois de ligar já passou).
    running: bool,
    active: Option<u32>,
    /// Até quando cada cliente está na carência.
    grace_until: HashMap<u32, Instant>,
    /// A última velocidade aplicada em cada cliente.
    applied: HashMap<u32, ClientSpeed>,
    /// O perfil com que cada cliente abriu (o launch avisa).
    launch_profiles: HashMap<u32, LaunchClientProfile>,
    /// O perfil com que a conta abriu da última vez: o cliente que o instalador
    /// do Roblox reabre (PID novo) volta a ele em vez de ficar sem teto.
    account_launch_profiles: HashMap<i64, LaunchClientProfile>,
    /// O arquivo dos perfis das contas já foi lido (uma vez por execução).
    account_profiles_loaded: bool,
}

const LAUNCH_PROFILES_FILE_NAME: &str = "RAMLaunchProfiles.json";

fn launch_profiles_path() -> std::path::PathBuf {
    crate::data::settings::get_runtime_data_dir().join(LAUNCH_PROFILES_FILE_NAME)
}

fn profile_to_text(profile: LaunchClientProfile) -> &'static str {
    match profile {
        LaunchClientProfile::Normal => "normal",
        LaunchClientProfile::BottingPlayer => "player",
        LaunchClientProfile::BottingBot => "bot",
    }
}

fn profile_from_text(text: &str) -> Option<LaunchClientProfile> {
    match text {
        "normal" => Some(LaunchClientProfile::Normal),
        "player" => Some(LaunchClientProfile::BottingPlayer),
        "bot" => Some(LaunchClientProfile::BottingBot),
        _ => None,
    }
}

/// Lê o arquivo; arquivo ausente, quebrado ou com valor desconhecido nunca
/// falha: o que não der para ler fica de fora (a conta cai no Normal).
fn read_launch_profiles(path: &std::path::Path) -> HashMap<i64, LaunchClientProfile> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    let Ok(raw) = serde_json::from_str::<HashMap<String, String>>(&text) else {
        return HashMap::new();
    };
    raw.into_iter()
        .filter_map(|(id, p)| Some((id.parse::<i64>().ok()?, profile_from_text(&p)?)))
        .collect()
}

/// Grava por arquivo temporário + troca atômica; falha de disco é ignorada
/// (o perfil continua na memória, e o launch nunca para por isso).
fn write_launch_profiles(path: &std::path::Path, map: &HashMap<i64, LaunchClientProfile>) {
    let raw: std::collections::BTreeMap<String, &str> =
        map.iter().map(|(id, p)| (id.to_string(), profile_to_text(*p))).collect();
    let Ok(text) = serde_json::to_string(&raw) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, text).is_ok() {
        let _ = crate::data::versions::atomic_replace_io(&tmp, path);
    }
}

/// Completa a memória com o que estava no disco (o que já está na memória vale mais).
fn ensure_account_profiles_loaded(state: &mut FocusFollowState) {
    if state.account_profiles_loaded {
        return;
    }
    state.account_profiles_loaded = true;
    for (id, profile) in read_launch_profiles(&launch_profiles_path()) {
        state.account_launch_profiles.entry(id).or_insert(profile);
    }
}

static FOCUS_FOLLOW: LazyLock<Mutex<FocusFollowState>> =
    LazyLock::new(|| Mutex::new(FocusFollowState::default()));

fn focus_follow_state() -> std::sync::MutexGuard<'static, FocusFollowState> {
    FOCUS_FOLLOW.lock().unwrap_or_else(|e| e.into_inner())
}

/// O launch avisa com que perfil (já resolvido) o cliente abriu — é dele que
/// sai a política de fundo e o estado a devolver.
pub(crate) fn remember_launch_profile(pid: u32, profile: LaunchClientProfile) {
    focus_follow_state().launch_profiles.insert(pid, profile);
}

/// O perfil pedido no último launch da conta (antes de `effective_launch_profile`).
pub(crate) fn remember_account_launch_profile(user_id: i64, profile: LaunchClientProfile) {
    let mut state = focus_follow_state();
    ensure_account_profiles_loaded(&mut state);
    if state.account_launch_profiles.insert(user_id, profile) != Some(profile) {
        write_launch_profiles(&launch_profiles_path(), &state.account_launch_profiles);
    }
}

/// O perfil guardado da conta, se ela já abriu um cliente por aqui.
pub(crate) fn account_launch_profile(user_id: i64) -> Option<LaunchClientProfile> {
    let mut state = focus_follow_state();
    ensure_account_profiles_loaded(&mut state);
    state.account_launch_profiles.get(&user_id).copied()
}

/// Conta apagada: o perfil guardado dela sai da memória e do arquivo.
pub(crate) fn forget_account_launch_profiles(user_ids: &[i64]) {
    let mut state = focus_follow_state();
    ensure_account_profiles_loaded(&mut state);
    let mut changed = false;
    for id in user_ids {
        changed |= state.account_launch_profiles.remove(id).is_some();
    }
    if changed {
        write_launch_profiles(&launch_profiles_path(), &state.account_launch_profiles);
    }
}

/// Simula o app fechado e reaberto: a memória some, só o que foi para o disco volta.
#[cfg(test)]
pub(crate) fn simulate_app_restart_for_launch_profiles() {
    let mut state = focus_follow_state();
    state.account_launch_profiles.clear();
    state.account_profiles_loaded = false;
}

/// O perfil que o launch registrou para este PID (para os testes).
#[cfg(test)]
pub(crate) fn launch_profile_of(pid: u32) -> Option<LaunchClientProfile> {
    focus_follow_state().launch_profiles.get(&pid).copied()
}

/// O launch acabou de mexer no processo (criou o Job com teto): a próxima
/// olhada reaplica a velocidade desejada em vez de confiar na última.
pub fn focus_follow_forget_applied(pid: u32) {
    focus_follow_state().applied.remove(&pid);
}

/// Os clientes que o app abriu: rastreados e não adotados.
fn launched_client_pids() -> std::collections::HashSet<u32> {
    tracker()
        .get_all()
        .into_iter()
        .filter(|p| !p.adopted)
        .map(|p| p.pid)
        .collect()
}

fn launch_optimization_for(
    settings: &SettingsStore,
    state: &FocusFollowState,
    pid: u32,
) -> WindowsOptimizationProfile {
    let profile = state
        .launch_profiles
        .get(&pid)
        .copied()
        .unwrap_or(LaunchClientProfile::Normal);
    load_optimization_profile(settings, profile)
}

/// A política que o laço grava, sem apagar o modo de eficiência que o controle
/// de CPU (commands/cpu_control.rs) ligou no cliente: a troca ao vivo sempre
/// grava a máscara de power throttling, e sem isto cada troca de janela o
/// desligaria por baixo do controle.
fn policy_keeping_cpu_control_eco(process: &WindowsProcessPolicy, cpu_control_eco: bool) -> WindowsProcessPolicy {
    WindowsProcessPolicy {
        eco_qos: process.eco_qos || cpu_control_eco,
        ..process.clone()
    }
}

/// A máscara de power throttling que o launch deu a este cliente: é para ela
/// que o modo de eficiência do controle de CPU volta quando desliga. Com a
/// otimização que segue o foco ligada, o laço manda na política e as duas
/// velocidades dele têm a máscara vazia.
pub(crate) fn launch_power_throttling_mask(settings: &SettingsStore, pid: u32) -> u32 {
    if focus_follow_enabled(settings) {
        return 0;
    }
    let state = focus_follow_state();
    let launch = launch_optimization_for(settings, &state, pid);
    if launch.process.enabled {
        power_throttling_mask(&launch.process)
    } else {
        0
    }
}

/// Aplica uma velocidade num cliente. O PID é conferido antes (o Windows
/// reaproveita PIDs: nunca mexer num processo que não é mais o Roblox).
fn apply_client_speed(
    pid: u32,
    process: &WindowsProcessPolicy,
    cap: Option<Option<u32>>,
    alive: &std::collections::HashSet<u32>,
) {
    if !alive.contains(&pid) {
        return;
    }
    let process = &policy_keeping_cpu_control_eco(process, crate::cpu_control_owns_eco(pid));
    if let Err(err) = apply_process_policy_live(pid, process) {
        eprintln!("[focus] PID {pid}: {err}");
    }
    // O controle de CPU da Session (PRO) manda no CPU do Job deste cliente:
    // devolver o teto do perfil por cima desfaria a escolha da pessoa.
    if let Some(cap) = cap.filter(|_| !crate::cpu_control_owns_job(pid)) {
        if let Err(err) = set_job_cpu_cap(pid, cap) {
            eprintln!("[focus] PID {pid}: {err}");
        }
    }
}

/// O teto de CPU do Job que o launch deu a este cliente (perfil com "Enable
/// job CPU limit"), em %: é para ele que o controle de CPU da Session devolve
/// o cliente quando a pessoa volta ao normal. `None` = o perfil não tinha teto.
pub(crate) fn launch_job_cpu_cap_percent(settings: &SettingsStore, pid: u32) -> Option<u32> {
    let state = focus_follow_state();
    let launch = launch_optimization_for(settings, &state, pid);
    launch
        .experimental
        .enable_job_cpu_limit
        .then_some(launch.experimental.job_cpu_limit_percent)
}

/// Devolve todo cliente que o laço mexeu ao estado do launch e para.
fn release_locked(settings: &SettingsStore, state: &mut FocusFollowState) {
    if !state.applied.is_empty() {
        let alive: std::collections::HashSet<u32> = get_roblox_pids().into_iter().collect();
        let pids: Vec<u32> = state.applied.keys().copied().collect();
        for pid in pids {
            let (process, cap) = release_targets(&launch_optimization_for(settings, state, pid));
            apply_client_speed(pid, &process, cap, &alive);
        }
    }
    state.running = false;
    state.applied.clear();
    state.grace_until.clear();
}

/// A parte de velocidade da olhada (`Optimization.FollowFocus`). Só na build
/// PRO (e nos testes).
#[cfg(test)]
fn speed_tick(
    settings: &SettingsStore,
    state: &mut FocusFollowState,
    ours: &std::collections::HashSet<u32>,
) {
    let now = Instant::now();
    let first_look = !state.running;
    state.running = true;
    for &pid in ours {
        state.grace_until.entry(pid).or_insert(if first_look {
            // Já estava aberto quando a opção ligou: sem carência.
            now
        } else {
            now + FOCUS_FOLLOW_GRACE
        });
    }

    let clients: Vec<(u32, Instant)> = state
        .grace_until
        .iter()
        .map(|(pid, until)| (*pid, *until))
        .collect();
    let changes = plan_speed_changes(&clients, &state.applied, state.active, now);
    if changes.is_empty() {
        return;
    }
    let alive: std::collections::HashSet<u32> = get_roblox_pids().into_iter().collect();
    for (pid, speed) in changes {
        let launch = launch_optimization_for(settings, state, pid);
        let process = match speed {
            ClientSpeed::Full => full_speed_process_policy(),
            ClientSpeed::Background => background_process_policy(&launch.process),
        };
        apply_client_speed(pid, &process, cpu_cap_for(speed, &launch.experimental), &alive);
        if frees_memory_on(speed) && alive.contains(&pid) {
            trim_working_set(pid);
        }
        state.applied.insert(pid, speed);
    }
}

/// Uma olhada: chamada a cada segundo pelo laço de `commands/focus_follow.rs`.
/// Serve à otimização que segue o foco e ao volume ao vivo (`live_audio.rs`),
/// que dividem o "cliente em uso".
pub fn focus_follow_tick(settings: &SettingsStore) {
    let follow = focus_follow_enabled(settings);
    let mute = mute_background_enabled(settings);
    let ours = launched_client_pids();

    let active = {
        let mut state = focus_follow_state();
        // Cliente que saiu do rastreamento: esquece (o PID pode voltar a outro
        // processo).
        state.applied.retain(|pid, _| ours.contains(pid));
        state.grace_until.retain(|pid, _| ours.contains(pid));
        state.launch_profiles.retain(|pid, _| ours.contains(pid));

        state.active = if follow || mute {
            let foreground = window_pid(unsafe { GetForegroundWindow() });
            next_active_pid(state.active, foreground, &ours)
        } else {
            None
        };

        #[cfg(test)]
        if follow {
            speed_tick(settings, &mut state, &ours);
        } else if state.running || !state.applied.is_empty() {
            release_locked(settings, &mut state);
        }
        // Build grátis: nenhum cliente vai para o fundo; só a devolução fica.
        #[cfg(not(test))]
        if state.running || !state.applied.is_empty() {
            release_locked(settings, &mut state);
        }
        state.active
    };

    live_audio_tick(mute, &ours, active);
}

/// Ao fechar o app: devolve os clientes ao estado do launch e desmuta o que o
/// app mutou.
pub fn release_focus_follow(settings: &SettingsStore) {
    {
        let mut state = focus_follow_state();
        release_locked(settings, &mut state);
    }
    release_live_audio();
}

#[cfg(test)]
mod focus_follow_tests {
    use super::*;
    use std::collections::HashSet;

    fn set(pids: &[u32]) -> HashSet<u32> {
        pids.iter().copied().collect()
    }

    #[test]
    fn the_saved_launch_profiles_round_trip_and_a_broken_file_reads_empty() {
        let dir = std::env::temp_dir().join(format!("ram-lp-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("profiles.json");
        let map = HashMap::from([(1, LaunchClientProfile::BottingBot), (2, LaunchClientProfile::BottingPlayer)]);
        write_launch_profiles(&path, &map);
        assert_eq!(read_launch_profiles(&path), map);
        std::fs::write(&path, "{ not json").unwrap();
        assert!(read_launch_profiles(&path).is_empty());
        std::fs::write(&path, r#"{"7":"bot","8":"weird","x":"bot"}"#).unwrap();
        assert_eq!(read_launch_profiles(&path), HashMap::from([(7, LaunchClientProfile::BottingBot)]));
        assert!(read_launch_profiles(&dir.join("missing.json")).is_empty());
    }

    // ── cliente em uso ─────────────────────────────────────────────────────

    #[test]
    fn the_focused_launched_client_becomes_the_active_one() {
        assert_eq!(next_active_pid(None, Some(20), &set(&[10, 20])), Some(20));
        assert_eq!(next_active_pid(Some(10), Some(20), &set(&[10, 20])), Some(20));
    }

    #[test]
    fn focusing_another_app_keeps_the_last_client_in_use() {
        // Alt-tab para o Discord (PID 999, não é nosso): o jogo que o usuário
        // acabou de deixar continua a toda velocidade.
        assert_eq!(next_active_pid(Some(10), Some(999), &set(&[10, 20])), Some(10));
        assert_eq!(next_active_pid(Some(10), None, &set(&[10, 20])), Some(10));
    }

    #[test]
    fn a_client_opened_from_the_website_is_never_the_active_one() {
        // O cliente adotado não entra em `ours`: focá-lo não promove nada — e
        // ele próprio nunca recebe política (não está em `ours`).
        assert_eq!(next_active_pid(None, Some(77), &set(&[10, 20])), None);
    }

    #[test]
    fn the_active_client_is_dropped_when_it_closes() {
        assert_eq!(next_active_pid(Some(10), Some(999), &set(&[20])), None);
    }

    // ── velocidade desejada ────────────────────────────────────────────────

    #[test]
    fn the_active_client_runs_at_full_speed_and_the_others_go_to_the_background() {
        let now = Instant::now();
        assert_eq!(desired_speed(10, Some(10), now, now), ClientSpeed::Full);
        assert_eq!(desired_speed(20, Some(10), now, now), ClientSpeed::Background);
    }

    #[test]
    fn a_new_client_keeps_full_speed_during_the_grace_period() {
        let now = Instant::now();
        let until = now + FOCUS_FOLLOW_GRACE;
        assert_eq!(desired_speed(20, Some(10), until, now), ClientSpeed::Full);
        assert_eq!(
            desired_speed(20, Some(10), until, until + Duration::from_millis(1)),
            ClientSpeed::Background
        );
    }

    #[test]
    fn the_grace_period_is_35_seconds() {
        assert_eq!(FOCUS_FOLLOW_GRACE, Duration::from_secs(35));
    }

    #[test]
    fn with_no_client_in_use_every_loaded_client_is_in_the_background() {
        let now = Instant::now();
        assert_eq!(desired_speed(10, None, now, now), ClientSpeed::Background);
    }

    // ── plano de mudanças ──────────────────────────────────────────────────

    #[test]
    fn only_clients_whose_speed_changes_are_touched() {
        let now = Instant::now();
        let clients = [(10, now), (20, now), (30, now)];
        let mut applied = HashMap::new();
        applied.insert(10, ClientSpeed::Full);
        applied.insert(20, ClientSpeed::Background);
        // 30 nunca recebeu nada; 10 e 20 já estão como devem.
        assert_eq!(
            plan_speed_changes(&clients, &applied, Some(10), now),
            vec![(30, ClientSpeed::Background)]
        );
    }

    #[test]
    fn switching_windows_swaps_exactly_two_clients() {
        let now = Instant::now();
        let clients = [(10, now), (20, now), (30, now)];
        let mut applied = HashMap::new();
        applied.insert(10, ClientSpeed::Full);
        applied.insert(20, ClientSpeed::Background);
        applied.insert(30, ClientSpeed::Background);
        assert_eq!(
            plan_speed_changes(&clients, &applied, Some(20), now),
            vec![(10, ClientSpeed::Background), (20, ClientSpeed::Full)]
        );
    }

    // ── políticas ──────────────────────────────────────────────────────────

    /// A janela de fundo ficava abaixo do normal, com EcoQoS e o timer grosso:
    /// o jogo atrasava, e ao voltar para ela o personagem "teleportava" (o
    /// cliente mandava ao servidor o atraso acumulado — teste do dono,
    /// 11/10/2026). Agora o fundo roda normal; só a memória cede.
    #[test]
    fn the_background_never_slows_the_game_down() {
        let heavy = WindowsProcessPolicy {
            enabled: true,
            delay_ms: 1500,
            priority_class: WindowsPriorityClass::Idle,
            background_mode: true,
            eco_qos: true,
            ignore_timer_resolution: true,
            memory_priority: WindowsMemoryPriority::VeryLow,
        };
        for launch in [WindowsProcessPolicy::default(), heavy] {
            let bg = background_process_policy(&launch);
            assert!(bg.enabled);
            assert_eq!(bg.priority_class, WindowsPriorityClass::Normal);
            assert!(!bg.background_mode);
            assert!(!bg.eco_qos);
            assert!(!bg.ignore_timer_resolution);
            assert_eq!(bg.memory_priority, WindowsMemoryPriority::Low);
            // Sem espera: a troca de janela tem que ser imediata.
            assert_eq!(bg.delay_ms, 0);
        }
    }

    #[test]
    fn going_to_the_background_frees_memory_once_and_the_window_in_use_never() {
        assert!(frees_memory_on(ClientSpeed::Background));
        assert!(!frees_memory_on(ClientSpeed::Full));
    }

    #[test]
    fn full_speed_ignores_background_mode_and_eco_qos() {
        let full = full_speed_process_policy();
        assert_eq!(full.priority_class, WindowsPriorityClass::Normal);
        assert!(!full.background_mode);
        assert!(!full.eco_qos);
        assert!(!full.ignore_timer_resolution);
        assert_eq!(full.memory_priority, WindowsMemoryPriority::Normal);
    }

    /// O laço não mexe no teto de CPU: um teto no fundo é o mesmo atraso.
    /// Quem tem teto no perfil fica com o que o launch deu.
    #[test]
    fn the_loop_never_touches_the_cpu_cap() {
        let capped = WindowsExperimentalPolicy {
            enable_job_cpu_limit: true,
            job_cpu_limit_percent: 30,
            ..Default::default()
        };
        for exp in [capped, WindowsExperimentalPolicy::default()] {
            assert_eq!(cpu_cap_for(ClientSpeed::Full, &exp), None);
            assert_eq!(cpu_cap_for(ClientSpeed::Background, &exp), None);
        }
    }

    #[test]
    fn turning_the_option_off_gives_each_client_back_what_the_launch_gave() {
        let mut profile = WindowsOptimizationProfile::default();
        let (process, cap) = release_targets(&profile);
        assert_eq!(process.priority_class, WindowsPriorityClass::Normal);
        assert!(!process.eco_qos);
        assert_eq!(cap, None);

        profile.process.enabled = true;
        profile.process.priority_class = WindowsPriorityClass::BelowNormal;
        profile.experimental.enable_job_cpu_limit = true;
        profile.experimental.job_cpu_limit_percent = 20;
        let (process, cap) = release_targets(&profile);
        assert_eq!(process.priority_class, WindowsPriorityClass::BelowNormal);
        assert_eq!(cap, Some(Some(20)));
    }

    #[test]
    fn with_the_option_on_the_launch_leaves_the_priority_to_the_loop_but_keeps_the_job() {
        let mut profile = WindowsOptimizationProfile::default();
        profile.process.enabled = true;
        profile.experimental.enable_job_memory_limit = true;

        let under = launch_profile_under_focus_follow(profile.clone(), true);
        assert!(!under.process.enabled);
        assert!(under.experimental.enable_job_memory_limit);

        let off = launch_profile_under_focus_follow(profile, false);
        assert!(off.process.enabled);
    }

    /// O laço do foco não apaga o modo de eficiência do controle de CPU, e sem
    /// ele grava a política como sempre.
    #[test]
    fn the_loop_keeps_the_efficiency_mode_the_cpu_control_turned_on() {
        let full = full_speed_process_policy();
        assert!(policy_keeping_cpu_control_eco(&full, true).eco_qos);
        assert_eq!(policy_keeping_cpu_control_eco(&full, false), full);
        let kept = policy_keeping_cpu_control_eco(&full, true);
        assert!(!kept.ignore_timer_resolution && kept.priority_class == WindowsPriorityClass::Normal);
    }

    #[test]
    fn the_option_is_off_by_default() {
        let path = std::env::temp_dir().join(format!(
            "ram4-focus-follow-{}-{}.ini",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let settings = SettingsStore::new(path.clone());
        crate::license::set_test_pro(Some(true));
        assert!(!focus_follow_enabled(&settings));
        settings.set("Optimization", "FollowFocus", "true").unwrap();
        // Só na build PRO com a licença valendo.
        assert_eq!(focus_follow_enabled(&settings), crate::license::PRO_BUILD);
        // Licença vencida (ou build grátis): desligada, com a opção gravada.
        crate::license::set_test_pro(Some(false));
        assert!(!focus_follow_enabled(&settings));
        assert!(settings.get_bool("Optimization", "FollowFocus"));
        crate::license::set_test_pro(None);
        let _ = std::fs::remove_file(&path);
    }
}

/// Auditoria de 19/11/2026, A-06: mandar os clientes para o fundo é PRO e o
/// código que faz isso só compila com o `pro`. Pelo fonte, nas duas builds.
#[cfg(test)]
mod focus_follow_free_build_tests {
}

// Portão das ferramentas de limpeza (RAM+, onda 0): elas mexem em pastas e
// registro do Roblox, então só rodam com o Roblox parado e nenhum launch em
// andamento. Mesma ideia do isolamento pré-launch, que só roda sem cliente
// aberto; aqui o motivo é dito em frase simples para a tela mostrar.

/// A resposta do portão para a tela.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupGate {
    /// `true` = pode limpar agora.
    open: bool,
    /// Por que não pode (inglês simples); ausente com o portão aberto.
    reason: Option<String>,
}

/// A decisão pura: `roblox_reason` é o motivo de haver Roblox aberto (se
/// houver), `launch_busy` diz se há launch ou fila em andamento. O Roblox
/// aberto vem primeiro porque é o que a pessoa precisa fechar.
fn cleanup_gate_decision(roblox_reason: Option<String>, launch_busy: bool) -> Result<(), String> {
    if let Some(reason) = roblox_reason {
        return Err(reason);
    }
    if launch_busy {
        return Err("A launch is in progress. Wait for it to finish before cleaning.".to_string());
    }
    Ok(())
}

/// O que há de Roblox aberto, em frase para a limpeza (a razão do isolamento
/// fala em "Isolation"; a limpeza precisa dizer o que fazer).
fn cleanup_roblox_reason(clients: usize, launchers: usize) -> Option<String> {
    match (clients, launchers) {
        (0, 0) => None,
        (1, _) => Some("1 Roblox client is open. Close Roblox before cleaning.".to_string()),
        (0, _) => Some("The Roblox launcher or installer is running. Wait for it to close before cleaning.".to_string()),
        (many, _) => Some(format!("{many} Roblox clients are open. Close Roblox before cleaning.")),
    }
}

/// Portão: `Ok` só com o Roblox parado (clientes, launcher e instalador) e
/// nenhum launch em andamento. Nunca fecha nada: só diz não.
fn cleanup_gate() -> Result<(), String> {
    #[cfg(windows)]
    let (clients, launchers) = platform::windows::roblox_open_counts();
    // No Mac as limpezas do Windows não existem; ainda assim o portão é honesto.
    #[cfg(not(windows))]
    let (clients, launchers) = (platform::macos::get_roblox_pids().len(), 0);
    cleanup_gate_decision(cleanup_roblox_reason(clients, launchers), launch_queue_busy())
}

/// Pode rodar uma ferramenta de limpeza agora? (`open` + o motivo se não.)
#[tauri::command]
fn get_cleanup_gate() -> CleanupGate {
    match cleanup_gate() {
        Ok(()) => CleanupGate { open: true, reason: None },
        Err(reason) => CleanupGate { open: false, reason: Some(reason) },
    }
}

#[cfg(test)]
mod cleanup_gate_tests {
    use super::*;

    #[test]
    fn the_gate_is_open_with_roblox_stopped_and_no_launch() {
        assert_eq!(cleanup_gate_decision(cleanup_roblox_reason(0, 0), false), Ok(()));
    }

    #[test]
    fn an_open_client_or_launcher_closes_the_gate_with_a_plain_reason() {
        let one = cleanup_gate_decision(cleanup_roblox_reason(1, 0), false).unwrap_err();
        assert!(one.starts_with("1 Roblox client is open"), "{one}");
        let many = cleanup_gate_decision(cleanup_roblox_reason(3, 0), false).unwrap_err();
        assert!(many.starts_with("3 Roblox clients are open"), "{many}");
        let launcher = cleanup_gate_decision(cleanup_roblox_reason(0, 2), false).unwrap_err();
        assert!(launcher.contains("launcher or installer"), "{launcher}");
    }

    #[test]
    fn a_launch_in_progress_closes_the_gate_even_with_roblox_stopped() {
        let reason = cleanup_gate_decision(None, true).unwrap_err();
        assert!(reason.contains("launch is in progress"), "{reason}");
    }

    #[test]
    fn roblox_open_is_reported_before_the_launch() {
        let reason = cleanup_gate_decision(cleanup_roblox_reason(2, 0), true).unwrap_err();
        assert!(reason.contains("2 Roblox clients"), "{reason}");
    }

    #[test]
    fn the_command_answer_carries_the_reason_only_when_closed() {
        let closed = CleanupGate { open: false, reason: Some("x".into()) };
        let json = serde_json::to_value(&closed).unwrap();
        assert_eq!(json["open"], false);
        assert_eq!(json["reason"], "x");
    }
}

// ── processos presos (RAM+, onda 5) ─────────────────────────────────────────
//
// Junta os antigos "processos fantasma" e "cópias escondidas": um
// `RobloxPlayerBeta.exe` desta sessão do Windows, sem a janela do jogo
// (visível ou escondida) há mais de 150 s, fora do rastreador do app e que
// **não** é o processo da bandeja do Roblox (`--launch-to-tray` na linha de
// comando: fechá-lo quebra todo launch seguinte). Linha de comando que não deu
// para ler nunca entra. O launcher e o crash handler nunca entram. Só no
// clique (ou no intervalo opcional, desligado por padrão), nunca durante um
// launch, e **falha fechado**: sem a leitura das linhas de comando ou com a
// varredura dos clientes do site atrasada (primeiros segundos do app, trava
// envenenada), não fecha nada. Um cliente de conta ou do site tem a janela do
// jogo: nunca é fechado aqui (CLAUDE.md, "nada fecha cliente de outra conta").
//
// Para tirar o "fechar" e deixar só o "achar" (opção (a) da auditoria de
// 05/12/2026): apagar `close_one_stuck_process`, `close_stuck_processes_now`,
// o comando `close_stuck_processes`, o intervalo em `start_cleanup_loops` e a
// entrada no contrato b02; o "achar" não depende de nada disso.

/// O único executável que pode contar como preso.
const STUCK_PLAYER_EXE: &str = "RobloxPlayerBeta.exe";

/// Um processo do Roblox visto pela varredura de presos.
#[derive(Debug, Clone)]
struct PlayerProcessView {
    pid: u32,
    exe: String,
    /// Tem a janela do jogo (`WINDOWSCLIENT`), visível ou escondida.
    has_game_window: bool,
    /// Criação do processo (ms Unix); `None` = não deu para ler.
    created_ms: Option<i64>,
    /// Linha de comando (WMI); `None` = não deu para ler (nunca entra).
    command_line: Option<String>,
    /// Da mesma sessão do Windows que o app (rodando como admin, a lista de
    /// processos traz clientes de outro usuário).
    same_session: bool,
}

/// Um processo preso, para a tela.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StuckProcess {
    pid: u32,
    age_secs: u64,
    #[serde(skip)]
    created_ms: i64,
}

/// Os presos entre `views`. Idade desconhecida nunca entra (melhor não acusar
/// um cliente que acabou de abrir).
fn pick_stuck_processes(
    views: &[PlayerProcessView],
    now_ms: i64,
    tracked: &[u32],
    min_age_secs: u64,
) -> Vec<StuckProcess> {
    views
        .iter()
        .filter(|v| v.exe.eq_ignore_ascii_case(STUCK_PLAYER_EXE))
        .filter(|v| v.same_session)
        .filter(|v| v.command_line.as_deref().is_some_and(|line| !is_tray_command_line(line)))
        .filter(|v| !v.has_game_window)
        .filter(|v| !tracked.contains(&v.pid))
        .filter_map(|v| {
            let created = v.created_ms?;
            let age_secs = (now_ms.saturating_sub(created).max(0) / 1000) as u64;
            (age_secs >= min_age_secs).then_some(StuckProcess { pid: v.pid, age_secs, created_ms: created })
        })
        .collect()
}

/// Por que não fechar presos agor/// A linha de comando é a do processo da bandeja do Roblox?
fn is_tray_command_line(line: &str) -> bool {
    line.to_ascii_lowercase().contains("--launch-to-tray")
}

/// Por quanto tempo a última varredura dos clientes do site vale como "pronta"
/// (ela roda a cada 5 s; mais velha que isto = varredor travado).
const SITE_SCAN_MAX_AGE_MS: i64 = 30_000;

/// A varredura dos clientes do site rodou há pouco? `0` = nunca rodou (os
/// primeiros segundos do app).
fn site_scan_is_fresh(last_ok_ms: i64, now_ms: i64) -> bool {
    last_ok_ms > 0 && now_ms.saturating_sub(last_ok_ms) <= SITE_SCAN_MAX_AGE_MS
}

/// Por que não fechar presos agora (`None` = pode). Um launch em andamento
/// (fila, Auto Rejoin, ou um launch esperando o PID) sempre segura; e sem as
/// leituras de que a decisão depende (`lists_ready`: linhas de comando lidas e
/// varredura do site recente) não fecha nada (falha fechado).
fn stuck_close_refusal(launch_busy: bool, waiting_for_pid: bool, lists_ready: bool) -> Option<String> {
    if launch_busy || waiting_for_pid {
        return Some("A launch is in progress. Stuck processes are only closed when no launch is running.".to_string());
    }
    (!lists_ready).then(|| {
        "Couldn't confirm which Roblox processes are safe to close right now. Nothing was closed; try again in a moment."
            .to_string()
    })
}

/// O intervalo automático venceu? `minutes <= 0` = desligado (o padrão).
fn stuck_interval_due(since_last: std::time::Duration, minutes: i64) -> bool {
    minutes > 0 && since_last >= std::time::Duration::from_secs(minutes as u64 * 60)
}

/// O resultado de "Close stuck processes".
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StuckCloseReport {
    closed: u32,
    /// Mudou entre a lista e o fechamento (ganhou janela, foi rastreado,
    /// saiu sozinho ou o PID foi reaproveitado): ficou como estava.
    skipped: u32,
    /// Por que nada foi fechado (launch em andamento, leituras que falharam).
    refused: Option<String>,
}

#[cfg(target_os = "windows")]
fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Os processos do Player com o que a decisão precisa. `None` = a leitura das
/// linhas de comando (WMI) falhou: ninguém pode ser dado como preso.
#[cfg(target_os = "windows")]
fn collect_player_process_views() -> Option<Vec<PlayerProcessView>> {
    use platform::windows as w;
    let pids = w::get_roblox_pids();
    if pids.is_empty() {
        return Some(Vec::new());
    }
    let lines = w::read_player_command_lines()?;
    Some(
        pids.into_iter()
            .map(|pid| {
                let known = lines.by_pid.get(&pid);
                PlayerProcessView {
                    pid,
                    exe: STUCK_PLAYER_EXE.to_string(),
                    has_game_window: w::has_roblox_game_window(pid),
                    created_ms: w::process_created_ms(pid),
                    command_line: known.and_then(|p| p.command_line.clone()),
                    same_session: known.is_some_and(|p| p.session == Some(lines.own_session)),
                }
            })
            .collect(),
    )
}

/// Os presos agora. `Err` = não deu para ler o que a decisão precisa.
#[cfg(target_os = "windows")]
fn find_stuck_now() -> Result<Vec<StuckProcess>, String> {
    let views = collect_player_process_views().ok_or_else(|| "Couldn't read the running processes.".to_string())?;
    let tracked = platform::windows::tracker().get_tracked_pids();
    Ok(pick_stuck_processes(&views, now_unix_ms(), &tracked, STUCK_PROCESS_MIN_AGE_SECS))
}

#[cfg(target_os = "windows")]
fn site_scan_ready() -> bool {
    site_scan_is_fresh(platform::windows::last_site_scan_ok_ms(), now_unix_ms())
}

/// Confere de novo um preso logo antes de fechar: nenhum launch começou, a
/// varredura do site segue em dia, ainda sem a janela do jogo e ainda fora do
/// rastreador. A mesma criação (mesmo processo, logo a mesma linha de comando)
/// é conferida no handle que fecha (`kill_process_created`).
#[cfg(target_os = "windows")]
fn still_stuck(stuck: &StuckProcess) -> bool {
    use platform::windows as w;
    stuck_close_refusal(launch_queue_busy(), w::launch_waiting_for_pid(), site_scan_ready()).is_none()
        && !w::has_roblox_game_window(stuck.pid)
        && !w::tracker().get_tracked_pids().contains(&stuck.pid)
}

/// Fecha um preso, conferido de novo na hora. É o caminho de fechar processo
/// desta tela (`b02_only_known_paths_terminate_processes` o conhece pelo nome).
#[cfg(target_os = "windows")]
fn close_one_stuck_process(stuck: &StuckProcess) -> bool {
    still_stuck(stuck) && platform::windows::kill_process_created(stuck.pid, Some(stuck.created_ms)).is_ok()
}

#[cfg(target_os = "windows")]
fn close_stuck_processes_now() -> StuckCloseReport {
    use platform::windows as w;
    let refuse = |reason: String| StuckCloseReport { refused: Some(reason), ..Default::default() };
    if let Some(reason) = stuck_close_refusal(launch_queue_busy(), w::launch_waiting_for_pid(), site_scan_ready()) {
        return refuse(reason);
    }
    let found = match find_stuck_now() {
        Ok(found) => found,
        // Sem as linhas de comando, nada fecha.
        Err(_) => return refuse(stuck_close_refusal(false, false, false).unwrap_or_default()),
    };
    let mut report = StuckCloseReport::default();
    for stuck in found {
        if close_one_stuck_process(&stuck) {
            report.closed += 1;
        } else {
            report.skipped += 1;
        }
    }
    report
}

/// Os processos presos agora (só lê).
#[tauri::command]
async fn find_stuck_processes() -> Result<Vec<StuckProcess>, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(find_stuck_now).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(Vec::new())
    }
}

/// Fecha os presos (o botão). Recusa durante um launch e sem as leituras.
#[tauri::command]
async fn close_stuck_processes() -> StuckCloseReport {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(close_stuck_processes_now).await.unwrap_or_default()
    }
    #[cfg(not(target_os = "windows"))]
    {
        StuckCloseReport::default()
    }
}

#[cfg(test)]
mod cleanup_stuck_tests {
    use super::*;

    const NOW: i64 = 1_000_000_000;
    const GAME: &str = "\"C:\\R\\RobloxPlayerBeta.exe\" --app -t x -j y";
    const TRAY: &str = "\"C:\\R\\RobloxPlayerBeta.exe\" --launch-to-tray";

    fn view(pid: u32, exe: &str, window: bool, age_secs: Option<i64>) -> PlayerProcessView {
        PlayerProcessView {
            pid,
            exe: exe.to_string(),
            has_game_window: window,
            created_ms: age_secs.map(|a| NOW - a * 1000),
            command_line: Some(GAME.to_string()),
            same_session: true,
        }
    }

    #[test]
    fn only_an_old_windowless_untracked_player_is_stuck() {
        let views = [
            view(1, "RobloxPlayerBeta.exe", false, Some(151)),
            view(2, "RobloxPlayerBeta.exe", true, Some(9_000)),
            view(3, "RobloxPlayerBeta.exe", false, Some(149)),
            view(4, "RobloxPlayerBeta.exe", false, None),
        ];
        let got = pick_stuck_processes(&views, NOW, &[], 150);
        assert_eq!(got.iter().map(|s| s.pid).collect::<Vec<_>>(), vec![1]);
        assert_eq!(got[0].age_secs, 151);
    }

    #[test]
    fn the_roblox_tray_process_is_never_stuck() {
        // `--launch-to-tray`: sem janela, sem rastreio, velho. Fechá-lo quebra
        // todo launch seguinte (docs/ideias-de-outros-gerenciadores.md).
        let mut tray = view(30, "RobloxPlayerBeta.exe", false, Some(100_000));
        tray.command_line = Some(TRAY.to_string());
        let mut upper = view(31, "RobloxPlayerBeta.exe", false, Some(100_000));
        upper.command_line = Some(TRAY.to_uppercase());
        assert!(pick_stuck_processes(&[tray, upper], NOW, &[], 150).is_empty());
    }

    #[test]
    fn an_unreadable_command_line_is_never_stuck() {
        let mut unknown = view(32, "RobloxPlayerBeta.exe", false, Some(100_000));
        unknown.command_line = None;
        assert!(pick_stuck_processes(&[unknown], NOW, &[], 150).is_empty());
    }

    #[test]
    fn a_process_of_another_windows_session_is_never_stuck() {
        let mut other = view(33, "RobloxPlayerBeta.exe", false, Some(100_000));
        other.same_session = false;
        assert!(pick_stuck_processes(&[other], NOW, &[], 150).is_empty());
    }

    #[test]
    fn a_client_hidden_by_another_program_is_never_stuck() {
        // `has_game_window` conta a janela escondida também: com ela, nunca.
        let views = [view(7, "RobloxPlayerBeta.exe", true, Some(100_000))];
        assert!(pick_stuck_processes(&views, NOW, &[], 150).is_empty());
    }

    #[test]
    fn tracked_clients_are_never_stuck_and_an_untracked_windowless_one_is_found() {
        // O varredor do site lista todo processo não rastreado: excluir a
        // lista dele fazia o recurso nunca achar nada. Quem protege o cliente
        // do site é a janela do jogo; o processo da bandeja sai pela linha de comando.
        let views = [
            view(10, "RobloxPlayerBeta.exe", false, Some(600)),
            view(12, "RobloxPlayerBeta.exe", false, Some(600)),
        ];
        let got = pick_stuck_processes(&views, NOW, &[10], 150);
        assert_eq!(got.iter().map(|s| s.pid).collect::<Vec<_>>(), vec![12]);
    }

    #[test]
    fn the_launcher_and_the_crash_handler_never_count() {
        let views = [
            view(20, "RobloxPlayerLauncher.exe", false, Some(600)),
            view(21, "RobloxCrashHandler.exe", false, Some(600)),
        ];
        assert!(pick_stuck_processes(&views, NOW, &[], 150).is_empty());
    }

    #[test]
    fn a_launch_in_progress_or_lists_not_ready_refuse_the_close() {
        assert!(stuck_close_refusal(true, false, true).is_some());
        assert!(stuck_close_refusal(false, true, true).is_some());
        assert!(stuck_close_refusal(false, false, false).is_some(), "fails closed");
        assert_eq!(stuck_close_refusal(false, false, true), None);
    }

    #[test]
    fn the_site_scan_counts_as_ready_only_when_recent() {
        assert!(!site_scan_is_fresh(0, NOW), "never ran (first seconds after start)");
        assert!(site_scan_is_fresh(NOW - 5_000, NOW));
        assert!(!site_scan_is_fresh(NOW - SITE_SCAN_MAX_AGE_MS - 1, NOW), "stale (scanner lock failing)");
    }

    #[test]
    fn the_automatic_interval_is_off_at_zero_and_due_after_the_minutes() {
        use std::time::Duration;
        assert!(!stuck_interval_due(Duration::from_secs(99_999), 0));
        assert!(!stuck_interval_due(Duration::from_secs(99_999), -3));
        assert!(!stuck_interval_due(Duration::from_secs(299), 5));
        assert!(stuck_interval_due(Duration::from_secs(300), 5));
    }

    #[test]
    fn the_scan_uses_the_150_second_rule_of_the_launch_check() {
        assert_eq!(STUCK_PROCESS_MIN_AGE_SECS, 150);
    }

    #[test]
    fn the_report_never_sends_the_creation_time() {
        let stuck = StuckProcess { pid: 5, age_secs: 200, created_ms: 123 };
        let json = serde_json::to_value(&stuck).unwrap();
        assert_eq!(json, serde_json::json!({ "pid": 5, "ageSecs": 200 }));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn closing_terminates_through_the_creation_checked_handle() {
        let source = include_str!("cleanup.rs");
        let close = &source[source.find("fn close_one_stuck_process").unwrap()..];
        let close = &close[..close.find("\n}\n").unwrap()];
        assert!(close.contains("kill_process_created(stuck.pid, Some(stuck.created_ms))"), "{close}");
    }
}

// ── limpeza de logs, dumps, cache e imagens (RAM+, onda 5) ─────────────────
//
// Só pastas que o isolamento Light/Full já apaga (`wipe_light`,
// `wipe_full_versions` em platform/windows/isolation.rs): os logs, o cache
// HTTP, o `%TEMP%\Roblox*` e os Downloads do Roblox. Nunca a pasta Versions,
// nunca as configurações (GlobalBasicSettings, ClientSettings), nunca o
// registro (a chave do canal fica intocada). Mostra o tamanho antes; só roda
// com o portão aberto, conferido de novo antes de **cada** arquivo.

/// O que a pessoa pode limpar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum CleanupCategory {
    /// Os logs do Roblox (fora os dumps).
    Logs,
    /// Os dumps de queda (`*.dmp`) das pastas de log.
    Dumps,
    /// Cache HTTP, `%TEMP%\Roblox*` e os Downloads do Roblox.
    Cache,
    /// A lista de imagens de avatar e ícones que o app guarda na memória (o app
    /// não grava imagem nenhuma em disco). Não precisa do Roblox fechado.
    AvatarImages,
}

const DISK_CLEANUP_CATEGORIES: [CleanupCategory; 3] =
    [CleanupCategory::Logs, CleanupCategory::Dumps, CleanupCategory::Cache];

/// As pastas-base do usuário (`%LOCALAPPDATA%`, `%APPDATA%`, `%TEMP%`).
#[derive(Debug, Clone, Default)]
struct CleanupRoots {
    local: Option<std::path::PathBuf>,
    roaming: Option<std::path::PathBuf>,
    temp: Option<std::path::PathBuf>,
}

impl CleanupRoots {
    fn from_env() -> Self {
        let dir = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty()).map(std::path::PathBuf::from);
        Self { local: dir("LOCALAPPDATA"), roaming: dir("APPDATA"), temp: dir("TEMP") }
    }

    /// As pastas de log do Roblox (as mesmas do isolamento).
    fn log_dirs(&self) -> Vec<std::path::PathBuf> {
        let mut out = Vec::new();
        if let Some(roaming) = &self.roaming {
            out.push(roaming.join("Roblox").join("logs"));
        }
        if let Some(local) = &self.local {
            out.push(local.join("Roblox").join("Logs"));
        }
        out
    }

    /// Onde o Roblox guarda cache (as mesmas do isolamento). `temp_entries`
    /// são os nomes de `%TEMP%` (só os `Roblox*` entram).
    fn cache_paths(&self, temp_entries: &[String]) -> Vec<std::path::PathBuf> {
        let mut out = Vec::new();
        if let Some(roaming) = &self.roaming {
            out.push(roaming.join("Roblox").join("http"));
        }
        if let Some(temp) = &self.temp {
            let mut names: Vec<&String> =
                temp_entries.iter().filter(|n| n.to_lowercase().starts_with("roblox")).collect();
            names.sort();
            out.extend(names.into_iter().map(|n| temp.join(n)));
        }
        if let Some(local) = &self.local {
            out.push(local.join("Roblox").join("Downloads"));
        }
        out
    }
}

fn is_dump_file(path: &std::path::Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("dmp"))
}

/// O arquivo entra nesta categoria? Os logs e os dumps moram nas mesmas
/// pastas: a extensão separa.
fn file_in_category(category: CleanupCategory, path: &std::path::Path) -> bool {
    match category {
        CleanupCategory::Logs => !is_dump_file(path),
        CleanupCategory::Dumps => is_dump_file(path),
        CleanupCategory::Cache => true,
        CleanupCategory::AvatarImages => false,
    }
}

/// As pastas/arquivos que uma categoria percorre.
fn cleanup_paths(category: CleanupCategory, roots: &CleanupRoots, temp_entries: &[String]) -> Vec<std::path::PathBuf> {
    match category {
        CleanupCategory::Logs | CleanupCategory::Dumps => roots.log_dirs(),
        CleanupCategory::Cache => roots.cache_paths(temp_entries),
        CleanupCategory::AvatarImages => Vec::new(),
    }
}

fn temp_entry_names(roots: &CleanupRoots) -> Vec<String> {
    roots
        .temp
        .as_ref()
        .and_then(|t| std::fs::read_dir(t).ok())
        .map(|entries| entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
        .unwrap_or_default()
}

/// Visita cada arquivo debaixo de `path` sem seguir atalho de pasta.
fn visit_cleanup_files(path: &std::path::Path, visit: &mut dyn FnMut(&std::path::Path, u64)) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_file() {
        visit(path, meta.len());
        return;
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        visit_cleanup_files(&entry.path(), visit);
    }
}

/// O tamanho de uma categoria, para a tela.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupSize {
    category: CleanupCategory,
    bytes: u64,
    /// Arquivos no disco; para as imagens de avatar, quantas estão guardadas.
    items: u64,
}

fn measure_category(category: CleanupCategory, roots: &CleanupRoots, temp_entries: &[String]) -> CleanupSize {
    let mut size = CleanupSize { category, bytes: 0, items: 0 };
    for path in cleanup_paths(category, roots, temp_entries) {
        visit_cleanup_files(&path, &mut |file, bytes| {
            if file_in_category(category, file) {
                size.bytes += bytes;
                size.items += 1;
            }
        });
    }
    size
}

/// O resultado de "Clean".
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupReport {
    removed: u64,
    bytes_freed: u64,
    /// Arquivos que não saíram (em uso, sem permissão): ficaram como estavam.
    skipped: u64,
    /// Por que parou antes do fim (o Roblox abriu, um launch começou).
    stopped: Option<String>,
}

/// Apaga os arquivos das categorias, perguntando ao `gate` antes de **cada**
/// um. O portão fechou no meio: para ali, com o motivo. Pastas ficam (o
/// Roblox as recria de qualquer jeito); só arquivos saem.
fn run_disk_cleanup(
    categories: &[CleanupCategory],
    roots: &CleanupRoots,
    temp_entries: &[String],
    gate: &dyn Fn() -> Result<(), String>,
) -> CleanupReport {
    let mut report = CleanupReport::default();
    if let Err(reason) = gate() {
        report.stopped = Some(reason);
        return report;
    }
    for category in DISK_CLEANUP_CATEGORIES.iter().filter(|c| categories.contains(c)) {
        for path in cleanup_paths(*category, roots, temp_entries) {
            let mut files = Vec::new();
            visit_cleanup_files(&path, &mut |file, bytes| {
                if file_in_category(*category, file) {
                    files.push((file.to_path_buf(), bytes));
                }
            });
            for (file, bytes) in files {
                if let Err(reason) = gate() {
                    report.stopped = Some(reason);
                    return report;
                }
                match std::fs::remove_file(&file) {
                    Ok(()) => {
                        report.removed += 1;
                        report.bytes_freed += bytes;
                    }
                    Err(_) => report.skipped += 1,
                }
            }
        }
    }
    report
}

/// Por quanto tempo um "pode" do portão vale durante a limpeza. Perguntar a
/// lista de processos antes de cada arquivo de um cache de 10 mil arquivos
/// levaria minutos; um quarto de segundo de memória mantém a parada quase
/// imediata quando o Roblox abre.
const CLEANUP_GATE_MEMO: std::time::Duration = std::time::Duration::from_millis(250);

/// O portão com memória: um `Ok` vale por `window` (pelo relógio `now`); um
/// `Err` nunca é guardado (para a limpeza na hora, de qualquer jeito).
fn memo_open_gate<'a>(
    inner: &'a dyn Fn() -> Result<(), String>,
    now: &'a dyn Fn() -> std::time::Duration,
    window: std::time::Duration,
) -> impl Fn() -> Result<(), String> + 'a {
    let last_open: std::cell::Cell<Option<std::time::Duration>> = std::cell::Cell::new(None);
    move || {
        let t = now();
        if let Some(at) = last_open.get() {
            if t.saturating_sub(at) < window {
                return Ok(());
            }
        }
        let result = inner();
        last_open.set(result.is_ok().then_some(t));
        result
    }
}

/// Os tamanhos de cada categoria (só lê; não precisa do Roblox fechado).
#[tauri::command]
async fn measure_cleanup(image_cache: tauri::State<'_, ImageCache>) -> Result<Vec<CleanupSize>, String> {
    let mut sizes = tauri::async_runtime::spawn_blocking(|| {
        let roots = CleanupRoots::from_env();
        let temp = temp_entry_names(&roots);
        DISK_CLEANUP_CATEGORIES.iter().map(|c| measure_category(*c, &roots, &temp)).collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    sizes.push(CleanupSize {
        category: CleanupCategory::AvatarImages,
        bytes: 0,
        items: image_cache.get_cached_thumbnails().await.len() as u64,
    });
    Ok(sizes)
}

/// Limpa as categorias escolhidas. As do disco só com o Roblox parado e
/// nenhum launch em andamento (conferido antes de cada arquivo).
#[tauri::command]
async fn run_cleanup(
    image_cache: tauri::State<'_, ImageCache>,
    categories: Vec<CleanupCategory>,
) -> Result<CleanupReport, String> {
    let disk: Vec<CleanupCategory> = categories.iter().copied().filter(|c| DISK_CLEANUP_CATEGORIES.contains(c)).collect();
    let mut report = if disk.is_empty() {
        CleanupReport::default()
    } else {
        tauri::async_runtime::spawn_blocking(move || {
            let roots = CleanupRoots::from_env();
            let temp = temp_entry_names(&roots);
            let started = std::time::Instant::now();
            let clock = move || started.elapsed();
            let gate = memo_open_gate(&cleanup_gate, &clock, CLEANUP_GATE_MEMO);
            run_disk_cleanup(&disk, &roots, &temp, &gate)
        })
        .await
        .map_err(|e| e.to_string())?
    };
    if categories.contains(&CleanupCategory::AvatarImages) {
        let count = image_cache.get_cached_thumbnails().await.len() as u64;
        image_cache.clear_cache().await;
        report.removed += count;
    }
    Ok(report)
}

#[cfg(test)]
mod cleanup_gate_memo_tests {
    use super::*;
    use std::cell::Cell;
    use std::time::Duration;

    #[test]
    fn an_open_gate_is_asked_again_only_after_the_memo_window() {
        let asked = Cell::new(0u32);
        let now = Cell::new(Duration::ZERO);
        let inner = || {
            asked.set(asked.get() + 1);
            Ok(())
        };
        let clock = || now.get();
        let gate = memo_open_gate(&inner, &clock, CLEANUP_GATE_MEMO);
        for _ in 0..1000 {
            assert!(gate().is_ok());
        }
        assert_eq!(asked.get(), 1, "10k files must not ask the process list 10k times");
        now.set(CLEANUP_GATE_MEMO);
        assert!(gate().is_ok());
        assert_eq!(asked.get(), 2);
    }

    #[test]
    fn a_closed_gate_is_never_memoised() {
        let asked = Cell::new(0u32);
        let inner = || {
            asked.set(asked.get() + 1);
            Err("open".to_string())
        };
        let clock = || Duration::ZERO;
        let gate = memo_open_gate(&inner, &clock, CLEANUP_GATE_MEMO);
        assert!(gate().is_err());
        assert!(gate().is_err());
        assert_eq!(asked.get(), 2);
    }

    #[test]
    fn the_memo_window_is_a_quarter_second() {
        assert_eq!(CLEANUP_GATE_MEMO, Duration::from_millis(250));
    }
}

#[cfg(test)]
mod cleanup_files_tests {
    use super::*;
    use std::path::{Path, PathBuf};

    /// Pasta temporária própria do teste, apagada no fim.
    struct TestDir(std::path::PathBuf);
    impl TestDir {
        fn new(tag: &str) -> Self {
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("multialt-{tag}-{}-{nanos}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn roots(base: &Path) -> CleanupRoots {
        CleanupRoots {
            local: Some(base.join("Local")),
            roaming: Some(base.join("Roaming")),
            temp: Some(base.join("Temp")),
        }
    }

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    /// As pastas que o isolamento Light/Full apaga, com as mesmas bases.
    fn isolation_paths(r: &CleanupRoots, temp_entries: &[String]) -> Vec<PathBuf> {
        let roaming = r.roaming.clone().unwrap().join("Roblox");
        let local = r.local.clone().unwrap().join("Roblox");
        let mut out = vec![roaming.join("http"), roaming.join("logs"), local.join("Downloads"), local.join("Logs")];
        let temp = r.temp.clone().unwrap();
        out.extend(temp_entries.iter().filter(|n| n.to_lowercase().starts_with("roblox")).map(|n| temp.join(n)));
        out
    }

    #[test]
    fn every_target_is_something_isolation_already_deletes() {
        let base = PathBuf::from("C:/u");
        let r = roots(&base);
        let temp = vec!["Roblox".to_string(), "RobloxIdle".to_string(), "Other".to_string()];
        let allowed = isolation_paths(&r, &temp);
        for category in DISK_CLEANUP_CATEGORIES {
            for path in cleanup_paths(category, &r, &temp) {
                assert!(allowed.iter().any(|a| path.starts_with(a)), "{category:?}: {}", path.display());
            }
        }
        assert!(cleanup_paths(CleanupCategory::Cache, &r, &temp).iter().all(|p| !p.ends_with("Other")));
    }

    #[test]
    fn versions_settings_and_local_storage_are_never_targets() {
        let r = roots(Path::new("C:/u"));
        let temp = vec!["Roblox".to_string()];
        for category in DISK_CLEANUP_CATEGORIES {
            for path in cleanup_paths(category, &r, &temp) {
                let text = path.to_string_lossy().to_lowercase();
                for forbidden in ["versions", "globalbasicsettings", "clientsettings", "localstorage", "rbx-storage"] {
                    assert!(!text.contains(forbidden), "{}", path.display());
                }
            }
        }
    }

    #[test]
    fn logs_and_dumps_split_by_extension_and_the_size_comes_first() {
        let dir = TestDir::new("w5-1");
        let r = roots(dir.path());
        let logs = dir.path().join("Local").join("Roblox").join("Logs");
        write(&logs.join("a.log"), b"12345");
        write(&logs.join("crashes").join("b.dmp"), b"123");
        write(&dir.path().join("Local").join("Roblox").join("Versions").join("v").join("x.exe"), b"keep");
        let logs_size = measure_category(CleanupCategory::Logs, &r, &[]);
        assert_eq!((logs_size.bytes, logs_size.items), (5, 1));
        let dumps_size = measure_category(CleanupCategory::Dumps, &r, &[]);
        assert_eq!((dumps_size.bytes, dumps_size.items), (3, 1));
        // Medir não apaga nada.
        assert!(logs.join("a.log").exists());
    }

    #[test]
    fn cleaning_removes_only_the_chosen_category_and_never_versions() {
        let dir = TestDir::new("w5-2");
        let r = roots(dir.path());
        let logs = dir.path().join("Local").join("Roblox").join("Logs");
        let version = dir.path().join("Local").join("Roblox").join("Versions").join("v").join("x.exe");
        write(&logs.join("a.log"), b"12345");
        write(&logs.join("b.dmp"), b"123");
        write(&version, b"keep");
        let report = run_disk_cleanup(&[CleanupCategory::Logs], &r, &[], &|| Ok(()));
        assert_eq!((report.removed, report.bytes_freed, report.stopped.clone()), (1, 5, None));
        assert!(!logs.join("a.log").exists());
        assert!(logs.join("b.dmp").exists(), "dumps were not chosen");
        assert!(version.exists());
    }

    #[test]
    fn a_closed_gate_cleans_nothing() {
        let dir = TestDir::new("w5-3");
        let r = roots(dir.path());
        let log = dir.path().join("Roaming").join("Roblox").join("logs").join("a.log");
        write(&log, b"1");
        let report = run_disk_cleanup(&[CleanupCategory::Logs], &r, &[], &|| Err("1 Roblox client is open.".into()));
        assert_eq!(report.removed, 0);
        assert_eq!(report.stopped.as_deref(), Some("1 Roblox client is open."));
        assert!(log.exists());
    }

    #[test]
    fn the_gate_is_asked_again_before_each_file_and_stops_the_moment_roblox_opens() {
        let dir = TestDir::new("w5-4");
        let r = roots(dir.path());
        let logs = dir.path().join("Roaming").join("Roblox").join("logs");
        for name in ["1.log", "2.log", "3.log"] {
            write(&logs.join(name), b"x");
        }
        let asked = std::cell::Cell::new(0u32);
        // Pergunta 1 = antes de começar; 2 = antes do 1º arquivo; 3 = antes do 2º (Roblox abriu).
        let gate = || {
            asked.set(asked.get() + 1);
            if asked.get() >= 3 { Err("Roblox opened".to_string()) } else { Ok(()) }
        };
        let report = run_disk_cleanup(&[CleanupCategory::Logs], &r, &[], &gate);
        assert_eq!(report.removed, 1);
        assert_eq!(report.stopped.as_deref(), Some("Roblox opened"));
        assert_eq!(std::fs::read_dir(&logs).unwrap().count(), 2);
    }
}

// ── status do Roblox (RAM+, onda 5) ─────────────────────────────────────────

/// O status dos serviços do Roblox (api/roblox_status.rs). A tela só chama
/// quando a seção Checks and cleanup abre.
#[tauri::command]
async fn get_roblox_status() -> Result<api::roblox_status::RobloxStatus, String> {
    api::roblox_status::fetch_roblox_status().await
}

// ── cartão "Roblox client" (RAM+, onda 5) ───────────────────────────────────

/// O estado da build de produção (platform/windows/roblox_client_card.rs).
#[tauri::command]
async fn get_roblox_client_card() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        serde_json::to_value(platform::windows::roblox_client_card().await).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(serde_json::json!({ "current": null, "installed": null, "state": "unknown" }))
    }
}

/// Baixa a build atual para uma pasta nova (`Ok(false)` = já estava lá).
#[tauri::command]
async fn download_roblox_update() -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        platform::windows::download_current_roblox_build().await
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Only on Windows.".to_string())
    }
}

// ── os intervalos opcionais (desligados por padrão) ─────────────────────────

/// `General.StuckProcessCleanupMinutes`: fechar os presos sozinho a cada N
/// minutos (0 = desligado, o padrão).
const STUCK_INTERVAL_KEY: &str = "StuckProcessCleanupMinutes";
/// `General.AutoDownloadRobloxUpdates`: baixar a build nova sozinho (desligado).
const AUTO_DOWNLOAD_KEY: &str = "AutoDownloadRobloxUpdates";
/// De quanto em quanto tempo a build nova é procurada, com a opção ligada.
const AUTO_DOWNLOAD_EVERY: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// O laço acorda a cada minuto para ler as opções (mudam sem reiniciar).
const CLEANUP_LOOP_TICK: std::time::Duration = std::time::Duration::from_secs(60);

/// A busca da build nova venceu? Só com a opção ligada; a primeira vem depois
/// de um intervalo (nada roda ao abrir o app).
fn auto_download_due(enabled: bool, since_last: std::time::Duration) -> bool {
    enabled && since_last >= AUTO_DOWNLOAD_EVERY
}

/// Liga o laço dos dois intervalos. Os dois nascem desligados e nunca rodam
/// durante um launch.
#[cfg(target_os = "windows")]
fn start_cleanup_loops(app: tauri::AppHandle) {
    use tauri::Manager as _;
    tauri::async_runtime::spawn(async move {
        let mut last_stuck = std::time::Instant::now();
        let mut last_download = std::time::Instant::now();
        loop {
            tokio::time::sleep(CLEANUP_LOOP_TICK).await;
            let settings = app.state::<SettingsStore>();
            let minutes = settings.get_int("General", STUCK_INTERVAL_KEY).unwrap_or(0);
            let auto_download = settings.get_bool("General", AUTO_DOWNLOAD_KEY);
            let busy = launch_queue_busy() || platform::windows::launch_waiting_for_pid();
            if busy {
                continue;
            }
            if stuck_interval_due(last_stuck.elapsed(), minutes) {
                last_stuck = std::time::Instant::now();
                let report = tauri::async_runtime::spawn_blocking(close_stuck_processes_now).await.unwrap_or_default();
                if report.closed > 0 {
                    emit_session_log(
                        &app,
                        "info",
                        "stuck-processes",
                        log_msg!("Closed {{count}} stuck Roblox processes (no game window)", count = report.closed),
                    );
                }
            }
            if auto_download_due(auto_download, last_download.elapsed()) {
                last_download = std::time::Instant::now();
                if let Ok(true) = platform::windows::download_current_roblox_build().await {
                    emit_session_log(&app, "info", "roblox-update", log_msg!("Downloaded the new Roblox build"));
                }
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn start_cleanup_loops(_app: tauri::AppHandle) {}

#[cfg(test)]
mod cleanup_loop_tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn the_auto_download_is_off_unless_turned_on_and_waits_one_interval() {
        assert!(!auto_download_due(false, Duration::from_secs(99_999)));
        assert!(!auto_download_due(true, Duration::from_secs(60)));
        assert!(auto_download_due(true, AUTO_DOWNLOAD_EVERY));
    }

    #[test]
    fn both_options_are_off_by_default() {
        // Fora do default_keys.json: ausentes do INI valem 0 / false.
        let defaults = include_str!("../data/settings/default_keys.json");
        for key in [STUCK_INTERVAL_KEY, AUTO_DOWNLOAD_KEY] {
            assert!(!defaults.contains(&format!("\"{key}\"")), "{key} must start off");
        }
        // E o reset sabe deles (voltam ao desligado).
        let reset = include_str!("../data/settings/reset_keys.json");
        for key in [STUCK_INTERVAL_KEY, AUTO_DOWNLOAD_KEY] {
            assert!(reset.contains(&format!("\"{key}\"")), "{key} missing from reset_keys.json");
        }
    }
}

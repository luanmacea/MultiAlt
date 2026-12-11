// Settings › Checks and cleanup (RAM+, onda 5): o que a parte do Windows lê
// para os processos presos. Só lê; quem fecha um processo é
// `commands/cleanup.rs` (pelo `kill_process` de sempre). Ver docs/features/checks-and-cleanup.md.

// ── processos presos ────────────────────────────────────────────────────────

/// A classe da janela do jogo do Roblox (a mesma que capture.rs procura).
const ROBLOX_GAME_WINDOW_CLASS: &str = "WINDOWSCLIENT";

struct GameWindowSearch {
    pid: u32,
    found: bool,
}

unsafe extern "system" fn game_window_probe(hwnd: HWND, lparam: isize) -> i32 {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW;
    let search = &mut *(lparam as *mut GameWindowSearch);
    if window_pid(hwnd) != Some(search.pid) {
        return 1;
    }
    let mut class = [0u16; 64];
    let n = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
    if n > 0 && String::from_utf16_lossy(&class[..n as usize]) == ROBLOX_GAME_WINDOW_CLASS {
        search.found = true;
        return 0;
    }
    1
}

/// O processo tem a janela do jogo do Roblox, **visível ou escondida**? Um
/// cliente que outro programa escondeu continua com ela: nunca conta como
/// "sem janela" (e nunca é fechado como preso).
pub fn has_roblox_game_window(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let mut search = GameWindowSearch { pid, found: false };
    // SAFETY: `search` vive até o fim da enumeração, que é síncrona.
    unsafe {
        EnumWindows(Some(game_window_probe), &mut search as *mut GameWindowSearch as isize);
    }
    search.found
}

/// Há launch do app esperando o PID do cliente aparecer (o intervalo entre o
/// spawn e o rastreamento)? Os vencidos saem antes.
pub fn launch_waiting_for_pid() -> bool {
    let tracker = tracker();
    tracker.prune_expired_pending();
    !tracker_lock(&tracker.pending).is_empty()
}

// (A lista dos clientes do site não protege mais ninguém aqui: o varredor
// põe nela todo processo não rastreado. Só a hora da última varredura conta.)

// ── linha de comando e sessão de cada Player (WMI) ──────────────────────────

/// Um `RobloxPlayerBeta.exe` como o WMI o vê.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlayerCommandLine {
    /// Sessão do Windows; `None` = não veio.
    pub session: Option<u32>,
    /// `None` = o WMI não deu a linha (sem permissão, outro usuário).
    pub command_line: Option<String>,
}

/// As linhas de comando dos Players e a sessão do próprio app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlayerCommandLines {
    pub own_session: u32,
    pub by_pid: std::collections::HashMap<u32, PlayerCommandLine>,
}

/// Lê a saída do script: primeira linha `SESSION<tab><n>` (a sessão do
/// PowerShell, filho do app = a sessão do app), depois `pid<tab>sessão<tab>linha`.
/// Sem a linha da sessão, `None` (melhor não decidir nada).
pub fn parse_player_command_lines(text: &str) -> Option<PlayerCommandLines> {
    let mut lines = text.lines().map(|l| l.trim_end_matches('\r'));
    let own_session = lines.next()?.strip_prefix("SESSION\t")?.trim().parse::<u32>().ok()?;
    let mut by_pid = std::collections::HashMap::new();
    for line in lines {
        let mut parts = line.splitn(3, '\t');
        let Some(pid) = parts.next().and_then(|p| p.trim().parse::<u32>().ok()) else {
            continue;
        };
        let session = parts.next().and_then(|s| s.trim().parse::<u32>().ok());
        let command_line = parts.next().map(str::trim).filter(|c| !c.is_empty()).map(str::to_string);
        by_pid.insert(pid, PlayerCommandLine { session, command_line });
    }
    Some(PlayerCommandLines { own_session, by_pid })
}

const PLAYER_COMMAND_LINES_SCRIPT: &str = "$s=(Get-Process -Id $PID).SessionId; \"SESSION`t$s\"; Get-CimInstance Win32_Process -Filter \"Name='RobloxPlayerBeta.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.SessionId)`t$($_.CommandLine)\" }";

/// A linha de comando e a sessão de cada `RobloxPlayerBeta.exe`, pelo WMI via
/// PowerShell (sem código nativo novo). `None` = não deu para ler. Só roda no
/// clique (Find/Close, a checagem de avisos) ou no intervalo opcional.
pub fn read_player_command_lines() -> Option<PlayerCommandLines> {
    // Pelo caminho da pasta do sistema, nunca pelo nome solto (o Windows
    // procuraria primeiro na pasta do exe).
    let program = system_powershell_path().ok()?;
    let output = std::process::Command::new(program)
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-Command", PLAYER_COMMAND_LINES_SCRIPT])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_player_command_lines(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(test)]
mod player_command_lines_tests {
    use super::*;

    #[test]
    fn the_session_and_each_player_line_are_read() {
        let text = "SESSION\t1\r\n42\t1\t\"C:\\R\\RobloxPlayerBeta.exe\" --launch-to-tray\r\n43\t2\t\"C:\\R\\RobloxPlayerBeta.exe\" --app\r\n44\t1\t\r\n";
        let got = parse_player_command_lines(text).unwrap();
        assert_eq!(got.own_session, 1);
        assert_eq!(got.by_pid[&42].session, Some(1));
        assert!(got.by_pid[&42].command_line.as_deref().unwrap().contains("--launch-to-tray"));
        assert_eq!(got.by_pid[&43].session, Some(2));
        assert_eq!(got.by_pid[&44].command_line, None, "an empty line is unknown, not a game client");
    }

    /// Auditoria (05/12/2026): pelo nome solto, o Windows procura o
    /// `powershell.exe` primeiro na pasta do exe. O caminho vem da pasta do
    /// sistema, como no isolamento (`system_powershell_path`).
    #[test]
    fn the_command_line_read_runs_the_system_powershell_by_absolute_path() {
        let source = include_str!("cleanup_scan.rs");
        let start = source.find("pub fn read_player_command_lines").expect("reader");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end")];
        assert!(body.contains("system_powershell_path()"), "{body}");
        assert!(!body.contains("Command::new(\"powershell\")"), "never by bare name");
    }

    #[test]
    fn without_the_session_line_nothing_is_decided() {
        assert_eq!(parse_player_command_lines(""), None);
        assert_eq!(parse_player_command_lines("42\t1\tx"), None);
    }
}

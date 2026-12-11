// Processos do Windows: quem está rodando (pelo nome do executável) e o único
// ponto do app que encerra um processo (`kill_process`). Ver
// docs/features/launch.md e a tabela de quem pode fechar cliente no
// docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md (§8.4).

/// Visita cada processo aberto agora (uma foto do Toolhelp): `visit` recebe o
/// PID e o nome do executável e devolve `true` para seguir ou `false` para
/// parar. Sem foto (o Windows recusou) = nenhum processo. É o único laço do
/// app sobre a lista de processos.
fn for_each_process(mut visit: impl FnMut(u32, &str) -> bool) {
    // SAFETY: a foto é um handle nosso, fechado no fim; a entrada é uma struct
    // local com o `dwSize` que a API exige.
    unsafe {
        let listing = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if listing.is_null() || listing == INVALID_HANDLE_VALUE {
            return;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut has_entry = Process32FirstW(listing, &mut entry) != 0;
        while has_entry {
            let name_len = entry
                .szExeFile
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(entry.szExeFile.len());
            let exe = String::from_utf16_lossy(&entry.szExeFile[..name_len]);
            if !visit(entry.th32ProcessID, &exe) {
                break;
            }
            has_entry = Process32NextW(listing, &mut entry) != 0;
        }
        CloseHandle(listing);
    }
}

/// PIDs dos processos cujo executável é um dos `names` (sem diferença de
/// maiúsculas). Cada processo aparece uma vez, mesmo com nome repetido na lista.
fn find_pids_for_exes(names: &[&str]) -> Vec<u32> {
    let mut pids = Vec::new();
    if names.is_empty() {
        return pids;
    }
    for_each_process(|pid, exe| {
        if names.iter().any(|name| exe.eq_ignore_ascii_case(name)) {
            pids.push(pid);
        }
        true
    });
    pids
}

/// Nome do executável de `pid` (ex.: `Fishtrap.exe`), para mensagens.
pub fn exe_name_of(pid: u32) -> Option<String> {
    let mut name = None;
    for_each_process(|candidate, exe| {
        if candidate != pid {
            return true;
        }
        name = Some(exe.to_string());
        false
    });
    name
}

/// PIDs dos clientes do Roblox (só o Player: é ele que joga).
pub fn get_roblox_pids() -> Vec<u32> {
    find_pids_for_exes(&["RobloxPlayerBeta.exe"])
}

/// PIDs do Explorer: a área de trabalho é uma janela dele que cobre o monitor
/// inteiro, e não é "tela cheia" para o Modo AFK esperar.
pub fn get_shell_pids() -> Vec<u32> {
    find_pids_for_exes(&["explorer.exe"])
}

/// Todo processo do Roblox Player: o cliente, o launcher e o crash handler
/// (quem pode estar segurando as travas do Multi Roblox).
pub fn find_roblox_pids_all() -> Vec<u32> {
    find_pids_for_exes(&[
        "RobloxPlayerBeta.exe",
        "RobloxPlayerLauncher.exe",
        "RobloxCrashHandler.exe",
    ])
}

/// PIDs do RAM legado (o gerenciador antigo, que segura o mutex do Multi
/// Roblox). O próprio app nunca entra, mesmo que o exe tenha um desses nomes.
pub fn find_legacy_ram_pids() -> Vec<u32> {
    let own = std::process::id();
    let mut pids = find_pids_for_exes(&["Roblox Account Manager.exe", "RBX Alt Manager.exe"]);
    pids.retain(|pid| *pid != own);
    pids
}

/// PIDs que o próprio app mandou fechar (Fechar, Auto Rejoin, Watcher...). O
/// monitor de quedas (`commands/client_health.rs`) usa isto para não chamar de
/// "fechou sozinho" o cliente que o app fechou. Guarda só os últimos.
static TERMINATED_BY_APP: LazyLock<Mutex<std::collections::VecDeque<u32>>> =
    LazyLock::new(|| Mutex::new(std::collections::VecDeque::new()));
const TERMINATED_BY_APP_MEMORY: usize = 64;

fn note_terminated_by_app(pid: u32) {
    if let Ok(mut pids) = TERMINATED_BY_APP.lock() {
        pids.retain(|p| *p != pid);
        pids.push_back(pid);
        while pids.len() > TERMINATED_BY_APP_MEMORY {
            pids.pop_front();
        }
    }
}

/// PIDs que o app fechou por estarem doentes (travado, memória, sem conexão),
/// não por pedido de alguém. A reconexão os trata como queda.
static CLOSED_AS_UNHEALTHY: LazyLock<Mutex<std::collections::VecDeque<u32>>> =
    LazyLock::new(|| Mutex::new(std::collections::VecDeque::new()));

/// Anotar **antes** de fechar: a passada do monitor pode ver o processo morto
/// logo em seguida.
pub fn note_closed_as_unhealthy(pid: u32) {
    if let Ok(mut pids) = CLOSED_AS_UNHEALTHY.lock() {
        pids.retain(|p| *p != pid);
        pids.push_back(pid);
        while pids.len() > TERMINATED_BY_APP_MEMORY {
            pids.pop_front();
        }
    }
}

pub fn was_closed_as_unhealthy(pid: u32) -> bool {
    CLOSED_AS_UNHEALTHY
        .lock()
        .map(|pids| pids.contains(&pid))
        .unwrap_or(false)
}

pub fn was_terminated_by_app(pid: u32) -> bool {
    TERMINATED_BY_APP
        .lock()
        .map(|pids| pids.contains(&pid))
        .unwrap_or(false)
}

/// Quando o processo `pid` foi criado (ms desde 1970). É o que separa um
/// cliente do processo que herdou o PID dele depois que ele saiu (o Windows
/// reaproveita PIDs). `None` = o processo não existe ou não deu para ler.
pub fn process_created_ms(pid: u32) -> Option<i64> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessTimes, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: o handle é aberto e fechado aqui mesmo; as estruturas são nossas.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut created: FILETIME = std::mem::zeroed();
        let mut exited: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        let ok = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        Some(filetime_to_unix_ms(created.dwLowDateTime, created.dwHighDateTime))
    }
}

/// Encerra o processo `pid`. Anota o PID como "fechado pelo app" **antes** de
/// tentar, para o monitor de quedas não confundir com queda. Quem pode chamar
/// está na tabela do §8.4 da spec do B02 (uma conta, Close All, RAM legado e o
/// instalador).
pub fn kill_process(pid: u32) -> Result<(), String> {
    kill_process_created(pid, None)
}

/// Encerra `pid` por um handle só: com `expected_created`, confere no mesmo
/// handle que o processo é o mesmo (hora de criação) antes de terminar, para um
/// PID reaproveitado nunca ser fechado no lugar dele. É o único ponto que chama
/// `TerminateProcess` (contrato b02).
pub fn kill_process_created(pid: u32, expected_created: Option<i64>) -> Result<(), String> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessTimes, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: o handle é aberto e fechado aqui mesmo; as estruturas são nossas.
    unsafe {
        let access = if expected_created.is_some() {
            PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION
        } else {
            PROCESS_TERMINATE
        };
        let process = OpenProcess(access, 0, pid);
        if process.is_null() {
            return Err(format!("Failed to open process {}", pid));
        }
        if let Some(expected) = expected_created {
            let mut created: FILETIME = std::mem::zeroed();
            let mut exited: FILETIME = std::mem::zeroed();
            let mut kernel: FILETIME = std::mem::zeroed();
            let mut user: FILETIME = std::mem::zeroed();
            let read = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) != 0;
            if !read || filetime_to_unix_ms(created.dwLowDateTime, created.dwHighDateTime) != expected {
                CloseHandle(process);
                return Err(format!("Process {} is not the one that was checked", pid));
            }
        }
        // Cliente mutado pelo app: desmuta antes, senão o Windows grava o
        // mudo no caminho do exe e o próximo cliente dali nasce mudo
        // (live_audio.rs).
        live_audio_before_close(pid);
        note_terminated_by_app(pid);
        let terminated = TerminateProcess(process, 1) != 0;
        CloseHandle(process);
        if terminated {
            Ok(())
        } else {
            Err(format!("Failed to terminate process {}", pid))
        }
    }
}

/// "Close All Roblox": fecha todo cliente do Roblox Player e devolve quantos
/// fecharam. Só o botão explícito e o opt-in `AutoCloseRobloxForMultiRbx`
/// chegam aqui.
pub fn kill_all_roblox() -> u32 {
    get_roblox_pids()
        .into_iter()
        .filter(|pid| kill_process(*pid).is_ok())
        .count() as u32
}

#[cfg(test)]
mod win_process_tests {
    use super::*;

    // Enumeration only. `kill_process` / `kill_all_roblox` terminate real
    // processes and are deliberately never called from a test.

    #[test]
    fn find_pids_for_exes_returns_nothing_for_a_name_that_cannot_exist() {
        let pids = find_pids_for_exes(&["ram4-no-such-process-9f3c1d.exe"]);
        assert!(pids.is_empty(), "unexpected matches: {:?}", pids);
    }

    #[test]
    fn a_pid_the_app_closed_is_remembered_and_the_memory_is_bounded() {
        // Só a anotação: `kill_process` mesmo nunca é chamado em teste.
        note_terminated_by_app(4_294_967_001);
        assert!(was_terminated_by_app(4_294_967_001));
        for pid in 0..(TERMINATED_BY_APP_MEMORY as u32 + 1) {
            note_terminated_by_app(4_294_966_000 + pid);
        }
        assert!(!was_terminated_by_app(4_294_967_001));
        assert!(TERMINATED_BY_APP.lock().unwrap().len() <= TERMINATED_BY_APP_MEMORY);
    }

    #[test]
    fn find_pids_for_exes_returns_nothing_for_an_empty_needle_list() {
        assert!(find_pids_for_exes(&[]).is_empty());
    }

    #[test]
    fn find_pids_for_exes_matches_the_current_executable_case_insensitively() {
        let Some(name) = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.file_name().map(|file| file.to_string_lossy().to_string()))
        else {
            return;
        };
        let self_pid = std::process::id();

        assert!(
            find_pids_for_exes(&[&name]).contains(&self_pid),
            "the test runner {} should have been found",
            name
        );
        assert!(
            find_pids_for_exes(&[&name.to_ascii_uppercase()]).contains(&self_pid),
            "matching must ignore case"
        );
    }

    #[test]
    fn find_pids_for_exes_does_not_report_a_pid_twice_for_one_process() {
        // The inner loop breaks on the first matching needle, so listing the
        // same exe twice must not double-count it.
        let Some(name) = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.file_name().map(|file| file.to_string_lossy().to_string()))
        else {
            return;
        };
        let self_pid = std::process::id();
        let pids = find_pids_for_exes(&[&name, &name.to_ascii_uppercase()]);
        assert_eq!(
            pids.iter().filter(|p| **p == self_pid).count(),
            1,
            "the current process was counted more than once"
        );
    }

    #[test]
    fn get_roblox_pids_is_a_subset_of_find_roblox_pids_all() {
        // find_roblox_pids_all widens the player match with the launcher and
        // the crash handler, so it can only ever be a superset.
        let players = get_roblox_pids();
        let all = find_roblox_pids_all();
        for pid in &players {
            assert!(
                all.contains(pid),
                "pid {} is a player but missing from the full list",
                pid
            );
        }
    }

    #[test]
    fn find_legacy_ram_pids_never_reports_the_current_process() {
        let self_pid = std::process::id();
        assert!(
            !find_legacy_ram_pids().contains(&self_pid),
            "the running app must never be listed as a legacy install"
        );
    }
}

// Contrato do lote B02 (docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md, §13.1).
#[cfg(test)]
#[path = "__contract__/b02_process_contract_tests.rs"]
mod b02_process_contract_tests;

// O instalador do Roblox (ideia 61). Quando roda, ele procura e fecha **todo**
// `RobloxPlayerBeta.exe` aberto ("Found N processes matching
// RobloxPlayerBeta.exe" no log dele, docs/features/launch.md). O guarda do app
// (commands/installer_guard.rs) o segura (suspende) enquanto pergunta à pessoa.
//
// Aqui só o que fala com o Windows: achar o processo pelo nome, suspender,
// retomar. Ver docs/features/installer-guard.md.

/// O nome do executável é do instalador/atualizador do Roblox Player?
///
/// - `RobloxPlayerInstaller.exe`: o que o cliente chama da própria pasta de
///   versão quando precisa de outra build (`[FLog::UpdateController]
///   updaterFullPath`, conferido nos logs do cliente neste PC), e o que se
///   recopia para o Temp e continua de lá;
/// - `RobloxPlayerInstaller-<código>.exe`: o que o site baixa (o nome leva um
///   sufixo; há um desses na pasta do dono);
/// - `RobloxPlayerLauncher.exe`: o nome antigo do mesmo papel.
///
/// O Studio (`RobloxStudioInstaller.exe`) fica de fora: não fecha o Player.
pub fn is_roblox_player_installer_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if !lower.ends_with(".exe") {
        return false;
    }
    let stem = &lower[..lower.len() - 4];
    stem == "robloxplayerlauncher"
        || stem == "robloxplayerinstaller"
        || stem
            .strip_prefix("robloxplayerinstaller")
            .is_some_and(|rest| rest.starts_with('-') || rest.starts_with(' ') || rest.starts_with('('))
}

/// (pid, nome) de cada instalador do Roblox Player rodando agora.
pub fn find_roblox_installers() -> Vec<(u32, String)> {
    let mut installers = Vec::new();
    for_each_process(|pid, exe| {
        if is_roblox_player_installer_name(exe) {
            installers.push((pid, exe.to_string()));
        }
        true
    });
    installers
}

/// Suspende (`suspend = true`) ou retoma cada thread do processo `pid`.
/// Devolve quantas threads mudaram; zero = não deu (processo saiu, acesso
/// negado).
fn set_process_suspended(pid: u32, suspend: bool) -> usize {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, SuspendThread, THREAD_SUSPEND_RESUME};
    if pid == 0 {
        return 0;
    }
    let mut changed = 0;
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
            return 0;
        }
        let mut entry: THREADENTRY32 = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
        if Thread32First(snapshot, &mut entry) != 0 {
            loop {
                if entry.th32OwnerProcessID == pid {
                    let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                    if !thread.is_null() {
                        let previous = if suspend { SuspendThread(thread) } else { ResumeThread(thread) };
                        if previous != u32::MAX {
                            changed += 1;
                        }
                        CloseHandle(thread);
                    }
                }
                if Thread32Next(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }
    changed
}

/// Segura o instalador: nenhuma thread dele roda até `resume_installer`.
pub fn suspend_installer(pid: u32) -> bool {
    set_process_suspended(pid, true) > 0
}

/// Solta o instalador segurado ("Install now").
pub fn resume_installer(pid: u32) -> bool {
    set_process_suspended(pid, false) > 0
}

/// Encerra o instalador segurado ("Not now"). Só para um pid que **é** um
/// instalador do Roblox agora (o Windows reusa pids): nunca fecha cliente.
pub fn stop_installer(pid: u32) -> bool {
    let still_installer = find_roblox_installers().iter().any(|(p, _)| *p == pid);
    still_installer && kill_process(pid).is_ok()
}

#[cfg(test)]
mod win_installer_guard_tests {
    use super::*;

    #[test]
    fn the_roblox_player_installer_names_are_recognized() {
        for name in [
            "RobloxPlayerInstaller.exe",
            "robloxplayerinstaller.EXE",
            "RobloxPlayerInstaller-KXD2W79YTX.exe",
            "RobloxPlayerInstaller (1).exe",
            "RobloxPlayerLauncher.exe",
        ] {
            assert!(is_roblox_player_installer_name(name), "{name}");
        }
    }

    #[test]
    fn clients_studio_and_lookalikes_are_not_the_installer() {
        for name in [
            "RobloxPlayerBeta.exe",
            "RobloxCrashHandler.exe",
            "RobloxStudioInstaller.exe",
            "RobloxPlayerInstallerHelper.exe",
            "RobloxPlayerInstaller.exe.bak",
            "Bloxstrap.exe",
            "",
        ] {
            assert!(!is_roblox_player_installer_name(name), "{name}");
        }
    }

    #[test]
    fn nothing_happens_for_a_pid_that_does_not_exist() {
        // Nunca suspende nem encerra processo de verdade em teste.
        assert!(!suspend_installer(0));
        assert!(!resume_installer(0));
        assert!(!stop_installer(0));
    }
}

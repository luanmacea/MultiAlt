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

// ── Trava do instalador na pasta da versão escolhida (D1, auditoria 06/12) ──
//
// O "No" do "Update Roblox?" abre uma build já instalada em `Roblox\Versions`.
// Uma pasta criada pelo instalador do próprio Roblox traz o
// `RobloxPlayerInstaller.exe`; um cliente velho dali pode rodá-lo, e ele fecha
// **todos** os clientes abertos. Antes de abrir essa build, o app abre cada
// instalador da pasta sem compartilhamento: enquanto o arquivo estiver preso,
// o Windows recusa executá-lo ou copiá-lo. Nada é apagado nem renomeado: a
// trava some sozinha quando o app solta o arquivo (nenhum cliente aberto) ou
// quando o app fecha.

/// Instaladores do Roblox Player soltos na pasta `dir` (só o primeiro nível).
pub fn installers_in_dir(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<std::path::PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_type().map(|t| t.is_file()).unwrap_or(false))
        .filter(|entry| is_roblox_player_installer_name(&entry.file_name().to_string_lossy()))
        .map(|entry| entry.path())
        .collect();
    found.sort();
    found
}

/// Os instaladores que o app segura agora (arquivo aberto sem compartilhamento).
static LOCKED_INSTALLERS: std::sync::Mutex<Vec<(std::path::PathBuf, std::fs::File)>> = std::sync::Mutex::new(Vec::new());

fn open_without_sharing(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().read(true).share_mode(0).open(path)
}

/// Prende cada instalador da pasta `dir`. `Ok(n)`: n instaladores presos
/// (0 = a pasta não tem nenhum, nada a proteger). `Err`: algum não deu para
/// prender (sem permissão, ou já rodando) — abrir essa build pode fechar os
/// outros clientes.
pub fn lock_installers_in_dir(dir: &std::path::Path) -> Result<usize, String> {
    let installers = installers_in_dir(dir);
    let mut locked = LOCKED_INSTALLERS.lock().unwrap_or_else(|e| e.into_inner());
    let mut failed = Vec::new();
    for path in &installers {
        if locked.iter().any(|(held, _)| held == path) {
            continue;
        }
        match open_without_sharing(path) {
            Ok(file) => locked.push((path.clone(), file)),
            Err(error) => failed.push(format!("{}: {}", path.display(), error)),
        }
    }
    if failed.is_empty() {
        Ok(installers.len())
    } else {
        Err(failed.join("; "))
    }
}

/// Solta todos os instaladores presos. Chamado quando não há mais cliente do
/// Roblox aberto (o guarda do instalador).
pub fn release_installer_locks() -> usize {
    let mut locked = LOCKED_INSTALLERS.lock().unwrap_or_else(|e| e.into_inner());
    let count = locked.len();
    locked.clear();
    count
}

/// Algum instalador preso agora?
pub fn has_installer_locks() -> bool {
    !LOCKED_INSTALLERS.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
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

    /// Uma pasta como a que o instalador do Roblox cria em `Roblox\Versions`:
    /// o cliente e o instalador lado a lado.
    fn roblox_installer_made_folder(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("multialt-kept-build-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("RobloxPlayerBeta.exe"), b"client").unwrap();
        std::fs::write(dir.join("RobloxPlayerInstaller.exe"), b"installer").unwrap();
        dir
    }

    #[test]
    fn a_folder_made_by_the_roblox_installer_has_its_installer_locked_until_released() {
        let dir = roblox_installer_made_folder("lock");
        let installer = dir.join("RobloxPlayerInstaller.exe");
        assert_eq!(installers_in_dir(&dir), vec![installer.clone()]);
        assert_eq!(lock_installers_in_dir(&dir), Ok(1));
        // Preso: nem abrir para ler (o que executar e copiar precisam) passa.
        assert!(std::fs::File::open(&installer).is_err(), "the installer must not be readable while locked");
        assert!(std::fs::copy(&installer, dir.join("copy.exe")).is_err(), "nor copied to Temp");
        // O cliente da pasta continua livre.
        assert!(std::fs::File::open(dir.join("RobloxPlayerBeta.exe")).is_ok());
        // Prender de novo não duplica.
        assert_eq!(lock_installers_in_dir(&dir), Ok(1));
        assert!(release_installer_locks() >= 1);
        assert!(std::fs::File::open(&installer).is_ok(), "released when no client is open");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folder_without_the_installer_has_nothing_to_lock() {
        let dir = std::env::temp_dir().join(format!("multialt-kept-build-app-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("RobloxPlayerBeta.exe"), b"client").unwrap();
        assert_eq!(lock_installers_in_dir(&dir), Ok(0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_installer_that_cannot_be_locked_is_reported() {
        let dir = roblox_installer_made_folder("busy");
        let installer = dir.join("RobloxPlayerInstaller.exe");
        // Outro processo já com o arquivo aberto sem compartilhar (como um instalador rodando).
        let other = open_without_sharing(&installer).unwrap();
        assert!(lock_installers_in_dir(&dir).is_err());
        drop(other);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_happens_for_a_pid_that_does_not_exist() {
        // Nunca suspende nem encerra processo de verdade em teste.
        assert!(!suspend_installer(0));
        assert!(!resume_installer(0));
        assert!(!stop_installer(0));
    }
}

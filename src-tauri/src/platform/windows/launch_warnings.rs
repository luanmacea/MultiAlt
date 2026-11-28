// Leituras dos avisos da ideia 41 (só leem; nunca mexem no handler, nunca
// fecham processo). Ver docs/features/launch.md ("Avisos do launch").

/// O comando que abre `roblox-player:` (o Play do site). Primeiro o do usuário
/// (`HKCU\Software\Classes`), que é o que vale; senão o da máquina (`HKCR`).
/// Conferido neste PC: `"…\Roblox\Versions\version-<build>\RobloxPlayerBeta.exe" %1`.
pub fn roblox_protocol_handler_command() -> Option<String> {
    use windows_sys::Win32::System::Registry::HKEY_CURRENT_USER;
    let handlers = [
        (HKEY_CURRENT_USER as isize, "Software\\Classes\\roblox-player\\shell\\open\\command"),
        (HKEY_CLASSES_ROOT as isize, "roblox-player\\shell\\open\\command"),
    ];
    handlers.into_iter().find_map(|(root, key)| {
        read_string_value(root, key, "").filter(|command| !command.trim().is_empty())
    })
}

/// Quantos `RobloxPlayerBeta.exe` rodam com `--launch-to-tray` (o processo
/// da bandeja do Roblox: sem janela, sem jogo). A linha de comando de outro
/// processo vem do WMI pelo PowerShell (sem código nativo novo); só roda na
/// checagem que a pessoa pede. `None` = não deu para ler.
pub fn roblox_tray_process_count() -> Option<usize> {
    if get_roblox_pids().is_empty() {
        return Some(0);
    }
    let output = std::process::Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_Process -Filter \"Name='RobloxPlayerBeta.exe'\" | ForEach-Object { $_.CommandLine }",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    Some(count_tray_command_lines(text.lines()))
}

/// Quantas linhas de comando são do processo da bandeja.
pub fn count_tray_command_lines<'a>(lines: impl IntoIterator<Item = &'a str>) -> usize {
    lines
        .into_iter()
        .filter(|line| line.to_ascii_lowercase().contains("--launch-to-tray"))
        .count()
}

#[cfg(test)]
mod win_launch_warnings_tests {
    use super::*;

    #[test]
    fn only_the_tray_process_counts() {
        let lines = [
            "\"C:\\R\\RobloxPlayerBeta.exe\" --launch-to-tray",
            "\"C:\\R\\RobloxPlayerBeta.exe\" roblox-player:1+launchmode:play+gameinfo:x",
            "\"C:\\R\\RobloxPlayerBeta.exe\" --app -t x -j y",
            "",
            "\"C:\\R\\RobloxPlayerBeta.exe\" --LAUNCH-TO-TRAY",
        ];
        assert_eq!(count_tray_command_lines(lines), 2);
    }
}

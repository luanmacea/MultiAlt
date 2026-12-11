// Mods de aparência (docs/features/mods.md): quais clientes do Roblox estão
// abertos **de uma pasta** — inclusive os abertos pelo site, não só os que o
// app rastreia. Só lê: nunca fecha nem mexe em processo nenhum.

/// PIDs dos `RobloxPlayerBeta.exe` cuja imagem está dentro de `dir`. Falha
/// fechada: processo que recusa a leitura do caminho conta como em uso (melhor
/// recusar "Apply" do que trocar arquivo debaixo de um cliente aberto).
pub fn roblox_pids_in_folder(dir: &std::path::Path) -> Vec<u32> {
    let mut out = Vec::new();
    for pid in find_pids_for_exes(&["RobloxPlayerBeta.exe"]) {
        match process_image_path(pid) {
            ImagePath::Known(image) => {
                if image_in_folder(&image, dir) {
                    out.push(pid);
                }
            }
            ImagePath::Gone => {}
            ImagePath::Unreadable => out.push(pid),
        }
    }
    out
}

enum ImagePath {
    Known(String),
    /// O processo fechou entre a foto e a consulta.
    Gone,
    Unreadable,
}

fn process_image_path(pid: u32) -> ImagePath {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_INVALID_PARAMETER};
    use windows_sys::Win32::System::Threading::{QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: handle nosso, fechado no fim; o buffer vive até o fim da chamada
    // e o tamanho passado é o dele.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return if GetLastError() == ERROR_INVALID_PARAMETER { ImagePath::Gone } else { ImagePath::Unreadable };
        }
        let mut buf = vec![0u16; 32 * 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 {
            return ImagePath::Unreadable;
        }
        ImagePath::Known(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

/// O exe `image` está dentro de `dir` (ou de uma subpasta), sem diferenciar
/// maiúscula, com fronteira de pasta (`version-ab` não é `version-abc`) (puro).
fn image_in_folder(image: &str, dir: &std::path::Path) -> bool {
    let norm = |s: &str| s.to_lowercase().replace('/', "\\");
    let image = norm(image);
    let dir = norm(&dir.to_string_lossy());
    let dir = format!("{}\\", dir.trim_end_matches('\\'));
    image.starts_with(&dir)
}

#[cfg(test)]
mod folder_processes_tests {
    use super::*;

    #[test]
    fn an_image_inside_the_folder_counts_without_case_or_slash_differences() {
        let dir = std::path::Path::new(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc");
        assert!(image_in_folder(r"c:\users\A\appdata\local\roblox\VERSIONS\version-abc\RobloxPlayerBeta.exe", dir));
        assert!(image_in_folder("C:/Users/a/AppData/Local/Roblox/Versions/version-abc/RobloxPlayerBeta.exe", dir));
        assert!(!image_in_folder(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abcd\RobloxPlayerBeta.exe", dir));
        assert!(!image_in_folder(r"C:\Users\a\AppData\Local\Bloxstrap\Versions\version-abc\RobloxPlayerBeta.exe", dir));
        let with_slash = std::path::Path::new(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc\");
        assert!(image_in_folder(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc\RobloxPlayerBeta.exe", with_slash));
    }

    /// Um processo de verdade chamado `RobloxPlayerBeta.exe` (cópia do
    /// `ping.exe`) aparece na pasta dele. Nunca no CI, e nunca com o MultiAlt do
    /// dono aberto (ele poderia adotar o "cliente" falso):
    /// `cargo test --all-features folder_processes_real -- --ignored`.
    #[test]
    #[ignore]
    fn folder_processes_real_a_copy_named_like_roblox_is_found_in_its_folder() {
        let dir = std::env::temp_dir().join(format!("multialt-fp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("RobloxPlayerBeta.exe");
        std::fs::copy(r"C:\Windows\System32\PING.EXE", &exe).unwrap();
        let mut child = std::process::Command::new(&exe)
            .args(["-t", "127.0.0.1"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        let found = roblox_pids_in_folder(&dir);
        let other = roblox_pids_in_folder(&std::env::temp_dir().join("multialt-fp-nothing-here"));
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(found.contains(&child.id()), "{found:?}");
        assert!(!other.contains(&child.id()));
    }
}

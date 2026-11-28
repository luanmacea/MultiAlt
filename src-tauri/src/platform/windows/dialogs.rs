// Caixas de erro do cliente do Roblox e crash dumps (ideias 37 e 57, ver
// docs/features/history.md, "Autópsia"). Só leitura: nada aqui clica, fecha ou
// mexe na janela; o monitor de quedas (commands/client_health.rs) decide.

/// Classe das caixas de diálogo do Windows (MessageBox e afins).
const DIALOG_CLASS: &str = "#32770";

fn class_name_of(hwnd: HWND) -> String {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW;
    let mut class = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&class[..n as usize])
}

struct DialogsData {
    target_pid: u32,
    found: Vec<HWND>,
}

unsafe extern "system" fn dialogs_callback(hwnd: HWND, lparam: isize) -> i32 {
    let data = &mut *(lparam as *mut DialogsData);
    let mut owner_pid = 0u32;
    GetWindowThreadProcessId(hwnd, &mut owner_pid);
    if owner_pid == data.target_pid && IsWindowVisible(hwnd) != 0 && class_name_of(hwnd) == DIALOG_CLASS {
        data.found.push(hwnd);
    }
    1
}

/// O texto dos controles `Static` da caixa (o corpo da mensagem). O
/// `GetWindowTextW` de janela de outro processo não manda mensagem a ele: não
/// trava com o cliente travado.
unsafe extern "system" fn dialog_text_callback(hwnd: HWND, lparam: isize) -> i32 {
    let texts = &mut *(lparam as *mut Vec<String>);
    if class_name_of(hwnd).eq_ignore_ascii_case("Static") {
        let text = get_window_title(hwnd);
        if !text.trim().is_empty() {
            texts.push(text);
        }
    }
    1
}

/// As caixas de diálogo (`#32770`) visíveis do processo: (título, texto). O
/// texto é o maior `Static` da caixa (o ícone e os rótulos curtos ficam de fora).
pub fn dialogs_of(target_pid: u32) -> Vec<(String, String)> {
    use windows_sys::Win32::UI::WindowsAndMessaging::EnumChildWindows;
    let mut data = DialogsData {
        target_pid,
        found: Vec::new(),
    };
    unsafe {
        EnumWindows(Some(dialogs_callback), &mut data as *mut _ as isize);
    }
    data.found
        .into_iter()
        .map(|hwnd| {
            let mut texts: Vec<String> = Vec::new();
            unsafe {
                EnumChildWindows(hwnd, Some(dialog_text_callback), &mut texts as *mut _ as isize);
            }
            let text = texts.into_iter().max_by_key(|t| t.chars().count()).unwrap_or_default();
            (get_window_title(hwnd), text)
        })
        .collect()
}

/// O Roblox gravou um crash dump desde `since_ms`? Olha só a data dos
/// arquivos em `%LOCALAPPDATA%\Roblox\logs\crashes` (e uma pasta abaixo);
/// nenhum é aberto, e o caminho não sai daqui.
pub fn roblox_crash_dump_since(since_ms: i64) -> bool {
    let Some(dir) = roblox_logs_dir().map(|logs| logs.join("crashes")) else {
        return false;
    };
    fn recent(dir: &std::path::Path, since_ms: i64, depth: u8) -> bool {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return false;
        };
        entries.flatten().any(|entry| {
            let Ok(meta) = entry.metadata() else {
                return false;
            };
            if meta.is_dir() {
                return depth > 0 && recent(&entry.path(), since_ms, depth - 1);
            }
            meta.modified()
                .ok()
                .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
                .is_some_and(|d| d.as_millis() as i64 >= since_ms)
        })
    }
    recent(&dir, since_ms, 1)
}

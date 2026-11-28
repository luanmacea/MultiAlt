// Notificação do Windows (ideia 43): um balão no ícone da bandeja que o app
// já tem, que o Windows 10/11 mostra como notificação (e guarda na central).
// Sem crate novo: o `Shell_NotifyIconW` já está no binário (é o que o ícone da
// bandeja usa). Ver docs/features/watcher.md, "Notificação do Windows".

/// Quantos ids de ícone tentar na janela do ícone da bandeja. O tray-icon
/// numera os ícones a partir de 0, um por janela; o app tem um só.
const TRAY_ICON_IDS_TO_TRY: u32 = 16;

fn copy_wide(dst: &mut [u16], text: &str) {
    let wide: Vec<u16> = OsStr::new(text).encode_wide().take(dst.len() - 1).collect();
    dst[..wide.len()].copy_from_slice(&wide);
    dst[wide.len()] = 0;
}

/// Mostra `title`/`body` como notificação do ícone da bandeja (`tray_hwnd`, a
/// janela do ícone). Respeita o "Não incomodar" do Windows. `false` se o
/// ícone não existe (bandeja escondida) — nada é mostrado.
pub fn show_tray_notification(tray_hwnd: isize, title: &str, body: &str) -> bool {
    use windows_sys::Win32::UI::Shell::{
        Shell_NotifyIconW, NIF_INFO, NIIF_RESPECT_QUIET_TIME, NIIF_WARNING, NIM_MODIFY, NOTIFYICONDATAW,
    };
    if tray_hwnd == 0 {
        return false;
    }
    let mut data: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
    data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = tray_hwnd as HWND;
    data.uFlags = NIF_INFO;
    data.dwInfoFlags = NIIF_WARNING | NIIF_RESPECT_QUIET_TIME;
    copy_wide(&mut data.szInfoTitle, title);
    copy_wide(&mut data.szInfo, body);
    // NIM_MODIFY de um id que não existe só devolve FALSE: o primeiro que
    // aceita é o ícone do app.
    (0..TRAY_ICON_IDS_TO_TRY).any(|id| {
        data.uID = id;
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
    })
}

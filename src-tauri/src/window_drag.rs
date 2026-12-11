//! Se a pessoa está arrastando ou redimensionando uma janela (o laço modal de
//! mover/redimensionar do Windows). Usado pelo "Keep windows in their cells"
//! da grade (lote RAM+, onda 2) para não brigar com quem está arrastando.
//!
//! Fica num módulo próprio, fora de `platform::windows`, de propósito: o
//! `GetGUIThreadInfo` conta como leitura de estado de entrada, e o AFK mode
//! (que mora em `platform::windows`) não pode ter isso no mesmo módulo nem
//! chegar aqui (`afk_input_safety_tests`). Só pergunta ao sistema: nada é
//! enviado à janela, e não lê teclado nem mouse.

/// `true` enquanto a janela está no laço de mover/redimensionar
/// (`GUI_INMOVESIZE`). `hwnd` é o handle como `isize`.
pub fn window_in_move_size(hwnd: isize) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO, GUI_INMOVESIZE,
    };
    unsafe {
        let thread = GetWindowThreadProcessId(hwnd as _, std::ptr::null_mut());
        if thread == 0 {
            return false;
        }
        let mut info: GUITHREADINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        GetGUIThreadInfo(thread, &mut info) != 0 && info.flags & GUI_INMOVESIZE != 0
    }
}

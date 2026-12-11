// Preview ao vivo da Sessão (06/12/2026, lote de referência, frente A):
// grátis. A página Session mede as células da grade (área da janela de cada
// conta, em pixels físicos da janela principal) e manda para cá só as que
// podem ficar ao vivo; a que falta perde a miniatura e a tela mostra a foto
// (`window_snapshot`) por baixo. Quem desenha é o DWM
// (platform/windows/dwm_thumbs.rs, dono `Session`). Ver
// docs/features/session-preview.md.
//
// - Só lê janela: nunca atrasa nem recusa um launch, nunca fecha cliente,
//   nunca fala com a API do Roblox.
// - Minimizadas (dono, 06/12/2026): por padrão ficam minimizadas, sem
//   miniatura (a tela mostra a última foto e a etiqueta "Minimized"). Só com
//   `Session.LiveMinimized` ligado vale a regra da Live: restaurada invisível
//   enquanto a Sessão está na tela, e volta a minimizar ao sair.

/// Uma célula do preview, em pixels físicos da janela principal.
#[derive(serde::Deserialize, serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct PreviewCell {
    user_id: i64,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

/// O que o `session_preview_set` fez: quantas miniaturas estão de pé e quais
/// contas ficaram de fora por estarem minimizadas (opção desligada).
#[derive(serde::Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct PreviewSetResult {
    shown: usize,
    minimized: Vec<i64>,
}

/// `Session.LiveMinimized`: só `true` liga (vazio = desligado, o padrão).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn preview_live_minimized(raw: &str) -> bool {
    raw.trim().eq_ignore_ascii_case("true")
}

/// Separa as contas que ganham miniatura das minimizadas que ficam como estão.
/// `cells` = `(conta, janela minimizada)`. Com a opção ligada todas entram.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn split_minimized(cells: &[(i64, bool)], live_minimized: bool) -> (Vec<i64>, Vec<i64>) {
    let mut show = Vec::new();
    let mut minimized = Vec::new();
    for (user_id, iconic) in cells {
        if *iconic && !live_minimized {
            minimized.push(*user_id);
        } else {
            show.push(*user_id);
        }
    }
    (show, minimized)
}

/// A janela de cada cliente, guardada: o comando roda a cada quadro com mudança
/// e o `find_main_window` (EnumWindows) não pode rodar por célula toda vez. Só
/// procura de novo quando o PID do rastreamento muda ou a janela deixou de
/// existir; `find` sem resultado não guarda nada.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn cached_hwnd(
    cache: &mut std::collections::HashMap<i64, (u32, isize)>,
    user_id: i64,
    pid: u32,
    still_valid: impl Fn(isize) -> bool,
    find: impl FnOnce() -> Option<isize>,
) -> Option<isize> {
    if let Some((cached_pid, hwnd)) = cache.get(&user_id) {
        if *cached_pid == pid && still_valid(*hwnd) {
            return Some(*hwnd);
        }
    }
    match find() {
        Some(hwnd) => {
            cache.insert(user_id, (pid, hwnd));
            Some(hwnd)
        }
        None => {
            cache.remove(&user_id);
            None
        }
    }
}

#[cfg(target_os = "windows")]
static SESSION_PREVIEW_WINDOWS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<i64, (u32, isize)>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// A Sessão mandou as células que ficam ao vivo: põe (ou move) a miniatura de
/// cada conta; a conta que não veio perde a dela. Falha de uma conta (sem
/// cliente, sem janela) só a pula.
#[tauri::command]
fn session_preview_set(app: tauri::AppHandle, cells: Vec<PreviewCell>) -> Result<PreviewSetResult, String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindow};
        let window = app.get_webview_window("main").ok_or("The main window is not open.")?;
        let host = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let live_minimized = preview_live_minimized(&app.state::<SettingsStore>().get_string("Session", "LiveMinimized"));
        let tracker = platform::windows::tracker();
        let mut found: Vec<(PreviewCell, isize, bool)> = Vec::new();
        {
            let mut cache = SESSION_PREVIEW_WINDOWS.lock().unwrap_or_else(|p| p.into_inner());
            for cell in cells {
                let Some(pid) = tracker.get_pid(cell.user_id) else { continue };
                let still_valid = |h: isize| unsafe { IsWindow(h as _) } != 0;
                let find = || platform::windows::find_main_window(pid).map(|h| h as isize);
                let Some(hwnd) = cached_hwnd(&mut cache, cell.user_id, pid, still_valid, find) else { continue };
                let iconic = unsafe { IsIconic(hwnd as _) } != 0;
                found.push((cell, hwnd, iconic));
            }
        }
        let flags: Vec<(i64, bool)> = found.iter().map(|(c, _, iconic)| (c.user_id, *iconic)).collect();
        let (show, minimized) = split_minimized(&flags, live_minimized);
        let mut tiles: Vec<(i64, isize, (i32, i32, i32, i32))> = Vec::new();
        for (cell, hwnd, iconic) in found {
            if !show.contains(&cell.user_id) {
                continue;
            }
            if live_minimized && iconic {
                platform::windows::thumbs_keep_rendering(platform::windows::ThumbOwner::Session, cell.user_id, hwnd);
            }
            tiles.push((cell.user_id, hwnd, (cell.x, cell.y, cell.width, cell.height)));
        }
        let shown = platform::windows::thumbs_show(platform::windows::ThumbOwner::Session, host, &tiles, 255);
        // Desligou a opção com a Sessão aberta: quem ela tinha restaurado volta a minimizar.
        if !live_minimized {
            platform::windows::thumbs_release_hidden(platform::windows::ThumbOwner::Session);
        }
        return Ok(PreviewSetResult { shown, minimized });
    }
    #[allow(unreachable_code)]
    {
        let _ = (app, cells);
        Ok(PreviewSetResult::default())
    }
}

/// A Sessão saiu da tela (outra página, modo Simplificada, janela minimizada ou
/// escondida): desfaz as miniaturas e devolve as janelas que ela restaurou.
#[tauri::command]
fn session_preview_clear() {
    session_preview_cleanup();
}

/// Desfaz o preview da Sessão. Também roda ao fechar o app (`on_app_exit`).
fn session_preview_cleanup() {
    #[cfg(target_os = "windows")]
    {
        platform::windows::thumbs_clear(platform::windows::ThumbOwner::Session);
        platform::windows::thumbs_release_hidden(platform::windows::ThumbOwner::Session);
    }
}

#[cfg(test)]
mod session_preview_command_tests {
    use super::*;

    fn own_code() -> &'static str {
        let own = include_str!("session_preview.rs");
        &own[..own.find("#[cfg(test)]\nmod session_preview_command_tests").expect("test module")]
    }

    fn body<'a>(src: &'a str, signature: &str) -> &'a str {
        let start = src.find(signature).expect(signature);
        let rest = &src[start..];
        &rest[..rest.find("\n}\n").expect("end of fn")]
    }

    #[test]
    fn preview_cells_arrive_in_camel_case() {
        let cell: PreviewCell =
            serde_json::from_value(serde_json::json!({"userId":5,"x":1,"y":2,"width":30,"height":40})).unwrap();
        assert_eq!((cell.user_id, cell.x, cell.y, cell.width, cell.height), (5, 1, 2, 30, 40));
        let out = serde_json::to_value(PreviewSetResult { shown: 1, minimized: vec![7] }).unwrap();
        assert_eq!(out, serde_json::json!({"shown":1,"minimized":[7]}));
    }

    #[test]
    fn live_minimized_is_off_unless_turned_on() {
        assert!(!preview_live_minimized(""));
        assert!(!preview_live_minimized("false"));
        assert!(!preview_live_minimized("yes"));
        assert!(preview_live_minimized("true"));
        assert!(preview_live_minimized(" TRUE "));
    }

    #[test]
    fn minimized_windows_stay_minimized_by_default() {
        assert_eq!(split_minimized(&[(1, false), (2, true)], false), (vec![1], vec![2]));
        assert_eq!(split_minimized(&[(1, false), (2, true)], true), (vec![1, 2], vec![]));
    }

    #[test]
    fn the_default_path_never_restores_a_window() {
        let set = body(own_code(), "fn session_preview_set(");
        let at = set.find("thumbs_keep_rendering").expect("the opt-in path restores");
        assert_eq!(set.matches("thumbs_keep_rendering").count(), 1);
        let guard = set[..at].rfind("if live_minimized && iconic").expect("guard");
        assert!(at - guard < 120, "thumbs_keep_rendering only inside the LiveMinimized branch");
    }

    #[test]
    fn the_window_is_looked_up_once_per_client() {
        let mut cache = std::collections::HashMap::new();
        assert_eq!(cached_hwnd(&mut cache, 1, 100, |_| true, || Some(10)), Some(10));
        assert_eq!(cached_hwnd(&mut cache, 1, 100, |_| true, || panic!("cached")), Some(10));
        assert_eq!(cached_hwnd(&mut cache, 1, 200, |_| true, || Some(11)), Some(11), "new pid");
        assert_eq!(cached_hwnd(&mut cache, 1, 200, |_| false, || Some(12)), Some(12), "window gone");
        assert_eq!(cached_hwnd(&mut cache, 2, 300, |_| true, || None), None);
        assert!(!cache.contains_key(&2), "nothing found, nothing kept");
    }

    #[test]
    fn the_session_preview_is_free() {
        let code = own_code();
        assert!(!code.contains("require_pro") && !code.contains("ProFeature"));
    }

    #[test]
    fn cleanup_releases_thumbnails_and_hidden_windows() {
        let cleanup = body(own_code(), "fn session_preview_cleanup(");
        assert!(cleanup.contains("thumbs_clear(platform::windows::ThumbOwner::Session)"));
        assert!(cleanup.contains("thumbs_release_hidden(platform::windows::ThumbOwner::Session)"));
    }

    #[test]
    fn the_session_preview_never_closes_a_process() {
        for word in ["TerminateProcess", "kill", "taskkill"] {
            assert!(!own_code().contains(word), "{word} in the session preview");
        }
    }
}

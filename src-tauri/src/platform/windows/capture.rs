// Captura da área interna de uma janela: a foto da pré-visualização do Modo AFK
// (feature `window-snapshot`, nas duas edições: docs/features/afk-mode.md) e os
// outros usos descritos na doc de cada função.
//
// `PrintWindow` com `PW_RENDERFULLCONTENT` pede à janela que se desenhe num
// bitmap nosso: funciona com ela **atrás** de outras (não minimizada), e é o
// único jeito de pegar conteúdo DirectX/Chromium sem trazê-la para frente.
// Quando ela está na frente e o resultado vem todo preto (alguns caminhos de
// composição não respondem ao PrintWindow), copia da tela.
//
// Na edição grátis entra só o PrintWindow: a cópia da tela e a memória
// compartilhada ficam fora, para o exe grátis levar o mínimo
// de código nativo novo (regra do antivírus no CLAUDE.md).
//
// Só **lê** pixels de uma janela: não envia nada, não lê teclado nem mouse.
// Fragmento do módulo `windows` (include! em platform/windows.rs), que é varrido
// pelo `afk_input_safety_tests`.

use windows_sys::Win32::Graphics::Gdi as cap_gdi;
use windows_sys::Win32::Storage::Xps as cap_xps;

/// `PW_CLIENTONLY | PW_RENDERFULLCONTENT`.
const CAPTURE_FLAGS: u32 = 1 | 2;

/// Tamanho da área interna (cliente) da janela.
fn capture_client_size(hwnd: HWND) -> Option<(i32, i32)> {
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if hwnd.is_null()
        || unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect(hwnd, &mut rect) } == 0
    {
        return None;
    }
    let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
    (w > 0 && h > 0).then_some((w, h))
}

/// Os pixels BGRA da área interna (`largura`, `altura`, `largura*altura*4`
/// bytes, de cima para baixo). O alfa sai sempre 255.
///
/// Com `python-scripts`, quadro preto com a janela na frente vira cópia da
/// tela (o que estiver por cima entra junto): só para o Python e a foto do AFK.
pub fn capture_client_bgra(hwnd: HWND) -> Result<(u32, u32, Vec<u8>), String> {
    capture_client_with(hwnd, CaptureMode::ScreenFallback)
}

/// Só o `PrintWindow`, nunca a cópia da tela: quadro preto sai preto (o Ao vivo
/// do celular o chama de `blank`). A tela pode ter por cima o Overlay com os
/// nomes escondidos, avisos ou o próprio app, e isso não pode sair do PC.
#[allow(dead_code)]
pub fn capture_client_bgra_print_only(hwnd: HWND) -> Result<(u32, u32, Vec<u8>), String> {
    capture_client_with(hwnd, CaptureMode::PrintWindowOnly)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptureMode {
    PrintWindowOnly,
    ScreenFallback,
}

/// Copiar da tela depois de um `PrintWindow` preto? Só no modo que aceita, com
/// a janela na frente, e só onde a cópia da tela existe (`python-scripts`).
fn screen_fallback(mode: CaptureMode, all_black: bool, foreground: bool) -> bool {
    false && mode == CaptureMode::ScreenFallback && all_black && foreground
}

fn capture_client_with(hwnd: HWND, mode: CaptureMode) -> Result<(u32, u32, Vec<u8>), String> {
    let exists = window_exists(hwnd);
    let minimized = exists && window_is_minimized(hwnd);
    // `PrintWindow` espera a janela se desenhar: travada, ele trava junto.
    let hung = exists && !minimized && is_window_hung(hwnd);
    if let Some(reason) = capture_blocker(exists, minimized, hung) {
        return Err(reason.into());
    }
    let (w, h) = capture_client_size(hwnd).ok_or("the window has no game area")?;
    #[allow(unused_mut)]
    let mut pixels = unsafe { render_with(hwnd, w, h, false)? };
    let _ = mode;
    for px in pixels.chunks_exact_mut(4) {
        px[3] = 255;
    }
    Ok((w as u32, h as u32, pixels))
}

/// Por que a janela não pode ser capturada agora (`None`: pode).
fn capture_blocker(exists: bool, minimized: bool, hung: bool) -> Option<&'static str> {
    if !exists {
        Some("the window is gone")
    } else if minimized {
        Some("the window is minimized")
    } else if hung {
        Some("window is not responding")
    } else {
        None
    }
}

fn all_black(pixels: &[u8]) -> bool {
    pixels.chunks_exact(4).all(|px| px[0] == 0 && px[1] == 0 && px[2] == 0)
}

/// Desenha a janela num bitmap de memória (`from_screen = false`: PrintWindow;
/// `true`: cópia da tela na posição da área interna) e lê os bytes.
unsafe fn render_with(hwnd: HWND, w: i32, h: i32, from_screen: bool) -> Result<Vec<u8>, String> {
    let screen = cap_gdi::GetDC(std::ptr::null_mut());
    if screen.is_null() {
        return Err("no screen device context".into());
    }
    let memory = cap_gdi::CreateCompatibleDC(screen);
    let bitmap = cap_gdi::CreateCompatibleBitmap(screen, w, h);
    let result = (|| {
        if memory.is_null() || bitmap.is_null() {
            return Err("could not allocate the capture bitmap".to_string());
        }
        let old = cap_gdi::SelectObject(memory, bitmap);
        let drawn = if from_screen {
            copy_from_screen(hwnd, memory, screen, w, h)
        } else {
            cap_xps::PrintWindow(hwnd, memory, CAPTURE_FLAGS) != 0
        };
        cap_gdi::SelectObject(memory, old);
        if !drawn {
            return Err(if from_screen { "screen copy failed" } else { "PrintWindow failed" }.to_string());
        }
        let mut info: cap_gdi::BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = std::mem::size_of::<cap_gdi::BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = w;
        // Altura negativa: linhas de cima para baixo.
        info.bmiHeader.biHeight = -h;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = cap_gdi::BI_RGB;
        let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
        let lines = cap_gdi::GetDIBits(
            memory,
            bitmap,
            0,
            h as u32,
            pixels.as_mut_ptr() as *mut core::ffi::c_void,
            &mut info,
            cap_gdi::DIB_RGB_COLORS,
        );
        if lines != h {
            return Err("could not read the capture bitmap".to_string());
        }
        Ok(pixels)
    })();
    if !bitmap.is_null() {
        cap_gdi::DeleteObject(bitmap);
    }
    if !memory.is_null() {
        cap_gdi::DeleteDC(memory);
    }
    cap_gdi::ReleaseDC(std::ptr::null_mut(), screen);
    result
}

unsafe fn copy_from_screen(_hwnd: HWND, _memory: cap_gdi::HDC, _screen: cap_gdi::HDC, _w: i32, _h: i32) -> bool {
    false
}


#[cfg(test)]
mod window_capture_tests {
    use super::*;

    /// A cópia da tela pega o que estiver por cima da janela (o Overlay com
    /// os nomes escondidos, avisos, o próprio app): só o Python e a foto do
    /// AFK aceitam esse plano B. Quem pede só o PrintWindow nunca o recebe.
    #[test]
    fn print_window_only_never_falls_back_to_the_screen() {
        assert!(!screen_fallback(CaptureMode::PrintWindowOnly, true, true));
        assert!(!screen_fallback(CaptureMode::PrintWindowOnly, true, false));
        assert!(!screen_fallback(CaptureMode::ScreenFallback, false, true));
        assert!(!screen_fallback(CaptureMode::ScreenFallback, true, false));
        assert_eq!(screen_fallback(CaptureMode::ScreenFallback, true, true), false);
    }

    #[test]
    fn a_null_window_cannot_be_captured_print_window_only() {
        assert!(capture_client_bgra_print_only(std::ptr::null_mut()).is_err());
    }

    /// O Ao vivo do celular (vídeo e JPEG) só usa o PrintWindow: quadro preto
    /// vira `blank`, nunca uma cópia da tela.
    #[test]
    fn the_phone_live_view_only_uses_print_window() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        // O repositório aberto não tem o acesso remoto (só da PRO): nada a conferir.
        if !root.join("commands/phone_remote.rs").exists() {
            return;
        }
        for file in ["commands/phone_remote.rs", "phone_remote/video.rs", "phone_remote/live.rs", "phone_remote/grid_host.rs", "platform/windows/live_host.rs"] {
            let body = std::fs::read_to_string(root.join(file)).unwrap();
            assert!(!body.contains("capture_client_bgra("), "{file} calls the capture with the screen fallback");
        }
        let cmd = std::fs::read_to_string(root.join("commands/phone_remote.rs")).unwrap();
        assert!(cmd.matches("capture_client_bgra_print_only(").count() >= 2, "both phone captures use PrintWindow only");
        // A janela-anfitriã (nossa, escondida) também só é lida com o PrintWindow.
        let host = std::fs::read_to_string(root.join("platform/windows/live_host.rs")).unwrap();
        assert!(host.contains("capture_client_bgra_print_only(hwnd)"), "the live host is captured with PrintWindow only");
    }

    /// O que lê a tela inteira (duplicação da área de trabalho, o DC da tela, o
    /// DC de uma janela com `GetDesktopWindow`) e não pode estar no Ao vivo do
    /// celular: a tela tem por cima o Overlay com os nomes escondidos, avisos e
    /// o que mais a pessoa abrir. Devolve os trechos proibidos de um código
    /// (sem os comentários de linha inteira).
    fn screen_capture_hits(code: &str) -> Vec<&'static str> {
        const FORBIDDEN: [&str; 14] = [
            "DuplicateOutput",
            "IDXGIOutputDuplication",
            "OutputDuplication",
            "IDXGIOutput1",
            "GetDC(std::ptr::null",
            "GetDC(null",
            "GetDC(NULL",
            "GetDC(0",
            "GetDC(None",
            "GetWindowDC",
            "GetDesktopWindow",
            "BitBlt",
            "CreateDCW",
            "CopyFromScreen",
        ];
        let body: String = code.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("
");
        FORBIDDEN.iter().copied().filter(|word| body.contains(word)).collect()
    }

    #[test]
    fn the_screen_capture_scanner_catches_what_it_forbids() {
        for bad in [
            "let d = output1.DuplicateOutput(&device)?;",
            "let dc = GetDC(std::ptr::null_mut()); BitBlt(mem, 0, 0, w, h, dc, 0, 0, SRCCOPY);",
            "let dc = GetWindowDC(GetDesktopWindow());",
            "let dc = GetDC(0);",
            "graphics.CopyFromScreen(0, 0, 0, 0, size);",
        ] {
            assert!(!screen_capture_hits(bad).is_empty(), "the scanner missed: {bad}");
        }
        // Comentário de linha inteira (a doc que explica a regra) não conta.
        assert!(screen_capture_hits("/// nunca usar GetDesktopWindow nem BitBlt").is_empty());
        // `GetDC` de uma janela nossa (a de prova do bench) não é a tela.
        assert!(screen_capture_hits("let dc = GetDC(hwnd);").is_empty());
    }

    /// Nada do acesso remoto lê a tela: só `PrintWindow` em janelas (a do
    /// Roblox, ou a janela-anfitriã escondida nossa). Varre `phone_remote/`,
    /// os comandos do celular e a janela-anfitriã.
    #[test]
    fn phone_remote_never_captures_the_screen() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        if !root.join("commands/phone_remote.rs").exists() {
            return;
        }
        let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(root.join("phone_remote"))
            .unwrap()
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "rs"))
            .collect();
        files.push(root.join("commands/phone_remote.rs"));
        files.push(root.join("platform/windows/live_host.rs"));
        assert!(files.len() > 5, "the scan found the phone files");
        for file in files {
            // A parte dos testes de `video_bench.rs` desenha numa janela de prova nossa
            // (`GetDC(hwnd)`), que o scanner já aceita.
            let body = std::fs::read_to_string(&file).unwrap();
            let hits = screen_capture_hits(&body);
            assert!(hits.is_empty(), "{} reads the screen: {hits:?}", file.display());
        }
    }

    #[test]
    fn a_null_window_cannot_be_captured() {
        assert!(capture_client_bgra(std::ptr::null_mut()).is_err());
        assert_eq!(capture_client_size(std::ptr::null_mut()), None);
    }

    /// `PrintWindow` manda a janela se desenhar e espera: com ela "Não
    /// respondendo" a captura travaria a thread. Pula com erro claro.
    #[test]
    fn a_hung_window_is_not_captured() {
        assert_eq!(capture_blocker(false, false, false), Some("the window is gone"));
        assert_eq!(capture_blocker(true, true, false), Some("the window is minimized"));
        assert_eq!(capture_blocker(true, false, true), Some("window is not responding"));
        assert_eq!(capture_blocker(true, false, false), None);
    }

    #[test]
    fn black_detection_ignores_alpha() {
        assert!(all_black(&[0, 0, 0, 255, 0, 0, 0, 0]));
        assert!(!all_black(&[0, 0, 1, 255]));
    }

    /// P0 do spike, metade "captura": PrintWindow numa janela Chromium/DirectX
    /// que **não** está na frente devolve pixels de verdade. Manual (lê a tela
    /// do usuário): `cargo test --all-features --lib window_capture_tests -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn spike_printwindow_on_a_background_gpu_window() {
        use windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW;
        struct Found(Vec<(isize, String)>);
        unsafe extern "system" fn each(hwnd: HWND, lparam: isize) -> i32 {
            let found = &mut *(lparam as *mut Found);
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return 1;
            }
            let mut class = [0u16; 128];
            let n = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
            let class = String::from_utf16_lossy(&class[..n.max(0) as usize]);
            if class == "Chrome_WidgetWin_1" || class == "WINDOWSCLIENT" || class.contains("Roblox") {
                found.0.push((hwnd as isize, class));
            }
            1
        }
        let mut found = Found(Vec::new());
        unsafe { EnumWindows(Some(each), &mut found as *mut _ as isize) };
        let front = get_foreground_hwnd() as isize;
        let mut proved = false;
        for (hwnd, class) in found.0.iter().filter(|(h, _)| *h != front) {
            let Ok((w, h, pixels)) = capture_client_bgra(*hwnd as HWND) else {
                continue;
            };
            let lit = pixels.chunks_exact(4).filter(|p| p[0] > 8 || p[1] > 8 || p[2] > 8).count();
            let ratio = lit as f64 / (w as f64 * h as f64);
            // Só a classe e a contagem: nada do conteúdo da tela do usuário.
            eprintln!("{class} {w}x{h} lit={:.1}%", ratio * 100.0);
            if ratio > 0.05 {
                proved = true;
            }
        }
        assert!(proved, "no background GPU window gave non-black pixels");
    }
}

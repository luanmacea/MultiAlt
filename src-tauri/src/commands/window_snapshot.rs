// A foto da janela de uma conta (docs/features/afk-mode.md, "Pré-visualização"):
// a área interna da janela do Roblox, reduzida e em PNG, para a tela desenhar
// por cima onde o clique cai (AFK clicks). Uma foto por pedido, nunca ao vivo: a miniatura
// do DWM é desenhada pelo Windows por cima da janela do app, e o HTML não
// consegue pôr marcador nem arrastar nada em cima dela.
//
// Usa a captura de `platform/windows/capture.rs` (PrintWindow); na edição
// grátis entra só o PrintWindow, sem a cópia da tela.
// Só lê pixels, só de cliente aberto por este app (o tracker sabe o PID), e não
// traz a janela para frente nem mexe no foco.

/// O que a tela recebe: a imagem reduzida e o tamanho da janela de verdade.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowSnapshot {
    /// Tamanho da imagem enviada (já reduzida).
    width: u32,
    height: u32,
    /// Tamanho da área interna da janela, em pixels.
    source_width: u32,
    source_height: u32,
    png_base64: String,
}

/// Limites da largura pedida pela tela: a miniatura do AFK clicks pede pouco,
/// o editor pede mais. Acima do teto, a imagem só pesaria no IPC.
const SNAPSHOT_MIN_WIDTH: u32 = 160;
const SNAPSHOT_MAX_WIDTH: u32 = 1600;
const SNAPSHOT_DEFAULT_WIDTH: u32 = 960;

fn snapshot_target_width(requested: Option<u32>) -> u32 {
    requested
        .unwrap_or(SNAPSHOT_DEFAULT_WIDTH)
        .clamp(SNAPSHOT_MIN_WIDTH, SNAPSHOT_MAX_WIDTH)
}

/// Reduz (vizinho mais próximo) para no máximo `max_w` de largura e devolve
/// RGB.
#[cfg(feature = "window-snapshot")]
pub(crate) fn snapshot_rgb_scaled(w: u32, h: u32, bgra: &[u8], max_w: u32) -> (u32, u32, Vec<u8>) {
    let (ow, oh) = if w > max_w {
        (max_w, ((h as u64 * max_w as u64) / w as u64).max(1) as u32)
    } else {
        (w, h)
    };
    let mut out = Vec::with_capacity((ow * oh * 3) as usize);
    for y in 0..oh {
        let sy = (y as u64 * h as u64 / oh as u64) as u32;
        for x in 0..ow {
            let sx = (x as u64 * w as u64 / ow as u64) as u32;
            let i = ((sy * w + sx) * 4) as usize;
            out.extend_from_slice(&[bgra[i + 2], bgra[i + 1], bgra[i]]);
        }
    }
    (ow, oh, out)
}

/// PNG de 8 bits por canal.
#[cfg(feature = "window-snapshot")]
pub(crate) fn snapshot_encode_png(w: u32, h: u32, data: &[u8], color: png::ColorType) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, w, h);
        encoder.set_color(color);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(data).map_err(|e| e.to_string())?;
    }
    Ok(out)
}

/// A foto a partir dos pixels BGRA. Toda preta é recusada (`blank`): alguns
/// caminhos de composição não respondem ao PrintWindow, e uma foto preta com
/// marcadores por cima enganaria mais que o aviso.
#[cfg(feature = "window-snapshot")]
fn snapshot_from_pixels(w: u32, h: u32, bgra: &[u8], max_w: u32) -> Result<WindowSnapshot, String> {
    use base64::Engine;
    if w == 0 || h == 0 || bgra.len() < (w as usize) * (h as usize) * 4 {
        return Err("captureFailed".into());
    }
    if bgra.chunks_exact(4).all(|px| px[0] == 0 && px[1] == 0 && px[2] == 0) {
        return Err("blank".into());
    }
    let (ow, oh, rgb) = snapshot_rgb_scaled(w, h, bgra, max_w);
    let png = snapshot_encode_png(ow, oh, &rgb, png::ColorType::Rgb).map_err(|_| "captureFailed".to_string())?;
    Ok(WindowSnapshot {
        width: ow,
        height: oh,
        source_width: w,
        source_height: h,
        png_base64: base64::engine::general_purpose::STANDARD.encode(png),
    })
}

/// O erro da captura (`capture_blocker`) como código para a tela traduzir.
fn snapshot_error_code(raw: &str) -> &'static str {
    match raw {
        "the window is gone" => "noWindow",
        "the window is minimized" => "minimized",
        "window is not responding" => "notResponding",
        _ => "captureFailed",
    }
}

/// Tira a foto da janela da conta. Erros são códigos: `noWindow` (sem
/// cliente aberto por este app), `minimized`, `notResponding`, `blank`,
/// `captureFailed`, `unavailable` (fora do Windows).
#[tauri::command]
async fn window_snapshot(user_id: i64, max_width: Option<u32>) -> Result<WindowSnapshot, String> {
    let max_w = snapshot_target_width(max_width);
    #[cfg(all(target_os = "windows", feature = "window-snapshot"))]
    {
        return tokio::task::spawn_blocking(move || {
            use platform::windows;
            // Só o processo rastreado: PID reaproveitado (mesmo por outro Roblox) não conta.
            let pid = windows::tracker().current_pid(user_id).ok_or("noWindow")?;
            // PID reaproveitado pelo Windows não conta: tem de ser um Roblox vivo.
            if !windows::get_roblox_pids().contains(&pid) {
                return Err("noWindow".to_string());
            }
            let hwnd = windows::find_main_window(pid).ok_or("noWindow")?;
            let (w, h, bgra) =
                windows::capture_client_bgra(hwnd).map_err(|e| snapshot_error_code(&e).to_string())?;
            snapshot_from_pixels(w, h, &bgra, max_w)
        })
        .await
        .map_err(|_| "captureFailed".to_string())?;
    }
    #[cfg(not(all(target_os = "windows", feature = "window-snapshot")))]
    {
        let _ = (user_id, max_w);
        Err("unavailable".into())
    }
}

#[cfg(test)]
mod window_snapshot_tests {
    use super::*;

    #[test]
    fn the_requested_width_stays_inside_the_limits() {
        assert_eq!(snapshot_target_width(None), SNAPSHOT_DEFAULT_WIDTH);
        assert_eq!(snapshot_target_width(Some(10)), SNAPSHOT_MIN_WIDTH);
        assert_eq!(snapshot_target_width(Some(640)), 640);
        assert_eq!(snapshot_target_width(Some(99_999)), SNAPSHOT_MAX_WIDTH);
    }

    #[test]
    fn capture_errors_become_codes_the_screen_translates() {
        assert_eq!(snapshot_error_code("the window is gone"), "noWindow");
        assert_eq!(snapshot_error_code("the window is minimized"), "minimized");
        assert_eq!(snapshot_error_code("window is not responding"), "notResponding");
        assert_eq!(snapshot_error_code("PrintWindow failed"), "captureFailed");
    }

    /// O comando não tem trava própria: é a pré-visualização do AFK clicks,
    /// e fica só atrás da trava geral de comandos (`ipc_guard`), como todos.
    #[test]
    fn the_snapshot_command_has_no_gate_of_its_own() {
        let src = include_str!("window_snapshot.rs");
        let body = &src[src.find("async fn window_snapshot").expect("command")..];
        let body = &body[..body.find("#[cfg(test)]").expect("tests")];
        assert!(!body.contains("require_pro"), "a foto é grátis (pré-visualização do AFK clicks)");
    }

    #[cfg(feature = "window-snapshot")]
    #[test]
    fn a_wide_window_is_scaled_down_keeping_its_shape() {
        let (w, h) = (400u32, 200u32);
        let mut bgra = vec![0u8; (w * h * 4) as usize];
        // Um pixel azul no canto, para não sair toda preta.
        bgra[0] = 255;
        let shot = snapshot_from_pixels(w, h, &bgra, 160).expect("snapshot");
        assert_eq!((shot.width, shot.height), (160, 80));
        assert_eq!((shot.source_width, shot.source_height), (400, 200));
        assert!(!shot.png_base64.is_empty());
    }

    #[cfg(feature = "window-snapshot")]
    #[test]
    fn an_all_black_capture_is_refused_as_blank() {
        let bgra = vec![0u8; 8 * 8 * 4];
        assert_eq!(snapshot_from_pixels(8, 8, &bgra, 160), Err("blank".to_string()));
    }

    #[cfg(feature = "window-snapshot")]
    #[test]
    fn a_short_buffer_is_a_failed_capture() {
        assert_eq!(snapshot_from_pixels(8, 8, &[1, 2, 3], 160), Err("captureFailed".to_string()));
    }

    #[cfg(feature = "window-snapshot")]
    #[test]
    fn scaling_swaps_bgra_to_rgb() {
        let (_, _, rgb) = snapshot_rgb_scaled(1, 1, &[10, 20, 30, 255], 160);
        assert_eq!(rgb, vec![30, 20, 10]);
    }
}

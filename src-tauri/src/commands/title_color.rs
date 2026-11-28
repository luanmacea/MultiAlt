// Cor da barra de título por grupo (ideia 52, docs/features/window-management.md).
//
// Cada grupo de contas pode ter uma cor (`General.GroupColors`, um JSON
// `{"Farm":"#1d4ed8"}`). A janela do Roblox de uma conta daquele grupo ganha a
// barra de título nessa cor (Windows 11, `DwmSetWindowAttribute` com
// `DWMWA_CAPTION_COLOR`). Um laço confere a cada poucos segundos: janela nova
// (recém-aberta, ou recriada num teleporte) é pintada, e grupo que perdeu a cor
// volta ao padrão do Windows. Onde o Windows não conhece o atributo (antes do
// Windows 11 build 22000) a primeira tentativa falha e o laço desiste: não faz
// nada, em silêncio. Janelas de clientes abertos pelo site nunca são tocadas.

/// `#rrggbb` → `COLORREF` (0x00BBGGRR). Só o formato de seis dígitos.
fn hex_to_colorref(hex: &str) -> Option<u32> {
    let digits = hex.trim().strip_prefix('#')?;
    if digits.len() != 6 || !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let value = u32::from_str_radix(digits, 16).ok()?;
    let (r, g, b) = ((value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF);
    Some((b << 16) | (g << 8) | r)
}

/// O nome do grupo → cor, de `General.GroupColors`. JSON estragado, nome vazio
/// ou cor que não é `#rrggbb` são ignorados (nunca erro).
fn parse_group_colors(raw: &str) -> HashMap<String, u32> {
    let Ok(map) = serde_json::from_str::<HashMap<String, String>>(raw) else {
        return HashMap::new();
    };
    map.into_iter()
        .filter_map(|(name, hex)| {
            let name = name.trim().to_string();
            if name.is_empty() {
                return None;
            }
            hex_to_colorref(&hex).map(|c| (name, c))
        })
        .collect()
}

/// Preto ou branco, o que se lê melhor em cima de `colorref` (luminância).
fn readable_text_colorref(colorref: u32) -> u32 {
    let (r, g, b) = (colorref & 0xFF, (colorref >> 8) & 0xFF, (colorref >> 16) & 0xFF);
    let luma = 299 * r + 587 * g + 114 * b;
    if luma > 150_000 { 0x0000_0000 } else { 0x00FF_FFFF }
}

/// O grupo de uma conta como a lista o mostra (sem grupo = `Default`).
fn caption_group_key(group: &str) -> String {
    let group = group.trim();
    if group.is_empty() { "Default".to_string() } else { group.to_string() }
}

/// Uma janela do cliente que o app abriu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CaptionWindow {
    hwnd: isize,
    user_id: i64,
}

/// O que fazer com cada janela: `Some(cor)` pinta, `None` devolve o padrão do
/// Windows. Só devolve o que mudou em relação ao que já foi aplicado.
fn caption_plan(
    windows: &[CaptionWindow],
    group_of: &HashMap<i64, String>,
    colors: &HashMap<String, u32>,
    applied: &HashMap<isize, u32>,
) -> Vec<(isize, Option<u32>)> {
    let mut plan = Vec::new();
    for window in windows {
        let desired = group_of
            .get(&window.user_id)
            .and_then(|group| colors.get(&caption_group_key(group)))
            .copied();
        match (desired, applied.get(&window.hwnd)) {
            (Some(want), Some(have)) if want == *have => {}
            (Some(want), _) => plan.push((window.hwnd, Some(want))),
            (None, Some(_)) => plan.push((window.hwnd, None)),
            (None, None) => {}
        }
    }
    plan
}

/// Janelas que já não existem saem do que foi aplicado.
fn forget_gone_windows(applied: &mut HashMap<isize, u32>, windows: &[CaptionWindow]) {
    applied.retain(|hwnd, _| windows.iter().any(|w| w.hwnd == *hwnd));
}

#[cfg(target_os = "windows")]
static CAPTION_COLOR_UNSUPPORTED: AtomicBool = AtomicBool::new(false);

/// `DWMWA_CAPTION_COLOR` e `DWMWA_TEXT_COLOR` (Windows 11 build 22000+). O
/// padrão do Windows é `DWMWA_COLOR_DEFAULT` (0xFFFFFFFF).
#[cfg(target_os = "windows")]
const DWMWA_CAPTION_COLOR_ID: u32 = 35;
#[cfg(target_os = "windows")]
const DWMWA_TEXT_COLOR_ID: u32 = 36;
#[cfg(target_os = "windows")]
const DWM_COLOR_DEFAULT: u32 = 0xFFFF_FFFF;

/// Pinta (ou devolve ao padrão) a barra de título. `false`: o Windows não
/// aceitou — sem suporte, o laço desiste de vez.
#[cfg(target_os = "windows")]
fn set_caption_color(hwnd: isize, color: Option<u32>) -> bool {
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    let (caption, text) = match color {
        Some(c) => (c, readable_text_colorref(c)),
        None => (DWM_COLOR_DEFAULT, DWM_COLOR_DEFAULT),
    };
    let ok = |attribute: u32, value: u32| unsafe {
        DwmSetWindowAttribute(
            hwnd as windows_sys::Win32::Foundation::HWND,
            attribute,
            &value as *const u32 as *const std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        ) >= 0
    };
    let painted = ok(DWMWA_CAPTION_COLOR_ID, caption);
    if painted {
        let _ = ok(DWMWA_TEXT_COLOR_ID, text);
    }
    painted
}

/// Uma passada do laço. `applied` é o que o laço já pintou (hwnd → cor).
#[cfg(target_os = "windows")]
fn caption_color_tick(app: &tauri::AppHandle, applied: &mut HashMap<isize, u32>) {
    if CAPTION_COLOR_UNSUPPORTED.load(Ordering::Relaxed) {
        return;
    }
    let raw = app.state::<SettingsStore>().get_string("General", "GroupColors");
    let colors = parse_group_colors(&raw);
    if colors.is_empty() && applied.is_empty() {
        return;
    }
    let group_of: HashMap<i64, String> = app
        .state::<AccountStore>()
        .get_all()
        .unwrap_or_default()
        .into_iter()
        .map(|a| (a.user_id, a.group))
        .collect();
    let windows: Vec<CaptionWindow> = platform::windows::tracker()
        .get_all()
        .into_iter()
        // Cliente aberto pelo site é da pessoa: o app não pinta.
        .filter(|p| !p.adopted)
        .filter_map(|p| {
            platform::windows::find_main_window(p.pid).map(|hwnd| CaptionWindow {
                hwnd: hwnd as isize,
                user_id: p.user_id,
            })
        })
        .collect();
    forget_gone_windows(applied, &windows);
    for (hwnd, color) in caption_plan(&windows, &group_of, &colors, applied) {
        if !set_caption_color(hwnd, color) {
            // Sem suporte (Windows 10): nada a fazer, e não tenta de novo.
            if color.is_some() {
                CAPTION_COLOR_UNSUPPORTED.store(true, Ordering::Relaxed);
                return;
            }
            continue;
        }
        match color {
            Some(c) => {
                applied.insert(hwnd, c);
            }
            None => {
                applied.remove(&hwnd);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn start_caption_color_loop(app: AppHandle<Wry>) {
    tauri::async_runtime::spawn(async move {
        let applied = Arc::new(Mutex::new(HashMap::<isize, u32>::new()));
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            let handle = app.clone();
            let applied = applied.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(mut applied) = applied.lock() {
                    caption_color_tick(&handle, &mut applied);
                }
            })
            .await;
        }
    });
}

#[cfg(test)]
mod title_color_tests {
    use super::*;

    fn colors(pairs: &[(&str, u32)]) -> HashMap<String, u32> {
        pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
    }

    fn groups(pairs: &[(i64, &str)]) -> HashMap<i64, String> {
        pairs.iter().map(|(k, v)| (*k, v.to_string())).collect()
    }

    fn win(hwnd: isize, user_id: i64) -> CaptionWindow {
        CaptionWindow { hwnd, user_id }
    }

    #[test]
    fn a_hex_color_becomes_a_colorref_with_red_and_blue_swapped() {
        assert_eq!(hex_to_colorref("#ff0000"), Some(0x0000_00FF));
        assert_eq!(hex_to_colorref("#0000ff"), Some(0x00FF_0000));
        assert_eq!(hex_to_colorref("#1D4ED8"), Some(0x00D8_4E1D));
        assert_eq!(hex_to_colorref(" #00ff00 "), Some(0x0000_FF00));
    }

    #[test]
    fn anything_that_is_not_a_six_digit_hex_color_is_refused() {
        for bad in ["", "ff0000", "#fff", "#ff00000", "#gg0000", "red", "#12345z"] {
            assert_eq!(hex_to_colorref(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_saved_map_ignores_bad_entries_and_broken_json() {
        let map = parse_group_colors(r##"{"Farm":"#ff0000","":"#00ff00","Bad":"nope","  Main ":"#0000ff"}"##);
        assert_eq!(map.len(), 2);
        assert_eq!(map["Farm"], 0x0000_00FF);
        assert_eq!(map["Main"], 0x00FF_0000);
        assert!(parse_group_colors("").is_empty());
        assert!(parse_group_colors("[1,2]").is_empty());
        assert!(parse_group_colors("{not json").is_empty());
    }

    #[test]
    fn the_title_text_is_black_on_light_colors_and_white_on_dark_ones() {
        assert_eq!(readable_text_colorref(hex_to_colorref("#ffffff").unwrap()), 0);
        assert_eq!(readable_text_colorref(hex_to_colorref("#ffe066").unwrap()), 0);
        assert_eq!(readable_text_colorref(hex_to_colorref("#000000").unwrap()), 0x00FF_FFFF);
        assert_eq!(readable_text_colorref(hex_to_colorref("#1d4ed8").unwrap()), 0x00FF_FFFF);
    }

    #[test]
    fn an_account_without_a_group_uses_the_default_group_color() {
        let plan = caption_plan(
            &[win(10, 1)],
            &groups(&[(1, "")]),
            &colors(&[("Default", 5)]),
            &HashMap::new(),
        );
        assert_eq!(plan, vec![(10, Some(5))]);
    }

    #[test]
    fn only_windows_of_colored_groups_are_painted() {
        let plan = caption_plan(
            &[win(10, 1), win(20, 2), win(30, 3)],
            &groups(&[(1, "Farm"), (2, "Main"), (3, "Farm")]),
            &colors(&[("Farm", 7)]),
            &HashMap::new(),
        );
        assert_eq!(plan, vec![(10, Some(7)), (30, Some(7))]);
    }

    #[test]
    fn a_window_already_painted_with_the_right_color_is_left_alone() {
        let applied: HashMap<isize, u32> = [(10, 7)].into_iter().collect();
        let plan = caption_plan(&[win(10, 1)], &groups(&[(1, "Farm")]), &colors(&[("Farm", 7)]), &applied);
        assert!(plan.is_empty());
    }

    #[test]
    fn a_changed_color_repaints_and_a_removed_color_gives_the_default_back() {
        let applied: HashMap<isize, u32> = [(10, 7)].into_iter().collect();
        let repaint = caption_plan(&[win(10, 1)], &groups(&[(1, "Farm")]), &colors(&[("Farm", 9)]), &applied);
        assert_eq!(repaint, vec![(10, Some(9))]);
        let reset = caption_plan(&[win(10, 1)], &groups(&[(1, "Farm")]), &colors(&[]), &applied);
        assert_eq!(reset, vec![(10, None)]);
    }

    #[test]
    fn an_account_moved_to_an_uncolored_group_gets_the_default_back() {
        let applied: HashMap<isize, u32> = [(10, 7)].into_iter().collect();
        let plan = caption_plan(&[win(10, 1)], &groups(&[(1, "Other")]), &colors(&[("Farm", 7)]), &applied);
        assert_eq!(plan, vec![(10, None)]);
    }

    #[test]
    fn a_recreated_window_is_painted_again() {
        // O teleporte recria a janela: hwnd novo, sem cor aplicada.
        let mut applied: HashMap<isize, u32> = [(10, 7)].into_iter().collect();
        let now = [win(11, 1)];
        forget_gone_windows(&mut applied, &now);
        assert!(applied.is_empty());
        let plan = caption_plan(&now, &groups(&[(1, "Farm")]), &colors(&[("Farm", 7)]), &applied);
        assert_eq!(plan, vec![(11, Some(7))]);
    }

    #[test]
    fn no_colors_and_nothing_applied_means_nothing_to_do() {
        let plan = caption_plan(&[win(10, 1)], &groups(&[(1, "Farm")]), &colors(&[]), &HashMap::new());
        assert!(plan.is_empty());
    }
}

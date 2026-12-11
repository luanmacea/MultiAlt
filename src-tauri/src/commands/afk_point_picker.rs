// O seletor de ponto do Marcar (Modo AFK › Clicks, grátis; passo "Mark" do
// editor de gravações, PRO).
//
// Até 21/11/2026 o Marcar dava 3 s para a pessoa parar o mouse em cima do ponto
// e lia a posição do cursor. Agora o ponto é o do **próximo clique**: o Marcar
// abre uma janela do próprio app, transparente, sem borda e sempre por cima,
// cobrindo a tela virtual inteira (todos os monitores). O clique cai **nela**
// (não chega ao Roblox) e chega ao app como evento comum da página — nenhuma
// leitura global de entrada (sem gancho, sem estado de tecla, sem entrada crua:
// a trava é o `afk_input_safety_tests`, que varre este arquivo também).
//
// O ponto de tela vira porcentagem pela **mesma** conversão do Marcar antigo
// (`afk_capture_at` → `afk_capture_from_parts`), então o valor gravado quer
// dizer a mesma coisa. Esc, botão direito ou 30 s sem clique cancelam e fecham
// a janela; só existe um seletor por vez. Ver docs/features/afk-mode.md
// ("Marcar o ponto").

/// Rótulo da janela do seletor (capability `point-picker.json`).
const POINT_PICKER_WINDOW: &str = "point-picker";

/// Sem clique neste tempo, o seletor fecha sozinho e nada é gravado.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const POINT_PICKER_TIMEOUT_SECS: u64 = 30;

/// Retângulo em pixels **físicos** de tela.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PickerRect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// A tela virtual: o menor retângulo que cobre todos os monitores (com monitor
/// à esquerda ou acima do principal, a origem é negativa).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn virtual_screen(monitors: &[PickerRect]) -> Option<PickerRect> {
    let mut usable = monitors.iter().filter(|m| m.width > 0 && m.height > 0);
    let first = usable.next()?;
    let edges = |m: &PickerRect| {
        (
            m.x as i64,
            m.y as i64,
            m.x as i64 + m.width as i64,
            m.y as i64 + m.height as i64,
        )
    };
    let (mut left, mut top, mut right, mut bottom) = edges(first);
    for m in usable {
        let (l, t, r, b) = edges(m);
        left = left.min(l);
        top = top.min(t);
        right = right.max(r);
        bottom = bottom.max(b);
    }
    Some(PickerRect {
        x: left as i32,
        y: top as i32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

/// Como a janela do seletor é montada. Separado do construtor para o teste
/// conferir sem abrir janela.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq)]
struct PointPickerSpec {
    url: String,
    rect: PickerRect,
    transparent: bool,
    decorations: bool,
    always_on_top: bool,
    skip_taskbar: bool,
    resizable: bool,
    shadow: bool,
    focused: bool,
}

/// O endereço da tela do seletor. O idioma vai na URL (a janela tem raiz
/// própria e não lê as opções); só letras, `-` e `_` passam.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn point_picker_url(language: &str) -> String {
    let lang: String = language
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(16)
        .collect();
    if lang.is_empty() {
        "index.html?view=point-picker".to_string()
    } else {
        format!("index.html?view=point-picker&lang={lang}")
    }
}

/// Onde a dica nasce antes de o ponteiro se mexer: o centro do monitor da
/// janela do app, em pixels físicos relativos ao canto da camada. Sem isso ela
/// ficava no meio da tela virtual, cortada entre dois monitores (teste real,
/// 21/11/2026).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn point_picker_url_with_hint(url: &str, picker: &PickerRect, monitor: Option<&PickerRect>) -> String {
    let Some(m) = monitor else { return url.to_string() };
    let hx = m.x as i64 + m.width as i64 / 2 - picker.x as i64;
    let hy = m.y as i64 + m.height as i64 / 2 - picker.y as i64;
    if hx < 0 || hy < 0 || hx > picker.width as i64 || hy > picker.height as i64 {
        return url.to_string();
    }
    format!("{url}&hx={hx}&hy={hy}")
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn point_picker_spec(monitors: &[PickerRect], language: &str) -> Option<PointPickerSpec> {
    Some(PointPickerSpec {
        url: point_picker_url(language),
        rect: virtual_screen(monitors)?,
        // O fundo é CSS quase transparente: a pessoa vê o jogo por baixo.
        transparent: true,
        // Sem borda: a área interna começa na posição da janela, que é a conta
        // de `picker_click_to_screen`.
        decorations: false,
        always_on_top: true,
        skip_taskbar: true,
        resizable: false,
        shadow: false,
        // Com o foco, o Esc chega à página.
        focused: true,
    })
}

/// O ponto do clique em pixels físicos de tela: origem da área interna da
/// janela (física) + posição na página (px CSS) × `devicePixelRatio`. A janela
/// tem **uma** escala (a do monitor em que o Windows a põe), e a área interna é
/// linear nela mesmo atravessando monitores de DPI diferente.
fn picker_click_to_screen(origin: (i32, i32), client: (f64, f64), scale: f64) -> Option<(i32, i32)> {
    let (x, y) = client;
    if !x.is_finite() || !y.is_finite() || !scale.is_finite() || scale <= 0.0 || x < 0.0 || y < 0.0 {
        return None;
    }
    Some((
        origin.0.saturating_add((x * scale).round() as i32),
        origin.1.saturating_add((y * scale).round() as i32),
    ))
}

/// O que o seletor devolve.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PickerOutcome {
    Picked((i32, i32)),
    Cancelled,
}

/// O resultado a partir do que a página mandou: clique com posição válida, ou
/// cancelamento (Esc, botão direito, dado quebrado).
fn point_picker_outcome(
    origin: (i32, i32),
    x: Option<f64>,
    y: Option<f64>,
    scale: Option<f64>,
) -> PickerOutcome {
    match (x, y, scale) {
        (Some(x), Some(y), Some(scale)) => picker_click_to_screen(origin, (x, y), scale)
            .map(PickerOutcome::Picked)
            .unwrap_or(PickerOutcome::Cancelled),
        _ => PickerOutcome::Cancelled,
    }
}

/// Quem está esperando o seletor aberto. Um por vez: o segundo Marcar enquanto
/// um seletor está aberto não abre outro.
static POINT_PICKER_WAITER: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<PickerOutcome>>> =
    std::sync::Mutex::new(None);

/// Reserva o seletor. `None` se já há um aberto.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn begin_point_picker() -> Option<tokio::sync::oneshot::Receiver<PickerOutcome>> {
    let mut slot = POINT_PICKER_WAITER.lock().ok()?;
    if slot.as_ref().is_some_and(|sender| !sender.is_closed()) {
        return None;
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    *slot = Some(sender);
    Some(receiver)
}

/// Entrega o resultado a quem espera (se alguém espera). `true` se entregou.
fn finish_point_picker(outcome: PickerOutcome) -> bool {
    let sender = POINT_PICKER_WAITER.lock().ok().and_then(|mut slot| slot.take());
    sender.is_some_and(|sender| sender.send(outcome).is_ok())
}

/// A página do seletor avisa o clique (`x`, `y` em px CSS e a escala) ou o
/// cancelamento (sem posição). Só a janela do seletor pode chamar.
#[tauri::command]
fn afk_point_picker_done(
    window: tauri::WebviewWindow,
    x: Option<f64>,
    y: Option<f64>,
    scale: Option<f64>,
) -> Result<(), String> {
    if window.label() != POINT_PICKER_WINDOW {
        return Err("Not available".into());
    }
    let origin = window
        .inner_position()
        .map(|p| (p.x, p.y))
        .map_err(|e| e.to_string())?;
    finish_point_picker(point_picker_outcome(origin, x, y, scale));
    Ok(())
}

/// Abre o seletor, espera o clique (ou o cancelamento) e fecha a janela
/// **antes** de devolver: o ponto vai para o `WindowFromPoint`, que não pode
/// achar o próprio seletor por cima do jogo. Erro é código: `cancelled` (Esc,
/// botão direito, 30 s) e `pickerOpen` (já há um aberto) a tela não mostra.
#[cfg(target_os = "windows")]
async fn afk_pick_screen_point(app: &tauri::AppHandle) -> Result<(i32, i32), String> {
    if let Some(open) = app.get_webview_window(POINT_PICKER_WINDOW) {
        let _ = open.set_focus();
        return Err("pickerOpen".into());
    }
    let Some(receiver) = begin_point_picker() else {
        return Err("pickerOpen".into());
    };
    let monitors: Vec<PickerRect> = app
        .available_monitors()
        .map(|list| {
            list.iter()
                .map(|m| PickerRect {
                    x: m.position().x,
                    y: m.position().y,
                    width: m.size().width,
                    height: m.size().height,
                })
                .collect()
        })
        .unwrap_or_default();
    let language = app.state::<SettingsStore>().get_string("General", "Language");
    let Some(mut spec) = point_picker_spec(&monitors, &language) else {
        finish_point_picker(PickerOutcome::Cancelled);
        return Err("noCursor".into());
    };
    let app_monitor = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .map(|m| PickerRect { x: m.position().x, y: m.position().y, width: m.size().width, height: m.size().height });
    spec.url = point_picker_url_with_hint(&spec.url, &spec.rect, app_monitor.as_ref());
    let window = match build_point_picker(app, &spec) {
        Ok(window) => window,
        Err(e) => {
            finish_point_picker(PickerOutcome::Cancelled);
            return Err(e);
        }
    };
    // Fechada por fora (Alt+F4): conta como cancelar.
    window.on_window_event(|event| {
        if let tauri::WindowEvent::Destroyed = event {
            finish_point_picker(PickerOutcome::Cancelled);
        }
    });
    let outcome = tokio::time::timeout(
        std::time::Duration::from_secs(POINT_PICKER_TIMEOUT_SECS),
        receiver,
    )
    .await
    .ok()
    .and_then(|got| got.ok())
    .unwrap_or(PickerOutcome::Cancelled);
    // No tempo esgotado ninguém entregou: libera a vaga.
    finish_point_picker(PickerOutcome::Cancelled);
    close_point_picker(&window).await;
    match outcome {
        PickerOutcome::Picked(point) => Ok(point),
        PickerOutcome::Cancelled => Err("cancelled".into()),
    }
}

/// Monta a janela escondida, põe na tela virtual em pixels físicos e só então
/// mostra. Posição e tamanho vão em físico: com monitores de DPI diferente, a
/// unidade lógica do construtor dependeria do monitor. Mudar de monitor pode
/// trocar a escala e o Windows redimensiona a janela; por isso confere e
/// reaplica algumas vezes.
#[cfg(target_os = "windows")]
fn build_point_picker(app: &tauri::AppHandle, spec: &PointPickerSpec) -> Result<tauri::WebviewWindow, String> {
    let window = crate::with_test_webview_profile(tauri::WebviewWindowBuilder::new(app, POINT_PICKER_WINDOW, tauri::WebviewUrl::App(spec.url.clone().into())))
        .title("MultiAlt")
        .visible(false)
        .transparent(spec.transparent)
        .decorations(spec.decorations)
        .always_on_top(spec.always_on_top)
        .skip_taskbar(spec.skip_taskbar)
        .resizable(spec.resizable)
        .shadow(spec.shadow)
        .focused(spec.focused)
        // Fundo da webview transparente desde o primeiro quadro e a janela só
        // aparece com a página carregada: antes ela piscava preta (dono, 21/11).
        .background_color(tauri::webview::Color(0, 0, 0, 0))
        .on_page_load(|loaded, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = loaded.show();
                let _ = loaded.set_focus();
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    let position = tauri::PhysicalPosition::new(spec.rect.x, spec.rect.y);
    let size = tauri::PhysicalSize::new(spec.rect.width, spec.rect.height);
    for _ in 0..3 {
        let _ = window.set_position(position);
        let _ = window.set_size(size);
        let placed = window.outer_position().ok() == Some(position) && window.outer_size().ok() == Some(size);
        if placed {
            break;
        }
    }
    // Rede de segurança: se o aviso de página carregada não vier, mostra assim
    // mesmo depois de 1,5 s (melhor uma piscada que um Marcar que não abre).
    let late = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        if !late.is_visible().unwrap_or(true) {
            let _ = late.show();
            let _ = late.set_focus();
        }
    });
    Ok(window)
}

/// Esconde e espera o Windows tirar a janela da tela (até ~0,5 s), depois a
/// destrói.
#[cfg(target_os = "windows")]
async fn close_point_picker(window: &tauri::WebviewWindow) {
    let _ = window.hide();
    for _ in 0..50 {
        if !window.is_visible().unwrap_or(false) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let _ = window.destroy();
}

#[cfg(test)]
mod afk_point_picker_tests {
    use super::*;

    /// Fim de uma função de topo no fonte. A chave vai entre aspas sozinha para
    /// a varredura do `afk_input_safety_tests` (que conta chaves) não se perder.
    fn function_end() -> String {
        ["\n", "}", "\n"].concat()
    }

    fn rect(x: i32, y: i32, width: u32, height: u32) -> PickerRect {
        PickerRect { x, y, width, height }
    }

    #[test]
    fn the_picker_covers_every_monitor() {
        // Um monitor só.
        assert_eq!(virtual_screen(&[rect(0, 0, 1920, 1080)]), Some(rect(0, 0, 1920, 1080)));
        // Secundário à esquerda (origem negativa), mais alto e com outra escala.
        assert_eq!(
            virtual_screen(&[rect(0, 0, 2560, 1440), rect(-1920, -200, 1920, 1080)]),
            Some(rect(-1920, -200, 4480, 1640))
        );
        // Três em fila, um abaixo.
        assert_eq!(
            virtual_screen(&[rect(0, 0, 1920, 1080), rect(1920, 0, 1920, 1080), rect(0, 1080, 1280, 1024)]),
            Some(rect(0, 0, 3840, 2104))
        );
        // Monitor de tamanho zero não conta; sem monitor, sem seletor.
        assert_eq!(virtual_screen(&[rect(0, 0, 0, 0), rect(10, 10, 100, 100)]), Some(rect(10, 10, 100, 100)));
        assert_eq!(virtual_screen(&[]), None);
    }

    #[test]
    fn the_picker_window_is_transparent_borderless_on_top_and_covers_the_virtual_screen() {
        let monitors = [rect(0, 0, 2560, 1440), rect(2560, 0, 1920, 1080)];
        let spec = point_picker_spec(&monitors, "pt").expect("spec");
        assert!(spec.transparent);
        assert!(!spec.decorations);
        assert!(spec.always_on_top);
        assert!(spec.skip_taskbar);
        assert!(spec.focused);
        assert!(!spec.resizable);
        assert!(!spec.shadow);
        assert_eq!(spec.rect, rect(0, 0, 4480, 1440));
        assert_eq!(spec.url, "index.html?view=point-picker&lang=pt");
        assert_eq!(point_picker_spec(&[], "en"), None);
    }

    #[test]
    fn the_hint_starts_on_the_app_monitor_not_between_two() {
        // Dois monitores de 2560×1440, o segundo à esquerda (o PC do dono).
        let picker = rect(-2560, 0, 5120, 1440);
        let app_on_right = rect(0, 0, 2560, 1440);
        assert_eq!(
            point_picker_url_with_hint("index.html?view=point-picker", &picker, Some(&app_on_right)),
            "index.html?view=point-picker&hx=3840&hy=720"
        );
        assert_eq!(point_picker_url_with_hint("u", &picker, None), "u");
        // Monitor fora da camada (dado estranho): sem dica posicionada.
        assert_eq!(point_picker_url_with_hint("u", &picker, Some(&rect(9000, 0, 100, 100))), "u");
    }

    #[test]
    fn the_language_in_the_url_is_only_a_code() {
        assert_eq!(point_picker_url("zh-TW"), "index.html?view=point-picker&lang=zh-TW");
        assert_eq!(point_picker_url(""), "index.html?view=point-picker");
        assert_eq!(point_picker_url("pt&view=main#x"), "index.html?view=point-picker&lang=ptviewmainx");
    }

    #[test]
    fn the_builder_uses_the_spec() {
        let source = include_str!("afk_point_picker.rs").replace("\r\n", "\n");
        let body = &source[source.find("fn build_point_picker").expect("builder")..];
        let body = &body[..body.find(&function_end()).expect("end")];
        for field in [
            ".transparent(spec.transparent)",
            ".decorations(spec.decorations)",
            ".always_on_top(spec.always_on_top)",
            ".skip_taskbar(spec.skip_taskbar)",
            ".focused(spec.focused)",
            "spec.rect.x",
            "spec.rect.width",
        ] {
            assert!(body.contains(field), "build_point_picker must use {field}");
        }
    }

    /// A camada não pode piscar preta ao abrir (relato do dono, 21/11/2026): o
    /// fundo da webview nasce transparente e a janela só aparece quando a
    /// página terminou de carregar (com o fundo da página já transparente).
    #[test]
    fn the_picker_never_flashes_a_dark_frame() {
        let source = include_str!("afk_point_picker.rs").replace("
", "
");
        let body = &source[source.find("fn build_point_picker").expect("builder")..];
        let body = &body[..body.find(&function_end()).expect("end")];
        assert!(body.contains(".background_color(tauri::webview::Color(0, 0, 0, 0))"), "transparent webview background");
        assert!(body.contains(".on_page_load("), "show only after the page loaded");
        assert!(body.contains("PageLoadEvent::Finished"), "show on Finished");
        let shows_before_load = body.find("let _ = window.show();").is_some();
        assert!(!shows_before_load, "the builder must not show the window before the page loaded");
        let main = include_str!("../../../src/main.tsx");
        let at = main.find("isPointPickerWindow) {").expect("main.tsx makes the page transparent before render");
        assert!(main[at..].contains("\"transparent\""), "transparent before the first paint");
    }

    #[test]
    fn a_click_becomes_a_physical_screen_point() {
        // 100% de escala, janela na origem.
        assert_eq!(picker_click_to_screen((0, 0), (640.0, 360.0), 1.0), Some((640, 360)));
        // 150%: px CSS × 1,5, somados à origem física (monitor à esquerda).
        assert_eq!(picker_click_to_screen((-1920, 0), (100.0, 200.0), 1.5), Some((-1770, 300)));
        // 125% com posição fracionária.
        assert_eq!(picker_click_to_screen((0, -200), (100.8, 0.3), 1.25), Some((126, -200)));
        // Dado quebrado não vira ponto.
        assert_eq!(picker_click_to_screen((0, 0), (f64::NAN, 1.0), 1.0), None);
        assert_eq!(picker_click_to_screen((0, 0), (1.0, 1.0), 0.0), None);
        assert_eq!(picker_click_to_screen((0, 0), (-1.0, 1.0), 1.0), None);
    }

    #[test]
    fn esc_right_click_or_broken_data_cancel() {
        assert_eq!(
            point_picker_outcome((10, 20), Some(5.0), Some(6.0), Some(2.0)),
            PickerOutcome::Picked((20, 32))
        );
        assert_eq!(point_picker_outcome((0, 0), None, None, None), PickerOutcome::Cancelled);
        assert_eq!(point_picker_outcome((0, 0), Some(1.0), None, Some(1.0)), PickerOutcome::Cancelled);
        assert_eq!(point_picker_outcome((0, 0), Some(1.0), Some(1.0), Some(f64::NAN)), PickerOutcome::Cancelled);
    }

    /// Um seletor por vez; o resultado chega a quem espera e libera a vaga.
    /// (Um teste só mexe na vaga global, para não correr com outro.)
    #[test]
    fn only_one_picker_at_a_time() {
        let mut first = begin_point_picker().expect("first picker");
        assert!(begin_point_picker().is_none(), "a second picker must not open");
        assert!(finish_point_picker(PickerOutcome::Picked((3, 4))));
        assert_eq!(first.try_recv().ok(), Some(PickerOutcome::Picked((3, 4))));
        // Ninguém esperando: entregar não faz nada.
        assert!(!finish_point_picker(PickerOutcome::Cancelled));
        // Vaga livre de novo; quem desistiu de esperar também a libera.
        let dropped = begin_point_picker().expect("picker after the first");
        drop(dropped);
        let mut again = begin_point_picker().expect("picker after a dropped waiter");
        assert!(finish_point_picker(PickerOutcome::Cancelled));
        assert_eq!(again.try_recv().ok(), Some(PickerOutcome::Cancelled));
    }

    /// O Marcar converte o ponto pela mesma função do Marcar antigo.
    #[test]
    fn the_mark_reuses_the_old_screen_point_conversion() {
        let afk = include_str!("afk.rs").replace("\r\n", "\n");
        let command = &afk[afk.find("async fn afk_capture_point(").expect("afk_capture_point")..];
        let command = &command[..command.find(&function_end()).expect("end")];
        assert!(command.contains("afk_pick_screen_point(&app)"), "Mark must open the picker");
        assert!(command.contains("afk_capture_at("), "Mark must reuse afk_capture_at");
        let at = &afk[afk.find("fn afk_capture_at(").expect("afk_capture_at")..];
        let at = &at[..at.find(&function_end()).expect("end")];
        assert!(at.contains("afk_capture_from_parts("));
        assert!(!at.contains("cursor_position"), "the point comes from the click, not the cursor");
    }

    /// Este arquivo e a tela do seletor não leem entrada global: o clique é
    /// evento da própria página.
    #[test]
    fn the_picker_never_reads_input() {
        let backend = super::afk_input_safety_tests::production_only(include_str!("afk_point_picker.rs"));
        let page = include_str!("../../../src/pointPicker/PointPickerWindow.tsx");
        for api in super::afk_input_safety_tests::READS_INPUT {
            assert!(!backend.contains(api), "afk_point_picker.rs must not use {api}");
            assert!(!page.contains(api), "PointPickerWindow.tsx must not use {api}");
        }
        assert!(!backend.contains("GetCursorPos") && !backend.contains("cursor_position"));
    }

    #[test]
    fn the_picker_capability_grants_nothing_beyond_its_own_window() {
        let json: serde_json::Value =
            serde_json::from_str(include_str!("../../capabilities/point-picker.json")).expect("capability");
        assert_eq!(json["windows"], serde_json::json!([POINT_PICKER_WINDOW]));
        assert_eq!(json["permissions"], serde_json::json!([]));
        assert!(json.get("remote").is_none());
        assert!(json.get("webviews").is_none());
    }
}

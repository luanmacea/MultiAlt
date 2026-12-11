// Posição por conta na grade (lote RAM+, onda 0; docs/features/window-management.md,
// "Posição por conta na grade") e a memória do "desfazer arrumação".
//
// Três escolhas por conta, gravadas nos `Fields` dela (a leitura dos campos
// mora em `commands/window_layout.rs`; aqui chegam já traduzidas para PIDs):
// - vaga fixa: a janela vai sempre para a vaga N (de 1 em diante, na ordem de
//   leitura da grade);
// - fora da grade: a grade não mexe nela (entra em `excluded_pids`, como as
//   contas com janela própria, e as células embaixo dela ficam livres);
// - preencher: a janela cobre a área de trabalho do monitor em que está (sem
//   F11, sem maximizar) e, para o resto da grade, conta como janela de fora.
//
// Só janela de cliente do Roblox: os PIDs vêm do tracker e as janelas das
// listas `list_roblox_windows`/`list_minimized_roblox_windows`. Nada aqui
// ativa janela, muda a ordem delas ou rouba o foco do jogo.

/// As escolhas por conta já traduzidas para os PIDs dos clientes abertos.
/// "Fora da grade" não aparece aqui: vai direto para `excluded_pids`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GridAccountRules {
    /// PID → vaga fixa (de 1 em diante).
    pub fixed_slots: HashMap<u32, usize>,
    /// PIDs cuja janela preenche o monitor. Também estão em `excluded_pids`.
    pub fill: std::collections::HashSet<u32>,
}

/// A vaga (índice de 0 em diante) de cada janela da grade, na ordem dada.
///
/// 1. Quem tem vaga fixa pega a dela primeiro; duas contas na mesma vaga: fica
///    a que vem antes na ordem, a outra entra com as demais. Vaga além do
///    tamanho da grade (ou 0) conta como sem vaga.
/// 2. As demais pegam as vagas livres na ordem.
/// 3. Mais janelas que vagas: as que sobraram dão a volta a partir da
///    primeira, como o botão sempre fez (`manual_slot`).
///
/// Sem vaga fixa nenhuma, o resultado é exatamente o de antes
/// (`manual_slot(i, slot_count)`). Sem vagas, a lista sai vazia.
pub fn assign_grid_slots(fixed: &[Option<usize>], slot_count: usize) -> Vec<usize> {
    if slot_count == 0 {
        return Vec::new();
    }
    let mut taken = vec![false; slot_count];
    let mut out: Vec<Option<usize>> = vec![None; fixed.len()];
    for (i, slot) in fixed.iter().enumerate() {
        if let Some(index) = slot.and_then(|n| n.checked_sub(1)).filter(|idx| *idx < slot_count) {
            if !taken[index] {
                taken[index] = true;
                out[i] = Some(index);
            }
        }
    }
    let mut next_free = 0usize;
    let mut overflow = 0usize;
    for entry in out.iter_mut().filter(|e| e.is_none()) {
        while next_free < slot_count && taken[next_free] {
            next_free += 1;
        }
        if next_free < slot_count {
            taken[next_free] = true;
            *entry = Some(next_free);
        } else {
            *entry = Some(manual_slot(overflow, slot_count));
            overflow += 1;
        }
    }
    out.into_iter().map(|e| e.unwrap_or(0)).collect()
}

/// A janela nova (launch) com vaga fixa: a vaga dela, se existir e estiver
/// livre. Senão (ou sem vaga fixa) a primeira livre, como antes.
fn slot_for_new_window(
    slots: &[GridCell],
    cell: (i32, i32),
    occupants: &[(i32, i32, i32, i32)],
    blockers: &[(i32, i32, i32, i32)],
    fixed: Option<usize>,
) -> Option<usize> {
    if let Some(index) = fixed.and_then(|n| n.checked_sub(1)).filter(|idx| *idx < slots.len()) {
        if slot_occupancy(slots, cell, occupants, blockers)[index] == 0 {
            return Some(index);
        }
    }
    pick_grid_slot(slots, cell, occupants, blockers)
}

/// O monitor (posição em `monitors`) que a janela preenche: o que tem o centro
/// dela; fora de todos, o mais perto do centro.
fn fill_monitor(rect: (i32, i32, i32, i32), monitors: &[MonitorInfoDto]) -> Option<usize> {
    let (cx, cy) = (rect.0 + rect.2 / 2, rect.1 + rect.3 / 2);
    let distance = |m: &MonitorInfoDto| -> i64 {
        let dx = if cx < m.x { m.x - cx } else if cx >= m.x + m.width { cx - (m.x + m.width - 1) } else { 0 };
        let dy = if cy < m.y { m.y - cy } else if cy >= m.y + m.height { cy - (m.y + m.height - 1) } else { 0 };
        (dx as i64) * (dx as i64) + (dy as i64) * (dy as i64)
    };
    monitors
        .iter()
        .enumerate()
        .min_by_key(|(i, m)| (distance(m), *i))
        .map(|(i, _)| i)
}

/// O retângulo que faz a parte **visível** da janela cobrir a área de trabalho
/// do monitor (a borda invisível da moldura fica para fora, como na grade).
fn fill_rect(work: (i32, i32, i32, i32), own: FrameMargins) -> (i32, i32, i32, i32) {
    rect_in_cell(work, FrameMargins::default(), own)
}

/// As janelas que preenchem o monitor só tiram células da grade se sobrar
/// algum monitor escolhido sem nenhuma delas: com todos ocupados, a grade não
/// teria onde pôr as outras, e aí elas ficam por cima (a pessoa escolheu a
/// grade nesses monitores).
fn fill_windows_block_the_grid(selected: &[usize], fill_on: &[usize]) -> bool {
    selected.iter().any(|m| !fill_on.contains(m))
}

/// A borda invisível da própria janela, para preencher o monitor.
fn fill_frame(hwnd: HWND) -> FrameMargins {
    let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32;
    if !frame_enforces_min_size(style) || unsafe { IsIconic(hwnd) } != 0 || unsafe { IsZoomed(hwnd) } != 0 {
        return FrameMargins::default();
    }
    invisible_frame(hwnd).unwrap_or_default()
}

/// Põe a janela "preencher" na área de trabalho do monitor dela, sem ativar.
/// Maximizada ou em tela cheia já preenche: fica como está. Minimizada fica
/// minimizada (volta preenchendo), a menos que `restore_minimized` (o botão)
/// a traga de volta. Devolve o retângulo em que ela ficou (o que a grade
/// passa a contornar).
fn apply_fill(w: &RobloxWin, minimized: bool, restore_minimized: bool) -> Option<(i32, i32, i32, i32)> {
    let hwnd = w.hwnd as HWND;
    let current = (w.x, w.y, w.w, w.h);
    if !minimized && (unsafe { IsZoomed(hwnd) } != 0 || window_is_fullscreen_like(hwnd, current)) {
        return Some(current);
    }
    let monitors = list_monitors();
    let m = &monitors[fill_monitor(current, &monitors)?];
    let work = (m.x, m.y, m.width, m.height);
    if minimized {
        let rect = fill_rect(work, FrameMargins::default());
        let _ = place_minimized_window(hwnd, rect);
        if !restore_minimized {
            remember_grid_cell(w.hwnd, None, true);
            return Some(rect);
        }
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    }
    let rect = fill_rect(work, fill_frame(hwnd));
    let _ = place_window_with(hwnd, rect, grid_swp_flags(true));
    // A olhada da grade não pode puxá-la de volta para uma célula antiga.
    remember_grid_cell(w.hwnd, None, false);
    Some(get_window_position(hwnd).unwrap_or(rect))
}

// ── Desfazer arrumação ──────────────────────────────────────────────────────

/// Onde uma janela estava antes do "Arrange in grid".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArrangeUndoEntry {
    pub hwnd: isize,
    /// Para não mexer numa janela nova que reaproveitou o mesmo HWND.
    pub pid: u32,
    /// Em coordenadas da tela; para minimizada ou maximizada, o retângulo
    /// normal (o que ela tem ao restaurar).
    pub rect: (i32, i32, i32, i32),
    pub minimized: bool,
}

/// Só a última arrumação (em memória: fechar o app esquece).
static ARRANGE_UNDO: Mutex<Vec<ArrangeUndoEntry>> = Mutex::new(Vec::new());

/// Quais entradas voltar: só janela que ainda existe e ainda é do mesmo
/// processo (`alive` dá o PID dono do HWND, `None` se ela fechou). Devolve as
/// entradas a restaurar e quantas foram puladas.
fn undo_plan(entries: &[ArrangeUndoEntry], alive: impl Fn(isize) -> Option<u32>) -> (Vec<ArrangeUndoEntry>, usize) {
    let (keep, gone): (Vec<ArrangeUndoEntry>, Vec<ArrangeUndoEntry>) =
        entries.iter().copied().partition(|e| alive(e.hwnd) == Some(e.pid));
    (keep, gone.len())
}

/// As janelas que a arrumação vai mexer: as de grade e as que preenchem. As
/// outras de fora da grade não se mexem e não entram.
fn arrange_undo_targets(
    wins: &[RobloxWin],
    excluded_pids: &std::collections::HashSet<u32>,
    rules: &GridAccountRules,
) -> Vec<RobloxWin> {
    wins.iter()
        .filter(|w| !excluded_pids.contains(&w.pid) || rules.fill.contains(&w.pid))
        .copied()
        .collect()
}

/// O retângulo normal (o de restaurar) de uma janela visível maximizada.
fn normal_rect(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let mut placement: WINDOWPLACEMENT = std::mem::zeroed();
        placement.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
        if GetWindowPlacement(hwnd, &mut placement) == 0 {
            return None;
        }
        let r = placement.rcNormalPosition;
        Some(workspace_to_screen((r.left, r.top, r.right - r.left, r.bottom - r.top), primary_workspace_offset()))
    }
}

/// A foto de antes da arrumação. Chamada com a trava da grade tomada.
fn snapshot_before_arrange(
    excluded_pids: &std::collections::HashSet<u32>,
    rules: &GridAccountRules,
) -> Vec<ArrangeUndoEntry> {
    let minimized = list_minimized_roblox_windows();
    let mut out: Vec<ArrangeUndoEntry> = arrange_undo_targets(&minimized, excluded_pids, rules)
        .into_iter()
        .map(|w| ArrangeUndoEntry { hwnd: w.hwnd, pid: w.pid, rect: (w.x, w.y, w.w, w.h), minimized: true })
        .collect();
    for w in arrange_undo_targets(&list_roblox_windows(), excluded_pids, rules) {
        let hwnd = w.hwnd as HWND;
        let rect = if unsafe { IsZoomed(hwnd) } != 0 {
            normal_rect(hwnd).unwrap_or((w.x, w.y, w.w, w.h))
        } else {
            (w.x, w.y, w.w, w.h)
        };
        out.push(ArrangeUndoEntry { hwnd: w.hwnd, pid: w.pid, rect, minimized: false });
    }
    out
}

/// Guarda a foto, trocando a anterior. Foto vazia (nada a desfazer) não apaga
/// a anterior.
fn store_arrange_undo(entries: Vec<ArrangeUndoEntry>) {
    if entries.is_empty() {
        return;
    }
    *ARRANGE_UNDO.lock().unwrap_or_else(|e| e.into_inner()) = entries;
}

/// Há uma arrumação para desfazer.
pub fn arrange_undo_available() -> bool {
    !ARRANGE_UNDO.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
}

/// O que o "desfazer" fez.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArrangeUndoResult {
    /// Janelas devolvidas ao lugar de antes.
    pub restored: usize,
    /// Janelas que fecharam (ou cujo HWND agora é de outro processo).
    pub skipped: usize,
}

/// O PID dono do HWND, se a janela ainda existe e é de um cliente do Roblox.
fn roblox_window_owner(hwnd: isize, roblox_pids: &std::collections::HashSet<u32>) -> Option<u32> {
    let hwnd = hwnd as HWND;
    if unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindow(hwnd) } == 0 {
        return None;
    }
    window_pid(hwnd).filter(|pid| roblox_pids.contains(pid))
}

/// Devolve cada janela da última arrumação ao lugar de antes, sem ativar nada.
/// Uma vez só: a foto é consumida. Janela que fechou é pulada. Maximizada
/// antes volta ao retângulo normal dela, sem maximizar (maximizar ativa a
/// janela e roubaria o foco do jogo).
pub fn undo_last_arrange() -> ArrangeUndoResult {
    undo_last_arrange_of(None)
}

/// As entradas da foto que o desfazer vai tocar (`only`: só os clientes com estes PIDs) e as
/// que ficam guardadas para quem as arrumou. Puro.
fn split_undo_entries(entries: Vec<ArrangeUndoEntry>, only: Option<&std::collections::HashSet<u32>>) -> (Vec<ArrangeUndoEntry>, Vec<ArrangeUndoEntry>) {
    match only {
        None => (entries, Vec::new()),
        Some(pids) => entries.into_iter().partition(|e| pids.contains(&e.pid)),
    }
}

/// `undo_last_arrange` do celular: só as janelas dos clientes `only` voltam; as outras
/// (de contas fora do perfil, ou do site) não se mexem e a foto delas fica para o PC desfazer.
pub fn undo_last_arrange_of(only: Option<&std::collections::HashSet<u32>>) -> ArrangeUndoResult {
    let _guard = GRID_PLACEMENT.lock().unwrap_or_else(|e| e.into_inner());
    let all = std::mem::take(&mut *ARRANGE_UNDO.lock().unwrap_or_else(|e| e.into_inner()));
    let (entries, kept) = split_undo_entries(all, only);
    if !kept.is_empty() {
        *ARRANGE_UNDO.lock().unwrap_or_else(|e| e.into_inner()) = kept;
    }
    let roblox_pids: std::collections::HashSet<u32> = get_roblox_pids().into_iter().collect();
    let (restore, skipped) = undo_plan(&entries, |h| roblox_window_owner(h, &roblox_pids));
    let mut restored = 0;
    for e in restore {
        let hwnd = e.hwnd as HWND;
        // Sem isto a olhada de 250 ms a puxaria de volta para a célula.
        remember_grid_cell(e.hwnd, None, false);
        let ok = if e.minimized || window_is_minimized(hwnd) {
            let placed = place_minimized_window(hwnd, e.rect);
            if e.minimized && !window_is_minimized(hwnd) {
                let _ = minimize_window_quietly(hwnd);
            }
            placed
        } else {
            if unsafe { IsZoomed(hwnd) } != 0 {
                let _ = leave_maximized(hwnd);
            }
            place_window_with(hwnd, e.rect, grid_swp_flags(true))
        };
        if ok {
            restored += 1;
        }
    }
    ArrangeUndoResult { restored, skipped }
}

// ── Manter nas vagas (lote RAM+, onda 2) ────────────────────────────────────
//
// `General.GridKeepInSlots`, desligado por padrão. Com ele ligado, a janela da
// grade que **volta para a frente** (sai de minimizada, sai de maximizada/tela
// cheia ou ganha o primeiro plano) fora da vaga dela volta para a vaga, sem
// ativar nada. Não briga com quem arrasta: enquanto a pessoa move ou
// redimensiona a janela (`GUI_INMOVESIZE`), nada acontece, e a janela
// arrastada fica onde a pessoa a soltou até a próxima vez que voltar para a
// frente. Espera o retângulo parar (duas olhadas de 250 ms) e desiste depois
// de três tentativas que não pegaram (o Roblox que cresce de volta, por
// exemplo), até a próxima arrumação.

static KEEP_IN_SLOTS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Liga/desliga o "manter nas vagas" (a olhada de 1 s lê o INI e passa aqui).
pub fn set_keep_in_slots(on: bool) {
    KEEP_IN_SLOTS.store(on, std::sync::atomic::Ordering::Relaxed);
}

fn keep_in_slots_enabled() -> bool {
    KEEP_IN_SLOTS.load(std::sync::atomic::Ordering::Relaxed)
}

/// Quantas olhadas a janela fica "de olho" depois de voltar para a frente.
const KEEP_SLOT_WATCH_TICKS: u8 = 8;
/// Quantas olhadas seguidas com o mesmo retângulo antes de pôr de volta.
const KEEP_SLOT_SETTLE_TICKS: u8 = 2;
/// Tentativas seguidas que não pegaram antes de desistir.
const KEEP_SLOT_MAX_ATTEMPTS: u8 = 3;

/// O que a olhada lembra de cada janela da grade para o "manter nas vagas".
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct KeepSlotState {
    was_maximized: bool,
    was_foreground: bool,
    /// Olhadas que ainda faltam de olho nela (0 = nada pendente).
    watch: u8,
    last_rect: Option<(i32, i32, i32, i32)>,
    stable: u8,
    attempts: u8,
}

/// A janela agora, como a olhada a vê.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct KeepSlotView {
    minimized: bool,
    /// Maximizada ou em tela cheia: fica como a pessoa pôs.
    maximized: bool,
    foreground: bool,
    /// A pessoa está movendo ou redimensionando (`GUI_INMOVESIZE`).
    moving: bool,
    /// Já está na vaga (canto e tamanho).
    at_cell: bool,
    came_back_from_minimized: bool,
    rect: Option<(i32, i32, i32, i32)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum KeepSlotAction {
    Nothing,
    PutBack,
}

/// Um passo do "manter nas vagas" para uma janela. Puro.
fn keep_slot_step(state: &mut KeepSlotState, view: &KeepSlotView) -> KeepSlotAction {
    if view.minimized {
        *state = KeepSlotState { attempts: state.attempts, ..KeepSlotState::default() };
        return KeepSlotAction::Nothing;
    }
    if view.maximized {
        state.was_maximized = true;
        state.was_foreground = view.foreground;
        state.watch = 0;
        return KeepSlotAction::Nothing;
    }
    let came_to_front =
        view.came_back_from_minimized || state.was_maximized || (view.foreground && !state.was_foreground);
    state.was_maximized = false;
    state.was_foreground = view.foreground;
    if view.moving {
        // A pessoa está arrastando: larga esta janela até ela voltar para a
        // frente de novo.
        state.watch = 0;
        state.stable = 0;
        state.last_rect = None;
        return KeepSlotAction::Nothing;
    }
    if came_to_front {
        state.watch = KEEP_SLOT_WATCH_TICKS;
        state.stable = 0;
        state.last_rect = None;
    }
    if state.watch == 0 {
        return KeepSlotAction::Nothing;
    }
    state.watch -= 1;
    if view.at_cell {
        state.attempts = 0;
        state.stable = 0;
        state.last_rect = view.rect;
        return KeepSlotAction::Nothing;
    }
    if view.rect == state.last_rect {
        state.stable = state.stable.saturating_add(1);
    } else {
        state.stable = 0;
        state.last_rect = view.rect;
    }
    if state.stable < KEEP_SLOT_SETTLE_TICKS {
        return KeepSlotAction::Nothing;
    }
    if state.attempts >= KEEP_SLOT_MAX_ATTEMPTS {
        state.watch = 0;
        return KeepSlotAction::Nothing;
    }
    state.attempts += 1;
    state.stable = 0;
    // Continua de olho para conferir se pegou.
    state.watch = state.watch.max(KEEP_SLOT_SETTLE_TICKS + 2);
    KeepSlotAction::PutBack
}

/// A janela está na vaga: canto e tamanho, com a mesma tolerância da olhada.
fn rect_matches_cell(current: Option<(i32, i32, i32, i32)>, cell: (i32, i32, i32, i32)) -> bool {
    current.is_some_and(|r| {
        (r.0 - cell.0).abs() <= AT_CELL_TOLERANCE
            && (r.1 - cell.1).abs() <= AT_CELL_TOLERANCE
            && (r.2 - cell.2).abs() <= AT_CELL_TOLERANCE
            && (r.3 - cell.3).abs() <= AT_CELL_TOLERANCE
    })
}

/// A pessoa está movendo ou redimensionando a janela. A pergunta ao sistema
/// (o laço modal de mover/redimensionar) mora em `crate::window_drag`, fora deste módulo, que é
/// o mesmo do AFK mode (`afk_input_safety_tests`).
fn window_in_move_size(hwnd: HWND) -> bool {
    crate::window_drag::window_in_move_size(hwnd as isize)
}

// ── Trazer todas para a frente (lote RAM+, onda 2) ───────────────────────────

/// O que o "Bring all to front" fez.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BringToFrontResult {
    /// Janelas postas na frente.
    pub raised: usize,
    /// Destas, as que estavam minimizadas e voltaram.
    pub restored: usize,
}

/// A ordem de subir as janelas: de baixo para cima (a de cima termina em
/// cima), e a que está em primeiro plano por último — ela fica na frente de
/// todas e com o foco. `z_top_to_bottom`: as janelas na ordem do Windows. Puro.
fn front_raise_order(z_top_to_bottom: &[isize], foreground: isize) -> Vec<isize> {
    let mut order: Vec<isize> = z_top_to_bottom.iter().rev().copied().filter(|h| *h != foreground).collect();
    if z_top_to_bottom.contains(&foreground) {
        order.push(foreground);
    }
    order
}

struct ZOrderCollect {
    wanted: std::collections::HashSet<isize>,
    out: Vec<isize>,
}

unsafe extern "system" fn z_order_cb(hwnd: HWND, lparam: isize) -> i32 {
    let data = &mut *(lparam as *mut ZOrderCollect);
    if data.wanted.contains(&(hwnd as isize)) {
        data.out.push(hwnd as isize);
    }
    1
}

/// As janelas dadas na ordem do Windows, de cima para baixo.
fn in_z_order(hwnds: &[isize]) -> Vec<isize> {
    let mut data = ZOrderCollect { wanted: hwnds.iter().copied().collect(), out: Vec::new() };
    unsafe {
        EnumWindows(Some(z_order_cb), &mut data as *mut _ as isize);
    }
    data.out
}

/// Traz toda janela do Roblox para a frente das outras, sem ativar nenhuma.
/// As minimizadas voltam (sem ativar). A que está em primeiro plano continua
/// em primeiro plano e na frente: o jogo em que a pessoa está não perde o
/// foco. Se a janela ativa é a do MultiAlt e ficou coberta, o foco vai para a
/// última trazida, como no Arrange in grid. Nada é fechado, movido ou
/// redimensionado.
pub fn bring_all_roblox_to_front() -> BringToFrontResult {
    bring_roblox_to_front_of(None)
}

/// `bring_all_roblox_to_front` do celular: `only` = só as janelas dos clientes com estes PIDs
/// (as de contas fora do perfil e as do site ficam como estão).
pub fn bring_roblox_to_front_of(only: Option<&std::collections::HashSet<u32>>) -> BringToFrontResult {
    let _guard = GRID_PLACEMENT.lock().unwrap_or_else(|e| e.into_inner());
    let wanted = |pid: u32| only.is_none_or(|pids| pids.contains(&pid));
    let mut restored = 0;
    for w in list_minimized_roblox_windows().into_iter().filter(|w| wanted(w.pid)) {
        let hwnd = w.hwnd as HWND;
        if is_window_hung(hwnd) {
            continue;
        }
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        if !window_is_minimized(hwnd) {
            restored += 1;
        }
    }
    let visible: Vec<isize> = list_roblox_windows().iter().filter(|w| wanted(w.pid)).map(|w| w.hwnd).collect();
    let foreground = get_foreground_hwnd() as isize;
    let mut raised = Vec::new();
    for hwnd in front_raise_order(&in_z_order(&visible), foreground) {
        if !is_window_hung(hwnd as HWND) && raise_without_focus(hwnd as HWND) {
            raised.push(hwnd);
        }
    }
    hand_foreground_to_raised_grid(&raised);
    BringToFrontResult { raised: raised.len(), restored }
}

// ── Encolher esta janela (lote RAM+, onda 2) ─────────────────────────────────

/// O tamanho da janela encolhida (menor que o mínimo do Roblox; o jogo segue
/// rodando, só desenha menos).
const SHRUNK_WINDOW_SIZE: (i32, i32) = (320, 240);

type ShrunkEntry = (u32, (i32, i32, i32, i32), (i32, i32, i32, i32));

/// Janelas encolhidas: `hwnd -> (pid, retângulo de antes, retângulo encolhido)`.
static SHRUNK_WINDOWS: LazyLock<Mutex<HashMap<isize, ShrunkEntry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// O que aconteceu ao encolher/desencolher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShrinkOutcome {
    /// Encolhida agora.
    Shrunk,
    /// Voltou ao tamanho de antes.
    Restored,
    /// Já estava como pedido.
    Unchanged,
    /// A conta não tem janela aberta.
    NoWindow,
    /// Minimizada, maximizada, em tela cheia ou travada: fica como está.
    NotNormal,
}

/// O retângulo encolhido: o mesmo canto, no tamanho pequeno. Puro.
fn shrunk_rect(current: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    (current.0, current.1, SHRUNK_WINDOW_SIZE.0, SHRUNK_WINDOW_SIZE.1)
}

/// A janela continua encolhida: é do mesmo processo e está no retângulo
/// encolhido (a grade, a pessoa ou o Roblox a mudou de tamanho = não está
/// mais). Puro.
fn still_shrunk(owner_now: Option<u32>, pid: u32, current: Option<(i32, i32, i32, i32)>, shrunk: (i32, i32, i32, i32)) -> bool {
    owner_now == Some(pid) && rect_matches_cell(current, shrunk)
}

/// A janela do PID está encolhida agora (esquece as que não estão mais).
pub fn window_is_shrunk(pid: u32) -> bool {
    let mut map = SHRUNK_WINDOWS.lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|hwnd, (owner, _, small)| {
        let h = *hwnd as HWND;
        still_shrunk(window_pid(h), *owner, get_window_position(h), *small)
    });
    map.values().any(|(owner, _, _)| *owner == pid)
}

/// Encolhe (`shrink`) ou devolve ao tamanho de antes a janela principal do
/// PID. Sem ativar, sem mudar a ordem, sem fechar nada. A grade esquece a
/// vaga dela (o "manter nas vagas" não a puxa de volta).
pub fn set_window_shrunk(pid: u32, shrink: bool) -> ShrinkOutcome {
    let Some(hwnd) = find_main_window(pid) else {
        return ShrinkOutcome::NoWindow;
    };
    let _guard = GRID_PLACEMENT.lock().unwrap_or_else(|e| e.into_inner());
    let is_shrunk = window_is_shrunk(pid);
    if shrink == is_shrunk {
        return ShrinkOutcome::Unchanged;
    }
    let Some(current) = get_window_position(hwnd) else {
        return ShrinkOutcome::NoWindow;
    };
    if window_is_minimized(hwnd)
        || unsafe { IsZoomed(hwnd) } != 0
        || window_is_fullscreen_like(hwnd, current)
        || is_window_hung(hwnd)
    {
        return ShrinkOutcome::NotNormal;
    }
    if shrink {
        let small = shrunk_rect(current);
        remember_grid_cell(hwnd as isize, None, false);
        let _ = place_window_with(hwnd, small, grid_swp_flags(true));
        let landed = get_window_position(hwnd).unwrap_or(small);
        SHRUNK_WINDOWS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(hwnd as isize, (pid, current, landed));
        ShrinkOutcome::Shrunk
    } else {
        let before = SHRUNK_WINDOWS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&(hwnd as isize))
            .map(|(_, before, _)| before);
        match before {
            Some(rect) => {
                let _ = place_window_with(hwnd, rect, grid_swp_flags(true));
                ShrinkOutcome::Restored
            }
            None => ShrinkOutcome::Unchanged,
        }
    }
}

#[cfg(test)]
mod win_grid_account_rules_tests {
    use super::*;

    /// O desfazer do celular só toca os clientes dele; a foto dos outros fica para o PC.
    #[test]
    fn the_phone_undo_only_takes_its_own_windows_and_keeps_the_rest() {
        let entry = |hwnd, pid| ArrangeUndoEntry { hwnd, pid, rect: (0, 0, 10, 10), minimized: false };
        let all = vec![entry(1, 100), entry(2, 200), entry(3, 100)];
        let mine: std::collections::HashSet<u32> = [100].into();
        let (take, kept) = split_undo_entries(all.clone(), Some(&mine));
        assert_eq!(take.iter().map(|e| e.hwnd).collect::<Vec<_>>(), vec![1, 3]);
        assert_eq!(kept.iter().map(|e| e.hwnd).collect::<Vec<_>>(), vec![2]);
        let (take, kept) = split_undo_entries(all.clone(), None);
        assert_eq!((take.len(), kept.len()), (3, 0), "the PC button undoes everything, as before");
        let none: std::collections::HashSet<u32> = std::collections::HashSet::new();
        let (take, kept) = split_undo_entries(all, Some(&none));
        assert_eq!((take.len(), kept.len()), (0, 3), "a profile with no window touches nothing");
    }

    #[test]
    fn without_fixed_slots_the_order_is_exactly_the_old_one() {
        for slots in 1..6 {
            for count in 0..14 {
                let got = assign_grid_slots(&vec![None; count], slots);
                let old: Vec<usize> = (0..count).map(|i| manual_slot(i, slots)).collect();
                assert_eq!(got, old, "{count} windows, {slots} slots");
            }
        }
    }

    #[test]
    fn a_fixed_slot_is_taken_first_and_the_rest_fill_the_free_slots_in_order() {
        // Quatro janelas, a terceira quer a vaga 1.
        assert_eq!(assign_grid_slots(&[None, None, Some(1), None], 4), vec![1, 2, 0, 3]);
    }

    #[test]
    fn two_accounts_on_the_same_slot_the_first_in_order_wins_and_the_other_flows() {
        assert_eq!(assign_grid_slots(&[Some(2), Some(2), None], 3), vec![1, 0, 2]);
    }

    #[test]
    fn a_slot_beyond_the_grid_flows_with_the_rest() {
        assert_eq!(assign_grid_slots(&[Some(9), None], 4), vec![0, 1]);
        // A grade encolheu e a vaga 4 não existe mais.
        assert_eq!(assign_grid_slots(&[None, Some(4)], 3), vec![0, 1]);
    }

    #[test]
    fn slot_zero_means_no_slot() {
        assert_eq!(assign_grid_slots(&[Some(0), None], 2), vec![0, 1]);
    }

    #[test]
    fn no_slots_gives_no_assignment() {
        assert!(assign_grid_slots(&[Some(1), None], 0).is_empty());
    }

    #[test]
    fn more_windows_than_slots_wrap_from_the_first_after_the_fixed_ones() {
        // Duas vagas: a fixa na 2, a primeira livre (1) para a outra, e as que
        // sobram dão a volta a partir da 1.
        assert_eq!(assign_grid_slots(&[None, Some(2), None, None], 2), vec![0, 1, 0, 1]);
    }

    #[test]
    fn every_slot_is_used_once_before_any_wrap() {
        let fixed = [Some(3), None, Some(1), None, Some(3), None];
        let got = assign_grid_slots(&fixed, 6);
        let mut sorted = got.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, vec![0, 1, 2, 3, 4, 5]);
        assert_eq!(got[0], 2);
        assert_eq!(got[2], 0);
    }

    fn slots_row() -> Vec<GridCell> {
        (0..4).map(|i| GridCell { x: i * 100, y: 0 }).collect()
    }

    #[test]
    fn a_new_window_takes_its_fixed_slot_when_free() {
        let occupants = [(0, 0, 100, 100)];
        assert_eq!(slot_for_new_window(&slots_row(), (100, 100), &occupants, &[], Some(3)), Some(2));
    }

    #[test]
    fn a_new_window_whose_fixed_slot_is_taken_gets_the_first_free_one() {
        let occupants = [(0, 0, 100, 100), (200, 0, 100, 100)];
        assert_eq!(slot_for_new_window(&slots_row(), (100, 100), &occupants, &[], Some(3)), Some(1));
    }

    #[test]
    fn a_new_window_with_a_slot_beyond_the_grid_or_none_gets_the_first_free_one() {
        assert_eq!(slot_for_new_window(&slots_row(), (100, 100), &[], &[], Some(7)), Some(0));
        assert_eq!(slot_for_new_window(&slots_row(), (100, 100), &[], &[], None), Some(0));
    }

    #[test]
    fn a_fixed_slot_under_a_window_outside_the_grid_is_not_free() {
        let blockers = [(100, 0, 100, 100)];
        assert_eq!(slot_for_new_window(&slots_row(), (100, 100), &[], &blockers, Some(2)), Some(0));
    }

    fn monitor(index: usize, x: i32, y: i32, width: i32, height: i32) -> MonitorInfoDto {
        MonitorInfoDto { index, display: None, x, y, width, height, primary: index == 1 }
    }

    #[test]
    fn a_fill_window_fills_the_monitor_under_its_center() {
        let monitors = [monitor(1, 0, 0, 1920, 1040), monitor(2, 1920, 0, 1920, 1040)];
        assert_eq!(fill_monitor((1800, 100, 400, 300), &monitors), Some(1));
        assert_eq!(fill_monitor((100, 100, 400, 300), &monitors), Some(0));
    }

    #[test]
    fn a_fill_window_off_every_monitor_fills_the_nearest() {
        let monitors = [monitor(1, 0, 0, 1920, 1040), monitor(2, 1920, 0, 1920, 1040)];
        assert_eq!(fill_monitor((5000, 100, 400, 300), &monitors), Some(1));
        assert_eq!(fill_monitor((0, 0, 0, 0), &[]), None);
    }

    #[test]
    fn the_visible_part_of_a_fill_window_covers_the_whole_work_area() {
        let own = FrameMargins { left: 7, top: 0, right: 7, bottom: 7 };
        assert_eq!(fill_rect((0, 0, 1920, 1040), own), (-7, 0, 1934, 1047));
        assert_eq!(fill_rect((1920, 0, 1920, 1040), FrameMargins::default()), (1920, 0, 1920, 1040));
    }

    #[test]
    fn fill_windows_leave_the_grid_alone_only_when_they_cover_every_chosen_monitor() {
        assert!(fill_windows_block_the_grid(&[1, 2], &[1]));
        assert!(!fill_windows_block_the_grid(&[1], &[1]));
        assert!(!fill_windows_block_the_grid(&[1, 2], &[2, 1]));
        assert!(fill_windows_block_the_grid(&[1], &[]));
    }

    fn entry(hwnd: isize, pid: u32) -> ArrangeUndoEntry {
        ArrangeUndoEntry { hwnd, pid, rect: (0, 0, 800, 600), minimized: false }
    }

    #[test]
    fn undo_skips_windows_that_closed_or_whose_handle_now_belongs_to_another_process() {
        let entries = [entry(1, 10), entry(2, 20), entry(3, 30)];
        let (keep, skipped) = undo_plan(&entries, |h| match h {
            1 => Some(10),
            2 => None,
            3 => Some(99),
            _ => None,
        });
        assert_eq!(keep, vec![entry(1, 10)]);
        assert_eq!(skipped, 2);
    }

    fn rwin(hwnd: isize, pid: u32) -> RobloxWin {
        RobloxWin { hwnd, pid, x: 0, y: 0, w: 800, h: 600 }
    }

    #[test]
    fn undo_remembers_grid_windows_and_fill_windows_but_not_the_other_outside_ones() {
        let wins = [rwin(1, 10), rwin(2, 20), rwin(3, 30)];
        let excluded: std::collections::HashSet<u32> = [20, 30].into_iter().collect();
        let rules = GridAccountRules { fill: [30].into_iter().collect(), ..Default::default() };
        let got: Vec<isize> = arrange_undo_targets(&wins, &excluded, &rules).iter().map(|w| w.hwnd).collect();
        assert_eq!(got, vec![1, 3]);
    }

    #[test]
    fn an_empty_snapshot_keeps_the_previous_undo() {
        store_arrange_undo(vec![entry(1, 10)]);
        store_arrange_undo(Vec::new());
        assert!(arrange_undo_available());
        *ARRANGE_UNDO.lock().unwrap() = Vec::new();
        assert!(!arrange_undo_available());
    }

    /// Nada daqui ativa janela: nem `SetForegroundWindow`, nem `SW_SHOW`/
    /// `SW_RESTORE`/`SW_MAXIMIZE`, nem `SetWindowPos` sem os flags da grade.
    #[test]
    fn nothing_here_takes_the_focus() {
        let src = include_str!("grid_rules.rs").replace("\r\n", "\n");
        let code = &src[..src.find("mod win_grid_account_rules_tests").expect("test module")];
        for banned in ["SetForegroundWindow", "SW_RESTORE", "SW_MAXIMIZE", "SW_SHOWNORMAL", "SetWindowPos(", "BringWindowToTop"] {
            assert!(!code.contains(banned), "`{banned}` em grid_rules.rs");
        }
    }

    // ── Manter nas vagas, trazer para a frente, encolher (onda 2) ──

    const CELL: (i32, i32, i32, i32) = (0, 0, 800, 600);

    fn view(rect: (i32, i32, i32, i32)) -> KeepSlotView {
        KeepSlotView {
            minimized: false,
            maximized: false,
            foreground: false,
            moving: false,
            at_cell: rect_matches_cell(Some(rect), CELL),
            came_back_from_minimized: false,
            rect: Some(rect),
        }
    }

    /// Roda passos com a mesma visão e devolve quantos `PutBack` saíram.
    fn run(state: &mut KeepSlotState, v: KeepSlotView, ticks: usize) -> usize {
        (0..ticks).filter(|_| keep_slot_step(state, &v) == KeepSlotAction::PutBack).count()
    }

    #[test]
    fn a_window_that_comes_back_from_minimized_off_its_slot_is_put_back_once_it_settles() {
        let mut st = KeepSlotState::default();
        let off = (0, 0, 802, 631); // o Roblox cresceu ao restaurar
        let first = KeepSlotView { came_back_from_minimized: true, ..view(off) };
        assert_eq!(keep_slot_step(&mut st, &first), KeepSlotAction::Nothing);
        assert_eq!(keep_slot_step(&mut st, &view(off)), KeepSlotAction::Nothing);
        assert_eq!(keep_slot_step(&mut st, &view(off)), KeepSlotAction::PutBack);
        // Pegou: fica quieta.
        assert_eq!(run(&mut st, view(CELL), 20), 0);
        assert_eq!(st.attempts, 0);
    }

    #[test]
    fn a_window_that_gains_the_foreground_off_its_slot_goes_back() {
        let mut st = KeepSlotState::default();
        let off = (300, 200, 800, 600);
        assert_eq!(run(&mut st, view(off), 5), 0, "sem voltar para a frente, nada");
        let fg = KeepSlotView { foreground: true, ..view(off) };
        assert_eq!(run(&mut st, fg, 3), 1);
    }

    #[test]
    fn a_window_being_dragged_is_left_alone_and_stays_where_it_was_dropped() {
        let mut st = KeepSlotState::default();
        let off = (300, 200, 800, 600);
        let fg = KeepSlotView { foreground: true, ..view(off) };
        assert_eq!(keep_slot_step(&mut st, &fg), KeepSlotAction::Nothing);
        // A pessoa pega a barra de título e arrasta.
        let dragging = KeepSlotView { moving: true, ..fg };
        assert_eq!(run(&mut st, dragging, 10), 0);
        // Soltou em outro lugar, ainda em primeiro plano: fica lá.
        let dropped = KeepSlotView { foreground: true, ..view((900, 100, 800, 600)) };
        assert_eq!(run(&mut st, dropped, 20), 0);
        // Foi para trás e voltou para a frente: aí sim volta para a vaga.
        let behind = KeepSlotView { foreground: false, ..dropped };
        assert_eq!(keep_slot_step(&mut st, &behind), KeepSlotAction::Nothing);
        assert_eq!(run(&mut st, dropped, 3), 1);
    }

    #[test]
    fn a_window_still_moving_is_not_put_back_until_its_rect_settles() {
        let mut st = KeepSlotState::default();
        let a = KeepSlotView { came_back_from_minimized: true, ..view((10, 10, 900, 700)) };
        assert_eq!(keep_slot_step(&mut st, &a), KeepSlotAction::Nothing);
        assert_eq!(keep_slot_step(&mut st, &view((20, 10, 900, 700))), KeepSlotAction::Nothing);
        assert_eq!(keep_slot_step(&mut st, &view((30, 10, 900, 700))), KeepSlotAction::Nothing);
        assert_eq!(keep_slot_step(&mut st, &view((30, 10, 900, 700))), KeepSlotAction::Nothing);
        assert_eq!(keep_slot_step(&mut st, &view((30, 10, 900, 700))), KeepSlotAction::PutBack);
    }

    #[test]
    fn maximized_and_fullscreen_windows_are_never_pulled_and_leaving_them_counts_as_coming_back() {
        let mut st = KeepSlotState::default();
        let max = KeepSlotView { maximized: true, foreground: true, ..view((0, 0, 1920, 1040)) };
        assert_eq!(run(&mut st, max, 10), 0);
        let restored = KeepSlotView { foreground: true, ..view((5, 5, 800, 600)) };
        assert_eq!(run(&mut st, restored, 3), 1);
    }

    #[test]
    fn it_gives_up_after_three_attempts_that_do_not_stick() {
        let mut st = KeepSlotState::default();
        let off = (0, 0, 802, 631);
        let back = KeepSlotView { came_back_from_minimized: true, ..view(off) };
        keep_slot_step(&mut st, &back);
        assert_eq!(run(&mut st, view(off), 40), KEEP_SLOT_MAX_ATTEMPTS as usize);
        // Voltar para a frente de novo não insiste: desistiu até a próxima arrumação.
        keep_slot_step(&mut st, &KeepSlotView { minimized: true, ..view(off) });
        assert_eq!(run(&mut st, KeepSlotView { came_back_from_minimized: true, ..view(off) }, 1), 0);
        assert_eq!(run(&mut st, view(off), 20), 0);
    }

    #[test]
    fn the_keep_option_is_off_until_turned_on() {
        assert!(!keep_in_slots_enabled());
        set_keep_in_slots(true);
        assert!(keep_in_slots_enabled());
        set_keep_in_slots(false);
        assert!(!keep_in_slots_enabled());
    }

    #[test]
    fn the_window_must_match_the_slot_in_corner_and_size() {
        assert!(rect_matches_cell(Some((1, -2, 801, 598)), CELL));
        assert!(!rect_matches_cell(Some((0, 0, 802, 631)), CELL));
        assert!(!rect_matches_cell(Some((5, 0, 800, 600)), CELL));
        assert!(!rect_matches_cell(None, CELL));
    }

    #[test]
    fn bring_to_front_raises_bottom_first_and_the_focused_game_last() {
        // Ordem do Windows, de cima para baixo: 3, 1, 2. O jogo em foco é o 1.
        assert_eq!(front_raise_order(&[3, 1, 2], 1), vec![2, 3, 1]);
        // Foco fora do Roblox (o MultiAlt, outro programa): só de baixo para cima.
        assert_eq!(front_raise_order(&[3, 1, 2], 99), vec![2, 1, 3]);
        assert_eq!(front_raise_order(&[], 5), Vec::<isize>::new());
    }

    #[test]
    fn a_shrunk_window_keeps_its_corner_and_gets_the_small_size() {
        assert_eq!(shrunk_rect((100, 50, 1280, 720)), (100, 50, SHRUNK_WINDOW_SIZE.0, SHRUNK_WINDOW_SIZE.1));
        assert!(SHRUNK_WINDOW_SIZE.0 >= 200 && SHRUNK_WINDOW_SIZE.1 >= 200, "abaixo de 200 a lista de janelas a ignora");
    }

    #[test]
    fn a_window_resized_since_or_of_another_process_is_no_longer_shrunk() {
        let small = (100, 50, 320, 240);
        assert!(still_shrunk(Some(7), 7, Some(small), small));
        assert!(!still_shrunk(Some(8), 7, Some(small), small), "HWND reaproveitado");
        assert!(!still_shrunk(None, 7, Some(small), small), "fechou");
        assert!(!still_shrunk(Some(7), 7, Some((0, 0, 800, 600)), small), "a grade a mudou");
    }

    /// Nada destas três funções fecha cliente, e o laço não lê teclado nem
    /// mouse (só pergunta se a janela está no laço de mover).
    #[test]
    fn the_wave_two_window_tools_never_close_and_never_read_input() {
        let src = include_str!("grid_rules.rs").replace("
", "
");
        let start = src.find("// ── Manter nas vagas").expect("bloco");
        let code = &src[start..src.find("mod win_grid_account_rules_tests").expect("test module")];
        for banned in ["TerminateProcess", "WM_CLOSE", "kill", "GetAsyncKeyState", "GetKeyState", "SetWindowsHookEx", "SendInput"] {
            assert!(!code.contains(banned), "`{banned}` no bloco da onda 2");
        }
    }
}

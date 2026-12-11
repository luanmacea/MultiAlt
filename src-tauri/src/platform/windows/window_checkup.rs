// ── Checkup das janelas (página Window management) ──────────────────────────
//
// Ver docs/features/window-management.md. Pedido do dono (14/11/2026): muita
// gente pergunta por que as janelas ficam no tamanho errado ou uma em cima da
// outra. O checkup lê os monitores, as janelas do Roblox e as configurações da
// grade, diz o que está errado em palavras simples e monta um texto para o
// ticket no Discord.
//
// Regras deste arquivo:
// - **Só lê.** Nada aqui move, redimensiona, minimiza ou traz janela para a
//   frente (`checkup_never_moves_windows` confere). A correção que move janela
//   é o botão "Arrange now" da tela, que chama o `arrange_windows_grid` de
//   sempre.
// - A conta da grade é a mesma de `windowing.rs` (`best_fit_cell`,
//   `cell_that_fits`, `layout_slots`...): a prévia e o checkup não podem
//   prometer uma grade diferente da que o botão faz. A borda invisível da
//   moldura não é medida aqui (não há janela para medir na prévia), então os
//   números são aproximados em alguns pixels — as comparações têm folga.
// - **Privacidade do relatório:** o texto para o Discord não leva nome de conta,
//   id, título de janela (o app põe o nome da conta nele), caminho de pasta nem
//   IP. As janelas são "Window 1..N". O `label` de cada janela é só para a tela
//   do app (`checkup_report_never_names_an_account`).

/// Retângulo em pixels da tela (`x`, `y` do canto, largura e altura).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub struct CheckupRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl CheckupRect {
    pub fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        CheckupRect { x, y, w, h }
    }

    fn right(&self) -> i32 {
        self.x + self.w
    }

    fn bottom(&self) -> i32 {
        self.y + self.h
    }

    fn center(&self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }

    fn contains_point(&self, (px, py): (i32, i32)) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    fn intersection(&self, other: &CheckupRect) -> Option<CheckupRect> {
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        let r = self.right().min(other.right());
        let b = self.bottom().min(other.bottom());
        (r > x && b > y).then(|| CheckupRect::new(x, y, r - x, b - y))
    }

    /// A parte que aparece de uma janela com moldura: o Windows 10/11 põe uma
    /// borda invisível de ~7 px (mais em escala alta) dos lados e embaixo.
    fn visible_part(&self) -> CheckupRect {
        CheckupRect::new(
            self.x + INVISIBLE_FRAME_ALLOWANCE,
            self.y,
            (self.w - 2 * INVISIBLE_FRAME_ALLOWANCE).max(0),
            (self.h - INVISIBLE_FRAME_ALLOWANCE).max(0),
        )
    }

    fn inside(&self, outer: &CheckupRect) -> bool {
        self.x >= outer.x && self.y >= outer.y && self.right() <= outer.right() && self.bottom() <= outer.bottom()
    }

    fn as_tuple(&self) -> (i32, i32, i32, i32) {
        (self.x, self.y, self.w, self.h)
    }
}

/// Folga para a borda invisível da moldura (7 px a 100%, ~11 px a 150%).
const INVISIBLE_FRAME_ALLOWANCE: i32 = 12;

/// Duas janelas só "se sobrepõem" quando a parte visível se cruza mais que
/// isto nas duas direções: encostar ou passar 1 px não é problema de ninguém.
const OVERLAP_MIN: i32 = 24;

/// Janela "do tamanho da célula" com esta folga (moldura, arredondamento).
const CELL_SIZE_TOLERANCE: i32 = 32;

/// O menor retângulo de janela que o Roblox aceita sem a opção de células
/// menores: um 520x420 na configuração vira 816x638 (medido, ver
/// `grid_cell_size`). A área útil mínima é ~800x600.
const ROBLOX_MIN_WINDOW: (i32, i32) = (816, 638);
const ROBLOX_MIN_CLIENT: (u32, u32) = (800, 600);

/// Um monitor como o checkup o vê.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupMonitor {
    /// 1-based, da esquerda para a direita — o mesmo `index` que
    /// `General.GridMonitors` guarda (`list_monitors`).
    pub index: usize,
    /// O número que o Windows dá (Configurações › Tela). Só para a tela.
    pub display: Option<u32>,
    pub primary: bool,
    /// O monitor inteiro.
    pub bounds: CheckupRect,
    /// A área útil (sem a barra de tarefas) — é onde a grade põe janelas.
    pub work: CheckupRect,
    /// Escala do Windows em % (100, 125, 150...). 0 = não deu para ler.
    pub scale_percent: u32,
}

impl CheckupMonitor {
    /// O número que a tela mostra: o do Windows, ou a posição.
    pub fn label(&self) -> u32 {
        self.display.filter(|n| *n > 0).unwrap_or(self.index as u32)
    }

    fn grid_dto(&self) -> MonitorInfoDto {
        MonitorInfoDto {
            index: self.index,
            display: self.display,
            x: self.work.x,
            y: self.work.y,
            width: self.work.w,
            height: self.work.h,
            primary: self.primary,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckupWindowState {
    Normal,
    Minimized,
    Maximized,
    Fullscreen,
}

/// Uma janela do Roblox. `rect` de uma minimizada é onde ela volta ao
/// restaurar.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct CheckupWindow {
    /// "Window 1..N", em ordem de leitura (de cima para baixo, da esquerda
    /// para a direita).
    pub number: usize,
    pub rect: CheckupRect,
    pub state: CheckupWindowState,
    /// A conta tem janela própria (exceção de launch com tamanho ou tela
    /// cheia): a grade não a move nem a conta como ocupando célula.
    pub own_size: bool,
    /// Aberta pelo app (não pelo site).
    pub opened_by_app: bool,
    /// `index` do monitor onde está o centro dela.
    pub monitor: Option<usize>,
    /// Nome para a tela do app (conta ou título da janela). **Nunca** entra no
    /// relatório.
    pub label: Option<String>,
}

/// As configurações que mexem nas janelas, lidas do INI na hora do checkup.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupSettings {
    /// `General.GridMonitors` como gravado (vazio = todos).
    pub grid_monitors: Vec<usize>,
    pub gap: i32,
    pub auto_arrange: bool,
    pub allow_small: bool,
    pub borderless: bool,
    /// `General.GridAlign`: com `Start` a sobra fica à direita e embaixo de
    /// propósito — margens diferentes nos lados não são problema.
    pub grid_align: GridAlign,
    /// `General.GridAutoFit` ligado (grátis nas duas edições, `grid_window_style`).
    pub best_size_active: bool,
    /// Tamanho global (`OverrideClientWindowSize`), área útil.
    pub window_size: Option<(u32, u32)>,
    /// O que a janela tem a mais que a área útil (retângulo − área cliente:
    /// barra de título e borda, a invisível junto), medido numa janela do
    /// Roblox aberta (`checkup_window_decoration`). A grade põe a janela
    /// **inteira** na célula com a área útil de `window_size`, então a célula
    /// planejada é `window_size` mais isto. `(0, 0)` sem janela para medir.
    pub window_decoration: (i32, i32),
    pub start_minimized: bool,
    /// `Watcher.SaveWindowPositions`.
    pub remember_positions: bool,
    /// `Watcher.Enabled`: sem ele, lembrar a posição não grava nada.
    pub watcher_on: bool,
    /// Contas com exceção de launch que dá janela própria.
    pub accounts_with_own_window: usize,
}

impl CheckupSettings {
    fn small_cells(&self) -> bool {
        self.allow_small || self.best_size_active
    }
}

/// Versão, edição e Windows, para o relatório.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupApp {
    pub version: String,
    pub edition: String,
    pub pro_active: bool,
    pub os: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GridPlanSource {
    /// "Best size for each monitor" (PRO).
    BestSize,
    /// O tamanho global configurado.
    WindowSize,
    /// O tamanho mais comum das janelas abertas.
    OpenWindows,
    /// Nada configurado nem aberto: o menor tamanho do Roblox.
    RobloxMinimum,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct CheckupSize {
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedCell {
    pub monitor: usize,
    pub rect: CheckupRect,
}

/// A grade que o botão "Arrange in grid" faria com as configurações de agora.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridPlan {
    /// Os monitores que a grade usa de fato (índices), na ordem.
    pub monitors: Vec<usize>,
    /// Quantas janelas a conta considerou.
    pub count: usize,
    pub cell: CheckupSize,
    pub source: GridPlanSource,
    /// Todas as células que cabem (até `MAX_GRID_SLOTS`), em ordem.
    pub slots: Vec<PlannedCell>,
    /// As `count` janelas não cabiam no tamanho pedido: a célula encolheu.
    pub shrunk: bool,
    /// O tamanho pedido é menor que o mínimo do Roblox e as células menores
    /// estão desligadas: o Roblox aumenta a janela.
    pub grown_to_minimum: bool,
    /// Todas as `count` janelas têm célula.
    pub fits: bool,
}

/// Os monitores que a grade usa: os gravados que existem, ou todos.
fn checkup_selected(monitors: &[CheckupMonitor], saved: &[usize]) -> Vec<CheckupMonitor> {
    let dtos: Vec<MonitorInfoDto> = monitors.iter().map(CheckupMonitor::grid_dto).collect();
    let picked = selected_monitors(&dtos, saved);
    monitors
        .iter()
        .filter(|m| picked.iter().any(|p| p.index == m.index))
        .cloned()
        .collect()
}

/// O monitor de um retângulo: o que tem o centro dele, senão o que ele mais
/// cobre.
fn monitor_of(rect: &CheckupRect, monitors: &[CheckupMonitor]) -> Option<usize> {
    if let Some(m) = monitors.iter().find(|m| m.bounds.contains_point(rect.center())) {
        return Some(m.index);
    }
    monitors
        .iter()
        .filter_map(|m| m.bounds.intersection(rect).map(|i| (m.index, i.w as i64 * i.h as i64)))
        .max_by_key(|(_, area)| *area)
        .map(|(index, _)| index)
}

fn as_robloxwin(rect: &CheckupRect) -> RobloxWin {
    RobloxWin { hwnd: 0, pid: 0, x: rect.x, y: rect.y, w: rect.w, h: rect.h }
}

/// A grade para `count` janelas, com a mesma conta do botão "Arrange in grid".
/// `open`: as janelas da grade abertas agora (o tamanho mais comum delas é a
/// célula quando não há tamanho configurado). `blockers`: janelas de contas
/// com tamanho próprio, que a grade contorna.
pub fn plan_grid(
    monitors: &[CheckupMonitor],
    settings: &CheckupSettings,
    count: usize,
    open: &[CheckupRect],
    blockers: &[CheckupRect],
) -> GridPlan {
    let selected = checkup_selected(monitors, &settings.grid_monitors);
    let dtos: Vec<MonitorInfoDto> = selected.iter().map(CheckupMonitor::grid_dto).collect();
    let gap = GridGap { align: settings.grid_align, ..GridGap::from(settings.gap.clamp(0, 200)) };
    let blockers: Vec<(i32, i32, i32, i32)> = blockers.iter().map(CheckupRect::as_tuple).collect();
    let wanted = count.max(1);
    let small = settings.small_cells();

    let best = if settings.best_size_active {
        best_fit_cell(&dtos, gap, wanted, &blockers)
    } else {
        None
    };
    let (requested, source) = match (best, settings.window_size) {
        (Some(cell), _) => (cell, GridPlanSource::BestSize),
        // O tamanho global é da área útil; a janela que a grade põe na célula
        // tem a barra de título e a borda por fora (`outer_size_for_target`).
        // Relato do dono (14/11/2026): com 520x420 a célula planejada era
        // 520x420 e as quatro janelas certas (534x458 com a moldura) saíam
        // "maiores que a célula" — e o Arrange now não tinha como limpar.
        (None, Some((w, h))) => {
            let (dw, dh) = settings.window_decoration;
            ((w as i32 + dw.max(0), h as i32 + dh.max(0)), GridPlanSource::WindowSize)
        }
        (None, None) if !open.is_empty() => {
            let wins: Vec<RobloxWin> = open.iter().map(as_robloxwin).collect();
            (most_common_size(&wins), GridPlanSource::OpenWindows)
        }
        (None, None) => (ROBLOX_MIN_WINDOW, GridPlanSource::RobloxMinimum),
    };
    // O mínimo do Roblox só vale para um tamanho pedido: o das janelas abertas
    // o Roblox já aceitou (a grade pode tê-las encolhido antes).
    let (cell, grown) = match source {
        GridPlanSource::BestSize | GridPlanSource::OpenWindows => (requested, false),
        GridPlanSource::WindowSize | GridPlanSource::RobloxMinimum => {
            let actual = if small {
                requested
            } else {
                (requested.0.max(ROBLOX_MIN_WINDOW.0), requested.1.max(ROBLOX_MIN_WINDOW.1))
            };
            let cell = grid_cell_size(requested, actual, small);
            (cell, cell != requested && !small)
        }
    };
    let (cell, shrunk) = match cell_that_fits(&dtos, cell, gap, wanted, &blockers) {
        Some(fit) if fit != cell => (fit, true),
        _ => (cell, false),
    };
    let slots: Vec<PlannedCell> = layout_slots(&dtos, cell, gap, &blockers)
        .into_iter()
        .map(|s| {
            let rect = CheckupRect::new(s.x, s.y, cell.0, cell.1);
            PlannedCell { monitor: monitor_of(&rect, monitors).unwrap_or(0), rect }
        })
        .collect();
    GridPlan {
        monitors: selected.iter().map(|m| m.index).collect(),
        count,
        cell: CheckupSize { w: cell.0, h: cell.1 },
        source,
        fits: slots.len() >= count,
        slots,
        shrunk,
        grown_to_minimum: grown,
    }
}

/// Uma janela crua, antes de ganhar número e monitor.
#[derive(Debug, Clone)]
pub struct CheckupRawWindow {
    pub pid: u32,
    pub rect: CheckupRect,
    pub state: CheckupWindowState,
    pub own_size: bool,
    pub opened_by_app: bool,
    pub label: Option<String>,
}

/// Numera as janelas em ordem de leitura e acha o monitor de cada uma.
pub fn number_windows(raw: Vec<CheckupRawWindow>, monitors: &[CheckupMonitor]) -> Vec<CheckupWindow> {
    let mut raw = raw;
    raw.sort_by_key(|w| (w.rect.y, w.rect.x, w.pid));
    raw.into_iter()
        .enumerate()
        .map(|(i, w)| CheckupWindow {
            number: i + 1,
            monitor: monitor_of(&w.rect, monitors),
            rect: w.rect,
            state: w.state,
            own_size: w.own_size,
            opened_by_app: w.opened_by_app,
            label: w.label,
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckupSeverity {
    Problem,
    Warning,
    Info,
    Ok,
}

/// Uma correção que a tela pode aplicar com um clique. Só `ArrangeNow` mexe em
/// janela, e só quando a pessoa clica.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CheckupFix {
    ArrangeNow,
    /// Grava `General.GridMonitors` com estes índices.
    SelectMonitors { monitors: Vec<usize> },
    /// Apaga a escolha: a grade usa todos os monitores.
    SelectAllMonitors,
    EnableSmallCells,
    EnableAutoArrange,
    /// PRO: na build grátis a tela leva ao upgrade.
    EnableBestSize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckupFinding {
    /// Chave estável (a tela traduz; o relatório usa em inglês).
    pub code: &'static str,
    pub severity: CheckupSeverity,
    /// Números das janelas envolvidas.
    pub windows: Vec<usize>,
    /// Números dos monitores (o do Windows) envolvidos.
    pub monitors: Vec<u32>,
    /// Um número para a frase (quantas, pares...).
    pub count: usize,
    /// Um tamanho para a frase (célula, tamanho pedido).
    pub size: Option<CheckupSize>,
    pub fixes: Vec<CheckupFix>,
}

impl CheckupFinding {
    fn new(code: &'static str, severity: CheckupSeverity) -> Self {
        CheckupFinding { code, severity, windows: Vec::new(), monitors: Vec::new(), count: 0, size: None, fixes: Vec::new() }
    }
    fn windows(mut self, windows: Vec<usize>) -> Self {
        self.count = self.count.max(windows.len());
        self.windows = windows;
        self
    }
    fn monitors(mut self, monitors: Vec<u32>) -> Self {
        self.monitors = monitors;
        self
    }
    fn count(mut self, count: usize) -> Self {
        self.count = count;
        self
    }
    fn size(mut self, w: i32, h: i32) -> Self {
        self.size = Some(CheckupSize { w, h });
        self
    }
    fn fix(mut self, fix: CheckupFix) -> Self {
        if !self.fixes.contains(&fix) {
            self.fixes.push(fix);
        }
        self
    }
}

/// Os pares de janelas visíveis que se cobrem, com a área cruzada.
pub fn overlapping_pairs(windows: &[CheckupWindow]) -> Vec<(usize, usize, CheckupRect)> {
    let visible: Vec<&CheckupWindow> = windows.iter().filter(|w| w.state == CheckupWindowState::Normal).collect();
    let mut pairs = Vec::new();
    for (i, a) in visible.iter().enumerate() {
        for b in visible.iter().skip(i + 1) {
            if let Some(cross) = a.rect.visible_part().intersection(&b.rect.visible_part()) {
                if cross.w > OVERLAP_MIN && cross.h > OVERLAP_MIN {
                    pairs.push((a.number.min(b.number), a.number.max(b.number), cross));
                }
            }
        }
    }
    pairs
}

fn sorted_unique(mut list: Vec<usize>) -> Vec<usize> {
    list.sort_unstable();
    list.dedup();
    list
}

fn labels_of(monitors: &[CheckupMonitor], indices: &[usize]) -> Vec<u32> {
    let mut labels: Vec<u32> = indices
        .iter()
        .filter_map(|i| monitors.iter().find(|m| m.index == *i).map(CheckupMonitor::label))
        .collect();
    labels.sort_unstable();
    labels.dedup();
    labels
}

/// Os achados, do mais grave ao mais leve. Função pura: as tabelas de monitor
/// e janela chegam prontas (os testes as montam à mão).
pub fn diagnose(
    monitors: &[CheckupMonitor],
    windows: &[CheckupWindow],
    settings: &CheckupSettings,
    plan: &GridPlan,
) -> Vec<CheckupFinding> {
    use CheckupSeverity::*;
    let mut out: Vec<CheckupFinding> = Vec::new();
    if monitors.is_empty() {
        out.push(CheckupFinding::new("no_monitors", Problem));
        return out;
    }
    let selected = checkup_selected(monitors, &settings.grid_monitors);
    let all_selected = selected.len() == monitors.len();
    let small = settings.small_cells();

    // A escolha gravada aponta para monitor que não existe mais.
    let missing: Vec<usize> = settings
        .grid_monitors
        .iter()
        .copied()
        .filter(|i| !monitors.iter().any(|m| m.index == *i))
        .collect();
    if !missing.is_empty() {
        let none_left = settings.grid_monitors.iter().all(|i| missing.contains(i));
        out.push(
            CheckupFinding::new("saved_monitor_missing", Info)
                .count(missing.len())
                .fix(if none_left { CheckupFix::SelectAllMonitors } else { CheckupFix::SelectMonitors { monitors: selected.iter().map(|m| m.index).collect() } }),
        );
    }

    // Escalas diferentes entre os monitores da grade.
    let scales: Vec<u32> = sorted_unique(selected.iter().map(|m| m.scale_percent as usize).filter(|s| *s > 0).collect())
        .into_iter()
        .map(|s| s as u32)
        .collect();
    if scales.len() > 1 {
        let group = |scale: u32| -> Vec<&CheckupMonitor> { selected.iter().filter(|m| m.scale_percent == scale).collect() };
        let primary_scale = selected.iter().find(|m| m.primary).map(|m| m.scale_percent);
        let keep = scales
            .iter()
            .copied()
            .max_by_key(|s| (group(*s).len(), Some(*s) == primary_scale))
            .unwrap_or(scales[0]);
        out.push(
            CheckupFinding::new("scale_mismatch", Warning)
                .monitors(labels_of(monitors, &selected.iter().map(|m| m.index).collect::<Vec<_>>()))
                .count(scales.len())
                .fix(CheckupFix::SelectMonitors { monitors: group(keep).iter().map(|m| m.index).collect() }),
        );
    }

    // Tamanho global menor que o mínimo do Roblox sem células menores.
    if let Some((w, h)) = settings.window_size {
        if !small && !settings.best_size_active && (w < ROBLOX_MIN_CLIENT.0 || h < ROBLOX_MIN_CLIENT.1) {
            out.push(
                CheckupFinding::new("size_below_roblox_minimum", Warning)
                    .size(w as i32, h as i32)
                    .fix(CheckupFix::EnableSmallCells),
            );
        }
    }

    if windows.is_empty() {
        out.push(CheckupFinding::new("no_windows", Info));
        finish(&mut out, settings);
        return out;
    }

    let grid: Vec<&CheckupWindow> = windows.iter().filter(|w| !w.own_size).collect();

    // Toda correção oferecida tem de limpar o achado dela, com o Arrange now
    // depois (pedido do dono, 14/11/2026: um botão que não resolve deixa o
    // achado voltar igual no próximo checkup — `every_fix_the_checkup_offers_clears_its_finding`).
    // Célula abaixo do mínimo do Roblox sem as células menores: arrumar não
    // resolve, o Roblox cresce as janelas de volta por cima das vizinhas.
    let grows_back = !plan.slots.is_empty()
        && !small
        && (plan.cell.w < ROBLOX_MIN_WINDOW.0 || plan.cell.h < ROBLOX_MIN_WINDOW.1);
    let arrange_clears = plan.fits && !grows_back;
    // As correções de configuração que, com o Arrange now depois, dão uma
    // grade em que todas cabem (`fits`) e, com `no_growth`, sem o Roblox
    // crescer as janelas de volta.
    let open: Vec<CheckupRect> = grid.iter().map(|w| w.rect).collect();
    let blockers: Vec<CheckupRect> = windows.iter().filter(|w| w.own_size).map(|w| w.rect).collect();
    let setting_fixes = |no_growth: bool| -> Vec<CheckupFix> {
        let mut candidates: Vec<(CheckupFix, CheckupSettings)> = Vec::new();
        if !settings.allow_small && !settings.best_size_active {
            candidates.push((CheckupFix::EnableSmallCells, CheckupSettings { allow_small: true, ..settings.clone() }));
        }
        if !all_selected {
            candidates.push((CheckupFix::SelectAllMonitors, CheckupSettings { grid_monitors: Vec::new(), ..settings.clone() }));
        }
        if !settings.best_size_active {
            candidates.push((
                CheckupFix::EnableBestSize,
                CheckupSettings { best_size_active: true, ..settings.clone() },
            ));
        }
        candidates
            .into_iter()
            .filter(|(_, s)| {
                let p = plan_grid(monitors, s, grid.len(), &open, &blockers);
                let grows = !s.small_cells() && (p.cell.w < ROBLOX_MIN_WINDOW.0 || p.cell.h < ROBLOX_MIN_WINDOW.1);
                p.fits && !(no_growth && grows)
            })
            .map(|(fix, _)| fix)
            .collect()
    };

    // Janelas uma em cima da outra.
    let pairs = overlapping_pairs(windows);
    if !pairs.is_empty() {
        let involved = sorted_unique(pairs.iter().flat_map(|(a, b, _)| [*a, *b]).collect());
        let mut f = CheckupFinding::new("overlap", Problem).windows(involved).count(pairs.len());
        if arrange_clears {
            f = f.fix(CheckupFix::ArrangeNow);
            if !settings.auto_arrange {
                f = f.fix(CheckupFix::EnableAutoArrange);
            }
        } else {
            for fix in setting_fixes(true) {
                f = f.fix(fix);
            }
        }
        out.push(f);
    }

    // A grade não tem célula para todas. As células menores não entram: a
    // conta de caber já usa o piso de 200x200.
    if !plan.fits && !grid.is_empty() {
        let mut f = CheckupFinding::new("grid_too_small", Problem).count(grid.len());
        for fix in setting_fixes(false).into_iter().filter(|x| *x != CheckupFix::EnableSmallCells) {
            f = f.fix(fix);
        }
        out.push(f);
    }

    // Fora da área útil (atrás da barra de tarefas, entre dois monitores ou
    // fora da tela).
    let outside: Vec<usize> = windows
        .iter()
        .filter(|w| w.state == CheckupWindowState::Normal)
        .filter(|w| {
            let visible = w.rect.visible_part();
            !monitors.iter().any(|m| visible.inside(&m.work))
        })
        .map(|w| w.number)
        .collect();
    if !outside.is_empty() {
        out.push(CheckupFinding::new("outside_work_area", Warning).windows(outside).fix(CheckupFix::ArrangeNow));
    }

    // Janela da grade num monitor que não está marcado.
    if !all_selected {
        let away: Vec<&CheckupWindow> = grid
            .iter()
            .copied()
            .filter(|w| w.state != CheckupWindowState::Minimized)
            .filter(|w| w.monitor.is_some_and(|m| !selected.iter().any(|s| s.index == m)))
            .collect();
        if !away.is_empty() {
            let away_monitors = sorted_unique(away.iter().filter_map(|w| w.monitor).collect());
            let mut next: Vec<usize> = selected.iter().map(|m| m.index).collect();
            next.extend(away_monitors.iter().copied());
            out.push(
                CheckupFinding::new("on_unselected_monitor", Warning)
                    .windows(away.iter().map(|w| w.number).collect())
                    .monitors(labels_of(monitors, &away_monitors))
                    .fix(CheckupFix::SelectMonitors { monitors: sorted_unique(next) })
                    .fix(CheckupFix::ArrangeNow),
            );
        }
    }

    // Maximizada cobre as outras; tela cheia o app não desfaz sozinho.
    let maximized: Vec<usize> = grid.iter().filter(|w| w.state == CheckupWindowState::Maximized).map(|w| w.number).collect();
    if !maximized.is_empty() {
        out.push(CheckupFinding::new("maximized", Warning).windows(maximized).fix(CheckupFix::ArrangeNow));
    }
    let fullscreen: Vec<usize> = grid.iter().filter(|w| w.state == CheckupWindowState::Fullscreen).map(|w| w.number).collect();
    if !fullscreen.is_empty() {
        out.push(CheckupFinding::new("fullscreen", Warning).windows(fullscreen));
    }

    // Maior ou menor que a célula planejada.
    let cell = plan.cell;
    if !plan.slots.is_empty() {
        let normal = grid.iter().filter(|w| w.state == CheckupWindowState::Normal);
        let larger: Vec<usize> = normal
            .clone()
            .filter(|w| w.rect.w > cell.w + CELL_SIZE_TOLERANCE || w.rect.h > cell.h + CELL_SIZE_TOLERANCE)
            .map(|w| w.number)
            .collect();
        let smaller: Vec<usize> = normal
            .filter(|w| w.rect.w < cell.w - CELL_SIZE_TOLERANCE || w.rect.h < cell.h - CELL_SIZE_TOLERANCE)
            .filter(|w| !larger.contains(&w.number))
            .map(|w| w.number)
            .collect();
        if !larger.is_empty() {
            // Célula menor que o mínimo do Roblox: sem células menores, ele
            // aumenta a janela de volta.
            // Aí o Arrange now sozinho não resolve (o Roblox cresce a janela
            // de novo): só as células menores, e o arrange depois delas.
            let f = CheckupFinding::new("larger_than_cell", Warning).windows(larger).size(cell.w, cell.h);
            out.push(if grows_back {
                f.fix(CheckupFix::EnableSmallCells)
            } else {
                f.fix(CheckupFix::ArrangeNow)
            });
        }
        if !smaller.is_empty() {
            out.push(
                CheckupFinding::new("smaller_than_cell", Info)
                    .windows(smaller)
                    .size(cell.w, cell.h)
                    .fix(CheckupFix::ArrangeNow),
            );
        }
    }

    if plan.shrunk && plan.fits {
        out.push(CheckupFinding::new("cell_shrunk_to_fit", Info).count(plan.count).size(cell.w, cell.h));
    }

    let minimized = windows.iter().filter(|w| w.state == CheckupWindowState::Minimized).count();
    if minimized > 0 {
        out.push(CheckupFinding::new("minimized", Info).count(minimized));
    }
    let own: Vec<usize> = windows.iter().filter(|w| w.own_size).map(|w| w.number).collect();
    if !own.is_empty() {
        out.push(CheckupFinding::new("own_size_windows", Info).windows(own));
    }
    if !settings.auto_arrange && grid.len() >= 2 {
        out.push(CheckupFinding::new("auto_arrange_off", Info).fix(CheckupFix::EnableAutoArrange));
    }

    finish(&mut out, settings);
    out
}

/// Achados que não dependem das janelas, a ordem final e o "tudo certo".
fn finish(out: &mut Vec<CheckupFinding>, settings: &CheckupSettings) {
    use CheckupSeverity::*;
    if settings.remember_positions && !settings.watcher_on {
        out.push(CheckupFinding::new("remember_positions_needs_watcher", Info));
    }
    if !out.iter().any(|f| matches!(f.severity, Problem | Warning)) {
        out.push(CheckupFinding::new("all_good", Ok));
    }
    out.sort_by_key(|f| f.severity);
}

fn on_off(value: bool) -> &'static str {
    if value {
        "on"
    } else {
        "off"
    }
}

fn state_label(state: CheckupWindowState) -> &'static str {
    match state {
        CheckupWindowState::Normal => "normal",
        CheckupWindowState::Minimized => "minimized",
        CheckupWindowState::Maximized => "maximized",
        CheckupWindowState::Fullscreen => "fullscreen",
    }
}

fn monitor_label(monitors: &[CheckupMonitor], index: Option<usize>) -> String {
    index
        .and_then(|i| monitors.iter().find(|m| m.index == i))
        .map(|m| format!("M{}", m.label()))
        .unwrap_or_else(|| "off-screen".to_string())
}

fn joined(list: &[usize], prefix: &str) -> String {
    list.iter().map(|n| format!("{prefix}{n}")).collect::<Vec<_>>().join(", ")
}

/// Pares de sobreposição listados no relatório; o resto vira "and N more"
/// (uma grade empilhada daria dezenas e estouraria a mensagem do Discord).
const MAX_REPORTED_OVERLAPS: usize = 8;

/// O texto para o ticket no Discord: Markdown curto (cabe nos 2000 caracteres
/// com uma dúzia de janelas), em inglês, sem nada que identifique a pessoa.
pub fn checkup_report(
    app: &CheckupApp,
    monitors: &[CheckupMonitor],
    windows: &[CheckupWindow],
    settings: &CheckupSettings,
    plan: &GridPlan,
    findings: &[CheckupFinding],
) -> String {
    let mut s = String::new();
    let edition = if app.pro_active { format!("{} · PRO active", app.edition) } else { app.edition.clone() };
    s.push_str("**MultiAlt window checkup**\n");
    s.push_str(&format!("App {} ({}) · {}\n", app.version, edition, app.os));

    s.push_str(&format!("\n**Monitors** ({})\n", monitors.len()));
    for m in monitors {
        let in_grid = plan.monitors.contains(&m.index);
        let scale = if m.scale_percent > 0 { format!("{}%", m.scale_percent) } else { "?%".to_string() };
        s.push_str(&format!(
            "- M{}{}: {}x{} at {},{} · work {}x{} · scale {} · grid {}\n",
            m.label(),
            if m.primary { " (main)" } else { "" },
            m.bounds.w,
            m.bounds.h,
            m.bounds.x,
            m.bounds.y,
            m.work.w,
            m.work.h,
            scale,
            if in_grid { "yes" } else { "no" },
        ));
    }

    let saved = if settings.grid_monitors.is_empty() {
        "all".to_string()
    } else {
        settings.grid_monitors.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",")
    };
    let size = settings.window_size.map(|(w, h)| format!("{w}x{h}")).unwrap_or_else(|| "off".to_string());
    let best = on_off(settings.best_size_active);
    s.push_str("\n**Settings**\n");
    s.push_str(&format!(
        "Grid monitors (saved index): {saved} · gap {} · starts {} · arrange on launch {} · smaller cells {} · borderless {} · best size {best}\n",
        settings.gap,
        match settings.grid_align {
            GridAlign::Start => "top-left",
            GridAlign::Center => "centered",
        },
        on_off(settings.auto_arrange),
        on_off(settings.allow_small),
        on_off(settings.borderless),
    ));
    s.push_str(&format!(
        "Window size {size} · start minimized {} · remember positions {} (watcher {}) · accounts with own window {}\n",
        on_off(settings.start_minimized),
        on_off(settings.remember_positions),
        on_off(settings.watcher_on),
        settings.accounts_with_own_window,
    ));
    let source = match plan.source {
        GridPlanSource::BestSize => "best size",
        GridPlanSource::WindowSize => "window size",
        GridPlanSource::OpenWindows => "open windows",
        GridPlanSource::RobloxMinimum => "Roblox minimum",
    };
    s.push_str(&format!(
        "Planned cell {}x{} ({source}{}{}) · {} cells for {} windows\n",
        plan.cell.w,
        plan.cell.h,
        if plan.shrunk { ", shrunk to fit" } else { "" },
        if plan.grown_to_minimum { ", grown to Roblox minimum" } else { "" },
        plan.slots.len(),
        plan.count,
    ));

    s.push_str(&format!("\n**Roblox windows** ({})\n", windows.len()));
    for w in windows {
        let mut tags: Vec<&str> = Vec::new();
        if w.own_size {
            tags.push("own size");
        }
        if !w.opened_by_app {
            tags.push("not opened by app");
        }
        let tags = if tags.is_empty() { String::new() } else { format!(" · {}", tags.join(", ")) };
        s.push_str(&format!(
            "- Window {}: {}x{} at {},{} · {} · {}{}\n",
            w.number,
            w.rect.w,
            w.rect.h,
            w.rect.x,
            w.rect.y,
            monitor_label(monitors, w.monitor),
            state_label(w.state),
            tags,
        ));
    }
    let pairs = overlapping_pairs(windows);
    if !pairs.is_empty() {
        let mut list = pairs
            .iter()
            .take(MAX_REPORTED_OVERLAPS)
            .map(|(a, b, r)| format!("W{a}+W{b} ({}x{})", r.w, r.h))
            .collect::<Vec<_>>()
            .join(", ");
        if pairs.len() > MAX_REPORTED_OVERLAPS {
            list.push_str(&format!(" and {} more", pairs.len() - MAX_REPORTED_OVERLAPS));
        }
        s.push_str(&format!("Overlaps: {list}\n"));
    }

    s.push_str("\n**Findings**\n");
    for f in findings {
        let level = match f.severity {
            CheckupSeverity::Problem => "PROBLEM",
            CheckupSeverity::Warning => "warning",
            CheckupSeverity::Info => "info",
            CheckupSeverity::Ok => "ok",
        };
        let mut detail: Vec<String> = Vec::new();
        if !f.windows.is_empty() {
            detail.push(joined(&f.windows, "W"));
        }
        if !f.monitors.is_empty() {
            detail.push(f.monitors.iter().map(|m| format!("M{m}")).collect::<Vec<_>>().join(", "));
        }
        if let Some(size) = f.size {
            detail.push(format!("{}x{}", size.w, size.h));
        }
        let detail = if detail.is_empty() { String::new() } else { format!(" ({})", detail.join(" · ")) };
        s.push_str(&format!("- [{level}] {}{detail}\n", f.code));
    }
    s
}

// ── leitura do Windows (só leitura) ─────────────────────────────────────────

struct CheckupMonitorCollect {
    list: Vec<CheckupMonitor>,
}

unsafe extern "system" fn checkup_monitor_cb(hmon: HMONITOR, _hdc: HDC, _rc: *mut RECT, lparam: isize) -> i32 {
    use windows_sys::Win32::Graphics::Gdi::MONITORINFOEXW;
    use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    let data = &mut *(lparam as *mut CheckupMonitorCollect);
    let mut mi: MONITORINFOEXW = std::mem::zeroed();
    mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(hmon, &mut mi as *mut MONITORINFOEXW as *mut MONITORINFO) == 0 {
        return 1;
    }
    let len = mi.szDevice.iter().position(|&c| c == 0).unwrap_or(mi.szDevice.len());
    let device = String::from_utf16_lossy(&mi.szDevice[..len]);
    let (mut dpi_x, mut dpi_y) = (0u32, 0u32);
    let scale_percent = if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) == 0 && dpi_x > 0 {
        (dpi_x * 100 + 48) / 96
    } else {
        0
    };
    let r = mi.monitorInfo.rcMonitor;
    let w = mi.monitorInfo.rcWork;
    data.list.push(CheckupMonitor {
        index: 0,
        display: display_number(&device),
        primary: (mi.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0,
        bounds: CheckupRect::new(r.left, r.top, r.right - r.left, r.bottom - r.top),
        work: CheckupRect::new(w.left, w.top, w.right - w.left, w.bottom - w.top),
        scale_percent,
    });
    1
}

/// Os monitores com o monitor inteiro, a área útil e a escala, na mesma ordem
/// (e com o mesmo `index`) de `list_monitors`.
pub fn checkup_monitors() -> Vec<CheckupMonitor> {
    let mut data = CheckupMonitorCollect { list: Vec::new() };
    unsafe {
        EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(checkup_monitor_cb), &mut data as *mut _ as isize);
    }
    data.list.sort_by_key(|m| (m.work.x, m.work.y));
    for (i, m) in data.list.iter_mut().enumerate() {
        m.index = i + 1;
    }
    data.list
}

/// Os monitores como a grade os usa: com "cobrir a barra de tarefas"
/// (`General.GridCoverTaskbar`, lote RAM+ onda 2) a área útil passa a ser o
/// monitor inteiro, para a prévia e o checkup verem a mesma grade do botão.
pub fn checkup_grid_monitors(mut monitors: Vec<CheckupMonitor>, cover_taskbar: bool) -> Vec<CheckupMonitor> {
    if cover_taskbar {
        for m in monitors.iter_mut() {
            m.work = m.bounds;
        }
    }
    monitors
}

/// As janelas do Roblox (visíveis e minimizadas). `own_size_pids`: contas com
/// janela própria. `label_of`: o nome da conta do PID, para a tela do app.
pub fn checkup_windows(
    own_size_pids: &std::collections::HashSet<u32>,
    label_of: impl Fn(u32) -> Option<String>,
) -> Vec<CheckupRawWindow> {
    let launched = launched_client_pids();
    let mut out: Vec<CheckupRawWindow> = Vec::new();
    let mut push = |w: &RobloxWin, state: CheckupWindowState| {
        let title = get_window_title(w.hwnd as HWND);
        let label = label_of(w.pid).or_else(|| (!title.trim().is_empty()).then(|| title.trim().to_string()));
        out.push(CheckupRawWindow {
            pid: w.pid,
            rect: CheckupRect::new(w.x, w.y, w.w, w.h),
            state,
            own_size: own_size_pids.contains(&w.pid),
            opened_by_app: launched.contains(&w.pid),
            label,
        });
    };
    for w in list_roblox_windows() {
        let state = match window_mode_of(w.hwnd as HWND) {
            Some(WindowMode::Maximized) => CheckupWindowState::Maximized,
            Some(WindowMode::Fullscreen) => CheckupWindowState::Fullscreen,
            _ => CheckupWindowState::Normal,
        };
        push(&w, state);
    }
    for w in list_minimized_roblox_windows() {
        push(&w, CheckupWindowState::Minimized);
    }
    out
}

/// Retângulo − área cliente de uma janela do Roblox em estado normal (de
/// preferência uma que o app abriu, que é a que a grade dimensiona pelo
/// tamanho global). `(0, 0)` quando o tamanho global já mede a janela inteira
/// (`SizeSemantics::Outer`) ou não há janela para medir. Só lê.
pub fn checkup_window_decoration() -> (i32, i32) {
    if learned_size_semantics() == SizeSemantics::Outer {
        return (0, 0);
    }
    let launched = launched_client_pids();
    let mut wins = list_roblox_windows();
    wins.sort_by_key(|w| !launched.contains(&w.pid));
    wins.into_iter()
        .filter(|w| matches!(window_mode_of(w.hwnd as HWND), Some(WindowMode::Normal) | None))
        .find_map(|w| {
            let (cw, ch) = client_area_size(w.hwnd as HWND)?;
            (cw > 0 && ch > 0).then(|| ((w.w - cw).clamp(0, 200), (w.h - ch).clamp(0, 200)))
        })
        .unwrap_or((0, 0))
}

#[cfg(test)]
mod window_checkup_tests {
    use super::*;

    fn mon(index: usize, x: i32, y: i32, w: i32, h: i32, scale: u32) -> CheckupMonitor {
        CheckupMonitor {
            index,
            display: Some(index as u32),
            primary: index == 1,
            bounds: CheckupRect::new(x, y, w, h),
            // Barra de tarefas de 48 px embaixo.
            work: CheckupRect::new(x, y, w, h - 48),
            scale_percent: scale,
        }
    }

    #[test]
    fn covering_the_taskbar_makes_the_grid_use_the_whole_monitor() {
        let monitors = vec![mon(1, 0, 0, 1920, 1080, 100), mon(2, 1920, 0, 2560, 1440, 100)];
        let same = checkup_grid_monitors(monitors.clone(), false);
        assert_eq!(same, monitors);
        let covered = checkup_grid_monitors(monitors, true);
        assert!(covered.iter().all(|m| m.work == m.bounds));
        assert_eq!(covered[1].work, CheckupRect::new(1920, 0, 2560, 1440));
        // A ordem e o índice não mudam.
        assert_eq!(covered.iter().map(|m| m.index).collect::<Vec<_>>(), vec![1, 2]);
    }

    fn win(n: usize, x: i32, y: i32, w: i32, h: i32) -> CheckupRawWindow {
        CheckupRawWindow {
            pid: 1000 + n as u32,
            rect: CheckupRect::new(x, y, w, h),
            state: CheckupWindowState::Normal,
            own_size: false,
            opened_by_app: true,
            label: None,
        }
    }

    fn settings() -> CheckupSettings {
        CheckupSettings { gap: 20, auto_arrange: true, ..Default::default() }
    }

    fn run(
        monitors: &[CheckupMonitor],
        raw: Vec<CheckupRawWindow>,
        settings: &CheckupSettings,
    ) -> (Vec<CheckupWindow>, GridPlan, Vec<CheckupFinding>) {
        let windows = number_windows(raw, monitors);
        let open: Vec<CheckupRect> = windows.iter().filter(|w| !w.own_size).map(|w| w.rect).collect();
        let blockers: Vec<CheckupRect> = windows.iter().filter(|w| w.own_size).map(|w| w.rect).collect();
        let plan = plan_grid(monitors, settings, open.len(), &open, &blockers);
        let findings = diagnose(monitors, &windows, settings, &plan);
        (windows, plan, findings)
    }

    fn codes(findings: &[CheckupFinding]) -> Vec<&'static str> {
        findings.iter().map(|f| f.code).collect()
    }

    fn find<'a>(findings: &'a [CheckupFinding], code: &str) -> &'a CheckupFinding {
        findings.iter().find(|f| f.code == code).unwrap_or_else(|| panic!("no {code} in {:?}", codes(findings)))
    }

    #[test]
    fn two_windows_on_top_of_each_other_are_an_overlap_with_arrange_as_the_fix() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let (_, _, findings) = run(&monitors, vec![win(1, 100, 100, 816, 638), win(2, 300, 200, 816, 638)], &settings());
        let f = find(&findings, "overlap");
        assert_eq!(f.severity, CheckupSeverity::Problem);
        assert_eq!(f.windows, vec![1, 2]);
        assert_eq!(f.fixes, vec![CheckupFix::ArrangeNow]);
        assert_eq!(findings[0].code, "overlap", "the worst finding comes first");
    }

    #[test]
    fn windows_touching_only_by_the_invisible_frame_do_not_overlap() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        // A grade encosta as partes visíveis: os retângulos se cruzam 14 px.
        let (_, _, findings) = run(&monitors, vec![win(1, 20, 20, 816, 638), win(2, 822, 20, 816, 638)], &settings());
        assert!(!codes(&findings).contains(&"overlap"), "{:?}", codes(&findings));
    }

    #[test]
    fn overlap_with_arrange_on_launch_off_also_suggests_turning_it_on() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let s = CheckupSettings { auto_arrange: false, ..settings() };
        let (_, _, findings) = run(&monitors, vec![win(1, 100, 100, 816, 638), win(2, 300, 200, 816, 638)], &s);
        assert!(find(&findings, "overlap").fixes.contains(&CheckupFix::EnableAutoArrange));
        assert!(codes(&findings).contains(&"auto_arrange_off"));
    }

    #[test]
    fn a_window_behind_the_taskbar_or_off_screen_is_outside_the_work_area() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let (_, _, findings) = run(
            &monitors,
            vec![
                win(1, 20, 20, 816, 638),
                // Desce até 1050: a barra de tarefas começa em 1032.
                win(2, 900, 412, 816, 638),
                // Quase toda fora da tela, à direita.
                win(3, 1800, 20, 816, 638),
            ],
            &settings(),
        );
        let f = find(&findings, "outside_work_area");
        assert_eq!(f.windows, vec![2, 3]);
        assert_eq!(f.fixes, vec![CheckupFix::ArrangeNow]);
    }

    #[test]
    fn a_window_split_between_two_monitors_is_outside_the_work_area() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100), mon(2, 1920, 0, 1920, 1080, 100)];
        let (_, _, findings) = run(&monitors, vec![win(1, 1500, 100, 816, 638)], &settings());
        assert_eq!(find(&findings, "outside_work_area").windows, vec![1]);
    }

    #[test]
    fn a_grid_window_on_a_monitor_that_is_not_ticked_offers_to_tick_it() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100), mon(2, 1920, 0, 1920, 1080, 100)];
        let s = CheckupSettings { grid_monitors: vec![1], ..settings() };
        let (windows, plan, findings) = run(&monitors, vec![win(1, 20, 20, 816, 638), win(2, 1940, 20, 816, 638)], &s);
        assert_eq!(windows[1].monitor, Some(2));
        assert_eq!(plan.monitors, vec![1]);
        let f = find(&findings, "on_unselected_monitor");
        assert_eq!(f.windows, vec![2]);
        assert_eq!(f.monitors, vec![2]);
        assert_eq!(f.fixes, vec![CheckupFix::SelectMonitors { monitors: vec![1, 2] }, CheckupFix::ArrangeNow]);
    }

    #[test]
    fn a_window_of_an_account_with_its_own_size_is_never_the_grid_s_problem() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100), mon(2, 1920, 0, 1920, 1080, 100)];
        let s = CheckupSettings { grid_monitors: vec![1], ..settings() };
        let mut main = win(1, 1940, 20, 1600, 900);
        main.own_size = true;
        let (_, _, findings) = run(&monitors, vec![main, win(2, 20, 20, 816, 638)], &s);
        let c = codes(&findings);
        assert!(!c.contains(&"on_unselected_monitor"), "{c:?}");
        assert!(!c.contains(&"larger_than_cell"), "{c:?}");
        assert_eq!(find(&findings, "own_size_windows").windows, vec![2]);
    }

    #[test]
    fn monitors_with_different_scaling_in_the_grid_are_a_warning() {
        let monitors = [mon(1, 0, 0, 2560, 1440, 100), mon(2, 2560, 0, 1920, 1080, 150), mon(3, 4480, 0, 1920, 1080, 150)];
        let (_, _, findings) = run(&monitors, vec![win(1, 20, 20, 816, 638)], &settings());
        let f = find(&findings, "scale_mismatch");
        assert_eq!(f.severity, CheckupSeverity::Warning);
        assert_eq!(f.monitors, vec![1, 2, 3]);
        // O grupo maior fica.
        assert_eq!(f.fixes, vec![CheckupFix::SelectMonitors { monitors: vec![2, 3] }]);
    }

    #[test]
    fn a_scaling_tie_keeps_the_main_monitor() {
        let monitors = [mon(1, 0, 0, 2560, 1440, 125), mon(2, 2560, 0, 1920, 1080, 100)];
        let (_, _, findings) = run(&monitors, vec![], &settings());
        assert_eq!(find(&findings, "scale_mismatch").fixes, vec![CheckupFix::SelectMonitors { monitors: vec![1] }]);
    }

    #[test]
    fn the_same_scaling_everywhere_is_fine() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 125), mon(2, 1920, 0, 1920, 1080, 125)];
        let (_, _, findings) = run(&monitors, vec![], &settings());
        assert!(!codes(&findings).contains(&"scale_mismatch"));
    }

    #[test]
    fn a_window_size_below_the_roblox_minimum_needs_smaller_cells() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let s = CheckupSettings { window_size: Some((520, 420)), ..settings() };
        let (_, plan, findings) = run(&monitors, vec![win(1, 20, 20, 816, 638)], &s);
        let f = find(&findings, "size_below_roblox_minimum");
        assert_eq!(f.size, Some(CheckupSize { w: 520, h: 420 }));
        assert_eq!(f.fixes, vec![CheckupFix::EnableSmallCells]);
        assert!(plan.grown_to_minimum);
        assert_eq!(plan.cell, CheckupSize { w: 816, h: 638 });

        // Com células menores ligadas, a célula fica do tamanho pedido.
        let s = CheckupSettings { allow_small: true, ..s };
        let (_, plan, findings) = run(&monitors, vec![win(1, 20, 20, 520, 420)], &s);
        assert!(!codes(&findings).contains(&"size_below_roblox_minimum"));
        assert_eq!(plan.cell, CheckupSize { w: 520, h: 420 });
        assert!(!plan.grown_to_minimum);
    }

    #[test]
    fn a_window_bigger_than_a_small_cell_points_to_smaller_cells() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        // Nove janelas de 816x638 não cabem num 1920x1032: a grade encolhe a
        // célula, e as que o Roblox segurou no mínimo ficam maiores que ela.
        let raw: Vec<CheckupRawWindow> = (0..9).map(|i| win(i + 1, 20 + (i as i32 % 3) * 40, 20 + (i as i32 / 3) * 40, 816, 638)).collect();
        let (_, plan, findings) = run(&monitors, raw, &settings());
        assert!(plan.shrunk && plan.fits, "{plan:?}");
        let f = find(&findings, "larger_than_cell");
        assert_eq!(f.windows.len(), 9);
        // Arrange now sozinho não resolve aqui (o Roblox cresce a janela de
        // novo): o botão é o das células menores.
        assert_eq!(f.fixes, vec![CheckupFix::EnableSmallCells]);
        assert!(codes(&findings).contains(&"cell_shrunk_to_fit"));
    }

    #[test]
    fn a_window_much_smaller_than_the_cell_is_reported_as_small() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let s = CheckupSettings { window_size: Some((1280, 720)), ..settings() };
        let (_, _, findings) = run(&monitors, vec![win(1, 20, 20, 1280, 720), win(2, 20, 760, 500, 260)], &s);
        let f = find(&findings, "smaller_than_cell");
        assert_eq!(f.windows, vec![2]);
        assert_eq!(f.severity, CheckupSeverity::Info);
    }

    #[test]
    fn more_windows_than_the_monitors_can_hold_is_a_problem() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100), mon(2, 1920, 0, 800, 600, 100)];
        let s = CheckupSettings { grid_monitors: vec![2], ..settings() };
        let raw: Vec<CheckupRawWindow> = (0..12).map(|i| win(i + 1, 1930 + i as i32, 10 + i as i32, 300, 300)).collect();
        let (_, plan, findings) = run(&monitors, raw, &s);
        assert!(!plan.fits);
        let f = find(&findings, "grid_too_small");
        assert_eq!(f.severity, CheckupSeverity::Problem);
        assert_eq!(f.count, 12);
        // Nem o "melhor tamanho" faz 12 caberem no 800x552: só usar os dois monitores resolve.
        assert_eq!(f.fixes, vec![CheckupFix::SelectAllMonitors]);
    }

    #[test]
    fn maximized_and_fullscreen_windows_are_flagged() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let mut max = win(1, -8, -8, 1936, 1048);
        max.state = CheckupWindowState::Maximized;
        let mut full = win(2, 0, 0, 1920, 1080);
        full.state = CheckupWindowState::Fullscreen;
        let (_, _, findings) = run(&monitors, vec![max, full], &settings());
        assert_eq!(find(&findings, "maximized").fixes, vec![CheckupFix::ArrangeNow]);
        assert!(find(&findings, "fullscreen").fixes.is_empty(), "the app does not leave fullscreen for you");
        // Nem maximizada nem tela cheia contam como "fora da área" ou sobreposta.
        assert!(!codes(&findings).contains(&"outside_work_area"));
        assert!(!codes(&findings).contains(&"overlap"));
    }

    #[test]
    fn minimized_windows_are_counted_but_never_overlap() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let mut a = win(1, 20, 20, 816, 638);
        a.state = CheckupWindowState::Minimized;
        let (_, _, findings) = run(&monitors, vec![a, win(2, 20, 20, 816, 638)], &settings());
        assert_eq!(find(&findings, "minimized").count, 1);
        assert!(!codes(&findings).contains(&"overlap"));
    }

    #[test]
    fn windows_sitting_in_the_planned_cells_are_all_good() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let s = settings();
        let plan = plan_grid(&monitors, &s, 2, &[CheckupRect::new(0, 0, 816, 638)], &[]);
        let raw: Vec<CheckupRawWindow> = plan.slots.iter().take(2).enumerate().map(|(i, c)| win(i + 1, c.rect.x, c.rect.y, c.rect.w, c.rect.h)).collect();
        let (_, _, findings) = run(&monitors, raw, &s);
        assert_eq!(codes(&findings), vec!["all_good"]);
    }

    /// `General.GridAlign`: a prévia e o checkup seguem o mesmo começo da grade
    /// do botão. Com `start`, janelas no canto (sobra toda à direita) estão
    /// certas — margem desigual não é achado.
    #[test]
    fn the_plan_starts_where_the_grid_starts_and_uneven_margins_are_fine() {
        let monitors = [mon(1, 0, 0, 2560, 1440, 100)];
        let s = CheckupSettings { window_size: Some((520, 420)), allow_small: true, ..settings() };
        assert_eq!(s.grid_align, GridAlign::Start);
        let plan = plan_grid(&monitors, &s, 4, &[], &[]);
        assert_eq!(plan.slots[0].rect, CheckupRect::new(20, 20, 520, 420));
        assert_eq!(plan.slots[1].rect.x, 560);
        let raw: Vec<CheckupRawWindow> = plan.slots.iter().take(4).enumerate().map(|(i, c)| win(i + 1, c.rect.x, c.rect.y, c.rect.w, c.rect.h)).collect();
        let (_, _, findings) = run(&monitors, raw, &s);
        assert_eq!(codes(&findings), vec!["all_good"]);

        let centered = CheckupSettings { grid_align: GridAlign::Center, ..s };
        let plan = plan_grid(&monitors, &centered, 4, &[], &[]);
        assert_eq!(plan.slots[0].rect.x, (2560 - (4 * 520 + 3 * 20)) / 2);
    }

    /// Relato do dono (14/11/2026, PC de verdade): 520x420 com células menores
    /// e gap 20, quatro janelas de ~520 px visíveis, e o checkup dizia "Bigger
    /// than the grid cell (520 × 420): Windows 1, 2, 3, 4" toda vez, mesmo
    /// depois do Arrange now. O tamanho global é da área útil; a janela tem a
    /// barra de título e a borda (invisível de 7 px dos lados e embaixo) por
    /// fora, e a célula planejada não contava isso.
    #[test]
    fn windows_the_grid_sized_from_a_client_size_are_not_bigger_than_their_cell() {
        let monitors = [mon(1, 0, 0, 2560, 1440, 100)];
        // Windows 11 a 100%: 7 + 7 dos lados, 31 de barra de título + 7 embaixo.
        let s = CheckupSettings {
            window_size: Some((520, 420)),
            allow_small: true,
            window_decoration: (14, 38),
            ..settings()
        };
        // Partes visíveis de 520 a partir de x = 20, com gap 20.
        let raw: Vec<CheckupRawWindow> = (0..4).map(|i| win(i + 1, 13 + i as i32 * 540, 20, 534, 458)).collect();
        let (_, plan, findings) = run(&monitors, raw, &s);
        assert_eq!(plan.cell, CheckupSize { w: 534, h: 458 });
        assert_eq!(codes(&findings), vec!["all_good"]);
    }

    /// O que o botão de cada correção faz, como a tela faz (WindowCheckup.tsx),
    /// seguido do Arrange now — é ele que leva uma configuração nova para as
    /// janelas abertas.
    fn apply_fix(fix: &CheckupFix, s: &CheckupSettings) -> CheckupSettings {
        let mut s = s.clone();
        match fix {
            CheckupFix::ArrangeNow => {}
            CheckupFix::SelectMonitors { monitors } => s.grid_monitors = monitors.clone(),
            CheckupFix::SelectAllMonitors => s.grid_monitors.clear(),
            CheckupFix::EnableSmallCells => s.allow_small = true,
            CheckupFix::EnableAutoArrange => s.auto_arrange = true,
            // Com a licença PRO valendo (na grátis o botão abre o upgrade).
            CheckupFix::EnableBestSize => {
                s.best_size_active = true;
            }
        }
        s
    }

    /// O Arrange in grid: cada janela da grade (fora a de tela cheia, que o app
    /// não desfaz) vai para a célula dela, na ordem; sem as células menores o
    /// Roblox não deixa a janela abaixo do mínimo.
    fn arrange(monitors: &[CheckupMonitor], raw: &[CheckupRawWindow], s: &CheckupSettings) -> Vec<CheckupRawWindow> {
        let windows = number_windows(raw.to_vec(), monitors);
        let open: Vec<CheckupRect> = windows.iter().filter(|w| !w.own_size).map(|w| w.rect).collect();
        let blockers: Vec<CheckupRect> = windows.iter().filter(|w| w.own_size).map(|w| w.rect).collect();
        let plan = plan_grid(monitors, s, open.len(), &open, &blockers);
        let mut slot = 0;
        let mut out = Vec::new();
        for mut w in raw.iter().cloned() {
            if !w.own_size && w.state != CheckupWindowState::Fullscreen && !plan.slots.is_empty() {
                let cell = plan.slots[slot % plan.slots.len()].rect;
                slot += 1;
                let (cw, ch) = if s.small_cells() {
                    (cell.w, cell.h)
                } else {
                    (cell.w.max(ROBLOX_MIN_WINDOW.0), cell.h.max(ROBLOX_MIN_WINDOW.1))
                };
                w.rect = CheckupRect::new(cell.x, cell.y, cw, ch);
                if w.state == CheckupWindowState::Maximized {
                    w.state = CheckupWindowState::Normal;
                }
            }
            out.push(w);
        }
        out
    }

    /// Pedido do dono (14/11/2026): todo botão de correção tem de limpar o
    /// achado dele. Para cada cenário, cada correção oferecida: aplicar, arrumar
    /// e rodar o checkup de novo — o achado some.
    #[test]
    fn every_fix_the_checkup_offers_clears_its_finding() {
        let one = [mon(1, 0, 0, 1920, 1080, 100)];
        let two = [mon(1, 0, 0, 1920, 1080, 100), mon(2, 1920, 0, 1920, 1080, 100)];
        let mut max = win(2, -8, -8, 1936, 1048);
        max.state = CheckupWindowState::Maximized;
        let scenarios: Vec<(&str, Vec<CheckupMonitor>, Vec<CheckupRawWindow>, CheckupSettings)> = vec![
            (
                "overlap",
                one.to_vec(),
                vec![win(1, 100, 100, 816, 638), win(2, 300, 200, 816, 638)],
                CheckupSettings { auto_arrange: false, ..settings() },
            ),
            ("outside", one.to_vec(), vec![win(1, 20, 20, 816, 638), win(2, 1800, 20, 816, 638)], settings()),
            ("maximized", one.to_vec(), vec![win(1, 20, 20, 816, 638), max], settings()),
            (
                "unselected monitor",
                two.to_vec(),
                vec![win(1, 20, 20, 816, 638), win(2, 1940, 20, 816, 638)],
                CheckupSettings { grid_monitors: vec![1], ..settings() },
            ),
            (
                "scaling",
                vec![mon(1, 0, 0, 2560, 1440, 125), mon(2, 2560, 0, 1920, 1080, 100)],
                vec![win(1, 20, 20, 816, 638)],
                settings(),
            ),
            (
                "below minimum",
                one.to_vec(),
                vec![win(1, 20, 20, 816, 638), win(2, 856, 20, 816, 638)],
                CheckupSettings { window_size: Some((520, 420)), ..settings() },
            ),
            (
                "shrunk below minimum",
                one.to_vec(),
                (0..9).map(|i| win(i + 1, 20 + (i as i32 % 3) * 40, 20 + (i as i32 / 3) * 40, 816, 638)).collect(),
                settings(),
            ),
            (
                "owner 520x420",
                vec![mon(1, 0, 0, 2560, 1440, 100)],
                (0..4).map(|i| win(i + 1, 300 + i as i32 * 100, 300, 534, 458)).collect(),
                CheckupSettings { window_size: Some((520, 420)), allow_small: true, window_decoration: (14, 38), ..settings() },
            ),
            (
                "too many windows",
                vec![mon(1, 0, 0, 1920, 1080, 100), mon(2, 1920, 0, 800, 600, 100)],
                (0..12).map(|i| win(i + 1, 1930 + i as i32, 10 + i as i32, 300, 300)).collect(),
                CheckupSettings { grid_monitors: vec![2], ..settings() },
            ),
            (
                // Em pé, 200x600: 20 não cabem nem no piso; o "melhor
                // tamanho" (deitado) cabe.
                "best size fits",
                one.to_vec(),
                (0..20).map(|i| win(i + 1, 20 + i as i32 * 10, 20, 200, 600)).collect(),
                CheckupSettings { window_size: Some((200, 600)), allow_small: true, ..settings() },
            ),
            ("monitor gone", one.to_vec(), vec![], CheckupSettings { grid_monitors: vec![2, 3], ..settings() }),
            (
                "smaller than cell",
                one.to_vec(),
                vec![win(1, 20, 20, 1280, 720), win(2, 20, 760, 500, 260)],
                CheckupSettings { window_size: Some((1280, 720)), ..settings() },
            ),
            (
                "auto arrange off",
                one.to_vec(),
                vec![win(1, 20, 20, 816, 638), win(2, 856, 20, 816, 638)],
                CheckupSettings { auto_arrange: false, ..settings() },
            ),
        ];
        let mut checked = std::collections::BTreeSet::new();
        let mut broken: Vec<String> = Vec::new();
        for (name, monitors, raw, s) in &scenarios {
            let (_, _, findings) = run(monitors, raw.clone(), s);
            for f in findings.iter().filter(|f| !f.fixes.is_empty()) {
                for fix in &f.fixes {
                    let after = apply_fix(fix, s);
                    let arranged = arrange(monitors, raw, &after);
                    let (_, _, again) = run(monitors, arranged, &after);
                    checked.insert(f.code);
                    if codes(&again).contains(&f.code) {
                        broken.push(format!("{name}: {} survives {fix:?} -> {:?}", f.code, codes(&again)));
                    }
                }
            }
        }
        assert!(broken.is_empty(), "{broken:#?}");
        for code in [
            "overlap",
            "outside_work_area",
            "maximized",
            "on_unselected_monitor",
            "scale_mismatch",
            "size_below_roblox_minimum",
            "larger_than_cell",
            "grid_too_small",
            "saved_monitor_missing",
            "smaller_than_cell",
            "auto_arrange_off",
        ] {
            assert!(checked.contains(code), "no scenario offers a fix for {code}");
        }
    }

    #[test]
    fn no_windows_and_no_monitors_say_so() {
        let (_, _, findings) = run(&[mon(1, 0, 0, 1920, 1080, 100)], vec![], &settings());
        assert_eq!(codes(&findings), vec!["no_windows", "all_good"]);
        let empty = diagnose(&[], &[], &settings(), &plan_grid(&[], &settings(), 0, &[], &[]));
        assert_eq!(codes(&empty), vec!["no_monitors"]);
    }

    #[test]
    fn a_saved_monitor_that_is_gone_offers_all_monitors() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let s = CheckupSettings { grid_monitors: vec![2, 3], ..settings() };
        let (_, plan, findings) = run(&monitors, vec![], &s);
        assert_eq!(plan.monitors, vec![1], "the grid falls back to every monitor");
        assert_eq!(find(&findings, "saved_monitor_missing").fixes, vec![CheckupFix::SelectAllMonitors]);
    }

    #[test]
    fn remember_positions_without_the_watcher_is_explained() {
        let s = CheckupSettings { remember_positions: true, ..settings() };
        let (_, _, findings) = run(&[mon(1, 0, 0, 1920, 1080, 100)], vec![], &s);
        let c = codes(&findings);
        assert!(c.contains(&"remember_positions_needs_watcher"), "{c:?}");
    }

    #[test]
    fn the_plan_uses_the_same_math_as_the_grid_button() {
        let monitors = [mon(1, 0, 0, 2560, 1440, 100), mon(2, 2560, 0, 1920, 1080, 100)];
        let s = CheckupSettings { grid_monitors: vec![1], window_size: Some((1280, 720)), ..settings() };
        let plan = plan_grid(&monitors, &s, 1, &[], &[]);
        let dto = monitors[0].grid_dto();
        let expected = layout_slots(&[dto], (1280, 720), 20, &[]);
        assert_eq!(plan.slots.len(), expected.len());
        assert_eq!(plan.slots[0].rect, CheckupRect::new(expected[0].x, expected[0].y, 1280, 720));
        assert!(plan.slots.iter().all(|c| c.monitor == 1 && c.rect.inside(&monitors[0].work)));
        assert_eq!(plan.source, GridPlanSource::WindowSize);
    }

    #[test]
    fn best_size_grows_the_cell_to_fill_the_monitor() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 100)];
        let s = CheckupSettings { best_size_active: true, ..settings() };
        let one = plan_grid(&monitors, &s, 1, &[], &[]);
        let four = plan_grid(&monitors, &s, 4, &[], &[]);
        assert_eq!(one.source, GridPlanSource::BestSize);
        assert!(one.cell.w > four.cell.w && four.slots.len() >= 4, "{one:?} {four:?}");
    }

    #[test]
    fn checkup_report_never_names_an_account() {
        let monitors = [mon(1, 0, 0, 1920, 1080, 125), mon(2, 1920, 0, 1920, 1080, 100)];
        let mut a = win(1, 100, 100, 816, 638);
        // O app põe o nome da conta no título; a tela usa o nome da conta.
        a.label = Some("Roblox - CoolKid_2010".to_string());
        a.pid = 48213;
        let mut b = win(2, 300, 200, 816, 638);
        b.label = Some("SecretAltName (1234567890)".to_string());
        let s = settings();
        let (windows, plan, findings) = run(&monitors, vec![a, b], &s);
        let app = CheckupApp {
            version: "2.9.0".into(),
            edition: "standard".into(),
            pro_active: false,
            os: "Windows 11 Home (24H2, build 26200)".into(),
        };
        let report = checkup_report(&app, &monitors, &windows, &s, &plan, &findings);
        for secret in ["CoolKid", "SecretAltName", "1234567890", "48213", "C:\\", "Users", "@"] {
            assert!(!report.contains(secret), "{secret} leaked:\n{report}");
        }
        assert!(report.contains("Window 1: 816x638 at 100,100"), "{report}");
        assert!(report.contains("M1 (main): 1920x1080 at 0,0 · work 1920x1032 · scale 125%"), "{report}");
        assert!(report.contains("[PROBLEM] overlap (W1, W2)"), "{report}");
        assert!(report.contains("Overlaps: W1+W2"), "{report}");
        assert!(report.contains("App 2.9.0 (standard)"), "{report}");
        // A tela, sim, sabe quem é quem.
        assert_eq!(windows[0].label.as_deref(), Some("Roblox - CoolKid_2010"));
    }

    #[test]
    fn the_report_fits_a_discord_message_with_a_dozen_windows() {
        let monitors = [mon(1, 0, 0, 2560, 1440, 100), mon(2, 2560, 0, 1920, 1080, 125)];
        let raw: Vec<CheckupRawWindow> = (0..12).map(|i| win(i + 1, (i as i32 % 4) * 600, (i as i32 / 4) * 400, 816, 638)).collect();
        let s = settings();
        let (windows, plan, findings) = run(&monitors, raw, &s);
        let report = checkup_report(&CheckupApp::default(), &monitors, &windows, &s, &plan, &findings);
        assert!(report.chars().count() < 2000, "{} chars:\n{report}", report.chars().count());
    }

    #[test]
    fn the_findings_and_the_plan_serialize_for_the_screen() {
        let f = CheckupFinding::new("overlap", CheckupSeverity::Problem)
            .windows(vec![1, 2])
            .fix(CheckupFix::SelectMonitors { monitors: vec![1, 2] })
            .fix(CheckupFix::ArrangeNow);
        let json = serde_json::to_value(&f).unwrap();
        assert_eq!(json["severity"], "problem");
        assert_eq!(json["fixes"][0], serde_json::json!({ "kind": "selectMonitors", "monitors": [1, 2] }));
        assert_eq!(json["fixes"][1], serde_json::json!({ "kind": "arrangeNow" }));
        let plan = plan_grid(&[mon(1, 0, 0, 1920, 1080, 100)], &settings(), 1, &[], &[]);
        let json = serde_json::to_value(&plan).unwrap();
        assert_eq!(json["source"], "robloxMinimum");
        assert!(json["slots"][0]["rect"]["w"].is_number());
        assert!(json.get("grownToMinimum").is_some());
    }

    /// O checkup só lê: nenhuma chamada que move, redimensiona, minimiza ou
    /// traz janela para a frente fora dos testes.
    #[test]
    fn checkup_never_moves_windows() {
        let src = include_str!("window_checkup.rs");
        let code = &src[..src.find("mod window_checkup_tests").expect("test module")];
        for forbidden in [
            "SetWindowPos",
            "SetWindowPlacement",
            "ShowWindow",
            "MoveWindow",
            "place_window",
            "move_to",
            "arrange_roblox_grid",
            "place_in_grid",
            "make_borderless",
            "minimize_window",
            "focus_window",
            "raise_without_focus",
            "SetForegroundWindow",
        ] {
            assert!(!code.contains(forbidden), "window_checkup.rs must not call {forbidden}");
        }
    }
}

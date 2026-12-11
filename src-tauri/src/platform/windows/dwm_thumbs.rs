// Miniaturas ao vivo do DWM (a mesma do Alt+Tab) das janelas do Roblox, por
// cima de uma janela do MultiAlt. Nasceu na Live (pedido do dono, 28/10/2026);
// desde 06/12/2026 (lote de referência, frente A) é grátis, porque o preview
// da Sessão também a usa. Só a janela separada da Live (commands/live_view.rs)
// continua PRO. Ver docs/features/live.md e docs/features/session-preview.md.
//
// Quem desenha é o DWM: o app não copia imagem nenhuma, então pesa quase nada
// mesmo com muitas contas. Medido num cliente real em 28/10/2026: a miniatura
// segue ao vivo com a janela atrás de outras, fora da tela e transparente
// (alfa 0 ou 1); **minimizada ela congela** no último quadro. Por isso a conta
// minimizada pode ser restaurada invisível (alfa 0, não recebe clique) enquanto
// um dono (Live ou Sessão) a mostra, e volta a ser minimizada quando o último
// dono a solta (`thumbs_release_hidden`).
//
// Donos: a Live e a Sessão podem estar abertas ao mesmo tempo. Cada uma tem as
// suas miniaturas (uma não apaga as da outra) e a janela que as duas tiraram do
// minimizado só volta a minimizar quando nenhuma a usa mais.

/// Quem pediu a miniatura.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum ThumbOwner {
    /// Janela Live (PRO): só a build `pro` a usa.
    #[allow(dead_code)]
    Live,
    Session,
    /// O Ao vivo do celular: uma sessão = um dono (id da sessão), para uma
    /// sessão soltar as janelas dela sem soltar as de outra (`LiveHost`).
    #[allow(dead_code)]
    Phone(u64),
}

/// Onde a miniatura fica dentro da célula: o maior retângulo com a proporção da
/// janela de origem, centrado. `(x, y, largura, altura)` em pixels.
pub fn dwm_fit_rect(cell: (i32, i32, i32, i32), source: (i32, i32)) -> (i32, i32, i32, i32) {
    let (x, y, w, h) = cell;
    let (sw, sh) = source;
    if w <= 0 || h <= 0 || sw <= 0 || sh <= 0 {
        return (x, y, w.max(0), h.max(0));
    }
    // Compara as proporções sem dividir: w/h contra sw/sh.
    let (fw, fh) = if (w as i64) * (sh as i64) > (h as i64) * (sw as i64) {
        // A célula é mais larga que a janela: a altura manda.
        (((h as i64) * (sw as i64) / (sh as i64)) as i32, h)
    } else {
        (w, ((w as i64) * (sh as i64) / (sw as i64)) as i32)
    };
    (x + (w - fw) / 2, y + (h - fh) / 2, fw, fh)
}

/// As janelas que algum dono tirou do minimizado (invisíveis), com o que
/// restaurar e quem ainda as usa. Puro: `T` é o `HiddenWindow` na estática de
/// verdade e um número qualquer nos testes.
struct HiddenOwners<T> {
    entries: std::collections::HashMap<i64, HiddenEntry<T>>,
}

struct HiddenEntry<T> {
    hwnd: isize,
    saved: T,
    owners: std::collections::HashSet<ThumbOwner>,
}

impl<T> Default for HiddenOwners<T> {
    fn default() -> Self {
        Self { entries: std::collections::HashMap::new() }
    }
}

impl<T> HiddenOwners<T> {
    /// Mesma conta e mesma janela: só acrescenta o dono (`false`). Janela
    /// diferente = o cliente antigo fechou: a entrada velha é trocada. Sem
    /// entrada: chama `make` (o `make_window_invisible`) e guarda (`true`);
    /// `make` devolvendo `None` = nada guardado, `false`.
    fn claim(&mut self, owner: ThumbOwner, user_id: i64, hwnd: isize, make: impl FnOnce() -> Option<T>) -> bool {
        if let Some(entry) = self.entries.get_mut(&user_id) {
            if entry.hwnd == hwnd {
                entry.owners.insert(owner);
                return false;
            }
        }
        let Some(saved) = make() else { return false };
        let mut owners = std::collections::HashSet::new();
        owners.insert(owner);
        self.entries.insert(user_id, HiddenEntry { hwnd, saved, owners });
        true
    }

    /// Tira o dono de todas as entradas e devolve as que ficaram sem dono, com
    /// o que restaurar: `(user_id, hwnd, saved)`.
    fn release(&mut self, owner: ThumbOwner) -> Vec<(i64, isize, T)> {
        let orphans: Vec<i64> = self
            .entries
            .iter_mut()
            .filter_map(|(user_id, entry)| {
                entry.owners.remove(&owner);
                entry.owners.is_empty().then_some(*user_id)
            })
            .collect();
        orphans
            .into_iter()
            .filter_map(|user_id| self.entries.remove(&user_id).map(|e| (user_id, e.hwnd, e.saved)))
            .collect()
    }

    /// A pessoa clicou na conta: some de todos os donos e devolve o que
    /// restaurar.
    fn forget(&mut self, user_id: i64) -> Option<(isize, T)> {
        self.entries.remove(&user_id).map(|e| (e.hwnd, e.saved))
    }
}

/// As miniaturas de `owner` que saem: as que não estão em `wanted` (conta e
/// janela) — a de outro dono nunca entra.
fn thumb_keys_to_drop(
    owner: ThumbOwner,
    existing: &[(ThumbOwner, i64, isize)],
    wanted: &[(i64, isize)],
) -> Vec<(ThumbOwner, i64)> {
    existing
        .iter()
        .filter(|(o, user_id, hwnd)| *o == owner && !wanted.iter().any(|(u, h)| u == user_id && h == hwnd))
        .map(|(o, user_id, _)| (*o, *user_id))
        .collect()
}

/// Uma miniatura registrada: a janela de origem e o id do DWM.
struct DwmThumb {
    hwnd: isize,
    thumb: isize,
}

static DWM_THUMBS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<(ThumbOwner, i64), DwmThumb>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

static DWM_HIDDEN: std::sync::LazyLock<std::sync::Mutex<HiddenOwners<HiddenWindow>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(HiddenOwners::default()));

fn thumbs_lock<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn thumbs_unregister(thumb: isize) {
    unsafe {
        let _ = windows_sys::Win32::Graphics::Dwm::DwmUnregisterThumbnail(thumb);
    }
}

/// Mostra as miniaturas de `owner` na janela `host`, uma por `(conta, janela do
/// Roblox, célula)`. A que saiu da lista (ou trocou de janela) é desfeita; as
/// do outro dono ficam. Devolve quantas de `owner` estão de pé. `opacity` 255 =
/// inteira; menos só no modo de edição da Live.
pub fn thumbs_show(owner: ThumbOwner, host: isize, tiles: &[(i64, isize, (i32, i32, i32, i32))], opacity: u8) -> usize {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmQueryThumbnailSourceSize, DwmRegisterThumbnail, DwmUpdateThumbnailProperties, DWM_THUMBNAIL_PROPERTIES,
        DWM_TNP_OPACITY, DWM_TNP_RECTDESTINATION, DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE,
    };
    let mut thumbs = thumbs_lock(&DWM_THUMBS);
    let existing: Vec<(ThumbOwner, i64, isize)> = thumbs.iter().map(|((o, u), t)| (*o, *u, t.hwnd)).collect();
    let wanted: Vec<(i64, isize)> = tiles.iter().map(|(u, h, _)| (*u, *h)).collect();
    for key in thumb_keys_to_drop(owner, &existing, &wanted) {
        if let Some(t) = thumbs.remove(&key) {
            thumbs_unregister(t.thumb);
        }
    }
    for (user_id, hwnd, cell) in tiles {
        let key = (owner, *user_id);
        if !thumbs.contains_key(&key) {
            let mut thumb: isize = 0;
            let hr = unsafe { DwmRegisterThumbnail(host as HWND, *hwnd as HWND, &mut thumb) };
            if hr < 0 || thumb == 0 {
                continue;
            }
            thumbs.insert(key, DwmThumb { hwnd: *hwnd, thumb });
        }
        let Some(t) = thumbs.get(&key) else { continue };
        let mut size = windows_sys::Win32::Foundation::SIZE { cx: 0, cy: 0 };
        unsafe {
            let _ = DwmQueryThumbnailSourceSize(t.thumb, &mut size);
        }
        // A origem com a moldura: a área interna é a que importa, mas o DWM
        // só dá o tamanho da janela inteira. A diferença é pequena (a moldura
        // do Roblox é fina) e a imagem continua inteira, com faixa nas bordas.
        let (x, y, w, h) = dwm_fit_rect(*cell, (size.cx.max(1), size.cy.max(1)));
        let props = DWM_THUMBNAIL_PROPERTIES {
            dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_VISIBLE | DWM_TNP_OPACITY | DWM_TNP_SOURCECLIENTAREAONLY,
            rcDestination: windows_sys::Win32::Foundation::RECT { left: x, top: y, right: x + w, bottom: y + h },
            rcSource: windows_sys::Win32::Foundation::RECT { left: 0, top: 0, right: 0, bottom: 0 },
            opacity,
            fVisible: 1,
            fSourceClientAreaOnly: 1,
        };
        unsafe {
            let _ = DwmUpdateThumbnailProperties(t.thumb, &props);
        }
    }
    thumbs.keys().filter(|(o, _)| *o == owner).count()
}

/// Desfaz todas as miniaturas de `owner` (a Live fechou, a Sessão saiu da tela).
pub fn thumbs_clear(owner: ThumbOwner) {
    let mut thumbs = thumbs_lock(&DWM_THUMBS);
    let keys: Vec<(ThumbOwner, i64)> = thumbs.keys().filter(|(o, _)| *o == owner).copied().collect();
    for key in keys {
        if let Some(t) = thumbs.remove(&key) {
            thumbs_unregister(t.thumb);
        }
    }
}

/// Janela minimizada não se desenha: o dono a restaura **invisível** (alfa 0,
/// não recebe clique), atrás de tudo e sem pegar o foco. Só mexe em janela
/// minimizada; as outras ficam como estão. `true` quando a tirou do
/// minimizado agora.
pub fn thumbs_keep_rendering(owner: ThumbOwner, user_id: i64, hwnd: isize) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsIconic, SetWindowPos, ShowWindow, HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE,
    };
    let h = hwnd as HWND;
    if unsafe { IsIconic(h) } == 0 {
        return false;
    }
    let mut hidden = thumbs_lock(&DWM_HIDDEN);
    // Já invisível (por este ou pelo outro dono) e minimizada de novo (a pessoa
    // clicou no botão da barra de tarefas duas vezes): só volta a restaurar, a
    // transparência e o estado guardado continuam os de antes. Uma entrada de
    // outra janela é de um cliente que já fechou: `claim` a troca.
    let already = hidden.entries.get(&user_id).is_some_and(|e| e.hwnd == hwnd);
    let claimed = hidden.claim(owner, user_id, hwnd, || make_window_invisible(h, 0));
    if !already && !claimed {
        return false;
    }
    unsafe {
        ShowWindow(h, SW_SHOWNOACTIVATE);
        SetWindowPos(h, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }
    true
}

/// O dono saiu: as janelas que só ele tirou do minimizado voltam a ser
/// minimizadas (ainda invisíveis) e só então voltam a aparecer. As que o outro
/// dono ainda mostra ficam como estão.
pub fn thumbs_release_hidden(owner: ThumbOwner) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWMINNOACTIVE};
    let released = thumbs_lock(&DWM_HIDDEN).release(owner);
    for (_, hwnd, saved) in released {
        unsafe {
            ShowWindow(hwnd as HWND, SW_SHOWMINNOACTIVE);
        }
        restore_window_visibility(saved);
    }
}

/// A pessoa clicou na conta para jogar: se um dono a deixou invisível, ela volta
/// a aparecer (e não é minimizada de novo quando o dono sair).
pub fn thumbs_unhide(user_id: i64) {
    let forgotten = thumbs_lock(&DWM_HIDDEN).forget(user_id);
    if let Some((_, saved)) = forgotten {
        restore_window_visibility(saved);
    }
}

#[cfg(test)]
mod dwm_thumbs_tests {
    use super::*;

    #[test]
    fn a_thumbnail_keeps_the_window_shape_and_is_centered_in_its_cell() {
        // Janela 4:3 numa célula larga: a altura manda, faixas dos lados.
        assert_eq!(dwm_fit_rect((0, 0, 1000, 300), (800, 600)), (300, 0, 400, 300));
        // Janela larga numa célula alta: a largura manda, faixas em cima e embaixo.
        assert_eq!(dwm_fit_rect((10, 20, 400, 600), (1600, 900)), (10, 207, 400, 225));
        // Mesma proporção: ocupa a célula inteira.
        assert_eq!(dwm_fit_rect((5, 5, 800, 600), (400, 300)), (5, 5, 800, 600));
        // Tamanho que o DWM ainda não deu: a célula inteira, sem dividir por zero.
        assert_eq!(dwm_fit_rect((0, 0, 200, 100), (0, 0)), (0, 0, 200, 100));
    }

    #[test]
    fn a_window_hidden_by_two_owners_is_reminimized_only_when_both_let_go() {
        let mut h = HiddenOwners::<u8>::default();
        assert!(h.claim(ThumbOwner::Live, 7, 10, || Some(255)));
        assert!(!h.claim(ThumbOwner::Session, 7, 10, || panic!("already hidden: must not hide again")));
        assert!(h.release(ThumbOwner::Session).is_empty());
        assert_eq!(h.release(ThumbOwner::Live), vec![(7, 10, 255)]);
    }

    #[test]
    fn a_new_client_window_replaces_the_old_entry() {
        let mut h = HiddenOwners::<u8>::default();
        assert!(h.claim(ThumbOwner::Live, 7, 10, || Some(1)));
        assert!(h.claim(ThumbOwner::Live, 7, 11, || Some(2)));
        assert_eq!(h.release(ThumbOwner::Live), vec![(7, 11, 2)]);
    }

    #[test]
    fn a_window_that_could_not_be_hidden_is_not_kept() {
        let mut h = HiddenOwners::<u8>::default();
        assert!(!h.claim(ThumbOwner::Session, 7, 10, || None));
        assert!(h.release(ThumbOwner::Session).is_empty());
    }

    #[test]
    fn unhide_forgets_every_owner() {
        let mut h = HiddenOwners::<u8>::default();
        assert!(h.claim(ThumbOwner::Live, 7, 10, || Some(255)));
        assert!(!h.claim(ThumbOwner::Session, 7, 10, || Some(1)));
        assert_eq!(h.forget(7), Some((10, 255)));
        assert!(h.release(ThumbOwner::Live).is_empty());
        assert!(h.release(ThumbOwner::Session).is_empty());
    }

    #[test]
    fn each_owner_keeps_its_own_thumbnails() {
        use ThumbOwner::{Live, Session};
        let existing = [(Live, 1, 10), (Session, 1, 10), (Session, 2, 20)];
        assert_eq!(thumb_keys_to_drop(Session, &existing, &[(1, 10)]), vec![(Session, 2)]);
        // Trocou de janela (cliente novo): a da Sessão sai, a da Live não.
        let mut dropped = thumb_keys_to_drop(Session, &existing, &[(1, 11)]);
        dropped.sort_by_key(|(_, u)| *u);
        assert_eq!(dropped, vec![(Session, 1), (Session, 2)]);
        assert!(thumb_keys_to_drop(Live, &existing, &[(1, 10)]).is_empty());
    }

    #[test]
    fn the_thumbnail_engine_never_closes_a_process() {
        let own = include_str!("dwm_thumbs.rs");
        let code = &own[..own.find("#[cfg(test)]").expect("test module")];
        for word in ["TerminateProcess", "kill", "taskkill"] {
            assert!(!code.contains(word), "{word} in the thumbnail engine");
        }
    }
}

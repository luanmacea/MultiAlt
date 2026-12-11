// Janela nativa do Windows para escolher onde salvar / qual `.txt` abrir (as
// notas da página Notes). A tela nunca mexe em arquivo: ela pede ao backend,
// que mostra esta janela e lê/grava o arquivo escolhido.
//
// Usa o comdlg32 (`GetSaveFileNameW` / `GetOpenFileNameW`), a caixa comum do
// sistema. Bloqueia até a pessoa escolher: chame de `spawn_blocking`.

use windows_sys::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, GetSaveFileNameW, OFN_DONTADDTORECENT, OFN_EXPLORER, OFN_FILEMUSTEXIST,
    OFN_HIDEREADONLY, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};

/// Filtro "Text files (*.txt)" no formato do comdlg32 (pares terminados em
/// zero, fim com zero duplo).
fn txt_filter() -> Vec<u16> {
    "Text files (*.txt)\0*.txt\0All files (*.*)\0*.*\0\0".encode_utf16().collect()
}

fn run_dialog(owner: isize, save: bool, suggested_name: &str) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;

    let mut file: Vec<u16> = vec![0; 1024];
    if save {
        for (i, unit) in suggested_name.encode_utf16().take(file.len() - 1).enumerate() {
            file[i] = unit;
        }
    }
    let filter = txt_filter();
    let ext: Vec<u16> = "txt\0".encode_utf16().collect();

    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.hwndOwner = owner as _;
    ofn.lpstrFilter = filter.as_ptr();
    ofn.nFilterIndex = 1;
    ofn.lpstrFile = file.as_mut_ptr();
    ofn.nMaxFile = file.len() as u32;
    ofn.lpstrDefExt = ext.as_ptr();
    ofn.Flags = OFN_EXPLORER
        | OFN_NOCHANGEDIR
        | OFN_HIDEREADONLY
        | OFN_DONTADDTORECENT
        | OFN_PATHMUSTEXIST
        | if save { OFN_OVERWRITEPROMPT } else { OFN_FILEMUSTEXIST };

    let ok = unsafe {
        if save {
            GetSaveFileNameW(&mut ofn)
        } else {
            GetOpenFileNameW(&mut ofn)
        }
    };
    if ok == 0 {
        // Cancelou (ou o Windows não abriu a caixa): nada escolhido.
        return None;
    }
    let len = file.iter().position(|&c| c == 0).unwrap_or(file.len());
    Some(std::path::PathBuf::from(std::ffi::OsString::from_wide(&file[..len])))
}

/// "Salvar como": o caminho escolhido, ou `None` se cancelou.
pub fn pick_save_path(owner: isize, suggested_name: &str) -> Option<std::path::PathBuf> {
    run_dialog(owner, true, suggested_name)
}

/// "Abrir": o caminho escolhido, ou `None` se cancelou.
pub fn pick_open_path(owner: isize) -> Option<std::path::PathBuf> {
    run_dialog(owner, false, "")
}

/// Abre a caixa "Abrir" filtrando `.zip` (pacotes da página Mods,
/// commands/mods.rs). O caminho nasce aqui, na caixa do sistema: a tela nunca
/// manda caminho. `Ok(None)` = cancelou. Bloqueia: chame de `spawn_blocking`.
pub fn pick_zip_file(owner: isize, title: &str) -> Result<Option<std::path::PathBuf>, String> {
    use windows_sys::Win32::UI::Controls::Dialogs::CommDlgExtendedError;

    let mut file = vec![0u16; 2048];
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let filter: Vec<u16> = "Mod packs (*.zip)\0*.zip\0\0".encode_utf16().collect();

    // SAFETY: estrutura zerada, com ponteiros para buffers que vivem até o fim
    // da chamada (`file`, `title`, `filter`).
    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.hwndOwner = owner as _;
    ofn.lpstrFilter = filter.as_ptr();
    ofn.nFilterIndex = 1;
    ofn.lpstrFile = file.as_mut_ptr();
    ofn.nMaxFile = file.len() as u32;
    ofn.lpstrTitle = title.as_ptr();
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_HIDEREADONLY | OFN_NOCHANGEDIR | OFN_DONTADDTORECENT;

    let picked = unsafe { GetOpenFileNameW(&mut ofn) };
    if picked == 0 {
        let code = unsafe { CommDlgExtendedError() };
        return if code == 0 { Ok(None) } else { Err(format!("file dialog failed ({code})")) };
    }
    let len = file.iter().position(|&c| c == 0).unwrap_or(file.len());
    Ok(Some(std::path::PathBuf::from(String::from_utf16_lossy(&file[..len]))))
}

/// Abre a caixa "Abrir" filtrando imagens (a imagem de fundo PRO,
/// commands/background_image.rs) e devolve o caminho escolhido, ou `Ok(None)`
/// se a pessoa cancelou. Bloqueia até a caixa fechar: chame de `spawn_blocking`.
/// O caminho nasce **aqui**, na caixa do sistema: a tela nunca manda caminho
/// nenhum para o backend. Só o comando `pick_background_image` (que exige PRO)
/// chega até esta função.
#[allow(dead_code)] // só o comando PRO `pick_background_image` chama
pub fn pick_image_file(owner: isize, title: &str) -> Result<Option<std::path::PathBuf>, String> {
    use windows_sys::Win32::UI::Controls::Dialogs::CommDlgExtendedError;

    let mut file = vec![0u16; 2048];
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let filter: Vec<u16> = "Images (png, jpg, webp)\0*.png;*.jpg;*.jpeg;*.webp\0\0".encode_utf16().collect();

    // SAFETY: a estrutura é zerada e só recebe ponteiros para buffers que vivem
    // até o fim da chamada (`file`, `title`, `filter`).
    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.hwndOwner = owner as _;
    ofn.lpstrFilter = filter.as_ptr();
    ofn.nFilterIndex = 1;
    ofn.lpstrFile = file.as_mut_ptr();
    ofn.nMaxFile = file.len() as u32;
    ofn.lpstrTitle = title.as_ptr();
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_HIDEREADONLY | OFN_NOCHANGEDIR;

    let picked = unsafe { GetOpenFileNameW(&mut ofn) };
    if picked == 0 {
        // Cancelar devolve 0 sem erro; erro de verdade traz um código.
        let code = unsafe { CommDlgExtendedError() };
        return if code == 0 { Ok(None) } else { Err(format!("file dialog failed ({code})")) };
    }
    let len = file.iter().position(|&c| c == 0).unwrap_or(file.len());
    Ok(Some(std::path::PathBuf::from(String::from_utf16_lossy(&file[..len]))))
}

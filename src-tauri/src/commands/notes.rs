// Página Notes (docs/features/notes.md): abas, PIN que tranca a tela, salvar e
// abrir .txt. A tela só fala com estes comandos: arquivo e janela de escolher
// arquivo são do backend (nunca do frontend).

use data::notes::{NoteTab, NotesStore, NotesView};

/// O texto de um `.txt` aberto, para a tela pôr numa aba nova.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedNote {
    /// Nome do arquivo sem a extensão (vira o nome da aba).
    name: String,
    text: String,
}

#[tauri::command]
fn notes_get(store: tauri::State<'_, NotesStore>) -> NotesView {
    store.view()
}

#[tauri::command]
fn notes_save(
    store: tauri::State<'_, NotesStore>,
    tabs: Vec<NoteTab>,
    active: String,
) -> Result<(), String> {
    store.save(tabs, active)
}

// A derivação do PIN é cara de propósito (Argon2): roda fora do laço da
// interface, buscando o store pelo `AppHandle` dentro da tarefa.

#[tauri::command]
async fn notes_set_pin(app: tauri::AppHandle, pin: String, current: Option<String>) -> Result<(), String> {
    use tauri::Manager;
    tokio::task::spawn_blocking(move || app.state::<NotesStore>().set_pin(&pin, current.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn notes_clear_pin(app: tauri::AppHandle, current: String) -> Result<(), String> {
    use tauri::Manager;
    tokio::task::spawn_blocking(move || app.state::<NotesStore>().clear_pin(&current))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn notes_unlock(app: tauri::AppHandle, pin: String) -> Result<bool, String> {
    use tauri::Manager;
    tokio::task::spawn_blocking(move || app.state::<NotesStore>().unlock(&pin))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn notes_lock(store: tauri::State<'_, NotesStore>) {
    store.lock();
}

#[cfg(windows)]
fn window_handle(window: &tauri::WebviewWindow) -> isize {
    window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
}

/// Salva uma aba num `.txt` escolhido na janela do Windows. `None` = cancelou.
#[tauri::command]
async fn notes_export_txt(
    window: tauri::WebviewWindow,
    store: tauri::State<'_, NotesStore>,
    tab_id: String,
) -> Result<Option<String>, String> {
    let tab = store.tab(&tab_id)?;
    #[cfg(windows)]
    {
        let owner = window_handle(&window);
        let name = data::notes::export_file_name(&tab.title);
        tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
            let Some(path) = platform::windows::pick_save_path(owner, &name) else {
                return Ok(None);
            };
            std::fs::write(&path, tab.text.replace('\n', "\r\n"))
                .map_err(|e| format!("Could not save the file: {e}"))?;
            Ok(Some(path.display().to_string()))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, tab);
        Err("Saving to a file is only available on Windows".to_string())
    }
}

/// Lê um `.txt` escolhido na janela do Windows. `None` = cancelou.
#[tauri::command]
async fn notes_import_txt(
    window: tauri::WebviewWindow,
    store: tauri::State<'_, NotesStore>,
) -> Result<Option<ImportedNote>, String> {
    if store.view().locked {
        return Err("Notes are locked".to_string());
    }
    #[cfg(windows)]
    {
        let owner = window_handle(&window);
        tokio::task::spawn_blocking(move || -> Result<Option<ImportedNote>, String> {
            let Some(path) = platform::windows::pick_open_path(owner) else {
                return Ok(None);
            };
            let size = std::fs::metadata(&path)
                .map_err(|e| format!("Could not read the file: {e}"))?
                .len();
            if size > data::notes::MAX_IMPORT_BYTES {
                return Err("That file is too large to open as a note".to_string());
            }
            let bytes = std::fs::read(&path).map_err(|e| format!("Could not read the file: {e}"))?;
            let text = data::notes::decode_txt(&bytes)?;
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            Ok(Some(ImportedNote { name, text }))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("Opening a file is only available on Windows".to_string())
    }
}

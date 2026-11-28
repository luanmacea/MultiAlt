// Comandos da tela Python (`python_*`). Sempre registrados no
// `generate_handler!`; sem a feature `python-scripts` os de ação respondem
// `NOT_AVAILABLE` e os de leitura devolvem vazio, para a tela não quebrar.

#![allow(unused_variables)]

use std::collections::HashMap;

use super::types::*;

pub const NOT_AVAILABLE: &str = "Python automation is not available in this build";

#[allow(dead_code)] // texto reservado do caminho sem implementacao
const UNAVAILABLE: &str = NOT_AVAILABLE;

#[allow(unused_macros)]
macro_rules! unavailable {
    () => {
        Err(UNAVAILABLE.to_string())
    };
}

#[tauri::command]
pub async fn python_runtime_status(app: tauri::AppHandle) -> Result<PythonRuntimeStatus, String> {
    Ok(PythonRuntimeStatus::default())
}

/// Baixa e instala o Python portátil. Só roda pelo clique em "Install Python";
/// uma segunda chamada com a primeira em andamento é recusada.
#[tauri::command]
pub async fn python_install_runtime(app: tauri::AppHandle) -> Result<(), String> {
    unavailable!()
}

/// Reinstala: o runtime novo substitui o atual só no fim (os scripts nunca são
/// tocados — moram na pasta de trabalho).
#[tauri::command]
pub async fn python_reinstall_runtime(app: tauri::AppHandle) -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub async fn python_workspace_info(app: tauri::AppHandle) -> Result<PythonWorkspaceInfo, String> {
    Ok(PythonWorkspaceInfo::default())
}

#[tauri::command]
pub fn python_list_scripts() -> Result<Vec<PythonScriptFile>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub fn python_read_script(name: String) -> Result<String, String> {
    unavailable!()
}

#[tauri::command]
pub fn python_write_script(name: String, source: String) -> Result<(), String> {
    unavailable!()
}

/// `template`: "blank" | "per_account" | "controller" | "dashboard".
#[tauri::command]
pub fn python_create_script(name: String, template: String) -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub fn python_delete_script(name: String) -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub fn python_list_default_blocks() -> Result<Vec<DefaultBlockInfo>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub fn python_read_default_block(name: String) -> Result<String, String> {
    unavailable!()
}

/// Só com o Modo desenvolvedor ligado.
#[tauri::command]
pub fn python_write_default_block(
    app: tauri::AppHandle,
    name: String,
    source: String,
) -> Result<(), String> {
    unavailable!()
}

/// Restaura **um** bloco (a tela confirma antes).
#[tauri::command]
pub fn python_restore_default_block(app: tauri::AppHandle, name: String) -> Result<(), String> {
    unavailable!()
}

// ── Explorer e editor da aba Code (docs/features/python-automation.md) ────

/// A árvore da pasta de trabalho (só o que a tela mostra).
#[tauri::command]
pub fn python_fs_tree(app: tauri::AppHandle) -> Result<FsNode, String> {
    Ok(FsNode::default())
}

/// O texto de um arquivo da árvore (até 1 MB; binário é recusado).
#[tauri::command]
pub fn python_fs_read(path: String) -> Result<String, String> {
    unavailable!()
}

/// Uma imagem de `assets/` como data URL, para a prévia.
#[tauri::command]
pub fn python_fs_read_image(path: String) -> Result<String, String> {
    unavailable!()
}

/// Grava em `scripts/`, `lib/` ou `assets/`; bloco padrão vai pelo caminho do
/// `python_write_default_block` (Modo desenvolvedor).
#[tauri::command]
pub fn python_fs_write(app: tauri::AppHandle, path: String, content: String) -> Result<(), String> {
    unavailable!()
}

/// `kind` = "file" | "dir", só dentro de `scripts/`, `lib/` e `assets/`.
#[tauri::command]
pub fn python_fs_create(path: String, kind: String) -> Result<(), String> {
    unavailable!()
}

/// Renomeia ou move dentro da mesma pasta gravável de topo.
#[tauri::command]
pub fn python_fs_rename(from: String, to: String) -> Result<(), String> {
    unavailable!()
}

/// Não apaga: move para `.trash/<ms>-<nome>` (a tela confirma antes).
#[tauri::command]
pub fn python_fs_delete(path: String) -> Result<(), String> {
    unavailable!()
}

/// Os módulos importáveis (blocos padrão e `lib/`) com as funções de cada um.
#[tauri::command]
pub fn python_list_global_functions() -> Result<Vec<GlobalModule>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub fn python_open_workspace_folder() -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub fn python_open_in_editor(name: String) -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub fn python_get_run_configs() -> Result<HashMap<String, PythonRunConfig>, String> {
    Ok(HashMap::new())
}

#[tauri::command]
pub fn python_save_run_config(config: PythonRunConfig) -> Result<(), String> {
    unavailable!()
}

/// Começa uma execução pelo app. Devolve o id.
#[tauri::command]
pub async fn python_start_run(app: tauri::AppHandle, config: PythonRunConfig) -> Result<String, String> {
    unavailable!()
}

#[tauri::command]
pub async fn python_stop_run(app: tauri::AppHandle, run_id: String) -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub async fn python_stop_all_runs(app: tauri::AppHandle) -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub fn python_list_runs(app: tauri::AppHandle) -> Result<Vec<PythonRunInfo>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub fn python_get_dashboard(app: tauri::AppHandle) -> Result<Vec<DashboardSection>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub fn python_clear_dashboard(app: tauri::AppHandle, script: String) -> Result<(), String> {
    unavailable!()
}

/// A captura da janela de uma conta (só cliente aberto pelo MultiAlt), para o
/// inspetor. Imagem grande sai reduzida (as frações não mudam).
#[tauri::command]
pub async fn python_inspector_capture(user_id: i64) -> Result<InspectorFrame, String> {
    unavailable!()
}

/// Salva o recorte `rect` (frações) do quadro `frame_id` que o inspetor
/// mostrou (o último da conta) em `assets/<name>`. Devolve o caminho salvo.
#[tauri::command]
pub async fn python_save_asset(user_id: i64, rect: FracRect, name: String, frame_id: u64) -> Result<String, String> {
    unavailable!()
}

/// Liga/desliga o Modo desenvolvedor: grava `Python.DeveloperMode` e abre ou
/// fecha o canal do terminal. Se o canal não abre (ou não fecha), a gravação
/// é desfeita: o que fica gravado é o que está valendo.
#[tauri::command]
pub async fn python_set_developer_mode(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    unavailable!()
}

#[tauri::command]
pub fn python_get_logs(app: tauri::AppHandle) -> Result<Vec<PythonLogLine>, String> {
    Ok(Vec::new())
}


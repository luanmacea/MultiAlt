//! Biblioteca de scripts JavaScript do usuário, gravada em `RAMScripts.json`.
//!
//! O arquivo é um array JSON (indentado, chaves em camelCase). Se ele existir mas
//! não puder ser lido — JSON quebrado, formato diferente ou grande demais — a
//! store fica travada: mostra lista vazia e recusa qualquer gravação, para nunca
//! trocar os scripts do usuário por uma lista vazia.
//!
//! Este arquivo também é incluído por caminho nos testes de integração
//! (`tests/scripts_store_contract.rs`), então não usa nada de `crate::`.
//! Contrato: `docs/gpl-rewrite/specs/B07-scripts.md`, seção 8.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const FILE_NAME_FOR_ERRORS: &str = "RAMScripts.json";
const FILE_SIZE_CAP: u64 = 8 * 1024 * 1024;
const SCRIPT_COUNT_CAP: usize = 256;
const ID_MAX_BYTES: usize = 96;
const NAME_MAX_CHARS: usize = 120;
const DESCRIPTION_MAX_CHARS: usize = 2048;
const LANGUAGE_MAX_CHARS: usize = 32;
const SOURCE_MAX_BYTES: usize = 262_144;

fn epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn yes() -> bool {
    true
}

fn no() -> bool {
    false
}

fn javascript() -> String {
    "javascript".to_string()
}

/// O que um script pode pedir ao app. Tudo negado por padrão. A permissão de rede
/// privada não mora aqui: fica no `RAMSettings.ini`, seção `[ScriptPrivateNetwork]`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptPermissions {
    pub allow_invoke: bool,
    pub allow_http: bool,
    /// Arquivos antigos escreviam `allowWebsocket`; a gravação usa `allowWebSocket`.
    #[serde(rename = "allowWebSocket", alias = "allowWebsocket")]
    pub allow_websocket: bool,
    pub allow_window: bool,
    pub allow_modal: bool,
    pub allow_settings: bool,
    pub allow_ui: bool,
}

/// Um script como fica no `RAMScripts.json` (chaves em camelCase). Só `id` e
/// `name` são obrigatórios; o resto tem padrão quando falta no arquivo.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all(serialize = "camelCase", deserialize = "camelCase"))]
pub struct ManagedScript {
    pub id: String,
    pub name: String, // nome mostrado na página Scripts
    #[serde(default = "String::new")]
    pub description: String, // texto livre, vazio quando falta
    #[serde(default = "javascript")]
    pub language: String,
    #[serde(default)]
    pub source: String,
    #[serde(default = "yes")]
    pub enabled: bool, // ligado por padrão
    #[serde(default = "no")]
    pub trusted: bool, // confiança só dada pela pessoa
    #[serde(default = "no")]
    pub auto_start: bool, // não inicia sozinho até pedirem
    /// "Pode rodar pelo celular" (acesso remoto, PRO): só o dono liga, nesta tela. Desligada por padrão.
    /// O celular manda só o id do script; o código nunca sai do PC (docs/features/phone-remote.md).
    #[serde(default = "no")]
    pub can_run_from_phone: bool,
    #[serde(default = "ScriptPermissions::default")]
    pub permissions: ScriptPermissions, // tudo negado quando falta
    #[serde(default = "epoch_ms")]
    pub created_at_ms: i64,
    #[serde(default = "epoch_ms")]
    pub updated_at_ms: i64,
}

fn has_forbidden_control(text: &str) -> bool {
    text.chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

/// Confere e limpa um script recebido. Devolve a versão que pode ser guardada
/// (datas ainda não carimbadas).
fn checked(mut incoming: ManagedScript) -> Result<ManagedScript, String> {
    let id = incoming.id.trim().to_string();
    if id.is_empty() {
        return Err("Script id is required".into());
    }
    if id.len() > ID_MAX_BYTES {
        return Err(format!("Script id exceeds {ID_MAX_BYTES} characters"));
    }
    let id_ok = id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    if !id_ok {
        return Err(
            "Script id contains unsupported characters (allowed: a-z, A-Z, 0-9, -, _, .)".into(),
        );
    }

    let name = incoming.name.trim().to_string();
    if name.is_empty() {
        return Err("Script name is required".into());
    }
    if name.chars().count() > NAME_MAX_CHARS {
        return Err(format!("Script name exceeds {NAME_MAX_CHARS} characters"));
    }
    if has_forbidden_control(&name) {
        return Err("Script name contains unsupported control characters".into());
    }

    let description = incoming.description.trim().to_string();
    if description.chars().count() > DESCRIPTION_MAX_CHARS {
        return Err(format!(
            "Script description exceeds {DESCRIPTION_MAX_CHARS} characters"
        ));
    }
    if has_forbidden_control(&description) {
        return Err("Script description contains unsupported control characters".into());
    }

    if incoming.language.chars().count() > LANGUAGE_MAX_CHARS {
        return Err(format!("Script language exceeds {LANGUAGE_MAX_CHARS} characters"));
    }

    if incoming.source.len() > SOURCE_MAX_BYTES {
        return Err(format!("Script source exceeds {SOURCE_MAX_BYTES} bytes"));
    }
    if incoming.source.contains('\0') {
        return Err("Script source contains null bytes".into());
    }

    incoming.id = id;
    incoming.name = name;
    incoming.description = description;
    incoming.language = javascript();
    Ok(incoming)
}

/// Resultado da leitura do arquivo no início.
enum Loaded {
    Ok(Vec<ManagedScript>),
    Unreadable,
}

fn read_file(path: &Path) -> Loaded {
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Loaded::Ok(Vec::new()),
        Err(_) => return Loaded::Unreadable,
    };
    if meta.len() > FILE_SIZE_CAP {
        return Loaded::Unreadable;
    }
    let Ok(bytes) = fs::read(path) else {
        return Loaded::Unreadable;
    };
    if bytes.is_empty() {
        return Loaded::Ok(Vec::new());
    }
    match serde_json::from_slice::<Vec<ManagedScript>>(&bytes) {
        Ok(list) => Loaded::Ok(list),
        Err(_) => Loaded::Unreadable,
    }
}

struct Inner {
    scripts: Vec<ManagedScript>,
    /// `true` quando o arquivo existente não pôde ser lido: nada é gravado.
    locked: bool,
}

pub struct ScriptStore {
    path: PathBuf,
    inner: Mutex<Inner>,
}

impl ScriptStore {
    pub fn new(path: PathBuf) -> Self {
        let inner = match read_file(&path) {
            Loaded::Ok(scripts) => Inner { scripts, locked: false },
            Loaded::Unreadable => {
                eprintln!("{FILE_NAME_FOR_ERRORS} could not be read; script saving is disabled");
                Inner { scripts: Vec::new(), locked: true }
            }
        };
        Self { path, inner: Mutex::new(inner) }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Inner>, String> {
        self.inner
            .lock()
            .map_err(|_| "Script store is unavailable".to_string())
    }

    #[cfg(test)]
    pub fn load_failed(&self) -> bool {
        self.inner.lock().map(|g| g.locked).unwrap_or(true)
    }

    pub fn get_all(&self) -> Result<Vec<ManagedScript>, String> {
        let guard = self.lock()?;
        let mut list = guard.scripts.clone();
        list.sort_by_cached_key(|s| s.name.to_lowercase());
        Ok(list)
    }

    pub fn upsert(&self, incoming: ManagedScript) -> Result<ManagedScript, String> {
        let mut script = checked(incoming)?;
        let mut guard = self.lock()?;
        refuse_if_locked(&guard)?;

        let now = epoch_ms();
        let mut next = guard.scripts.clone();
        match next.iter().position(|s| s.id == script.id) {
            Some(index) => {
                script.created_at_ms = next[index].created_at_ms;
                script.updated_at_ms = now;
                next[index] = script.clone();
            }
            None => {
                if next.len() >= SCRIPT_COUNT_CAP {
                    return Err(format!("Script limit reached (max {SCRIPT_COUNT_CAP})"));
                }
                script.created_at_ms = now;
                script.updated_at_ms = now;
                next.push(script.clone());
            }
        }

        write_file(&self.path, &next)?;
        guard.scripts = next;
        Ok(script)
    }

    pub fn remove(&self, script_id: &str) -> Result<bool, String> {
        let id = script_id.trim();
        if id.is_empty() {
            return Err("Script id is required".into());
        }
        let mut guard = self.lock()?;
        let Some(index) = guard.scripts.iter().position(|s| s.id == id) else {
            return Ok(false);
        };
        refuse_if_locked(&guard)?;
        let mut next = guard.scripts.clone();
        next.remove(index);
        write_file(&self.path, &next)?;
        guard.scripts = next;
        Ok(true)
    }
}

fn refuse_if_locked(inner: &Inner) -> Result<(), String> {
    if inner.locked {
        return Err(format!(
            "Scripts file could not be read; refusing to overwrite it. Fix or restore {FILE_NAME_FOR_ERRORS} and restart."
        ));
    }
    Ok(())
}

/// Grava num arquivo temporário ao lado e troca pelo definitivo, para uma queda
/// no meio não deixar o `RAMScripts.json` pela metade.
fn write_file(path: &Path, scripts: &[ManagedScript]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(scripts)
        .map_err(|e| format!("Failed to encode scripts: {e}"))?;
    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() {
            fs::create_dir_all(dir).map_err(|e| format!("Failed to create scripts folder: {e}"))?;
        }
    }
    let mut staging = path.as_os_str().to_owned();
    staging.push(".tmp");
    let staging = PathBuf::from(staging);
    fs::write(&staging, text.as_bytes()).map_err(|e| format!("Failed to write scripts: {e}"))?;
    fs::rename(&staging, path).map_err(|e| {
        let _ = fs::remove_file(&staging);
        format!("Failed to write scripts: {e}")
    })
}

#[tauri::command]
pub fn get_scripts(store: tauri::State<'_, ScriptStore>) -> Result<Vec<ManagedScript>, String> {
    store.get_all()
}

#[tauri::command]
pub fn save_script(
    store: tauri::State<'_, ScriptStore>,
    script: ManagedScript,
) -> Result<ManagedScript, String> {
    store.upsert(script)
}

#[tauri::command]
pub fn delete_script(
    store: tauri::State<'_, ScriptStore>,
    script_id: String,
) -> Result<bool, String> {
    store.remove(&script_id)
}

#[cfg(test)]
mod scripts_store_tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn scratch(tag: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        std::env::temp_dir().join(format!(
            "multialt-scripts-unit-{tag}-{}-{n}.json",
            std::process::id()
        ))
    }

    fn sample(id: &str) -> ManagedScript {
        serde_json::from_value(serde_json::json!({ "id": id, "name": id })).unwrap()
    }

    #[test]
    fn the_phone_switch_is_off_by_default_and_survives_a_save_and_a_reload() {
        let path = scratch("phone-switch");
        assert!(!sample("a").can_run_from_phone, "off when the file does not say");
        let store = ScriptStore::new(path.clone());
        let mut script = sample("a");
        store.upsert(script.clone()).unwrap();
        assert!(!store.get_all().unwrap()[0].can_run_from_phone);
        script.can_run_from_phone = true;
        store.upsert(script).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"canRunFromPhone\": true"), "{text}");
        assert!(ScriptStore::new(path.clone()).get_all().unwrap()[0].can_run_from_phone, "kept after a reload");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn write_leaves_no_staging_file_behind() {
        let path = scratch("staging");
        let store = ScriptStore::new(path.clone());
        store.upsert(sample("a")).unwrap();
        let mut staging = path.as_os_str().to_owned();
        staging.push(".tmp");
        assert!(!PathBuf::from(staging).exists());
        assert!(path.exists());
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn locked_store_refuses_remove_of_unknown_and_known_alike_without_touching_file() {
        let path = scratch("locked");
        fs::write(&path, b"not json").unwrap();
        let store = ScriptStore::new(path.clone());
        assert!(store.load_failed());
        assert!(!store.remove("x").unwrap());
        assert!(store.upsert(sample("x")).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"not json");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn control_characters_other_than_whitespace_are_flagged() {
        assert!(!has_forbidden_control("a\tb\nc\r"));
        assert!(has_forbidden_control("a\u{0}"));
        assert!(has_forbidden_control("a\u{85}"));
    }
}

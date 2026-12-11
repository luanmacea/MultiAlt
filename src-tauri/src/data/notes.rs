//! Bloco de notas do app (página Notes), guardado em `RAMNotes.json`.
//!
//! Mesmo molde do `AvatarStore`: arquivo ilegível trava a gravação em vez de ser
//! sobrescrito por um bloco vazio, e a gravação é atômica (arquivo ao lado + rename).
//!
//! **O PIN é uma trava de tela, não criptografia.** O arquivo continua em texto
//! puro (quem abre a pasta de dados lê as notas, e o backup as leva como estão).
//! O que o PIN faz: com ele definido, o app abre trancado; trancado, o backend
//! não entrega o texto das notas à tela e recusa gravar por cima. Só o hash
//! (Argon2i, o mesmo `derive_key` do cofre) do PIN vai para o arquivo.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::{fs, path::PathBuf};

use crate::data::crypto;

pub const NOTES_FILE_NAME: &str = "RAMNotes.json";
const MAX_NOTES_FILE_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_TABS: usize = 50;
pub const MAX_TAB_TITLE_CHARS: usize = 40;
pub const MAX_TAB_TEXT_CHARS: usize = 200_000;
const MAX_TAB_ID_CHARS: usize = 64;
pub const MIN_PIN_CHARS: usize = 4;
pub const MAX_PIN_CHARS: usize = 32;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTab {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct PinRecord {
    salt: String,
    hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotesDoc {
    tabs: Vec<NoteTab>,
    #[serde(default)]
    active: String,
    #[serde(default)]
    pin: Option<PinRecord>,
}

impl Default for NotesDoc {
    fn default() -> Self {
        Self {
            tabs: vec![NoteTab {
                id: "note-1".to_string(),
                title: "Notes".to_string(),
                text: String::new(),
            }],
            active: "note-1".to_string(),
            pin: None,
        }
    }
}

/// O que a tela recebe. Trancado, as abas vêm sem texto.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesView {
    pub tabs: Vec<NoteTab>,
    pub active: String,
    pub pin_set: bool,
    pub locked: bool,
}

/// Regras das abas. O título é checado sem espaços nas pontas.
pub fn validate_tabs(tabs: &[NoteTab]) -> Result<(), String> {
    if tabs.is_empty() {
        return Err("Notes need at least one tab".to_string());
    }
    if tabs.len() > MAX_TABS {
        return Err(format!("Notes are limited to {} tabs", MAX_TABS));
    }
    for (i, tab) in tabs.iter().enumerate() {
        if tab.id.is_empty()
            || tab.id.chars().count() > MAX_TAB_ID_CHARS
            || !tab
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err("Tab id is invalid".to_string());
        }
        if tabs[..i].iter().any(|o| o.id == tab.id) {
            return Err(format!("Duplicate tab id {}", tab.id));
        }
        let title = tab.title.trim();
        if title.is_empty() {
            return Err("Tab name is required".to_string());
        }
        if title.chars().count() > MAX_TAB_TITLE_CHARS {
            return Err(format!("Tab name exceeds {} characters", MAX_TAB_TITLE_CHARS));
        }
        if tab.text.chars().count() > MAX_TAB_TEXT_CHARS {
            return Err(format!("A tab holds at most {} characters", MAX_TAB_TEXT_CHARS));
        }
    }
    Ok(())
}

pub fn validate_pin(pin: &str) -> Result<(), String> {
    let n = pin.chars().count();
    if !(MIN_PIN_CHARS..=MAX_PIN_CHARS).contains(&n) {
        return Err(format!(
            "The PIN needs {} to {} characters",
            MIN_PIN_CHARS, MAX_PIN_CHARS
        ));
    }
    Ok(())
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 || !s.is_ascii() {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

fn pin_record(pin: &str) -> Result<PinRecord, String> {
    let salt = crypto::gen_salt();
    let key = crypto::derive_key(&crypto::hash_password(pin), &salt)
        .map_err(|e| format!("Could not set the PIN: {e}"))?;
    Ok(PinRecord {
        salt: to_hex(&salt),
        hash: to_hex(&key),
    })
}

fn pin_matches(record: &PinRecord, pin: &str) -> bool {
    let (Some(salt), Some(want)) = (from_hex(&record.salt), from_hex(&record.hash)) else {
        return false;
    };
    let Ok(key) = crypto::derive_key(&crypto::hash_password(pin), &salt) else {
        return false;
    };
    if key.len() != want.len() {
        return false;
    }
    key.iter().zip(want.iter()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// Nome de arquivo seguro para exportar a aba (`<título>.txt`).
pub fn export_file_name(title: &str) -> String {
    const FORBIDDEN: &str = "\\/:*?\"<>|";
    let cleaned: String = title
        .trim()
        .chars()
        .map(|c| if c.is_control() || FORBIDDEN.contains(c) { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim_matches(|c: char| c == '.' || c == ' ' || c == '_');
    let base = if cleaned.is_empty() { "Notes" } else { cleaned };
    format!("{base}.txt")
}

/// Teto de um `.txt` importado.
pub const MAX_IMPORT_BYTES: u64 = 2 * 1024 * 1024;

/// Bytes de um `.txt` viram texto: tira o BOM do UTF-8, aceita bytes soltos
/// (viram U+FFFD) e recusa o que não cabe numa aba.
pub fn decode_txt(bytes: &[u8]) -> Result<String, String> {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(bytes);
    let text = String::from_utf8_lossy(bytes).replace("\r\n", "\n");
    if text.chars().count() > MAX_TAB_TEXT_CHARS {
        return Err(format!("A note holds at most {} characters", MAX_TAB_TEXT_CHARS));
    }
    Ok(text)
}

/// Erros de PIN seguidos que não custam espera.
pub const PIN_FREE_TRIES: u32 = 5;
/// Teto da espera depois de erros seguidos.
pub const PIN_MAX_WAIT: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// A resposta durante a espera (chave do catálogo; nem o PIN certo abre).
pub const PIN_TOO_MANY_TRIES: &str = "Too many wrong PINs. Wait a moment and try again.";

/// A espera depois de `failures` erros seguidos: nada até 5, depois 30 s
/// dobrando a cada erro, até 15 min.
pub fn pin_backoff_wait(failures: u32) -> std::time::Duration {
    if failures < PIN_FREE_TRIES {
        return std::time::Duration::ZERO;
    }
    let doublings = (failures - PIN_FREE_TRIES).min(16);
    std::time::Duration::from_secs(30u64 << doublings).min(PIN_MAX_WAIT)
}

/// Erros de PIN seguidos e quando foi o último (só na memória: reabrir o app
/// zera, o que basta para uma trava de tela).
#[derive(Debug, Default)]
struct PinFailures {
    count: u32,
    last: Option<std::time::Instant>,
}

pub struct NotesStore {
    doc: Mutex<NotesDoc>,
    file_path: PathBuf,
    /// Aberto com PIN definido começa trancado; sem PIN nunca tranca.
    unlocked: AtomicBool,
    load_failed: AtomicBool,
    pin_failures: Mutex<PinFailures>,
}

impl NotesStore {
    pub fn new(path: PathBuf) -> Self {
        let store = Self {
            doc: Mutex::new(NotesDoc::default()),
            file_path: path,
            unlocked: AtomicBool::new(false),
            load_failed: AtomicBool::new(false),
            pin_failures: Mutex::new(PinFailures::default()),
        };
        if store.file_path.exists() && store.load_from_disk().is_err() {
            store.load_failed.store(true, Ordering::SeqCst);
        }
        store
    }

    fn load_from_disk(&self) -> Result<(), String> {
        let metadata = fs::metadata(&self.file_path)
            .map_err(|e| format!("Failed to read notes file metadata: {e}"))?;
        if metadata.len() > MAX_NOTES_FILE_BYTES {
            return Err("Notes file is too large".to_string());
        }
        let data = fs::read(&self.file_path).map_err(|e| format!("Failed to read notes file: {e}"))?;
        if data.is_empty() {
            return Ok(());
        }
        let parsed = serde_json::from_slice::<NotesDoc>(&data)
            .map_err(|e| format!("Failed to parse notes file: {e}"))?;
        validate_tabs(&parsed.tabs)?;
        *self.doc.lock().map_err(|e| e.to_string())? = parsed;
        Ok(())
    }

    fn save_to_disk(&self, doc: &NotesDoc) -> Result<(), String> {
        if self.load_failed.load(Ordering::SeqCst) {
            return Err(format!(
                "The notes file could not be read; refusing to overwrite it. Fix or restore {NOTES_FILE_NAME} and restart."
            ));
        }
        let bytes = serde_json::to_vec_pretty(doc).map_err(|e| format!("Failed to serialize notes: {e}"))?;
        let mut tmp = self.file_path.clone().into_os_string();
        tmp.push(".tmp");
        let tmp = PathBuf::from(tmp);
        fs::write(&tmp, bytes).map_err(|e| format!("Failed to write notes file: {e}"))?;
        fs::rename(&tmp, &self.file_path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Failed to write notes file: {e}")
        })
    }

    fn is_locked_for(&self, doc: &NotesDoc) -> bool {
        doc.pin.is_some() && !self.unlocked.load(Ordering::SeqCst)
    }

    pub fn view(&self) -> NotesView {
        let doc = self.doc.lock().map(|d| d.clone()).unwrap_or_default();
        let locked = self.is_locked_for(&doc);
        let tabs = if locked {
            doc.tabs
                .into_iter()
                .map(|t| NoteTab { text: String::new(), ..t })
                .collect()
        } else {
            doc.tabs
        };
        NotesView {
            tabs,
            active: doc.active,
            pin_set: doc.pin.is_some(),
            locked,
        }
    }

    /// Uma aba inteira, só destrancado (exportar .txt).
    pub fn tab(&self, id: &str) -> Result<NoteTab, String> {
        let doc = self.doc.lock().map_err(|e| e.to_string())?;
        if self.is_locked_for(&doc) {
            return Err("Notes are locked".to_string());
        }
        doc.tabs
            .iter()
            .find(|t| t.id == id)
            .cloned()
            .ok_or_else(|| "Tab not found".to_string())
    }

    /// Grava as abas (e qual está aberta). Trancado, recusa.
    pub fn save(&self, mut tabs: Vec<NoteTab>, active: String) -> Result<(), String> {
        for t in tabs.iter_mut() {
            t.title = t.title.trim().to_string();
        }
        validate_tabs(&tabs)?;
        let mut doc = self.doc.lock().map_err(|e| e.to_string())?;
        if self.is_locked_for(&doc) {
            return Err("Notes are locked".to_string());
        }
        let active = if tabs.iter().any(|t| t.id == active) {
            active
        } else {
            tabs[0].id.clone()
        };
        let next = NotesDoc {
            tabs,
            active,
            pin: doc.pin.clone(),
        };
        self.save_to_disk(&next)?;
        *doc = next;
        Ok(())
    }

    /// Confere `pin` contra o guardado respeitando a espera dos erros
    /// seguidos. `Err` = ainda na espera (nem confere). Conta erro e zera no acerto.
    fn check_pin_at(&self, record: &PinRecord, pin: &str, now: std::time::Instant) -> Result<bool, String> {
        let mut failures = self.pin_failures.lock().map_err(|e| e.to_string())?;
        let wait = pin_backoff_wait(failures.count);
        if let Some(last) = failures.last {
            if now.saturating_duration_since(last) < wait {
                return Err(PIN_TOO_MANY_TRIES.to_string());
            }
        }
        let ok = pin_matches(record, pin);
        if ok {
            *failures = PinFailures::default();
        } else {
            failures.count = failures.count.saturating_add(1);
            failures.last = Some(now);
        }
        Ok(ok)
    }

    /// Define o PIN (ou troca, informando o atual). Depois de definir, fica destrancado.
    pub fn set_pin(&self, pin: &str, current: Option<&str>) -> Result<(), String> {
        validate_pin(pin)?;
        let mut doc = self.doc.lock().map_err(|e| e.to_string())?;
        if let Some(record) = &doc.pin {
            let Some(current) = current else {
                return Err("Wrong PIN".to_string());
            };
            if !self.check_pin_at(record, current, std::time::Instant::now())? {
                return Err("Wrong PIN".to_string());
            }
        }
        let mut next = doc.clone();
        next.pin = Some(pin_record(pin)?);
        self.save_to_disk(&next)?;
        *doc = next;
        self.unlocked.store(true, Ordering::SeqCst);
        Ok(())
    }

    /// Tira o PIN (pede o atual). As notas continuam como estavam.
    pub fn clear_pin(&self, current: &str) -> Result<(), String> {
        let mut doc = self.doc.lock().map_err(|e| e.to_string())?;
        let Some(record) = &doc.pin else {
            return Ok(());
        };
        if !self.check_pin_at(record, current, std::time::Instant::now())? {
            return Err("Wrong PIN".to_string());
        }
        let mut next = doc.clone();
        next.pin = None;
        self.save_to_disk(&next)?;
        *doc = next;
        Ok(())
    }

    /// `Ok(true)` se o PIN confere (e destranca); `Err` durante a espera
    /// depois de erros seguidos (`PIN_TOO_MANY_TRIES`).
    pub fn unlock(&self, pin: &str) -> Result<bool, String> {
        self.unlock_at(pin, std::time::Instant::now())
    }

    pub fn unlock_at(&self, pin: &str, now: std::time::Instant) -> Result<bool, String> {
        let doc = self.doc.lock().map_err(|e| e.to_string())?;
        match &doc.pin {
            None => Ok(true),
            Some(record) => {
                let ok = self.check_pin_at(record, pin, now)?;
                if ok {
                    self.unlocked.store(true, Ordering::SeqCst);
                }
                Ok(ok)
            }
        }
    }

    pub fn lock(&self) {
        self.unlocked.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod notes_store_tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let n = COUNTER.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!(
                "ram-notes-{}-{}-{n}",
                std::process::id(),
                crate::unix_nanos()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn file(&self) -> PathBuf {
            self.0.join(NOTES_FILE_NAME)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn tab(id: &str, title: &str, text: &str) -> NoteTab {
        NoteTab {
            id: id.to_string(),
            title: title.to_string(),
            text: text.to_string(),
        }
    }

    #[test]
    fn missing_file_gives_one_empty_tab_and_no_pin() {
        let dir = TempDir::new();
        let v = NotesStore::new(dir.file()).view();
        assert_eq!(v.tabs.len(), 1);
        assert!(!v.pin_set && !v.locked);
    }

    #[test]
    fn save_is_read_back_by_a_new_store() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        store
            .save(vec![tab("a", " Trades ", "hi"), tab("b", "Todo", "x")], "b".into())
            .unwrap();
        let v = NotesStore::new(dir.file()).view();
        assert_eq!(v.tabs[0].title, "Trades");
        assert_eq!(v.tabs[0].text, "hi");
        assert_eq!(v.active, "b");
    }

    #[test]
    fn unknown_active_tab_falls_back_to_the_first() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        store.save(vec![tab("a", "A", "")], "zzz".into()).unwrap();
        assert_eq!(store.view().active, "a");
    }

    #[test]
    fn invalid_tabs_are_refused() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        assert!(store.save(vec![], "a".into()).is_err());
        assert!(store.save(vec![tab("a", "  ", "")], "a".into()).is_err());
        assert!(store.save(vec![tab("a b", "A", "")], "a".into()).is_err());
        assert!(store
            .save(vec![tab("a", "A", ""), tab("a", "B", "")], "a".into())
            .is_err());
        let long = "x".repeat(MAX_TAB_TEXT_CHARS + 1);
        assert!(store.save(vec![tab("a", "A", &long)], "a".into()).is_err());
        let many: Vec<NoteTab> = (0..=MAX_TABS).map(|i| tab(&format!("t{i}"), "T", "")).collect();
        assert!(store.save(many, "t0".into()).is_err());
    }

    #[test]
    fn unreadable_file_is_never_overwritten() {
        let dir = TempDir::new();
        fs::write(dir.file(), b"{ not json").unwrap();
        let store = NotesStore::new(dir.file());
        assert!(store.save(vec![tab("a", "A", "new")], "a".into()).is_err());
        assert_eq!(fs::read(dir.file()).unwrap(), b"{ not json");
    }

    #[test]
    fn pin_locks_hides_text_and_refuses_writes_until_unlocked() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        store.save(vec![tab("a", "A", "secret")], "a".into()).unwrap();
        store.set_pin("1234", None).unwrap();
        assert!(!store.view().locked, "set_pin leaves the notes open");

        let reopened = NotesStore::new(dir.file());
        let v = reopened.view();
        assert!(v.pin_set && v.locked);
        assert_eq!(v.tabs[0].title, "A");
        assert_eq!(v.tabs[0].text, "");
        assert!(reopened.save(vec![tab("a", "A", "")], "a".into()).is_err());
        assert!(reopened.tab("a").is_err());

        assert_eq!(reopened.unlock("0000"), Ok(false));
        assert!(reopened.view().locked);
        assert_eq!(reopened.unlock("1234"), Ok(true));
        assert_eq!(reopened.view().tabs[0].text, "secret");
        reopened.lock();
        assert!(reopened.view().locked);
    }

    /// Auditoria (05/12/2026): sem limite, o PIN de 4 dígitos cai na força
    /// bruta. Depois de 5 erros seguidos, uma espera que cresce; durante a
    /// espera nem o PIN certo abre. Quem conta é o backend.
    #[test]
    fn the_wait_after_wrong_pins_grows_and_has_a_ceiling() {
        use std::time::Duration;
        for n in 0..PIN_FREE_TRIES {
            assert_eq!(pin_backoff_wait(n), Duration::ZERO, "{n}");
        }
        assert_eq!(pin_backoff_wait(PIN_FREE_TRIES), Duration::from_secs(30));
        assert_eq!(pin_backoff_wait(PIN_FREE_TRIES + 1), Duration::from_secs(60));
        assert_eq!(pin_backoff_wait(PIN_FREE_TRIES + 2), Duration::from_secs(120));
        assert_eq!(pin_backoff_wait(PIN_FREE_TRIES + 40), PIN_MAX_WAIT);
    }

    #[test]
    fn five_wrong_pins_lock_out_even_the_right_one_until_the_wait_passes() {
        use std::time::{Duration, Instant};
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        store.set_pin("1234", None).unwrap();
        let reopened = NotesStore::new(dir.file());
        let t0 = Instant::now();
        for _ in 0..PIN_FREE_TRIES {
            assert_eq!(reopened.unlock_at("0000", t0), Ok(false));
        }
        let refused = reopened.unlock_at("1234", t0 + Duration::from_secs(1)).unwrap_err();
        assert_eq!(refused, PIN_TOO_MANY_TRIES);
        assert!(reopened.view().locked);
        // Passada a espera, o certo abre e zera a conta.
        assert_eq!(reopened.unlock_at("1234", t0 + Duration::from_secs(31)), Ok(true));
        reopened.lock();
        assert_eq!(reopened.unlock_at("0000", t0 + Duration::from_secs(32)), Ok(false));
        assert_eq!(reopened.unlock_at("1234", t0 + Duration::from_secs(33)), Ok(true));
    }

    #[test]
    fn changing_or_removing_the_pin_counts_wrong_tries_too() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        store.set_pin("1234", None).unwrap();
        for _ in 0..PIN_FREE_TRIES {
            assert_eq!(store.clear_pin("0000").unwrap_err(), "Wrong PIN");
        }
        assert_eq!(store.clear_pin("1234").unwrap_err(), PIN_TOO_MANY_TRIES);
        assert_eq!(store.set_pin("5678", Some("1234")).unwrap_err(), PIN_TOO_MANY_TRIES);
        assert!(store.view().pin_set);
    }

    #[test]
    fn the_pin_is_not_stored_in_clear() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        store.set_pin("987654", None).unwrap();
        let raw = fs::read_to_string(dir.file()).unwrap();
        assert!(!raw.contains("987654"));
    }

    #[test]
    fn changing_or_clearing_the_pin_needs_the_current_one() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        store.save(vec![tab("a", "A", "keep")], "a".into()).unwrap();
        store.set_pin("1111", None).unwrap();
        assert!(store.set_pin("2222", None).is_err());
        assert!(store.set_pin("2222", Some("9999")).is_err());
        assert!(store.clear_pin("9999").is_err());
        store.set_pin("2222", Some("1111")).unwrap();
        assert_eq!(store.unlock("2222"), Ok(true));
        store.clear_pin("2222").unwrap();
        let v = NotesStore::new(dir.file()).view();
        assert!(!v.pin_set && !v.locked);
        assert_eq!(v.tabs[0].text, "keep");
    }

    #[test]
    fn short_or_long_pins_are_refused() {
        let dir = TempDir::new();
        let store = NotesStore::new(dir.file());
        assert!(store.set_pin("123", None).is_err());
        assert!(store.set_pin(&"1".repeat(MAX_PIN_CHARS + 1), None).is_err());
    }

    #[test]
    fn decode_txt_strips_bom_and_crlf_and_refuses_huge_files() {
        assert_eq!(decode_txt(b"\xEF\xBB\xBFhi\r\nyo").unwrap(), "hi\nyo");
        assert!(decode_txt(&vec![b'a'; MAX_TAB_TEXT_CHARS + 1]).is_err());
        assert!(decode_txt(b"ok\xFF").unwrap().starts_with("ok"));
    }

    #[test]
    fn the_notes_file_is_part_of_the_backup_and_asks_for_a_restart_when_restored() {
        assert!(crate::data::settings::DATA_FILES.contains(&NOTES_FILE_NAME));
        assert_eq!(
            crate::data::settings::get_notes_path().file_name().unwrap(),
            NOTES_FILE_NAME
        );
        assert!(
            !crate::restart_reasons_for(&[NOTES_FILE_NAME.to_string()]).is_empty(),
            "restoring RAMNotes.json must say the app needs a restart"
        );
    }

    #[test]
    fn export_names_are_safe() {
        assert_eq!(export_file_name("Trades"), "Trades.txt");
        assert_eq!(export_file_name("a/b:c"), "a_b_c.txt");
        assert_eq!(export_file_name("  ..  "), "Notes.txt");
        assert_eq!(export_file_name(""), "Notes.txt");
    }
}

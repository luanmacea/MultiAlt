//! The Nexus script library (01/12/2026): named Lua scripts the Control tab edits in tabs, runs on the ticked
//! accounts and attaches to accounts to run when they connect (`AutoScripts` in the control list). Saved as a
//! pretty-printed JSON array in `NexusScripts.json`, next to `AccountControlData.json`.
//!
//! Same care as the control list: a file that exists but cannot be read is copied to `NexusScripts.json.bak` and
//! never written over until it is fixed or removed. While it cannot be read the library is empty and every change is
//! refused, so the old free-text Auto execute of each account keeps running (nothing is migrated away from it).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusScript {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub content: String,
}

enum FileState {
    Missing,
    Scripts(Vec<NexusScript>),
    Unreadable(String),
}

fn read_file(path: &Path) -> FileState {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return FileState::Missing,
        Err(e) => return FileState::Unreadable(e.to_string()),
    };
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(e) => return FileState::Unreadable(e.to_string()),
    };
    let text = text.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        return FileState::Missing;
    }
    match serde_json::from_str::<Vec<NexusScript>>(text) {
        Ok(scripts) => FileState::Scripts(scripts),
        Err(e) => FileState::Unreadable(e.to_string()),
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "NexusScripts.json".to_string())
}

fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".bak");
    path.with_file_name(name)
}

/// A name nobody can confuse with another script: trimmed, never empty.
fn clean_name(name: &str) -> String {
    let name = name.trim();
    if name.is_empty() {
        "Script".to_string()
    } else {
        name.chars().take(80).collect()
    }
}

pub(super) struct ScriptLibrary {
    path: PathBuf,
    scripts: Vec<NexusScript>,
    unreadable: bool,
}

impl ScriptLibrary {
    /// Reads the library. Reading never writes the file itself.
    pub fn load(path: PathBuf) -> Self {
        let mut library = ScriptLibrary { path, scripts: Vec::new(), unreadable: false };
        match read_file(&library.path) {
            FileState::Missing => {}
            FileState::Scripts(scripts) => library.scripts = scripts,
            FileState::Unreadable(reason) => {
                eprintln!("[nexus] {} could not be read: {reason}", library.path.display());
                library.unreadable = true;
                if let Err(e) = std::fs::copy(&library.path, backup_path(&library.path)) {
                    eprintln!("[nexus] could not keep a copy of {}: {e}", library.path.display());
                }
            }
        }
        library
    }

    pub fn is_readable(&self) -> bool {
        !self.unreadable
    }

    fn problem(&self) -> String {
        let name = file_name(&self.path);
        format!(
            "{name} could not be read, so changes to the Nexus scripts are not saved. A copy was kept as {name}.bak. Fix or delete {name}, then try again."
        )
    }

    /// Before a change: an unreadable file is read again (fixed or gone → usable; still broken → refused).
    fn ensure_writable(&mut self) -> Result<(), String> {
        if !self.unreadable {
            return Ok(());
        }
        match read_file(&self.path) {
            FileState::Missing => {
                self.unreadable = false;
                Ok(())
            }
            FileState::Scripts(scripts) => {
                self.scripts = scripts;
                self.unreadable = false;
                Ok(())
            }
            FileState::Unreadable(_) => Err(self.problem()),
        }
    }

    fn save(&self) -> Result<(), String> {
        let text = serde_json::to_string_pretty(&self.scripts).map_err(|e| e.to_string())?;
        if let Some(dir) = self.path.parent() {
            if !dir.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(dir);
            }
        }
        let mut tmp_name = self.path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
        tmp_name.push(".tmp");
        let tmp = self.path.with_file_name(tmp_name);
        std::fs::write(&tmp, text).map_err(|e| format!("Failed to save {}: {e}", file_name(&self.path)))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            format!("Failed to save {}: {e}", file_name(&self.path))
        })
    }

    /// Applies `change` and saves; a failed save puts the list back as it was.
    fn change<T>(&mut self, change: impl FnOnce(&mut Vec<NexusScript>) -> Result<T, String>) -> Result<T, String> {
        self.ensure_writable()?;
        let before = self.scripts.clone();
        let out = change(&mut self.scripts)?;
        if let Err(e) = self.save() {
            self.scripts = before;
            return Err(e);
        }
        Ok(out)
    }

    fn new_id(&self) -> String {
        let base = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let mut n = 0u32;
        loop {
            let id = format!("s{base}{n:02}");
            if !self.scripts.iter().any(|s| s.id == id) {
                return id;
            }
            n += 1;
        }
    }

    pub fn list(&self) -> Vec<NexusScript> {
        self.scripts.clone()
    }

    pub fn content_of(&self, id: &str) -> Option<String> {
        self.scripts.iter().find(|s| s.id == id).map(|s| s.content.clone())
    }

    /// Creates a script (`id` empty) or rewrites the one with that id. An id that is not in the library is created
    /// with that id, so a script the page still shows is never lost.
    pub fn save_script(&mut self, id: Option<&str>, name: &str, content: &str) -> Result<NexusScript, String> {
        let id = id.map(str::trim).filter(|id| !id.is_empty()).map(str::to_string).unwrap_or_else(|| self.new_id());
        let script = NexusScript { id: id.clone(), name: clean_name(name), content: content.to_string() };
        self.change(|scripts| {
            match scripts.iter_mut().find(|s| s.id == id) {
                Some(found) => *found = script.clone(),
                None => scripts.push(script.clone()),
            }
            Ok(script)
        })
    }

    pub fn delete(&mut self, id: &str) -> Result<bool, String> {
        self.change(|scripts| {
            let before = scripts.len();
            scripts.retain(|s| s.id != id);
            Ok(scripts.len() != before)
        })
    }
}

#[cfg(test)]
mod nexus_script_library_tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static N: AtomicU32 = AtomicU32::new(0);

    fn temp(tag: &str) -> PathBuf {
        let n = N.fetch_add(1, Ordering::SeqCst);
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
        std::env::temp_dir().join(format!("nexus-scripts-{tag}-{nanos}-{n}.json"))
    }

    fn cleanup(path: &Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(backup_path(path));
    }

    #[test]
    fn creates_rewrites_and_deletes_scripts_and_reads_them_back() {
        let path = temp("crud");
        let mut library = ScriptLibrary::load(path.clone());
        let farm = library.save_script(None, "  Farm  ", "print(1)").unwrap();
        assert_eq!(farm.name, "Farm");
        let other = library.save_script(None, "", "x()").unwrap();
        assert_eq!(other.name, "Script");
        assert_ne!(farm.id, other.id);
        library.save_script(Some(&farm.id), "Farm v2", "print(2)").unwrap();

        let reread = ScriptLibrary::load(path.clone());
        assert_eq!(reread.content_of(&farm.id).as_deref(), Some("print(2)"));
        assert_eq!(reread.list().len(), 2);

        assert!(library.delete(&other.id).unwrap());
        assert!(!library.delete(&other.id).unwrap());
        assert_eq!(ScriptLibrary::load(path.clone()).list().len(), 1);
        cleanup(&path);
    }

    #[test]
    fn an_unreadable_library_is_kept_aside_and_never_overwritten() {
        let path = temp("broken");
        std::fs::write(&path, "[{\"id\": \"keep\", ").unwrap();
        let mut library = ScriptLibrary::load(path.clone());
        assert!(!library.is_readable());
        assert!(library.list().is_empty());
        assert_eq!(std::fs::read_to_string(backup_path(&path)).unwrap(), "[{\"id\": \"keep\", ");
        assert!(library.save_script(None, "New", "x").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[{\"id\": \"keep\", ");

        std::fs::remove_file(&path).unwrap();
        assert!(library.save_script(None, "New", "x").is_ok(), "a deleted file frees the library");
        cleanup(&path);
    }
}

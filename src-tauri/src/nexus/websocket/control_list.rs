//! The Nexus control list: which usernames may connect, and the options the
//! user (or the client itself) set for each one. Saved as a pretty-printed JSON
//! array in `AccountControlData.json`; the connection state is never saved.
//!
//! A file that exists but cannot be read is the user's data, not garbage: it is
//! copied to `AccountControlData.json.bak` and nothing is written over it until
//! it is fixed or removed (each refused change says why).

use serde::{Serialize, Deserialize};
use std::path::{PathBuf, Path};

/// Seconds used when the file (or a new account) does not say otherwise.
pub(super) const DEFAULT_RELAUNCH_DELAY: f64 = 30.0;

fn default_relaunch_delay() -> f64 {
    DEFAULT_RELAUNCH_DELAY
}

/// One account as stored on disk.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct SavedAccount {
    pub username: String,
    #[serde(default)]
    pub auto_execute: String,
    #[serde(default)]
    pub place_id: i64,
    #[serde(default)]
    pub job_id: String,
    #[serde(default = "default_relaunch_delay")]
    pub relaunch_delay: f64,
    #[serde(default)]
    pub auto_relaunch: bool,
    #[serde(default)]
    pub is_checked: bool,
    /// Scripts of the library (`NexusScripts.json`, by id) that run when this account connects, in order
    /// (01/12/2026). Written only when there is one, so a file without them reads as before.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub auto_scripts: Vec<String>,
}

impl SavedAccount {
    fn named(username: &str) -> Self {
        SavedAccount {
            username: username.to_string(),
            auto_execute: String::new(),
            place_id: 0,
            job_id: String::new(),
            relaunch_delay: DEFAULT_RELAUNCH_DELAY,
            auto_relaunch: false,
            is_checked: false,
            auto_scripts: Vec::new(),
        }
    }
}

/// What the page (and `commands/reconnect.rs`) see of an account.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountView {
    pub username: String,
    #[serde(default)]
    pub auto_execute: String,
    #[serde(default)]
    pub place_id: i64,
    #[serde(default)]
    pub job_id: String,
    #[serde(default = "default_relaunch_delay")]
    pub relaunch_delay: f64,
    #[serde(default)]
    pub auto_relaunch: bool,
    #[serde(default)]
    pub is_checked: bool,
    /// The library scripts (ids) that run when the account connects.
    #[serde(default)]
    pub auto_scripts: Vec<String>,
    /// `Online` / `Offline`. Ignored when it comes back from the page.
    #[serde(default)]
    pub status: String,
    /// The JobId the connected client reported. Ignored when it comes back.
    #[serde(default)]
    pub in_game_job_id: String,
}

struct Entry {
    saved: SavedAccount,
    online: bool,
    in_game_job_id: String,
}

impl Entry {
    fn offline(saved: SavedAccount) -> Self {
        Entry { saved, online: false, in_game_job_id: String::new() }
    }

    fn view(&self) -> AccountView {
        let s = &self.saved;
        AccountView {
            username: s.username.clone(),
            auto_execute: s.auto_execute.clone(),
            place_id: s.place_id,
            job_id: s.job_id.clone(),
            relaunch_delay: s.relaunch_delay,
            auto_relaunch: s.auto_relaunch,
            is_checked: s.is_checked,
            auto_scripts: s.auto_scripts.clone(),
            status: if self.online { "Online" } else { "Offline" }.to_string(),
            in_game_job_id: self.in_game_job_id.clone(),
        }
    }
}

enum FileState {
    Missing,
    Accounts(Vec<SavedAccount>),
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
    // An empty file holds nothing to lose.
    if text.trim().is_empty() {
        return FileState::Missing;
    }
    match serde_json::from_str::<Vec<SavedAccount>>(text) {
        Ok(accounts) => FileState::Accounts(accounts),
        Err(e) => FileState::Unreadable(e.to_string()),
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "AccountControlData.json".to_string())
}

pub(super) fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".bak");
    path.with_file_name(name)
}

pub(super) struct ControlList {
    path: PathBuf,
    entries: Vec<Entry>,
    /// Set while the file on disk could not be read: writing would lose it.
    unreadable: bool,
}

impl ControlList {
    /// Reads the list. Reading never writes the file itself.
    pub fn load(path: PathBuf) -> Self {
        let mut list = ControlList { path, entries: Vec::new(), unreadable: false };
        match read_file(&list.path) {
            FileState::Missing => {}
            FileState::Accounts(accounts) => {
                list.entries = accounts.into_iter().map(Entry::offline).collect();
            }
            FileState::Unreadable(reason) => {
                eprintln!("[nexus] {} could not be read: {reason}", list.path.display());
                list.unreadable = true;
                // Copy, never move: the user's file stays where it was.
                if let Err(e) = std::fs::copy(&list.path, backup_path(&list.path)) {
                    eprintln!("[nexus] could not keep a copy of {}: {e}", list.path.display());
                }
            }
        }
        list
    }

    /// The message a refused change gives while the file cannot be read.
    pub fn problem(&self) -> Option<String> {
        if !self.unreadable {
            return None;
        }
        let name = file_name(&self.path);
        Some(format!(
            "{name} could not be read, so changes to the Nexus account list are not saved. A copy was kept as {name}.bak. Fix or delete {name}, then try again."
        ))
    }

    /// Before any change: a file that was unreadable is read again. Fixed →
    /// its accounts are taken (online state kept); gone → the list starts
    /// empty; still broken → the change is refused.
    fn ensure_writable(&mut self) -> Result<(), String> {
        if !self.unreadable {
            return Ok(());
        }
        match read_file(&self.path) {
            FileState::Missing => {
                self.unreadable = false;
                Ok(())
            }
            FileState::Accounts(accounts) => {
                let previous = std::mem::take(&mut self.entries);
                self.entries = accounts
                    .into_iter()
                    .map(|saved| {
                        match previous.iter().find(|e| e.saved.username == saved.username) {
                            Some(old) => Entry { saved, online: old.online, in_game_job_id: old.in_game_job_id.clone() },
                            None => Entry::offline(saved),
                        }
                    })
                    .collect();
                self.unreadable = false;
                Ok(())
            }
            FileState::Unreadable(_) => Err(self.problem().unwrap_or_default()),
        }
    }

    fn save(&self) -> Result<(), String> {
        let saved: Vec<&SavedAccount> = self.entries.iter().map(|e| &e.saved).collect();
        let text = serde_json::to_string_pretty(&saved).map_err(|e| e.to_string())?;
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

    /// Applies `change` and saves, unless the file must not be written.
    fn change(&mut self, change: impl FnOnce(&mut Vec<Entry>) -> Result<(), String>) -> Result<(), String> {
        self.ensure_writable()?;
        change(&mut self.entries)?;
        self.save()
    }

    pub fn views(&self) -> Vec<AccountView> {
        self.entries.iter().map(Entry::view).collect()
    }

    pub fn contains(&self, username: &str) -> bool {
        self.entries.iter().any(|e| e.saved.username == username)
    }

    /// The name on the list that `username` stands for. Roblox usernames ignore case (`alice` is `Alice`), so a
    /// client that sends its name in another case is still that account (ideia 70, 02/12/2026). An exact match wins
    /// over one that only differs in case.
    pub fn listed_name(&self, username: &str) -> Option<String> {
        self.entries
            .iter()
            .find(|e| e.saved.username == username)
            .or_else(|| self.entries.iter().find(|e| e.saved.username.eq_ignore_ascii_case(username)))
            .map(|e| e.saved.username.clone())
    }

    /// What runs when `username` connects: the old free text (kept until it is migrated, or forever while the
    /// library cannot be read) and the library scripts it uses.
    pub fn auto_parts(&self, username: &str) -> Option<(String, Vec<String>)> {
        self.entries
            .iter()
            .find(|e| e.saved.username == username)
            .map(|e| (e.saved.auto_execute.clone(), e.saved.auto_scripts.clone()))
    }

    /// Accounts that still have Auto execute as free text (the format before the script library).
    pub fn legacy_auto_executes(&self) -> Vec<(String, String)> {
        self.entries
            .iter()
            .filter(|e| !e.saved.auto_execute.trim().is_empty())
            .map(|e| (e.saved.username.clone(), e.saved.auto_execute.clone()))
            .collect()
    }

    /// The free text of `username` became the library script `id`: the account uses the script and the text goes,
    /// in one save. Only when the text is still exactly `text` (nothing typed in between is lost), and running it
    /// twice changes nothing.
    pub fn adopt_migrated(&mut self, username: &str, id: &str, text: &str) -> Result<(), String> {
        self.change(|entries| {
            if let Some(entry) = entries.iter_mut().find(|e| e.saved.username == username) {
                let s = &mut entry.saved;
                if s.auto_execute == text {
                    if !s.auto_scripts.iter().any(|known| known == id) {
                        s.auto_scripts.push(id.to_string());
                    }
                    s.auto_execute.clear();
                }
            }
            Ok(())
        })
    }

    /// The scripts (ids, in order) that `username` runs on connect, seen from the account's side.
    pub fn set_account_scripts(&mut self, username: &str, ids: &[String]) -> Result<(), String> {
        self.change(|entries| {
            if let Some(entry) = entries.iter_mut().find(|e| e.saved.username == username) {
                let mut unique: Vec<String> = Vec::new();
                for id in ids {
                    if !unique.contains(id) {
                        unique.push(id.clone());
                    }
                }
                entry.saved.auto_scripts = unique;
            }
            Ok(())
        })
    }

    /// The script `id` runs on connect for exactly `usernames` (the list seen from the script's side).
    pub fn set_script_accounts(&mut self, id: &str, usernames: &[String]) -> Result<(), String> {
        self.change(|entries| {
            for entry in entries.iter_mut() {
                let s = &mut entry.saved;
                let wanted = usernames.contains(&s.username);
                let has = s.auto_scripts.iter().any(|known| known == id);
                if wanted && !has {
                    s.auto_scripts.push(id.to_string());
                } else if !wanted && has {
                    s.auto_scripts.retain(|known| known != id);
                }
            }
            Ok(())
        })
    }

    /// A deleted script stops running on every account.
    pub fn drop_script(&mut self, id: &str) -> Result<(), String> {
        if !self.entries.iter().any(|e| e.saved.auto_scripts.iter().any(|known| known == id)) {
            return Ok(());
        }
        self.change(|entries| {
            for entry in entries.iter_mut() {
                entry.saved.auto_scripts.retain(|known| known != id);
            }
            Ok(())
        })
    }

    /// Names that are ticked and have a client connected.
    pub fn ticked_online(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|e| e.saved.is_checked && e.online)
            .map(|e| e.saved.username.clone())
            .collect()
    }

    pub fn set_online(&mut self, username: &str, job_id: &str) {
        for entry in self.entries.iter_mut().filter(|e| e.saved.username == username) {
            entry.online = true;
            entry.in_game_job_id = job_id.to_string();
        }
    }

    pub fn set_offline(&mut self, username: &str) {
        for entry in self.entries.iter_mut().filter(|e| e.saved.username == username) {
            entry.online = false;
            entry.in_game_job_id.clear();
        }
    }

    pub fn set_all_offline(&mut self) {
        for entry in &mut self.entries {
            entry.online = false;
            entry.in_game_job_id.clear();
        }
    }

    pub fn add(&mut self, username: &str) -> Result<(), String> {
        self.change(|entries| {
            if entries.iter().any(|e| e.saved.username.eq_ignore_ascii_case(username)) {
                return Err(format!("{username} is already in the control list"));
            }
            entries.push(Entry::offline(SavedAccount::named(username)));
            Ok(())
        })
    }

    pub fn remove(&mut self, usernames: &[String]) -> Result<(), String> {
        self.change(|entries| {
            entries.retain(|e| !usernames.contains(&e.saved.username));
            Ok(())
        })
    }

    /// Takes only the options the user edits in the account panel; status and JobId are ours. The tick
    /// (`set_ticked`) and the scripts that run on connect (`set_account_scripts`, `set_script_accounts`) have their
    /// own writes since 02/12/2026: a panel save with a stale copy of the account undid a tick or a script choice
    /// made just before (audit B3/R2).
    pub fn update(&mut self, view: &AccountView) -> Result<(), String> {
        self.change(|entries| {
            if let Some(entry) = entries.iter_mut().find(|e| e.saved.username == view.username) {
                let s = &mut entry.saved;
                s.auto_execute = view.auto_execute.clone();
                s.place_id = view.place_id;
                s.job_id = view.job_id.clone();
                s.relaunch_delay = view.relaunch_delay;
                s.auto_relaunch = view.auto_relaunch;
            }
            Ok(())
        })
    }

    /// Exactly `usernames` end up ticked (the accounts commands go to); every other one is unticked. One save for the
    /// whole list: the Control tab ticks ranges and "all" in one go (01/12/2026), and one call per account was slow.
    pub fn set_ticked(&mut self, usernames: &[String]) -> Result<(), String> {
        self.change(|entries| {
            for entry in entries.iter_mut() {
                entry.saved.is_checked = usernames.contains(&entry.saved.username);
            }
            Ok(())
        })
    }

    /// A change asked by the connected client of `username`.
    pub fn edit(&mut self, username: &str, edit: impl FnOnce(&mut SavedAccount)) -> Result<(), String> {
        if !self.contains(username) {
            return Ok(());
        }
        self.change(|entries| {
            if let Some(entry) = entries.iter_mut().find(|e| e.saved.username == username) {
                edit(&mut entry.saved);
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod nexus_control_file_tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static N: AtomicU32 = AtomicU32::new(0);

    fn temp(tag: &str) -> PathBuf {
        let n = N.fetch_add(1, Ordering::SeqCst);
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
        std::env::temp_dir().join(format!("nexus-list-{tag}-{nanos}-{n}.json"))
    }

    fn cleanup(path: &Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(backup_path(path));
    }

    #[test]
    fn an_unreadable_file_is_copied_aside_and_never_overwritten() {
        let path = temp("broken");
        std::fs::write(&path, "[{\"Username\": \"keep_me\", ").unwrap();
        let mut list = ControlList::load(path.clone());
        assert!(list.views().is_empty());
        assert_eq!(std::fs::read_to_string(backup_path(&path)).unwrap(), "[{\"Username\": \"keep_me\", ");

        let refused = list.add("new_alt").unwrap_err();
        assert!(refused.contains("could not be read"), "{refused}");
        assert!(refused.contains(".bak"), "{refused}");
        assert!(list.update(&AccountView {
            username: "x".into(),
            auto_execute: String::new(),
            place_id: 0,
            job_id: String::new(),
            relaunch_delay: 30.0,
            auto_relaunch: false,
            is_checked: false,
            auto_scripts: Vec::new(),
            status: String::new(),
            in_game_job_id: String::new(),
        })
        .is_err());
        assert!(list.remove(&["x".to_string()]).is_err());
        assert!(list.views().is_empty(), "a refused change does not apply in memory either");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[{\"Username\": \"keep_me\", ");
        assert!(list.problem().is_some());
        cleanup(&path);
    }

    #[test]
    fn set_ticked_leaves_exactly_the_given_accounts_ticked_in_one_save() {
        let path = temp("ticked");
        let mut list = ControlList::load(path.clone());
        for name in ["ana", "bia", "caio"] {
            list.add(name).unwrap();
        }
        list.set_ticked(&["ana".to_string(), "caio".to_string()]).unwrap();
        let ticked: Vec<_> = list.views().into_iter().filter(|v| v.is_checked).map(|v| v.username).collect();
        assert_eq!(ticked, vec!["ana".to_string(), "caio".to_string()]);
        let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved[1]["IsChecked"], serde_json::json!(false));
        assert_eq!(saved[2]["IsChecked"], serde_json::json!(true));

        list.set_ticked(&[]).unwrap();
        assert!(list.views().iter().all(|v| !v.is_checked));
        cleanup(&path);
    }

    #[test]
    fn a_fixed_file_is_taken_back_before_the_next_change() {
        let path = temp("fixed");
        std::fs::write(&path, "not json").unwrap();
        let mut list = ControlList::load(path.clone());
        std::fs::write(&path, r#"[{"Username":"keep_me","PlaceId":5}]"#).unwrap();

        list.add("new_alt").unwrap();
        let names: Vec<_> = list.views().into_iter().map(|v| v.username).collect();
        assert_eq!(names, vec!["keep_me".to_string(), "new_alt".to_string()]);
        let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved[0]["PlaceId"], serde_json::json!(5));
        assert!(list.problem().is_none());
        cleanup(&path);
    }

    #[test]
    fn a_removed_file_lets_changes_through_again() {
        let path = temp("removed");
        std::fs::write(&path, "{").unwrap();
        let mut list = ControlList::load(path.clone());
        assert!(list.add("a").is_err());
        std::fs::remove_file(&path).unwrap();
        list.add("a").unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("\"Username\": \"a\""));
        // The copy of the broken file is still there for the user.
        assert_eq!(std::fs::read_to_string(backup_path(&path)).unwrap(), "{");
        cleanup(&path);
    }

    #[test]
    fn an_empty_file_is_an_empty_list_and_can_be_written() {
        let path = temp("empty");
        std::fs::write(&path, "  \n").unwrap();
        let mut list = ControlList::load(path.clone());
        assert!(list.problem().is_none());
        assert!(!backup_path(&path).exists());
        list.add("a").unwrap();
        cleanup(&path);
    }
}

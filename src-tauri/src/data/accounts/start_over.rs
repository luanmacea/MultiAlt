// "Forgot password? Start over" da tela de senha (28/11/2026).
//
// Quem esqueceu a senha do Password lock ficava preso: a senha não se recupera
// (não existe chave mestra, de propósito), desinstalar pelo Windows mantém a
// pasta de dados e a reinstalação pedia a mesma senha para sempre. O recomeço
// **renomeia** o cofre trancado (nunca apaga) e o app volta à tela do primeiro
// uso, sem contas. Settings, temas, histórico e os backups ficam onde estão.
// Ver "Esqueci a senha" em docs/features/accounts.md.

/// O que o recomeço tirou do lugar, para a tela dizer onde ficou.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartOverOutcome {
    /// O `AccountData.json` trancado, com o nome novo (caminho completo).
    pub locked_file: String,
    /// Tudo o que foi renomeado, o cofre por último.
    pub moved: Vec<String>,
}

/// O carimbo do nome novo: `AAAA-MM-DD-HHMMSS`, hora local.
fn start_over_stamp(now: chrono::DateTime<chrono::Local>) -> String {
    now.format("%Y-%m-%d-%H%M%S").to_string()
}

/// Os três destinos de um recomeço: o cofre, o `.key` e o `.json.bak`, com o
/// mesmo nome-base (`AccountData.locked-<carimbo>[-n]`). O `.key` sai de
/// `key_file_path_for` sobre o cofre renomeado, então o par continua sendo um
/// par: renomear os dois de volta devolve o cofre como era.
fn start_over_targets(vault: &std::path::Path, base: &str) -> [PathBuf; 3] {
    let json = vault.with_file_name(format!("{base}.json"));
    let key = crate::data::vault_key::key_file_path_for(&json);
    let bak = json.with_extension(AccountStore::PLAIN_BACKUP_EXTENSION);
    [json, key, bak]
}

/// O primeiro nome-base livre: nenhum dos três destinos pode existir (nada é
/// gravado por cima). Dois recomeços no mesmo segundo ganham `-2`, `-3`...
fn free_start_over_targets(vault: &std::path::Path, stamp: &str) -> Result<[PathBuf; 3], String> {
    let stem = vault
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("AccountData");
    for n in 1..=999u32 {
        let base = if n == 1 {
            format!("{stem}.locked-{stamp}")
        } else {
            format!("{stem}.locked-{stamp}-{n}")
        };
        let targets = start_over_targets(vault, &base);
        if targets.iter().all(|t| !t.exists()) {
            return Ok(targets);
        }
    }
    Err("No free name was found to set the locked account file aside; nothing was moved.".to_string())
}

/// Renomeia sem nunca escrever por cima (o `fs::rename` do Windows substitui o
/// destino). Mesma pasta: a troca de nome é atômica.
fn rename_without_overwrite(from: &std::path::Path, to: &std::path::Path) -> Result<(), String> {
    if to.exists() {
        return Err(format!("{} already exists; nothing was overwritten.", to.display()));
    }
    fs::rename(from, to).map_err(|e| format!("Could not rename {} to {}: {e}", from.display(), to.display()))
}

impl AccountStore {
    /// Põe o cofre trancado de lado e recomeça do zero (ver o topo do arquivo).
    ///
    /// Só age com o cofre **trancado** (cifrado e nada em memória que o abra):
    /// com as contas abertas não há o que recomeçar, e um clique perdido não
    /// pode tirar do lugar o arquivo que está em uso.
    ///
    /// Move, com o mesmo carimbo, o que faria o próximo início pedir a senha
    /// velha ou perder dado:
    /// - o `.json.bak` (cópia em texto puro de antes da criptografia): uma
    ///   migração futura o sobrescreveria, e ele pode ter as contas de antes;
    /// - o `AccountData.key`, se houver: sem o cofre ao lado, o próximo início
    ///   sortearia uma chave nova **por cima** dele;
    /// - o cofre, por último. Morrer antes dele deixa o cofre no lugar (a tela
    ///   de senha de novo) e o resto já de lado, nada perdido.
    ///
    /// Nada é apagado; a pasta de backups não é tocada. Depois, a memória é a
    /// de uma instalação nova (`load` sobre arquivo ausente: chave do aparelho).
    pub fn start_over_forgotten_password(
        &self,
        now: chrono::DateTime<chrono::Local>,
    ) -> Result<StartOverOutcome, String> {
        if !self.needs_password()? {
            return Err("The accounts are not locked; there is nothing to start over.".to_string());
        }
        let [json_to, key_to, bak_to] = free_start_over_targets(&self.file_path, &start_over_stamp(now))?;
        let steps = [
            (self.file_path.with_extension(Self::PLAIN_BACKUP_EXTENSION), bak_to),
            (self.vault_key_path(), key_to),
            (self.file_path.clone(), json_to.clone()),
        ];

        let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
        for (from, to) in steps {
            let is_vault = from == self.file_path;
            if !is_vault && !from.exists() {
                continue;
            }
            if let Err(e) = rename_without_overwrite(&from, &to) {
                // Desfaz o que já foi: ou recomeça inteiro, ou fica como estava.
                for (back_to, back_from) in done.iter().rev() {
                    let _ = rename_without_overwrite(back_from, back_to);
                }
                return Err(e);
            }
            done.push((from, to));
        }

        // Os avisos falavam do cofre que saiu; a faixa recomeça limpa.
        self.clear_key_warning();
        if let Err(e) = self.load() {
            // Chave nova que não pôde ser criada: o aviso já está na faixa, e o
            // app segue sem contas (o caminho degradado de sempre).
            eprintln!("Start over: the new account file could not be prepared: {e}");
        }

        Ok(StartOverOutcome {
            locked_file: json_to.display().to_string(),
            moved: done.iter().map(|(_, to)| to.display().to_string()).collect(),
        })
    }
}

/// "Forgot password? Start over": põe o `AccountData.json` trancado de lado
/// (renomeado, nunca apagado) e o app recomeça sem contas. Só age com o cofre
/// trancado — é a tela de senha que chama.
#[tauri::command]
pub fn start_over_forgotten_password(
    state: tauri::State<'_, AccountStore>,
) -> Result<StartOverOutcome, String> {
    state.start_over_forgotten_password(chrono::Local::now())
}

#[cfg(test)]
mod start_over_tests {
    use super::*;
    use chrono::TimeZone;

    struct Dir(PathBuf);

    impl Dir {
        fn new(tag: &str) -> Self {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let clock = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos());
            let dir = std::env::temp_dir().join(format!("ram-start-over-{tag}-{clock}-{n}"));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn vault(&self) -> PathBuf {
            self.0.join("AccountData.json")
        }
        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(&self.0)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn at(h: u32, m: u32, s: u32) -> chrono::DateTime<chrono::Local> {
        chrono::Local.with_ymd_and_hms(2026, 11, 28, h, m, s).unwrap()
    }

    /// Um cofre de senha de verdade, com uma conta e senha guardada, e a tela
    /// de senha na frente (o boot: `load` falha, nada em memória).
    fn locked_vault(dir: &Dir) -> (Vec<u8>, AccountStore) {
        let maker = AccountStore::new(dir.vault());
        maker.load().unwrap();
        let mut a = Account::new("cookie".into(), "kept".into(), 77);
        a.replace_password("saved-pw");
        maker.add(a).unwrap();
        maker.set_password(Some("forgotten password")).unwrap();
        assert!(!dir.vault().with_extension("key").exists(), "a password vault has no .key");
        let bytes = fs::read(dir.vault()).unwrap();

        let boot = AccountStore::new(dir.vault());
        assert!(boot.load().is_err());
        assert!(boot.needs_password().unwrap());
        (bytes, boot)
    }

    #[test]
    fn the_locked_file_is_renamed_with_the_same_bytes_and_still_opens_with_the_old_password() {
        let dir = Dir::new("rename");
        let (bytes, store) = locked_vault(&dir);

        let outcome = store.start_over_forgotten_password(at(9, 5, 7)).unwrap();
        let locked = dir.file("AccountData.locked-2026-11-28-090507.json");
        assert_eq!(outcome.locked_file, locked.display().to_string());
        assert_eq!(fs::read(&locked).unwrap(), bytes, "same bytes, never rewritten");

        // Lembrou a senha: o arquivo renomeado abre com ela.
        let reopened = AccountStore::new(locked.clone());
        reopened.load_with_password("forgotten password").unwrap();
        let accounts = reopened.get_all().unwrap();
        assert_eq!((accounts[0].user_id, accounts[0].password.as_str()), (77, "saved-pw"));
    }

    #[test]
    fn after_starting_over_the_app_is_a_fresh_start_with_no_accounts_and_no_password() {
        let dir = Dir::new("fresh");
        let (_, store) = locked_vault(&dir);
        store.start_over_forgotten_password(at(10, 0, 0)).unwrap();

        // Na mesma execução: destrancado, vazio, aceita conta nova.
        assert!(!store.needs_password().unwrap());
        assert!(store.get_all().unwrap().is_empty());
        assert!(!store.has_user_password().unwrap());
        store.add(Account::new("c2".into(), "new".into(), 5)).unwrap();

        // E no próximo início não pede senha nenhuma.
        let next = AccountStore::new(dir.vault());
        next.load().expect("the next start opens with the device key");
        assert!(!next.needs_password().unwrap());
        assert_eq!(next.get_all().unwrap()[0].user_id, 5);
    }

    #[test]
    fn a_fresh_start_before_anything_is_saved_is_a_first_run() {
        let dir = Dir::new("first-run");
        let (_, store) = locked_vault(&dir);
        store.start_over_forgotten_password(at(10, 0, 0)).unwrap();
        drop(store);

        let next = AccountStore::new(dir.vault());
        next.load().unwrap();
        assert!(!next.needs_password().unwrap());
        assert!(next.get_all().unwrap().is_empty());
    }

    #[test]
    fn nothing_is_overwritten_and_a_taken_name_gets_a_suffix() {
        let dir = Dir::new("suffix");
        let (bytes, store) = locked_vault(&dir);
        let taken = dir.file("AccountData.locked-2026-11-28-120000.json");
        fs::write(&taken, b"an earlier locked file").unwrap();

        let outcome = store.start_over_forgotten_password(at(12, 0, 0)).unwrap();
        assert_eq!(fs::read(&taken).unwrap(), b"an earlier locked file");
        let second = dir.file("AccountData.locked-2026-11-28-120000-2.json");
        assert_eq!(outcome.locked_file, second.display().to_string());
        assert_eq!(fs::read(&second).unwrap(), bytes);
    }

    #[test]
    fn a_taken_key_or_bak_name_also_moves_the_whole_set_to_the_next_suffix() {
        let dir = Dir::new("suffix-key");
        let (_, store) = locked_vault(&dir);
        fs::write(dir.file("AccountData.locked-2026-11-28-120000.key"), b"other key").unwrap();

        store.start_over_forgotten_password(at(12, 0, 0)).unwrap();
        assert!(dir.file("AccountData.locked-2026-11-28-120000-2.json").exists());
        assert!(!dir.file("AccountData.locked-2026-11-28-120000.json").exists());
        assert_eq!(fs::read(dir.file("AccountData.locked-2026-11-28-120000.key")).unwrap(), b"other key");
    }

    #[test]
    fn the_plain_bak_and_a_leftover_key_move_alongside_and_backups_are_untouched() {
        let dir = Dir::new("alongside");
        let (_, store) = locked_vault(&dir);
        fs::write(dir.vault().with_extension("json.bak"), b"[plain copy]").unwrap();
        fs::write(dir.vault().with_extension("key"), b"leftover key").unwrap();
        let backups = dir.0.join(crate::BACKUPS_DIR_NAME);
        fs::create_dir_all(&backups).unwrap();
        fs::write(backups.join("backup-1.zip"), b"zip bytes").unwrap();
        fs::write(dir.file("RAMSettings.ini"), b"[General]").unwrap();

        let outcome = store.start_over_forgotten_password(at(8, 1, 2)).unwrap();
        let base = "AccountData.locked-2026-11-28-080102";
        assert_eq!(fs::read(dir.file(&format!("{base}.json.bak"))).unwrap(), b"[plain copy]");
        assert_eq!(fs::read(dir.file(&format!("{base}.key"))).unwrap(), b"leftover key");
        assert_eq!(outcome.moved.len(), 3);
        assert!(outcome.moved.last().unwrap().ends_with(&format!("{base}.json")), "the vault moves last");

        assert_eq!(fs::read(backups.join("backup-1.zip")).unwrap(), b"zip bytes");
        assert_eq!(fs::read(dir.file("RAMSettings.ini")).unwrap(), b"[General]");
        assert!(!dir.vault().with_extension("json.bak").exists());
        // A chave nova é de outro arquivo: a velha continua intacta ao lado do cofre dela.
        assert_ne!(fs::read(dir.vault().with_extension("key")).unwrap(), b"leftover key");
    }

    #[test]
    fn it_never_deletes_anything() {
        let dir = Dir::new("no-delete");
        let (_, store) = locked_vault(&dir);
        fs::write(dir.vault().with_extension("json.bak"), b"bak").unwrap();
        let before: usize = dir.names().len();

        store.start_over_forgotten_password(at(7, 0, 0)).unwrap();
        let after = dir.names();
        // Os dois de antes renomeados + o `.key` novo da instalação nova.
        assert_eq!(after.len(), before + 1, "{after:?}");
        assert!(after.iter().any(|n| n == "AccountData.key"));
    }

    #[test]
    fn it_refuses_when_the_accounts_are_open_or_there_is_no_locked_file() {
        let dir = Dir::new("refuse");
        let open = AccountStore::new(dir.vault());
        open.load().unwrap();
        open.add(Account::new("c".into(), "u".into(), 1)).unwrap();
        open.set_password(Some("a long password")).unwrap();
        let bytes = fs::read(dir.vault()).unwrap();

        // Contas abertas (com senha): nada sai do lugar.
        assert!(open.start_over_forgotten_password(at(1, 0, 0)).is_err());
        assert_eq!(fs::read(dir.vault()).unwrap(), bytes);

        // Sem arquivo nenhum: nada a recomeçar.
        let empty = Dir::new("refuse-empty");
        let fresh = AccountStore::new(empty.vault());
        assert!(fresh.start_over_forgotten_password(at(1, 0, 0)).is_err());
        assert!(empty.names().is_empty());
    }
}

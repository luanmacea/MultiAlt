//! Aplicar e remover mods, sempre reversível (docs/features/mods.md).
//!
//! Aplicar troca os arquivos **no lugar**, na pasta de versão escolhida, mas
//! antes guarda o original do Roblox em `<pasta de dados>/Mods/applied/<id>/
//! originals/` e anota cada troca num diário (`journal.json`) gravado **antes**
//! da troca: se o app fechar no meio, "Remove mods" ainda devolve tudo. A
//! troca é sempre por arquivo novo + renomear (`std::fs::rename` substitui a
//! entrada da pasta; nunca abre o original para truncar — ele pode ser hard
//! link de outro programa).
//!
//! Remover devolve só o que ainda é nosso: arquivo cujo hash atual não é o do
//! mod foi trocado pelo próprio Roblox (reparo/atualização) e fica como está.
//! Cópia guardada adulterada (hash ≠ o anotado) não é devolvida.
//!
//! Aplicar e remover só com **nenhum** cliente do Roblox aberto daquela pasta.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::library;
use super::pack::{self, checked_path, under};
use super::target;

pub const APPLIED_DIR: &str = "applied";
const JOURNAL_FILE: &str = "journal.json";
const ORIGINALS_DIR: &str = "originals";
/// Sufixo do arquivo novo antes de renomear por cima do original.
const NEW_SUFFIX: &str = ".multialt-new";
/// Quantas trocas entre uma gravação do diário e outra.
const BATCH: usize = 200;

/// "Tem cliente do Roblox aberto desta pasta?" (falso nos testes).
pub trait FolderGuard {
    fn in_use(&self, dir: &Path) -> bool;
}

/// O de verdade: qualquer `RobloxPlayerBeta.exe` aberto da pasta, inclusive
/// pelo site.
pub struct RobloxGuard;

impl FolderGuard for RobloxGuard {
    fn in_use(&self, dir: &Path) -> bool {
        !target::roblox_pids_in_folder(dir).is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModsError {
    InUse,
    NotAllowed,
    Io { rel: String, why: String },
    /// Caminho do diário que não passa em `checked_path` (diário adulterado).
    Tampered { rel: String },
    /// Diário ilegível: nada muda.
    Journal,
    /// Erro da biblioteca, já como código (`library:<arquivo>`, `index`).
    Library(String),
}

impl ModsError {
    pub fn code(&self) -> String {
        match self {
            ModsError::InUse => "in_use".into(),
            ModsError::NotAllowed => "not_allowed".into(),
            ModsError::Io { rel, why } => format!("io:{rel}:{why}"),
            ModsError::Tampered { rel } => format!("tampered:{rel}"),
            ModsError::Journal => "journal".into(),
            ModsError::Library(code) => code.clone(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum EntryState {
    /// Anotado, troca ainda não confirmada.
    Pending,
    Done,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Entry {
    rel: String,
    /// Havia arquivo do Roblox (guardado em `originals/`); senão, remover apaga.
    existed: bool,
    original_sha256: Option<String>,
    mod_sha256: String,
    /// Conteúdo novo de uma reaplicação ainda não confirmada.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_mod_sha256: Option<String>,
    state: EntryState,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    /// Só informativo: a pasta de verdade vem sempre da lista de alvos.
    dir: String,
    version: u32,
    #[serde(default)]
    official: bool,
    entries: Vec<Entry>,
}

impl Journal {
    pub fn files(&self) -> usize {
        self.entries.len()
    }
    pub fn official(&self) -> bool {
        self.official
    }
    pub fn dir(&self) -> &str {
        &self.dir
    }
}

#[derive(Serialize, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    pub files: u32,
    /// Arquivos de pacotes desligados que voltaram ao original nesta passada.
    pub restored: u32,
}

#[derive(Serialize, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub restored: u32,
    /// Trocados pelo Roblox depois do mod: ficaram como estão.
    pub skipped: Vec<String>,
    /// Cópia guardada adulterada: não devolvida (fica no diário).
    pub tampered: Vec<String>,
}

fn norm_dir(dir: &Path) -> String {
    dir.to_string_lossy().to_lowercase().replace('/', "\\").trim_end_matches('\\').to_owned()
}

/// A pasta do diário de `dir`: hash do caminho normalizado (maiúscula e barra
/// não criam um segundo diário, que guardaria arquivos já trocados como se
/// fossem originais).
pub fn journal_dir(store: &Path, dir: &Path) -> PathBuf {
    let hash = Sha256::digest(norm_dir(dir).as_bytes());
    let key: String = hash.iter().take(8).map(|b| format!("{b:02x}")).collect();
    store.join(APPLIED_DIR).join(key)
}

fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Lê e confere o diário: todo `rel` passa de novo por `checked_path` (um
/// diário editado não aponta para fora da pasta) e todo hash tem o formato.
fn load_journal(jdir: &Path) -> Result<Option<Journal>, ModsError> {
    let bytes = match std::fs::read(jdir.join(JOURNAL_FILE)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(ModsError::Journal),
    };
    let journal: Journal = serde_json::from_slice(&bytes).map_err(|_| ModsError::Journal)?;
    for e in &journal.entries {
        let hashes_ok = is_sha(&e.mod_sha256)
            && e.original_sha256.as_deref().is_none_or(is_sha)
            && e.pending_mod_sha256.as_deref().is_none_or(is_sha)
            && (e.existed == e.original_sha256.is_some());
        if checked_path(&e.rel).as_deref() != Ok(e.rel.as_str()) || !hashes_ok {
            return Err(ModsError::Tampered { rel: e.rel.chars().filter(|c| !c.is_control()).take(140).collect() });
        }
    }
    Ok(Some(journal))
}

fn io_err(rel: &str, e: impl std::fmt::Display) -> ModsError {
    ModsError::Io { rel: rel.to_owned(), why: e.to_string() }
}

fn save_journal(jdir: &Path, journal: &Journal) -> Result<(), ModsError> {
    std::fs::create_dir_all(jdir).map_err(|e| io_err("journal", e))?;
    let path = jdir.join(JOURNAL_FILE);
    let tmp = jdir.join("journal.json.tmp");
    let bytes = serde_json::to_vec(journal).map_err(|e| io_err("journal", e))?;
    let write = || -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(&bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, &path)
    };
    write().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        io_err("journal", e)
    })
}

fn sha_of(path: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 << 10];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Hash do arquivo na pasta agora (`None` = não existe).
fn current_sha(path: &Path, rel: &str) -> Result<Option<String>, ModsError> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io_err(rel, e)),
        Ok(m) if !m.is_file() || pack::is_reparse(&m) => Err(io_err(rel, "not a plain file")),
        Ok(_) => sha_of(path).map(Some).map_err(|e| io_err(rel, e)),
    }
}

/// Cria as pastas de `rel` debaixo de `base`, recusando qualquer pedaço que
/// já exista como link ou junção (nada escapa da pasta).
fn ensure_parent(base: &Path, rel: &str) -> Result<(), ModsError> {
    let parts: Vec<&str> = rel.split('/').collect();
    let mut at = base.to_path_buf();
    for part in &parts[..parts.len() - 1] {
        at.push(part);
        match std::fs::symlink_metadata(&at) {
            Ok(m) if pack::is_reparse(&m) || !m.is_dir() => return Err(io_err(rel, "a folder on the way is a link")),
            Ok(_) => {}
            Err(_) => std::fs::create_dir(&at).map_err(|e| io_err(rel, e))?,
        }
    }
    Ok(())
}

/// Copia `src` para `<base>/<rel>` por arquivo novo + renomear, devolvendo o
/// hash do que foi gravado.
fn replace_with_copy(base: &Path, rel: &str, src: &Path) -> Result<String, ModsError> {
    ensure_parent(base, rel)?;
    let dest = under(base, rel);
    let tmp = PathBuf::from(format!("{}{NEW_SUFFIX}", dest.to_string_lossy()));
    let _ = std::fs::remove_file(&tmp);
    let copy = || -> std::io::Result<String> {
        let mut input = std::fs::File::open(src)?;
        let mut out = std::fs::File::create_new(&tmp)?;
        let mut h = Sha256::new();
        let mut buf = vec![0u8; 64 << 10];
        loop {
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
            out.write_all(&buf[..n])?;
        }
        out.sync_all()?;
        drop(out);
        std::fs::rename(&tmp, &dest)?;
        Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
    };
    copy().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        io_err(rel, e)
    })
}

enum Outcome {
    Restored,
    /// A troca nunca chegou a acontecer (diário `pending`): nada a fazer.
    NothingToDo,
    Skipped,
    Tampered,
}

fn restore_entry(dir: &Path, jdir: &Path, e: &Entry) -> Result<Outcome, ModsError> {
    let path = under(dir, &e.rel);
    let cur = current_sha(&path, &e.rel)?;
    let ours = cur.as_deref() == Some(e.mod_sha256.as_str())
        || (cur.is_some() && cur.as_deref() == e.pending_mod_sha256.as_deref());
    if !ours {
        // `pending` e o arquivo não é o do mod: a troca não aconteceu.
        return Ok(if e.state == EntryState::Pending { Outcome::NothingToDo } else { Outcome::Skipped });
    }
    if e.existed {
        let backup = under(&jdir.join(ORIGINALS_DIR), &e.rel);
        let saved = sha_of(&backup).ok();
        if saved.is_none() || saved != e.original_sha256 {
            return Ok(Outcome::Tampered);
        }
        replace_with_copy(dir, &e.rel, &backup)?;
    } else {
        std::fs::remove_file(&path).map_err(|err| io_err(&e.rel, err))?;
    }
    Ok(Outcome::Restored)
}

/// Guarda o arquivo atual do Roblox como original de `rel`.
fn back_up(dir: &Path, jdir: &Path, rel: &str) -> Result<String, ModsError> {
    let originals = jdir.join(ORIGINALS_DIR);
    std::fs::create_dir_all(&originals).map_err(|e| io_err(rel, e))?;
    replace_with_copy(&originals, rel, &under(dir, rel))
}

fn checks(guard: &dyn FolderGuard, allowed: &dyn Fn(&Path) -> bool, dir: &Path) -> Result<(), ModsError> {
    if !allowed(dir) {
        return Err(ModsError::NotAllowed);
    }
    if guard.in_use(dir) {
        return Err(ModsError::InUse);
    }
    Ok(())
}

/// Aplica os pacotes ligados da biblioteca em `dir` (uma pasta permitida).
pub fn apply(guard: &dyn FolderGuard, store: &Path, dir: &Path, official: bool) -> Result<ApplyReport, ModsError> {
    apply_with(guard, &target::is_allowed_target, store, dir, official)
}

/// Remove os mods de `dir`, devolvendo os originais.
pub fn remove(guard: &dyn FolderGuard, store: &Path, dir: &Path) -> Result<RestoreReport, ModsError> {
    remove_with(guard, &target::is_allowed_target, store, dir)
}

pub(crate) fn apply_with(
    guard: &dyn FolderGuard,
    allowed: &dyn Fn(&Path) -> bool,
    store: &Path,
    dir: &Path,
    official: bool,
) -> Result<ApplyReport, ModsError> {
    checks(guard, allowed, dir)?;
    let wanted = library::enabled_files(store).map_err(ModsError::Library)?;
    let jdir = journal_dir(store, dir);
    let mut journal = load_journal(&jdir)?.unwrap_or_else(|| Journal {
        dir: dir.to_string_lossy().into_owned(),
        version: 1,
        official,
        entries: Vec::new(),
    });
    let mut report = ApplyReport { files: wanted.len() as u32, restored: 0 };

    // Fase A: o que estava aplicado e não é mais pedido (pacote desligado ou
    // tirado) volta ao original.
    let wanted_keys: HashSet<String> = wanted.iter().map(|(r, _)| r.to_ascii_lowercase()).collect();
    let mut keep = Vec::with_capacity(journal.entries.len());
    let old = std::mem::take(&mut journal.entries);
    let mut pending_old = old.into_iter();
    while let Some(e) = pending_old.next() {
        if wanted_keys.contains(&e.rel.to_ascii_lowercase()) {
            keep.push(e);
            continue;
        }
        match restore_entry(dir, &jdir, &e) {
            Ok(Outcome::Restored) => report.restored += 1,
            Ok(Outcome::NothingToDo | Outcome::Skipped) => {}
            Ok(Outcome::Tampered) => keep.push(e),
            Err(err) => {
                keep.push(e);
                keep.extend(pending_old);
                journal.entries = keep;
                save_journal(&jdir, &journal)?;
                return Err(err);
            }
        }
    }
    journal.entries = keep;

    // Fase B: troca em lotes; cada lote é anotado (`pending`) antes das trocas.
    let mut touched: Vec<String> = Vec::new();
    let result = (|| -> Result<(), ModsError> {
        for chunk in wanted.chunks(BATCH) {
            // Um cliente pode abrir (pelo site) no meio: confere de novo antes
            // de cada lote; o que este aplicar já trocou volta no rollback.
            if guard.in_use(dir) {
                return Err(ModsError::InUse);
            }
            let mut to_swap: Vec<(usize, &Path, String)> = Vec::new();
            for (rel, src) in chunk {
                let mod_sha = sha_of(src).map_err(|e| io_err(rel, e))?;
                let path = under(dir, rel);
                let idx = journal.entries.iter().position(|e| e.rel.eq_ignore_ascii_case(rel));
                let idx = match idx {
                    Some(i) => {
                        let cur = current_sha(&path, rel)?;
                        let e = &mut journal.entries[i];
                        if e.state == EntryState::Done && cur.as_deref() == Some(mod_sha.as_str()) && e.mod_sha256 == mod_sha {
                            continue;
                        }
                        let ours = cur.as_deref() == Some(e.mod_sha256.as_str())
                            || (cur.is_some() && cur.as_deref() == e.pending_mod_sha256.as_deref());
                        if e.state == EntryState::Done && !ours {
                            // O Roblox trocou o arquivo depois do mod: o dele
                            // passa a ser o original guardado.
                            match &cur {
                                Some(_) => {
                                    e.original_sha256 = Some(back_up(dir, &jdir, rel)?);
                                    e.existed = true;
                                }
                                None => {
                                    e.original_sha256 = None;
                                    e.existed = false;
                                }
                            }
                        }
                        e.pending_mod_sha256 = Some(mod_sha.clone());
                        i
                    }
                    None => {
                        let existed = current_sha(&path, rel)?.is_some();
                        let original_sha256 = if existed { Some(back_up(dir, &jdir, rel)?) } else { None };
                        journal.entries.push(Entry {
                            rel: rel.clone(),
                            existed,
                            original_sha256,
                            mod_sha256: mod_sha.clone(),
                            pending_mod_sha256: None,
                            state: EntryState::Pending,
                        });
                        journal.entries.len() - 1
                    }
                };
                touched.push(journal.entries[idx].rel.clone());
                to_swap.push((idx, src.as_path(), rel.clone()));
            }
            if to_swap.is_empty() {
                continue;
            }
            save_journal(&jdir, &journal)?;
            for (idx, src, rel) in to_swap {
                let written = replace_with_copy(dir, &rel, src)?;
                let e = &mut journal.entries[idx];
                e.mod_sha256 = written;
                e.pending_mod_sha256 = None;
                e.state = EntryState::Done;
            }
            save_journal(&jdir, &journal)?;
        }
        Ok(())
    })();

    if let Err(err) = result {
        // Devolve o que esta passada trocou e diz o motivo.
        let touched: HashSet<String> = touched.iter().map(|r| r.to_ascii_lowercase()).collect();
        let mut keep = Vec::new();
        for e in std::mem::take(&mut journal.entries) {
            if !touched.contains(&e.rel.to_ascii_lowercase()) {
                keep.push(e);
                continue;
            }
            match restore_entry(dir, &jdir, &e) {
                Ok(Outcome::Restored | Outcome::NothingToDo | Outcome::Skipped) => {
                    let _ = std::fs::remove_file(under(&jdir.join(ORIGINALS_DIR), &e.rel));
                }
                _ => keep.push(e),
            }
        }
        journal.entries = keep;
        finish(&jdir, &journal)?;
        return Err(err);
    }
    finish(&jdir, &journal)?;
    Ok(report)
}

/// Grava o diário, ou apaga a pasta dele quando não sobrou nada.
fn finish(jdir: &Path, journal: &Journal) -> Result<(), ModsError> {
    if journal.entries.is_empty() {
        let _ = std::fs::remove_dir_all(jdir);
        Ok(())
    } else {
        save_journal(jdir, journal)
    }
}

pub(crate) fn remove_with(
    guard: &dyn FolderGuard,
    allowed: &dyn Fn(&Path) -> bool,
    store: &Path,
    dir: &Path,
) -> Result<RestoreReport, ModsError> {
    checks(guard, allowed, dir)?;
    let jdir = journal_dir(store, dir);
    let Some(mut journal) = load_journal(&jdir)? else { return Ok(RestoreReport::default()) };
    let mut report = RestoreReport::default();
    let mut keep = Vec::new();
    let mut entries = std::mem::take(&mut journal.entries).into_iter().rev();
    while let Some(e) = entries.next() {
        match restore_entry(dir, &jdir, &e) {
            Ok(Outcome::Restored) => report.restored += 1,
            Ok(Outcome::NothingToDo) => {}
            Ok(Outcome::Skipped) => report.skipped.push(e.rel.clone()),
            Ok(Outcome::Tampered) => {
                report.tampered.push(e.rel.clone());
                keep.push(e);
            }
            Err(err) => {
                keep.push(e);
                keep.extend(entries);
                keep.reverse();
                journal.entries = keep;
                save_journal(&jdir, &journal)?;
                return Err(err);
            }
        }
    }
    keep.reverse();
    journal.entries = keep;
    finish(&jdir, &journal)?;
    Ok(report)
}

/// Quantos arquivos estão aplicados em `dir` (`None` = nenhum diário).
pub fn applied_files(store: &Path, dir: &Path) -> Option<usize> {
    load_journal(&journal_dir(store, dir)).ok().flatten().map(|j| j.files())
}

/// Todos os diários legíveis (para saber se o Roblox atualizou e deixou os
/// mods numa pasta antiga).
pub fn all_journals(store: &Path) -> Vec<Journal> {
    let Ok(rd) = std::fs::read_dir(store.join(APPLIED_DIR)) else { return Vec::new() };
    rd.flatten().filter_map(|e| load_journal(&e.path()).ok().flatten()).collect()
}

/// Apaga diários de pastas oficiais que o Roblox já removeu (atualização):
/// não há mais o que devolver. Nunca apaga diário de pasta que existe.
pub fn forget_vanished_official(store: &Path) {
    let Ok(rd) = std::fs::read_dir(store.join(APPLIED_DIR)) else { return };
    for e in rd.flatten() {
        if let Ok(Some(j)) = load_journal(&e.path()) {
            if j.official && definitely_gone(Path::new(&j.dir).try_exists()) {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
}

/// Só "a pasta não existe" com certeza libera apagar o diário e as cópias.
/// Erro de acesso (permissão, disco fora, antivírus segurando) é "não sei":
/// os backups ficam (auditoria, 06/12/2026).
fn definitely_gone(check: std::io::Result<bool>) -> bool {
    matches!(check, Ok(false))
}

#[cfg(test)]
mod mods_apply_tests {
    use super::super::pack::mods_test_support::*;
    use super::*;

    struct Guard(bool);
    impl FolderGuard for Guard {
        fn in_use(&self, _dir: &Path) -> bool {
            self.0
        }
    }
    const FREE: Guard = Guard(false);

    /// Auditoria 06/12/2026 (LOW 3): a checagem que falha por acesso não apaga os backups.
    #[test]
    fn an_access_error_never_counts_as_a_vanished_folder() {
        assert!(definitely_gone(Ok(false)));
        assert!(!definitely_gone(Ok(true)));
        assert!(!definitely_gone(Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))));
        assert!(!definitely_gone(Err(std::io::Error::other("disk gone"))));
        let src = include_str!("apply.rs");
        let body = &src[src.find("pub fn forget_vanished_official(").unwrap()..];
        let body = &body[..body.find("
}
").unwrap()];
        assert!(body.contains("definitely_gone(Path::new(&j.dir).try_exists())"));
        assert!(!body.contains(".exists()"), "Path::exists() turns an access error into 'gone'");
    }
    fn any(_: &Path) -> bool {
        true
    }

    /// Hash de cada arquivo da pasta (o "antes" e o "depois").
    fn snapshot(dir: &Path) -> Vec<(String, String)> {
        files_under(dir).into_iter().map(|r| (r.clone(), sha_of(&under(dir, &r)).unwrap())).collect()
    }

    struct Setup {
        root: PathBuf,
        store: PathBuf,
        dir: PathBuf,
    }

    impl Drop for Setup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn png(tag: &str) -> Vec<u8> {
        [PNG, tag.as_bytes()].concat()
    }

    fn setup(tag: &str) -> Setup {
        let root = temp(tag);
        let dir = root.join("Versions").join("version-abc");
        write_tree(&dir, &[
            ("RobloxPlayerBeta.exe", b"MZ roblox"),
            ("content/textures/Cursors/KeyboardMouse/ArrowCursor.png", &png("roblox-cursor")),
            ("content/sounds/ouch.ogg", b"OggS roblox oof"),
        ]);
        Setup { store: root.join("Mods"), dir, root }
    }

    fn add_pack(s: &Setup, name: &str, entries: &[(&str, &[u8])]) -> library::PackItem {
        let z = s.root.join(format!("{name}.zip"));
        zip_with(&z, entries);
        library::import(&s.store, &z, 1).unwrap()
    }

    fn cursor_pack(s: &Setup) -> library::PackItem {
        add_pack(s, "cursor", &[
            ("content/textures/Cursors/KeyboardMouse/ArrowCursor.png", &png("mod-cursor")),
            ("content/sounds/ouch.ogg", b"OggS mod oof"),
            ("content/textures/new-file.png", &png("new")),
        ])
    }

    #[test]
    fn apply_then_remove_gives_back_identical_bytes() {
        let s = setup("apply-roundtrip");
        cursor_pack(&s);
        let before = snapshot(&s.dir);
        let r = apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        assert_eq!(r.files, 3);
        assert_eq!(std::fs::read(s.dir.join("content/sounds/ouch.ogg")).unwrap(), b"OggS mod oof");
        assert!(s.dir.join("content/textures/new-file.png").is_file());
        assert_eq!(applied_files(&s.store, &s.dir), Some(3));
        let back = remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(back, RestoreReport { restored: 3, skipped: vec![], tampered: vec![] });
        assert_eq!(snapshot(&s.dir), before);
        assert_eq!(applied_files(&s.store, &s.dir), None);
        assert!(!journal_dir(&s.store, &s.dir).exists());
    }

    /// Auditoria 08/12/2026: o `@` das texturas `@2x` passa pelo diário de
    /// verdade, num arquivo que existia e num novo.
    #[test]
    fn an_at_name_goes_through_the_journal_and_comes_back() {
        let s = setup("apply-at");
        let retina = "content/textures/AvatarEditorImages/circle_blue@2x.png";
        write_tree(&s.dir, &[(retina, &png("roblox-retina"))]);
        add_pack(&s, "retina", &[(retina, &png("mod-retina")), ("content/textures/multialt-test@2x.png", &png("new"))]);
        let before = snapshot(&s.dir);
        assert_eq!(apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap().files, 2);
        assert_eq!(std::fs::read(s.dir.join(retina)).unwrap(), png("mod-retina"));
        assert!(s.dir.join("content/textures/multialt-test@2x.png").is_file());
        let back = remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(back, RestoreReport { restored: 2, skipped: vec![], tampered: vec![] });
        assert_eq!(snapshot(&s.dir), before);
    }

    #[test]
    fn apply_refuses_while_a_client_runs_from_the_folder() {
        let s = setup("apply-inuse");
        cursor_pack(&s);
        let before = snapshot(&s.dir);
        assert_eq!(apply_with(&Guard(true), &any, &s.store, &s.dir, true), Err(ModsError::InUse));
        assert_eq!(snapshot(&s.dir), before);
        assert!(!journal_dir(&s.store, &s.dir).exists());
    }

    /// Revisão de segurança da frente E: um cliente aberto pelo site no meio
    /// do aplicar. A conferência roda de novo antes de cada lote de trocas.
    #[test]
    fn a_client_that_opens_during_apply_stops_it_before_the_swaps() {
        struct OpensLater(std::cell::Cell<u32>);
        impl FolderGuard for OpensLater {
            fn in_use(&self, _dir: &Path) -> bool {
                self.0.set(self.0.get() + 1);
                self.0.get() > 1
            }
        }
        let s = setup("apply-opens-later");
        cursor_pack(&s);
        let before = snapshot(&s.dir);
        let guard = OpensLater(std::cell::Cell::new(0));
        assert_eq!(apply_with(&guard, &any, &s.store, &s.dir, true), Err(ModsError::InUse));
        assert_eq!(snapshot(&s.dir), before);
    }

    #[test]
    fn remove_refuses_while_a_client_runs_from_the_folder() {
        let s = setup("remove-inuse");
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        let applied = snapshot(&s.dir);
        assert_eq!(remove_with(&Guard(true), &any, &s.store, &s.dir), Err(ModsError::InUse));
        assert_eq!(snapshot(&s.dir), applied);
    }

    #[test]
    fn a_folder_outside_the_allowed_ones_is_refused() {
        let s = setup("apply-notallowed");
        cursor_pack(&s);
        let before = snapshot(&s.dir);
        // A regra de verdade (temp não é pasta de versão do Roblox).
        assert_eq!(apply(&FREE, &s.store, &s.dir, true), Err(ModsError::NotAllowed));
        assert_eq!(remove(&FREE, &s.store, &s.dir), Err(ModsError::NotAllowed));
        assert_eq!(snapshot(&s.dir), before);
    }

    #[test]
    fn the_backup_is_the_roblox_original_even_with_two_packs() {
        let s = setup("apply-two");
        let before = snapshot(&s.dir);
        add_pack(&s, "a", &[("content/sounds/ouch.ogg", b"OggS pack A")]);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        add_pack(&s, "b", &[("content/sounds/ouch.ogg", b"OggS pack B")]);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        assert_eq!(std::fs::read(s.dir.join("content/sounds/ouch.ogg")).unwrap(), b"OggS pack B");
        let saved = journal_dir(&s.store, &s.dir).join(ORIGINALS_DIR).join("content/sounds/ouch.ogg");
        assert_eq!(std::fs::read(saved).unwrap(), b"OggS roblox oof");
        remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(snapshot(&s.dir), before);
    }

    #[test]
    fn turning_a_pack_off_and_applying_again_puts_its_files_back() {
        let s = setup("apply-off");
        let before = snapshot(&s.dir);
        let item = cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        library::set_enabled(&s.store, &item.id, false).unwrap();
        let r = apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        assert_eq!(r.restored, 3);
        assert_eq!(snapshot(&s.dir), before);
        assert!(!journal_dir(&s.store, &s.dir).exists());
    }

    #[test]
    fn files_are_replaced_by_rename_never_truncated() {
        let s = setup("apply-hardlink");
        let outside = s.root.join("outside.ogg");
        std::fs::write(&outside, b"OggS shared by another program").unwrap();
        let inside = s.dir.join("content/sounds/ouch.ogg");
        std::fs::remove_file(&inside).unwrap();
        std::fs::hard_link(&outside, &inside).unwrap();
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        assert_eq!(std::fs::read(&inside).unwrap(), b"OggS mod oof");
        assert_eq!(std::fs::read(&outside).unwrap(), b"OggS shared by another program");
        remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(std::fs::read(&inside).unwrap(), b"OggS shared by another program");
        assert_eq!(std::fs::read(&outside).unwrap(), b"OggS shared by another program");
    }

    #[test]
    fn restore_skips_a_file_roblox_replaced() {
        let s = setup("apply-roblox-repair");
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        std::fs::write(s.dir.join("content/sounds/ouch.ogg"), b"OggS roblox new build").unwrap();
        let r = remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(r.skipped, ["content/sounds/ouch.ogg"]);
        assert_eq!(r.restored, 2);
        assert_eq!(std::fs::read(s.dir.join("content/sounds/ouch.ogg")).unwrap(), b"OggS roblox new build");
    }

    #[test]
    fn applying_after_roblox_replaced_a_file_keeps_the_new_roblox_file_as_original() {
        let s = setup("apply-roblox-repair-reapply");
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        std::fs::write(s.dir.join("content/sounds/ouch.ogg"), b"OggS roblox new build").unwrap();
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        assert_eq!(std::fs::read(s.dir.join("content/sounds/ouch.ogg")).unwrap(), b"OggS mod oof");
        remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(std::fs::read(s.dir.join("content/sounds/ouch.ogg")).unwrap(), b"OggS roblox new build");
    }

    #[test]
    fn a_tampered_backup_is_not_restored() {
        let s = setup("apply-tampered");
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        let saved = journal_dir(&s.store, &s.dir).join(ORIGINALS_DIR).join("content/sounds/ouch.ogg");
        std::fs::write(&saved, b"OggS evil").unwrap();
        let r = remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(r.tampered, ["content/sounds/ouch.ogg"]);
        assert_eq!(r.restored, 2);
        assert_eq!(std::fs::read(s.dir.join("content/sounds/ouch.ogg")).unwrap(), b"OggS mod oof");
        assert_eq!(applied_files(&s.store, &s.dir), Some(1), "the entry stays for later");
    }

    #[test]
    fn a_journal_pointing_outside_is_refused_and_nothing_changes() {
        let s = setup("apply-journal-outside");
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        let jpath = journal_dir(&s.store, &s.dir).join(JOURNAL_FILE);
        let text = std::fs::read_to_string(&jpath).unwrap();
        std::fs::write(&jpath, text.replace("content/sounds/ouch.ogg", "../../evil.ogg")).unwrap();
        let applied = snapshot(&s.dir);
        assert_eq!(remove_with(&FREE, &any, &s.store, &s.dir), Err(ModsError::Tampered { rel: "../../evil.ogg".into() }));
        assert_eq!(apply_with(&FREE, &any, &s.store, &s.dir, true), Err(ModsError::Tampered { rel: "../../evil.ogg".into() }));
        assert_eq!(snapshot(&s.dir), applied);
        std::fs::write(&jpath, b"{broken").unwrap();
        assert_eq!(remove_with(&FREE, &any, &s.store, &s.dir), Err(ModsError::Journal));
        assert_eq!(std::fs::read(&jpath).unwrap(), b"{broken", "never overwritten");
    }

    #[test]
    fn an_interrupted_apply_is_fully_reversible() {
        let s = setup("apply-interrupted");
        let before = snapshot(&s.dir);
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        // Como se o app fechasse no meio: o diário tem tudo `pending`; uma
        // troca não aconteceu (o arquivo do Roblox ainda está lá), outra
        // aconteceu, e sobrou um arquivo `.multialt-new` pela metade.
        let jdir = journal_dir(&s.store, &s.dir);
        let mut j = load_journal(&jdir).unwrap().unwrap();
        for e in &mut j.entries {
            e.state = EntryState::Pending;
        }
        save_journal(&jdir, &j).unwrap();
        std::fs::write(s.dir.join("content/sounds/ouch.ogg"), b"OggS roblox oof").unwrap();
        std::fs::write(s.dir.join("content/sounds/ouch.ogg.multialt-new"), b"half").unwrap();
        std::fs::remove_file(s.dir.join("content/sounds/ouch.ogg.multialt-new")).unwrap();
        remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(snapshot(&s.dir), before);
        assert!(!jdir.exists());
    }

    #[test]
    fn an_apply_interrupted_before_the_new_file_existed_is_reversible() {
        let s = setup("apply-interrupted-new");
        let before = snapshot(&s.dir);
        cursor_pack(&s);
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        let jdir = journal_dir(&s.store, &s.dir);
        let mut j = load_journal(&jdir).unwrap().unwrap();
        for e in &mut j.entries {
            e.state = EntryState::Pending;
        }
        save_journal(&jdir, &j).unwrap();
        std::fs::remove_file(s.dir.join("content/textures/new-file.png")).unwrap();
        remove_with(&FREE, &any, &s.store, &s.dir).unwrap();
        assert_eq!(snapshot(&s.dir), before);
    }

    #[cfg(windows)]
    #[test]
    fn a_write_error_rolls_back_this_apply() {
        let s = setup("apply-write-error");
        let before = snapshot(&s.dir);
        cursor_pack(&s);
        // O som é trocado primeiro; o cursor, depois, está só-leitura e recusa
        // o renomear por cima (como sem permissão): o som tem que voltar.
        let ouch = s.dir.join("content/textures/Cursors/KeyboardMouse/ArrowCursor.png");
        let mut perm = std::fs::metadata(&ouch).unwrap().permissions();
        perm.set_readonly(true);
        std::fs::set_permissions(&ouch, perm.clone()).unwrap();
        let got = apply_with(&FREE, &any, &s.store, &s.dir, true);
        perm.set_readonly(false);
        std::fs::set_permissions(&ouch, perm).unwrap();
        assert!(matches!(&got, Err(ModsError::Io { rel, .. }) if rel == "content/textures/Cursors/KeyboardMouse/ArrowCursor.png"), "{got:?}");
        assert_eq!(snapshot(&s.dir), before);
        assert!(!journal_dir(&s.store, &s.dir).exists());
    }

    #[test]
    fn nothing_outside_content_folders_is_ever_written() {
        let s = setup("apply-only-content");
        cursor_pack(&s);
        let before: std::collections::HashMap<String, String> = snapshot(&s.dir).into_iter().collect();
        apply_with(&FREE, &any, &s.store, &s.dir, true).unwrap();
        for (rel, sha) in snapshot(&s.dir) {
            if before.get(&rel) != Some(&sha) {
                assert!(pack::TOPS.iter().any(|t| rel.starts_with(&format!("{t}/"))), "{rel} changed");
            }
        }
        assert_eq!(std::fs::read(s.dir.join("RobloxPlayerBeta.exe")).unwrap(), b"MZ roblox");
    }

    #[test]
    fn a_junction_inside_the_version_folder_is_never_written_through() {
        #[cfg(windows)]
        {
            let s = setup("apply-junction");
            let elsewhere = s.root.join("elsewhere");
            std::fs::create_dir_all(&elsewhere).unwrap();
            std::fs::remove_dir_all(s.dir.join("content").join("sounds")).unwrap();
            use std::os::windows::process::CommandExt;
            let ok = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW: nada de console na tela do dono
                .arg(s.dir.join("content").join("sounds"))
                .arg(&elsewhere)
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok);
            add_pack(&s, "snd", &[("content/sounds/ouch.ogg", b"OggS mod")]);
            assert!(matches!(apply_with(&FREE, &any, &s.store, &s.dir, true), Err(ModsError::Io { .. })));
            assert!(files_under(&elsewhere).is_empty());
            std::fs::remove_dir(s.dir.join("content").join("sounds")).unwrap();
        }
    }

    #[test]
    fn two_spellings_of_the_same_folder_share_one_journal() {
        let store = Path::new(r"C:\data\Mods");
        assert_eq!(
            journal_dir(store, Path::new(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc")),
            journal_dir(store, Path::new("c:/users/A/appdata/local/roblox/versions/VERSION-ABC/"))
        );
    }

    #[test]
    fn the_roblox_channel_and_installer_are_never_touched() {
        let here = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for file in ["mods/apply.rs", "mods/library.rs", "mods/pack.rs", "mods/target.rs", "commands/mods.rs"] {
            let text = std::fs::read_to_string(here.join(file)).unwrap();
            // Só o código (sem este teste e sem comentários).
            let code: String = text
                .split("#[cfg(test)]")
                .next()
                .unwrap()
                .lines()
                .filter(|l| !l.trim_start().starts_with("//"))
                .collect::<Vec<_>>()
                .join("\n");
            for banned in [
                "ROBLOX Corporation",
                "RobloxPlayerInstaller",
                "set_player_channel",
                "kill",
                "close_unhealthy",
                "TerminateProcess",
                "ClientSettings",
                "launch_roblox",
            ] {
                assert!(!code.contains(banned), "{file} uses {banned}");
            }
        }
    }
}

//! Os pacotes importados (docs/features/mods.md): cada um numa pasta
//! `<pasta de dados>/Mods/library/<id>/`, com a lista em `Mods/RAMMods.json`
//! (gravada por `.tmp` + renomear). O `id` são 16 hex aleatórios e é conferido
//! em todo comando: a tela nunca manda caminho.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::pack::{self, Meta, PackError};

pub const LIBRARY_DIR: &str = "library";
pub const INDEX_FILE: &str = "RAMMods.json";
/// Código de erro quando a lista não pode ser lida (nunca é sobrescrita).
pub const INDEX_UNREADABLE: &str = "index";

/// Um pacote importado.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackItem {
    pub id: String,
    pub meta: Meta,
    pub enabled: bool,
    pub order: u32,
    pub imported_at: i64,
    pub files: u32,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize, Default, Debug)]
struct Index {
    #[serde(default)]
    packs: Vec<PackItem>,
}

/// `id` no formato que o app gera: 16 hex minúsculos (puro).
pub fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(crate) fn new_id() -> String {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("OS RNG unavailable");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn index_path(store: &Path) -> PathBuf {
    store.join(INDEX_FILE)
}

fn pack_dir(store: &Path, id: &str) -> PathBuf {
    store.join(LIBRARY_DIR).join(id)
}

/// Lista gravada. Sem arquivo = vazia; ilegível = erro (e quem chama não grava
/// por cima: a mesma regra do catálogo de versões).
fn read_index(store: &Path) -> Result<Index, String> {
    match std::fs::read(index_path(store)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| INDEX_UNREADABLE.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Index::default()),
        Err(_) => Err(INDEX_UNREADABLE.to_string()),
    }
}

fn write_index(store: &Path, index: &Index) -> Result<(), String> {
    std::fs::create_dir_all(store).map_err(|e| e.to_string())?;
    let path = index_path(store);
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(index).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Importa um `.zip` (ou uma pasta no mesmo formato) para a biblioteca, ligado
/// e no fim da lista. Recusa inteira não deixa nada para trás.
pub fn import(store: &Path, source: &Path, now: i64) -> Result<PackItem, PackError> {
    // Lê a lista antes de qualquer escrita: ilegível = nada muda.
    let mut index = read_index(store).map_err(PackError::Io)?;
    let library = store.join(LIBRARY_DIR);
    std::fs::create_dir_all(&library).map_err(|e| PackError::Io(e.to_string()))?;
    let id = new_id();
    let part = library.join(format!("{id}.part"));
    std::fs::create_dir(&part).map_err(|e| PackError::Io(e.to_string()))?;
    let listing = if source.is_dir() { pack::unpack_folder(source, &part) } else { pack::unpack_zip(source, &part) };
    let listing = match listing {
        Ok(l) => l,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&part);
            return Err(e);
        }
    };
    let final_dir = pack_dir(store, &id);
    if let Err(e) = std::fs::rename(&part, &final_dir) {
        let _ = std::fs::remove_dir_all(&part);
        return Err(PackError::Io(e.to_string()));
    }
    let order = index.packs.iter().map(|p| p.order + 1).max().unwrap_or(0);
    let item = PackItem {
        id,
        meta: listing.meta,
        enabled: true,
        order,
        imported_at: now,
        files: listing.files.len() as u32,
        bytes: listing.total_bytes,
    };
    index.packs.push(item.clone());
    if let Err(e) = write_index(store, &index) {
        let _ = std::fs::remove_dir_all(&final_dir);
        return Err(PackError::Io(e));
    }
    Ok(item)
}

/// Os pacotes na ordem da lista (o de baixo vence).
pub fn list(store: &Path) -> Result<Vec<PackItem>, String> {
    let mut packs = read_index(store)?.packs;
    packs.sort_by_key(|p| p.order);
    Ok(packs)
}

pub fn set_enabled(store: &Path, id: &str, enabled: bool) -> Result<(), String> {
    if !valid_id(id) {
        return Err("not_found".into());
    }
    let mut index = read_index(store)?;
    let item = index.packs.iter_mut().find(|p| p.id == id).ok_or("not_found")?;
    item.enabled = enabled;
    write_index(store, &index)
}

/// Nova ordem: `ids` tem que ser exatamente os pacotes da lista.
pub fn reorder(store: &Path, ids: &[String]) -> Result<(), String> {
    if !ids.iter().all(|id| valid_id(id)) {
        return Err("not_found".into());
    }
    let mut index = read_index(store)?;
    let mut want: Vec<&String> = ids.iter().collect();
    want.sort();
    want.dedup();
    let mut have: Vec<&String> = index.packs.iter().map(|p| &p.id).collect();
    have.sort();
    if want.len() != ids.len() || want != have {
        return Err("not_found".into());
    }
    for p in &mut index.packs {
        p.order = ids.iter().position(|id| *id == p.id).unwrap_or(0) as u32;
    }
    write_index(store, &index)
}

/// Tira o pacote da lista e apaga a pasta dele na biblioteca (nunca mexe em
/// pasta do Roblox: o que já foi aplicado sai com "Remove mods").
pub fn remove(store: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("not_found".into());
    }
    let mut index = read_index(store)?;
    let before = index.packs.len();
    index.packs.retain(|p| p.id != id);
    if index.packs.len() == before {
        return Err("not_found".into());
    }
    write_index(store, &index)?;
    let _ = std::fs::remove_dir_all(pack_dir(store, id));
    Ok(())
}

/// Os arquivos de todos os pacotes ligados: `(caminho na pasta de versão,
/// arquivo na biblioteca)`, o pacote mais abaixo vencendo no mesmo caminho.
/// Cada arquivo é **reconferido** (nome e bytes), porque a pasta da biblioteca
/// pode ter sido mexida à mão: erro `library:<arquivo>` nomeia o que barrou.
pub fn enabled_files(store: &Path) -> Result<Vec<(String, PathBuf)>, String> {
    let mut chosen: HashMap<String, (String, PathBuf)> = HashMap::new();
    for item in list(store)?.into_iter().filter(|p| p.enabled) {
        if !valid_id(&item.id) {
            return Err(format!("library:{}", item.id));
        }
        let dir = pack_dir(store, &item.id);
        let rels = pack::walk_files(&dir, pack::MAX_FILES).map_err(|e| match e {
            PackError::Refused { file, .. } => format!("library:{file}"),
            other => other.code(),
        })?;
        // Lixo inerte (desktop.ini, Thumbs.db...) que o Explorer deixa: pulado,
        // nunca copiado, como na importação.
        for rel in rels.into_iter().filter(|r| !pack::is_inert_junk(r)) {
            let path = pack::under(&dir, &rel);
            if !pack::still_ok(&path, &rel) {
                return Err(format!("library:{rel}"));
            }
            chosen.insert(rel.to_ascii_lowercase(), (rel, path));
        }
    }
    let mut out: Vec<(String, PathBuf)> = chosen.into_values().collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

#[cfg(test)]
mod mods_library_tests {
    use super::super::pack::mods_test_support::*;
    use super::*;

    fn zip_of(dir: &Path, name: &str, entries: &[(&str, &[u8])]) -> PathBuf {
        let z = dir.join(name);
        zip_with(&z, entries);
        z
    }

    #[test]
    fn importing_the_same_zip_twice_gives_two_items() {
        let d = temp("lib-twice");
        let store = d.join("Mods");
        let z = zip_of(&d, "a.zip", &[("content/a.png", PNG)]);
        let a = import(&store, &z, 1).unwrap();
        let b = import(&store, &z, 2).unwrap();
        assert_ne!(a.id, b.id);
        assert!(valid_id(&a.id) && valid_id(&b.id));
        let packs = list(&store).unwrap();
        assert_eq!(packs.iter().map(|p| p.order).collect::<Vec<_>>(), [0, 1]);
        assert!(packs.iter().all(|p| p.enabled && p.files == 1));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_refused_pack_leaves_nothing_behind() {
        let d = temp("lib-refused");
        let store = d.join("Mods");
        let z = zip_of(&d, "bad.zip", &[("content/a.png", PNG), ("content/x.dll", b"MZ")]);
        assert!(matches!(import(&store, &z, 1), Err(PackError::Refused { .. })));
        assert!(files_under(&store.join(LIBRARY_DIR)).is_empty());
        assert!(std::fs::read_dir(store.join(LIBRARY_DIR)).unwrap().next().is_none());
        assert!(list(&store).unwrap().is_empty());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn an_id_that_is_a_path_is_refused_without_touching_disk() {
        let d = temp("lib-id");
        let store = d.join("Mods");
        let z = zip_of(&d, "a.zip", &[("content/a.png", PNG)]);
        import(&store, &z, 1).unwrap();
        let before = std::fs::read(store.join(INDEX_FILE)).unwrap();
        for bad in ["../x", "..\\..\\x", "0123456789ABCDEF", "", "0123456789abcde/"] {
            assert_eq!(remove(&store, bad), Err("not_found".to_string()), "{bad}");
            assert_eq!(set_enabled(&store, bad, false), Err("not_found".to_string()), "{bad}");
        }
        assert_eq!(std::fs::read(store.join(INDEX_FILE)).unwrap(), before);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn the_lower_pack_wins_on_the_same_file() {
        let d = temp("lib-order");
        let store = d.join("Mods");
        let png_b = [PNG, b"B"].concat();
        let a = import(&store, &zip_of(&d, "a.zip", &[("content/a.png", PNG), ("content/only-a.png", PNG)]), 1).unwrap();
        let b = import(&store, &zip_of(&d, "b.zip", &[("Content/A.png", &png_b)]), 2).unwrap();
        let files = enabled_files(&store).unwrap();
        assert_eq!(files.len(), 2);
        let a_png = files.iter().find(|(r, _)| r.eq_ignore_ascii_case("content/a.png")).unwrap();
        assert_eq!(std::fs::read(&a_png.1).unwrap(), png_b);
        reorder(&store, &[b.id.clone(), a.id.clone()]).unwrap();
        let files = enabled_files(&store).unwrap();
        let a_png = files.iter().find(|(r, _)| r.eq_ignore_ascii_case("content/a.png")).unwrap();
        assert_eq!(std::fs::read(&a_png.1).unwrap(), PNG);
        set_enabled(&store, &a.id, false).unwrap();
        assert_eq!(enabled_files(&store).unwrap().len(), 1);
        assert_eq!(reorder(&store, &[a.id.clone()]), Err("not_found".to_string()));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn an_unreadable_list_is_an_error_and_is_never_overwritten() {
        let d = temp("lib-bad-index");
        let store = d.join("Mods");
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(store.join(INDEX_FILE), b"{not json").unwrap();
        let z = zip_of(&d, "a.zip", &[("content/a.png", PNG)]);
        assert!(import(&store, &z, 1).is_err());
        assert_eq!(list(&store), Err(INDEX_UNREADABLE.to_string()));
        assert!(set_enabled(&store, "0123456789abcdef", true).is_err());
        assert_eq!(std::fs::read(store.join(INDEX_FILE)).unwrap(), b"{not json");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_dll_put_by_hand_in_the_library_is_named() {
        let d = temp("lib-hand");
        let store = d.join("Mods");
        let item = import(&store, &zip_of(&d, "a.zip", &[("content/a.png", PNG)]), 1).unwrap();
        std::fs::write(pack_dir(&store, &item.id).join("content").join("x.dll"), b"MZ").unwrap();
        assert_eq!(enabled_files(&store), Err("library:content/x.dll".to_string()));
        std::fs::remove_file(pack_dir(&store, &item.id).join("content").join("x.dll")).unwrap();
        std::fs::write(pack_dir(&store, &item.id).join("content").join("a.png"), b"MZ").unwrap();
        assert_eq!(enabled_files(&store), Err("library:content/a.png".to_string()));
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// Revisão de segurança da frente E: o Explorer deixa `desktop.ini` /
    /// `Thumbs.db` numa pasta que a pessoa abriu. Isso não pode travar todo
    /// aplicar; o lixo inerte é pulado (nunca copiado), como na importação.
    #[test]
    fn explorer_junk_in_the_library_is_skipped_not_fatal() {
        let d = temp("lib-junk");
        let store = d.join("Mods");
        let item = import(&store, &zip_of(&d, "a.zip", &[("content/a.png", PNG)]), 1).unwrap();
        let dir = pack_dir(&store, &item.id);
        std::fs::write(dir.join("desktop.ini"), b"[.ShellClassInfo]").unwrap();
        std::fs::write(dir.join("content").join("Thumbs.db"), b"junk").unwrap();
        let files = enabled_files(&store).unwrap();
        assert_eq!(files.iter().map(|f| f.0.as_str()).collect::<Vec<_>>(), vec!["content/a.png"]);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn removing_a_pack_deletes_its_folder() {
        let d = temp("lib-remove");
        let store = d.join("Mods");
        let item = import(&store, &zip_of(&d, "a.zip", &[("content/a.png", PNG)]), 1).unwrap();
        assert!(pack_dir(&store, &item.id).is_dir());
        remove(&store, &item.id).unwrap();
        assert!(!pack_dir(&store, &item.id).exists());
        assert!(list(&store).unwrap().is_empty());
        std::fs::remove_dir_all(&d).unwrap();
    }
}

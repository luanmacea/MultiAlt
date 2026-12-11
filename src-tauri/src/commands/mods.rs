// Página Mods (docs/features/mods.md): pacotes de aparência (texturas, sons,
// fontes, cursores) importados, aplicados na pasta de versão do Roblox e
// desfeitos com "Remove mods". Grátis, nas duas builds.
//
// - A tela nunca manda caminho de arquivo: o `.zip` é escolhido na caixa do
//   Windows aqui, copiado para `Mods/staging/<código>.zip` e a tela só recebe o
//   código da prévia (o arquivo não pode ser trocado entre a prévia e o "Add").
// - A pasta alvo que a tela manda só vale se estiver na lista de alvos montada
//   aqui (`candidate_targets`).
// - Uma operação por vez (`busy`). Disco sempre em `spawn_blocking`.
// - Nada aqui está no caminho do launch: recusar "Apply" com cliente aberto
//   não é recusar launch (regra nº 1 intacta).

use crate::mods::apply::{self as mods_apply_mod, RobloxGuard};
use crate::mods::library::{self as mods_library, PackItem};
use crate::mods::pack::{self as mods_pack, Meta};
use crate::mods::target::{self as mods_target, ModTarget, TargetKind};

/// Uma operação de mods por vez (aplicar, remover, importar, mexer na lista).
static MODS_BUSY: AtomicBool = AtomicBool::new(false);

struct ModsBusyGuard;

impl Drop for ModsBusyGuard {
    fn drop(&mut self) {
        MODS_BUSY.store(false, Ordering::SeqCst);
    }
}

fn mods_lock() -> Result<ModsBusyGuard, String> {
    if MODS_BUSY.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    Ok(ModsBusyGuard)
}

fn mods_store_dir() -> std::path::PathBuf {
    data::settings::get_runtime_data_dir().join("Mods")
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ModsTargetView {
    dir: String,
    label: String,
    kind: TargetKind,
    current: bool,
    status: &'static str,
    applied_files: usize,
    in_use: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct ModsView {
    packs: Vec<PackItem>,
    targets: Vec<ModsTargetView>,
    roblox_updated: bool,
    supported: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ModsPackPreview {
    token: String,
    file_name: String,
    meta: Meta,
    files: u32,
    bytes: u64,
    ignored: u32,
}

/// As versões do catálogo do app com o exe, como `(pasta, rótulo)`.
fn mods_catalog_dirs(catalog: &VersionsCatalogStore) -> Vec<(std::path::PathBuf, String)> {
    catalog
        .list()
        .into_iter()
        .filter(|e| e.has_player_exe())
        .map(|e| {
            let shown = e.display_version.clone().unwrap_or_else(|| e.version_hash.clone());
            (std::path::PathBuf::from(&e.install_path), format!("{shown} ({})", e.channel))
        })
        .collect()
}

/// A lista que a tela mostra. Puro sobre o disco da pasta de dados: os alvos
/// e o "em uso" vêm de fora.
fn mods_build_view(
    store: &Path,
    targets: &[ModTarget],
    in_use: &dyn Fn(&Path) -> bool,
    supported: bool,
) -> Result<ModsView, String> {
    let packs = mods_library::list(store)?;
    let views: Vec<ModsTargetView> = targets
        .iter()
        .map(|t| {
            let applied = mods_apply_mod::applied_files(store, &t.dir);
            let status = match applied {
                Some(_) if t.kind == TargetKind::Official && !t.current => "appliedToOldBuild",
                Some(_) => "applied",
                None => "notApplied",
            };
            ModsTargetView {
                dir: t.dir.to_string_lossy().into_owned(),
                label: t.label.clone(),
                kind: t.kind,
                current: t.current,
                status,
                applied_files: applied.unwrap_or(0),
                in_use: in_use(&t.dir),
            }
        })
        .collect();
    // O Roblox atualizou: a pasta oficial atual está sem mods, mas uma oficial
    // anterior tinha (o diário dela ainda existe).
    let roblox_updated = targets.iter().find(|t| t.current).is_some_and(|cur| {
        mods_apply_mod::applied_files(store, &cur.dir).is_none()
            && packs.iter().any(|p| p.enabled)
            && mods_apply_mod::all_journals(store)
                .iter()
                .any(|j| j.official() && !mods_target::same_dir(Path::new(j.dir()), &cur.dir))
    });
    Ok(ModsView { packs, targets: views, roblox_updated, supported })
}

/// A pasta que a tela pediu, se for uma das permitidas (nunca confiar no
/// caminho da tela).
fn mods_resolve_target(target_dir: &str, targets: &[ModTarget]) -> Result<ModTarget, String> {
    targets
        .iter()
        .find(|t| mods_target::same_dir(&t.dir, Path::new(target_dir)))
        .cloned()
        .ok_or_else(|| "not_allowed".to_string())
}

/// Arquivo escolhido para importar: caminho comum de unidade (nada de rede,
/// `\\?\`, `\\.\`), arquivo de verdade, sem link (puro sobre o disco).
fn mods_import_path_ok(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    let mut comps = path.components();
    let disk = matches!(comps.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)));
    let root = matches!(comps.next(), Some(Component::RootDir));
    let plain = comps.all(|c| matches!(c, Component::Normal(_)));
    disk && root
        && plain
        && std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && !mods_pack::is_reparse(&m))
}

/// Copia o pacote escolhido para a pasta de espera e lê tudo (sem importar).
fn mods_stage_and_inspect(store: &Path, picked: &Path) -> Result<ModsPackPreview, String> {
    if !mods_import_path_ok(picked) {
        return Err("local_only".into());
    }
    let len = std::fs::metadata(picked).map_err(|e| e.to_string())?.len();
    if len > mods_pack::MAX_PACK_BYTES {
        return Err("too_big".into());
    }
    let staging = store.join("staging");
    // Uma prévia por vez: o que sobrou de antes sai.
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let token = mods_library::new_id();
    let staged = staging.join(format!("{token}.zip"));
    std::fs::copy(picked, &staged).map_err(|e| e.to_string())?;
    match mods_pack::inspect_zip(&staged) {
        Ok(listing) => Ok(ModsPackPreview {
            token,
            file_name: picked
                .file_name()
                .map(|n| n.to_string_lossy().chars().filter(|c| !c.is_control()).take(120).collect())
                .unwrap_or_default(),
            meta: listing.meta,
            files: listing.files.len() as u32,
            bytes: listing.total_bytes,
            ignored: listing.ignored,
        }),
        Err(e) => {
            let _ = std::fs::remove_file(&staged);
            Err(e.code())
        }
    }
}

/// Importa a prévia `token` (já conferida e copiada) para a biblioteca.
fn mods_import_staged(store: &Path, token: &str, now: i64) -> Result<PackItem, String> {
    if !mods_library::valid_id(token) {
        return Err("expired".into());
    }
    let staged = store.join("staging").join(format!("{token}.zip"));
    if !staged.is_file() {
        return Err("expired".into());
    }
    let result = mods_library::import(store, &staged, now).map_err(|e| e.code());
    let _ = std::fs::remove_file(&staged);
    result
}

fn mods_applied_line(version: &str, files: u32) -> LogMsg {
    log_msg!("Mods applied to {{version}} ({{files}} files)", version = version.to_string(), files = files)
}

fn mods_removed_line(version: &str) -> LogMsg {
    log_msg!("Mods removed from {{version}}", version = version.to_string())
}

fn mods_targets_now(catalog: &VersionsCatalogStore) -> Vec<ModTarget> {
    mods_target::candidate_targets(&mods_catalog_dirs(catalog))
}

#[tauri::command]
async fn mods_list(catalog: tauri::State<'_, VersionsCatalogStore>) -> Result<ModsView, String> {
    let catalog_dirs = mods_catalog_dirs(&catalog);
    tokio::task::spawn_blocking(move || {
        let targets = mods_target::candidate_targets(&catalog_dirs);
        let in_use = |dir: &Path| !mods_target::roblox_pids_in_folder(dir).is_empty();
        mods_build_view(&mods_store_dir(), &targets, &in_use, cfg!(windows))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Abre a caixa do Windows para escolher o `.zip` e devolve a prévia (nada é
/// importado ainda). `None` = cancelou.
#[tauri::command]
async fn mods_inspect(window: tauri::WebviewWindow) -> Result<Option<ModsPackPreview>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let title = "Choose a mod pack (.zip)".to_string();
        tokio::task::spawn_blocking(move || -> Result<Option<ModsPackPreview>, String> {
            let Some(picked) = platform::windows::pick_zip_file(owner, &title)? else { return Ok(None) };
            // A trava vem depois da caixa (não prende as outras ações enquanto
            // a pessoa escolhe): o staging é apagado aqui e não pode sumir no
            // meio de um `mods_import`.
            let _busy = mods_lock()?;
            mods_stage_and_inspect(&mods_store_dir(), &picked).map(Some)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("unsupported".into())
    }
}

#[tauri::command]
async fn mods_import(app: tauri::AppHandle, token: String) -> Result<PackItem, String> {
    let _busy = mods_lock()?;
    let now = chrono::Utc::now().timestamp_millis();
    let item = tokio::task::spawn_blocking(move || mods_import_staged(&mods_store_dir(), &token, now))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("mods-changed", ());
    Ok(item)
}

#[tauri::command]
async fn mods_set_enabled(app: tauri::AppHandle, id: String, enabled: bool) -> Result<(), String> {
    let _busy = mods_lock()?;
    tokio::task::spawn_blocking(move || mods_library::set_enabled(&mods_store_dir(), &id, enabled))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("mods-changed", ());
    Ok(())
}

#[tauri::command]
async fn mods_reorder(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    let _busy = mods_lock()?;
    tokio::task::spawn_blocking(move || mods_library::reorder(&mods_store_dir(), &ids))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("mods-changed", ());
    Ok(())
}

#[tauri::command]
async fn mods_remove_pack(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let _busy = mods_lock()?;
    tokio::task::spawn_blocking(move || mods_library::remove(&mods_store_dir(), &id))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("mods-changed", ());
    Ok(())
}

#[tauri::command]
async fn mods_apply(
    app: tauri::AppHandle,
    catalog: tauri::State<'_, VersionsCatalogStore>,
    target_dir: String,
) -> Result<mods_apply_mod::ApplyReport, String> {
    let _busy = mods_lock()?;
    let target = mods_resolve_target(&target_dir, &mods_targets_now(&catalog))?;
    let label = target.label.clone();
    let report = tokio::task::spawn_blocking(move || {
        let store = mods_store_dir();
        let official = target.kind == TargetKind::Official;
        let report = mods_apply_mod::apply(&RobloxGuard, &store, &target.dir, official).map_err(|e| e.code())?;
        if official && target.current {
            mods_apply_mod::forget_vanished_official(&store);
        }
        Ok::<_, String>(report)
    })
    .await
    .map_err(|e| e.to_string())??;
    emit_session_log(&app, "info", "mods", mods_applied_line(&label, report.files));
    let _ = app.emit("mods-changed", ());
    Ok(report)
}

#[tauri::command]
async fn mods_restore(
    app: tauri::AppHandle,
    catalog: tauri::State<'_, VersionsCatalogStore>,
    target_dir: String,
) -> Result<mods_apply_mod::RestoreReport, String> {
    let _busy = mods_lock()?;
    let target = mods_resolve_target(&target_dir, &mods_targets_now(&catalog))?;
    let label = target.label.clone();
    let report = tokio::task::spawn_blocking(move || {
        mods_apply_mod::remove(&RobloxGuard, &mods_store_dir(), &target.dir).map_err(|e| e.code())
    })
    .await
    .map_err(|e| e.to_string())??;
    emit_session_log(&app, "info", "mods", mods_removed_line(&label));
    let _ = app.emit("mods-changed", ());
    Ok(report)
}

#[cfg(test)]
mod mods_command_tests {
    use super::*;
    use crate::mods::pack::mods_test_support::*;

    fn official(dir: &Path, current: bool) -> ModTarget {
        ModTarget {
            dir: dir.to_path_buf(),
            label: dir.file_name().unwrap().to_string_lossy().into_owned(),
            kind: TargetKind::Official,
            current,
        }
    }

    #[test]
    fn a_target_dir_from_the_screen_must_be_one_of_the_listed_ones() {
        let targets = vec![official(Path::new(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc"), true)];
        assert!(mods_resolve_target(r"c:\users\a\appdata\local\roblox\versions\VERSION-ABC", &targets).is_ok());
        for bad in [r"C:\Windows\System32", r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc\..\..", ""] {
            assert_eq!(mods_resolve_target(bad, &targets), Err("not_allowed".to_string()), "{bad}");
        }
    }

    #[test]
    fn an_import_path_must_be_a_plain_local_file() {
        for bad in [r"\\server\share\pack.zip", r"\\?\C:\pack.zip", r"\\.\PhysicalDrive0", r"pack.zip", r"C:\missing\pack.zip"] {
            assert!(!mods_import_path_ok(Path::new(bad)), "{bad}");
        }
        let d = temp("cmd-path");
        let z = d.join("p.zip");
        zip_with(&z, &[("content/a.png", PNG)]);
        assert!(mods_import_path_ok(&z));
        assert!(!mods_import_path_ok(&d), "a folder is not a pack file");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_pack_is_staged_then_imported_by_its_token_only() {
        let d = temp("cmd-stage");
        let store = d.join("Mods");
        let z = d.join("Classic cursor.zip");
        zip_with(&z, &[("mod.json", br#"{"name":"Classic"}"#), ("content/a.png", PNG), ("readme.txt", b"hi")]);
        let preview = mods_stage_and_inspect(&store, &z).unwrap();
        assert_eq!((preview.files, preview.ignored, preview.meta.name.as_str()), (1, 1, "Classic"));
        assert_eq!(preview.file_name, "Classic cursor.zip");
        // O original pode mudar depois da prévia: importa a cópia conferida.
        zip_with(&z, &[("content/x.dll", b"MZ")]);
        assert_eq!(mods_import_staged(&store, "../../x", 1), Err("expired".to_string()));
        let item = mods_import_staged(&store, &preview.token, 1).unwrap();
        assert_eq!(item.files, 1);
        assert_eq!(mods_import_staged(&store, &preview.token, 1), Err("expired".to_string()), "a token works once");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_refused_pack_is_not_kept_in_staging() {
        let d = temp("cmd-refused");
        let store = d.join("Mods");
        let z = d.join("bad.zip");
        zip_with(&z, &[("content/a.png", PNG), ("content/x.dll", b"MZ")]);
        assert_eq!(mods_stage_and_inspect(&store, &z), Err("refused:content/x.dll:type".to_string()));
        assert!(files_under(&store.join("staging")).is_empty());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_new_roblox_build_shows_mods_as_not_applied() {
        let d = temp("cmd-update");
        let store = d.join("Mods");
        let root = d.join("Versions");
        write_tree(&root, &[("version-old/RobloxPlayerBeta.exe", b"MZ"), ("version-old/content/sounds/ouch.ogg", b"OggS r")]);
        let z = d.join("p.zip");
        zip_with(&z, &[("content/sounds/ouch.ogg", b"OggS mod")]);
        mods_library::import(&store, &z, 1).unwrap();
        let any = |_: &Path| true;
        struct Free;
        impl mods_apply_mod::FolderGuard for Free {
            fn in_use(&self, _: &Path) -> bool {
                false
            }
        }
        mods_apply_mod::apply_with(&Free, &any, &store, &root.join("version-old"), true).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        write_tree(&root, &[("version-new/RobloxPlayerBeta.exe", b"MZ")]);
        let targets = mods_target::official_targets_in(&root);
        let view = mods_build_view(&store, &targets, &|_| false, true).unwrap();
        let by = |label: &str| view.targets.iter().find(|t| t.label == label).unwrap().status;
        assert_eq!(by("version-new"), "notApplied");
        assert_eq!(by("version-old"), "appliedToOldBuild");
        assert!(view.roblox_updated);
        // O Roblox apaga a pasta velha: some sem erro.
        std::fs::remove_dir_all(root.join("version-old")).unwrap();
        let targets = mods_target::official_targets_in(&root);
        let view = mods_build_view(&store, &targets, &|_| false, true).unwrap();
        assert_eq!(view.targets.len(), 1);
        mods_apply_mod::forget_vanished_official(&store);
        assert!(mods_apply_mod::all_journals(&store).is_empty());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn in_use_is_shown_per_folder() {
        let d = temp("cmd-inuse");
        let store = d.join("Mods");
        let a = d.join("version-a");
        let targets = vec![official(&a, true)];
        let view = mods_build_view(&store, &targets, &|dir| dir == a.as_path(), true).unwrap();
        assert!(view.targets[0].in_use);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn only_one_mods_action_runs_at_a_time() {
        let first = mods_lock().unwrap();
        assert_eq!(mods_lock().err(), Some("busy".to_string()));
        drop(first);
        assert!(mods_lock().is_ok());
    }

    #[test]
    fn the_console_lines_say_what_happened() {
        assert_eq!(mods_applied_line("version-abc", 3).render(), "Mods applied to version-abc (3 files)");
        assert_eq!(mods_removed_line("version-abc").render(), "Mods removed from version-abc");
    }
}

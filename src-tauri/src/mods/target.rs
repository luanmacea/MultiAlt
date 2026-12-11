//! Onde mods podem ir (docs/features/mods.md): só a pasta **oficial** do
//! Roblox (`%LOCALAPPDATA%\Roblox\Versions\version-*`) e as do catálogo do app
//! (`RobloxVersions\<canal>\version-*`). Pasta de bootstrapper (Bloxstrap,
//! Fishstrap...) nunca: eles têm mods próprios e reescrevem a pasta.

use std::path::{Component, Path, PathBuf, Prefix};

use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    Official,
    Catalog,
}

/// Uma pasta de versão onde os mods podem ir.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModTarget {
    pub dir: PathBuf,
    pub label: String,
    pub kind: TargetKind,
    /// A pasta oficial mais nova (a que o Roblox usa agora).
    pub current: bool,
}

fn norm(p: &Path) -> String {
    p.to_string_lossy().to_lowercase().replace('/', "\\").trim_end_matches('\\').to_owned()
}

/// `path` é `dir` ou está debaixo dele, sem diferenciar maiúscula (puro).
pub fn inside(path: &Path, dir: &Path) -> bool {
    let (p, d) = (norm(path), norm(dir));
    p == d || p.strip_prefix(&d).is_some_and(|rest| rest.starts_with('\\'))
}

/// Mesma pasta, escrita de outro jeito (maiúscula, barra) (puro).
pub fn same_dir(a: &Path, b: &Path) -> bool {
    norm(a) == norm(b)
}

/// Caminho absoluto de unidade (`C:\...`), só com nomes comuns: nada de `..`,
/// `.`, `\\?\`, `\\.\` nem rede (puro).
fn plain_absolute(dir: &Path) -> bool {
    let mut comps = dir.components();
    let disk = matches!(comps.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)));
    let root = matches!(comps.next(), Some(Component::RootDir));
    disk && root && comps.all(|c| matches!(c, Component::Normal(_)))
}

/// `version-` + letras e números (puro).
pub fn version_name_ok(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.strip_prefix("version-").is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric()))
}

fn channel_name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A raiz que autoriza `dir`, se alguma autoriza (puro: só olha o texto).
pub fn allowed_root_in(dir: &Path, official_root: Option<&Path>, catalog_root: Option<&Path>) -> Option<PathBuf> {
    if !plain_absolute(dir) {
        return None;
    }
    let name = dir.file_name()?.to_str()?;
    if !version_name_ok(name) {
        return None;
    }
    let parent = dir.parent()?;
    if let Some(root) = official_root {
        if same_dir(parent, root) {
            return Some(root.to_path_buf());
        }
    }
    if let Some(root) = catalog_root {
        let channel = parent.file_name()?.to_str()?;
        if channel_name_ok(channel) && parent.parent().is_some_and(|gp| same_dir(gp, root)) {
            return Some(root.to_path_buf());
        }
    }
    None
}

/// Algum pedaço entre `root` (inclusive) e `dir` é link ou junção? Pasta que
/// não existe também conta (não há onde escrever).
pub fn has_reparse_between(root: &Path, dir: &Path) -> bool {
    let mut at = Some(dir);
    while let Some(p) = at {
        match std::fs::symlink_metadata(p) {
            Ok(meta) if super::pack::is_reparse(&meta) => return true,
            Ok(meta) if !meta.is_dir() => return true,
            Ok(_) => {}
            Err(_) => return true,
        }
        if same_dir(p, root) {
            return false;
        }
        at = p.parent();
    }
    true
}

/// `%LOCALAPPDATA%\Roblox\Versions` (só no Windows).
pub fn official_root() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    std::env::var_os("LOCALAPPDATA").map(|l| PathBuf::from(l).join("Roblox").join("Versions"))
}

/// A pasta das builds que o próprio app baixa.
pub fn catalog_root() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    crate::data::versions::ram_managed_versions_root()
}

/// Regra completa: raiz permitida pelo texto **e** nenhum link no caminho,
/// conferido no disco agora (chamar de novo logo antes de escrever).
pub fn is_allowed_target_with(dir: &Path, official: Option<&Path>, catalog: Option<&Path>) -> bool {
    match allowed_root_in(dir, official, catalog) {
        Some(root) => !has_reparse_between(&root, dir),
        None => false,
    }
}

pub fn is_allowed_target(dir: &Path) -> bool {
    is_allowed_target_with(dir, official_root().as_deref(), catalog_root().as_deref())
}

/// As pastas oficiais com o exe do Roblox, a mais nova primeiro (e marcada
/// como atual).
pub fn official_targets_in(root: &Path) -> Vec<ModTarget> {
    let Ok(rd) = std::fs::read_dir(root) else { return Vec::new() };
    let mut found: Vec<(std::time::SystemTime, PathBuf, String)> = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let dir = e.path();
        if !version_name_ok(&name) {
            continue;
        }
        let exe = dir.join("RobloxPlayerBeta.exe");
        let Ok(meta) = std::fs::metadata(&exe) else { continue };
        if !meta.is_file() || !is_allowed_target_with(&dir, Some(root), None) {
            continue;
        }
        found.push((meta.modified().unwrap_or(std::time::UNIX_EPOCH), dir, name));
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.cmp(&b.2)));
    found
        .into_iter()
        .enumerate()
        .map(|(i, (_, dir, name))| ModTarget { dir, label: name, kind: TargetKind::Official, current: i == 0 })
        .collect()
}

/// Todas as pastas onde os mods podem ir: as oficiais e as do catálogo
/// (`(pasta, rótulo)` vindas do `VersionsCatalogStore`), cada uma passando por
/// `is_allowed_target`. A tela só pode apontar uma destas.
pub fn candidate_targets(catalog: &[(PathBuf, String)]) -> Vec<ModTarget> {
    let mut out = official_root().map(|r| official_targets_in(&r)).unwrap_or_default();
    for (dir, label) in catalog {
        if dir.join("RobloxPlayerBeta.exe").is_file()
            && is_allowed_target(dir)
            && !out.iter().any(|t| same_dir(&t.dir, dir))
        {
            out.push(ModTarget { dir: dir.clone(), label: label.clone(), kind: TargetKind::Catalog, current: false });
        }
    }
    out
}

/// Clientes do Roblox abertos de `dir` (inclusive pelo site). Fora do
/// Windows não há pasta de versão: vazio.
pub fn roblox_pids_in_folder(dir: &Path) -> Vec<u32> {
    #[cfg(windows)]
    {
        crate::platform::windows::roblox_pids_in_folder(dir)
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        Vec::new()
    }
}

#[cfg(test)]
mod mods_target_tests {
    use super::super::pack::mods_test_support::*;
    use super::*;

    const OFFICIAL: &str = r"C:\Users\a\AppData\Local\Roblox\Versions";
    const CATALOG: &str = r"C:\Users\a\AppData\Local\Roblox Account Manager\RobloxVersions";

    fn allowed(dir: &str) -> bool {
        allowed_root_in(Path::new(dir), Some(Path::new(OFFICIAL)), Some(Path::new(CATALOG))).is_some()
    }

    #[test]
    fn the_official_and_catalog_version_folders_are_allowed() {
        assert!(allowed(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc"));
        assert!(allowed(r"c:\users\A\appdata\local\roblox\VERSIONS\Version-ABC"));
        assert!(allowed(r"C:\Users\a\AppData\Local\Roblox Account Manager\RobloxVersions\LIVE\version-abc"));
    }

    #[test]
    fn anything_else_is_refused() {
        for bad in [
            r"C:\Users\a\AppData\Local\Bloxstrap\Versions\version-abc",
            r"C:\Users\a\AppData\Local\Fishstrap\Versions\version-abc",
            r"C:\Users\a\AppData\Local\Roblox\Versions",
            r"C:\Users\a\AppData\Local\Roblox\Versions\abc",
            r"C:\Users\a\AppData\Local\Roblox\Versions\version-",
            r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc\..\..",
            r"C:\Users\a\AppData\Local\Roblox\Versions\x\..\version-abc",
            r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc\content",
            r"\\?\C:\Users\a\AppData\Local\Roblox\Versions\version-abc",
            r"\\server\share\Roblox\Versions\version-abc",
            r"Roblox\Versions\version-abc",
            r"C:\Users\a\AppData\Local\Roblox Account Manager\RobloxVersions\version-abc",
            r"C:\Users\a\AppData\Local\Roblox Account Manager\RobloxVersions\a\b\version-abc",
            r"C:\Windows\System32",
        ] {
            assert!(!allowed(bad), "{bad}");
        }
    }

    #[test]
    fn inside_compares_like_windows() {
        let d = Path::new(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abc");
        assert!(inside(Path::new(r"c:\users\A\appdata\local\roblox\VERSIONS\version-abc\RobloxPlayerBeta.exe"), d));
        assert!(!inside(Path::new(r"C:\Users\a\AppData\Local\Roblox\Versions\version-abcd\x.exe"), d));
        assert!(!inside(Path::new(r"C:\Users\a\AppData\Local\Bloxstrap\Versions\version-abc\x.exe"), d));
    }

    #[test]
    fn real_folders_newest_first_and_marked_current() {
        let d = temp("targets");
        let root = d.join("Versions");
        write_tree(&root, &[("version-old/RobloxPlayerBeta.exe", b"MZ"), ("version-studio/RobloxStudioBeta.exe", b"MZ")]);
        std::thread::sleep(std::time::Duration::from_millis(30));
        write_tree(&root, &[("version-new/RobloxPlayerBeta.exe", b"MZ"), ("notaversion/RobloxPlayerBeta.exe", b"MZ")]);
        let got = official_targets_in(&root);
        assert_eq!(got.iter().map(|t| (t.label.as_str(), t.current)).collect::<Vec<_>>(), [("version-new", true), ("version-old", false)]);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_in_the_path_is_refused() {
        let d = temp("targets-junction");
        let root = d.join("Versions");
        write_tree(&d, &[("elsewhere/RobloxPlayerBeta.exe", b"MZ")]);
        std::fs::create_dir_all(&root).unwrap();
        let link = root.join("version-abc");
        use std::os::windows::process::CommandExt;
        let ok = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW: nada de console na tela do dono
            .arg(&link)
            .arg(d.join("elsewhere"))
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok);
        assert!(allowed_root_in(&link, Some(&root), None).is_some(), "the text alone looks fine");
        assert!(!is_allowed_target_with(&link, Some(&root), None));
        assert!(official_targets_in(&root).is_empty());
        std::fs::remove_dir(&link).unwrap();
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_missing_folder_is_not_a_target() {
        let d = temp("targets-missing");
        let root = d.join("Versions");
        std::fs::create_dir_all(&root).unwrap();
        assert!(!is_allowed_target_with(&root.join("version-abc"), Some(&root), None));
        std::fs::create_dir_all(root.join("version-abc")).unwrap();
        assert!(is_allowed_target_with(&root.join("version-abc"), Some(&root), None));
        std::fs::remove_dir_all(&d).unwrap();
    }
}

// Onde ficam os dados do app e como se chamam os arquivos. Os nomes são
// formato de dado (docs/rebrand-multialt.md): backups, migração e versões
// antigas dependem deles. Spec B13, §8.

pub const APP_DIR_NAME: &str = "Roblox Account Manager";
/// Arquivo ao lado do exe que liga o modo portátil (dados na pasta do exe).
pub const PORTABLE_MARKER: &str = "portable.txt";
/// Variável de ambiente que força a pasta de dados.
pub const DATA_DIR_ENV: &str = "RAM_DATA_DIR";

/// Arquivos de dados, na ordem em que a migração e os backups os tratam.
pub const DATA_FILES: &[&str] = &[
    "AccountData.json",
    "AccountData.key",
    "RAMSettings.ini",
    "RAMTheme.ini",
    "RAMThemePresets.json",
    "RAMScripts.json",
    "RAMAvatars.json",
    "RAMGameLists.json",
    "RAMLaunchPresets.json",
    "RAMRecordings.json",
    crate::data::session_history::SESSION_HISTORY_FILE_NAME,
    "AccountControlData.json",
];

/// Pastas de dados (copiadas inteiras).
pub const DATA_DIRS: &[&str] = &["RAMThemeFonts", "python", "javascript"];

const THEME_FONTS_DIR_NAME: &str = "RAMThemeFonts";

/// A pasta do executável (ou a pasta atual, se não der para saber).
pub fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// A pasta de dados do perfil do usuário, conforme o sistema.
pub fn app_data_root() -> Option<PathBuf> {
    let base = if cfg!(target_os = "windows") {
        env_path("LOCALAPPDATA")?
    } else if cfg!(target_os = "macos") {
        env_path("HOME")?.join("Library").join("Application Support")
    } else {
        env_path("XDG_DATA_HOME").or_else(|| env_path("HOME").map(|home| home.join(".local").join("share")))?
    };
    Some(base.join(APP_DIR_NAME))
}

/// Quem vence: a variável de ambiente (se não vazia), o modo portátil, o perfil
/// do usuário e, sem nada disso, a pasta do exe.
fn decide_data_dir(env_override: Option<PathBuf>, portable: bool, app_root: Option<PathBuf>, exe_dir: PathBuf) -> PathBuf {
    if let Some(forced) = env_override.filter(|p| !p.as_os_str().is_empty()) {
        return forced;
    }
    if portable {
        return exe_dir;
    }
    app_root.unwrap_or(exe_dir)
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn same_place(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    matches!((a.canonicalize(), b.canonicalize()), (Ok(x), Ok(y)) if x == y)
}

/// Copia para `to` o que existe em `from` e ainda não existe em `to`. Nunca
/// sobrescreve nem apaga. Devolve os nomes copiados (arquivos, depois pastas).
pub fn migrate_data_files(from: &Path, to: &Path) -> Vec<String> {
    if same_place(from, to) || !from.exists() || fs::create_dir_all(to).is_err() {
        return Vec::new();
    }
    let mut copied = Vec::new();
    for name in DATA_FILES {
        let (src, dst) = (from.join(name), to.join(name));
        if src.is_file() && !dst.exists() && fs::copy(&src, &dst).is_ok() {
            copied.push(name.to_string());
        }
    }
    for name in DATA_DIRS {
        let (src, dst) = (from.join(name), to.join(name));
        if src.is_dir() && !dst.exists() && copy_tree(&src, &dst).is_ok() {
            copied.push(name.to_string());
        }
    }
    copied
}

/// A pasta de dados deste processo: decidida uma vez, criada e completada com
/// o que estava na pasta do exe (instalações antigas guardavam tudo ali).
pub fn get_runtime_data_dir() -> PathBuf {
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        if cfg!(test) {
            // Teste nunca resolve a pasta de verdade, nem com `RAM_DATA_DIR`
            // (um `cargo test` roda com o app do dono aberto): pasta própria do
            // processo no temp, sem migração.
            let dir = std::env::temp_dir().join(format!("ram-test-data-{}", std::process::id()));
            let _ = fs::create_dir_all(&dir);
            return dir;
        }
        let exe = exe_dir();
        let portable = exe.join(PORTABLE_MARKER).exists();
        let dir = decide_data_dir(env_path(DATA_DIR_ENV), portable, app_data_root(), exe.clone());
        let _ = fs::create_dir_all(&dir);
        for name in migrate_data_files(&exe, &dir) {
            eprintln!("[data] migrated {name} from {} to {}", exe.display(), dir.display());
        }
        dir
    })
    .clone()
}

/// A mesma decisão de [`get_runtime_data_dir`], **sem efeito colateral**
/// (não cria a pasta nem migra nada): é o que a desinstalação usa para saber
/// onde estão os dados (docs/features/uninstall.md). Devolve a pasta e se
/// `RAM_DATA_DIR` a decidiu.
pub fn resolve_data_dir_for_uninstall() -> (PathBuf, bool) {
    let forced = env_path(DATA_DIR_ENV);
    let exe = exe_dir();
    let portable = exe.join(PORTABLE_MARKER).exists();
    let was_forced = forced.is_some();
    (decide_data_dir(forced, portable, app_data_root(), exe), was_forced)
}

fn in_data_dir(name: &str) -> PathBuf {
    get_runtime_data_dir().join(name)
}

pub fn get_settings_path() -> PathBuf {
    in_data_dir("RAMSettings.ini")
}

pub fn get_theme_path() -> PathBuf {
    in_data_dir("RAMTheme.ini")
}

pub fn get_theme_presets_path() -> PathBuf {
    in_data_dir("RAMThemePresets.json")
}

pub fn get_scripts_path() -> PathBuf {
    in_data_dir("RAMScripts.json")
}

pub fn get_game_lists_path() -> PathBuf {
    in_data_dir("RAMGameLists.json")
}

pub fn get_launch_presets_path() -> PathBuf {
    in_data_dir("RAMLaunchPresets.json")
}

pub fn get_session_history_path() -> PathBuf {
    in_data_dir(crate::data::session_history::SESSION_HISTORY_FILE_NAME)
}

pub fn get_theme_fonts_dir() -> PathBuf {
    in_data_dir(THEME_FONTS_DIR_NAME)
}

#[cfg(test)]
pub fn get_avatars_path() -> PathBuf {
    in_data_dir("RAMAvatars.json")
}

#[cfg(test)]
pub fn get_recordings_path() -> PathBuf {
    in_data_dir("RAMRecordings.json")
}

#[cfg(test)]
pub fn get_python_workspace_dir() -> PathBuf {
    in_data_dir("python")
}

#[cfg(test)]
pub fn get_js_workspace_dir() -> PathBuf {
    in_data_dir("javascript")
}

#[cfg(test)]
mod settings_paths_tests {
    use super::*;

    #[test]
    fn an_empty_env_override_does_not_count() {
        let exe = PathBuf::from("/opt/app");
        assert_eq!(decide_data_dir(Some(PathBuf::from("")), true, None, exe.clone()), exe);
    }

    #[test]
    fn every_data_dir_is_listed_and_the_font_dir_is_one_of_them() {
        assert!(DATA_DIRS.contains(&THEME_FONTS_DIR_NAME));
        assert_eq!(DATA_FILES.len(), 12);
        assert!(DATA_FILES.contains(&"RAMSessionHistory.jsonl"));
    }

    /// Teste nunca resolve a pasta de dados de verdade (%LOCALAPPDATA%): um
    /// `cargo test` rodando com o app aberto não pode criar, migrar nem gravar
    /// nada em `RAMSettings.ini` e companhia do usuário. Vale com ou sem
    /// `RAM_DATA_DIR` no ambiente.
    #[test]
    fn tests_never_resolve_the_real_data_folder() {
        let dir = get_runtime_data_dir();
        let temp = std::env::temp_dir();
        assert!(dir.starts_with(&temp), "data dir in tests outside the temp folder: {}", dir.display());
        if let Some(real) = app_data_root() {
            assert!(!dir.starts_with(&real), "tests resolved the real data folder: {}", dir.display());
            assert!(!get_settings_path().starts_with(&real));
        }
        assert!(get_settings_path().starts_with(&dir));
    }

    #[test]
    fn migrating_from_a_missing_folder_does_nothing() {
        let nowhere = std::env::temp_dir().join(format!("ram-paths-missing-{}", std::process::id()));
        let target = std::env::temp_dir().join(format!("ram-paths-target-{}", std::process::id()));
        assert!(migrate_data_files(&nowhere, &target).is_empty());
        assert!(!target.exists());
    }
}

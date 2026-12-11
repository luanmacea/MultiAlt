// Comandos Tauri das settings e do tema (nomes e argumentos são o IPC que o
// front e o lib.rs usam), mais os arquivos de fonte da pasta RAMThemeFonts.
// Spec B13, §7. As funções `*_in`/`*_impl` recebem a pasta, e os testes as
// chamam com uma pasta temporária.

/// Teto dos arquivos que chegam do front como bytes.
const MAX_UPLOAD_BYTES: usize = 20 * 1024 * 1024;
const UNSUPPORTED_FONT: &str = "Unsupported font extension (supported: .ttf, .otf, .woff, .woff2)";
const UNSUPPORTED_PRESET: &str =
    "Unsupported preset extension (supported: .json, .ram-theme.json, or .ram-theme.zip)";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeFontAssetImportResult {
    pub file: String,
    pub suggested_family: String,
}

// ---- RAMSettings.ini -----------------------------------------------------------

type SettingsState<'a> = tauri::State<'a, SettingsStore>;
type ThemeState<'a> = tauri::State<'a, ThemeStore>;
type PresetsState<'a> = tauri::State<'a, ThemePresetStore>;
/// Seção -> (chave -> valor), o formato que o front recebe.
type SettingsMap = HashMap<String, HashMap<String, String>>;

#[tauri::command]
pub fn get_all_settings(state: SettingsState<'_>) -> Result<SettingsMap, String> {
    state.get_all()
}

#[tauri::command]
pub fn get_setting(state: SettingsState<'_>, section: String, key: String) -> Result<Option<String>, String> {
    state.get(&section, &key)
}

#[tauri::command]
pub fn update_setting(
    app: tauri::AppHandle,
    state: SettingsState<'_>,
    section: String,
    key: String,
    value: String,
) -> Result<(), String> {
    state.set(&section, &key, &value)?;
    // O menu da bandeja segue o idioma do INI (B18 D5).
    if section == "General" && key == "Language" {
        crate::refresh_tray_menu(&app);
    }
    // DNS seguro vale na hora, para as próximas conexões (api/secure_dns.rs).
    if section == crate::api::secure_dns::SETTING_SECTION && key == crate::api::secure_dns::SETTING_KEY {
        crate::api::secure_dns::apply_setting(&value);
    }
    Ok(())
}

// ---- tema -----------------------------------------------------------------------

#[tauri::command]
pub fn get_theme(state: ThemeState<'_>) -> Result<ThemeData, String> {
    state.get()
}

#[tauri::command]
pub fn update_theme(state: ThemeState<'_>, theme: ThemeData) -> Result<(), String> {
    state.update(theme)
}

// ---- presets ----------------------------------------------------------------------

#[tauri::command]
pub fn get_theme_presets(state: PresetsState<'_>) -> Result<Vec<ThemePresetData>, String> {
    state.get_all()
}

#[tauri::command]
pub fn save_theme_preset(state: PresetsState<'_>, name: String, theme: ThemeData) -> Result<ThemePresetData, String> {
    state.save_preset(&name, theme)
}

#[tauri::command]
pub fn delete_theme_preset(state: PresetsState<'_>, preset_id: String) -> Result<(), String> {
    state.delete_preset(&preset_id)
}

#[tauri::command]
pub async fn import_theme_preset_file(state: PresetsState<'_>, path: String) -> Result<ThemePresetData, String> {
    state.import_preset_file(&path, &get_theme_fonts_dir())
}

#[tauri::command]
pub async fn export_theme_preset_file(name: String, theme: ThemeData) -> Result<String, String> {
    ThemePresetStore::export_preset_file(&name, theme, &get_runtime_data_dir(), &get_theme_fonts_dir())
}

#[tauri::command]
pub async fn import_theme_preset_bytes(
    state: PresetsState<'_>,
    file_name: String,
    file_data: Vec<u8>,
) -> Result<ThemePresetData, String> {
    import_theme_preset_bytes_impl(&state, &file_name, file_data, &get_theme_fonts_dir())
}

// ---- fontes -----------------------------------------------------------------------

#[tauri::command]
pub async fn import_theme_font_asset(path: String) -> Result<ThemeFontAssetImportResult, String> {
    import_theme_font_asset_in(&get_theme_fonts_dir(), path)
}

#[tauri::command]
pub async fn import_theme_font_bytes(file_name: String, file_data: Vec<u8>) -> Result<ThemeFontAssetImportResult, String> {
    import_theme_font_bytes_in(&get_theme_fonts_dir(), file_name, file_data)
}

#[tauri::command]
pub fn resolve_theme_font_asset(file: String) -> Result<String, String> {
    resolve_theme_font_asset_in(&get_theme_fonts_dir(), file)
}

/// Só o último componente de um caminho (o resto é ignorado).
fn last_component(raw: &str) -> Option<String> {
    let normalized = raw.trim().replace('\\', "/");
    Path::new(&normalized)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
}

fn lowercase_extension(name: &str) -> Option<String> {
    Path::new(name).extension().map(|e| e.to_string_lossy().to_ascii_lowercase())
}

/// Família sugerida: o nome do arquivo sem extensão.
fn suggested_font_family(name: &str) -> String {
    let stem = Path::new(name).file_stem().map(|s| s.to_string_lossy().trim().to_string()).unwrap_or_default();
    if stem.is_empty() { "Custom Font".to_string() } else { stem }
}

/// Guarda os bytes como `<sha256>.<ext>` (o mesmo conteúdo vira o mesmo arquivo).
fn store_font_bytes(fonts_dir: &Path, ext: &str, bytes: &[u8], source_name: &str) -> Result<ThemeFontAssetImportResult, String> {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(bytes);
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    let file = format!("{hex}.{ext}");
    fs::create_dir_all(fonts_dir).map_err(|e| format!("Failed to create fonts folder: {e}"))?;
    let target = fonts_dir.join(&file);
    if !target.exists() {
        fs::write(&target, bytes).map_err(|e| format!("Failed to save font file: {e}"))?;
    }
    Ok(ThemeFontAssetImportResult { file, suggested_family: suggested_font_family(source_name) })
}

fn import_theme_font_asset_in(fonts_dir: &Path, path: String) -> Result<ThemeFontAssetImportResult, String> {
    let source = PathBuf::from(path.trim());
    if !source.exists() {
        return Err("Font file does not exist".to_string());
    }
    if !source.is_file() {
        return Err("Font path is not a file".to_string());
    }
    let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = lowercase_extension(&name).filter(|e| is_font_extension(e)).ok_or(UNSUPPORTED_FONT)?;
    let bytes = fs::read(&source).map_err(|e| format!("Failed to read font file: {e}"))?;
    if bytes.is_empty() {
        return Err("Font file is empty".to_string());
    }
    store_font_bytes(fonts_dir, &ext, &bytes, &name)
}

fn import_theme_font_bytes_in(
    fonts_dir: &Path,
    file_name: String,
    file_data: Vec<u8>,
) -> Result<ThemeFontAssetImportResult, String> {
    let name = last_component(&file_name).unwrap_or_default();
    let ext = lowercase_extension(&name).filter(|e| is_font_extension(e)).ok_or(UNSUPPORTED_FONT)?;
    if file_data.is_empty() {
        return Err("Font file is empty".to_string());
    }
    if file_data.len() > MAX_UPLOAD_BYTES {
        return Err(format!("Font file is too large (max {MAX_UPLOAD_BYTES} bytes)"));
    }
    store_font_bytes(fonts_dir, &ext, &file_data, &name)
}

fn resolve_theme_font_asset_in(fonts_dir: &Path, file: String) -> Result<String, String> {
    let name = last_component(&file).ok_or("Invalid font file name")?;
    let candidate = fonts_dir.join(&name);
    if candidate.is_file() {
        Ok(candidate.to_string_lossy().into_owned())
    } else {
        Err(format!("Font asset not found: {name}"))
    }
}

/// Os bytes vão para uma pasta temporária com o nome original (é a extensão
/// que decide JSON ou zip), passam pela importação de arquivo e a pasta some.
fn import_theme_preset_bytes_impl(
    store: &ThemePresetStore,
    file_name: &str,
    file_data: Vec<u8>,
    fonts_dir: &Path,
) -> Result<ThemePresetData, String> {
    let name = last_component(file_name).ok_or("Invalid preset file name")?;
    let lower = name.to_ascii_lowercase();
    if !(lower.ends_with(".json") || lower.ends_with(".zip")) {
        return Err(UNSUPPORTED_PRESET.to_string());
    }
    if file_data.is_empty() {
        return Err("Preset file is empty".to_string());
    }
    if file_data.len() > MAX_UPLOAD_BYTES {
        return Err(format!("Preset file is too large (max {MAX_UPLOAD_BYTES} bytes)"));
    }

    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let scratch = std::env::temp_dir().join(format!(
        "ram-theme-import-{}-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    fs::create_dir_all(&scratch).map_err(|e| format!("Failed to prepare preset import: {e}"))?;
    let staged = scratch.join(&name);
    let outcome = fs::write(&staged, &file_data)
        .map_err(|e| format!("Failed to prepare preset import: {e}"))
        .and_then(|_| store.import_preset_file(&staged.to_string_lossy(), fonts_dir));
    let _ = fs::remove_dir_all(&scratch);
    outcome
}

#[cfg(test)]
mod theme_font_command_tests {
    use super::*;

    fn folder(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ram-font-cmd-{tag}-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_same_bytes_land_in_the_same_file_once() {
        let dir = folder("dedupe");
        let a = import_theme_font_bytes_in(&dir, "A.woff2".into(), b"same".to_vec()).unwrap();
        let b = import_theme_font_bytes_in(&dir, "folder\\B.WOFF2".into(), b"same".to_vec()).unwrap();
        assert_eq!(a.file, b.file);
        assert_eq!(b.suggested_family, "B");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_name_without_stem_suggests_the_generic_family() {
        assert_eq!(suggested_font_family("  .ttf"), "Custom Font");
        assert_eq!(suggested_font_family(" Nice Font .otf"), "Nice Font");
        assert_eq!(resolve_theme_font_asset_in(Path::new("."), "  ".into()).unwrap_err(), "Invalid font file name");
    }
}

#[cfg(test)]
mod theme_preset_bytes_command_tests {
    use super::*;

    #[test]
    fn oversized_and_nameless_presets_are_refused_before_touching_disk() {
        let dir = std::env::temp_dir().join(format!("ram-preset-bytes-{}", std::process::id()));
        let store = ThemePresetStore::new(dir.join("never-written.json"));
        let big = vec![b' '; MAX_UPLOAD_BYTES + 1];
        assert_eq!(
            import_theme_preset_bytes_impl(&store, "big.ram-theme.zip", big, &dir).unwrap_err(),
            "Preset file is too large (max 20971520 bytes)"
        );
        assert_eq!(import_theme_preset_bytes_impl(&store, "", b"{}".to_vec(), &dir).unwrap_err(), "Invalid preset file name");
        assert!(!dir.join("never-written.json").exists());
    }

    #[test]
    fn a_bare_theme_sent_as_bytes_is_named_after_the_file() {
        let dir = std::env::temp_dir().join(format!(
            "ram-preset-bytes-ok-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&dir).unwrap();
        let store = ThemePresetStore::new(dir.join("RAMThemePresets.json"));
        let bytes = serde_json::to_vec(&ThemeData::default()).unwrap();
        let preset = import_theme_preset_bytes_impl(&store, "C:/Downloads/Mine.JSON", bytes, &dir).unwrap();
        assert_eq!(preset.name, "Mine");
        let _ = fs::remove_dir_all(&dir);
    }
}

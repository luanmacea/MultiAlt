// Presets de tema da pessoa (RAMThemePresets.json) e os arquivos que ela troca
// com outras: `.ram-theme.json` e, com fonte local, `.ram-theme.zip`. Spec B13, §6.

const PRESETS_UNREADABLE: &str =
    "Preset file could not be read; refusing to overwrite it. Fix or restore the preset file and restart.";
const PRESET_FILE_FORMAT: &str = "ram-theme-preset-v1";
const PRESET_BUNDLE_FORMAT: &str = "ram-theme-bundle-v1";
const BUNDLE_MANIFEST: &str = "theme.json";
const BUNDLE_FONTS_DIR: &str = "fonts/";
const UNNAMED_PRESET: &str = "Custom Preset";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemePresetData {
    pub id: String,
    pub name: String,
    pub theme: ThemeData,
}

/// O que vai dentro de um arquivo exportado (`format`, `name`, `theme`, nesta ordem).
#[derive(Serialize)]
struct PresetEnvelopeOut<'a> {
    format: &'a str,
    name: &'a str,
    theme: &'a ThemeData,
}

#[derive(Deserialize)]
struct BundleManifest {
    format: String,
    #[serde(default)]
    name: String,
    theme: ThemeData,
}

pub struct ThemePresetStore {
    file_path: PathBuf,
    presets: Mutex<Vec<ThemePresetData>>,
    load_failed: AtomicBool,
}

/// Nome que a pessoa digitou, aparado; em branco vira o padrão.
fn preset_display_name(raw: &str) -> String {
    match raw.trim() {
        "" => UNNAMED_PRESET.to_string(),
        name => name.to_string(),
    }
}

/// Parte do id: minúsculas ASCII; espaço, `-` e `_` viram um `-` só.
fn preset_slug(name: &str) -> String {
    let mut slug = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
        } else if matches!(ch, ' ' | '-' | '_') && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches('-');
    if slug.is_empty() { "preset".to_string() } else { slug.to_string() }
}

/// Nome do arquivo exportado: letras/dígitos ASCII, `-` e `_`; espaço vira `-`.
fn export_file_stem(name: &str) -> String {
    let stem: String = name
        .chars()
        .filter_map(|c| match c {
            ' ' => Some('-'),
            c if c.is_ascii_alphanumeric() || c == '-' || c == '_' => Some(c),
            _ => None,
        })
        .collect();
    match stem.trim_matches('-') {
        "" => "theme-preset".to_string(),
        s => s.to_string(),
    }
}

/// O primeiro caminho livre: `<stem>.<ext>`, ou com um carimbo de hora se já existe.
fn free_export_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let plain = dir.join(format!("{stem}.{ext}"));
    if !plain.exists() {
        return plain;
    }
    let now = chrono::Local::now();
    let stamp = format!("{}-{}", now.format("%Y%m%d-%H%M%S"), now.timestamp_subsec_nanos());
    dir.join(format!("{stem}-{stamp}.{ext}"))
}

fn is_font_extension(ext: &str) -> bool {
    matches!(ext, "ttf" | "otf" | "woff" | "woff2")
}

impl ThemePresetStore {
    pub fn new(file_path: PathBuf) -> Self {
        let (list, unreadable) = match fs::read_to_string(&file_path) {
            Err(_) if !file_path.exists() => (Vec::new(), false),
            Err(_) => (Vec::new(), true),
            Ok(text) if text.trim().is_empty() => (Vec::new(), false),
            Ok(text) => match serde_json::from_str::<Vec<ThemePresetData>>(&text) {
                Ok(list) => (list, false),
                Err(_) => (Vec::new(), true),
            },
        };
        ThemePresetStore { file_path, presets: Mutex::new(list), load_failed: AtomicBool::new(unreadable) }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Vec<ThemePresetData>>, String> {
        self.presets.lock().map_err(|e| e.to_string())
    }

    /// Grava a lista inteira; só depois disso ela vale em memória.
    fn commit(&self, current: &mut Vec<ThemePresetData>, next: Vec<ThemePresetData>) -> Result<(), String> {
        if self.load_failed.load(Ordering::SeqCst) {
            return Err(PRESETS_UNREADABLE.to_string());
        }
        let text = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
        fs::write(&self.file_path, text).map_err(|e| format!("Failed to save theme presets: {e}"))?;
        *current = next;
        Ok(())
    }

    pub fn get_all(&self) -> Result<Vec<ThemePresetData>, String> {
        Ok(self.lock()?.clone())
    }

    /// Mesmo nome (sem diferenciar maiúsculas) troca o existente no lugar.
    pub fn save_preset(&self, name: &str, theme: ThemeData) -> Result<ThemePresetData, String> {
        let name = preset_display_name(name);
        let mut current = self.lock()?;
        let mut next = current.clone();
        let saved = match next.iter_mut().find(|p| p.name.eq_ignore_ascii_case(&name)) {
            Some(existing) => {
                existing.name = name;
                existing.theme = theme;
                existing.clone()
            }
            None => {
                let id = format!("{}-{}", preset_slug(&name), chrono::Utc::now().timestamp_millis());
                let fresh = ThemePresetData { id, name, theme };
                next.push(fresh.clone());
                fresh
            }
        };
        self.commit(&mut current, next)?;
        Ok(saved)
    }

    pub fn delete_preset(&self, id: &str) -> Result<(), String> {
        let mut current = self.lock()?;
        if !current.iter().any(|p| p.id == id) {
            return Err(format!("Preset '{id}' not found"));
        }
        let next = current.iter().filter(|p| p.id != id).cloned().collect();
        self.commit(&mut current, next)
    }

    /// Grava o tema num arquivo novo em `base_dir` e devolve o caminho.
    pub fn export_preset_file(name: &str, theme: ThemeData, base_dir: &Path, fonts_dir: &Path) -> Result<String, String> {
        let display = preset_display_name(name);
        let stem = export_file_stem(&display);
        fs::create_dir_all(base_dir).map_err(|e| format!("Failed to create export folder: {e}"))?;

        let fallback_sans = ThemeFontSpec::default_sans();
        let fallback_mono = ThemeFontSpec::default_mono();
        let local_files: std::collections::BTreeSet<String> = [
            theme.font_sans.as_ref().unwrap_or(&fallback_sans),
            theme.font_mono.as_ref().unwrap_or(&fallback_mono),
        ]
        .into_iter()
        .filter_map(|f| f.local_file())
        .filter_map(|f| Path::new(f).file_name().map(|n| n.to_string_lossy().into_owned()))
        .collect();

        if local_files.is_empty() {
            let target = free_export_path(base_dir, &stem, "ram-theme.json");
            let envelope = PresetEnvelopeOut { format: PRESET_FILE_FORMAT, name: &display, theme: &theme };
            let text = serde_json::to_string_pretty(&envelope).map_err(|e| e.to_string())?;
            fs::write(&target, text).map_err(|e| format!("Failed to write preset file: {e}"))?;
            return Ok(target.to_string_lossy().into_owned());
        }

        let target = free_export_path(base_dir, &stem, "ram-theme.zip");
        let envelope = PresetEnvelopeOut { format: PRESET_BUNDLE_FORMAT, name: &display, theme: &theme };
        let manifest = serde_json::to_string_pretty(&envelope).map_err(|e| e.to_string())?;
        write_bundle(&target, &manifest, &local_files, fonts_dir)
            .map_err(|e| format!("Failed to write preset bundle: {e}"))?;
        Ok(String::from(target.to_string_lossy()))
    }

    /// Lê um preset exportado (JSON ou bundle zip) e o salva (§6.3).
    pub fn import_preset_file(&self, path: &str, fonts_dir: &Path) -> Result<ThemePresetData, String> {
        let source = Path::new(path);
        if path.to_ascii_lowercase().ends_with(".zip") {
            let manifest = read_bundle(source, fonts_dir)?;
            return self.save_preset(&manifest.name, manifest.theme);
        }

        let text = fs::read_to_string(source).map_err(|e| format!("Failed to read preset file: {e}"))?;
        let value: serde_json::Value =
            serde_json::from_str(&text).map_err(|e| format!("Invalid preset JSON: {e}"))?;
        let (name, theme) = match value.get("theme") {
            Some(inner) => {
                let theme: ThemeData = serde_json::from_value(inner.clone())
                    .map_err(|e| format!("Invalid preset theme payload: {e}"))?;
                let name = value.get("name").and_then(|n| n.as_str()).unwrap_or_default().to_string();
                (name, theme)
            }
            None => {
                let theme: ThemeData =
                    serde_json::from_value(value).map_err(|e| format!("Invalid theme data: {e}"))?;
                (String::new(), theme)
            }
        };
        let name = if name.trim().is_empty() {
            source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
        } else {
            name
        };
        self.save_preset(&name, theme)
    }
}

fn write_bundle(
    target: &Path,
    manifest: &str,
    local_files: &std::collections::BTreeSet<String>,
    fonts_dir: &Path,
) -> Result<(), String> {
    let file = fs::File::create(target).map_err(|e| e.to_string())?;
    let mut zip = ZipWriter::new(file);
    let options = FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    zip.start_file(BUNDLE_MANIFEST, options).map_err(|e| e.to_string())?;
    zip.write_all(manifest.as_bytes()).map_err(|e| e.to_string())?;
    for name in local_files {
        let Ok(bytes) = fs::read(fonts_dir.join(name)) else { continue };
        if bytes.is_empty() {
            continue;
        }
        zip.start_file(format!("{BUNDLE_FONTS_DIR}{name}"), options).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(())
}

/// Abre o bundle, confere o manifesto e copia as fontes para `fonts_dir`
/// (nunca para fora dela, nunca por cima de uma que já existe).
fn read_bundle(source: &Path, fonts_dir: &Path) -> Result<BundleManifest, String> {
    let file = fs::File::open(source).map_err(|e| format!("Failed to open theme bundle: {e}"))?;
    let mut zip = ZipArchive::new(file).map_err(|e| format!("Invalid theme bundle: {e}"))?;

    let mut text = String::new();
    zip.by_name(BUNDLE_MANIFEST)
        .map_err(|_| "Missing theme.json in bundle".to_string())?
        .read_to_string(&mut text)
        .map_err(|e| format!("Invalid theme bundle manifest: {e}"))?;
    let manifest: BundleManifest =
        serde_json::from_str(&text).map_err(|e| format!("Invalid theme bundle manifest: {e}"))?;
    if manifest.format != PRESET_BUNDLE_FORMAT {
        return Err("Unsupported theme bundle format".to_string());
    }

    fs::create_dir_all(fonts_dir).map_err(|e| format!("Failed to create fonts folder: {e}"))?;
    for index in 0..zip.len() {
        let Ok(mut entry) = zip.by_index(index) else { continue };
        if entry.is_dir() || !entry.name().starts_with(BUNDLE_FONTS_DIR) {
            continue;
        }
        // `enclosed_name` recusa caminhos que saem da raiz do zip.
        let Some(file_name) = entry.enclosed_name().and_then(|p| p.file_name()).map(|n| n.to_os_string()) else {
            continue;
        };
        let ext = Path::new(&file_name)
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if !is_font_extension(&ext) {
            continue;
        }
        let destination = fonts_dir.join(&file_name);
        if destination.exists() {
            continue;
        }
        let mut bytes = Vec::new();
        if entry.read_to_end(&mut bytes).is_err() || bytes.is_empty() {
            continue;
        }
        let _ = fs::write(&destination, bytes);
    }
    Ok(manifest)
}

#[cfg(test)]
mod theme_preset_tests {
    use super::*;

    #[test]
    fn slugs_and_export_names_follow_their_own_rules() {
        assert_eq!(preset_slug("  Neon -- Night__2 "), "neon-night-2");
        assert_eq!(preset_slug("Árvore"), "rvore");
        assert_eq!(export_file_stem("My Theme_v2 (final)"), "My-Theme_v2-final");
        assert_eq!(export_file_stem("--"), "theme-preset");
        assert_eq!(preset_display_name("  "), "Custom Preset");
    }

    #[test]
    fn a_missing_file_is_an_empty_list_and_saving_creates_it() {
        let dir = std::env::temp_dir().join(format!("ram-preset-tests-{}-{}", std::process::id(), chrono::Utc::now().timestamp_millis()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("RAMThemePresets.json");
        let store = ThemePresetStore::new(path.clone());
        assert!(store.get_all().unwrap().is_empty());
        let saved = store.save_preset("Dusk", ThemeData::default()).unwrap();
        assert!(saved.id.starts_with("dusk-"));
        let reloaded = ThemePresetStore::new(path);
        assert_eq!(reloaded.get_all().unwrap()[0].id, saved.id);
        let _ = fs::remove_dir_all(&dir);
    }
}

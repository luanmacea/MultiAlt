// ---- ClientAppSettings.json -------------------------------------------------------

const FPS_FLAG: &str = "DFIntTaskSchedulerTargetFps";
const SETTINGS_FILE: &str = "ClientAppSettings.json";

/// Where the client may read its flags from, most preferred first.
fn settings_file_candidates() -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = Vec::new();
    if let Some(base) = user_home().map(|h| h.join("Library")) {
        folders.push(base.join("Application Support/Roblox"));
        folders.push(base.join("Roblox"));
    }
    if let Ok(bundle) = get_roblox_path().map(|p| PathBuf::from(p).join("Contents")) {
        folders.push(bundle.join("MacOS"));
        folders.push(bundle.join("Resources"));
    }
    folders.into_iter().map(|f| f.join("ClientSettings").join(SETTINGS_FILE)).collect()
}

/// The first candidate already on disk; otherwise the first one, with its
/// folders created.
fn settings_target() -> Failable<PathBuf> {
    let list = settings_file_candidates();
    if let Some(found) = list.iter().find(|p| p.exists()) {
        return Ok(found.clone());
    }
    let first = list.first().cloned().ok_or("No macOS ClientSettings path candidates available")?;
    if let Some(dir) = first.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Failed to create ClientSettings folder: {e}"))?;
    }
    Ok(first)
}

/// Sets the FPS cap flag, keeping every other flag. A missing or broken file
/// is treated as empty.
pub fn apply_fps_unlock(max_fps: u32) -> Failable<()> {
    let target = settings_target()?;
    let existing = fs::read_to_string(&target).ok();
    let mut flags = match existing.as_deref().map(serde_json::from_str::<serde_json::Value>) {
        Some(Ok(serde_json::Value::Object(map))) => map,
        _ => serde_json::Map::new(),
    };
    flags.insert(FPS_FLAG.to_string(), max_fps.into());
    let body = serde_json::Value::Object(flags).to_string();
    fs::write(&target, body).map_err(|e| format!("Failed to write {SETTINGS_FILE}: {e}"))
}

/// Copies the user's own flags file as-is. It is validated first, so a bad
/// file neither writes nor creates anything.
pub fn copy_custom_client_settings(custom_settings_path: &str) -> Failable<()> {
    let source = Path::new(custom_settings_path);
    if !source.exists() {
        return Err(format!("Custom settings file does not exist: {custom_settings_path}"));
    }
    let raw = fs::read(source).map_err(|e| format!("Failed to read custom settings file: {e}"))?;
    if serde_json::from_slice::<serde_json::Value>(&raw).is_err() {
        return Err("Custom settings file is not valid JSON".to_string());
    }
    let target = settings_target()?;
    fs::write(&target, &raw).map_err(|e| format!("Failed to copy custom {SETTINGS_FILE}: {e}"))
}

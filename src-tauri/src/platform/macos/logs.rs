// ---- Roblox logs -------------------------------------------------------------------

/// Folders where the Mac client writes its logs, most likely first. Existence
/// is not checked here.
pub fn candidate_log_dirs() -> Vec<PathBuf> /* empty without $HOME */ {
    let Some(lib) = user_home().map(|h| h.join("Library")) else {
        return Vec::new();
    };
    vec![lib.join("Logs").join("Roblox"), lib.join("Roblox").join("logs")]
}

fn has_log_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("log"))
}

/// `.log` files sitting directly in the candidate folders, with their mtime
/// (unreadable mtime sorts as the oldest possible).
fn collect_log_files() -> Vec<(PathBuf, SystemTime)> {
    candidate_log_dirs()
        .iter()
        .filter_map(|dir| fs::read_dir(dir).ok())
        .flat_map(|listing| listing.filter_map(Result::ok))
        .filter_map(|item| {
            let meta = item.metadata().ok().filter(|m| m.is_file())?;
            let file = item.path();
            has_log_extension(&file).then(|| (file, meta.modified().unwrap_or(UNIX_EPOCH)))
        })
        .collect()
}

fn newest_of<'a>(items: impl Iterator<Item = &'a (PathBuf, SystemTime)>) -> Option<PathBuf> {
    items.max_by_key(|(_, when)| *when).map(|(p, _)| p.clone())
}

/// Newest log whose file name mentions the PID; failing that, the newest log.
pub fn latest_log_file_for_pid(pid: u32) -> Option<PathBuf> /* None: no logs at all */ {
    let files = collect_log_files();
    let needle = pid.to_string();
    let mentions_pid = |p: &Path| {
        p.file_name().is_some_and(|n| n.to_string_lossy().to_lowercase().contains(&needle))
    };
    newest_of(files.iter().filter(|(p, _)| mentions_pid(p))).or_else(|| newest_of(files.iter()))
}

/// Text appended since `*cursor`, moving the cursor to the end of the file. A
/// file that shrank is read again from the start. Bytes that are not UTF-8
/// become U+FFFD instead of failing the read. On error the cursor stays put.
pub fn read_log_delta(path: &Path, cursor: &mut u64) -> Failable<String> {
    let mut file = fs::File::open(path).map_err(|e| format!("Open log failed: {e}"))?;
    let size = file.metadata().map(|m| m.len()).map_err(|e| format!("Stat log failed: {e}"))?;
    let from = if *cursor <= size { *cursor } else { 0 };
    if from == size {
        *cursor = size;
        return Ok(String::new());
    }
    file.seek(SeekFrom::Start(from)).map_err(|e| format!("Seek log failed: {e}"))?;
    let mut bytes = Vec::new();
    file.take(size - from)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Read log failed: {e}"))?;
    *cursor = size;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

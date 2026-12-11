//! Which browser the login uses, and getting MultiAlt's own copy of it.
//!
//! Order of preference: the path the person typed in Settings (taken as is),
//! then the Chrome for Testing build the app downloads into
//! `<app local data>/chromium/<version>`, and only when that download fails, a
//! Chrome/Chromium/Brave/Edge already installed on the PC.
//!
//! A download is written to `download.zip`, unpacked into `<version>.tmp` and
//! moved into place in one rename. `version.json` (the manifest) is written
//! last, and only for an installation that has every file it needs: a cut
//! extraction never passes for an installed browser.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

use crate::api::http_client;

/// Chrome for Testing's catalog of the last good build per channel.
const VERSIONS_URL: &str =
    "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";

/// The only host the catalog is read from (the host of [`VERSIONS_URL`]).
const CATALOG_HOST: &str = "googlechromelabs.github.io";

/// The hosts Chrome for Testing serves its zips from (today
/// `storage.googleapis.com/chrome-for-testing-public`; the first builds came
/// from `edgedl.me.gvt1.com`). Auditoria A-05: an archive from anywhere else is
/// refused, and so is a redirect out of these. There is no published hash for
/// these files.
const ARCHIVE_HOSTS: &[&str] = &["storage.googleapis.com", "edgedl.me.gvt1.com"];

/// Why `url` is not an `https://` address on one of `hosts` (`None` = it is).
fn pinned_url_refusal(url: &str, hosts: &[&str], what: &str) -> Option<String> {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return Some(format!("The {what} address is not valid"));
    };
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let official = parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && hosts.contains(&host.as_str());
    (!official).then(|| format!("The {what} address is not the official Chrome for Testing one ({host})"))
}

/// The zip must come from Chrome for Testing's own storage, over https.
fn archive_url_refusal(url: &str) -> Option<String> {
    pinned_url_refusal(url, ARCHIVE_HOSTS, "browser download")
}

/// The catalog must come from Chrome for Testing's own page, over https.
fn catalog_url_refusal(url: &str) -> Option<String> {
    pinned_url_refusal(url, &[CATALOG_HOST], "browser version list")
}

/// A redirect is followed only to an address `refusal` accepts.
fn pinned_redirects(refusal: fn(&str) -> Option<String>) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 10 {
            attempt.error("Too many redirects")
        } else if let Some(reason) = refusal(attempt.url().as_str()) {
            attempt.error(reason)
        } else {
            attempt.follow()
        }
    })
}

/// The client for the catalog: the usual ceilings, redirects only inside the
/// catalog host.
fn catalog_client() -> Result<reqwest::Client, String> {
    http_client::builder()
        .redirect(pinned_redirects(catalog_url_refusal))
        .build()
        .map_err(|e| format!("Could not reach browser download service: {e}"))
}

/// The archive is cut when the server stays silent this long. It is a ceiling
/// on silence, not on the whole download: a slow connection that keeps sending
/// is never cut.
const ARCHIVE_IDLE_TIMEOUT: Duration = Duration::from_secs(30);

/// A progress event every this many bytes.
const PROGRESS_EVERY_BYTES: u64 = 2_000_000;

const MANIFEST_FILE: &str = "version.json";
const ARCHIVE_FILE: &str = "download.zip";
const PROGRESS_EVENT: &str = "chromium-download-progress";

/// Files next to `chrome.exe` that a working build always has, with the
/// smallest size each can have. An antivirus that eats `chrome.dll`, or an
/// extraction cut halfway, shows up here.
#[cfg(windows)]
const REQUIRED_FILES: &[(&str, u64)] = &[
    ("chrome.exe", 1024 * 1024),
    ("chrome.dll", 20 * 1024 * 1024),
    ("resources.pak", 1024 * 1024),
    ("icudtl.dat", 1024 * 1024),
    ("v8_context_snapshot.bin", 100 * 1024),
];

/// One install or reinstall at a time.
fn install_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    &LOCK
}

/// Chrome for Testing's name for this platform.
fn platform_key() -> &'static str {
    if cfg!(all(target_os = "windows", target_arch = "x86")) {
        "win32"
    } else if cfg!(target_os = "windows") {
        "win64"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "mac-arm64"
    } else if cfg!(target_os = "macos") {
        "mac-x64"
    } else {
        "linux64"
    }
}

/// Where the executable sits inside an unpacked version folder.
fn binary_path(version_dir: &Path) -> PathBuf {
    let platform_dir = version_dir.join(format!("chrome-{}", platform_key()));
    if cfg!(target_os = "windows") {
        platform_dir.join("chrome.exe")
    } else if cfg!(target_os = "macos") {
        platform_dir
            .join("Google Chrome for Testing.app")
            .join("Contents")
            .join("MacOS")
            .join("Google Chrome for Testing")
    } else {
        platform_dir.join("chrome")
    }
}

/// What is wrong with the installation around `binary`, or `None` when it is
/// complete.
fn installation_problem(binary: &Path) -> Option<String> {
    #[cfg(windows)]
    {
        let folder = binary.parent().unwrap_or_else(|| Path::new("."));
        for (name, smallest) in REQUIRED_FILES {
            match std::fs::metadata(folder.join(name)) {
                Err(_) => return Some(format!("{name} is missing")),
                Ok(info) if !info.is_file() || info.len() < *smallest => {
                    return Some(format!("{name} is incomplete"));
                }
                Ok(_) => {}
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        if binary.exists() {
            None
        } else {
            Some("the browser executable is missing".to_string())
        }
    }
}

/// `<app local data>/chromium`.
pub fn chromium_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|base| base.join("chromium"))
        .map_err(|e| format!("Could not resolve data directory: {e}"))
}

/// The manifest of the installed build.
#[derive(Deserialize, Serialize)]
struct Manifest {
    version: String,
    binary: String,
}

fn read_manifest(dir: &Path) -> Option<Manifest> {
    let text = std::fs::read_to_string(dir.join(MANIFEST_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

/// The executable the manifest in `dir` points at, if that installation is
/// complete. A relative `binary` is taken from `dir`; when the recorded path
/// does not hold a good build, the standard place inside the version folder is
/// tried too.
fn installed_binary_in(dir: &Path) -> Option<PathBuf> {
    let manifest = read_manifest(dir)?;
    let recorded = PathBuf::from(&manifest.binary);
    let recorded = if recorded.is_absolute() { recorded } else { dir.join(recorded) };
    let standard = binary_path(&dir.join(&manifest.version));
    [recorded, standard].into_iter().find(|candidate| installation_problem(candidate).is_none())
}

/// The downloaded browser, if it is installed and complete.
pub(crate) fn cached_binary(app: &AppHandle) -> Option<PathBuf> {
    installed_binary_in(&chromium_dir(app).ok()?)
}

/// A download was recorded, but the installation is no longer whole.
pub(crate) fn has_damaged_download(app: &AppHandle) -> bool {
    let Ok(dir) = chromium_dir(app) else {
        return false;
    };
    dir.join(MANIFEST_FILE).exists() && installed_binary_in(&dir).is_none()
}

pub fn is_installed(app: &AppHandle) -> bool {
    cached_binary(app).is_some()
}

/// Where the browser the login will use comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BrowserSource {
    Downloaded,
    Manual,
    /// A browser installed on the PC, by its display name.
    System(String),
}

/// The first candidate that is a regular file (links are not followed).
fn first_regular_file(candidates: &[(PathBuf, &'static str)]) -> Option<(PathBuf, String)> {
    candidates
        .iter()
        .find(|(path, _)| std::fs::symlink_metadata(path).map(|m| m.file_type().is_file()).unwrap_or(false))
        .map(|(path, name)| (path.clone(), name.to_string()))
}

/// Browsers that may already be on the PC, best first.
fn system_candidates() -> Vec<(PathBuf, &'static str)> {
    let mut candidates = Vec::new();
    #[cfg(target_os = "windows")]
    {
        let installs: [(&str, &'static str); 4] = [
            ("Google\\Chrome\\Application\\chrome.exe", "Google Chrome"),
            ("Chromium\\Application\\chrome.exe", "Chromium"),
            ("BraveSoftware\\Brave-Browser\\Application\\brave.exe", "Brave"),
            ("Microsoft\\Edge\\Application\\msedge.exe", "Microsoft Edge"),
        ];
        // pastas de programas (64 e 32 bits) e a instalação por usuário
        const ROOT_VARS: [&str; 3] = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"];
        let roots: Vec<PathBuf> = ROOT_VARS
            .iter()
            .filter_map(|var| std::env::var_os(var).map(PathBuf::from))
            .collect();
        for (relative, name) in installs {
            for root in &roots {
                candidates.push((root.join(relative), name));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        // no macOS o executável tem o mesmo nome do pacote `.app`
        let bundles: [(&str, &'static str); 4] = [
            ("Google Chrome", "Google Chrome"),
            ("Chromium", "Chromium"),
            ("Brave Browser", "Brave"),
            ("Microsoft Edge", "Microsoft Edge"),
        ];
        candidates.extend(bundles.into_iter().map(|(bundle, name)| {
            (PathBuf::from(format!("/Applications/{bundle}.app/Contents/MacOS/{bundle}")), name)
        }));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // nomes que as distribuições usam em /usr/bin, na ordem de preferência
        let by_name: [(&'static str, &[&str]); 4] = [
            ("Google Chrome", &["google-chrome", "google-chrome-stable"]),
            ("Chromium", &["chromium", "chromium-browser"]),
            ("Brave", &["brave-browser"]),
            ("Microsoft Edge", &["microsoft-edge"]),
        ];
        for (name, bins) in by_name {
            candidates.extend(bins.iter().map(|bin| (Path::new("/usr/bin").join(bin), name)));
        }
    }
    candidates
}

/// Caminho do navegador achado e o nome dele para mostrar.
type FoundBrowser = (PathBuf, String);

/// A Chromium-based browser installed on the PC, with its name.
pub fn find_system_chromium() -> Option<FoundBrowser> {
    first_regular_file(&system_candidates())
}

/// The custom browser path from Settings. Empty means "not set"; anything else
/// has to be a regular file, or it is an error (never a silent fallback).
pub(crate) fn resolve_manual_path(manual_path: Option<&str>) -> Result<Option<PathBuf>, String> {
    let typed = manual_path.map(str::trim).unwrap_or_default();
    if typed.is_empty() {
        return Ok(None);
    }
    let path = PathBuf::from(typed);
    match std::fs::symlink_metadata(&path) {
        Ok(info) if info.file_type().is_file() => Ok(Some(path)),
        _ => Err(format!("The custom browser path is not a valid file: {typed}")),
    }
}

/// A download error with where to go next.
pub fn with_download_hint(error: String) -> String {
    format!("{error}. Check your internet connection or antivirus, then retry from Settings > Accounts > Login browser.")
}

/// The Stable version and its download for `platform`.
fn parse_stable_download(catalog: &Value, platform: &str) -> Result<(String, String), String> {
    let stable = catalog
        .get("channels")
        .and_then(|channels| channels.get("Stable"))
        .ok_or_else(|| "Browser version list is missing the Stable channel".to_string())?;
    let version = stable
        .get("version")
        .and_then(Value::as_str)
        .ok_or_else(|| "Browser version list is missing a version".to_string())?;
    let url = stable
        .pointer("/downloads/chrome")
        .and_then(Value::as_array)
        .and_then(|builds| {
            builds
                .iter()
                .find(|build| build.get("platform").and_then(Value::as_str) == Some(platform))
        })
        .and_then(|build| build.get("url").and_then(Value::as_str))
        .ok_or_else(|| "No browser build is available for this platform".to_string())?;
    Ok((version.to_string(), url.to_string()))
}

/// Reads the catalog at `url` (three attempts, 400 then 800 ms apart).
async fn resolve_download_from(url: &str) -> Result<(String, String), String> {
    let client = catalog_client()?;
    let mut last_error = String::new();
    for attempt in 0..3u32 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(400 * 2u64.pow(attempt - 1))).await;
        }
        let response = match client.get(url).send().await.and_then(|r| r.error_for_status()) {
            Ok(response) => response,
            Err(e) => {
                last_error = format!("Could not reach browser download service: {e}");
                continue;
            }
        };
        match response.json::<Value>().await {
            Ok(catalog) => return parse_stable_download(&catalog, platform_key()),
            Err(e) => last_error = format!("Could not read browser version list: {e}"),
        }
    }
    Err(last_error)
}

async fn resolve_download() -> Result<(String, String), String> {
    resolve_download_from(VERSIONS_URL).await
}

/// The client for the archive: the usual handshake ceiling, and `idle` as the
/// longest silence allowed while reading.
fn archive_client(idle: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(http_client::CONNECT_TIMEOUT)
        .read_timeout(idle)
        .dns_resolver(std::sync::Arc::new(crate::api::secure_dns::app_resolver()))
        .redirect(pinned_redirects(archive_url_refusal))
        .build()
        .map_err(|e| format!("Browser download failed: {e}"))
}

/// Streams `url` into `target`, calling `on_progress(done, total)` every ~2 MB
/// (`total` is 0 when the server does not say).
async fn download_archive(
    client: &reqwest::Client,
    url: &str,
    target: &Path,
    mut on_progress: impl FnMut(u64, u64),
) -> Result<(), String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Browser download failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Browser download failed (status {})", response.status().as_u16()));
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(target)
        .await
        .map_err(|e| format!("Could not write download: {e}"))?;
    let mut done: u64 = 0;
    let mut reported: u64 = 0;
    loop {
        let piece = match response.chunk().await {
            Ok(Some(piece)) => piece,
            Ok(None) => break,
            Err(e) => return Err(format!("Browser download interrupted: {e}")),
        };
        file.write_all(&piece)
            .await
            .map_err(|e| format!("Could not write download: {e}"))?;
        done += piece.len() as u64;
        if done - reported >= PROGRESS_EVERY_BYTES {
            reported = done;
            on_progress(done, total);
        }
    }
    file.flush().await.map_err(|e| format!("Could not finalize download: {e}"))?;
    file.sync_all().await.map_err(|e| format!("Could not finalize download: {e}"))?;
    Ok(())
}

/// Like `download_archive`, but a failed download leaves no archive behind.
async fn fetch_archive(
    client: &reqwest::Client,
    url: &str,
    target: &Path,
    on_progress: impl FnMut(u64, u64),
) -> Result<(), String> {
    let result = download_archive(client, url, target, on_progress).await;
    if result.is_err() {
        let _ = std::fs::remove_file(target);
    }
    result
}

/// Unpacks `archive` into `target`. Entries whose name would land outside
/// `target` (`..`, absolute paths) are skipped.
fn extract_archive(archive: &Path, target: &Path) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|e| format!("Could not open download: {e}"))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("Could not read download: {e}"))?;
    std::fs::create_dir_all(target).map_err(|e| format!("Could not create browser directory: {e}"))?;
    for index in 0..zip.len() {
        let mut entry = zip
            .by_index(index)
            .map_err(|e| format!("Could not read archive entry: {e}"))?;
        let Some(inside) = entry.enclosed_name().map(Path::to_path_buf) else {
            continue;
        };
        let destination = target.join(inside);
        if entry.is_dir() {
            std::fs::create_dir_all(&destination).map_err(|e| format!("Could not create browser directory: {e}"))?;
            continue;
        }
        if let Some(folder) = destination.parent() {
            std::fs::create_dir_all(folder).map_err(|e| format!("Could not create browser directory: {e}"))?;
        }
        let mut written = std::fs::File::create(&destination).map_err(|e| format!("Could not write file: {e}"))?;
        std::io::copy(&mut entry, &mut written).map_err(|e| format!("Could not write file: {e}"))?;
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&destination, std::fs::Permissions::from_mode(mode));
        }
    }
    Ok(())
}

/// Moves the unpacked `extract_target` into `version_dir`, replacing whatever
/// was there.
fn finalize_extraction(extract_target: &Path, version_dir: &Path) -> Result<(), String> {
    if version_dir.exists() {
        std::fs::remove_dir_all(version_dir).map_err(|e| format!("Could not replace the existing browser: {e}"))?;
    }
    std::fs::rename(extract_target, version_dir)
        .map_err(|e| format!("Could not finalize the browser installation: {e}"))
}

/// Unpacks the downloaded `archive` as `version` inside `dir`, checks that the
/// result is a complete browser and only then records it in the manifest.
fn install_from_archive(dir: &Path, version: &str, archive: &Path) -> Result<PathBuf, String> {
    let staging = dir.join(format!("{version}.tmp"));
    let _ = std::fs::remove_dir_all(&staging);
    let unpacked = extract_archive(archive, &staging);
    let _ = std::fs::remove_file(archive);
    if let Err(e) = unpacked {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }
    let version_dir = dir.join(version);
    finalize_extraction(&staging, &version_dir)?;

    let binary = binary_path(&version_dir);
    if !binary.exists() {
        let _ = std::fs::remove_dir_all(&version_dir);
        return Err("Browser archive did not contain the expected executable".to_string());
    }
    if let Some(problem) = installation_problem(&binary) {
        let _ = std::fs::remove_dir_all(&version_dir);
        return Err(format!("The browser download is incomplete: {problem}"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755));
    }
    write_manifest(dir, version, &binary)?;
    Ok(binary)
}

fn write_manifest(dir: &Path, version: &str, binary: &Path) -> Result<(), String> {
    let manifest = Manifest { version: version.to_string(), binary: binary.to_string_lossy().to_string() };
    let text = serde_json::to_string_pretty(&manifest).map_err(|e| format!("Could not save the browser version: {e}"))?;
    std::fs::write(dir.join(MANIFEST_FILE), text).map_err(|e| format!("Could not save the browser version: {e}"))
}

fn emit_progress(app: &AppHandle, stage: &str, downloaded: u64, total: u64) {
    let _ = app.emit(PROGRESS_EVENT, json!({ "stage": stage, "downloaded": downloaded, "total": total }));
}

/// The install itself; the caller holds `install_lock`.
async fn install_holding_lock(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(binary) = cached_binary(app) {
        return Ok(binary);
    }
    let dir = chromium_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create browser directory: {e}"))?;

    emit_progress(app, "resolving", 0, 0);
    let (version, url) = resolve_download().await?;
    if let Some(reason) = archive_url_refusal(&url) {
        return Err(reason);
    }

    let ready_binary = binary_path(&dir.join(&version));
    let binary = if installation_problem(&ready_binary).is_none() {
        // The folder is already there and whole; only the manifest was missing.
        write_manifest(&dir, &version, &ready_binary)?;
        ready_binary
    } else {
        let archive = dir.join(ARCHIVE_FILE);
        let client = archive_client(ARCHIVE_IDLE_TIMEOUT)?;
        let progress_app = app.clone();
        fetch_archive(&client, &url, &archive, move |done, total| {
            emit_progress(&progress_app, "downloading", done, total)
        })
        .await?;
        emit_progress(app, "extracting", 0, 0);
        let unpack_dir = dir.clone();
        let unpack_version = version.clone();
        tokio::task::spawn_blocking(move || install_from_archive(&unpack_dir, &unpack_version, &archive))
            .await
            .map_err(|e| format!("Could not extract the browser: {e}"))??
    };
    emit_progress(app, "ready", 0, 0);
    Ok(binary)
}

/// MultiAlt's own browser, downloading it first when needed.
pub async fn ensure_chromium(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(binary) = cached_binary(app) {
        return Ok(binary);
    }
    let _installing = install_lock().lock().await;
    install_holding_lock(app).await
}

/// Throws away the downloaded browser and downloads it again.
pub async fn reinstall_chromium(handle: &AppHandle) -> Result<PathBuf, String> {
    let _installing = install_lock().lock().await;
    let dir = chromium_dir(handle)?;
    match std::fs::remove_dir_all(&dir) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Could not remove the existing browser: {e}")),
    }
    install_holding_lock(handle).await
}

/// The browser the login opens: the custom path, else the downloaded copy,
/// else (download failed) one installed on the PC.
pub async fn resolve_browser_binary(app: &AppHandle, manual_path: Option<&str>) -> Result<(PathBuf, BrowserSource), String> {
    if let Some(path) = resolve_manual_path(manual_path)? {
        return Ok((path, BrowserSource::Manual));
    }
    let error = match ensure_chromium(app).await {
        Ok(binary) => return Ok((binary, BrowserSource::Downloaded)),
        Err(e) => e,
    };
    emit_progress(app, "error", 0, 0);
    match find_system_chromium() {
        Some((path, name)) => {
            let _ = app.emit("chromium-fallback", json!({ "browser": name, "error": error }));
            Ok((path, BrowserSource::System(name)))
        }
        None => Err(with_download_hint(error)),
    }
}

#[cfg(test)]
mod chromium_install_tests {
    use super::*;
    use std::io::Write;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("b09-install-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn zip_with(path: &Path, files: &[(String, Vec<u8>)]) {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        for (name, bytes) in files {
            zip.start_file(name.as_str(), zip::write::FileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    fn inside_platform(name: &str) -> String {
        format!("chrome-{}/{name}", platform_key())
    }

    /// D16: an archive that unpacks into an incomplete browser must not be
    /// recorded as installed.
    #[cfg(windows)]
    #[test]
    fn an_incomplete_extraction_is_not_recorded_as_installed() {
        let dir = scratch("incomplete");
        let archive = dir.join(ARCHIVE_FILE);
        zip_with(&archive, &[(inside_platform("chrome.exe"), b"tiny".to_vec())]);

        let err = install_from_archive(&dir, "131.0", &archive).unwrap_err();
        assert!(err.contains("chrome.exe is incomplete"), "{err}");
        assert!(!dir.join(MANIFEST_FILE).exists(), "no manifest for a broken install");
        assert!(installed_binary_in(&dir).is_none());
        assert!(!archive.exists(), "the archive is removed either way");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_archive_without_the_executable_is_refused() {
        let dir = scratch("noexe");
        let archive = dir.join(ARCHIVE_FILE);
        zip_with(&archive, &[(inside_platform("readme.txt"), b"x".to_vec())]);
        assert_eq!(
            install_from_archive(&dir, "131.0", &archive).unwrap_err(),
            "Browser archive did not contain the expected executable"
        );
        assert!(!dir.join(MANIFEST_FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// D16: a download that fails leaves no `download.zip` behind.
    #[tokio::test]
    async fn a_failed_download_leaves_no_archive() {
        let server = wiremock::MockServer::start().await;
        let dir = scratch("failed");
        let archive = dir.join(ARCHIVE_FILE);
        std::fs::write(&archive, b"leftover").unwrap();
        let client = archive_client(ARCHIVE_IDLE_TIMEOUT).unwrap();
        let err = fetch_archive(&client, &format!("{}/gone.zip", server.uri()), &archive, |_, _| {})
            .await
            .unwrap_err();
        assert_eq!(err, "Browser download failed (status 404)");
        assert!(!archive.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_relative_manifest_path_is_read_from_the_browser_folder() {
        let dir = scratch("manifest");
        std::fs::write(dir.join(MANIFEST_FILE), r#"{"version":"1.0","binary":"missing/chrome.exe"}"#).unwrap();
        assert!(installed_binary_in(&dir).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

// Auditoria A-05 (19/11/2026): o zip do navegador vinha do `url` que o catálogo
// mandasse, de qualquer host, e o cliente seguia redirecionamento para
// qualquer lugar. Agora o catálogo e o zip só saem dos hosts oficiais do Chrome
// for Testing por https, e redirecionamento para fora deles é recusado. Hash
// publicado não existe para esses arquivos (nada inventado aqui).
#[cfg(test)]
mod chromium_download_host_tests {
    use super::*;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn the_archive_only_comes_from_the_official_host_over_https() {
        for ok in [
            "https://storage.googleapis.com/chrome-for-testing-public/131.0.6778.85/win64/chrome-win64.zip",
            "https://STORAGE.googleapis.com/x.zip",
            "https://edgedl.me.gvt1.com/edgedl/chrome/chrome-for-testing/1/win64/chrome-win64.zip",
        ] {
            assert_eq!(archive_url_refusal(ok), None, "{ok}");
        }
        for refused in [
            "http://storage.googleapis.com/chrome-for-testing-public/x.zip",
            "https://storage.googleapis.com.evil.example/x.zip",
            "https://evil.example/storage.googleapis.com/x.zip",
            "https://storage.googleapis.com@evil.example/x.zip",
            "https://127.0.0.1/x.zip",
            "ftp://storage.googleapis.com/x.zip",
            "not a url",
        ] {
            assert!(archive_url_refusal(refused).is_some(), "{refused}");
        }
    }

    #[test]
    fn the_catalog_url_is_official_and_passes_its_own_rule() {
        assert_eq!(catalog_url_refusal(VERSIONS_URL), None);
        assert!(catalog_url_refusal("http://googlechromelabs.github.io/x.json").is_some());
        assert!(catalog_url_refusal("https://evil.github.io/x.json").is_some());
    }

    /// O zip que o catálogo aponta para outro host é recusado antes do
    /// download (a instalação usa a regra antes de baixar).
    #[test]
    fn the_install_checks_the_archive_url_before_downloading() {
        let source = include_str!("download.rs");
        let body = &source[source.find("async fn install_holding_lock").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let check = body.find("archive_url_refusal(&url)").expect("the install checks the archive url");
        let fetch = body.find("fetch_archive(").expect("fetch");
        assert!(check < fetch, "checked before the download");
        let catalog = &source[source.find("async fn resolve_download_from").unwrap()..];
        let catalog = &catalog[..catalog.find("\n}\n").unwrap()];
        assert!(catalog.contains("catalog_client()"), "{catalog}");
    }

    /// Redirecionamento do zip para fora do host oficial: não é seguido.
    #[tokio::test]
    async fn an_archive_redirect_to_another_host_is_refused() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/moved.zip"))
            .respond_with(ResponseTemplate::new(302).insert_header("location", "https://evil.example/chrome.zip"))
            .mount(&server)
            .await;
        let dir = std::env::temp_dir().join(format!("a05-chromium-redirect-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let client = archive_client(ARCHIVE_IDLE_TIMEOUT).unwrap();
        let err = download_archive(&client, &format!("{}/moved.zip", server.uri()), &dir.join("x.zip"), |_, _| {})
            .await
            .unwrap_err();
        assert!(err.starts_with("Browser download failed: "), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// O mesmo para o catálogo.
    #[tokio::test]
    async fn a_catalog_redirect_to_another_host_is_refused() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/moved.json"))
            .respond_with(ResponseTemplate::new(302).insert_header("location", "https://evil.example/catalog.json"))
            .mount(&server)
            .await;
        let err = resolve_download_from(&format!("{}/moved.json", server.uri())).await.unwrap_err();
        assert!(err.starts_with("Could not reach browser download service: "), "{err}");
    }
}

#[cfg(test)]
#[path = "__contract__/b09_download_contract_tests.rs"]
mod b09_download_contract_tests;

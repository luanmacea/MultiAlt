//! Contrato do download e da escolha do navegador (lote B09).
//!
//! Ver `docs/gpl-rewrite/specs/B09-roblox-api.md` §5.3. Este arquivo **não** é
//! reescrito. Filho de `chromium::download`: o que precisa de `AppHandle`
//! (`ensure_chromium`, `cached_binary`, eventos) não roda aqui, então o contrato
//! usa as peças puras, que a reescrita mantém com o mesmo nome e assinatura:
//! `VERSIONS_URL`, `platform_key`, `binary_path`, `REQUIRED_FILES` (Windows),
//! `installation_problem`, `first_regular_file`, `resolve_manual_path`,
//! `with_download_hint`, `resolve_download_from`, `parse_stable_download`,
//! `ARCHIVE_IDLE_TIMEOUT`, `archive_client`, `download_archive`,
//! `extract_archive`, `finalize_extraction`.

use super::*;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn temp_dir(tag: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "b09-dl-{}-{}-{}",
        tag,
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn catalog(platform: &str, url: &str) -> Value {
    serde_json::json!({
        "timestamp": "2026-11-01T00:00:00Z",
        "channels": {
            "Beta": { "version": "999.0", "downloads": { "chrome": [{ "platform": platform, "url": "beta" }] } },
            "Stable": {
                "channel": "Stable",
                "version": "131.0.6778.85",
                "downloads": { "chrome": [
                    { "platform": "linux64", "url": "https://b09/linux64.zip" },
                    { "platform": platform, "url": url }
                ]}
            }
        }
    })
}

// ------------------------------------------------------------ catalog

#[test]
fn the_catalog_is_chrome_for_testing_last_known_good() {
    assert_eq!(
        VERSIONS_URL,
        "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json"
    );
}

#[test]
fn the_stable_build_for_the_platform_is_picked() {
    assert_eq!(
        parse_stable_download(&catalog("win64", "https://b09/win64.zip"), "win64").unwrap(),
        ("131.0.6778.85".to_string(), "https://b09/win64.zip".to_string())
    );
    assert_eq!(
        parse_stable_download(&catalog("win64", "u"), "mac-arm64").unwrap_err(),
        "No browser build is available for this platform"
    );
    assert_eq!(
        parse_stable_download(&serde_json::json!({ "channels": {} }), "win64").unwrap_err(),
        "Browser version list is missing the Stable channel"
    );
    assert_eq!(
        parse_stable_download(&serde_json::json!({ "channels": { "Stable": { "downloads": {} } } }), "win64").unwrap_err(),
        "Browser version list is missing a version"
    );
}

#[tokio::test]
async fn the_catalog_is_retried_on_a_server_error() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/catalog.json"))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(2)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/catalog.json"))
        .respond_with(ResponseTemplate::new(200).set_body_json(catalog(platform_key(), "https://b09/ok.zip")))
        .mount(&server)
        .await;

    let got = resolve_download_from(&format!("{}/catalog.json", server.uri())).await.unwrap();
    assert_eq!(got, ("131.0.6778.85".to_string(), "https://b09/ok.zip".to_string()));
    assert_eq!(server.received_requests().await.unwrap().len(), 3);
}

#[tokio::test]
async fn the_catalog_gives_up_after_three_attempts() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/down.json"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/garbage.json"))
        .respond_with(ResponseTemplate::new(200).set_body_string("<html>"))
        .mount(&server)
        .await;

    let down = resolve_download_from(&format!("{}/down.json", server.uri())).await.unwrap_err();
    assert!(down.starts_with("Could not reach browser download service: "), "{down}");
    let garbage = resolve_download_from(&format!("{}/garbage.json", server.uri())).await.unwrap_err();
    assert!(garbage.starts_with("Could not read browser version list: "), "{garbage}");

    let reqs = server.received_requests().await.unwrap();
    assert_eq!(reqs.iter().filter(|r| r.url.path() == "/down.json").count(), 3);
    assert_eq!(reqs.iter().filter(|r| r.url.path() == "/garbage.json").count(), 3);
}

// ------------------------------------------------------------ layout on disk

#[test]
fn the_binary_lives_in_the_platform_folder_of_the_version() {
    let dir = Path::new("versions").join("131.0");
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        assert_eq!(platform_key(), "win64");
        assert_eq!(binary_path(&dir), dir.join("chrome-win64").join("chrome.exe"));
    }
    #[cfg(all(target_os = "windows", target_arch = "x86"))]
    assert_eq!(binary_path(&dir), dir.join("chrome-win32").join("chrome.exe"));
    #[cfg(target_os = "macos")]
    assert!(binary_path(&dir).ends_with("Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"));
    #[cfg(target_os = "linux")]
    assert_eq!(binary_path(&dir), dir.join("chrome-linux64").join("chrome"));
}

#[cfg(target_os = "windows")]
fn write_install(dir: &Path, skip: Option<&str>, short: Option<&str>) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    for (name, min) in REQUIRED_FILES {
        if Some(*name) == skip {
            continue;
        }
        let size = if Some(*name) == short { min - 1 } else { *min };
        std::fs::File::create(dir.join(name)).unwrap().set_len(size).unwrap();
    }
    dir.join("chrome.exe")
}

#[cfg(target_os = "windows")]
#[test]
fn the_required_files_and_their_minimum_sizes() {
    let names: Vec<(&str, u64)> = REQUIRED_FILES.iter().map(|(n, s)| (*n, *s)).collect();
    assert_eq!(
        names,
        vec![
            ("chrome.exe", 1024 * 1024),
            ("chrome.dll", 20 * 1024 * 1024),
            ("resources.pak", 1024 * 1024),
            ("icudtl.dat", 1024 * 1024),
            ("v8_context_snapshot.bin", 100 * 1024),
        ]
    );
}

#[cfg(target_os = "windows")]
#[test]
fn an_installation_is_complete_only_with_every_file_big_enough() {
    let root = temp_dir("install");
    let good = write_install(&root.join("good"), None, None);
    assert_eq!(installation_problem(&good), None);

    let missing = write_install(&root.join("missing"), Some("chrome.dll"), None);
    assert_eq!(installation_problem(&missing).as_deref(), Some("chrome.dll is missing"));

    let short = write_install(&root.join("short"), None, Some("resources.pak"));
    assert_eq!(installation_problem(&short).as_deref(), Some("resources.pak is incomplete"));

    // A folder where a file should be is not a file.
    let folder = write_install(&root.join("folder"), Some("icudtl.dat"), None);
    std::fs::create_dir_all(root.join("folder").join("icudtl.dat")).unwrap();
    assert_eq!(installation_problem(&folder).as_deref(), Some("icudtl.dat is incomplete"));

    // The first problem in list order is the one reported.
    let both = write_install(&root.join("both"), Some("v8_context_snapshot.bin"), Some("chrome.exe"));
    assert_eq!(installation_problem(&both).as_deref(), Some("chrome.exe is incomplete"));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn the_first_regular_file_wins_and_folders_are_skipped() {
    let root = temp_dir("candidates");
    let folder = root.join("chrome-folder");
    std::fs::create_dir_all(&folder).unwrap();
    let real = root.join("brave.exe");
    std::fs::write(&real, "x").unwrap();
    let later = root.join("msedge.exe");
    std::fs::write(&later, "x").unwrap();

    let list = vec![
        (root.join("missing.exe"), "Google Chrome"),
        (folder, "Chromium"),
        (real.clone(), "Brave"),
        (later, "Microsoft Edge"),
    ];
    assert_eq!(first_regular_file(&list), Some((real, "Brave".to_string())));
    assert_eq!(first_regular_file(&list[..2]), None);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_manual_path_is_optional_but_must_be_a_file_when_given() {
    let root = temp_dir("manual");
    let file = root.join("chrome.exe");
    std::fs::write(&file, "x").unwrap();

    assert_eq!(resolve_manual_path(None).unwrap(), None);
    assert_eq!(resolve_manual_path(Some("   ")).unwrap(), None);
    assert_eq!(
        resolve_manual_path(Some(&format!("  {}  ", file.display()))).unwrap(),
        Some(file.clone())
    );
    assert_eq!(
        resolve_manual_path(Some(&root.display().to_string())).unwrap_err(),
        format!("The custom browser path is not a valid file: {}", root.display())
    );
    let missing = root.join("nope.exe");
    assert_eq!(
        resolve_manual_path(Some(&missing.display().to_string())).unwrap_err(),
        format!("The custom browser path is not a valid file: {}", missing.display())
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_download_error_gets_the_retry_hint() {
    assert_eq!(
        with_download_hint("Browser download failed (status 404)".into()),
        "Browser download failed (status 404). Check your internet connection or antivirus, then retry from Settings > Accounts > Login browser."
    );
}

// ------------------------------------------------------------ download + extract

#[tokio::test]
async fn the_archive_is_written_whole_with_progress_every_two_megabytes() {
    let body: Vec<u8> = (0..5_000_000u32).map(|i| (i % 251) as u8).collect();
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/chrome.zip"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(body.clone()))
        .mount(&server)
        .await;

    let dir = temp_dir("archive");
    let target = dir.join("download.zip");
    let client = archive_client(ARCHIVE_IDLE_TIMEOUT).unwrap();
    let mut progress: Vec<(u64, u64)> = Vec::new();
    download_archive(&client, &format!("{}/chrome.zip", server.uri()), &target, |d, t| progress.push((d, t)))
        .await
        .unwrap();

    assert_eq!(std::fs::read(&target).unwrap(), body);
    assert!(progress.len() >= 2, "{progress:?}");
    assert!(progress.iter().all(|(_, total)| *total == 5_000_000));
    let mut last = 0;
    for (done, _) in &progress {
        assert!(*done >= last + 2_000_000, "progress is reported every ~2 MB: {progress:?}");
        last = *done;
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_refused_archive_is_an_error_with_the_status() {
    let server = MockServer::start().await;
    let dir = temp_dir("refused");
    let client = archive_client(ARCHIVE_IDLE_TIMEOUT).unwrap();
    let err = download_archive(&client, &format!("{}/missing.zip", server.uri()), &dir.join("x.zip"), |_, _| {})
        .await
        .unwrap_err();
    assert_eq!(err, "Browser download failed (status 404)");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_archive_waits_at_most_thirty_idle_seconds() {
    assert_eq!(ARCHIVE_IDLE_TIMEOUT, std::time::Duration::from_secs(30));
}

#[tokio::test]
async fn a_silent_server_is_dropped_after_the_idle_time() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/slow.zip"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![1u8; 10]).set_delay(std::time::Duration::from_secs(5)))
        .mount(&server)
        .await;
    let dir = temp_dir("idle");
    let client = archive_client(std::time::Duration::from_millis(300)).unwrap();
    let started = std::time::Instant::now();
    let err = download_archive(&client, &format!("{}/slow.zip", server.uri()), &dir.join("x.zip"), |_, _| {})
        .await
        .unwrap_err();
    assert!(err.starts_with("Browser download failed"), "{err}");
    assert!(started.elapsed() < std::time::Duration::from_secs(4), "the idle ceiling cut it");
    let _ = std::fs::remove_dir_all(&dir);
}

fn make_zip(path: &Path, entries: &[(&str, Option<&[u8]>)]) {
    let file = std::fs::File::create(path).unwrap();
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::FileOptions::default();
    for (name, content) in entries {
        match content {
            Some(bytes) => {
                zip.start_file(*name, options).unwrap();
                zip.write_all(bytes).unwrap();
            }
            None => {
                zip.add_directory(*name, options).unwrap();
            }
        }
    }
    zip.finish().unwrap();
}

#[test]
fn extraction_keeps_the_tree_and_skips_entries_that_escape_it() {
    let root = temp_dir("extract");
    let archive = root.join("download.zip");
    make_zip(
        &archive,
        &[
            ("chrome-win64/", None),
            ("chrome-win64/chrome.exe", Some(b"exe")),
            ("chrome-win64/locales/en-US.pak", Some(b"pak")),
            ("../escaped.txt", Some(b"evil")),
        ],
    );
    let target = root.join("131.0.tmp");
    extract_archive(&archive, &target).unwrap();

    assert_eq!(std::fs::read(target.join("chrome-win64").join("chrome.exe")).unwrap(), b"exe");
    assert_eq!(std::fs::read(target.join("chrome-win64").join("locales").join("en-US.pak")).unwrap(), b"pak");
    assert!(!root.join("escaped.txt").exists(), "zip-slip entry was written outside the target");
    assert!(!target.join("escaped.txt").exists());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_broken_archive_is_an_error() {
    let root = temp_dir("broken");
    let archive = root.join("download.zip");
    std::fs::write(&archive, b"not a zip").unwrap();
    let err = extract_archive(&archive, &root.join("out")).unwrap_err();
    assert!(err.starts_with("Could not read download: "), "{err}");
    let err = extract_archive(&root.join("missing.zip"), &root.join("out")).unwrap_err();
    assert!(err.starts_with("Could not open download: "), "{err}");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn finishing_the_extraction_swaps_the_folder_in_one_move() {
    let root = temp_dir("finalize");
    let tmp = root.join("131.0.tmp");
    std::fs::create_dir_all(tmp.join("chrome-win64")).unwrap();
    std::fs::write(tmp.join("chrome-win64").join("chrome.exe"), "new").unwrap();
    let version = root.join("131.0");
    std::fs::create_dir_all(&version).unwrap();
    std::fs::write(version.join("stale.txt"), "old").unwrap();

    finalize_extraction(&tmp, &version).unwrap();

    assert!(!tmp.exists());
    assert!(!version.join("stale.txt").exists(), "the new extraction replaces, never stacks");
    assert_eq!(std::fs::read_to_string(version.join("chrome-win64").join("chrome.exe")).unwrap(), "new");
    let _ = std::fs::remove_dir_all(&root);
}

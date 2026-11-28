// ---- Multi Roblox -------------------------------------------------------------
//
// The Mac client refuses to start a second copy while a named POSIX semaphore
// exists. Allowing several clients means removing it before every launch.

const SINGLE_INSTANCE_LOCK_NAME: &str = "/RobloxPlayerUniq";

/// Off when the app starts; only ever changed by the two toggles below.
static MULTI_INSTANCE_ON: AtomicBool = AtomicBool::new(false);

fn multi_instance_on() -> bool {
    MULTI_INSTANCE_ON.load(Ordering::SeqCst)
}

#[cfg(target_os = "macos")]
fn remove_single_instance_semaphore() -> Failable<()> {
    extern "C" {
        fn sem_unlink(name: *const std::os::raw::c_char) -> std::os::raw::c_int;
    }
    const NO_SUCH_ENTRY: i32 = 2; // ENOENT: nothing to remove counts as success
    let c_name =
        std::ffi::CString::new(SINGLE_INSTANCE_LOCK_NAME).map_err(|e| e.to_string())?;
    // SAFETY: `c_name` is a valid NUL-terminated string that outlives the call.
    let rc = unsafe { sem_unlink(c_name.as_ptr()) };
    let os_err = std::io::Error::last_os_error();
    match (rc, os_err.raw_os_error()) {
        (0, _) | (_, Some(NO_SUCH_ENTRY)) => Ok(()),
        _ => Err(format!("Failed to clear Roblox single-instance semaphore: {os_err}")),
    }
}

/// Other systems have no such semaphore; this only exists so the module builds
/// (and its contract tests run) under `cargo test` everywhere.
#[cfg(not(target_os = "macos"))]
fn remove_single_instance_semaphore() -> Failable<()> {
    Ok(())
}

/// Turns the option on and clears the lock right away. Never fails: a lock
/// that cannot be removed must not stop anyone from playing.
pub fn enable_multi_roblox() -> Failable<bool> {
    MULTI_INSTANCE_ON.store(true, Ordering::SeqCst);
    let _ignored = remove_single_instance_semaphore();
    Ok(true) // whatever happened to the lock
}

/// Only turns the option off. Open clients keep running.
pub fn disable_multi_roblox() -> Failable<()> {
    MULTI_INSTANCE_ON.store(false, Ordering::SeqCst);
    Ok(())
}

// ---- Roblox app location --------------------------------------------------------

/// `$HOME`, when set and not empty.
fn user_home() -> Option<PathBuf> {
    std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from)
}

fn roblox_app_candidates() -> Vec<PathBuf> {
    const BUNDLES: [&str; 2] = ["Roblox.app", "RobloxPlayer.app"];
    let mut roots = vec![PathBuf::from("/Applications")];
    roots.extend(user_home().map(|base| base.join("Applications")));
    roots
        .iter()
        .flat_map(|root| BUNDLES.iter().map(move |b| root.join(b)))
        .collect()
}

pub fn get_roblox_path() -> Failable<String> {
    match roblox_app_candidates().into_iter().find(|p| p.exists()) {
        Some(found) => Ok(found.to_string_lossy().into_owned()),
        None => Err("Roblox app not found in /Applications or ~/Applications".into()),
    }
}

// ---- Roblox processes -------------------------------------------------------------

const CLIENT_PROCESS_NAMES: [&str; 2] = ["RobloxPlayer", "Roblox"];

/// One PID per line in, the lines that are plain `u32` values out (in order).
fn parse_pid_output(text: &str) -> Vec<u32> {
    text.lines().filter_map(|l| l.trim().parse().ok()).collect::<Vec<u32>>()
}

fn pgrep_exact(name: &str) -> Vec<u32> {
    Command::new("pgrep")
        .args(["-x", name])
        .output()
        .map(|out| parse_pid_output(&String::from_utf8_lossy(&out.stdout)))
        .unwrap_or_default()
}

/// Every running Roblox client, ascending and without repeats.
pub fn get_roblox_pids() -> Vec<u32> /* ascending, no repeats */ {
    let mut found: Vec<u32> = Vec::new();
    for name in CLIENT_PROCESS_NAMES {
        found.extend(pgrep_exact(name));
    }
    found.sort_unstable();
    found.dedup();
    found
}

/// `kill -<signal> <pid>`; true only when the command ran and exited 0.
fn send_signal(pid: u32, signal: &str) -> bool {
    let mut cmd = Command::new("kill");
    cmd.arg(format!("-{signal}")).arg(pid.to_string());
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    matches!(cmd.spawn().and_then(|mut child| child.wait()), Ok(st) if st.success())
}

/// Closes exactly this PID: a polite TERM first, KILL only if it lingers.
pub fn kill_process(pid: u32) -> Failable<()> {
    if !send_signal(pid, "TERM") {
        return Err(format!("Failed to send TERM to process {pid}"));
    }
    thread::sleep(Duration::from_millis(250));
    let lingering = get_roblox_pids().contains(&pid);
    if lingering && !send_signal(pid, "KILL") {
        return Err(format!("Failed to force kill process {pid}"));
    }
    Ok(())
}

/// The user's explicit "close all" action. Returns how many were closed.
pub fn kill_all_roblox() -> u32 /* how many closed */ {
    let mut closed = 0u32;
    for pid in get_roblox_pids() {
        if kill_process(pid).is_ok() {
            closed += 1;
        }
    }
    closed
}

// ---- Browser tracker id -------------------------------------------------------------

/// Twelve decimal digits, no leading zero, taken from the clock. Unique
/// enough between calls; not meant to be secret.
pub fn generate_browser_tracker_id() -> String /* 12 digits */ {
    let nanos = UNIX_EPOCH.elapsed().map(|d| d.as_nanos()).unwrap_or(0);
    let high = 100_000 + (nanos % 75_000) as u64;
    let low = 100_000 + ((nanos / 75_000) % 800_000) as u64;
    format!("{high}{low}")
}

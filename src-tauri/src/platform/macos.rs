//! macOS backend (partial support). The parts below are `include!`-d into this
//! one module, the same way `platform/windows.rs` is built, so they all share
//! the same names. Behaviour: docs/gpl-rewrite/specs/B05-macos.md.

use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// Errors in this backend are plain English text for the caller to show.
type Failable<T> = Result<T, String>;

include!("macos/core.rs"); // Multi Roblox toggle, app lookup, processes
include!("macos/launch.rs"); // launch URL and `open`
include!("macos/tracker.rs"); // account -> client map, watcher, queue flags
include!("macos/client_settings.rs"); // ClientAppSettings.json
include!("macos/logs.rs"); // Roblox logs for the watcher

#[cfg(test)]
#[path = "macos/__contract__/b05_macos_contract_tests.rs"]
mod b05_macos_contract_tests;

//! Bundled Chromium: download, launch, DevTools client and the browser commands.

mod cdp;
pub(crate) mod commands;
pub(crate) mod diagnose;
mod download;
mod manager;

pub use manager::ChromiumManager;

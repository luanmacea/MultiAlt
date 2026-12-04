//! The Nexus WebSocket server and its control list.
//!
//! - `control_list`: the accounts allowed to connect and their per-account
//!   options, kept in `AccountControlData.json`;
//! - `server_impl`: `NexusServer` (lifecycle, commands from the page, log and
//!   the controls the clients create);
//! - `connection`: one client socket, from the HTTP upgrade to the close.

mod connection;
mod control_list;
mod script_library;
mod server_impl;

pub use control_list::AccountView;
pub use script_library::NexusScript;
pub use server_impl::{CustomElement, NexusServer, NexusStatus, RefusalReason};
pub use server_impl::Refusal;
#[cfg(test)]
pub use server_impl::shown_executor as shown_executor_for_tests;

use std::sync::OnceLock;

/// The app's single Nexus server. Its list lives in the data folder.
pub fn nexus() -> &'static NexusServer {
    static INSTANCE: OnceLock<NexusServer> = OnceLock::new();
    INSTANCE.get_or_init(|| {
        let dir = crate::data::settings::get_runtime_data_dir();
        NexusServer::new(dir.join("AccountControlData.json"), dir.join("NexusScripts.json"))
    })
}

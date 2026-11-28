//! The Nexus WebSocket server and its control list.
//!
//! - `control_list`: the accounts allowed to connect and their per-account
//!   options, kept in `AccountControlData.json`;
//! - `server_impl`: `NexusServer` (lifecycle, commands from the page, log and
//!   the controls the clients create);
//! - `connection`: one client socket, from the HTTP upgrade to the close.

mod connection;
mod control_list;
mod server_impl;

pub use control_list::AccountView;
pub use server_impl::{CustomElement, NexusServer, NexusStatus};

use std::sync::OnceLock;

/// The app's single Nexus server. Its list lives in the data folder.
pub fn nexus() -> &'static NexusServer {
    static INSTANCE: OnceLock<NexusServer> = OnceLock::new();
    INSTANCE.get_or_init(|| {
        let path = crate::data::settings::get_runtime_data_dir().join("AccountControlData.json");
        NexusServer::new(path)
    })
}

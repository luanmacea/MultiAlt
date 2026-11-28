//! Clients and servers that talk to Roblox and to local scripts.

pub mod auth;
pub mod batch;
pub mod cookie_rotation;
pub mod endpoints;
pub mod fastflag_allowlist;
pub mod http_client;
pub mod roblox;
#[cfg(any(feature = "webserver", feature = "nexus"))]
pub mod secret;
#[cfg(feature = "webserver")]
pub mod server;

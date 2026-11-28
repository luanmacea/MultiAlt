//! Nexus: the WebSocket server that `Nexus.lua` (running inside each Roblox
//! client, through the user's own executor) connects back to. Only built with
//! the `nexus` feature (full edition). See docs/features/nexus.md.

pub mod websocket;

/// Porta do Nexus quando `[AccountControl] NexusPort` falta ou é inválida —
/// a mesma no comando `start_nexus_server` e na subida junto com o app.
pub const DEFAULT_PORT: u16 = 5242;

/// A porta gravada em `NexusPort` quando ela serve (1 a 65535); senão a padrão.
pub fn port_or_default(configured: Option<i64>) -> u16 {
    configured.and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0).unwrap_or(DEFAULT_PORT)
}

#[cfg(test)]
mod b08_nexus_contract_tests;

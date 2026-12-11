// Build grátis: os avisos no Discord são função PRO e o código deles (fila,
// mensagem, envio, status ao vivo) não está aqui. Sobra só este molde, com a
// mesma assinatura que os pontos de launch/reconexão/queda já chamam, e que não
// faz nada. `include!`-ado por lib.rs só sem a feature `pro`.

/// Quem avisou. Só os nomes que os chamadores da build grátis usam.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WebhookEventKind {
    BatchFinished,
    LaunchFailed,
    Moderated,
    MemoryClosed,
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WebhookReason {
    AuthTicketFailed,
    ClientDidNotOpen,
    Banned,
    BatchResult { done: u32, failed: u32, cancelled: u32 },
    MemoryOverLimit { memory_mb: u64, limit_mb: u64 },
    MemoryBelowMinimum { memory_mb: u64, min_mb: u64 },
}

pub(crate) fn notify_webhook(
    _app: &tauri::AppHandle,
    _kind: WebhookEventKind,
    _user_id: i64,
    _reason: Option<WebhookReason>,
    _place_id: Option<i64>,
) {
}

#[cfg(test)]
pub(crate) fn notify_script_webhook(
    _app: &tauri::AppHandle,
    _script: &str,
    _user_id: Option<i64>,
    _title: Option<String>,
    _text: String,
) -> Result<(), String> {
    Err(SCRIPT_WEBHOOK_OFF.to_string())
}

#[cfg(test)]
pub(crate) const SCRIPT_WEBHOOK_OFF: &str = "Discord alerts are part of MultiAlt PRO.";

fn webhook_place_of(_user_id: i64) -> Option<i64> {
    None
}

#[cfg(target_os = "windows")]
pub(crate) fn webhook_after_health_tick(_app: &tauri::AppHandle, _notices: &[HealthNotice]) {}

/// A reconexão é grátis desde 05/12/2026; o aviso dela no Discord, não.
pub(crate) fn webhook_after_reconnect(_app: &tauri::AppHandle, _notices: &[ReconnectNotice]) {}

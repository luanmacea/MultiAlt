//! Comandos Tauri da licença. A tela nunca fala com o servidor de licenças:
//! tudo passa por aqui (regra "frontend só fala com o backend").
//!
//! Todo estado que sai daqui leva `app_unlocked`, conferido na hora pelo
//! portão da build PRO (`gate.rs`): é o que a tela da key usa para abrir o app.

use super::{gate, init, now_unix, LicenseStatus};

/// Confere o portão e põe o resultado no estado que vai para a tela (aberto, e
/// se é no modo grátis da build PRO).
fn with_gate(mut status: LicenseStatus) -> LicenseStatus {
    status.app_unlocked = gate::reevaluate(now_unix(), crate::launch_queue_busy());
    status.free_mode = gate::free_mode();
    status.preparing = gate::preparing();
    status
}

#[tauri::command]
pub fn license_status() -> LicenseStatus {
    let status = init().status(now_unix());
    with_gate(status)
}

#[tauri::command]
pub async fn license_activate(key: String) -> Result<LicenseStatus, String> {
    init().activate(&key).await.map(with_gate)
}

#[tauri::command]
pub async fn license_refresh() -> Result<LicenseStatus, String> {
    let result = init().refresh().await;
    // Recusada (key bloqueada, encerrada): o portão confere do mesmo jeito.
    if result.is_err() {
        gate::reevaluate(now_unix(), crate::launch_queue_busy());
    }
    result.map(with_gate)
}


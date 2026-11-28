// Build grátis: as Gravações do AFK são função PRO e o código delas (editor de
// passos, importação do TinyTask, reprodução, "depois do launch/da reconexão")
// não está aqui. Sobram só estes ganchos, com a mesma assinatura que o launch,
// a reconexão, o Auto Rejoin, o web server e a parada de emergência já chamam,
// e que não fazem nada. `include!`-ado por lib.rs só sem a feature `pro`.
//
// O Modo AFK de tecla e de clique, o launch e a reconexão seguem como sempre.

/// Sem reprodução avulsa na build grátis: as bandeiras existem só para a parada
/// de emergência (chacoalhar) continuar com a mesma forma nas duas builds.
static RECORDING_PLAYBACK_STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static RECORDING_PLAYBACKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static RECORDING_PLAYBACK_STOP_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn request_playback_stop(flag: &std::sync::atomic::AtomicBool, generation: &std::sync::atomic::AtomicU64) {
    flag.store(true, std::sync::atomic::Ordering::SeqCst);
    generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

#[allow(dead_code)]
pub(crate) fn arm_recording_after_reconnect(_user_id: i64, _now_ms: i64) {}

#[allow(dead_code)]
pub(crate) fn arm_recording_after_launch(_user_id: i64, _now_ms: i64) {}

#[allow(dead_code)]
pub(crate) fn recording_after_join_tick(_app: &tauri::AppHandle) {}

#[allow(dead_code)]
fn launch_arms_after_launch(_allow_session_refresh: bool) -> bool {
    false
}

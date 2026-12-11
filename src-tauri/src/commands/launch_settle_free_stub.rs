// Build grátis: "esperar o PC assentar" é PRO (`ProFeature::LaunchSettle`,
// commands/launch_settle.rs). Sobra só o gancho que a fila chama, com a mesma
// assinatura, e que volta na hora. `include!`-ado por lib.rs só sem a feature
// `pro`.

#[cfg(target_os = "windows")]
async fn wait_for_pc_to_settle(
    _app: &tauri::AppHandle,
    _user_id: i64,
    _settings: &SettingsStore,
    _cancelled: impl Fn() -> bool,
) {
}

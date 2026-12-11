// Build grátis: as configurações avançadas do Roblox são PRO
// (`ProFeature::AdvancedClientSettings`, commands/advanced_client_settings.rs).
// Sobra só o gancho que o launch chama, com a mesma assinatura, que não grava
// nada. O valor guardado no INI fica como está (quem volta ao PRO o encontra).
// `include!`-ado por lib.rs só sem a feature `pro`.

#[cfg(target_os = "windows")]
fn apply_advanced_client_settings_for_launch(_settings: &SettingsStore) -> Option<String> {
    None
}

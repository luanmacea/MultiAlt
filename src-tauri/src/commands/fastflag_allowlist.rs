// A lista de FastFlags que o Roblox aceita, em uso agora (a lida do Roblox, a
// do cache ou a fixa do app) — para a tela mostrar e avisar o que fica de fora.
// A consulta mora em `api/fastflag_allowlist.rs`; as duas builds.

#[tauri::command]
fn get_fastflag_allowlist() -> api::fastflag_allowlist::AllowlistSnapshot {
    #[cfg(windows)]
    let builtin: &[&str] = platform::windows::WINDOWS_FASTFLAG_ALLOWLIST;
    #[cfg(not(windows))]
    let builtin: &[&str] = &[];
    api::fastflag_allowlist::snapshot(builtin)
}

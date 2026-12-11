// Comandos das fileiras do Descobrir (formato da página Charts). Grátis nas
// duas builds, públicos e sem cookie: só leitura, nunca renovam sessão.

#[tauri::command]
async fn get_discover_sorts(
    device: String,
    country: String,
    session_id: String,
    sorts_page_token: Option<String>,
) -> Result<serde_json::Value, String> {
    api::roblox::get_discover_sorts(&device, &country, &session_id, sorts_page_token.as_deref()).await
}

#[tauri::command]
async fn get_discover_sort_content(
    sort_id: String,
    device: String,
    country: String,
    session_id: String,
    page_token: Option<String>,
) -> Result<serde_json::Value, String> {
    api::roblox::get_discover_sort_content(&sort_id, &device, &country, &session_id, page_token.as_deref()).await
}

// Gênero dos jogos para o filtro da aba Descobrir (lote RAM+, onda 7; grátis
// nas duas builds). Saiu de commands/avatar_wear.rs em 05/12/2026, quando o
// guarda-roupa e o código de roupa viraram PRO (decisão do dono): o filtro de
// gênero e a troca Grade/Prateleiras continuam grátis.

/// O gênero de até 50 jogos (universos) por pedido, para o filtro da aba
/// Descobrir. A tela pede só quando a pessoa abre o filtro.
#[tauri::command]
async fn get_game_genres(universe_ids: Vec<i64>) -> Result<std::collections::HashMap<i64, String>, String> {
    api::roblox::get_game_genres(&universe_ids).await
}

#[cfg(test)]
mod game_genres_command_tests {
    #[test]
    fn the_genre_filter_stays_free_in_both_builds() {
        let src = include_str!("game_genres.rs");
        let production = &src[..src.find("#[cfg(test)]").unwrap_or(src.len())];
        assert!(production.contains("async fn get_game_genres("));
        assert!(!production.contains("require_pro("), "the Discover genre filter is free");
        let lib = include_str!("../lib.rs");
        let at = lib.find("include!(\"commands/game_genres.rs\");").expect("game_genres.rs is included");
        let before = lib[..at].trim_end();
        assert!(!before.ends_with("#[cfg(feature = \"pro\")]"), "game_genres.rs must compile into the free build");
    }
}

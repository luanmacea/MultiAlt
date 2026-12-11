// O gênero dos jogos da aba Descobrir, pedido sob demanda: um pedido por
// bloco de até 50 jogos (`games/v1/games?universeIds=...`, público, sem cookie).

/// Jogos por pedido. A tela nunca manda mais que isso de uma vez.
pub const GAME_GENRES_MAX_IDS: usize = 50;

/// `data[].{id, genre_l1, genre}` → universo → gênero. "All" e vazio (o Roblox
/// não classificou) ficam de fora: não dizem nada ao filtro.
pub fn parse_game_genres(body: &serde_json::Value) -> std::collections::HashMap<i64, String> {
    body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|game| {
            let id = game["id"].as_i64()?;
            let text = |key: &str| game[key].as_str().unwrap_or_default().trim().to_string();
            let detailed = text("genre_l1");
            let genre = if detailed.is_empty() { text("genre") } else { detailed };
            if genre.is_empty() || genre.eq_ignore_ascii_case("all") {
                return None;
            }
            Some((id, genre.chars().take(40).collect()))
        })
        .collect()
}

/// Gêneros de até 50 universos num pedido só. Mais que isso é erro (a tela
/// pede em blocos, um depois do outro); lista vazia não faz pedido nenhum.
pub async fn get_game_genres(universe_ids: &[i64]) -> Result<std::collections::HashMap<i64, String>, String> {
    let mut ids: Vec<i64> = Vec::new();
    for id in universe_ids.iter().copied().filter(|id| *id > 0) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if ids.len() > GAME_GENRES_MAX_IDS {
        return Err(format!("Ask for at most {GAME_GENRES_MAX_IDS} games at a time"));
    }
    if ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let list: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
    let url = format!("{}/v1/games?universeIds={}", endpoints::host("games"), list.join(","));
    let body = get_public_json(&url).await.map_err(|e| format!("Failed to read the game genres: {e}"))?;
    Ok(parse_game_genres(&body))
}

#[cfg(test)]
mod game_genres_tests {
    use super::*;
    use crate::api::endpoints::test_support::{mock_path, mock_server};
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, ResponseTemplate};

    #[test]
    fn the_detailed_genre_wins_and_unclassified_games_are_left_out() {
        let body = serde_json::json!({ "data": [
            { "id": 1, "genre": "Adventure", "genre_l1": "Action" },
            { "id": 2, "genre": "Sports", "genre_l1": "" },
            { "id": 3, "genre": "All", "genre_l1": "" },
            { "id": 4 }
        ] });
        let genres = parse_game_genres(&body);
        assert_eq!(genres.get(&1).map(String::as_str), Some("Action"));
        assert_eq!(genres.get(&2).map(String::as_str), Some("Sports"));
        assert_eq!(genres.len(), 2);
    }

    #[tokio::test]
    async fn one_request_carries_the_whole_block() {
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games")))
            .and(query_param("universeIds", "8801,8802"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "data": [
                { "id": 8801, "genre_l1": "Action" }, { "id": 8802, "genre_l1": "Role-Playing" }
            ] })))
            .expect(1)
            .mount(mock_server().await)
            .await;
        let genres = get_game_genres(&[8801, 8802, 8801, -4]).await.expect("genres");
        assert_eq!(genres.len(), 2);
    }

    #[tokio::test]
    async fn a_block_over_the_limit_or_empty_sends_nothing() {
        let many: Vec<i64> = (1..=(GAME_GENRES_MAX_IDS as i64 + 1)).collect();
        assert!(get_game_genres(&many).await.is_err());
        assert!(get_game_genres(&[]).await.expect("empty").is_empty());
        let sent = mock_server().await.received_requests().await.unwrap_or_default();
        assert!(
            sent.iter().all(|r| !r.url.query().unwrap_or_default().starts_with("universeIds=1,2,3")),
            "no request left"
        );
    }

    #[tokio::test]
    async fn a_failing_read_is_an_error() {
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games")))
            .and(query_param("universeIds", "8899"))
            .respond_with(ResponseTemplate::new(500))
            .mount(mock_server().await)
            .await;
        assert!(get_game_genres(&[8899]).await.unwrap_err().contains("500"));
    }
}

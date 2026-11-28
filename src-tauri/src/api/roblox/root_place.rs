// O place de entrada (raiz) do jogo de um place qualquer — o Play da lista.
//
// Teste de ponta a ponta de 13/11/2026: o histórico guardava
// `joined 112593144270962`, que é o "Life Sentence (New Player)", um sub-place
// para onde o jogo manda quem acabou de entrar. O Roblox não deixa entrar
// direto nele: o cliente ficou 7 min em "Launching experience at …" sem nunca
// chegar a "Joining game". O raiz do mesmo jogo (13083893317) entra na hora.
// Por isso o Play nunca abre o place do histórico como está: pergunta qual é o
// raiz do jogo dele e abre esse.
//
// Duas leituras públicas, sem cookie:
// `apis/universes/v1/places/{placeId}/universe` → `{"universeId": N}`, e
// `games/v1/games?universeIds=N` → `rootPlaceId` (`get_universe_summaries`).

/// `placeId -> rootPlaceId`. Não muda na prática; o teto só impede o mapa de
/// crescer sem fim numa sessão longa. Só resposta boa entra: falha é tentada
/// de novo no próximo clique.
static ROOT_PLACES: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<i64, i64>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

const MAX_CACHED_ROOT_PLACES: usize = 1_000;

fn cached_root_place(place_id: i64) -> Option<i64> {
    ROOT_PLACES.lock().ok()?.get(&place_id).copied()
}

fn remember_root_place(place_id: i64, root_place_id: i64) {
    if let Ok(mut cache) = ROOT_PLACES.lock() {
        if cache.len() >= MAX_CACHED_ROOT_PLACES && !cache.contains_key(&place_id) {
            cache.clear();
        }
        cache.insert(place_id, root_place_id);
        // O raiz é raiz de si mesmo: o próximo Play dele não pergunta nada.
        cache.insert(root_place_id, root_place_id);
    }
}

/// O universo (jogo) de um place. Sem cookie.
pub async fn get_universe_of_place(place_id: i64) -> Result<i64, String> {
    let client = http_client::client();
    let url = format!("{}/universes/v1/places/{}/universe", endpoints::host("apis"), place_id);
    let response = send_with_retry(|| client.get(url.as_str())).await?;
    if !response.status().is_success() {
        return Err(format!("Failed to read the game of place {} (status {})", place_id, response.status().as_u16()));
    }
    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse the game of place {}: {}", place_id, e))?;
    body["universeId"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or_else(|| format!("Place {} has no game", place_id))
}

/// O place de entrada do jogo de `place_id` (ele mesmo, quando já é o raiz).
/// Erro quando não deu para saber: quem chama não pode abrir o place cru, que
/// pode ser um sub-place em que o Roblox não deixa entrar.
pub async fn get_root_place_of(place_id: i64) -> Result<i64, String> {
    if place_id <= 0 {
        return Err(format!("Invalid place {}", place_id));
    }
    if let Some(root) = cached_root_place(place_id) {
        return Ok(root);
    }
    let universe_id = get_universe_of_place(place_id).await?;
    let root = get_universe_summaries(&[universe_id])
        .await?
        .into_iter()
        .find(|game| game.universe_id == universe_id)
        .map(|game| game.root_place_id)
        .filter(|root| *root > 0)
        .ok_or_else(|| format!("Game {} has no root place", universe_id))?;
    remember_root_place(place_id, root);
    Ok(root)
}

#[cfg(test)]
mod root_place_http_tests {
    use super::*;
    use crate::api::endpoints::test_support::{mock_path, mock_server};
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, ResponseTemplate};

    async fn mount_universe_of(place_id: i64, universe_id: i64) {
        Mock::given(method("GET"))
            .and(path(mock_path("apis", &format!("/universes/v1/places/{}/universe", place_id))))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "universeId": universe_id })))
            .mount(mock_server().await)
            .await;
    }

    async fn mount_game(universe_id: i64, root_place_id: i64, name: &str) {
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games")))
            .and(query_param("universeIds", universe_id.to_string()))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "data": [{ "id": universe_id, "rootPlaceId": root_place_id, "name": name }]
            })))
            .mount(mock_server().await)
            .await;
    }

    /// O caso do teste de ponta a ponta: o histórico tinha o sub-place
    /// "Life Sentence (New Player)"; o Play tem de abrir o raiz do jogo.
    #[tokio::test]
    async fn a_teleport_sub_place_resolves_to_the_games_root_place() {
        mount_universe_of(112_593_144_270_962, 4_400_000_001).await;
        mount_game(4_400_000_001, 13_083_893_317, "Life Sentence").await;

        assert_eq!(get_root_place_of(112_593_144_270_962).await, Ok(13_083_893_317));
    }

    #[tokio::test]
    async fn a_root_place_resolves_to_itself() {
        mount_universe_of(79_546_208_627_805, 4_400_000_002).await;
        mount_game(4_400_000_002, 79_546_208_627_805, "99 Nights in the Forest").await;

        assert_eq!(get_root_place_of(79_546_208_627_805).await, Ok(79_546_208_627_805));
    }

    #[tokio::test]
    async fn when_the_api_fails_there_is_no_place_to_open() {
        let server = mock_server().await;
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/universes/v1/places/4400000103/universe")))
            .respond_with(ResponseTemplate::new(500))
            .mount(server)
            .await;

        assert!(get_root_place_of(4_400_000_103).await.is_err());
        // E a falha não fica guardada: o próximo Play pergunta de novo.
        assert_eq!(cached_root_place(4_400_000_103), None);
    }

    #[tokio::test]
    async fn a_place_without_a_game_or_a_game_without_a_root_is_no_place() {
        let server = mock_server().await;
        Mock::given(method("GET"))
            .and(path(mock_path("apis", "/universes/v1/places/4400000104/universe")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "universeId": null })))
            .mount(server)
            .await;
        assert!(get_root_place_of(4_400_000_104).await.is_err());

        mount_universe_of(4_400_000_105, 4_400_000_005).await;
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games")))
            .and(query_param("universeIds", "4400000005"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "data": [] })))
            .mount(server)
            .await;
        assert!(get_root_place_of(4_400_000_105).await.is_err());
    }

    /// A resposta fica guardada: o segundo Play (e o rótulo que já perguntou)
    /// não toca a rede.
    #[tokio::test]
    async fn the_answer_is_cached_for_the_place_and_its_root() {
        let server = mock_server().await;
        let universe = Mock::given(method("GET"))
            .and(path(mock_path("apis", "/universes/v1/places/4400000106/universe")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "universeId": 4_400_000_006_i64 })))
            .expect(1)
            .mount_as_scoped(server)
            .await;
        mount_game(4_400_000_006, 4_400_000_206, "Cached game").await;

        assert_eq!(get_root_place_of(4_400_000_106).await, Ok(4_400_000_206));
        assert_eq!(get_root_place_of(4_400_000_106).await, Ok(4_400_000_206));
        assert_eq!(cached_root_place(4_400_000_206), Some(4_400_000_206));
        drop(universe);
    }
}

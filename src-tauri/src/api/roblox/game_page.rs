// Página do jogo (grátis desde 14/11/2026): a aba Servers da Choose Game
// vira a página do jogo, como clicar num jogo no roblox.com — arte, nome,
// criador, nota, jogadores, visitas, favoritos, descrição, links sociais e game
// passes, com os servidores ao lado (docs/features/game-page.md).
//
// Só leituras, nenhuma derruba sessão: tudo é público e sem cookie, menos os
// links sociais (`social-links/list` responde 401 sem login), que vão com o
// cookie da primeira conta selecionada **sem** refresh de sessão.
//
// Os detalhes do jogo são a única parte obrigatória; nota, imagens, ícone,
// links e passes que falham viram `missing` e a página mostra o resto.

/// Endereço do site do Roblox para os links que a página abre no navegador.
/// Não é API: nunca vai para `endpoints::host`.
const ROBLOX_WEB: &str = "https://www.roblox.com";

/// Quantas imagens do jogo a página pede (o carrossel do roblox.com mostra até 10).
const GAME_PAGE_MEDIA: usize = 10;

/// Quantos game passes a página mostra (uma página da API).
const GAME_PAGE_PASSES: usize = 50;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameCreator {
    pub id: i64,
    pub name: String,
    /// `User` ou `Group`, como a API manda.
    pub kind: String,
    pub verified: bool,
    /// Perfil (usuário) ou página do grupo no roblox.com.
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLink {
    /// `Discord`, `YouTube`, `Twitter`, `Twitch`, `Facebook`, `Guilded`,
    /// `RobloxGroup`... (`type` da API) ou `Group` (o grupo dono do jogo).
    pub kind: String,
    pub title: String,
    pub url: String,
    /// Figura do link quando existe (hoje só o ícone do grupo dono do jogo).
    pub icon_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePass {
    pub id: i64,
    pub name: String,
    /// `None`: fora de venda.
    pub price: Option<i64>,
    pub icon_url: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePage {
    pub place_id: i64,
    pub universe_id: i64,
    pub root_place_id: i64,
    pub name: String,
    pub description: String,
    pub creator: GameCreator,
    pub playing: i64,
    pub visits: i64,
    pub favorites: i64,
    pub max_players: i64,
    pub genre: String,
    pub created: String,
    pub updated: String,
    pub up_votes: Option<i64>,
    pub down_votes: Option<i64>,
    pub icon_url: Option<String>,
    /// Imagens 16:9 do jogo, na ordem do roblox.com.
    pub media: Vec<String>,
    pub links: Vec<GameLink>,
    pub passes: Vec<GamePass>,
    /// A página do jogo no roblox.com.
    pub url: String,
    /// Partes que não vieram: `votes`, `media`, `icon`, `links`, `passes`.
    /// `links` também quando não havia conta para pedir (a API exige login).
    pub missing: Vec<String>,
}

impl GamePage {
    /// Os únicos endereços que `game_page_open_link` aceita abrir para esta
    /// página: o que veio da API (links sociais) e o que o app montou.
    pub fn allows_url(&self, url: &str) -> bool {
        url == self.url
            || url == self.creator.url
            || self.links.iter().any(|link| link.url == url)
            || self.passes.iter().any(|pass| pass.url == url)
    }
}

/// Só `https://` com host vira link clicável: o resto (javascript:, file:,
/// http sem TLS, texto solto) fica de fora.
pub fn safe_link(raw: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    if parsed.scheme() != "https" || parsed.host_str().map_or(true, |h| h.is_empty()) {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    Some(parsed.to_string())
}

fn creator_url(id: i64, kind: &str) -> String {
    if kind.eq_ignore_ascii_case("group") {
        format!("{}/communities/{}", ROBLOX_WEB, id)
    } else {
        format!("{}/users/{}/profile", ROBLOX_WEB, id)
    }
}

/// `games/v1/games?universeIds=N` → os campos da página. `None` quando o
/// universo não veio na resposta.
pub fn parse_game_details(body: &serde_json::Value, universe_id: i64) -> Option<GamePage> {
    let game = body["data"]
        .as_array()?
        .iter()
        .find(|item| item["id"].as_i64() == Some(universe_id))?;
    let text = |key: &str| game[key].as_str().unwrap_or_default().to_string();
    let number = |key: &str| game[key].as_i64().unwrap_or(0).max(0);
    let creator = &game["creator"];
    let creator_id = creator["id"].as_i64().unwrap_or(0);
    let creator_kind = creator["type"].as_str().unwrap_or("User").to_string();
    let root_place_id = game["rootPlaceId"].as_i64().unwrap_or(0);
    Some(GamePage {
        universe_id,
        root_place_id,
        name: text("name"),
        description: text("description"),
        creator: GameCreator {
            id: creator_id,
            name: creator["name"].as_str().unwrap_or_default().to_string(),
            url: if creator_id > 0 { creator_url(creator_id, &creator_kind) } else { String::new() },
            kind: creator_kind,
            verified: creator["hasVerifiedBadge"].as_bool().unwrap_or(false),
        },
        playing: number("playing"),
        visits: number("visits"),
        favorites: number("favoritedCount"),
        max_players: number("maxPlayers"),
        genre: {
            let detailed = text("genre_l1");
            if detailed.is_empty() { text("genre") } else { detailed }
        },
        created: text("created"),
        updated: text("updated"),
        url: if root_place_id > 0 { format!("{}/games/{}", ROBLOX_WEB, root_place_id) } else { String::new() },
        ..GamePage::default()
    })
}

/// `games/v1/games/votes?universeIds=N` → (positivos, negativos).
pub fn parse_votes(body: &serde_json::Value, universe_id: i64) -> Option<(i64, i64)> {
    let entry = body["data"]
        .as_array()?
        .iter()
        .find(|item| item["id"].as_i64() == Some(universe_id))?;
    Some((entry["upVotes"].as_i64()?.max(0), entry["downVotes"].as_i64()?.max(0)))
}

/// `thumbnails/v1/games/multiget/thumbnails` → as imagens prontas, na ordem.
pub fn parse_media(body: &serde_json::Value, universe_id: i64) -> Vec<String> {
    body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["universeId"].as_i64() == Some(universe_id))
        .flat_map(|item| item["thumbnails"].as_array().cloned().unwrap_or_default())
        .filter(|thumb| thumb["state"].as_str() == Some("Completed"))
        .filter_map(|thumb| thumb["imageUrl"].as_str().and_then(safe_link))
        .take(GAME_PAGE_MEDIA)
        .collect()
}

/// `thumbnails/v1/...` em lote (`targetId` → `imageUrl`), só as prontas.
pub fn parse_thumbnail_map(body: &serde_json::Value) -> std::collections::HashMap<i64, String> {
    body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["state"].as_str() == Some("Completed"))
        .filter_map(|item| Some((item["targetId"].as_i64()?, safe_link(item["imageUrl"].as_str()?)?)))
        .collect()
}

/// `games/v1/games/{u}/social-links/list` → links `https` com título.
pub fn parse_social_links(body: &serde_json::Value) -> Vec<GameLink> {
    body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let url = safe_link(item["url"].as_str()?)?;
            let kind = item["type"].as_str().unwrap_or("Link").to_string();
            let title = item["title"].as_str().map(str::trim).filter(|t| !t.is_empty()).unwrap_or(&kind).to_string();
            Some(GameLink { kind, title, url, icon_url: None })
        })
        .collect()
}

/// `apis/game-passes/v1/universes/{u}/game-passes` → passes (sem ícone ainda).
pub fn parse_passes(body: &serde_json::Value) -> Vec<GamePass> {
    body["gamePasses"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let id = item["id"].as_i64().filter(|id| *id > 0)?;
            let name = item["displayName"]
                .as_str()
                .or_else(|| item["name"].as_str())
                .map(str::trim)
                .filter(|n| !n.is_empty())?
                .to_string();
            let for_sale = item["isForSale"].as_bool().unwrap_or(true);
            let price = if for_sale { item["price"].as_i64().filter(|p| *p >= 0) } else { None };
            Some(GamePass { id, name, price, icon_url: None, url: format!("{}/game-pass/{}", ROBLOX_WEB, id) })
        })
        .take(GAME_PAGE_PASSES)
        .collect()
}

async fn get_public_json(url: &str) -> Result<serde_json::Value, String> {
    let client = http_client::client();
    let response = send_with_retry(|| client.get(url)).await?;
    if !response.status().is_success() {
        return Err(format!("status {}", response.status().as_u16()));
    }
    decode_json(response, "Failed to parse").await
}

async fn get_social_links(universe_id: i64, security_token: &str) -> Result<Vec<GameLink>, String> {
    let client = http_client::client();
    let url = format!("{}/v1/games/{}/social-links/list", endpoints::host("games"), universe_id);
    let response = send_with_retry(|| client.get(&url).header(COOKIE, cookie_header(security_token))).await?;
    if !response.status().is_success() {
        return Err(format!("status {}", response.status().as_u16()));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse").await?;
    Ok(parse_social_links(&body))
}

/// `thumbnails/v1/groups/icons`: o ícone do grupo, público e sem cookie.
async fn get_group_icon(group_id: i64) -> Option<String> {
    let body = get_public_json(&format!(
        "{}/v1/groups/icons?groupIds={}&size=150x150&format=Png&isCircular=false",
        endpoints::host("thumbnails"),
        group_id
    ))
    .await
    .ok()?;
    parse_thumbnail_map(&body).remove(&group_id)
}

async fn get_passes(universe_id: i64) -> Result<Vec<GamePass>, String> {
    let body = get_public_json(&format!(
        "{}/game-passes/v1/universes/{}/game-passes?passView=Full&pageSize={}",
        endpoints::host("apis"),
        universe_id,
        GAME_PAGE_PASSES
    ))
    .await?;
    let mut passes = parse_passes(&body);
    if passes.is_empty() {
        return Ok(passes);
    }
    let ids = passes.iter().map(|p| p.id.to_string()).collect::<Vec<_>>().join(",");
    // Sem ícone a lista ainda serve: a falha aqui não derruba os passes.
    if let Ok(icons) = get_public_json(&format!(
        "{}/v1/game-passes?gamePassIds={}&size=150x150&format=Png&isCircular=false",
        endpoints::host("thumbnails"),
        ids
    ))
    .await
    {
        let map = parse_thumbnail_map(&icons);
        for pass in &mut passes {
            pass.icon_url = map.get(&pass.id).cloned();
        }
    }
    Ok(passes)
}

/// A página do jogo de `place_id`. `security_token` é o cookie da conta que
/// pede os links sociais; sem ele os links ficam em `missing`.
pub async fn get_game_page(place_id: i64, security_token: Option<&str>) -> Result<GamePage, String> {
    if place_id <= 0 {
        return Err(format!("Invalid place {}", place_id));
    }
    let universe_id = get_universe_of_place(place_id).await?;
    let games = endpoints::host("games");
    let thumbs = endpoints::host("thumbnails");
    let details_url = format!("{}/v1/games?universeIds={}", games, universe_id);
    let votes_url = format!("{}/v1/games/votes?universeIds={}", games, universe_id);
    let media_url = format!(
        "{}/v1/games/multiget/thumbnails?universeIds={}&countPerUniverse={}&defaults=true&size=768x432&format=Webp&isCircular=false",
        thumbs, universe_id, GAME_PAGE_MEDIA
    );
    let icon_url = format!(
        "{}/v1/games/icons?universeIds={}&size=150x150&format=Png&isCircular=false",
        thumbs, universe_id
    );
    let links = async {
        match security_token {
            Some(token) => get_social_links(universe_id, token).await,
            None => Err("no account".to_string()),
        }
    };

    let (details, votes, media, icon, passes, links) = tokio::join!(
        get_public_json(&details_url),
        get_public_json(&votes_url),
        get_public_json(&media_url),
        get_public_json(&icon_url),
        get_passes(universe_id),
        links,
    );

    let details = details.map_err(|e| format!("Failed to read the game of place {}: {}", place_id, e))?;
    let mut page = parse_game_details(&details, universe_id)
        .ok_or_else(|| format!("Place {} has no game", place_id))?;
    page.place_id = place_id;

    match votes.ok().and_then(|body| parse_votes(&body, universe_id)) {
        Some((up, down)) => {
            page.up_votes = Some(up);
            page.down_votes = Some(down);
        }
        None => page.missing.push("votes".into()),
    }
    match media {
        Ok(body) => page.media = parse_media(&body, universe_id),
        Err(_) => page.missing.push("media".into()),
    }
    match icon.ok().and_then(|body| parse_thumbnail_map(&body).remove(&universe_id)) {
        Some(url) => page.icon_url = Some(url),
        None => page.missing.push("icon".into()),
    }
    match passes {
        Ok(list) => page.passes = list,
        Err(_) => page.missing.push("passes".into()),
    }
    match links {
        Ok(list) => page.links = list,
        Err(_) => page.missing.push("links".into()),
    }
    // O grupo dono do jogo é o primeiro link, como no roblox.com, com o ícone
    // do grupo (sem ele a tela cai no ícone genérico).
    if page.creator.kind.eq_ignore_ascii_case("group") && !page.creator.url.is_empty() {
        let icon_url = get_group_icon(page.creator.id).await;
        page.links.insert(
            0,
            GameLink { kind: "Group".into(), title: page.creator.name.clone(), url: page.creator.url.clone(), icon_url },
        );
    }
    Ok(page)
}

#[cfg(test)]
mod game_page_parse_tests {
    use super::*;
    use serde_json::json;

    fn details(universe: i64) -> serde_json::Value {
        json!({ "data": [{
            "id": universe, "rootPlaceId": 606849621, "name": "Jailbreak",
            "description": "Rob or catch criminals.",
            "creator": { "id": 3059674, "name": "Badimo", "type": "Group", "hasVerifiedBadge": true },
            "playing": 5183, "visits": 8090284028_i64, "maxPlayers": 30, "favoritedCount": 18696007,
            "genre": "Town and City", "genre_l1": "Action",
            "created": "2017-01-06T16:39:11.173Z", "updated": "2026-11-05T17:24:50.635Z"
        }]})
    }

    #[test]
    fn the_details_become_the_page_with_the_group_page_and_the_game_page() {
        let page = parse_game_details(&details(245662005), 245662005).expect("page");
        assert_eq!(page.name, "Jailbreak");
        assert_eq!(page.visits, 8_090_284_028);
        assert_eq!(page.favorites, 18_696_007);
        assert_eq!(page.genre, "Action");
        assert_eq!(page.creator.kind, "Group");
        assert!(page.creator.verified);
        assert_eq!(page.creator.url, "https://www.roblox.com/communities/3059674");
        assert_eq!(page.url, "https://www.roblox.com/games/606849621");
    }

    #[test]
    fn another_universe_in_the_answer_is_no_page() {
        assert_eq!(parse_game_details(&details(1), 2), None);
        assert_eq!(parse_game_details(&json!({}), 2), None);
    }

    #[test]
    fn a_user_creator_links_to_the_profile() {
        let body = json!({ "data": [{ "id": 9, "rootPlaceId": 10, "name": "x", "creator": { "id": 77, "name": "u", "type": "User" } }] });
        assert_eq!(parse_game_details(&body, 9).unwrap().creator.url, "https://www.roblox.com/users/77/profile");
    }

    #[test]
    fn votes_come_from_the_right_universe() {
        let body = json!({ "data": [{ "id": 3, "upVotes": 1, "downVotes": 2 }, { "id": 4, "upVotes": 90, "downVotes": 10 }] });
        assert_eq!(parse_votes(&body, 4), Some((90, 10)));
        assert_eq!(parse_votes(&body, 5), None);
    }

    #[test]
    fn only_finished_https_images_enter_the_carousel() {
        let body = json!({ "data": [{ "universeId": 4, "thumbnails": [
            { "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/a/768/432/Image/Webp/noFilter" },
            { "state": "Pending", "imageUrl": "https://tr.rbxcdn.com/b" },
            { "state": "Completed", "imageUrl": "javascript:alert(1)" },
            { "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/c" }
        ]}]});
        assert_eq!(
            parse_media(&body, 4),
            vec!["https://tr.rbxcdn.com/a/768/432/Image/Webp/noFilter".to_string(), "https://tr.rbxcdn.com/c".to_string()]
        );
    }

    /// O link social vem de quem fez o jogo: só `https` com host vira botão.
    #[test]
    fn social_links_keep_only_https_and_fall_back_to_the_type_as_title() {
        let body = json!({ "data": [
            { "type": "Discord", "title": "  ", "url": "https://discord.gg/abc" },
            { "type": "YouTube", "title": "Trailer", "url": "http://youtube.com/x" },
            { "type": "Twitter", "title": "News", "url": "javascript:alert(1)" },
            { "type": "Guilded", "title": "Hub", "url": "https://user:pw@guilded.gg/x" },
            { "type": "Twitch", "title": "Live", "url": "https://twitch.tv/x&calc" }
        ]});
        let links = parse_social_links(&body);
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].title, "Discord");
        assert_eq!(links[0].url, "https://discord.gg/abc");
        assert_eq!(links[1].kind, "Twitch");
    }

    #[test]
    fn passes_use_the_display_name_and_hide_the_price_when_not_for_sale() {
        let body = json!({ "gamePasses": [
            { "id": 1, "name": "old", "displayName": "Crime Boss", "isForSale": true, "price": 400 },
            { "id": 2, "name": "VIP", "isForSale": false, "price": 99 },
            { "id": 0, "name": "broken" },
            { "id": 3, "name": " " }
        ]});
        let passes = parse_passes(&body);
        assert_eq!(passes.len(), 2);
        assert_eq!(passes[0].name, "Crime Boss");
        assert_eq!(passes[0].price, Some(400));
        assert_eq!(passes[0].url, "https://www.roblox.com/game-pass/1");
        assert_eq!(passes[1].price, None);
    }

    #[test]
    fn a_page_only_opens_its_own_links() {
        let mut page = parse_game_details(&details(5), 5).unwrap();
        page.links = vec![GameLink { kind: "Discord".into(), title: "d".into(), url: "https://discord.gg/abc".into(), icon_url: None }];
        page.passes = parse_passes(&json!({ "gamePasses": [{ "id": 8, "name": "p", "price": 1 }] }));
        assert!(page.allows_url("https://discord.gg/abc"));
        assert!(page.allows_url("https://www.roblox.com/games/606849621"));
        assert!(page.allows_url("https://www.roblox.com/communities/3059674"));
        assert!(page.allows_url("https://www.roblox.com/game-pass/8"));
        assert!(!page.allows_url("https://evil.example/"));
        assert!(!page.allows_url(""));
    }
}

#[cfg(test)]
mod game_page_http_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use serde_json::json;
    use wiremock::matchers::{header, method, path, query_param};
    use wiremock::{Mock, ResponseTemplate};

    async fn mount(sub: &str, route: &str, body: serde_json::Value) {
        Mock::given(method("GET"))
            .and(path(mock_path(sub, route)))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(mock_server().await)
            .await;
    }

    /// Um grupo dono por jogo: o servidor de mentira é compartilhado entre os
    /// testes, e o ícone de grupo montado por um aparecia para o outro.
    fn creator_id(universe: i64) -> i64 {
        universe - 4_510_000_000 + 40
    }

    async fn mount_game(place: i64, universe: i64, creator_type: &str) {
        mount("apis", &format!("/universes/v1/places/{}/universe", place), json!({ "universeId": universe })).await;
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games")))
            .and(query_param("universeIds", universe.to_string()))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{
                "id": universe, "rootPlaceId": place, "name": "Game", "description": "d",
                "creator": { "id": creator_id(universe), "name": "Studio", "type": creator_type }, "playing": 7
            }]})))
            .mount(mock_server().await)
            .await;
    }

    /// O caminho inteiro: detalhes, nota, imagens, ícone, passes com ícone e
    /// links sociais pedidos com o cookie da conta (sem refresh de sessão).
    #[tokio::test]
    async fn the_whole_page_comes_together_with_the_social_links_read_with_the_account_cookie() {
        let (place, universe) = (4_500_000_001_i64, 4_510_000_001_i64);
        mount_game(place, universe, "Group").await;
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games/votes")))
            .and(query_param("universeIds", universe.to_string()))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "id": universe, "upVotes": 9, "downVotes": 1 }] })))
            .mount(mock_server().await)
            .await;
        Mock::given(method("GET"))
            .and(path(mock_path("thumbnails", "/v1/games/multiget/thumbnails")))
            .and(query_param("universeIds", universe.to_string()))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "universeId": universe, "thumbnails": [
                { "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/m1" }
            ]}]})))
            .mount(mock_server().await)
            .await;
        Mock::given(method("GET"))
            .and(path(mock_path("thumbnails", "/v1/games/icons")))
            .and(query_param("universeIds", universe.to_string()))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "targetId": universe, "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/i" }] })))
            .mount(mock_server().await)
            .await;
        mount(
            "apis",
            &format!("/game-passes/v1/universes/{}/game-passes", universe),
            json!({ "gamePasses": [{ "id": 4_520_000_001_i64, "displayName": "VIP", "isForSale": true, "price": 100 }] }),
        )
        .await;
        Mock::given(method("GET"))
            .and(path(mock_path("thumbnails", "/v1/groups/icons")))
            .and(query_param("groupIds", creator_id(universe).to_string()))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "targetId": creator_id(universe), "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/g" }] })))
            .mount(mock_server().await)
            .await;
        Mock::given(method("GET"))
            .and(path(mock_path("thumbnails", "/v1/game-passes")))
            .and(query_param("gamePassIds", "4520000001"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "targetId": 4_520_000_001_i64, "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/p" }] })))
            .mount(mock_server().await)
            .await;
        Mock::given(method("GET"))
            .and(path(mock_path("games", &format!("/v1/games/{}/social-links/list", universe))))
            .and(header("cookie", cookie_of("game-page-cookie").as_str()))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "type": "Discord", "title": "Server", "url": "https://discord.gg/x" }] })))
            .mount(mock_server().await)
            .await;

        let page = get_game_page(place, Some("game-page-cookie")).await.expect("page");
        assert_eq!(page.place_id, place);
        assert_eq!(page.universe_id, universe);
        assert_eq!((page.up_votes, page.down_votes), (Some(9), Some(1)));
        assert_eq!(page.media, vec!["https://tr.rbxcdn.com/m1".to_string()]);
        assert_eq!(page.icon_url.as_deref(), Some("https://tr.rbxcdn.com/i"));
        assert_eq!(page.passes.len(), 1);
        assert_eq!(page.passes[0].icon_url.as_deref(), Some("https://tr.rbxcdn.com/p"));
        // O grupo dono vem primeiro, depois os links do jogo.
        assert_eq!(page.links.iter().map(|l| l.kind.as_str()).collect::<Vec<_>>(), vec!["Group", "Discord"]);
        assert_eq!(page.links[0].icon_url.as_deref(), Some("https://tr.rbxcdn.com/g"));
        assert_eq!(page.links[1].icon_url, None);
        assert!(page.missing.is_empty(), "missing: {:?}", page.missing);
    }

    /// Sem conta não há como pedir os links, e o que falha some sem derrubar a página.
    #[tokio::test]
    async fn optional_parts_that_fail_are_listed_as_missing_and_the_page_still_comes() {
        let (place, universe) = (4_500_000_002_i64, 4_510_000_002_i64);
        mount_game(place, universe, "User").await;
        let page = get_game_page(place, None).await.expect("page");
        assert_eq!(page.name, "Game");
        assert!(page.links.is_empty());
        for part in ["votes", "media", "icon", "passes", "links"] {
            assert!(page.missing.iter().any(|m| m == part), "{part} should be missing: {:?}", page.missing);
        }
    }

    /// Ícone do grupo que falha não derruba o link: a tela usa o ícone genérico.
    #[tokio::test]
    async fn a_group_icon_that_fails_leaves_the_group_link_without_picture() {
        let (place, universe) = (4_500_000_004_i64, 4_510_000_004_i64);
        mount_game(place, universe, "Group").await;
        let page = get_game_page(place, None).await.expect("page");
        assert_eq!(page.links.len(), 1);
        assert_eq!(page.links[0].kind, "Group");
        assert_eq!(page.links[0].icon_url, None);
    }

    #[tokio::test]
    async fn without_the_game_details_there_is_no_page() {
        let (place, universe) = (4_500_000_003_i64, 4_510_000_003_i64);
        mount("apis", &format!("/universes/v1/places/{}/universe", place), json!({ "universeId": universe })).await;
        Mock::given(method("GET"))
            .and(path(mock_path("games", "/v1/games")))
            .and(query_param("universeIds", universe.to_string()))
            .respond_with(ResponseTemplate::new(500))
            .mount(mock_server().await)
            .await;
        assert!(get_game_page(place, None).await.is_err());
        assert!(get_game_page(0, None).await.is_err());
    }
}

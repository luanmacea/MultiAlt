//! Contrato do cache de imagens (`crate::api::batch::ImageCache`, lote B09).
//!
//! Ver `docs/gpl-rewrite/specs/B09-roblox-api.md` §4. Este arquivo **não** é
//! reescrito. Prende pela superfície pública: o lote que junta pedidos, o
//! cache (acerto, falha não guardada, chave por tipo+tamanho, teto), a cadeia
//! place → universe → ícone com o plano B do thumbnail do asset, o
//! `get_game_info` e o formato JSON que a tela lê.
//!
//! Faixas de id só deste arquivo (servidor falso compartilhado):
//! - 9094000..9094900: o mock "eco" do `/thumbnails/v1/batch`. Pelo último
//!   dígito do alvo: `7` = `errorCode` 1, `8` = `imageUrl` vazio, `9` = ausente
//!   da resposta; o resto vem com `https://img.b09/<alvo>/<tipo>/<tamanho>`.
//! - 9094900..9095000: o mesmo caminho responde 500.
//! - 9094100..9094120: universos dos ícones; 9094500..9094510: places
//!   (multiget e fallback do asset); 9094600..9094850: o teste dos lotes de 100.
//! - 9100000..9102001: o teste do teto.

use super::*;
use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
use serde_json::{json, Value};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, Request, ResponseTemplate};

const ECHO_LO: i64 = 9094000;
const ECHO_HI: i64 = 9094900;
const FAIL_LO: i64 = 9094900;
const FAIL_HI: i64 = 9095000;
const CAP_LO: i64 = 9100000;
const CAP_HI: i64 = 9102001;

async fn recorded(pred: impl Fn(&Request) -> bool) -> Vec<Request> {
    mock_server()
        .await
        .received_requests()
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|r| pred(r))
        .collect()
}

fn items(req: &Request) -> Vec<Value> {
    serde_json::from_slice::<Value>(&req.body)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
}

fn targets(req: &Request) -> Vec<i64> {
    items(req).iter().filter_map(|i| i["targetId"].as_i64()).collect()
}

fn batch_in(lo: i64, hi: i64) -> impl Fn(&Request) -> bool + Send + Sync + 'static {
    move |req: &Request| {
        req.url.path() == "/thumbnails/v1/batch" && {
            let t = targets(req);
            !t.is_empty() && t.iter().all(|id| (lo..hi).contains(id))
        }
    }
}

fn url_for(target: i64, kind: &str, size: &str) -> String {
    format!("https://img.b09/{target}/{kind}/{size}")
}

fn echo(req: &Request) -> ResponseTemplate {
    let data: Vec<Value> = items(req)
        .into_iter()
        .filter_map(|i| {
            let t = i["targetId"].as_i64()?;
            let kind = i["type"].as_str().unwrap_or("").to_string();
            let size = i["size"].as_str().unwrap_or("").to_string();
            let code = if (ECHO_LO..ECHO_HI).contains(&t) { t % 10 } else { 0 };
            match code {
                7 => Some(json!({ "requestId": i["requestId"], "targetId": t, "errorCode": 1, "imageUrl": null, "state": "Error" })),
                8 => Some(json!({ "requestId": i["requestId"], "targetId": t, "errorCode": 0, "imageUrl": "", "state": "Pending" })),
                9 => None,
                _ => Some(json!({ "requestId": i["requestId"], "targetId": t, "errorCode": 0, "imageUrl": url_for(t, &kind, &size), "state": "Completed" })),
            }
        })
        .collect();
    ResponseTemplate::new(200).set_body_json(json!({ "data": data }))
}

async fn mount_batch_mocks() {
    let server = mock_server().await;
    Mock::given(method("POST"))
        .and(path(mock_path("thumbnails", "/v1/batch")))
        .and(batch_in(ECHO_LO, ECHO_HI))
        .respond_with(echo)
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("thumbnails", "/v1/batch")))
        .and(batch_in(CAP_LO, CAP_HI))
        .respond_with(echo)
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path(mock_path("thumbnails", "/v1/batch")))
        .and(batch_in(FAIL_LO, FAIL_HI))
        .respond_with(ResponseTemplate::new(500))
        .mount(server)
        .await;
}

async fn posts_in(lo: i64, hi: i64) -> Vec<Request> {
    let matcher = batch_in(lo, hi);
    recorded(move |r| r.method.as_str() == "POST" && matcher(r)).await
}

async fn multiget_calls(place: i64) -> usize {
    recorded(move |r| {
        r.url.path() == "/games/v1/games/multiget-place-details"
            && r.url.query_pairs().any(|(k, v)| k == "placeIds" && v == place.to_string())
    })
    .await
    .len()
}

async fn mount_place(place: i64, body: ResponseTemplate) {
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/multiget-place-details")))
        .and(query_param("placeIds", place.to_string()))
        .respond_with(body)
        .mount(mock_server().await)
        .await;
}

async fn mount_asset_fallback(place: i64, ok: bool) {
    let template = if ok {
        ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "targetId": place, "imageUrl": format!("https://asset.b09/{place}") }] }))
    } else {
        ResponseTemplate::new(500)
    };
    Mock::given(method("GET"))
        .and(path(mock_path("thumbnails", "/v1/assets")))
        .and(query_param("assetIds", place.to_string()))
        .and(query_param("returnPolicy", "PlaceHolder"))
        .and(query_param("size", "150x150"))
        .and(query_param("format", "Png"))
        .and(query_param("isCircular", "false"))
        .respond_with(template)
        .mount(mock_server().await)
        .await;
}

// ------------------------------------------------------------ the batcher

#[tokio::test]
async fn concurrent_requests_share_one_batch_and_duplicates_share_one_item() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    let (a, b, a_again) = tokio::join!(
        cache.get_image(9094001, "AvatarHeadShot", "150x150", "png"),
        cache.get_image(9094002, "AvatarHeadShot", "150x150", "png"),
        cache.get_image(9094001, "AvatarHeadShot", "150x150", "png"),
    );
    assert_eq!(a.as_deref(), Some(url_for(9094001, "AvatarHeadShot", "150x150").as_str()));
    assert_eq!(b.as_deref(), Some(url_for(9094002, "AvatarHeadShot", "150x150").as_str()));
    assert_eq!(a_again, a);

    let posts = posts_in(9094001, 9094003).await;
    assert_eq!(posts.len(), 1, "requests that arrive together go out in one POST");
    let mut sent = targets(&posts[0]);
    sent.sort();
    assert_eq!(sent, vec![9094001, 9094002]);
    for item in items(&posts[0]) {
        assert_eq!(item["type"], "AvatarHeadShot");
        assert_eq!(item["size"], "150x150");
        assert_eq!(item["format"], "png");
        assert!(item["requestId"].as_str().is_some_and(|s| !s.is_empty()));
    }
    assert!(!posts[0].headers.contains_key("cookie"), "thumbnails are a public read");
}

#[tokio::test]
async fn a_hit_is_served_from_memory_and_keyed_by_type_and_size() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    let first = cache.get_image(9094010, "AvatarHeadShot", "48x48", "png").await;
    let again = cache.get_image(9094010, "AvatarHeadShot", "48x48", "png").await;
    assert_eq!(first, again);
    assert_eq!(posts_in(9094010, 9094011).await.len(), 1, "the second call is a cache hit");

    assert_eq!(cache.get_cached_url(9094010, "AvatarHeadShot", "48x48").await, first);
    assert_eq!(cache.get_cached_url(9094010, "AvatarHeadShot", "150x150").await, None);
    assert_eq!(cache.get_cached_url(9094010, "Avatar", "48x48").await, None);
    // `get_cached_url` only reads: it never asks the network.
    assert_eq!(cache.get_cached_url(9094011, "AvatarHeadShot", "48x48").await, None);
    assert!(posts_in(9094011, 9094012).await.is_empty());
}

#[tokio::test]
async fn the_format_goes_out_as_given() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    cache.get_image(9094020, "Asset", "420x420", "webp").await;
    let posts = posts_in(9094020, 9094021).await;
    assert_eq!(items(&posts[0])[0]["format"], "webp");
}

#[tokio::test]
async fn an_image_that_did_not_come_is_none_and_is_asked_again_later() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    // 9094037: errorCode 1. 9094038: empty url. 9094039: missing from the answer.
    for target in [9094037, 9094038, 9094039] {
        assert_eq!(cache.get_image(target, "AvatarHeadShot", "150x150", "png").await, None, "target {target}");
        assert_eq!(cache.get_cached_url(target, "AvatarHeadShot", "150x150").await, None);
        assert_eq!(cache.get_image(target, "AvatarHeadShot", "150x150", "png").await, None);
        assert_eq!(posts_in(target, target + 1).await.len(), 2, "a failure is not cached (target {target})");
    }
}

#[tokio::test]
async fn a_failed_batch_answers_none_to_everyone_and_caches_nothing() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    let got = cache
        .get_images_batch(vec![
            (9094901, "AvatarHeadShot".into(), "150x150".into(), "png".into()),
            (9094902, "AvatarHeadShot".into(), "150x150".into(), "png".into()),
        ])
        .await;
    assert_eq!(got, vec![(9094901, None), (9094902, None)]);
    assert_eq!(cache.get_image(9094901, "AvatarHeadShot", "150x150", "png").await, None);
    assert_eq!(posts_in(9094901, 9094903).await.len(), 2);
}

#[tokio::test]
async fn a_batch_answers_in_request_order_with_duplicates_and_cache_hits() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    let warm = cache.get_image(9094041, "AvatarHeadShot", "150x150", "png").await;
    assert!(warm.is_some());

    let req = |id: i64| (id, "AvatarHeadShot".to_string(), "150x150".to_string(), "png".to_string());
    let got = cache.get_images_batch(vec![req(9094042), req(9094041), req(9094042), req(9094047)]).await;
    let url42 = Some(url_for(9094042, "AvatarHeadShot", "150x150"));
    assert_eq!(got, vec![(9094042, url42.clone()), (9094041, warm), (9094042, url42), (9094047, None)]);

    let posts = posts_in(9094042, 9094048).await;
    assert_eq!(posts.len(), 1);
    let mut sent = targets(&posts[0]);
    sent.sort();
    assert_eq!(sent, vec![9094042, 9094047], "the cached one is not asked again, the duplicate goes once");
}

#[tokio::test]
async fn more_than_one_hundred_images_are_split_in_posts_of_at_most_one_hundred() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    let requests: Vec<(i64, String, String, String)> = (9094600..9094850)
        .map(|id| (id, "Avatar".to_string(), "100x100".to_string(), "png".to_string()))
        .collect();
    let got = cache.get_images_batch(requests).await;
    assert_eq!(got.len(), 250);

    let mut sizes: Vec<usize> = posts_in(9094600, 9094850).await.iter().map(|r| items(r).len()).collect();
    sizes.sort();
    assert_eq!(sizes, vec![50, 100, 100]);
}

#[tokio::test]
async fn invalidating_a_type_forgets_every_size_of_those_targets_only() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    for (id, kind, size) in [
        (9094060, "AvatarHeadShot", "48x48"),
        (9094060, "AvatarHeadShot", "150x150"),
        (9094060, "Avatar", "150x150"),
        (9094061, "AvatarHeadShot", "48x48"),
    ] {
        assert!(cache.get_image(id, kind, size, "png").await.is_some());
    }

    cache.invalidate_targets("AvatarHeadShot", &[9094060]).await;

    assert_eq!(cache.get_cached_url(9094060, "AvatarHeadShot", "48x48").await, None);
    assert_eq!(cache.get_cached_url(9094060, "AvatarHeadShot", "150x150").await, None);
    assert!(cache.get_cached_url(9094060, "Avatar", "150x150").await.is_some());
    assert!(cache.get_cached_url(9094061, "AvatarHeadShot", "48x48").await.is_some());
}

#[tokio::test]
async fn the_cache_holds_two_thousand_images_and_drops_the_oldest_first() {
    mount_batch_mocks().await;
    let cache = ImageCache::new();
    let oldest = cache.get_image(CAP_LO, "AvatarHeadShot", "48x48", "png").await;
    assert!(oldest.is_some());

    let requests: Vec<(i64, String, String, String)> = (CAP_LO + 1..CAP_LO + 2001)
        .map(|id| (id, "AvatarHeadShot".to_string(), "48x48".to_string(), "png".to_string()))
        .collect();
    let got = cache.get_images_batch(requests).await;
    assert!(got.iter().all(|(_, url)| url.is_some()));

    assert_eq!(cache.get_cached_url(CAP_LO, "AvatarHeadShot", "48x48").await, None, "the oldest entry is dropped");
    assert!(cache.get_cached_url(CAP_LO + 1, "AvatarHeadShot", "48x48").await.is_some());
    assert!(cache.get_cached_url(CAP_LO + 2000, "AvatarHeadShot", "48x48").await.is_some());
}

#[test]
fn a_cached_thumbnail_serializes_with_the_keys_the_ui_reads() {
    let t = CachedThumbnail { target_id: 9, image_url: Some("u".into()), thumbnail_type: "AvatarHeadShot".into() };
    assert_eq!(
        serde_json::to_value(&t).unwrap(),
        json!({ "targetId": 9, "imageUrl": "u", "thumbnailType": "AvatarHeadShot" })
    );
}

// ------------------------------------------------------------ game icons

#[tokio::test]
async fn a_game_icon_goes_place_to_universe_to_icon_and_is_cached_under_the_place() {
    mount_batch_mocks().await;
    Mock::given(method("GET"))
        .and(path(mock_path("games", "/v1/games/multiget-place-details")))
        .and(query_param("placeIds", "9094501"))
        .and(wiremock::matchers::header("cookie", cookie_of("b09-icon").as_str()))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!([{ "placeId": 9094501, "universeId": 9094101, "name": "Icon Game" }])),
        )
        .mount(mock_server().await)
        .await;

    let cache = ImageCache::new();
    let icon = cache.get_game_icon(9094501, Some("b09-icon")).await;
    assert_eq!(icon.as_deref(), Some(url_for(9094101, "GameIcon", "512x512").as_str()));

    let posts = posts_in(9094101, 9094102).await;
    assert_eq!(posts.len(), 1);
    assert_eq!(items(&posts[0])[0]["type"], "GameIcon");
    assert_eq!(items(&posts[0])[0]["size"], "512x512");
    assert_eq!(items(&posts[0])[0]["format"], "png");

    assert_eq!(cache.get_game_icon(9094501, Some("b09-icon")).await, icon);
    assert_eq!(multiget_calls(9094501).await, 1);
    assert_eq!(posts_in(9094101, 9094102).await.len(), 1);
    assert_eq!(cache.get_cached_url(9094501, "GameIcon", "512x512").await, icon);
}

#[tokio::test]
async fn without_a_universe_the_icon_falls_back_to_the_place_asset_thumbnail() {
    mount_batch_mocks().await;
    mount_place(9094502, ResponseTemplate::new(500)).await;
    mount_place(9094503, ResponseTemplate::new(200).set_body_json(json!([]))).await;
    mount_place(9094509, ResponseTemplate::new(200).set_body_json(json!([{ "placeId": 9094509, "name": "N" }]))).await;
    for place in [9094502, 9094503, 9094509] {
        mount_asset_fallback(place, true).await;
    }

    let cache = ImageCache::new();
    for place in [9094502, 9094503, 9094509] {
        let expected = format!("https://asset.b09/{place}");
        assert_eq!(cache.get_game_icon(place, None).await.as_deref(), Some(expected.as_str()), "place {place}");
        // Cached: no second lookup.
        assert_eq!(cache.get_game_icon(place, None).await.as_deref(), Some(expected.as_str()));
        assert_eq!(multiget_calls(place).await, 1, "place {place}");
    }
}

#[tokio::test]
async fn an_icon_that_could_not_be_found_is_none_and_asked_again() {
    mount_place(9094504, ResponseTemplate::new(500)).await;
    mount_asset_fallback(9094504, false).await;
    let cache = ImageCache::new();
    assert_eq!(cache.get_game_icon(9094504, None).await, None);
    assert_eq!(cache.get_game_icon(9094504, None).await, None);
    assert_eq!(multiget_calls(9094504).await, 2);
}

#[tokio::test]
async fn game_info_brings_name_universe_and_icon_from_a_single_lookup() {
    mount_batch_mocks().await;
    mount_place(
        9094505,
        ResponseTemplate::new(200).set_body_json(json!([{ "placeId": 9094505, "universeId": 9094105, "name": "  B09 Game  " }])),
    )
    .await;
    let cache = ImageCache::new();

    let info = cache.get_game_info(9094505, None).await;
    assert_eq!(info.place_id, 9094505);
    assert_eq!(info.universe_id, Some(9094105));
    assert_eq!(info.name.as_deref(), Some("B09 Game"));
    assert_eq!(info.icon_url.as_deref(), Some(url_for(9094105, "GameIcon", "512x512").as_str()));
    assert_eq!(multiget_calls(9094505).await, 1, "the icon reuses the universe of the same lookup");

    assert_eq!(
        serde_json::to_value(&info).unwrap(),
        json!({ "placeId": 9094505, "universeId": 9094105, "name": "B09 Game", "iconUrl": url_for(9094105, "GameIcon", "512x512") })
    );

    let again = cache.get_game_info(9094505, None).await;
    assert_eq!(again.name.as_deref(), Some("B09 Game"));
    assert_eq!(multiget_calls(9094505).await, 1);
}

#[tokio::test]
async fn a_blank_name_is_none_and_is_not_asked_again() {
    mount_batch_mocks().await;
    mount_place(
        9094506,
        ResponseTemplate::new(200).set_body_json(json!([{ "placeId": 9094506, "universeId": 9094106, "name": "   " }])),
    )
    .await;
    let cache = ImageCache::new();
    let info = cache.get_game_info(9094506, None).await;
    assert_eq!(info.name, None);
    assert_eq!(info.universe_id, Some(9094106));
    let again = cache.get_game_info(9094506, None).await;
    assert_eq!(again.name, None);
    assert_eq!(multiget_calls(9094506).await, 1);
}

#[tokio::test]
async fn game_info_never_fails() {
    mount_place(9094507, ResponseTemplate::new(500)).await;
    mount_asset_fallback(9094507, false).await;
    let info = ImageCache::new().get_game_info(9094507, None).await;
    assert_eq!(
        serde_json::to_value(&info).unwrap(),
        json!({ "placeId": 9094507, "universeId": null, "name": null, "iconUrl": null })
    );
}

#[tokio::test]
async fn clearing_the_cache_forgets_images_and_universes() {
    mount_batch_mocks().await;
    mount_place(
        9094508,
        ResponseTemplate::new(200).set_body_json(json!([{ "placeId": 9094508, "universeId": 9094112, "name": "C" }])),
    )
    .await;
    let cache = ImageCache::new();
    let icon = cache.get_game_icon(9094508, None).await;
    assert!(icon.is_some());

    cache.clear_cache().await;
    assert_eq!(cache.get_cached_url(9094508, "GameIcon", "512x512").await, None);
    assert_eq!(cache.get_cached_url(9094112, "GameIcon", "512x512").await, None);

    assert_eq!(cache.get_game_icon(9094508, None).await, icon);
    assert_eq!(multiget_calls(9094508).await, 2, "the place -> universe map was cleared too");
    assert_eq!(posts_in(9094112, 9094113).await.len(), 2);
}

// Image cache commands (thumbnails, avatar faces, game icons).
// Included by lib.rs: `ImageCache`, `AccountStore`, `get_cookie` and `api` come
// from its scope.

/// Cookie of a saved account for the optional authenticated lookups. A missing
/// account simply means "ask without a cookie"; never refreshes the session.
fn image_lookup_token(accounts: &AccountStore, user_id: Option<i64>) -> Option<String> {
    user_id.and_then(|id| get_cookie(accounts, id).ok())
}

#[tauri::command]
async fn batched_get_image(
    image_cache: tauri::State<'_, ImageCache>,
    target_id: i64,
    thumbnail_type: String,
    size: String,
    format: String,
) -> Result<Option<String>, String> {
    Ok(image_cache.get_image(target_id, &thumbnail_type, &size, &format).await)
}

#[tauri::command]
async fn batched_get_avatar_headshots(
    image_cache: tauri::State<'_, ImageCache>,
    user_ids: Vec<i64>,
    size: String,
) -> Result<Vec<api::batch::CachedThumbnail>, String> {
    const HEADSHOT: &str = "AvatarHeadShot";
    let wanted = user_ids
        .iter()
        .map(|&id| (id, HEADSHOT.to_string(), size.clone(), "png".to_string()))
        .collect();
    let answers = image_cache.get_images_batch(wanted).await;
    Ok(answers
        .into_iter()
        .map(|(target_id, image_url)| api::batch::CachedThumbnail {
            target_id,
            image_url,
            thumbnail_type: HEADSHOT.to_string(),
        })
        .collect())
}

#[tauri::command]
async fn batched_get_game_icon(
    image_cache: tauri::State<'_, ImageCache>,
    accounts: tauri::State<'_, AccountStore>,
    place_id: i64,
    user_id: Option<i64>,
) -> Result<Option<String>, String> {
    let token = image_lookup_token(&accounts, user_id);
    Ok(image_cache.get_game_icon(place_id, token.as_deref()).await)
}

#[tauri::command]
async fn batched_get_game_info(
    image_cache: tauri::State<'_, ImageCache>,
    accounts: tauri::State<'_, AccountStore>,
    place_id: i64,
    user_id: Option<i64>,
) -> Result<api::batch::GameInfo, String> {
    let token = image_lookup_token(&accounts, user_id);
    Ok(image_cache.get_game_info(place_id, token.as_deref()).await)
}

#[tauri::command]
async fn get_cached_thumbnail(
    image_cache: tauri::State<'_, ImageCache>,
    target_id: i64,
    thumbnail_type: String,
    size: String,
) -> Result<Option<String>, String> {
    Ok(image_cache.get_cached_url(target_id, &thumbnail_type, &size).await)
}

#[tauri::command]
async fn clear_image_cache(image_cache: tauri::State<'_, ImageCache>) -> Result<(), String> {
    image_cache.clear_cache().await;
    Ok(())
}

/// Called after an avatar change so the old face is not served from memory.
#[tauri::command]
async fn invalidate_avatar_headshots(
    image_cache: tauri::State<'_, ImageCache>,
    user_ids: Vec<i64>,
) -> Result<(), String> {
    image_cache.invalidate_targets("AvatarHeadShot", &user_ids).await;
    Ok(())
}

#[cfg(test)]
mod image_lookup_token_tests {
    use super::*;

    #[test]
    fn no_user_or_an_unknown_user_means_no_cookie() {
        let path = std::env::temp_dir().join(format!("b09-image-token-{}.json", std::process::id()));
        let store = AccountStore::new(path.clone());
        store
            .add(data::accounts::Account::new("b09rw-token".into(), "imgtok".into(), 9_119_778))
            .unwrap();
        assert_eq!(image_lookup_token(&store, None), None);
        assert_eq!(image_lookup_token(&store, Some(9_119_777)), None);
        assert_eq!(image_lookup_token(&store, Some(9_119_778)).as_deref(), Some("b09rw-token"));
        let _ = std::fs::remove_file(path);
    }
}

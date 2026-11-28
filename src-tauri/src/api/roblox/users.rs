// Users: lookup by name or id, the profile card, Robux, friends requests,
// blocking and the privacy switches. None of these reads refreshes the session
// (the refresh logs the account out everywhere); that decision lives in
// `commands/account_api.rs`.

/// A user found by name (or by id, through `lookup_user_names`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserLookupResult {
    pub id: i64,
    pub name: String,
    #[serde(rename = "displayName", default)]
    pub display_name: String,
}

/// `users/v1/users/{id}`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserInfo {
    pub id: i64,
    pub name: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub created: String,
    #[serde(rename = "isBanned", default)]
    pub is_banned: bool,
    #[serde(rename = "hasVerifiedBadge", default)]
    pub has_verified_badge: bool,
}

/// What the profile hover card shows. Each part is `None` when its endpoint
/// did not answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserProfileCard {
    #[serde(rename = "userId")]
    pub user_id: i64,
    pub created: Option<String>,
    pub friends: Option<i64>,
    pub followers: Option<i64>,
    pub following: Option<i64>,
}

/// One entry of the account's block list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockedUser {
    #[serde(rename = "userId")]
    pub user_id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "displayName", default)]
    pub display_name: String,
}

/// How many ids `users/v1/users` takes per request.
const USER_LOOKUP_CHUNK: usize = 100;

pub async fn get_user_id(security_token: Option<&str>, username: &str) -> Result<UserLookupResult, String> {
    let request = http_client::client()
        .post(format!("{}/v1/usernames/users", endpoints::host("users")))
        .maybe_account(security_token)
        .json(&serde_json::json!({ "usernames": [username] }));
    let response = send_once(request).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to look up user", &response));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse response").await?;
    let first = body["data"]
        .as_array()
        .and_then(|list| list.first())
        .ok_or_else(|| format!("User '{username}' not found"))?;
    UserLookupResult::deserialize(first).map_err(|e| format!("Failed to parse user data: {e}"))
}

pub async fn get_user_info(security_token: Option<&str>, user_id: i64) -> Result<UserInfo, String> {
    let request = http_client::client()
        .get(format!("{}/v1/users/{}", endpoints::host("users"), user_id))
        .maybe_account(security_token);
    let response = send_once(request).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get user info", &response));
    }
    decode_json(response, "Failed to parse user info").await
}

/// `created` of a public profile, `None` when missing, empty or unreachable.
async fn public_profile_created(client: &reqwest::Client, user_id: i64) -> Option<String> {
    let response = client
        .get(format!("{}/v1/users/{}", endpoints::host("users"), user_id))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body: serde_json::Value = response.json().await.ok()?;
    body["created"].as_str().filter(|c| !c.is_empty()).map(str::to_string)
}

/// One public `friends/v1/users/{id}/<kind>/count`.
async fn public_social_count(client: &reqwest::Client, user_id: i64, kind: &str) -> Option<i64> {
    let response = client
        .get(format!("{}/v1/users/{}/{}/count", endpoints::host("friends"), user_id, kind))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body: serde_json::Value = response.json().await.ok()?;
    body["count"].as_i64()
}

/// The profile card: four public reads at once, no cookie. Only an error when
/// none of them answered.
pub async fn get_user_profile_card(user_id: i64) -> Result<UserProfileCard, String> {
    let client = http_client::client();
    let (created, friends, followers, following) = tokio::join!(
        public_profile_created(&client, user_id),
        public_social_count(&client, user_id, "friends"),
        public_social_count(&client, user_id, "followers"),
        public_social_count(&client, user_id, "followings"),
    );
    if created.is_none() && friends.is_none() && followers.is_none() && following.is_none() {
        return Err(format!("Could not load the profile of user {user_id}"));
    }
    Ok(UserProfileCard { user_id, created, friends, followers, following })
}

/// Robux balance. The economy endpoint first; when it refuses (or does not
/// answer), the older mobile endpoint, whose failure is the one reported.
pub async fn get_robux(security_token: &str) -> Result<i64, String> {
    let primary = http_client::client()
        .get(format!("{}/v1/user/currency", endpoints::host("economy")))
        .with_account(security_token)
        .send_noting()
        .await;
    if let Ok(response) = primary {
        if response.status().is_success() {
            let body: serde_json::Value = decode_json(response, "Failed to parse response").await?;
            return Ok(body["robux"].as_i64().unwrap_or(0));
        }
    }

    let fallback = no_redirect_client()
        .get(format!("{}/mobileapi/userinfo", endpoints::host("www")))
        .with_account(security_token)
        .accept_json();
    let response = send_once(fallback).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let excerpt = body_excerpt(response, 200).await;
        return Err(format!("Failed to get robux (status {status}) {excerpt}"));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse response").await?;
    Ok(body["RobuxBalance"].as_i64().unwrap_or(0))
}

#[allow(dead_code)]
pub async fn get_email_info(security_token: &str) -> Result<serde_json::Value, String> {
    let request = http_client::client()
        .get(format!("{}/v1/email", endpoints::host("accountsettings")))
        .with_account(security_token);
    let response = send_once(request).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get email info", &response));
    }
    decode_json(response, "Failed to parse response").await
}

pub async fn send_friend_request(security_token: &str, target_user_id: i64) -> Result<(), String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    send_friend_request_with_csrf(security_token, &csrf, target_user_id).await
}

/// Friend request with a CSRF token the caller already has (the batch sends
/// many and fetches the token once).
pub async fn send_friend_request_with_csrf(security_token: &str, csrf: &str, target_user_id: i64) -> Result<(), String> {
    let request = http_client::client()
        .post(format!("{}/v1/users/{}/request-friendship", endpoints::host("friends"), target_user_id))
        .with_account(security_token)
        .header(reqwest::header::CONTENT_TYPE, "application/json");
    let response = crate::api::auth::send_with_csrf_retry(request, csrf).await?;
    if response.status().is_success() {
        return Ok(());
    }
    let status = response.status().as_u16();
    let body = body_text(response).await;
    Err(format!("Failed to send friend request (status {status}): {body}"))
}

/// Ids of the friends of `user_id`, read as the account.
#[cfg(test)]
pub async fn get_friend_ids(security_token: &str, user_id: i64) -> Result<Vec<i64>, String> {
    let request = http_client::client()
        .get(format!("{}/v1/users/{}/friends", endpoints::host("friends"), user_id))
        .with_account(security_token);
    let response = send_once(request).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get friends", &response));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse response").await?;
    Ok(body["data"]
        .as_array()
        .map(|list| list.iter().filter_map(|f| f["id"].as_i64()).collect())
        .unwrap_or_default())
}

/// POST `user-blocking-api/v1/users/{target}/<action>` with a fresh CSRF.
async fn blocking_action(security_token: &str, target_user_id: i64, action: &str, failure: &str) -> Result<(), String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    let request = http_client::client()
        .post(format!(
            "{}/user-blocking-api/v1/users/{}/{}",
            endpoints::host("apis"),
            target_user_id,
            action
        ))
        .with_account(security_token);
    let response = crate::api::auth::send_with_csrf_retry(request, &csrf).await?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(status_failure(failure, &response))
    }
}

pub async fn block_user(security_token: &str, target_user_id: i64) -> Result<(), String> {
    blocking_action(security_token, target_user_id, "block-user", "Failed to block user").await
}

pub async fn unblock_user(security_token: &str, target_user_id: i64) -> Result<(), String> {
    blocking_action(security_token, target_user_id, "unblock-user", "Failed to unblock user").await
}

/// Reads one block-list entry; `None` when it has no integer `userId`.
fn blocked_entry(value: &serde_json::Value) -> Option<BlockedUser> {
    let text = |key: &str| value[key].as_str().unwrap_or_default().to_string();
    Some(BlockedUser {
        user_id: value["userId"].as_i64()?,
        name: text("name"),
        display_name: text("displayName"),
    })
}

pub async fn get_blocked_users(security_token: &str) -> Result<Vec<BlockedUser>, String> {
    let request = http_client::client()
        .get(format!("{}/user-blocking-api/v1/users/get-blocked-users", endpoints::host("apis")))
        .with_account(security_token);
    let response = send_once(request).await?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let excerpt = body_excerpt(response, 200).await;
        return Err(format!("Failed to get blocked users (status {status}) {excerpt}"));
    }
    let body: serde_json::Value = decode_json(response, "Failed to parse response").await?;
    let mut users: Vec<BlockedUser> = body["blockedUsers"]
        .as_array()
        .map(|list| list.iter().filter_map(blocked_entry).collect())
        .unwrap_or_default();

    // Some answers carry only ids: the names come from the users API.
    let nameless = !users.is_empty() && users.iter().all(|u| u.name.is_empty() && u.display_name.is_empty());
    if nameless {
        let ids: Vec<i64> = users.iter().map(|u| u.user_id).collect();
        if let Ok(found) = lookup_user_names(&ids).await {
            for user in users.iter_mut() {
                if let Some(info) = found.iter().find(|f| f.id == user.user_id) {
                    user.name = info.name.clone();
                    user.display_name = info.display_name.clone();
                }
            }
        }
    }
    Ok(users)
}

/// Names of many users, 100 ids per request, no cookie. A refused chunk is
/// skipped; only a transport error fails the whole lookup.
async fn lookup_user_names(user_ids: &[i64]) -> Result<Vec<UserLookupResult>, String> {
    let client = http_client::client();
    let url = format!("{}/v1/users", endpoints::host("users"));
    let mut found = Vec::new();
    for chunk in user_ids.chunks(USER_LOOKUP_CHUNK) {
        let response = send_once(client.post(&url).json(&serde_json::json!({ "userIds": chunk }))).await?;
        if !response.status().is_success() {
            continue;
        }
        let Ok(body) = response.json::<serde_json::Value>().await else {
            continue;
        };
        found.extend(decodable_items::<UserLookupResult>(body.get("data")));
    }
    Ok(found)
}

/// Unblocks everyone on the list; the count is how many unblocks worked.
pub async fn unblock_all_users(security_token: &str) -> Result<i32, String> {
    let blocked = get_blocked_users(security_token).await?;
    let mut done = 0;
    for user in blocked {
        if unblock_user(security_token, user.user_id).await.is_ok() {
            done += 1;
        }
    }
    Ok(done)
}

/// The legacy "who can follow me" form of the website.
pub async fn set_follow_privacy(security_token: &str, privacy: &str) -> Result<(), String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    let www = endpoints::host("www");
    let request = http_client::client()
        .post(format!("{www}/account/settings/follow-me-privacy"))
        .with_account(security_token)
        .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(reqwest::header::REFERER, format!("{www}/my/account"))
        .body(format!("FollowMePrivacy={privacy}"));
    let response = crate::api::auth::send_with_csrf_retry(request, &csrf).await?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(status_failure("Failed to set follow privacy", &response))
    }
}

/// Who may invite the account to private servers. Without the field, the body
/// itself comes back as text.
pub async fn get_private_server_invite_privacy(security_token: &str) -> Result<String, String> {
    let request = http_client::client()
        .get(format!("{}/v1/privacy", endpoints::host("accountsettings")))
        .with_account(security_token);
    let response = send_once(request).await?;
    if !response.status().is_success() {
        return Err(status_failure("Failed to get privacy settings", &response));
    }
    let text = body_text(response).await;
    let field = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v["privateServerInvitePrivacy"].as_str().map(str::to_string));
    Ok(field.unwrap_or(text))
}

pub async fn set_private_server_invite_privacy(security_token: &str, privacy: &str) -> Result<(), String> {
    let csrf = crate::api::auth::get_csrf_token(security_token).await?;
    let request = http_client::client()
        .patch(format!("{}/v1/privacy", endpoints::host("accountsettings")))
        .with_account(security_token)
        .json(&serde_json::json!({ "privateServerInvitePrivacy": privacy }));
    let response = crate::api::auth::send_with_csrf_retry(request, &csrf).await?;
    if response.status().is_success() {
        return Ok(());
    }
    Err(format!("Failed to set privacy: {}", body_excerpt(response, 200).await))
}

//! Routes that talk to Roblox with an account's cookie without opening a
//! client: import a cookie, get a CSRF token, reserve a server.
//!
//! None of them refreshes the session (that would log the account out of the
//! sessions it has open).

use super::gate::check_password;
use super::reply::{Answer, Outcome};
use super::request::{Ctx, COOKIE, JOB_ID, PLACE_ID};
use crate::data::accounts::Account;

pub(super) async fn import_cookie(ctx: Ctx) -> Outcome {
    check_password(&ctx)?;
    let cookie = ctx.required(COOKIE, "Cookie")?;
    // Roblox says whose cookie it is; the account is filed under that user id.
    let owner = crate::api::auth::validate_cookie(&cookie)
        .await
        .map_err(|e| Answer::bad_request(format!("Invalid cookie: {e}")))?;
    let username = owner.name.clone();
    ctx.state
        .accounts
        .add(Account::new(cookie, owner.name, owner.user_id))
        .map_err(|e| Answer::server_error(format!("Failed to save: {e}")))?;
    Ok(Answer::ok(format!("Imported {username}")))
}

pub(super) async fn get_csrf_token(ctx: Ctx) -> Outcome {
    check_password(&ctx)?;
    let name = ctx.account_name()?;
    let account = ctx.find_account(&name)?;
    crate::api::auth::get_csrf_token(&account.security_token)
        .await
        .map(Answer::ok)
        .map_err(Answer::bad_request)
}

pub(super) async fn set_server(ctx: Ctx) -> Outcome {
    check_password(&ctx)?;
    let name = ctx.account_name()?;
    let place_id = ctx.required_number(PLACE_ID, "PlaceId")?;
    let job_id = ctx.required(JOB_ID, "JobId")?;
    let account = ctx.find_account(&name)?;
    crate::api::roblox::join_game_instance(&account.security_token, place_id, &job_id, false)
        .await
        .map_err(Answer::bad_request)?;
    Ok(Answer::ok("Server set successfully"))
}

pub(super) async fn set_recommended_server(ctx: Ctx) -> Outcome {
    check_password(&ctx)?;
    let name = ctx.account_name()?;
    let place_id = ctx.required_number(PLACE_ID, "PlaceId")?;
    let account = ctx.find_account(&name)?;
    let token = account.security_token.as_str();
    let servers = crate::api::roblox::get_servers(place_id, "Public", None, Some(token))
        .await
        .map_err(|e| Answer::bad_request(format!("Failed to get servers: {e}")))?;
    if servers.data.is_empty() {
        return Err(Answer::bad_request("No servers available"));
    }
    // From the end of the list to the start: the first that takes the account wins.
    for server in servers.data.iter().rev() {
        if crate::api::roblox::join_game_instance(token, place_id, &server.id, false)
            .await
            .is_ok()
        {
            return Ok(Answer::ok("Recommended server set successfully"));
        }
    }
    Err(Answer::bad_request("Failed to join any available server"))
}

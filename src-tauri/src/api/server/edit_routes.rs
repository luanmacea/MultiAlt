//! Routes that change an account: what the app stores (alias, description,
//! custom fields) and, on Roblox, the avatar and the block list. All of them
//! sit behind `AllowAccountEditing` except reading the block list.
//!
//! The password is checked before the switch here (the read routes do the
//! opposite); scripts see the difference in the 401 message.
//!
//! Editing never touches the cookie, the saved password or its history:
//! `Ctx::save_account` takes them from the store at the moment of the write.

use super::gate::check_password;
use super::reply::{Answer, Outcome};
use super::request::{Ctx, FIELD, USER_ID, VALUE};
use crate::data::accounts::Account;
use serde_json::Value;

/// Password, switch and `Account`, in that order; then the stored account.
fn editable_account(ctx: &Ctx) -> Result<Account, Answer> {
    check_password(ctx)?;
    ctx.require_switch("AllowAccountEditing")?;
    let name = ctx.account_name()?;
    ctx.find_account(&name)
}

/// Like `editable_account`, but with a check between `Account` and the lookup.
fn editable_account_after(ctx: &Ctx, check: impl FnOnce() -> Result<(), Answer>) -> Result<Account, Answer> {
    check_password(ctx)?;
    ctx.require_switch("AllowAccountEditing")?;
    let name = ctx.account_name()?;
    check()?;
    ctx.find_account(&name)
}

pub(super) async fn set_field(ctx: Ctx) -> Outcome {
    let mut field = String::new();
    let mut value = String::new();
    let mut account = editable_account_after(&ctx, || {
        field = ctx.required(FIELD, "Field")?;
        // An empty value is a value; only a missing one is refused.
        value = ctx
            .params
            .raw(VALUE)
            .map(str::to_string)
            .ok_or_else(|| Answer::bad_request("Missing Value parameter"))?;
        Ok(())
    })?;
    account.fields.insert(field, value);
    ctx.save_account(account)?;
    Ok(Answer::ok("Field set successfully"))
}

pub(super) async fn remove_field(ctx: Ctx) -> Outcome {
    let mut field = String::new();
    let mut account = editable_account_after(&ctx, || {
        field = ctx.required(FIELD, "Field")?;
        Ok(())
    })?;
    account.fields.remove(&field);
    ctx.save_account(account)?;
    Ok(Answer::ok("Field removed successfully"))
}

/// The three body routes: `edit` gets the account and the whole body.
fn edit_with_body(ctx: &Ctx, body: String, edit: impl FnOnce(&mut Account, String)) -> Result<(), Answer> {
    let mut account = editable_account_after(ctx, || {
        if body.is_empty() {
            Err(Answer::bad_request("Missing body"))
        } else {
            Ok(())
        }
    })?;
    edit(&mut account, body);
    ctx.save_account(account)
}

pub(super) async fn set_alias(ctx: Ctx, body: String) -> Outcome {
    edit_with_body(&ctx, body, |account, text| account.alias = text)?;
    Ok(Answer::ok("Alias set successfully"))
}

pub(super) async fn set_description(ctx: Ctx, body: String) -> Outcome {
    edit_with_body(&ctx, body, |account, text| account.description = text)?;
    Ok(Answer::ok("Description set successfully"))
}

pub(super) async fn append_description(ctx: Ctx, body: String) -> Outcome {
    edit_with_body(&ctx, body, |account, text| account.description.push_str(&text))?;
    Ok(Answer::ok("Description appended successfully"))
}

pub(super) async fn set_avatar(ctx: Ctx, body: axum::body::Bytes) -> Outcome {
    let mut avatar = Value::Null;
    let account = editable_account_after(&ctx, || {
        avatar = serde_json::from_slice(&body).map_err(|_| Answer::bad_request("Invalid JSON body"))?;
        Ok(())
    })?;
    crate::api::roblox::set_avatar(&account.security_token, avatar)
        .await
        .map_err(Answer::bad_request)?;
    Ok(Answer::ok("Avatar set successfully"))
}

/// `UserId` of the person to block or unblock.
fn target_user(ctx: &Ctx) -> Result<(Account, i64), Answer> {
    let mut target = 0;
    let account = editable_account_after(ctx, || {
        target = ctx.required_number(USER_ID, "UserId")?;
        Ok(())
    })?;
    Ok((account, target))
}

pub(super) async fn block_user(ctx: Ctx) -> Outcome {
    let (account, target) = target_user(&ctx)?;
    crate::api::roblox::block_user(&account.security_token, target)
        .await
        .map_err(Answer::server_error)?;
    Ok(Answer::ok("User blocked successfully"))
}

pub(super) async fn unblock_user(ctx: Ctx) -> Outcome {
    let (account, target) = target_user(&ctx)?;
    crate::api::roblox::unblock_user(&account.security_token, target)
        .await
        .map_err(Answer::server_error)?;
    Ok(Answer::ok("User unblocked successfully"))
}

/// Reading the list needs only the password.
pub(super) async fn get_blocked_list(ctx: Ctx) -> Outcome {
    check_password(&ctx)?;
    let name = ctx.account_name()?;
    let account = ctx.find_account(&name)?;
    let blocked = crate::api::roblox::get_blocked_users(&account.security_token)
        .await
        .map_err(Answer::server_error)?;
    let list = serde_json::to_value(blocked).map_err(|e| Answer::server_error(e.to_string()))?;
    Ok(Answer::Json(list))
}

pub(super) async fn unblock_everyone(ctx: Ctx) -> Outcome {
    let account = editable_account(&ctx)?;
    // Counts the ones Roblox accepted; one refusal does not stop the rest.
    let unblocked = crate::api::roblox::unblock_all_users(&account.security_token)
        .await
        .map_err(Answer::server_error)?;
    Ok(Answer::ok(format!("Unblocked {unblocked} users")))
}

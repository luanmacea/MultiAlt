//! Routes that read what the app stores: `Running`, the account lists, the
//! cookie, alias, description and custom fields.

use super::gate::{check_password, check_password_strict};
use super::reply::{Answer, Outcome};
use super::request::{Ctx, FIELD, GROUP, INCLUDE_COOKIES};
use serde_json::{Map, Value};

pub(super) async fn running(ctx: Ctx) -> Outcome {
    // v1 scripts compare the body with `true`.
    Ok(Answer::ok(match ctx.version {
        super::reply::Version::V1 => "true",
        super::reply::Version::V2 => "Roblox Account Manager is running",
    }))
}

/// The stored accounts in their order, filtered by `Group` (exact) if given.
fn accounts_in_group(ctx: &Ctx) -> Result<Vec<crate::data::accounts::Account>, Answer> {
    let accounts = ctx
        .state
        .accounts
        .get_all()
        .map_err(Answer::server_error)?;
    let group = ctx.params.raw(GROUP).filter(|g| !g.is_empty());
    Ok(accounts
        .into_iter()
        .filter(|a| group.is_none_or(|g| a.group == g))
        .collect())
}

pub(super) async fn get_accounts(ctx: Ctx) -> Outcome {
    ctx.require_switch("AllowGetAccounts")?;
    check_password(&ctx)?;
    let names: Vec<String> = accounts_in_group(&ctx)?.into_iter().map(|a| a.username).collect();
    Ok(Answer::ok(names.join(",")))
}

pub(super) async fn get_accounts_json(ctx: Ctx) -> Outcome {
    ctx.require_switch("AllowGetAccounts")?;
    check_password(&ctx)?;
    // Cookies only when asked, allowed and with the password sent; otherwise
    // the key is simply not there.
    let with_cookies = ctx.params.flag(INCLUDE_COOKIES)
        && ctx.setting_on("AllowGetCookie")
        && check_password_strict(&ctx).is_ok();
    let list: Vec<Value> = accounts_in_group(&ctx)?
        .into_iter()
        .map(|account| {
            let fields: Map<String, Value> = account
                .fields
                .iter()
                .map(|(k, v)| (k.clone(), Value::String(v.clone())))
                .collect();
            let mut entry = Map::new();
            entry.insert("Username".into(), Value::String(account.username.clone()));
            entry.insert("UserID".into(), Value::from(account.user_id));
            entry.insert("Alias".into(), Value::String(account.alias.clone()));
            entry.insert("Description".into(), Value::String(account.description.clone()));
            entry.insert("Group".into(), Value::String(account.group.clone()));
            entry.insert("Fields".into(), Value::Object(fields));
            if with_cookies {
                entry.insert("Cookie".into(), Value::String(account.security_token.clone()));
            }
            Value::Object(entry)
        })
        .collect();
    Ok(Answer::Json(Value::Array(list)))
}

pub(super) async fn get_cookie(ctx: Ctx) -> Outcome {
    ctx.require_switch("AllowGetCookie")?;
    check_password_strict(&ctx)?;
    let name = ctx.account_name()?;
    let account = ctx.find_account(&name)?;
    Ok(Answer::ok(account.security_token))
}

pub(super) async fn get_alias(ctx: Ctx) -> Outcome {
    ctx.require_switch("AllowGetAccounts")?;
    check_password(&ctx)?;
    let name = ctx.account_name()?;
    Ok(Answer::ok(ctx.find_account(&name)?.alias))
}

pub(super) async fn get_description(ctx: Ctx) -> Outcome {
    ctx.require_switch("AllowGetAccounts")?;
    check_password(&ctx)?;
    let name = ctx.account_name()?;
    Ok(Answer::ok(ctx.find_account(&name)?.description))
}

pub(super) async fn get_field(ctx: Ctx) -> Outcome {
    ctx.require_switch("AllowGetAccounts")?;
    check_password(&ctx)?;
    let name = ctx.account_name()?;
    let field = ctx.required(FIELD, "Field")?;
    let account = ctx.find_account(&name)?;
    Ok(Answer::ok(account.fields.get(&field).cloned().unwrap_or_default()))
}

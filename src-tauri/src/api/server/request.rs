//! What every route gets: the reply version, the query parameters (with every
//! spelling old scripts use) and the two stores.

use super::reply::{Answer, Version};
use crate::data::{accounts::{Account, AccountStore}, settings::SettingsStore};
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::StatusCode;
use std::convert::Infallible;

#[derive(Clone, Copy)]
pub(super) struct ApiState {
    pub accounts: &'static AccountStore,
    pub settings: &'static SettingsStore,
}

/// Accepted spellings of each parameter.
pub(super) const ACCOUNT: &[&str] = &["Account", "account"];
pub(super) const PASSWORD: &[&str] = &["Password", "password"];
pub(super) const PLACE_ID: &[&str] = &["PlaceId", "placeId", "placeid", "place_id"];
pub(super) const JOB_ID: &[&str] = &["JobId", "jobId", "jobid", "job_id"];
pub(super) const USER_ID: &[&str] = &["UserId", "userId", "userid", "user_id"];
pub(super) const FIELD: &[&str] = &["Field", "field"];
pub(super) const VALUE: &[&str] = &["Value", "value"];
pub(super) const COOKIE: &[&str] = &["Cookie", "cookie"];
pub(super) const GROUP: &[&str] = &["Group", "group"];
#[cfg_attr(test, allow(dead_code))]
pub(super) const USERNAME: &[&str] = &["Username", "username"];
#[cfg_attr(test, allow(dead_code))]
pub(super) const FOLLOW_USER: &[&str] = &["FollowUser", "followUser"];
#[cfg_attr(test, allow(dead_code))]
pub(super) const JOIN_VIP: &[&str] = &["JoinVIP", "joinVip"];
pub(super) const INCLUDE_COOKIES: &[&str] = &["IncludeCookies", "includeCookies"];

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Form decoding of one query component: `+` is a space, `%xx` a byte.
pub(super) fn decode_component(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => match (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                (Some(hi), Some(lo)) => {
                    out.push(hi * 16 + lo);
                    i += 3;
                    continue;
                }
                _ => out.push(b'%'),
            },
            other => out.push(other),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The decoded `key=value` pairs, in order.
pub(super) fn query_pairs(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|part| !part.is_empty())
        .map(|part| match part.split_once('=') {
            Some((k, v)) => (decode_component(k), decode_component(v)),
            None => (decode_component(part), String::new()),
        })
        .collect()
}

pub(super) struct Params(Vec<(String, String)>);

impl Params {
    pub fn parse(query: Option<&str>) -> Self {
        Params(query.map(query_pairs).unwrap_or_default())
    }

    /// The value under any of `names` (the last one sent wins). An empty value
    /// is still a value.
    pub fn raw(&self, names: &[&str]) -> Option<&str> {
        self.0
            .iter()
            .rev()
            .find(|(k, _)| names.contains(&k.as_str()))
            .map(|(_, v)| v.as_str())
    }

    /// The value, with an empty one counting as missing.
    pub fn text(&self, names: &[&str]) -> Option<&str> {
        self.raw(names).filter(|v| !v.is_empty())
    }

    pub fn number(&self, names: &[&str]) -> Option<i64> {
        self.raw(names).and_then(|v| v.parse().ok())
    }

    /// `true` in any casing; anything else is false.
    pub fn flag(&self, names: &[&str]) -> bool {
        self.raw(names).is_some_and(|v| v.eq_ignore_ascii_case("true"))
    }
}

pub(super) struct Ctx {
    pub version: Version,
    pub params: Params,
    pub state: ApiState,
    /// The password sent in a header (`X-MultiAlt-Password` or `Authorization:
    /// Bearer`), if any; see `gate::header_password`.
    pub header_password: Option<String>,
}

impl FromRequestParts<ApiState> for Ctx {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &ApiState) -> Result<Self, Self::Rejection> {
        Ok(Ctx {
            version: Version::of(parts.uri.path()),
            params: Params::parse(parts.uri.query()),
            state: *state,
            header_password: super::gate::header_password(&parts.headers),
        })
    }
}

impl Ctx {
    /// The password the caller sent: the header when there is one, otherwise
    /// `Password`/`password` from the query (kept for old scripts).
    pub fn sent_password(&self) -> Option<&str> {
        self.header_password.as_deref().or_else(|| self.params.raw(PASSWORD))
    }

    pub fn setting_on(&self, key: &str) -> bool {
        self.state.settings.get_bool("WebServer", key)
    }

    /// `Allow*` switch of a route class: off → 401 `<key> is disabled`.
    pub fn require_switch(&self, key: &str) -> Result<(), Answer> {
        if self.setting_on(key) {
            Ok(())
        } else {
            Err(Answer::text(StatusCode::UNAUTHORIZED, format!("{key} is disabled")))
        }
    }

    /// A parameter that must be there and not empty.
    pub fn required(&self, names: &[&str], what: &str) -> Result<String, Answer> {
        self.params
            .text(names)
            .map(str::to_string)
            .ok_or_else(|| Answer::bad_request(format!("Missing {what} parameter")))
    }

    pub fn required_number(&self, names: &[&str], what: &str) -> Result<i64, Answer> {
        self.params
            .number(names)
            .ok_or_else(|| Answer::bad_request(format!("Missing or invalid {what} parameter")))
    }

    /// The `Account` parameter, checked for presence only.
    pub fn account_name(&self) -> Result<String, Answer> {
        self.required(ACCOUNT, "Account")
    }

    /// The stored account whose username or user id is exactly `name`.
    pub fn find_account(&self, name: &str) -> Result<Account, Answer> {
        let accounts = self
            .state
            .accounts
            .get_all()
            .map_err(|e| Answer::text(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        accounts
            .into_iter()
            .find(|a| a.username == name || a.user_id.to_string() == name)
            .ok_or_else(|| Answer::text(StatusCode::NOT_FOUND, "Account not found"))
    }

    /// Saves an edited account. Cookie, saved password and its history are
    /// taken from the stored record inside the account list's lock, at the
    /// moment of the write (F-09: reading first and writing the whole record
    /// later undid a password change that landed in between).
    pub fn save_account(&self, account: Account) -> Result<(), Answer> {
        let saved = self
            .state
            .accounts
            .update_keeping_credentials(account)
            .map_err(|e| Answer::text(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        if saved {
            Ok(())
        } else {
            Err(Answer::text(StatusCode::NOT_FOUND, "Account not found"))
        }
    }
}

#[cfg(test)]
mod web_api_params_tests {
    use super::*;

    #[test]
    fn components_are_form_decoded() {
        assert_eq!(decode_component("a+b%26c%2Bd"), "a b&c+d");
        assert_eq!(decode_component("100%"), "100%");
        assert_eq!(decode_component("%4"), "%4");
        assert_eq!(decode_component("%e2%9c%93"), "\u{2713}");
    }

    #[test]
    fn spellings_last_value_and_empty_values() {
        let p = Params::parse(Some("account=a&Account=b&Field=&placeid=12&IncludeCookies=TRUE&bare"));
        assert_eq!(p.raw(ACCOUNT), Some("b"));
        assert_eq!(p.raw(FIELD), Some(""));
        assert_eq!(p.text(FIELD), None);
        assert_eq!(p.number(PLACE_ID), Some(12));
        assert!(p.flag(INCLUDE_COOKIES));
        assert!(!p.flag(JOIN_VIP));
        assert_eq!(p.raw(VALUE), None);
        assert_eq!(Params::parse(None).raw(ACCOUNT), None);
    }
}

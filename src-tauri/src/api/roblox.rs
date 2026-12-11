//! Roblox web API client.
//!
//! One module assembled from the files in `roblox/`: they share the helpers
//! from `roblox/http.rs` and the imports below, so each piece stays small
//! without a web of `use` lines between siblings.

use crate::api::cookie_rotation::SendNoting;
use crate::api::{endpoints, http_client};
use reqwest::header::COOKIE;
use serde::{Deserialize, Serialize};
use tokio::time::{sleep, Duration};

include!("roblox/http.rs");
include!("roblox/users.rs");
include!("roblox/avatar_games.rs");
include!("roblox/private_links.rs");
include!("roblox/join_links.rs");
include!("roblox/social_presence.rs");
include!("roblox/friends.rs");
include!("roblox/server_regions.rs");
include!("roblox/server_pick.rs");
include!("roblox/thumbnails.rs");
include!("roblox/economy.rs");
include!("roblox/avatar_catalog.rs");
include!("roblox/groups.rs");
include!("roblox/moderation.rs");
include!("roblox/account_standing.rs");
include!("roblox/account_security.rs");
include!("roblox/agreements.rs");
include!("roblox/account_age_voice.rs");
include!("roblox/account_sessions.rs");
include!("roblox/session_check.rs");
include!("roblox/recent_games.rs");
include!("roblox/root_place.rs");
include!("roblox/game_page.rs");
include!("roblox/game_genres.rs");
include!("roblox/discover_charts.rs");

#[cfg(test)]
#[path = "__contract__/b09_roblox_contract_tests.rs"]
mod b09_roblox_contract_tests;

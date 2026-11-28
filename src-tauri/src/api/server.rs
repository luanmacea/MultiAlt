//! The local web API (feature `webserver`, full edition): an HTTP server that
//! lets the user's own scripts list, read, edit and launch the app's accounts.
//! Every route answers at `/<Name>` (plain text) and `/v2/<Name>` (JSON
//! envelope). See docs/features/webserver.md.
//!
//! - `request`: the per-request context (version, query parameters, stores);
//! - `reply`: the two reply formats;
//! - `gate`: the checks in front of every route and the password rules;
//! - `read_routes`, `edit_routes`, `roblox_routes`: the routes;
//! - `launch_routes`: `LaunchAccount` and `FollowUser` (kept out of test
//!   builds: naming them in a test binary pulls in the Tauri runtime).

mod edit_routes;
mod gate;
#[cfg(not(test))]
mod launch_routes;
mod read_routes;
mod reply;
mod request;
mod roblox_routes;

#[cfg(test)]
mod b08_http_contract_tests;

use crate::data::accounts::AccountStore;
use crate::data::settings::SettingsStore;
use axum::routing::{get, post, MethodRouter};
use axum::Router;
use request::{ApiState, Ctx};
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

const DEFAULT_PORT: u16 = 7963;

struct Running {
    id: u64,
    port: u16,
    shutdown: tokio::sync::oneshot::Sender<()>,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn running() -> MutexGuard<'static, Option<Running>> {
    RUNNING.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `WebServer.WebServerPort`; missing, unreadable or out of range → 7963.
fn configured_port(settings: &SettingsStore) -> u16 {
    settings
        .get_int("WebServer", "WebServerPort")
        .filter(|p| (1..=65535).contains(p))
        .map(|p| p as u16)
        .unwrap_or(DEFAULT_PORT)
}

/// Registers `/<name>` and `/v2/<name>` with the same handler.
fn both_versions(router: Router<ApiState>, name: &str, route: MethodRouter<ApiState>) -> Router<ApiState> {
    router.route(&format!("/{name}"), route.clone()).route(&format!("/v2/{name}"), route)
}

/// Wraps a route function (`Ctx -> Outcome`) into an axum handler that answers
/// in the caller's format.
macro_rules! answer {
    ($route:path) => {
        |ctx: Ctx| async move {
            let version = ctx.version;
            version.render($route(ctx).await)
        }
    };
    ($route:path, $body:ty) => {
        |ctx: Ctx, body: $body| async move {
            let version = ctx.version;
            version.render($route(ctx, body).await)
        }
    };
}
// Path access for `launch_routes` (declared above the macro).
#[cfg(not(test))]
use answer;

/// Every route but the two that launch Roblox.
fn routes() -> Router<ApiState> {
    let table: Vec<(&str, MethodRouter<ApiState>)> = vec![
        ("Running", get(answer!(read_routes::running))),
        ("GetAccounts", get(answer!(read_routes::get_accounts))),
        ("GetAccountsJson", get(answer!(read_routes::get_accounts_json))),
        ("GetCookie", get(answer!(read_routes::get_cookie))),
        ("GetAlias", get(answer!(read_routes::get_alias))),
        ("GetDescription", get(answer!(read_routes::get_description))),
        ("GetField", get(answer!(read_routes::get_field))),
        ("ImportCookie", get(answer!(roblox_routes::import_cookie))),
        ("GetCSRFToken", get(answer!(roblox_routes::get_csrf_token))),
        ("SetServer", get(answer!(roblox_routes::set_server))),
        ("SetRecommendedServer", get(answer!(roblox_routes::set_recommended_server))),
        ("GetBlockedList", get(answer!(edit_routes::get_blocked_list))),
        ("SetField", post(answer!(edit_routes::set_field))),
        ("RemoveField", post(answer!(edit_routes::remove_field))),
        ("SetAlias", post(answer!(edit_routes::set_alias, String))),
        ("SetDescription", post(answer!(edit_routes::set_description, String))),
        ("AppendDescription", post(answer!(edit_routes::append_description, String))),
        ("SetAvatar", post(answer!(edit_routes::set_avatar, axum::body::Bytes))),
        ("BlockUser", post(answer!(edit_routes::block_user))),
        ("UnblockUser", post(answer!(edit_routes::unblock_user))),
        ("UnblockEveryone", post(answer!(edit_routes::unblock_everyone))),
    ];
    table
        .into_iter()
        .fold(Router::new(), |router, (name, route)| both_versions(router, name, route))
}

/// The gate runs only for routes that exist (unknown paths stay a plain 404).
fn finish(router: Router<ApiState>, state: ApiState) -> Router {
    router
        .route_layer(axum::middleware::from_fn_with_state(state.clone(), gate::gate))
        .with_state(state)
}

fn app_router(state: ApiState) -> Router {
    #[cfg(not(test))]
    let router = {
        let mut router = routes();
        for (name, route) in launch_routes::routes() {
            router = both_versions(router, name, route);
        }
        router
    };
    #[cfg(test)]
    let router = routes();
    finish(router, state)
}

/// The real router (gate included) without the launch routes, for the
/// contract tests.
#[cfg(test)]
pub(crate) fn contract_router(accounts: &'static AccountStore, settings: &'static SettingsStore) -> Router {
    finish(routes(), ApiState { accounts, settings })
}

pub async fn start(accounts: &'static AccountStore, settings: &'static SettingsStore) -> Result<u16, String> {
    if is_running() {
        return Err("Web server is already running".to_string());
    }
    let ip = if settings.get_bool("WebServer", "AllowExternalConnections") {
        Ipv4Addr::UNSPECIFIED
    } else {
        Ipv4Addr::LOCALHOST
    };
    let address = SocketAddr::from((ip, configured_port(settings)));
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .map_err(|e| format!("Failed to bind to {address}: {e}"))?;
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(address.port());

    let (shutdown, stopped) = tokio::sync::oneshot::channel::<()>();
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    {
        let mut slot = running();
        if slot.is_some() {
            return Err("Web server is already running".to_string());
        }
        *slot = Some(Running { id, port, shutdown });
    }

    let app = app_router(ApiState { accounts, settings });
    tokio::spawn(async move {
        let served = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
        if let Err(e) = served {
            eprintln!("[webserver] stopped with an error: {e}");
        }
        // Stopped on its own (not through `stop`): forget it so it can start again.
        let mut slot = running();
        if slot.as_ref().is_some_and(|r| r.id == id) {
            *slot = None;
        }
    });
    Ok(port)
}

pub fn stop() -> Result<(), String> {
    match running().take() {
        Some(server) => {
            let _ = server.shutdown.send(());
            Ok(())
        }
        None => Err("Web server is not running".to_string()),
    }
}

pub fn is_running() -> bool {
    running().is_some()
}

/// The port the server listens on; 0 while stopped.
pub fn get_port() -> u16 {
    running().as_ref().map(|r| r.port).unwrap_or(0)
}

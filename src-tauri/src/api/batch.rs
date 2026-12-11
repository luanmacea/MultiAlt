//! In-memory thumbnail cache with request coalescing.
//!
//! The UI asks for one picture at a time (an avatar here, a game icon there).
//! Each miss is parked in a queue; a single driver task wakes up after a short
//! window, sends everything that piled up to `thumbnails/v1/batch` in chunks,
//! and hands every waiter its answer. Successful URLs stay in memory for a
//! while; failures are never remembered, so asking again goes to the network.
//!
//! The decision "the queue is empty, the driver may stop" is taken while
//! holding the same lock that callers use to enqueue (`BatchQueue::next_round`).
//! A caller therefore either sees a running driver that will still pick its
//! request up, or sees no driver and starts one: nobody can be left waiting.

use crate::api::cookie_rotation::SendNoting;
use crate::api::{endpoints, http_client};
use reqwest::header::COOKIE;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

/// How long the driver waits for more requests before sending a round.
const GATHER_WINDOW: Duration = Duration::from_millis(50);
/// Most items Roblox accepts in a single batch call.
const ITEMS_PER_POST: usize = 100;
/// Most thumbnail URLs kept in memory.
const URL_CAPACITY: usize = 2_000;
/// The CDN stops serving old URLs; past this an entry counts as missing.
const URL_LIFETIME: Duration = Duration::from_secs(6 * 60 * 60);
/// Place -> universe and place -> name maps.
const PLACE_CAPACITY: usize = 1_000;
const PLACE_LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);

const ICON_TYPE: &str = "GameIcon";
const ICON_SIZE: &str = "512x512";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedThumbnail {
    pub target_id: i64,
    pub image_url: Option<String>,
    pub thumbnail_type: String,
}

/// What the game cards show: name, universe and icon of a place.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfo {
    pub place_id: i64,
    pub universe_id: Option<i64>,
    pub name: Option<String>,
    pub icon_url: Option<String>,
}

fn cache_key(target_id: i64, kind: &str, size: &str) -> String {
    // The format is deliberately not part of the key (the app only asks png).
    format!("{target_id}:{kind}:{size}")
}

/// Mutex access that survives a panic in an earlier holder.
fn hold<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ------------------------------------------------------------------ URL store

struct StoredUrl {
    url: String,
    written: Instant,
    /// Insertion ticket: rewriting a key refreshes `written` but keeps the ticket,
    /// so eviction stays in first-written order.
    ticket: u64,
}

#[derive(Default)]
struct UrlStore {
    entries: HashMap<String, StoredUrl>,
    order: VecDeque<(u64, String)>,
    next_ticket: u64,
}

impl UrlStore {
    fn read(&mut self, key: &str) -> Option<String> {
        let expired = match self.entries.get(key) {
            None => return None,
            Some(e) => e.written.elapsed() >= URL_LIFETIME,
        };
        if expired {
            self.entries.remove(key);
            return None;
        }
        self.entries.get(key).map(|e| e.url.clone())
    }

    fn write(&mut self, key: String, url: String) {
        if let Some(existing) = self.entries.get_mut(&key) {
            existing.url = url;
            existing.written = Instant::now();
            return;
        }
        let ticket = self.next_ticket;
        self.next_ticket += 1;
        self.order.push_back((ticket, key.clone()));
        self.entries.insert(key, StoredUrl { url, written: Instant::now(), ticket });
        while self.entries.len() > URL_CAPACITY {
            let Some((old_ticket, old_key)) = self.order.pop_front() else { break };
            if self.entries.get(&old_key).is_some_and(|e| e.ticket == old_ticket) {
                self.entries.remove(&old_key);
            }
        }
    }

    fn forget_where(&mut self, mut drop_it: impl FnMut(&str) -> bool) {
        self.entries.retain(|k, _| !drop_it(k));
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
    }
}

// ------------------------------------------------------------- place memory

struct Remembered<T> {
    value: T,
    at: Instant,
}

/// A small map with a lifetime and a size cap (oldest write leaves first).
struct PlaceMemory<T> {
    items: HashMap<i64, Remembered<T>>,
}

impl<T: Clone> PlaceMemory<T> {
    fn new() -> Self {
        Self { items: HashMap::new() }
    }

    fn get(&mut self, place: i64) -> Option<T> {
        let fresh = self.items.get(&place).map(|r| r.at.elapsed() < PLACE_LIFETIME)?;
        if !fresh {
            self.items.remove(&place);
            return None;
        }
        self.items.get(&place).map(|r| r.value.clone())
    }

    fn put(&mut self, place: i64, value: T) {
        if !self.items.contains_key(&place) && self.items.len() >= PLACE_CAPACITY {
            if let Some(oldest) = self.items.iter().min_by_key(|(_, r)| r.at).map(|(k, _)| *k) {
                self.items.remove(&oldest);
            }
        }
        self.items.insert(place, Remembered { value, at: Instant::now() });
    }

    fn clear(&mut self) {
        self.items.clear();
    }
}

// ------------------------------------------------------------------ batching

struct Waiter {
    target_id: i64,
    kind: String,
    size: String,
    format: String,
    reply: oneshot::Sender<Option<String>>,
}

impl Waiter {
    fn key(&self) -> String {
        cache_key(self.target_id, &self.kind, &self.size)
    }
}

/// Requests waiting for the driver, and whether a driver is alive.
#[derive(Default)]
struct BatchQueue {
    waiting: Vec<Waiter>,
    driver_alive: bool,
}

impl BatchQueue {
    /// Parks requests. Returns `true` when the caller has to start a driver.
    fn enqueue(&mut self, waiters: impl IntoIterator<Item = Waiter>) -> bool {
        self.waiting.extend(waiters);
        if self.driver_alive || self.waiting.is_empty() {
            return false;
        }
        self.driver_alive = true;
        true
    }

    /// Called by the driver between rounds, under the queue lock: either hands
    /// over the next round or, with nothing waiting, retires the driver in the
    /// same step (so an `enqueue` can never land between "empty" and "stopped").
    fn next_round(&mut self) -> Option<Vec<Waiter>> {
        if self.waiting.is_empty() {
            self.driver_alive = false;
            None
        } else {
            Some(std::mem::take(&mut self.waiting))
        }
    }
}

struct Inner {
    urls: Mutex<UrlStore>,
    universes: Mutex<PlaceMemory<i64>>,
    names: Mutex<PlaceMemory<String>>,
    queue: Mutex<BatchQueue>,
    client: reqwest::Client,
}

/// Thumbnail cache shared by every command (kept in `tauri::State`).
pub struct ImageCache {
    inner: Arc<Inner>,
}

impl Default for ImageCache {
    fn default() -> Self {
        Self::new()
    }
}

/// One distinct thumbnail of a round and everyone waiting for it.
struct RoundItem {
    target_id: i64,
    kind: String,
    size: String,
    format: String,
    replies: Vec<oneshot::Sender<Option<String>>>,
}

fn group_round(waiters: Vec<Waiter>) -> Vec<(String, RoundItem)> {
    let mut slot: HashMap<String, usize> = HashMap::new();
    let mut items: Vec<(String, RoundItem)> = Vec::new();
    for w in waiters {
        let key = w.key();
        match slot.get(&key) {
            Some(&i) => items[i].1.replies.push(w.reply),
            None => {
                slot.insert(key.clone(), items.len());
                items.push((
                    key,
                    RoundItem { target_id: w.target_id, kind: w.kind, size: w.size, format: w.format, replies: vec![w.reply] },
                ));
            }
        }
    }
    items
}

/// The request id Roblox echoes back (same shape the website uses).
fn request_id_for(item: &RoundItem) -> String {
    format!("{}:undefined:{}:{}:{}:regular", item.target_id, item.kind, item.size, item.format)
}

impl Inner {
    async fn drive(self: Arc<Self>) {
        loop {
            tokio::time::sleep(GATHER_WINDOW).await;
            let round = hold(&self.queue).next_round();
            match round {
                Some(waiters) => self.run_round(waiters).await,
                None => return,
            }
        }
    }

    async fn run_round(&self, waiters: Vec<Waiter>) {
        let items = group_round(waiters);
        let mut found: HashMap<String, String> = HashMap::new();
        for chunk in items.chunks(ITEMS_PER_POST) {
            for (key, url) in self.fetch_chunk(chunk).await {
                found.insert(key, url);
            }
        }
        {
            let mut urls = hold(&self.urls);
            for (key, url) in &found {
                urls.write(key.clone(), url.clone());
            }
        }
        for (key, item) in items {
            let answer = found.get(&key).cloned();
            for reply in item.replies {
                let _ = reply.send(answer.clone());
            }
        }
    }

    /// Sends one chunk; returns `(cache key, url)` for every usable image.
    /// A failed call yields nothing (no retry: the next request asks again).
    async fn fetch_chunk(&self, chunk: &[(String, RoundItem)]) -> Vec<(String, String)> {
        let mut by_request: HashMap<String, (&str, &str)> = HashMap::new();
        let body: Vec<Value> = chunk
            .iter()
            .map(|(_, item)| {
                let request_id = request_id_for(item);
                by_request.insert(request_id.clone(), (item.kind.as_str(), item.size.as_str()));
                json!({
                    "requestId": request_id,
                    "type": item.kind,
                    "targetId": item.target_id,
                    "size": item.size,
                    "format": item.format,
                })
            })
            .collect();

        let url = format!("{}/v1/batch", endpoints::host("thumbnails"));
        let Ok(response) = http_client::send(self.client.post(url).json(&body)).await else { return Vec::new() };
        if !response.status().is_success() {
            return Vec::new();
        }
        let Ok(parsed) = response.json::<Value>().await else { return Vec::new() };
        let Some(entries) = parsed.get("data").and_then(Value::as_array) else { return Vec::new() };

        entries
            .iter()
            .filter_map(|entry| {
                if entry.get("errorCode").and_then(Value::as_i64).unwrap_or(0) != 0 {
                    return None;
                }
                let image = entry.get("imageUrl").and_then(Value::as_str).filter(|u| !u.is_empty())?;
                let target = entry.get("targetId").and_then(Value::as_i64)?;
                let request_id = entry.get("requestId").and_then(Value::as_str)?;
                let (kind, size) = by_request.get(request_id)?;
                Some((cache_key(target, kind, size), image.to_string()))
            })
            .collect()
    }

    /// Asks `games/v1/games/multiget-place-details` about one place and
    /// remembers its universe and (trimmed) name. Returns the universe.
    async fn look_up_place(&self, place_id: i64, token: Option<&str>) -> Option<i64> {
        let url = format!("{}/v1/games/multiget-place-details?placeIds={place_id}", endpoints::host("games"));
        let mut request = self.client.get(url);
        if let Some(t) = token {
            request = request.header(COOKIE, format!(".ROBLOSECURITY={t}"));
        }
        let response = request.send_noting().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let body = response.json::<Value>().await.ok()?;
        let first = body.as_array().and_then(|list| list.first());
        let name = first
            .and_then(|p| p.get("name"))
            .and_then(Value::as_str)
            .map(|n| n.trim().to_string())
            .unwrap_or_default();
        // An empty name means "asked, nothing came": it is not asked again.
        hold(&self.names).put(place_id, name);
        let universe = first.and_then(|p| p.get("universeId")).and_then(Value::as_i64)?;
        hold(&self.universes).put(place_id, universe);
        Some(universe)
    }

    /// Game icons by place id, with no cookie, in ONE call (`/v1/places/gameicons`
    /// takes a comma-separated list). `multiget-place-details` answers 401
    /// without a cookie, so a caller with no account (the phone) never learns
    /// the universe that way.
    async fn place_game_icons(&self, place_ids: &[i64], size: &str) -> Vec<(i64, String)> {
        if place_ids.is_empty() {
            return Vec::new();
        }
        let ids = place_ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
        let url = format!(
            "{}/v1/places/gameicons?placeIds={ids}&returnPolicy=PlaceHolder&size={size}&format=Png&isCircular=false",
            endpoints::host("thumbnails")
        );
        let Ok(response) = self.client.get(url).send_noting().await else { return Vec::new() };
        if !response.status().is_success() {
            return Vec::new();
        }
        let Ok(body) = response.json::<Value>().await else { return Vec::new() };
        body.get("data")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let id = item.get("targetId")?.as_i64()?;
                let url = item.get("imageUrl")?.as_str().filter(|u| !u.is_empty())?;
                place_ids.contains(&id).then(|| (id, url.to_string()))
            })
            .collect()
    }

    /// Plan B for an icon: the place's own asset thumbnail.
    async fn place_asset_thumbnail(&self, place_id: i64, token: Option<&str>) -> Option<String> {
        let url = format!(
            "{}/v1/assets?assetIds={place_id}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false",
            endpoints::host("thumbnails")
        );
        let mut request = self.client.get(url);
        if let Some(t) = token {
            request = request.header(COOKIE, format!(".ROBLOSECURITY={t}"));
        }
        let response = request.send_noting().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let body = response.json::<Value>().await.ok()?;
        body.get("data")?
            .as_array()?
            .first()?
            .get("imageUrl")?
            .as_str()
            .filter(|u| !u.is_empty())
            .map(str::to_string)
    }
}

impl ImageCache {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                urls: Mutex::new(UrlStore::default()),
                universes: Mutex::new(PlaceMemory::new()),
                names: Mutex::new(PlaceMemory::new()),
                queue: Mutex::new(BatchQueue::default()),
                client: http_client::client(),
            }),
        }
    }

    fn cached(&self, key: &str) -> Option<String> {
        hold(&self.inner.urls).read(key)
    }

    /// Parks the waiters and makes sure a driver is running.
    fn submit(&self, waiters: Vec<Waiter>) {
        let start = hold(&self.inner.queue).enqueue(waiters);
        if start {
            tokio::spawn(Arc::clone(&self.inner).drive());
        }
    }

    pub async fn get_image(&self, target_id: i64, thumbnail_type: &str, size: &str, format: &str) -> Option<String> {
        if let Some(hit) = self.cached(&cache_key(target_id, thumbnail_type, size)) {
            return Some(hit);
        }
        let (reply, answer) = oneshot::channel();
        self.submit(vec![Waiter {
            target_id,
            kind: thumbnail_type.to_string(),
            size: size.to_string(),
            format: format.to_string(),
            reply,
        }]);
        answer.await.ok().flatten()
    }

    /// One answer per request, in request order. Cache hits answer at once; the
    /// misses all go into the same round.
    pub async fn get_images_batch(&self, requests: Vec<(i64, String, String, String)>) -> Vec<(i64, Option<String>)> {
        enum Slot {
            Ready(Option<String>),
            Pending(oneshot::Receiver<Option<String>>),
        }
        let mut slots: Vec<(i64, Slot)> = Vec::with_capacity(requests.len());
        let mut misses: Vec<Waiter> = Vec::new();
        for (target_id, kind, size, format) in requests {
            match self.cached(&cache_key(target_id, &kind, &size)) {
                Some(hit) => slots.push((target_id, Slot::Ready(Some(hit)))),
                None => {
                    let (reply, answer) = oneshot::channel();
                    misses.push(Waiter { target_id, kind, size, format, reply });
                    slots.push((target_id, Slot::Pending(answer)));
                }
            }
        }
        if !misses.is_empty() {
            self.submit(misses);
        }
        let mut out = Vec::with_capacity(slots.len());
        for (target_id, slot) in slots {
            let url = match slot {
                Slot::Ready(url) => url,
                Slot::Pending(answer) => answer.await.ok().flatten(),
            };
            out.push((target_id, url));
        }
        out
    }

    /// Icon of a place: place -> universe -> universe icon, cached under the
    /// place; without a universe, the place's asset thumbnail.
    pub async fn get_game_icon(&self, place_id: i64, token: Option<&str>) -> Option<String> {
        self.icon_for(place_id, token, true).await
    }

    async fn icon_for(&self, place_id: i64, token: Option<&str>, may_look_up: bool) -> Option<String> {
        let place_key = cache_key(place_id, ICON_TYPE, ICON_SIZE);
        if let Some(hit) = self.cached(&place_key) {
            return Some(hit);
        }
        let known = hold(&self.inner.universes).get(place_id);
        let universe = match known {
            Some(u) => Some(u),
            None if may_look_up => self.inner.look_up_place(place_id, token).await,
            None => None,
        };
        let icon = match universe {
            Some(u) => self.get_image(u, ICON_TYPE, ICON_SIZE, "png").await,
            None => self.inner.place_asset_thumbnail(place_id, token).await,
        }?;
        hold(&self.inner.urls).write(place_key, icon.clone());
        Some(icon)
    }

    /// Never fails: whatever could not be found is `None`.
    pub async fn get_game_info(&self, place_id: i64, token: Option<&str>) -> GameInfo {
        let mut looked_up = false;
        if hold(&self.inner.names).get(place_id).is_none() {
            self.inner.look_up_place(place_id, token).await;
            looked_up = true;
        }
        // The icon reuses the universe found above instead of asking again.
        let icon_url = self.icon_for(place_id, token, !looked_up).await;
        let name = hold(&self.inner.names).get(place_id).filter(|n| !n.is_empty());
        let universe_id = hold(&self.inner.universes).get(place_id);
        GameInfo { place_id, universe_id, name, icon_url }
    }

    /// Game icons of places, by place id and with no cookie, cached. The ones
    /// not cached go to Roblox in a single call.
    pub async fn place_icons(&self, place_ids: &[i64], size: &str) -> std::collections::HashMap<i64, String> {
        let key = |id: i64| cache_key(id, "PlaceGameIcon", size);
        let mut found = std::collections::HashMap::new();
        let mut missing = Vec::new();
        for &id in place_ids {
            match self.cached(&key(id)) {
                Some(hit) => {
                    found.insert(id, hit);
                }
                None if !missing.contains(&id) => missing.push(id),
                None => {}
            }
        }
        for (id, url) in self.inner.place_game_icons(&missing, size).await {
            hold(&self.inner.urls).write(key(id), url.clone());
            found.insert(id, url);
        }
        found
    }

    /// Reads the cache only; never goes to the network.
    pub async fn get_cached_url(&self, target_id: i64, thumbnail_type: &str, size: &str) -> Option<String> {
        self.cached(&cache_key(target_id, thumbnail_type, size))
    }

    /// Forgets every size of `thumbnail_type` for these targets (e.g. a new avatar).
    pub async fn invalidate_targets(&self, thumbnail_type: &str, target_ids: &[i64]) {
        let prefixes: Vec<String> = target_ids.iter().map(|id| format!("{id}:{thumbnail_type}:")).collect();
        hold(&self.inner.urls).forget_where(|key| prefixes.iter().any(|p| key.starts_with(p.as_str())));
    }

    /// Drops the thumbnails and the place -> universe map. Names stay.
    pub async fn clear_cache(&self) {
        hold(&self.inner.urls).clear();
        hold(&self.inner.universes).clear();
    }

    #[allow(dead_code)]
    pub async fn get_cached_thumbnails(&self) -> Vec<CachedThumbnail> {
        let mut urls = hold(&self.inner.urls);
        let keys: Vec<String> = urls.entries.keys().cloned().collect();
        keys.into_iter()
            .filter_map(|key| {
                let url = urls.read(&key)?;
                let mut parts = key.splitn(3, ':');
                let target_id = parts.next()?.parse().ok()?;
                let thumbnail_type = parts.next()?.to_string();
                Some(CachedThumbnail { target_id, image_url: Some(url), thumbnail_type })
            })
            .collect()
    }
}

#[cfg(test)]
mod image_batch_queue_tests {
    use super::*;

    fn waiter(target_id: i64) -> (Waiter, oneshot::Receiver<Option<String>>) {
        let (reply, answer) = oneshot::channel();
        (Waiter { target_id, kind: "AvatarHeadShot".into(), size: "48x48".into(), format: "png".into(), reply }, answer)
    }

    #[test]
    fn the_first_request_starts_a_driver_and_later_ones_do_not() {
        let mut q = BatchQueue::default();
        assert!(q.enqueue([waiter(1).0]));
        assert!(!q.enqueue([waiter(2).0]));
        assert_eq!(q.next_round().map(|r| r.len()), Some(2));
    }

    /// D1: a request that arrives while a round is finishing must be picked up
    /// by that driver; if the driver retires, the next request starts a new one.
    #[test]
    fn a_request_arriving_while_a_round_finishes_is_never_orphaned() {
        let mut q = BatchQueue::default();
        assert!(q.enqueue([waiter(1).0]));
        let first = q.next_round().expect("first round");
        assert_eq!(first.len(), 1);
        // The round is being sent; a new request comes in meanwhile.
        assert!(!q.enqueue([waiter(2).0]), "a driver is alive, so it will take this one");
        let second = q.next_round().expect("the driver must not stop with work waiting");
        assert_eq!(second[0].target_id, 2);
        // Now the queue is empty: the driver retires in the same step...
        assert!(q.next_round().is_none());
        assert!(!q.driver_alive);
        // ...and the next request starts a fresh one.
        assert!(q.enqueue([waiter(3).0]));
    }

    #[test]
    fn empty_submissions_do_not_start_a_driver() {
        let mut q = BatchQueue::default();
        assert!(!q.enqueue(Vec::new()));
        assert!(!q.driver_alive);
    }

    #[test]
    fn duplicates_in_a_round_become_one_item_with_every_waiter() {
        let (a, _ra) = waiter(5);
        let (b, _rb) = waiter(6);
        let (c, _rc) = waiter(5);
        let items = group_round(vec![a, b, c]);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].1.replies.len(), 2);
        assert_eq!(request_id_for(&items[0].1), "5:undefined:AvatarHeadShot:48x48:png:regular");
    }

    #[test]
    fn rewriting_a_url_refreshes_it_but_keeps_its_place_in_line() {
        let mut store = UrlStore::default();
        store.write("a".into(), "1".into());
        for i in 0..URL_CAPACITY - 1 {
            store.write(format!("k{i}"), "x".into());
        }
        store.write("a".into(), "2".into());
        assert_eq!(store.read("a").as_deref(), Some("2"));
        store.write("new".into(), "x".into());
        assert_eq!(store.read("a"), None, "still the oldest by first write");
        assert_eq!(store.entries.len(), URL_CAPACITY);
    }

    /// D1 under load: many callers racing with rounds that keep finishing.
    /// Every call has to come back (the image itself may be missing).
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn every_concurrent_request_gets_an_answer() {
        crate::api::endpoints::test_support::mock_server().await;
        let cache = Arc::new(ImageCache::new());
        let mut tasks = Vec::new();
        for i in 0..200i64 {
            let cache = Arc::clone(&cache);
            tasks.push(tokio::spawn(async move {
                if i % 7 == 0 {
                    tokio::time::sleep(Duration::from_millis((i % 5) as u64 * 23)).await;
                }
                cache.get_image(9_119_000 + i, "AvatarHeadShot", "48x48", "png").await
            }));
        }
        let all = tokio::time::timeout(Duration::from_secs(20), futures_join(tasks)).await;
        assert!(all.is_ok(), "some image request never got an answer");
    }

    /// O ícone do celular sai sem cookie (o caminho pelo universo pedia o
    /// `multiget-place-details`, que responde 401 sem cookie), numa chamada só
    /// para o lote todo (auditoria: eram até 12 por pedido), e fica em cache.
    #[tokio::test]
    async fn place_icons_need_no_cookie_come_in_one_call_and_are_cached() {
        use wiremock::matchers::{method, path, query_param};
        use wiremock::{Mock, ResponseTemplate};
        let server = crate::api::endpoints::test_support::mock_server().await;
        Mock::given(method("GET"))
            .and(path(crate::api::endpoints::test_support::mock_path("thumbnails", "/v1/places/gameicons")))
            .and(query_param("placeIds", "9120000001,9120000002"))
            .and(query_param("size", "150x150"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "data": [
                    {"targetId": 9120000001i64, "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/a/150/150/Image/Png/noFilter"},
                    {"targetId": 9120000002i64, "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/b/150/150/Image/Png/noFilter"},
                    {"targetId": 1i64, "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/not-asked"}
                ]
            })))
            .expect(1)
            .mount(server)
            .await;
        let cache = ImageCache::new();
        let ids = [9_120_000_001, 9_120_000_002, 9_120_000_001];
        let first = cache.place_icons(&ids, "150x150").await;
        assert_eq!(first.len(), 2, "an id the phone did not ask for is ignored");
        assert_eq!(first.get(&9_120_000_002).map(String::as_str), Some("https://tr.rbxcdn.com/b/150/150/Image/Png/noFilter"));
        let again = cache.place_icons(&ids, "150x150").await;
        assert_eq!(again, first, "the second call is all cache hits");
    }

    async fn futures_join(tasks: Vec<tokio::task::JoinHandle<Option<String>>>) {
        for t in tasks {
            let _ = t.await;
        }
    }
}

#[cfg(test)]
#[path = "__contract__/b09_image_cache_contract_tests.rs"]
mod b09_image_cache_contract_tests;

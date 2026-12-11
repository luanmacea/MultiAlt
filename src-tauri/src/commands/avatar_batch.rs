// Distribuição de avatares salvos entre várias contas, uma por vez: resgata
// de graça o que a conta não tem e veste. Só existe na edição completa
// (feature `avatar-batch`); na padrão, `avatars.rs` registra comandos de mesmo
// nome que só respondem `AVATAR_BATCH_DISABLED_ERR`.

/// Pausa entre dois resgates na mesma conta (limite de taxa do Roblox).
const CLAIM_PAUSE: Duration = Duration::from_secs(7);

/// Pausa sorteada entre uma conta e a próxima do lote (investigação das contas
/// trancadas, 06/12/2026): resgatar itens grátis conta atrás de conta, sem
/// respiro, é o mesmo padrão dos robôs de item grátis.
const ACCOUNT_PAUSE_MIN: Duration = Duration::from_secs(20);
const ACCOUNT_PAUSE_MAX: Duration = Duration::from_secs(60);

/// A pausa desta vez, entre `ACCOUNT_PAUSE_MIN` e `ACCOUNT_PAUSE_MAX`.
fn account_pause(random: u64) -> Duration {
    let span = ACCOUNT_PAUSE_MAX.as_secs() - ACCOUNT_PAUSE_MIN.as_secs() + 1;
    ACCOUNT_PAUSE_MIN + Duration::from_secs(random % span)
}

/// Espera a pausa entre duas contas, com a hora da próxima no estado do lote
/// (`nextAtMs`). Cancelar corta a espera.
async fn wait_between_accounts(app: &tauri::AppHandle, pause: Duration) {
    use std::sync::atomic::Ordering;
    let until = std::time::Instant::now() + pause;
    let next_at = chrono::Utc::now().timestamp_millis() + pause.as_millis() as i64;
    update_avatar_batch(app, |s| s.next_at_ms = Some(next_at));
    while std::time::Instant::now() < until && !AVATAR_BATCH_CANCEL.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    update_avatar_batch(app, |s| s.next_at_ms = None);
}

/// Embaralha (Fisher-Yates) e devolve uma cópia da lista.
fn shuffled(avatar_ids: &[String], next_u64: &mut dyn FnMut() -> u64) -> Vec<String> {
    let mut deck = avatar_ids.to_vec();
    for i in (1..deck.len()).rev() {
        let j = (next_u64() % (i as u64 + 1)) as usize;
        deck.swap(i, j);
    }
    deck
}

/// Embaralha os avatares e reparte em rodízio: nenhum repete enquanto houver outro sem uso.
fn assign_avatars(
    user_ids: &[i64],
    avatar_ids: &[String],
    next_u64: &mut dyn FnMut() -> u64,
) -> Vec<(i64, String)> {
    if avatar_ids.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(user_ids.len());
    let mut deck: Vec<String> = Vec::new();
    for &user_id in user_ids {
        // Baralho vazio: embaralha de novo, então cada volta usa todos os avatares.
        if deck.is_empty() {
            deck = shuffled(avatar_ids, next_u64);
        }
        if let Some(avatar_id) = deck.pop() {
            out.push((user_id, avatar_id));
        }
    }
    out
}

/// avatar_json para o `set_avatar` existente.
fn build_wear_json(asset_ids: &[i64], skin_color: Option<i64>) -> serde_json::Value {
    let mut json = serde_json::json!({
        "playerAvatarType": "R15",
        "assets": asset_ids
            .iter()
            .map(|id| serde_json::json!({ "id": id }))
            .collect::<Vec<_>>(),
    });
    if let Some(color) = skin_color {
        json["bodyColors"] = serde_json::json!({
            "headColorId": color,
            "torsoColorId": color,
            "rightArmColorId": color,
            "leftArmColorId": color,
            "rightLegColorId": color,
            "leftLegColorId": color,
        });
    }
    json
}

struct ApplyPacing {
    claim_pause: Duration,
}

fn account_result(
    user_id: i64,
    avatar: &data::avatars::SavedAvatar,
    status: &str,
    reason: Option<String>,
    claimed: usize,
    missing: usize,
) -> AvatarAccountResult {
    AvatarAccountResult {
        user_id,
        avatar_id: avatar.id.clone(),
        status: status.to_string(),
        reason,
        claimed,
        missing,
    }
}

/// Resgata de graça o que a conta ainda não tem e veste o avatar. Só leitura +
/// resgate de itens gratuitos oficiais + `set_avatar`: nada de refresh de sessão.
/// Um desafio (captcha) interrompe a conta sem vestir nada.
async fn apply_avatar_to_account(
    cookie: &str,
    user_id: i64,
    avatar: &data::avatars::SavedAvatar,
    pacing: &ApplyPacing,
    cancel: &std::sync::atomic::AtomicBool,
) -> AvatarAccountResult {
    apply_items_to_account(cookie, user_id, avatar, pacing, cancel, |ids| build_wear_json(ids, avatar.skin_color)).await
}

/// O miolo do `apply_avatar_to_account`, com o JSON do `set_avatar` montado por
/// quem chama: o avatar salvo põe a cor de pele; a cópia de outra conta põe o
/// tipo, as escalas e as cores dela.
async fn apply_items_to_account(
    cookie: &str,
    user_id: i64,
    avatar: &data::avatars::SavedAvatar,
    pacing: &ApplyPacing,
    cancel: &std::sync::atomic::AtomicBool,
    wear_json: impl FnOnce(&[i64]) -> serde_json::Value,
) -> AvatarAccountResult {
    use api::roblox::{CatalogItemKind, ClaimOutcome};
    use std::sync::atomic::Ordering;

    let mut claimed = 0usize;
    let mut missing = 0usize;
    let mut wearable: Vec<&data::avatars::AvatarItemRef> = Vec::new();
    let mut attempted_claim = false;

    for item in &avatar.items {
        if cancel.load(Ordering::SeqCst) {
            return account_result(user_id, avatar, "skipped", Some("cancelled".into()), claimed, missing);
        }

        // Falha ao consultar o inventário = trata como "não tem" e tenta resgatar.
        let owned = api::roblox::owns_item(cookie, user_id, item.kind, item.id)
            .await
            .unwrap_or(false);
        if owned {
            wearable.push(item);
            continue;
        }

        if item.collectible_item_id.is_empty() {
            missing += 1;
            continue;
        }
        let details =
            match api::roblox::collectible_details(std::slice::from_ref(&item.collectible_item_id)).await {
                Ok(list) => list
                    .into_iter()
                    .find(|d| d.collectible_item_id == item.collectible_item_id),
                Err(_) => None,
            };
        let Some(details) = details else {
            missing += 1;
            continue;
        };

        if attempted_claim && !pacing.claim_pause.is_zero() {
            tokio::time::sleep(pacing.claim_pause).await;
        }
        // O Cancel pode ter chegado na pausa (ou na consulta de detalhes): nenhum
        // resgate sai depois dele.
        if cancel.load(Ordering::SeqCst) {
            return account_result(user_id, avatar, "skipped", Some("cancelled".into()), claimed, missing);
        }
        let outcome = api::roblox::claim_free_item(cookie, user_id, &details).await;
        attempted_claim = true;
        match outcome {
            ClaimOutcome::Claimed => {
                claimed += 1;
                wearable.push(item);
            }
            ClaimOutcome::AlreadyOwned => wearable.push(item),
            ClaimOutcome::NotFree | ClaimOutcome::Failed(_) => missing += 1,
            ClaimOutcome::ChallengeRequired => {
                return account_result(user_id, avatar, "skipped", Some("challenge".into()), claimed, missing);
            }
        }
    }

    // Bundles viram os assets deles. Asset avulso entra com tipo 0 (fora do conflito).
    let mut pieces: Vec<(Option<i64>, api::roblox::BundleAsset)> = Vec::new();
    for item in wearable {
        match item.kind {
            CatalogItemKind::Asset => {
                pieces.push((None, api::roblox::BundleAsset { id: item.id, asset_type: 0 }))
            }
            CatalogItemKind::Bundle => match api::roblox::bundle_asset_ids(item.id).await {
                Ok(assets) if !assets.is_empty() => {
                    pieces.extend(assets.into_iter().map(|a| (Some(item.type_id), a)))
                }
                _ => missing += 1,
            },
        }
    }
    let asset_ids = head_bundle_wins(pieces);

    if asset_ids.is_empty() {
        return account_result(user_id, avatar, "failed", Some("nothing to wear".into()), claimed, missing);
    }

    match api::roblox::set_avatar(cookie, wear_json(&asset_ids)).await {
        Ok(invalid) => {
            // Asset que o Roblox recusou não foi vestido.
            let refused = asset_ids.iter().filter(|id| invalid.contains(id)).count();
            missing += refused;
            if refused == asset_ids.len() {
                account_result(
                    user_id,
                    avatar,
                    "failed",
                    Some("Roblox refused every asset".into()),
                    claimed,
                    missing,
                )
            } else {
                account_result(user_id, avatar, "ok", None, claimed, missing)
            }
        }
        Err(e) => account_result(user_id, avatar, "failed", Some(e), claimed, missing),
    }
}

/// Tipo do bundle de cabeça dinâmica (o de corpo é 1).
const HEAD_BUNDLE_TYPE: i64 = 4;

/// Ids a vestir, sem repetidos. Pacote de corpo e de cabeça trazem, os dois,
/// peças da mesma parte (a cabeça, asset type 17): para o mesmo tipo de asset,
/// vale a do pacote de cabeça e a do pacote de corpo sai.
fn head_bundle_wins(pieces: Vec<(Option<i64>, api::roblox::BundleAsset)>) -> Vec<i64> {
    let head_types: std::collections::HashSet<i64> = pieces
        .iter()
        .filter(|(bundle_type, a)| *bundle_type == Some(HEAD_BUNDLE_TYPE) && a.asset_type != 0)
        .map(|(_, a)| a.asset_type)
        .collect();
    let mut seen = std::collections::HashSet::new();
    pieces
        .into_iter()
        .filter(|(bundle_type, a)| {
            let from_other_bundle = matches!(bundle_type, Some(t) if *t != HEAD_BUNDLE_TYPE);
            !(from_other_bundle && head_types.contains(&a.asset_type))
        })
        .map(|(_, a)| a.id)
        .filter(|id| seen.insert(*id))
        .collect()
}

// ---- Lote ----------------------------------------------------------------

/// Um lote por vez: a tela pode remontar e disparar outro, dobrando as chamadas.
static AVATAR_BATCH_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static AVATAR_BATCH_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static AVATAR_BATCH: std::sync::LazyLock<std::sync::Mutex<AvatarBatchSnapshot>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(AvatarBatchSnapshot::default()));

/// Solta a trava do lote, seja qual for o fim.
struct AvatarBatchRunGuard;

impl Drop for AvatarBatchRunGuard {
    fn drop(&mut self) {
        AVATAR_BATCH_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

fn try_begin_avatar_batch() -> Result<AvatarBatchRunGuard, String> {
    if AVATAR_BATCH_RUNNING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("An avatar batch is already running".to_string());
    }
    Ok(AvatarBatchRunGuard)
}

/// Muda o estado e publica o retrato inteiro. Mutex envenenado não derruba o lote.
fn update_avatar_batch(
    app: &tauri::AppHandle,
    f: impl FnOnce(&mut AvatarBatchSnapshot),
) -> AvatarBatchSnapshot {
    let snapshot = match AVATAR_BATCH.lock() {
        Ok(mut state) => {
            f(&mut state);
            state.clone()
        }
        Err(_) => AvatarBatchSnapshot::default(),
    };
    let _ = app.emit("avatar-batch-state", snapshot.clone());
    snapshot
}

#[tauri::command]
fn get_avatar_batch_state() -> Result<AvatarBatchSnapshot, String> {
    Ok(AVATAR_BATCH.lock().map(|s| s.clone()).unwrap_or_default())
}

#[tauri::command]
fn avatar_cancel_batch() -> Result<(), String> {
    AVATAR_BATCH_CANCEL.store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
async fn avatar_apply_batch(
    app: tauri::AppHandle,
    account_store: tauri::State<'_, AccountStore>,
    avatar_store: tauri::State<'_, data::avatars::AvatarStore>,
    user_ids: Vec<i64>,
    avatar_ids: Vec<String>,
) -> Result<AvatarBatchSnapshot, String> {
    use std::sync::atomic::Ordering;

    let _running = try_begin_avatar_batch()?;
    AVATAR_BATCH_CANCEL.store(false, Ordering::SeqCst);

    let user_ids = dedupe_keep_order(user_ids.into_iter().filter(|id| *id > 0).collect());
    let saved = avatar_store.list();
    let avatars: Vec<data::avatars::SavedAvatar> = dedupe_keep_order(avatar_ids)
        .iter()
        .filter_map(|id| saved.iter().find(|a| &a.id == id).cloned())
        .collect();
    if user_ids.is_empty() {
        return Err("Pick an account first".to_string());
    }
    if avatars.is_empty() {
        return Err("No saved avatar selected".to_string());
    }

    let known_ids: Vec<String> = avatars.iter().map(|a| a.id.clone()).collect();
    let plan = assign_avatars(&user_ids, &known_ids, &mut os_random_u64);
    let pacing = ApplyPacing { claim_pause: CLAIM_PAUSE };

    update_avatar_batch(&app, |s| {
        *s = AvatarBatchSnapshot {
            running: true,
            total: plan.len(),
            ..AvatarBatchSnapshot::default()
        };
    });

    for (index, (user_id, avatar_id)) in plan.into_iter().enumerate() {
        let Some(avatar) = avatars.iter().find(|a| a.id == avatar_id) else { continue };
        if index > 0 && !AVATAR_BATCH_CANCEL.load(Ordering::SeqCst) {
            wait_between_accounts(&app, account_pause(os_random_u64())).await;
        }

        // Cancelado no meio do lote: as contas que faltam ficam como estão.
        let result = if AVATAR_BATCH_CANCEL.load(Ordering::SeqCst) {
            account_result(user_id, avatar, "skipped", Some("cancelled".into()), 0, 0)
        } else {
            update_avatar_batch(&app, |s| s.current_user_id = Some(user_id));
            // Cookie direto, sem refresh: um cookie vencido só falha esta conta.
            match get_cookie(&account_store, user_id) {
                Ok(cookie) => {
                    apply_avatar_to_account(&cookie, user_id, avatar, &pacing, &AVATAR_BATCH_CANCEL).await
                }
                Err(e) => account_result(user_id, avatar, "failed", Some(e), 0, 0),
            }
        };

        update_avatar_batch(&app, |s| {
            s.accounts.push(result);
            s.done = s.accounts.len();
            s.current_user_id = None;
        });
    }

    Ok(update_avatar_batch(&app, |s| {
        s.running = false;
        s.current_user_id = None;
    }))
}

// ---- Copiar o avatar de uma conta para várias (ideia 66) -----------------

/// O visual que se copia: as peças (como itens de um avatar salvo) e o que vai
/// junto no `set_avatar` (tipo, escalas e cores do corpo da conta de origem).
struct CopiedLook {
    avatar: data::avatars::SavedAvatar,
    player_avatar_type: Option<String>,
    scales: Option<serde_json::Value>,
    body_colors: Option<serde_json::Value>,
}

impl CopiedLook {
    /// `free`: id do asset → `collectibleItemId`, dos itens oficiais gratuitos.
    /// Peça fora dessa lista entra sem `collectibleItemId`: só é vestida por
    /// quem já a tem (nunca se compra nada).
    fn from_current(source_user_id: i64, current: api::roblox::CurrentAvatar, free: &HashMap<i64, String>) -> Self {
        let mut seen = std::collections::HashSet::new();
        let items = current
            .assets
            .into_iter()
            .filter(|(id, _, _)| seen.insert(*id))
            .map(|(id, type_id, name)| data::avatars::AvatarItemRef {
                id,
                kind: api::roblox::CatalogItemKind::Asset,
                type_id,
                name,
                collectible_item_id: free.get(&id).cloned().unwrap_or_default(),
            })
            .collect();
        CopiedLook {
            avatar: data::avatars::SavedAvatar {
                id: format!("copy-{source_user_id}"),
                name: format!("Avatar of {source_user_id}"),
                items,
                skin_color: None,
            },
            player_avatar_type: current.player_avatar_type,
            scales: current.scales,
            body_colors: current.body_colors,
        }
    }

    fn wear_json(&self, asset_ids: &[i64]) -> serde_json::Value {
        let mut json = serde_json::json!({
            "assets": asset_ids.iter().map(|id| serde_json::json!({ "id": id })).collect::<Vec<_>>(),
        });
        if let Some(kind) = &self.player_avatar_type {
            json["playerAvatarType"] = serde_json::json!(kind);
        }
        if let Some(scales) = &self.scales {
            json["scales"] = scales.clone();
        }
        if let Some(colors) = &self.body_colors {
            json["bodyColors"] = colors.clone();
        }
        json
    }
}

/// Os itens oficiais gratuitos (o mesmo cache do catálogo da página Avatars),
/// por asset id. Sem catálogo, a cópia veste só o que cada conta já tem.
async fn free_asset_index() -> HashMap<i64, String> {
    let items = match avatar_free_catalog().await {
        Ok(items) => items,
        Err(_) => return HashMap::new(),
    };
    items
        .into_iter()
        .filter(|i| i.kind == api::roblox::CatalogItemKind::Asset && !i.collectible_item_id.is_empty())
        .map(|i| (i.id, i.collectible_item_id))
        .collect()
}

/// Veste numa conta o visual copiado: o que ela já tem, o que é gratuito
/// (resgatado de graça, como no lote de avatares) e nada mais.
async fn copy_look_to_account(
    cookie: &str,
    user_id: i64,
    look: &CopiedLook,
    pacing: &ApplyPacing,
    cancel: &std::sync::atomic::AtomicBool,
) -> AvatarAccountResult {
    apply_items_to_account(cookie, user_id, &look.avatar, pacing, cancel, |ids| look.wear_json(ids)).await
}

/// Os alvos da cópia: sem repetidos, sem ids inválidos e sem a própria origem.
fn copy_targets(source_user_id: i64, user_ids: Vec<i64>) -> Vec<i64> {
    dedupe_keep_order(user_ids.into_iter().filter(|id| *id > 0 && *id != source_user_id).collect())
}

#[tauri::command]
async fn avatar_copy_to_accounts(
    app: tauri::AppHandle,
    account_store: tauri::State<'_, AccountStore>,
    source_user_id: i64,
    user_ids: Vec<i64>,
) -> Result<AvatarBatchSnapshot, String> {
    use std::sync::atomic::Ordering;
    let targets = copy_targets(source_user_id, user_ids);
    if targets.is_empty() {
        return Err("Pick an account first".to_string());
    }
    let _running = try_begin_avatar_batch()?;
    AVATAR_BATCH_CANCEL.store(false, Ordering::SeqCst);
    let current = api::roblox::get_current_avatar(source_user_id).await?;
    if current.assets.is_empty() {
        return Err("That account is not wearing anything to copy".to_string());
    }
    let free = free_asset_index().await;
    let look = CopiedLook::from_current(source_user_id, current, &free);
    let pacing = ApplyPacing { claim_pause: CLAIM_PAUSE };
    update_avatar_batch(&app, |s| {
        *s = AvatarBatchSnapshot { running: true, total: targets.len(), ..AvatarBatchSnapshot::default() };
    });
    for (index, user_id) in targets.into_iter().enumerate() {
        if index > 0 && !AVATAR_BATCH_CANCEL.load(Ordering::SeqCst) {
            wait_between_accounts(&app, account_pause(os_random_u64())).await;
        }
        let result = if AVATAR_BATCH_CANCEL.load(Ordering::SeqCst) {
            account_result(user_id, &look.avatar, "skipped", Some("cancelled".into()), 0, 0)
        } else {
            update_avatar_batch(&app, |s| s.current_user_id = Some(user_id));
            // Cookie direto, sem refresh: um cookie vencido só falha esta conta.
            match get_cookie(&account_store, user_id) {
                Ok(cookie) => copy_look_to_account(&cookie, user_id, &look, &pacing, &AVATAR_BATCH_CANCEL).await,
                Err(e) => account_result(user_id, &look.avatar, "failed", Some(e), 0, 0),
            }
        };
        update_avatar_batch(&app, |s| {
            s.accounts.push(result);
            s.done = s.accounts.len();
            s.current_user_id = None;
        });
    }
    Ok(update_avatar_batch(&app, |s| {
        s.running = false;
        s.current_user_id = None;
    }))
}

#[cfg(test)]
mod avatar_batch_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server, mount_csrf};
    use crate::api::roblox::CatalogItemKind;
    use data::avatars::{AvatarItemRef, SavedAvatar};
    use std::collections::HashMap;
    use std::sync::atomic::AtomicBool;
    use wiremock::matchers::{body_partial_json, header, method, path};
    use wiremock::{Mock, MockGuard, Request, ResponseTemplate};

    fn xorshift(seed: u64) -> impl FnMut() -> u64 {
        let mut x = seed;
        move || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x
        }
    }

    fn ids(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    /// Entre uma conta e a próxima, dezenas de segundos sorteados.
    #[test]
    fn the_pause_between_accounts_is_random_and_tens_of_seconds() {
        assert_eq!(account_pause(0), ACCOUNT_PAUSE_MIN);
        assert_eq!(account_pause(40), ACCOUNT_PAUSE_MAX);
        let mut next = xorshift(7);
        for _ in 0..200 {
            let pause = account_pause(next());
            assert!((ACCOUNT_PAUSE_MIN..=ACCOUNT_PAUSE_MAX).contains(&pause), "{pause:?}");
        }
        assert!(ACCOUNT_PAUSE_MIN >= Duration::from_secs(20));
    }

    /// Os dois lotes (distribuir avatares e copiar um visual) esperam antes
    /// de cada conta menos a primeira, e o cancelamento pula a espera.
    #[test]
    fn both_batches_pause_before_every_account_but_the_first() {
        let src = include_str!("avatar_batch.rs");
        let production = &src[..src.find(concat!("mod avatar_batch", "_tests {")).unwrap()];
        for start in ["async fn avatar_apply_batch(", "async fn avatar_copy_to_accounts("] {
            let body = &production[production.find(start).expect(start)..];
            let body = &body[..body.find("
}
").unwrap()];
            let pause = body.find("wait_between_accounts(").expect("pauses");
            assert!(pause < body.find("get_cookie(").unwrap(), "{start}: before the account is touched");
            assert!(body.contains("if index > 0 && !AVATAR_BATCH_CANCEL"), "{start}");
        }
    }

    #[test]
    fn assign_spreads_before_repeating() {
        let mut rng = xorshift(0x9E37_79B9_7F4A_7C15);

        // 5 contas, 2 avatares: 3 + 2, e toda conta aparece uma vez.
        let users = [10, 20, 30, 40, 50];
        let picked = assign_avatars(&users, &ids(&["a", "b"]), &mut rng);
        assert_eq!(picked.len(), 5);
        let got_users: Vec<i64> = picked.iter().map(|(u, _)| *u).collect();
        assert_eq!(got_users, users.to_vec());
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for (_, a) in &picked {
            *counts.entry(a.as_str()).or_default() += 1;
        }
        let mut sorted: Vec<usize> = counts.values().copied().collect();
        sorted.sort();
        assert_eq!(sorted, vec![2, 3]);

        // 2 contas, 3 avatares: dois avatares diferentes.
        for seed in 1..40u64 {
            let mut rng = xorshift(seed.wrapping_mul(0x2545_F491_4F6C_DD1D) | 1);
            let picked = assign_avatars(&[1, 2], &ids(&["a", "b", "c"]), &mut rng);
            assert_eq!(picked.len(), 2);
            assert_ne!(picked[0].1, picked[1].1, "seed {seed}");
        }

        // Sem avatares, nada a distribuir.
        assert!(assign_avatars(&[1, 2], &[], &mut rng).is_empty());
    }

    #[test]
    fn wear_json_sets_r15_assets_and_skin() {
        let json = build_wear_json(&[11, 22], Some(1030));
        assert_eq!(json["playerAvatarType"], "R15");
        assert_eq!(json["assets"], serde_json::json!([{ "id": 11 }, { "id": 22 }]));
        for part in [
            "headColorId",
            "torsoColorId",
            "rightArmColorId",
            "leftArmColorId",
            "rightLegColorId",
            "leftLegColorId",
        ] {
            assert_eq!(json["bodyColors"][part], 1030, "{part}");
        }

        let plain = build_wear_json(&[11], None);
        assert!(plain.get("bodyColors").is_none());
    }

    fn item(id: i64, kind: CatalogItemKind) -> AvatarItemRef {
        AvatarItemRef {
            id,
            kind,
            type_id: 8,
            name: format!("item {id}"),
            collectible_item_id: format!("col-{id}"),
        }
    }

    fn avatar(items: Vec<AvatarItemRef>, skin: Option<i64>) -> SavedAvatar {
        SavedAvatar { id: "av".into(), name: "Av".into(), items, skin_color: skin }
    }

    fn no_pause() -> ApplyPacing {
        ApplyPacing { claim_pause: Duration::ZERO }
    }

    async fn mount_owned(token: &str, user: i64, kind: &str, id: i64, owned: bool) {
        Mock::given(method("GET"))
            .and(path(mock_path("inventory", &format!("/v1/users/{user}/items/{kind}/{id}/is-owned"))))
            .and(header("cookie", cookie_of(token)))
            .respond_with(ResponseTemplate::new(200).set_body_string(owned.to_string()))
            .mount(mock_server().await)
            .await;
    }

    async fn mount_details(collectible: &str, price: i64) {
        Mock::given(method("POST"))
            .and(path(mock_path("apis", "/marketplace-items/v1/items/details")))
            .and(body_partial_json(serde_json::json!({ "itemIds": [collectible] })))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!([{
                "collectibleItemId": collectible,
                "collectibleProductId": format!("prod-{collectible}"),
                "price": price,
                "creatorId": 1
            }])))
            .mount(mock_server().await)
            .await;
    }

    async fn mount_purchase(token: &str, collectible: &str, response: ResponseTemplate, times: u64) -> MockGuard {
        Mock::given(method("POST"))
            .and(path(mock_path("apis", &format!("/marketplace-sales/v1/item/{collectible}/purchase-item"))))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .expect(times)
            .mount_as_scoped(mock_server().await)
            .await
    }

    /// O que `set_avatar` chama além do wearing: tipo de avatar e cores.
    async fn mount_wear_side_endpoints(token: &str) {
        for endpoint in ["/v1/avatar/set-player-avatar-type", "/v1/avatar/set-body-colors"] {
            Mock::given(method("POST"))
                .and(path(mock_path("avatar", endpoint)))
                .and(header("cookie", cookie_of(token)))
                .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
                .mount(mock_server().await)
                .await;
        }
    }

    /// `expected = None` => o wearing não pode ser chamado.
    async fn mount_wearing(token: &str, expected: Option<Vec<i64>>) -> MockGuard {
        mount_wearing_replying(
            token,
            expected,
            ResponseTemplate::new(200).set_body_json(serde_json::json!({})),
        )
        .await
    }

    async fn mount_wearing_replying(
        token: &str,
        expected: Option<Vec<i64>>,
        response: ResponseTemplate,
    ) -> MockGuard {
        let wanted = expected.clone();
        Mock::given(method("POST"))
            .and(path(mock_path("avatar", "/v2/avatar/set-wearing-assets")))
            .and(header("cookie", cookie_of(token)))
            .and(move |req: &Request| match &wanted {
                None => true,
                Some(ids) => {
                    let body: serde_json::Value =
                        serde_json::from_slice(&req.body).unwrap_or_default();
                    let want: Vec<serde_json::Value> =
                        ids.iter().map(|id| serde_json::json!({ "id": id })).collect();
                    body["assets"] == serde_json::Value::Array(want)
                }
            })
            .respond_with(response)
            .expect(if expected.is_some() { 1 } else { 0 })
            .mount_as_scoped(mock_server().await)
            .await
    }

    #[tokio::test]
    async fn apply_skips_items_already_owned() {
        let token = "avb-owned";
        mock_server().await;
        mount_csrf(token, "csrf-avb-owned").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 601, "Asset", 910_001, true).await;
        let purchase = mount_purchase(token, "col-910001", ResponseTemplate::new(200), 0).await;
        let wearing = mount_wearing(token, Some(vec![910_001])).await;

        let result = apply_avatar_to_account(
            token,
            601,
            &avatar(vec![item(910_001, CatalogItemKind::Asset)], Some(1030)),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await;

        assert_eq!(result.status, "ok", "{result:?}");
        assert_eq!((result.claimed, result.missing), (0, 0));
        drop((purchase, wearing));
    }

    #[tokio::test]
    async fn apply_claims_a_free_item_then_wears_it() {
        let token = "avb-claim";
        mock_server().await;
        mount_csrf(token, "csrf-avb-claim").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 602, "Asset", 910_011, false).await;
        mount_details("col-910011", 0).await;
        let purchase = mount_purchase(
            token,
            "col-910011",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "purchased": true })),
            1,
        )
        .await;
        let wearing = mount_wearing(token, Some(vec![910_011])).await;

        let result = apply_avatar_to_account(
            token,
            602,
            &avatar(vec![item(910_011, CatalogItemKind::Asset)], None),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await;

        assert_eq!(result.status, "ok", "{result:?}");
        assert_eq!((result.claimed, result.missing), (1, 0));
        drop((purchase, wearing));
    }

    #[tokio::test]
    async fn apply_never_claims_a_paid_item() {
        let token = "avb-paid";
        mock_server().await;
        mount_csrf(token, "csrf-avb-paid").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 603, "Asset", 910_021, false).await;
        mount_owned(token, 603, "Asset", 910_022, true).await;
        mount_details("col-910021", 5).await;
        let purchase = mount_purchase(token, "col-910021", ResponseTemplate::new(200), 0).await;
        let wearing = mount_wearing(token, Some(vec![910_022])).await;

        let result = apply_avatar_to_account(
            token,
            603,
            &avatar(
                vec![item(910_021, CatalogItemKind::Asset), item(910_022, CatalogItemKind::Asset)],
                None,
            ),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await;

        assert_eq!(result.status, "ok", "{result:?}");
        assert_eq!((result.claimed, result.missing), (0, 1));
        drop((purchase, wearing));
    }

    #[tokio::test]
    async fn apply_stops_the_account_on_a_challenge() {
        let token = "avb-challenge";
        mock_server().await;
        mount_csrf(token, "csrf-avb-challenge").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 604, "Asset", 910_031, false).await;
        mount_owned(token, 604, "Asset", 910_032, true).await;
        mount_details("col-910031", 0).await;
        let purchase = mount_purchase(
            token,
            "col-910031",
            ResponseTemplate::new(403)
                .insert_header("rblx-challenge-id", "x")
                .insert_header("rblx-challenge-type", "captcha"),
            1,
        )
        .await;
        let wearing = mount_wearing(token, None).await;

        let result = apply_avatar_to_account(
            token,
            604,
            &avatar(
                vec![item(910_031, CatalogItemKind::Asset), item(910_032, CatalogItemKind::Asset)],
                None,
            ),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await;

        assert_eq!(result.status, "skipped", "{result:?}");
        assert_eq!(result.reason.as_deref(), Some("challenge"));
        drop((purchase, wearing));
    }

    #[tokio::test]
    async fn apply_expands_bundles_into_their_assets() {
        let token = "avb-bundle";
        mock_server().await;
        mount_csrf(token, "csrf-avb-bundle").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 605, "Bundle", 920_001, true).await;
        mount_owned(token, 605, "Asset", 910_041, true).await;
        Mock::given(method("GET"))
            .and(path(mock_path("catalog", "/v1/bundles/920001/details")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "items": [
                    { "id": 920_101, "type": "Asset" },
                    { "id": 920_102, "type": "UserOutfit" },
                    { "id": 920_103, "type": "Asset" }
                ]
            })))
            .mount(mock_server().await)
            .await;
        let wearing = mount_wearing(token, Some(vec![920_101, 920_103, 910_041])).await;

        let result = apply_avatar_to_account(
            token,
            605,
            &avatar(
                vec![item(920_001, CatalogItemKind::Bundle), item(910_041, CatalogItemKind::Asset)],
                None,
            ),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await;

        assert_eq!(result.status, "ok", "{result:?}");
        drop(wearing);
    }

    #[tokio::test]
    async fn apply_with_nothing_wearable_fails_without_wearing() {
        let token = "avb-nothing";
        mock_server().await;
        mount_csrf(token, "csrf-avb-nothing").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 606, "Asset", 910_051, false).await;
        mount_details("col-910051", 5).await;
        let wearing = mount_wearing(token, None).await;

        let result = apply_avatar_to_account(
            token,
            606,
            &avatar(vec![item(910_051, CatalogItemKind::Asset)], None),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await;

        assert_eq!(result.status, "failed", "{result:?}");
        assert_eq!(result.reason.as_deref(), Some("nothing to wear"));
        assert_eq!(result.missing, 1);
        drop(wearing);
    }

    #[tokio::test]
    async fn apply_honours_a_cancel_before_touching_anything() {
        let token = "avb-cancel";
        mock_server().await;
        let wearing = mount_wearing(token, None).await;

        let result = apply_avatar_to_account(
            token,
            607,
            &avatar(vec![item(910_061, CatalogItemKind::Asset)], None),
            &no_pause(),
            &AtomicBool::new(true),
        )
        .await;

        assert_eq!(result.status, "skipped", "{result:?}");
        assert_eq!(result.reason.as_deref(), Some("cancelled"));
        drop(wearing);
    }

    async fn apply_owned_assets(token: &str, user: i64, assets: &[i64]) -> AvatarAccountResult {
        apply_avatar_to_account(
            token,
            user,
            &avatar(assets.iter().map(|id| item(*id, CatalogItemKind::Asset)).collect(), None),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await
    }

    /// Asset que o Roblox recusou no `set-wearing-assets` não foi vestido: conta
    /// em `missing`, e o resto da conta segue "ok".
    #[tokio::test]
    async fn apply_counts_assets_roblox_refused_as_missing() {
        let token = "avb-invalid-some";
        mock_server().await;
        mount_csrf(token, "csrf-avb-invalid-some").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 608, "Asset", 910_071, true).await;
        mount_owned(token, 608, "Asset", 910_072, true).await;
        let wearing = mount_wearing_replying(
            token,
            Some(vec![910_071, 910_072]),
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "invalidAssetIds": [910_072] })),
        )
        .await;

        let result = apply_owned_assets(token, 608, &[910_071, 910_072]).await;

        assert_eq!(result.status, "ok", "{result:?}");
        assert_eq!((result.claimed, result.missing), (0, 1));
        drop(wearing);
    }

    /// Nenhum asset vestido = a conta não mudou: "failed", não "ok".
    #[tokio::test]
    async fn apply_fails_when_roblox_refuses_every_asset() {
        let token = "avb-invalid-all";
        mock_server().await;
        mount_csrf(token, "csrf-avb-invalid-all").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 609, "Asset", 910_081, true).await;
        let wearing = mount_wearing_replying(
            token,
            Some(vec![910_081]),
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "invalidAssetIds": [910_081] })),
        )
        .await;

        let result = apply_owned_assets(token, 609, &[910_081]).await;

        assert_eq!(result.status, "failed", "{result:?}");
        assert_eq!(result.reason.as_deref(), Some("Roblox refused every asset"));
        assert_eq!(result.missing, 1);
        drop(wearing);
    }

    /// `set-wearing-assets` respondendo erro não pode virar "Applied".
    #[tokio::test]
    async fn apply_fails_when_the_wearing_call_is_refused() {
        let token = "avb-wear-refused";
        mock_server().await;
        mount_csrf(token, "csrf-avb-wear-refused").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 610, "Asset", 910_091, true).await;
        let wearing =
            mount_wearing_replying(token, Some(vec![910_091]), ResponseTemplate::new(400)).await;

        let result = apply_owned_assets(token, 610, &[910_091]).await;

        assert_eq!(result.status, "failed", "{result:?}");
        assert_eq!(result.reason.as_deref(), Some("Failed to wear assets (status 400)"));
        drop(wearing);
    }

    fn bundle_item(id: i64, bundle_type: i64) -> AvatarItemRef {
        AvatarItemRef { type_id: bundle_type, ..item(id, CatalogItemKind::Bundle) }
    }

    async fn mount_bundle(id: i64, assets: serde_json::Value) {
        Mock::given(method("GET"))
            .and(path(mock_path("catalog", &format!("/v1/bundles/{id}/details"))))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "items": assets })))
            .mount(mock_server().await)
            .await;
    }

    /// Pacote de corpo e cabeça dinâmica trazem, os dois, uma cabeça (asset
    /// type 17). Para a mesma parte, vale a do pacote de cabeça; o resto do
    /// corpo (tronco) fica.
    #[tokio::test]
    async fn apply_prefers_the_head_bundle_over_the_body_bundle_for_the_same_part() {
        let token = "avb-head-wins";
        mock_server().await;
        mount_csrf(token, "csrf-avb-head-wins").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 611, "Bundle", 920_011, true).await;
        mount_owned(token, 611, "Bundle", 920_012, true).await;
        mount_bundle(
            920_011,
            serde_json::json!([
                { "id": 920_111, "type": "Asset", "assetType": 17 },
                { "id": 920_112, "type": "Asset", "assetType": 27 },
                { "id": 920_113, "type": "UserOutfit" }
            ]),
        )
        .await;
        mount_bundle(
            920_012,
            serde_json::json!([
                { "id": 920_121, "type": "Asset", "assetType": 17 },
                { "id": 920_122, "type": "Asset", "assetType": 79 }
            ]),
        )
        .await;
        let wearing = mount_wearing(token, Some(vec![920_112, 920_121, 920_122])).await;

        let result = apply_avatar_to_account(
            token,
            611,
            &avatar(vec![bundle_item(920_011, 1), bundle_item(920_012, 4)], None),
            &no_pause(),
            &AtomicBool::new(false),
        )
        .await;

        assert_eq!(result.status, "ok", "{result:?}");
        drop(wearing);
    }

    /// Cancelar enquanto o resgate se prepara (pausa de 7 s, detalhes) não
    /// deixa o pedido sair: a flag é olhada de novo logo antes do resgate. Aqui
    /// o Cancel chega durante a consulta de detalhes, com pausa zero.
    #[tokio::test]
    async fn apply_rechecks_cancel_right_before_a_claim() {
        let token = "avb-cancel-claim";
        mock_server().await;
        mount_csrf(token, "csrf-avb-cancel-claim").await;
        mount_wear_side_endpoints(token).await;
        mount_owned(token, 612, "Asset", 910_111, false).await;
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        Mock::given(method("POST"))
            .and(path(mock_path("apis", "/marketplace-items/v1/items/details")))
            .and(body_partial_json(serde_json::json!({ "itemIds": ["col-910111"] })))
            .respond_with(move |_: &Request| {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
                ResponseTemplate::new(200).set_body_json(serde_json::json!([{
                    "collectibleItemId": "col-910111",
                    "collectibleProductId": "prod-col-910111",
                    "price": 0,
                    "creatorId": 1
                }]))
            })
            .mount(mock_server().await)
            .await;
        let purchase = mount_purchase(
            token,
            "col-910111",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "purchased": true })),
            0,
        )
        .await;
        let wearing = mount_wearing(token, None).await;

        let result = apply_avatar_to_account(
            token,
            612,
            &avatar(vec![item(910_111, CatalogItemKind::Asset)], None),
            &no_pause(),
            &cancel,
        )
        .await;

        assert_eq!(result.status, "skipped", "{result:?}");
        assert_eq!(result.reason.as_deref(), Some("cancelled"));
        drop((purchase, wearing));
    }

    // ---- Copiar o avatar de uma conta para várias ----

    fn current(assets: &[(i64, i64)]) -> api::roblox::CurrentAvatar {
        api::roblox::CurrentAvatar {
            assets: assets.iter().map(|&(id, t)| (id, t, format!("asset {id}"))).collect(),
            player_avatar_type: Some("R6".into()),
            scales: Some(serde_json::json!({ "height": 1.05, "width": 1.0 })),
            body_colors: Some(serde_json::json!({ "headColorId": 1001, "torsoColorId": 194 })),
        }
    }

    #[test]
    fn the_copy_never_goes_to_the_source_and_never_twice() {
        assert_eq!(copy_targets(5, vec![5, 6, 6, 0, -1, 7]), vec![6, 7]);
    }

    /// Só os itens oficiais gratuitos ganham `collectibleItemId` (resgate de
    /// graça); o resto só é vestido por quem já tem. O visual leva o tipo, as
    /// escalas e as cores da conta de origem.
    #[test]
    fn the_copied_look_marks_only_free_items_as_claimable_and_keeps_the_body() {
        let free: HashMap<i64, String> = [(11, "col-11".to_string())].into_iter().collect();
        let look = CopiedLook::from_current(5, current(&[(11, 8), (22, 41), (11, 8)]), &free);
        let items: Vec<(i64, &str)> = look.avatar.items.iter().map(|i| (i.id, i.collectible_item_id.as_str())).collect();
        assert_eq!(items, vec![(11, "col-11"), (22, "")]);
        let json = look.wear_json(&[11]);
        assert_eq!(json["assets"], serde_json::json!([{ "id": 11 }]));
        assert_eq!(json["playerAvatarType"], "R6");
        assert_eq!(json["scales"]["height"], 1.05);
        assert_eq!(json["bodyColors"]["headColorId"], 1001);
    }

    /// A conta veste o que já tem; peça paga que ela não tem fica de fora e
    /// nenhum pedido de compra sai.
    #[tokio::test]
    async fn copying_wears_what_the_account_owns_and_never_buys() {
        let token = "avb-copy";
        mock_server().await;
        mount_csrf(token, "csrf-avb-copy").await;
        mount_wear_side_endpoints(token).await;
        Mock::given(method("POST"))
            .and(path(mock_path("avatar", "/v1/avatar/set-scales")))
            .and(header("cookie", cookie_of(token)))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
            .mount(mock_server().await)
            .await;
        mount_owned(token, 701, "Asset", 920_001, true).await;
        mount_owned(token, 701, "Asset", 920_002, false).await;
        let wearing = mount_wearing(token, Some(vec![920_001])).await;

        let look = CopiedLook::from_current(700, current(&[(920_001, 8), (920_002, 41)]), &HashMap::new());
        let result = copy_look_to_account(token, 701, &look, &no_pause(), &AtomicBool::new(false)).await;

        assert_eq!(result.status, "ok", "{result:?}");
        assert_eq!((result.claimed, result.missing), (0, 1));
        let purchases = mock_server()
            .await
            .received_requests()
            .await
            .unwrap_or_default()
            .iter()
            .filter(|r| {
                r.url.path().contains("purchase-item")
                    && r.headers.get("cookie").map(|c| c.as_bytes() == cookie_of(token).as_bytes()).unwrap_or(false)
            })
            .count();
        assert_eq!(purchases, 0, "copying never buys anything");
        drop(wearing);
    }
}

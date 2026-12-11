// Actions › "Make Friends" (mesh/estrela) com várias contas. **Grátis e PRO**
// desde 03/12/2026 (decisão do dono; nasceu PRO em 13/11/2026,
// `batch_actions`): compila nas duas builds e não pergunta à licença. O
// "Send friend request" de uma conta só (`send_friend_request`) fica em
// account_api.rs. Ver docs/features/accounts.md ("Fazer amizades").

/// One linking run at a time: the UI can remount and start a second batch,
/// doubling requests and the rate-limit/captcha risk.
static FRIEND_LINK_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Releases the friend-linking lock when the run ends, however it ends.
struct FriendLinkRunGuard;

impl Drop for FriendLinkRunGuard {
    fn drop(&mut self) {
        FRIEND_LINK_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Takes the friend-linking lock, or reports that a run is already in progress.
fn try_begin_friend_link() -> Result<FriendLinkRunGuard, String> {
    if FRIEND_LINK_RUNNING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("Já existe uma vinculação de amizades em andamento.".to_string());
    }
    Ok(FriendLinkRunGuard)
}

/// Most pairs a mesh may send (10 accounts). The mesh grows n², and new
/// accounts sending dozens of requests get locked (investigação das contas
/// trancadas, 06/12/2026). Star is unchanged.
const MAX_MESH_PAIRS: usize = 45;

/// The unordered pairs to link.
///
/// - `mesh`: every combination of the selected accounts, up to `MAX_MESH_PAIRS`.
/// - `star`: every account paired only with `main_user_id`.
fn build_friend_pairs(
    ids: &[i64],
    mode: &str,
    main_user_id: Option<i64>,
) -> Result<Vec<(i64, i64)>, String> {
    match mode.trim().to_ascii_lowercase().as_str() {
        "mesh" => {
            let mut out = Vec::new();
            for i in 0..ids.len() {
                for j in (i + 1)..ids.len() {
                    out.push((ids[i], ids[j]));
                }
            }
            if out.len() > MAX_MESH_PAIRS {
                return Err(format!(
                    "Mesh with {} accounts makes {} pairs; the most is {} (10 accounts). Pick fewer accounts or use Star.",
                    ids.len(),
                    out.len(),
                    MAX_MESH_PAIRS
                ));
            }
            Ok(out)
        }
        "star" => {
            let main = main_user_id
                .filter(|m| ids.contains(m))
                .ok_or_else(|| "Star mode requires a main account within the selection.".to_string())?;
            Ok(ids
                .iter()
                .copied()
                .filter(|&id| id != main)
                .map(|id| (main, id))
                .collect())
        }
        other => Err(format!("Unknown mode: {}", other)),
    }
}

/// Delay between friend requests: the explicit argument wins, else the
/// `Friends/RequestDelayMs` setting, else 2.5s. Clamped to a sane range so a
/// misconfigured value cannot hammer (or stall) the endpoint.
fn resolve_friend_delay_ms(explicit: Option<u64>, setting: Option<i64>) -> u64 {
    explicit
        .or_else(|| setting.and_then(|v| u64::try_from(v).ok()))
        .unwrap_or(2500)
        .clamp(500, 60_000)
}

/// True when either side already lists the other as a friend. Checking both
/// directions keeps a one-sided fetch failure from re-sending requests.
fn friend_sets_contain(
    sets: &std::collections::HashMap<i64, std::collections::HashSet<i64>>,
    a: i64,
    b: i64,
) -> bool {
    sets.get(&a).map(|s| s.contains(&b)).unwrap_or(false)
        || sets.get(&b).map(|s| s.contains(&a)).unwrap_or(false)
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct FriendLinkResult {
    pairs_total: usize,
    already_friends: usize,
    attempted: usize,
    verified_ok: usize,
    failed: usize,
    requests_sent: usize,
    errors: Vec<String>,
}

/// Estado de **uma conta** dentro de uma vinculação de amizades.
///
/// O progresso antigo era só `{phase, done, total}`, e na fase de envio o
/// `done` contava **pares**, não contas: não dava para dizer quais contas já
/// terminaram, qual está sendo processada e qual deu erro. O erro tampouco era
/// atribuível — vinha como a string `"a->b: msg"`.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FriendLinkAccount {
    user_id: i64,
    /// `pending` | `processing` | `done` | `failed`
    state: String,
    error: Option<String>,
}

/// Retrato completo da operação, como o `launch-queue` faz: o backend guarda o
/// estado e reemite o payload inteiro a cada mudança, e a UI só substitui. Sem
/// isso, a tela que remonta no meio perde o progresso até o próximo evento.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct FriendLinkSnapshot {
    active: bool,
    /// `idle` | `checking` | `linking` | `verifying` | `done`
    phase: String,
    /// Contas que já terminaram (concluídas ou com erro).
    processed: usize,
    total: usize,
    accounts: Vec<FriendLinkAccount>,
    mode: String,
    main_user_id: Option<i64>,
}

/// Núcleo puro do acompanhamento: nada de `AppHandle` aqui, para os testes não
/// precisarem de um app Tauri (mesma divisão do `LaunchQueue`).
#[derive(Debug, Default)]
struct FriendLinkRun {
    active: bool,
    phase: String,
    mode: String,
    main_user_id: Option<i64>,
    /// Ordem da seleção, para a lista não dançar entre um evento e outro.
    order: Vec<i64>,
    states: std::collections::HashMap<i64, (String, Option<String>)>,
    /// Pares que ainda faltam para a conta terminar.
    pending_pairs: std::collections::HashMap<i64, usize>,
}

impl FriendLinkRun {
    fn start(&mut self, ids: &[i64], mode: &str, main_user_id: Option<i64>) {
        self.active = true;
        self.phase = "checking".to_string();
        self.mode = mode.to_string();
        self.main_user_id = main_user_id;
        self.order = ids.to_vec();
        self.states = ids
            .iter()
            .map(|&id| (id, ("pending".to_string(), None)))
            .collect();
        self.pending_pairs.clear();
    }

    fn set_phase(&mut self, phase: &str) {
        self.phase = phase.to_string();
    }

    /// Estado de uma conta, **sem** rebaixar quem já terminou: a fase de
    /// verificação passa por todas as contas de novo, e marcar "processando"
    /// em quem já falhou apagaria o erro.
    fn set_state(&mut self, user_id: i64, state: &str) {
        if let Some(entry) = self.states.get_mut(&user_id) {
            if entry.0 == "done" || entry.0 == "failed" {
                return;
            }
            entry.0 = state.to_string();
        }
    }

    fn fail(&mut self, user_id: i64, error: String) {
        if let Some(entry) = self.states.get_mut(&user_id) {
            entry.0 = "failed".to_string();
            if entry.1.is_none() {
                entry.1 = Some(error);
            }
        }
    }

    /// Quantos pares faltam para cada conta. Conta sem par nenhum (já amiga de
    /// todo mundo) termina aqui mesmo — não teria evento que a concluísse.
    fn plan_pairs(&mut self, needed: &[(i64, i64)]) {
        self.pending_pairs.clear();
        for &(a, b) in needed {
            *self.pending_pairs.entry(a).or_insert(0) += 1;
            *self.pending_pairs.entry(b).or_insert(0) += 1;
        }
        let sem_par: Vec<i64> = self
            .order
            .iter()
            .copied()
            .filter(|id| !self.pending_pairs.contains_key(id))
            .collect();
        for id in sem_par {
            self.set_state(id, "done");
        }
    }

    fn pair_started(&mut self, a: i64, b: i64) {
        self.set_state(a, "processing");
        self.set_state(b, "processing");
    }

    /// Fecha um par. O erro é atribuído a quem **enviou** o pedido que falhou:
    /// é o cookie/CSRF daquela conta que não funcionou.
    fn pair_finished(&mut self, a: i64, b: i64, error_ab: Option<String>, error_ba: Option<String>) {
        if let Some(e) = error_ab {
            self.fail(a, e);
        }
        if let Some(e) = error_ba {
            self.fail(b, e);
        }
        for id in [a, b] {
            let restante = self.pending_pairs.entry(id).or_insert(0);
            *restante = restante.saturating_sub(1);
            if *restante == 0 {
                self.set_state(id, "done");
            }
        }
    }

    /// O par não virou amizade na verificação, mesmo sem erro no envio.
    fn pair_not_verified(&mut self, a: i64, b: i64, motivo: &str) {
        self.fail(a, motivo.to_string());
        self.fail(b, motivo.to_string());
    }

    fn finish(&mut self) {
        self.active = false;
        self.phase = "done".to_string();
        let restantes: Vec<i64> = self.order.clone();
        for id in restantes {
            self.set_state(id, "done");
        }
    }

    fn processed(&self) -> usize {
        self.order
            .iter()
            .filter(|id| {
                self.states
                    .get(id)
                    .map(|(state, _)| state == "done" || state == "failed")
                    .unwrap_or(false)
            })
            .count()
    }

    fn snapshot(&self) -> FriendLinkSnapshot {
        FriendLinkSnapshot {
            active: self.active,
            phase: if self.phase.is_empty() { "idle".to_string() } else { self.phase.clone() },
            processed: self.processed(),
            total: self.order.len(),
            accounts: self
                .order
                .iter()
                .map(|id| {
                    let (state, error) = self
                        .states
                        .get(id)
                        .cloned()
                        .unwrap_or_else(|| ("pending".to_string(), None));
                    FriendLinkAccount { user_id: *id, state, error }
                })
                .collect(),
            mode: self.mode.clone(),
            main_user_id: self.main_user_id,
        }
    }
}

static FRIEND_LINK: std::sync::LazyLock<std::sync::Mutex<FriendLinkRun>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(FriendLinkRun::default()));

/// Muda o estado e publica o retrato inteiro. Mutex envenenado não pode
/// derrubar a vinculação: o acompanhamento é informativo.
fn update_friend_link(app: &tauri::AppHandle, f: impl FnOnce(&mut FriendLinkRun)) {
    let snapshot = {
        let Ok(mut run) = FRIEND_LINK.lock() else { return };
        f(&mut run);
        run.snapshot()
    };
    let _ = app.emit("friend-link-state", snapshot);
}

/// Retrato atual, para a tela que abre (ou remonta) no meio da operação.
#[tauri::command]
fn get_friend_link_state() -> FriendLinkSnapshot {
    FRIEND_LINK
        .lock()
        .map(|run| run.snapshot())
        .unwrap_or_else(|_| FriendLinkRun::default().snapshot())
}

/// Best-effort fetch of an account's current friend IDs (empty on failure, so a
/// lookup error never causes us to skip a pair we should have linked).
///
/// Deliberately not wrapped in `run_with_session_retry`: its recovery signs the
/// account out of every session (killing running clients) — far too costly
/// for a read whose failure is already tolerated.
async fn fetch_friend_set(state: &AccountStore, user_id: i64) -> std::collections::HashSet<i64> {
    let Ok(cookie) = get_cookie(state, user_id) else {
        return Default::default();
    };
    api::roblox::get_friend_ids(&cookie, user_id)
        .await
        .map(|ids| ids.into_iter().collect())
        .unwrap_or_default()
}

/// Sends one directed friend request (source -> target) reusing a cached cookie
/// and CSRF token for the source account. On a stale CSRF (403) it refetches
/// the token and retries once. An invalidated session (401) is reported, not
/// "repaired": the refresh signs out every session, closing running clients.
async fn send_directed_friend(
    state: &AccountStore,
    cookies: &mut std::collections::HashMap<i64, String>,
    csrfs: &mut std::collections::HashMap<i64, String>,
    source: i64,
    target: i64,
) -> Result<(), String> {
    if !cookies.contains_key(&source) {
        cookies.insert(source, get_cookie(state, source)?);
    }
    if !csrfs.contains_key(&source) {
        let cookie = cookies[&source].clone();
        let token = api::auth::get_csrf_token(&cookie).await?;
        csrfs.insert(source, token);
    }

    let cookie = cookies[&source].clone();
    let csrf = csrfs[&source].clone();
    let err = match api::roblox::send_friend_request_with_csrf(&cookie, &csrf, target).await {
        Ok(()) => return Ok(()),
        Err(e) => e,
    };

    let lower = err.to_ascii_lowercase();
    // Stale CSRF token → refetch and retry once.
    if lower.contains("token validation") || lower.contains("status 403") {
        let token = api::auth::get_csrf_token(&cookie).await?;
        csrfs.insert(source, token.clone());
        return api::roblox::send_friend_request_with_csrf(&cookie, &token, target).await;
    }
    if is_auth_session_error(&err) {
        return Err(format!("{} (sessão inválida — refaça o login da conta)", err));
    }
    Err(err)
}

/// Makes the selected accounts friends with each other.
///
/// - `mode = "mesh"`: every unordered pair of selected accounts.
/// - `mode = "star"`: every account paired only with `main_user_id`.
///
/// Pipeline: (1) fetch each account's friend list once and skip pairs already
/// friends; (2) for each remaining pair send A->B and B->A (mutual pending
/// requests auto-become a friendship — no accept endpoint needed), reusing one
/// CSRF token per source; (3) re-fetch friend lists and verify which pairs
/// actually formed. Progress is emitted via the `friend-link-state` event, with
/// one entry per account (the old `{phase, done, total}` counted **pairs** in the
/// linking phase, so it could not say which accounts were finished).
#[tauri::command]
async fn make_selected_friends(
    app: tauri::AppHandle,
    user_ids: Vec<i64>,
    settings: tauri::State<'_, SettingsStore>,
    state: tauri::State<'_, AccountStore>,
    mode: String,
    main_user_id: Option<i64>,
    delay_ms: Option<u64>,
) -> Result<FriendLinkResult, String> {
    let _running = try_begin_friend_link()?;

    let ids = dedupe_friend_ids(user_ids);
    if ids.len() < 2 {
        return Err("Select at least 2 accounts.".to_string());
    }

    let pairs = build_friend_pairs(&ids, &mode, main_user_id)?;

    let resolved_delay =
        resolve_friend_delay_ms(delay_ms, settings.get_int("Friends", "RequestDelayMs"));
    let delay = std::time::Duration::from_millis(resolved_delay);
    let store = state.inner();

    // ── Phase 1: fetch current friends of each involved account (dedupe). ──
    update_friend_link(&app, |run| run.start(&ids, &mode, main_user_id));
    let mut friend_sets: std::collections::HashMap<i64, std::collections::HashSet<i64>> =
        std::collections::HashMap::new();
    for &uid in ids.iter() {
        update_friend_link(&app, |run| run.set_state(uid, "processing"));
        friend_sets.insert(uid, fetch_friend_set(store, uid).await);
        update_friend_link(&app, |run| run.set_state(uid, "pending"));
    }

    let needed: Vec<(i64, i64)> = pairs
        .iter()
        .copied()
        .filter(|&(a, b)| !friend_sets_contain(&friend_sets, a, b))
        .collect();
    let already_friends = pairs.len() - needed.len();

    // ── Phase 2: send the requests (both directions), reusing CSRF per source. ──
    let mut cookies: std::collections::HashMap<i64, String> = std::collections::HashMap::new();
    let mut csrfs: std::collections::HashMap<i64, String> = std::collections::HashMap::new();
    let mut requests_sent = 0usize;
    let mut errors: Vec<String> = Vec::new();

    update_friend_link(&app, |run| {
        run.set_phase("linking");
        run.plan_pairs(&needed);
    });
    for (idx, &(a, b)) in needed.iter().enumerate() {
        update_friend_link(&app, |run| run.pair_started(a, b));

        requests_sent += 1;
        let mut error_ab: Option<String> = None;
        if let Err(e) = send_directed_friend(store, &mut cookies, &mut csrfs, a, b).await {
            if errors.len() < 20 {
                errors.push(format!("{}->{}: {}", a, b, e));
            }
            error_ab = Some(e);
        }
        if delay > std::time::Duration::ZERO {
            tokio::time::sleep(delay).await;
        }

        requests_sent += 1;
        let mut error_ba: Option<String> = None;
        if let Err(e) = send_directed_friend(store, &mut cookies, &mut csrfs, b, a).await {
            if errors.len() < 20 {
                errors.push(format!("{}->{}: {}", b, a, e));
            }
            error_ba = Some(e);
        }
        update_friend_link(&app, |run| run.pair_finished(a, b, error_ab, error_ba));

        if delay > std::time::Duration::ZERO && idx + 1 < needed.len() {
            tokio::time::sleep(delay).await;
        }
    }

    // ── Phase 3: verify which pairs that went out actually became friends. ──
    let sent_pairs = &needed[..];
    let mut verified_ok = 0usize;
    if !sent_pairs.is_empty() {
        update_friend_link(&app, |run| run.set_phase("verifying"));
        let mut after: std::collections::HashMap<i64, std::collections::HashSet<i64>> =
            std::collections::HashMap::new();
        for &uid in ids.iter() {
            after.insert(uid, fetch_friend_set(store, uid).await);
        }
        verified_ok = sent_pairs
            .iter()
            .filter(|&&(a, b)| friend_sets_contain(&after, a, b))
            .count();
        // Par que não virou amizade marca as duas contas, mesmo sem erro de
        // envio: o pedido saiu, a amizade não se formou.
        let nao_formados: Vec<(i64, i64)> = sent_pairs
            .iter()
            .copied()
            .filter(|&(a, b)| !friend_sets_contain(&after, a, b))
            .collect();
        update_friend_link(&app, |run| {
            for (a, b) in nao_formados {
                run.pair_not_verified(a, b, "A amizade não se formou");
            }
        });
    }
    let failed = needed.len() - verified_ok;

    update_friend_link(&app, |run| run.finish());

    Ok(FriendLinkResult {
        pairs_total: pairs.len(),
        already_friends,
        attempted: needed.len(),
        verified_ok,
        failed,
        requests_sent,
        errors,
    })
}

#[cfg(test)]
mod friend_link_tests {
    use super::*;

    // ---- build_friend_pairs --------------------------------------------------

    #[test]
    fn build_friend_pairs_mesh_covers_every_combination_once() {
        let pairs = build_friend_pairs(&[1, 2, 3], "mesh", None).unwrap();
        assert_eq!(pairs, vec![(1, 2), (1, 3), (2, 3)]);
    }

    #[test]
    fn build_friend_pairs_mesh_grows_quadratically() {
        for n in 2..=8_usize {
            let ids: Vec<i64> = (1..=n as i64).collect();
            let pairs = build_friend_pairs(&ids, "mesh", None).unwrap();
            assert_eq!(pairs.len(), n * (n - 1) / 2, "n = {n}");
        }
    }

    /// Investigação das contas trancadas (06/12/2026): a malha cresce n² e
    /// conta nova mandando dezenas de pedidos tranca. Teto de pares.
    #[test]
    fn build_friend_pairs_mesh_refuses_more_pairs_than_the_cap() {
        assert_eq!(MAX_MESH_PAIRS, 45);
        let ten: Vec<i64> = (1..=10).collect();
        assert_eq!(build_friend_pairs(&ten, "mesh", None).unwrap().len(), 45);
        let eleven: Vec<i64> = (1..=11).collect();
        let err = build_friend_pairs(&eleven, "mesh", None).unwrap_err();
        assert!(err.contains("55") && err.contains("45"), "{err}");
        let star = build_friend_pairs(&eleven, "star", Some(1)).unwrap();
        assert_eq!(star.len(), 10, "star stays as it is");
    }

    #[test]
    fn build_friend_pairs_mesh_of_fewer_than_two_accounts_is_empty() {
        assert!(build_friend_pairs(&[], "mesh", None).unwrap().is_empty());
        assert!(build_friend_pairs(&[1], "mesh", None).unwrap().is_empty());
    }

    #[test]
    fn build_friend_pairs_star_pairs_everyone_with_the_main_account() {
        let pairs = build_friend_pairs(&[1, 2, 3], "star", Some(2)).unwrap();
        assert_eq!(pairs, vec![(2, 1), (2, 3)]);
        assert_eq!(pairs.len(), 2);
    }

    #[test]
    fn build_friend_pairs_star_requires_a_main_inside_the_selection() {
        let expected = "Star mode requires a main account within the selection.";
        assert_eq!(
            build_friend_pairs(&[1, 2, 3], "star", None).unwrap_err(),
            expected
        );
        assert_eq!(
            build_friend_pairs(&[1, 2, 3], "star", Some(99)).unwrap_err(),
            expected
        );
    }

    #[test]
    fn build_friend_pairs_star_never_pairs_the_main_with_itself() {
        let pairs = build_friend_pairs(&[7], "star", Some(7)).unwrap();
        assert!(pairs.is_empty());
    }

    #[test]
    fn build_friend_pairs_accepts_any_casing_and_padding_of_the_mode() {
        assert_eq!(
            build_friend_pairs(&[1, 2], "  MESH  ", None).unwrap(),
            vec![(1, 2)]
        );
        assert_eq!(
            build_friend_pairs(&[1, 2], "Star", Some(1)).unwrap(),
            vec![(1, 2)]
        );
    }

    #[test]
    fn build_friend_pairs_rejects_an_unknown_mode_and_echoes_it() {
        assert_eq!(
            build_friend_pairs(&[1, 2], "ring", None).unwrap_err(),
            "Unknown mode: ring"
        );
        assert_eq!(
            build_friend_pairs(&[1, 2], "", None).unwrap_err(),
            "Unknown mode: "
        );
    }

    // ---- resolve_friend_delay_ms ---------------------------------------------

    #[test]
    fn resolve_friend_delay_ms_defaults_to_2500_ms() {
        assert_eq!(resolve_friend_delay_ms(None, None), 2500);
    }

    #[test]
    fn resolve_friend_delay_ms_prefers_the_explicit_argument() {
        assert_eq!(resolve_friend_delay_ms(Some(1000), Some(9000)), 1000);
    }

    #[test]
    fn resolve_friend_delay_ms_falls_back_to_the_setting() {
        assert_eq!(resolve_friend_delay_ms(None, Some(4000)), 4000);
    }

    #[test]
    fn resolve_friend_delay_ms_clamps_into_the_500_to_60000_window() {
        // Too fast trips Roblox's rate limiter; too slow stalls the run.
        assert_eq!(resolve_friend_delay_ms(Some(0), None), 500);
        assert_eq!(resolve_friend_delay_ms(Some(1), None), 500);
        assert_eq!(resolve_friend_delay_ms(Some(u64::MAX), None), 60_000);
        assert_eq!(resolve_friend_delay_ms(None, Some(1)), 500);
        assert_eq!(resolve_friend_delay_ms(None, Some(i64::MAX)), 60_000);
    }

    #[test]
    fn resolve_friend_delay_ms_ignores_a_negative_setting() {
        // `u64::try_from` fails, so the default applies instead of wrapping.
        assert_eq!(resolve_friend_delay_ms(None, Some(-1)), 2500);
        assert_eq!(resolve_friend_delay_ms(None, Some(i64::MIN)), 2500);
    }

    // ---- friend_sets_contain --------------------------------------------------

    fn sets(entries: &[(i64, &[i64])]) -> std::collections::HashMap<i64, std::collections::HashSet<i64>> {
        entries
            .iter()
            .map(|(id, friends)| (*id, friends.iter().copied().collect()))
            .collect()
    }

    #[test]
    fn friend_sets_contain_matches_in_either_direction() {
        let map = sets(&[(1, &[2]), (2, &[])]);
        assert!(friend_sets_contain(&map, 1, 2));
        assert!(friend_sets_contain(&map, 2, 1));
    }

    #[test]
    fn friend_sets_contain_is_false_when_neither_side_lists_the_other() {
        let map = sets(&[(1, &[3]), (2, &[4])]);
        assert!(!friend_sets_contain(&map, 1, 2));
    }

    #[test]
    fn friend_sets_contain_treats_a_missing_entry_as_not_friends() {
        // A failed friend-list fetch must not make us skip the pair.
        let map = sets(&[]);
        assert!(!friend_sets_contain(&map, 1, 2));
        let map = sets(&[(1, &[])]);
        assert!(!friend_sets_contain(&map, 1, 2));
    }

    // ---- the one-run-at-a-time guard ------------------------------------------

    #[test]
    fn friend_link_guard_allows_one_run_at_a_time_and_releases_on_drop() {
        // Regression guard: a remounted dialog starting a second batch doubles
        // the requests and the rate-limit/captcha risk.
        {
            let _first = try_begin_friend_link().expect("first run should start");
            assert_eq!(
                try_begin_friend_link().err(),
                Some("Já existe uma vinculação de amizades em andamento.".to_string())
            );
        }
        // The guard released the lock, so a later run is allowed again.
        let _again = try_begin_friend_link().expect("a later run should start");
    }

    // ---- payload shapes --------------------------------------------------------

    #[test]
    fn friend_link_result_serializes_with_the_camel_case_keys_the_ui_reads() {
        let json = serde_json::to_value(FriendLinkResult {
            pairs_total: 3,
            already_friends: 1,
            attempted: 2,
            verified_ok: 2,
            failed: 0,
            requests_sent: 4,
            errors: vec!["1->2: boom".to_string()],
        })
        .unwrap();

        assert_eq!(json["pairsTotal"], 3);
        assert_eq!(json["alreadyFriends"], 1);
        assert_eq!(json["attempted"], 2);
        assert_eq!(json["verifiedOk"], 2);
        assert_eq!(json["failed"], 0);
        assert_eq!(json["requestsSent"], 4);
        assert_eq!(json["errors"][0], "1->2: boom");
    }

    /// Contrato de serializacao: campo novo aqui tem que aparecer no teste,
    /// senao a UI le `undefined` sem ninguem perceber.
    #[test]
    fn friend_link_state_serializes_with_the_camel_case_keys_the_ui_reads() {
        let mut run = FriendLinkRun::default();
        run.start(&[1, 2, 3], "star", Some(1));
        run.set_phase("linking");
        run.plan_pairs(&[(1, 2), (1, 3)]);
        run.pair_started(1, 2);
        run.pair_finished(1, 2, Some("boom".to_string()), None);

        let json = serde_json::to_value(run.snapshot()).unwrap();
        assert_eq!(json["active"], true);
        assert_eq!(json["phase"], "linking");
        assert_eq!(json["total"], 3);
        assert_eq!(json["mode"], "star");
        assert_eq!(json["mainUserId"], 1);
        assert_eq!(json["accounts"][0]["userId"], 1);
        assert_eq!(json["accounts"][0]["state"], "failed");
        assert_eq!(json["accounts"][0]["error"], "boom");
        assert_eq!(json["accounts"][1]["state"], "done");
        assert_eq!(json["processed"], 2);
    }

    /// O progresso antigo contava **pares** na fase de envio. Em `star` com 4
    /// contas sao 3 pares: "2 de 3" nao dizia nada sobre quantas contas ja
    /// tinham terminado, que e o que o usuario pediu.
    #[test]
    fn a_conta_so_termina_quando_todos_os_pares_dela_acabam() {
        let mut run = FriendLinkRun::default();
        run.start(&[1, 2, 3], "mesh", None);
        run.plan_pairs(&[(1, 2), (1, 3), (2, 3)]);
        assert_eq!(run.processed(), 0);

        run.pair_finished(1, 2, None, None);
        // 1 e 2 ainda tem um par cada: ninguem terminou.
        assert_eq!(run.processed(), 0);

        run.pair_finished(1, 3, None, None);
        assert_eq!(run.snapshot().accounts[0].state, "done", "a conta 1 acabou");
        assert_eq!(run.processed(), 1);

        run.pair_finished(2, 3, None, None);
        assert_eq!(run.processed(), 3);
    }

    #[test]
    fn conta_ja_amiga_de_todo_mundo_termina_de_saida() {
        let mut run = FriendLinkRun::default();
        run.start(&[1, 2, 3], "mesh", None);
        // A conta 3 nao aparece em par nenhum: nao existiria evento para
        // conclui-la, e ela ficaria "aguardando" para sempre na tela.
        run.plan_pairs(&[(1, 2)]);
        assert_eq!(run.snapshot().accounts[2].state, "done");
        assert_eq!(run.processed(), 1);
    }

    #[test]
    fn o_erro_fica_na_conta_que_enviou_o_pedido_que_falhou() {
        let mut run = FriendLinkRun::default();
        run.start(&[1, 2], "mesh", None);
        run.plan_pairs(&[(1, 2)]);
        run.pair_finished(1, 2, None, Some("cookie invalido".to_string()));

        let snap = run.snapshot();
        assert_eq!(snap.accounts[0].state, "done");
        assert_eq!(snap.accounts[1].state, "failed");
        assert_eq!(snap.accounts[1].error.as_deref(), Some("cookie invalido"));
    }

    #[test]
    fn terminar_a_operacao_nao_apaga_o_erro_de_quem_falhou() {
        let mut run = FriendLinkRun::default();
        run.start(&[1, 2], "mesh", None);
        run.plan_pairs(&[(1, 2)]);
        run.pair_finished(1, 2, Some("boom".to_string()), None);
        run.finish();

        let snap = run.snapshot();
        assert_eq!(snap.active, false);
        assert_eq!(snap.phase, "done");
        assert_eq!(snap.accounts[0].state, "failed");
        assert_eq!(snap.accounts[0].error.as_deref(), Some("boom"));
        assert_eq!(snap.processed, 2);
    }

    #[test]
    fn par_que_nao_virou_amizade_marca_as_duas_contas() {
        let mut run = FriendLinkRun::default();
        run.start(&[1, 2], "mesh", None);
        run.plan_pairs(&[(1, 2)]);
        run.pair_finished(1, 2, None, None);
        run.pair_not_verified(1, 2, "A amizade nao se formou");

        let snap = run.snapshot();
        assert_eq!(snap.accounts[0].state, "failed");
        assert_eq!(snap.accounts[1].state, "failed");
    }

    /// Antes de qualquer execucao a tela pergunta o estado: nao pode explodir
    /// nem fingir que ha operacao em andamento.
    #[test]
    fn o_retrato_inicial_e_vazio_e_inativo() {
        let snap = FriendLinkRun::default().snapshot();
        assert_eq!(snap.active, false);
        assert_eq!(snap.phase, "idle");
        assert_eq!(snap.total, 0);
        assert!(snap.accounts.is_empty());
    }

    /// Grátis desde 03/12/2026 (decisão do dono): o lote roda nas duas builds
    /// e nunca pergunta à licença (nem na entrada, nem antes de cada par).
    #[test]
    fn make_friends_never_asks_the_licence() {
        let source = include_str!("friend_link.rs");
        let production = &source[..source.find(concat!("mod friend_link", "_tests {")).unwrap()];
        for needle in [concat!("require", "_pro"), concat!("is_pro", "_active"), concat!("ProFeature", "::"), concat!("pro_required", "_error")] {
            assert!(!production.contains(needle), "make_selected_friends must not ask the licence ({needle})");
        }
    }
}

#[cfg(test)]
mod friend_link_http_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server, mount_csrf};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = crate::unix_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-friendlink-{tag}-{nanos}.json")))
    }

    fn store_with(user_id: i64, token: &str, tag: &str) -> AccountStore {
        let store = temp_store(tag);
        store
            .add(crate::data::accounts::Account::new(
                token.to_string(),
                format!("user{user_id}"),
                user_id,
            ))
            .unwrap();
        store
    }

    // ---- fetch_friend_set --------------------------------------------------------

    #[tokio::test]
    async fn fetch_friend_set_collects_the_friend_ids() {
        Mock::given(method("GET"))
            .and(path(mock_path("friends", "/v1/users/9020/friends")))
            .and(header("cookie", cookie_of("friends-ok")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "data": [{ "id": 1 }, { "id": 2 }, { "name": "no id" }]
            })))
            .mount(mock_server().await)
            .await;
        let store = store_with(9020, "friends-ok", "friends-ok");

        let set = fetch_friend_set(&store, 9020).await;
        assert_eq!(set.len(), 2);
        assert!(set.contains(&1));
        assert!(set.contains(&2));
    }

    #[tokio::test]
    async fn fetch_friend_set_is_empty_when_the_lookup_fails() {
        // Tolerated failure: an empty set only means "link this pair anyway".
        Mock::given(method("GET"))
            .and(path(mock_path("friends", "/v1/users/9021/friends")))
            .and(header("cookie", cookie_of("friends-fail")))
            .respond_with(ResponseTemplate::new(500))
            .mount(mock_server().await)
            .await;
        let store = store_with(9021, "friends-fail", "friends-fail");

        assert!(fetch_friend_set(&store, 9021).await.is_empty());
    }

    #[tokio::test]
    async fn fetch_friend_set_is_empty_for_an_account_without_a_cookie() {
        let store = temp_store("friends-unknown");
        assert!(fetch_friend_set(&store, 9022).await.is_empty());
    }

    // ---- send_directed_friend -----------------------------------------------------

    #[tokio::test]
    async fn send_directed_friend_fetches_the_csrf_once_and_caches_it() {
        mount_csrf("directed-ok", "CSRF-DIRECTED-OK").await;
        Mock::given(method("POST"))
            .and(path(mock_path("friends", "/v1/users/9031/request-friendship")))
            .and(header("cookie", cookie_of("directed-ok")))
            .and(header("x-csrf-token", "CSRF-DIRECTED-OK"))
            .respond_with(ResponseTemplate::new(200))
            .mount(mock_server().await)
            .await;
        Mock::given(method("POST"))
            .and(path(mock_path("friends", "/v1/users/9032/request-friendship")))
            .and(header("cookie", cookie_of("directed-ok")))
            .and(header("x-csrf-token", "CSRF-DIRECTED-OK"))
            .respond_with(ResponseTemplate::new(200))
            .mount(mock_server().await)
            .await;

        let store = store_with(9030, "directed-ok", "directed-ok");
        let mut cookies = std::collections::HashMap::new();
        let mut csrfs = std::collections::HashMap::new();

        send_directed_friend(&store, &mut cookies, &mut csrfs, 9030, 9031)
            .await
            .unwrap();
        assert_eq!(cookies.get(&9030).map(String::as_str), Some("directed-ok"));
        assert_eq!(csrfs.get(&9030).map(String::as_str), Some("CSRF-DIRECTED-OK"));

        // Second call reuses the cached cookie and token.
        send_directed_friend(&store, &mut cookies, &mut csrfs, 9030, 9032)
            .await
            .unwrap();
        assert_eq!(csrfs.len(), 1);
    }

    #[tokio::test]
    async fn send_directed_friend_refetches_a_stale_csrf_and_retries_once() {
        mount_csrf("directed-stale", "CSRF-FRESH").await;
        Mock::given(method("POST"))
            .and(path(mock_path("friends", "/v1/users/9041/request-friendship")))
            .and(header("cookie", cookie_of("directed-stale")))
            .and(header("x-csrf-token", "CSRF-STALE"))
            .respond_with(ResponseTemplate::new(403).set_body_string("Token Validation Failed"))
            .mount(mock_server().await)
            .await;
        Mock::given(method("POST"))
            .and(path(mock_path("friends", "/v1/users/9041/request-friendship")))
            .and(header("cookie", cookie_of("directed-stale")))
            .and(header("x-csrf-token", "CSRF-FRESH"))
            .respond_with(ResponseTemplate::new(200))
            .mount(mock_server().await)
            .await;

        let store = store_with(9040, "directed-stale", "directed-stale");
        let mut cookies = std::collections::HashMap::new();
        let mut csrfs = std::collections::HashMap::new();
        csrfs.insert(9040_i64, "CSRF-STALE".to_string());

        send_directed_friend(&store, &mut cookies, &mut csrfs, 9040, 9041)
            .await
            .unwrap();

        assert_eq!(csrfs.get(&9040).map(String::as_str), Some("CSRF-FRESH"));
    }

    #[tokio::test]
    async fn send_directed_friend_reports_an_invalid_session_without_refreshing_it() {
        // Refreshing here would sign the account out of every running client,
        // so the error is surfaced with a hint instead.
        Mock::given(method("POST"))
            .and(path(mock_path("friends", "/v1/users/9051/request-friendship")))
            .and(header("cookie", cookie_of("directed-401")))
            .respond_with(ResponseTemplate::new(401).set_body_string("Unauthorized"))
            .mount(mock_server().await)
            .await;

        let store = store_with(9050, "directed-401", "directed-401");
        let mut cookies = std::collections::HashMap::new();
        let mut csrfs = std::collections::HashMap::new();
        cookies.insert(9050_i64, "directed-401".to_string());
        csrfs.insert(9050_i64, "CSRF-ANY".to_string());

        let err = send_directed_friend(&store, &mut cookies, &mut csrfs, 9050, 9051)
            .await
            .unwrap_err();

        assert!(err.contains("status 401"), "{err}");
        assert!(err.contains("sessão inválida"), "{err}");
        assert_eq!(store.get_all().unwrap()[0].security_token, "directed-401");
    }

    #[tokio::test]
    async fn send_directed_friend_passes_other_errors_through_unchanged() {
        Mock::given(method("POST"))
            .and(path(mock_path("friends", "/v1/users/9061/request-friendship")))
            .and(header("cookie", cookie_of("directed-429")))
            .respond_with(ResponseTemplate::new(429).set_body_string("Too many requests"))
            .mount(mock_server().await)
            .await;

        let store = store_with(9060, "directed-429", "directed-429");
        let mut cookies = std::collections::HashMap::new();
        let mut csrfs = std::collections::HashMap::new();
        cookies.insert(9060_i64, "directed-429".to_string());
        csrfs.insert(9060_i64, "CSRF-ANY".to_string());

        let err = send_directed_friend(&store, &mut cookies, &mut csrfs, 9060, 9061)
            .await
            .unwrap_err();

        assert!(err.contains("status 429"), "{err}");
        assert!(!err.contains("sessão inválida"), "{err}");
    }

    #[tokio::test]
    async fn send_directed_friend_fails_for_a_source_account_that_is_gone() {
        let store = temp_store("directed-missing");
        let mut cookies = std::collections::HashMap::new();
        let mut csrfs = std::collections::HashMap::new();

        assert_eq!(
            send_directed_friend(&store, &mut cookies, &mut csrfs, 8888, 1)
                .await
                .unwrap_err(),
            "Account 8888 not found"
        );
    }
}

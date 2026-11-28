// Entrada de UMA conta num grupo (comunidade) do Roblox — o "Join Group" do
// painel da conta (`join_group`) — e a máquina que a página Groups (PRO, em
// `groups.rs`) reusa para o lote: entrada pelo navegador da conta, plano B pela
// API, leitura do grupo antes de entrar e a trava de uma entrada por vez.
// Vai nas duas builds; a página e o lote só na PRO. Ver docs/features/groups.md.
//
// Nada aqui usa `run_with_session_retry`: o refresh derruba as outras sessões
// da conta. O cookie sai direto do store (`get_cookie`); cookie vencido só
// falha aquela conta.

/// O que uma tentativa deixa na linha da conta.
#[derive(Debug, Clone, PartialEq)]
struct JoinRowUpdate {
    status: &'static str,
    reason: Option<String>,
    challenge_type: Option<String>,
    detail: Option<String>,
}

impl JoinRowUpdate {
    fn failed(reason: String) -> Self {
        Self { status: "failed", reason: Some(reason), challenge_type: None, detail: None }
    }
}

/// Número aleatório do sistema (pausas e sorteios dos lotes). Mora aqui, nas
/// duas builds, porque o lote de grupos e o de avatares (os dois PRO) usam.
#[allow(dead_code)]
fn os_random_u64() -> u64 {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("OS RNG unavailable");
    u64::from_le_bytes(bytes)
}

/// Mantém a ordem e descarta repetidos (contas escolhidas para um lote).
#[allow(dead_code)]
fn dedupe_keep_order<T: Eq + std::hash::Hash + Clone>(items: Vec<T>) -> Vec<T> {
    let mut seen = std::collections::HashSet::new();
    items.into_iter().filter(|i| seen.insert(i.clone())).collect()
}

/// Fatia da pausa: o Cancel vale no meio dela, não só no fim.
const PAUSE_SLICE: Duration = Duration::from_millis(100);

/// Dorme `length` em fatias. `true` = o Cancel chegou no meio.
async fn cancellable_pause(length: Duration, cancel: &std::sync::atomic::AtomicBool) -> bool {
    let mut left = length;
    while !left.is_zero() {
        if cancel.load(std::sync::atomic::Ordering::SeqCst) {
            return true;
        }
        let step = left.min(PAUSE_SLICE);
        tokio::time::sleep(step).await;
        left -= step;
    }
    cancel.load(std::sync::atomic::Ordering::SeqCst)
}

fn outcome_status(outcome: api::roblox::GroupJoinOutcome) -> (&'static str, Option<String>) {
    use api::roblox::GroupJoinOutcome;
    match outcome {
        GroupJoinOutcome::Joined => ("joined", None),
        GroupJoinOutcome::Pending => ("pending", None),
        GroupJoinOutcome::AlreadyMember => ("alreadyMember", None),
        GroupJoinOutcome::ChallengeRequired { .. } => ("challenge", None),
        GroupJoinOutcome::Failed(message) => ("failed", Some(message)),
    }
}

fn attempt_row(attempt: api::roblox::GroupJoinAttempt) -> JoinRowUpdate {
    let detail = attempt.diagnostic();
    let message = attempt.error_message.clone();
    match attempt.outcome {
        api::roblox::GroupJoinOutcome::ChallengeRequired { challenge_type } => JoinRowUpdate {
            status: "challenge",
            reason: message,
            challenge_type: Some(challenge_type),
            detail,
        },
        outcome => {
            let (status, reason) = outcome_status(outcome);
            JoinRowUpdate { status, reason, challenge_type: None, detail }
        }
    }
}

/// Registro de depuração da entrada (o backend só tem `eprintln!`). Leva o
/// usuário, o grupo e o que o Roblox respondeu — nunca cookie nem token.
fn log_join_attempt(user_id: i64, group_id: i64, attempt: &api::roblox::GroupJoinAttempt) {
    let challenge = match &attempt.outcome {
        api::roblox::GroupJoinOutcome::ChallengeRequired { challenge_type } => challenge_type.as_str(),
        _ => "-",
    };
    eprintln!(
        "[groups] join user={} group={} status={} challenge={} code={} message={:?}",
        user_id,
        group_id,
        attempt.http_status.map(|s| s.to_string()).unwrap_or_else(|| "none".to_string()),
        challenge,
        attempt.error_code.map(|c| c.to_string()).unwrap_or_else(|| "-".to_string()),
        attempt.error_message.as_deref().unwrap_or("")
    );
}

/// Uma conta, uma tentativa. Sem cookie = falha só dela.
async fn join_one_account(
    user_id: i64,
    group: &api::roblox::GroupSummary,
    cookie_of: &(dyn Fn(i64) -> Result<String, String> + Sync),
) -> JoinRowUpdate {
    match cookie_of(user_id) {
        Ok(cookie) if !cookie.trim().is_empty() => {
            let attempt = api::roblox::join_group_attempt(&cookie, group.id, !group.public_entry_allowed).await;
            log_join_attempt(user_id, group.id, &attempt);
            attempt_row(attempt)
        }
        Ok(_) => JoinRowUpdate::failed("Account has no cookie".to_string()),
        Err(e) => JoinRowUpdate::failed(e),
    }
}

// ---- Como cada conta entra ---------------------------------------------------

type JoinFuture<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = JoinRowUpdate> + Send + 'a>>;
type PageFuture<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

/// Como uma conta entra no grupo. O lote não sabe se é pelo navegador (o
/// caminho real) ou pela API (plano B, e os testes). `needs_you` avisa o lote
/// que a janela apareceu e a pessoa tem algo a fazer nela.
trait GroupJoiner: Sync {
    fn join<'a>(
        &'a self,
        user_id: i64,
        group: &'a api::roblox::GroupSummary,
        cancel: &'a std::sync::atomic::AtomicBool,
        needs_you: &'a tokio::sync::mpsc::UnboundedSender<()>,
    ) -> JoinFuture<'a>;
}

/// Entrada pela API (`POST groups/v1/groups/<id>/users`). Desde 13/10/2026 é
/// só o plano B, quando o navegador não abre: medido com contas de teste, o
/// Roblox responde a ela com um quebra-cabeça (`rostile`) que só o site mostra.
struct ApiJoiner<'c> {
    cookie_of: &'c (dyn Fn(i64) -> Result<String, String> + Sync),
}

impl GroupJoiner for ApiJoiner<'_> {
    fn join<'a>(
        &'a self,
        user_id: i64,
        group: &'a api::roblox::GroupSummary,
        _cancel: &'a std::sync::atomic::AtomicBool,
        _needs_you: &'a tokio::sync::mpsc::UnboundedSender<()>,
    ) -> JoinFuture<'a> {
        Box::pin(join_one_account(user_id, group, self.cookie_of))
    }
}

/// A página do grupo aberta no navegador da conta, vista pelo fluxo (a real é
/// `chromium::commands::AccountPageBrowser`; nos testes, um dublê).
trait JoinPage: Send {
    fn click_join(&mut self) -> PageFuture<'_, Result<bool, String>>;
    fn show(&mut self) -> PageFuture<'_, ()>;
    fn is_closed(&mut self) -> bool;
    fn close(self: Box<Self>) -> PageFuture<'static, ()>;
}

impl JoinPage for crate::chromium::commands::AccountPageBrowser {
    fn click_join(&mut self) -> PageFuture<'_, Result<bool, String>> {
        Box::pin(crate::chromium::commands::AccountPageBrowser::click_join(self))
    }
    fn show(&mut self) -> PageFuture<'_, ()> {
        Box::pin(crate::chromium::commands::AccountPageBrowser::show(self))
    }
    fn is_closed(&mut self) -> bool {
        crate::chromium::commands::AccountPageBrowser::is_closed(self)
    }
    fn close(self: Box<Self>) -> PageFuture<'static, ()> {
        Box::pin(crate::chromium::commands::AccountPageBrowser::close(*self))
    }
}

/// Tempos da entrada pelo navegador.
#[derive(Debug, Clone, Copy)]
struct BrowserJoinTimings {
    /// Intervalo entre duas conferências de participação.
    poll: Duration,
    /// Depois do clique, quanto esperar minimizado antes de mostrar a janela
    /// (o Roblox pediu algo — quebra-cabeça, confirmação).
    quiet: Duration,
    /// Quanto esperar a pessoa terminar na janela antes de desistir da conta.
    total: Duration,
}

const BROWSER_JOIN_TIMINGS: BrowserJoinTimings = BrowserJoinTimings {
    poll: Duration::from_secs(2),
    quiet: Duration::from_secs(12),
    total: Duration::from_secs(180),
};

fn browser_row(status: &'static str, reason: Option<&str>) -> JoinRowUpdate {
    JoinRowUpdate {
        status,
        reason: reason.map(str::to_string),
        challenge_type: (status == "challenge").then(|| "browser".to_string()),
        detail: None,
    }
}

/// A entrada de uma conta pelo navegador dela:
///
/// 1. já é membro (ou tem pedido pendente)? Então nem abre janela;
/// 2. abre a página do grupo minimizada e clica em "Join Community";
/// 3. confere a participação pela API a cada `poll`. Entrou → fecha a janela;
/// 4. não entrou em `quiet` → mostra a janela e avisa (`needs_you`): o Roblox
///    pediu algo que só a pessoa faz. Nunca resolve nada sozinho;
/// 5. `total` sem entrar, ou a pessoa fechou a janela → a conta fica marcada e
///    o lote segue.
///
/// `Err` = o navegador nem abriu (quem chama cai para a API).
async fn browser_join_flow<M, MF, O>(
    membership: M,
    open: O,
    timings: BrowserJoinTimings,
    cancel: &std::sync::atomic::AtomicBool,
    needs_you: &tokio::sync::mpsc::UnboundedSender<()>,
) -> Result<JoinRowUpdate, String>
where
    M: Fn() -> MF,
    MF: std::future::Future<Output = Result<api::roblox::GroupMembership, String>>,
    O: std::future::Future<Output = Result<Box<dyn JoinPage>, String>>,
{
    use api::roblox::GroupMembership;
    match membership().await {
        Ok(GroupMembership::Member) => return Ok(browser_row("alreadyMember", None)),
        Ok(GroupMembership::Pending) => return Ok(browser_row("pending", None)),
        _ => {}
    }

    let mut page = open.await?;
    let clicked = match page.click_join().await {
        Ok(clicked) => clicked,
        Err(e) => {
            page.close().await;
            return Ok(JoinRowUpdate::failed(e));
        }
    };
    let mut shown = false;
    if !clicked {
        // Sem botão: ou já entrou, ou a página pede algo antes (termos,
        // verificação). A pessoa vê a janela desde já.
        page.show().await;
        let _ = needs_you.send(());
        shown = true;
    }

    let started = std::time::Instant::now();
    loop {
        if cancellable_pause(timings.poll, cancel).await {
            page.close().await;
            return Ok(browser_row("cancelled", None));
        }
        match membership().await {
            Ok(GroupMembership::Member) => {
                page.close().await;
                return Ok(browser_row("joined", None));
            }
            Ok(GroupMembership::Pending) => {
                page.close().await;
                return Ok(browser_row("pending", None));
            }
            _ => {}
        }
        if page.is_closed() {
            return Ok(browser_row(
                "notMember",
                Some("The browser window was closed before the account joined"),
            ));
        }
        let elapsed = started.elapsed();
        if !shown && elapsed >= timings.quiet {
            page.show().await;
            let _ = needs_you.send(());
            shown = true;
        }
        if elapsed >= timings.total {
            page.close().await;
            return Ok(browser_row(
                "challenge",
                Some("Roblox asked for something in the browser and it wasn't finished"),
            ));
        }
    }
}

/// O caminho real: navegador da conta; se ele não abrir, a API.
struct BrowserJoiner<'a> {
    app: &'a tauri::AppHandle,
    store: &'a AccountStore,
}

impl GroupJoiner for BrowserJoiner<'_> {
    fn join<'a>(
        &'a self,
        user_id: i64,
        group: &'a api::roblox::GroupSummary,
        cancel: &'a std::sync::atomic::AtomicBool,
        needs_you: &'a tokio::sync::mpsc::UnboundedSender<()>,
    ) -> JoinFuture<'a> {
        Box::pin(async move {
            let cookie = match get_cookie(self.store, user_id) {
                Ok(cookie) if !cookie.trim().is_empty() => cookie,
                Ok(_) => return JoinRowUpdate::failed("Account has no cookie".to_string()),
                Err(e) => return JoinRowUpdate::failed(e),
            };
            let membership = || api::roblox::group_membership(&cookie, user_id, group.id);
            let open = async {
                crate::chromium::commands::AccountPageBrowser::open(self.app, user_id, &cookie, group.id)
                    .await
                    .map(|page| Box::new(page) as Box<dyn JoinPage>)
            };
            match browser_join_flow(membership, open, BROWSER_JOIN_TIMINGS, cancel, needs_you).await {
                Ok(update) => {
                    eprintln!("[groups] browser join user={} group={} status={}", user_id, group.id, update.status);
                    update
                }
                Err(e) => {
                    eprintln!("[groups] browser unavailable user={} group={}: {}", user_id, group.id, e);
                    let cookie_of = |_: i64| -> Result<String, String> { Ok(cookie.clone()) };
                    let mut update =
                        ApiJoiner { cookie_of: &cookie_of }.join(user_id, group, cancel, needs_you).await;
                    if update.status == "challenge" || update.status == "failed" {
                        update.reason = Some(format!("Could not open the browser: {}", e));
                    }
                    update
                }
            }
        })
    }
}

/// Uma conta, do jeito do `joiner`, avisando quando a janela pede a pessoa.
async fn drive_join(
    joiner: &dyn GroupJoiner,
    user_id: i64,
    group: &api::roblox::GroupSummary,
    cancel: &std::sync::atomic::AtomicBool,
    mut on_needs_you: impl FnMut(),
) -> JoinRowUpdate {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let mut join = joiner.join(user_id, group, cancel, &tx);
    loop {
        tokio::select! {
            update = &mut join => return update,
            Some(()) = rx.recv() => on_needs_you(),
        }
    }
}

// ---- Uma entrada por vez -----------------------------------------------------

/// Uma entrada por vez (o lote da página Groups, o "tentar de novo" dela ou o
/// "Join Group" do painel): duas juntas dobrariam os pedidos ao Roblox.
static GROUP_JOIN_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static GROUP_JOIN_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct GroupJoinRunGuard;

impl Drop for GroupJoinRunGuard {
    fn drop(&mut self) {
        GROUP_JOIN_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

fn try_begin_group_join() -> Result<GroupJoinRunGuard, String> {
    if GROUP_JOIN_RUNNING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("A group join is already running".to_string());
    }
    Ok(GroupJoinRunGuard)
}

// ---- Leitura do grupo e o "Join Group" do painel ----------------------------

/// Leitura com fallback: primeiro sem cookie; se o Roblox recusar, uma vez com
/// o cookie de uma conta (sem refresh, como a presença).
async fn read_with_viewer_fallback<T, F, Fut>(state: &AccountStore, read: F) -> Result<T, String>
where
    F: Fn(Option<String>) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    match read(None).await {
        Ok(value) => Ok(value),
        Err(error) => match state.get_all().ok().and_then(|accounts| pick_viewer_cookie(&accounts)) {
            Some(cookie) => read(Some(cookie)).await.map_err(|_| error),
            None => Err(error),
        },
    }
}

/// Os detalhes do grupo antes de uma entrada (trancado?), com o mesmo plano B
/// da busca: sem cookie primeiro e, se o Roblox recusar, com o cookie de uma
/// conta. No teste real de 14/10/2026 a leitura anônima voltou 429 e o lote
/// parava antes de começar ("Could not read the group"), embora a busca, com o
/// plano B, tivesse achado o grupo.
async fn read_group_for_join(store: &AccountStore, group_id: i64) -> Result<api::roblox::GroupSummary, String> {
    let group = read_with_viewer_fallback(store, |cookie| async move {
        api::roblox::get_group_resilient(cookie.as_deref(), group_id).await
    })
    .await
    .map_err(|e| format!("Could not read the group: {}", e))?;
    if group.is_locked {
        return Err("This group is locked and does not accept new members".to_string());
    }
    Ok(group)
}

/// "Join Group" do painel de uma conta: a mesma entrada da página Groups (pelo
/// navegador da conta), para uma conta só. Devolve `"joined"`, `"pending"` ou
/// `"alreadyMember"`; o resto é erro com o motivo.
///
/// Até 13/10/2026 este comando passava por `run_with_session_retry`: um 401
/// renovava a sessão, o que desloga a conta de todas as sessões (CLAUDE.md).
#[tauri::command]
async fn join_group(
    app: tauri::AppHandle,
    account_store: tauri::State<'_, AccountStore>,
    user_id: i64,
    group_id: i64,
) -> Result<String, String> {
    if group_id <= 0 {
        return Err("That group ID is not valid".to_string());
    }
    let _running = try_begin_group_join()?;
    GROUP_JOIN_CANCEL.store(false, std::sync::atomic::Ordering::SeqCst);
    let group = read_group_for_join(account_store.inner(), group_id).await?;
    let joiner = BrowserJoiner { app: &app, store: account_store.inner() };
    let update = drive_join(&joiner, user_id, &group, &GROUP_JOIN_CANCEL, || {}).await;
    single_join_result(update)
}

/// O que o "Join Group" do painel devolve para o resultado de uma entrada.
fn single_join_result(update: JoinRowUpdate) -> Result<String, String> {
    match update.status {
        "joined" | "pending" | "alreadyMember" => Ok(update.status.to_string()),
        "challenge" => Err(update
            .reason
            .unwrap_or_else(|| "Roblox asked for something that wasn't finished in the browser".to_string())),
        _ => Err(update.reason.unwrap_or_else(|| format!("Could not join ({})", update.status))),
    }
}

#[cfg(test)]
mod group_single_join_tests {
    use super::*;

    #[test]
    fn the_account_panel_join_reports_pending_and_member_as_success() {
        assert_eq!(single_join_result(browser_row("joined", None)), Ok("joined".to_string()));
        assert_eq!(single_join_result(browser_row("pending", None)), Ok("pending".to_string()));
        assert_eq!(single_join_result(browser_row("alreadyMember", None)), Ok("alreadyMember".to_string()));
        assert_eq!(
            single_join_result(browser_row("challenge", Some("finish it"))),
            Err("finish it".to_string())
        );
        assert_eq!(
            single_join_result(JoinRowUpdate::failed("boom".into())),
            Err("boom".to_string())
        );
    }

    #[test]
    fn only_one_join_runs_at_a_time() {
        let first = try_begin_group_join().expect("first");
        assert_eq!(try_begin_group_join().err().as_deref(), Some("A group join is already running"));
        drop(first);
        assert!(try_begin_group_join().is_ok());
    }
}

/// A entrada pelo navegador (`browser_join_flow`), com uma página e uma
/// participação de mentira — nada de Chromium nem Roblox.
#[cfg(test)]
mod group_browser_join_tests {
    use super::*;
    use api::roblox::GroupMembership;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct PageLog {
        clicks: usize,
        shown: usize,
        closed: bool,
    }

    struct FakePage {
        log: Arc<Mutex<PageLog>>,
        has_button: bool,
        closed_by_user: bool,
    }

    impl JoinPage for FakePage {
        fn click_join(&mut self) -> PageFuture<'_, Result<bool, String>> {
            self.log.lock().unwrap().clicks += 1;
            let has_button = self.has_button;
            Box::pin(async move { Ok(has_button) })
        }
        fn show(&mut self) -> PageFuture<'_, ()> {
            self.log.lock().unwrap().shown += 1;
            Box::pin(async {})
        }
        fn is_closed(&mut self) -> bool {
            self.closed_by_user
        }
        fn close(self: Box<Self>) -> PageFuture<'static, ()> {
            self.log.lock().unwrap().closed = true;
            Box::pin(async {})
        }
    }

    const FAST: BrowserJoinTimings = BrowserJoinTimings {
        poll: Duration::from_millis(1),
        quiet: Duration::from_millis(30),
        total: Duration::from_millis(120),
    };

    type MembershipFuture = std::pin::Pin<Box<dyn std::future::Future<Output = Result<GroupMembership, String>> + Send>>;

    /// Participação que muda com o tempo: cada leitura tira a próxima resposta
    /// da lista (a última se repete).
    fn membership_script(answers: Vec<GroupMembership>) -> impl Fn() -> MembershipFuture {
        let answers = Arc::new(Mutex::new(answers));
        move || {
            let answers = answers.clone();
            Box::pin(async move {
                let mut answers = answers.lock().unwrap();
                Ok(if answers.len() > 1 { answers.remove(0) } else { answers[0].clone() })
            })
        }
    }

    fn page(log: &Arc<Mutex<PageLog>>, has_button: bool, closed_by_user: bool) -> Result<Box<dyn JoinPage>, String> {
        Ok(Box::new(FakePage { log: log.clone(), has_button, closed_by_user }))
    }

    async fn run(
        answers: Vec<GroupMembership>,
        open: Result<Box<dyn JoinPage>, String>,
        cancel: bool,
    ) -> (Result<JoinRowUpdate, String>, usize) {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let cancel = std::sync::atomic::AtomicBool::new(cancel);
        let result = browser_join_flow(membership_script(answers), async { open }, FAST, &cancel, &tx).await;
        let mut needs_you = 0;
        while rx.try_recv().is_ok() {
            needs_you += 1;
        }
        (result, needs_you)
    }

    #[tokio::test]
    async fn an_account_already_in_the_group_never_opens_a_window() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (result, _) = run(vec![GroupMembership::Member], page(&log, true, false), false).await;
        assert_eq!(result.unwrap().status, "alreadyMember");
        assert_eq!(log.lock().unwrap().clicks, 0);
        let (result, _) = run(vec![GroupMembership::Pending], page(&log, true, false), false).await;
        assert_eq!(result.unwrap().status, "pending");
        assert_eq!(log.lock().unwrap().clicks, 0);
    }

    /// O caso medido em 13/10/2026: clica, entra, a janela fecha sem nunca ter
    /// aparecido.
    #[tokio::test]
    async fn the_click_joins_and_the_window_closes_without_showing() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (result, needs_you) = run(
            vec![GroupMembership::NotMember, GroupMembership::NotMember, GroupMembership::Member],
            page(&log, true, false),
            false,
        )
        .await;
        assert_eq!(result.unwrap().status, "joined");
        let log = log.lock().unwrap();
        assert_eq!((log.clicks, log.shown, log.closed), (1, 0, true));
        assert_eq!(needs_you, 0);
    }

    #[tokio::test]
    async fn an_approval_group_ends_pending() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (result, _) = run(
            vec![GroupMembership::NotMember, GroupMembership::Pending],
            page(&log, true, false),
            false,
        )
        .await;
        assert_eq!(result.unwrap().status, "pending");
        assert!(log.lock().unwrap().closed);
    }

    /// O Roblox pediu algo (quebra-cabeça): a janela aparece uma vez, o lote é
    /// avisado, e quando a pessoa termina a conta entra.
    #[tokio::test]
    async fn when_roblox_asks_for_something_the_window_shows_and_the_join_still_counts() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let cancel = std::sync::atomic::AtomicBool::new(false);
        // Conta só vira membro depois que a janela apareceu (a pessoa resolveu).
        let shown_log = log.clone();
        let membership = move || {
            let shown = shown_log.lock().unwrap().shown;
            Box::pin(async move {
                Ok(if shown > 0 { GroupMembership::Member } else { GroupMembership::NotMember })
            }) as MembershipFuture
        };
        let result = browser_join_flow(membership, async { page(&log, true, false) }, FAST, &cancel, &tx).await;
        assert_eq!(result.unwrap().status, "joined");
        assert_eq!(log.lock().unwrap().shown, 1);
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_err(), "the batch is told once");
    }

    #[tokio::test]
    async fn nobody_finishing_in_the_window_marks_the_account_and_closes_it() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (result, needs_you) = run(vec![GroupMembership::NotMember], page(&log, true, false), false).await;
        let row = result.unwrap();
        assert_eq!(row.status, "challenge");
        assert_eq!(row.challenge_type.as_deref(), Some("browser"));
        assert!(row.reason.is_some());
        assert!(log.lock().unwrap().closed);
        assert_eq!(needs_you, 1);
    }

    #[tokio::test]
    async fn without_the_join_button_the_window_shows_right_away() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (result, needs_you) = run(
            vec![GroupMembership::NotMember, GroupMembership::Member],
            page(&log, false, false),
            false,
        )
        .await;
        assert_eq!(result.unwrap().status, "joined");
        assert_eq!(log.lock().unwrap().shown, 1);
        assert_eq!(needs_you, 1);
    }

    #[tokio::test]
    async fn closing_the_window_marks_the_account_as_not_a_member() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (result, _) = run(vec![GroupMembership::NotMember], page(&log, true, true), false).await;
        assert_eq!(result.unwrap().status, "notMember");
    }

    #[tokio::test]
    async fn a_cancel_closes_the_window() {
        let log = Arc::new(Mutex::new(PageLog::default()));
        let (result, _) = run(vec![GroupMembership::NotMember], page(&log, true, false), true).await;
        assert_eq!(result.unwrap().status, "cancelled");
        assert!(log.lock().unwrap().closed);
    }

    #[tokio::test]
    async fn a_browser_that_does_not_open_is_an_error_for_the_caller() {
        let (result, _) = run(vec![GroupMembership::NotMember], Err("no chromium".into()), false).await;
        assert_eq!(result.unwrap_err(), "no chromium");
    }
}

/// Leitura do grupo antes da entrada, com o plano B do cookie (teste real de
/// 14/10/2026: a leitura anônima voltou 429 e o lote nem começava).
#[cfg(test)]
mod group_read_for_join_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, Request, ResponseTemplate};

    fn store_with(token: &str) -> AccountStore {
        crypto::init();
        let nanos = crate::unix_nanos();
        let store = AccountStore::new(std::env::temp_dir().join(format!("ram-group-read-{nanos}.json")));
        store
            .add(crate::data::accounts::Account::new(token.to_string(), "viewer".into(), 4242))
            .unwrap();
        store
    }

    fn group_body(id: i64, locked: bool) -> serde_json::Value {
        serde_json::json!({ "id": id, "name": "G", "memberCount": 5, "publicEntryAllowed": true, "isLocked": locked })
    }

    #[tokio::test]
    async fn a_refused_anonymous_read_is_repeated_with_an_accounts_cookie() {
        let server = mock_server().await;
        Mock::given(method("GET"))
            .and(path(mock_path("groups", "/v1/groups/990101")))
            .and(|req: &Request| !req.headers.contains_key("cookie"))
            .respond_with(ResponseTemplate::new(429))
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path(mock_path("groups", "/v1/groups/990101")))
            .and(header("cookie", cookie_of("group-read-viewer")))
            .respond_with(ResponseTemplate::new(200).set_body_json(group_body(990101, false)))
            .mount(server)
            .await;

        let group = read_group_for_join(&store_with("group-read-viewer"), 990101).await.unwrap();
        assert_eq!(group.id, 990101);
    }

    #[tokio::test]
    async fn a_locked_group_is_refused_before_any_join() {
        let server = mock_server().await;
        Mock::given(method("GET"))
            .and(path(mock_path("groups", "/v1/groups/990102")))
            .respond_with(ResponseTemplate::new(200).set_body_json(group_body(990102, true)))
            .mount(server)
            .await;

        assert_eq!(
            read_group_for_join(&store_with("group-read-locked"), 990102).await.unwrap_err(),
            "This group is locked and does not accept new members"
        );
    }
}

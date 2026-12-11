// 429 do Roblox num launch grande. Ver docs/features/launch.md ("429: o
// Roblox limitando os logins").
//
// Caso de suporte (05/12/2026): 18 contas de uma vez numa VPS; na 5ª, o
// diálogo do próprio Roblox "Erro de autenticação, código 429", e as 14 da
// fila iam bater no mesmo erro, uma a uma. É bug de confiabilidade (regra do
// dono), não opção: não tem chave para desligar.
//
// O que a fila faz quando vê o 429:
// - **429 no pedido do ticket** (`api::auth::ticket_rate_limit`): a conta
//   volta para `queued` no mesmo lugar (é a próxima a sair), a fila espera
//   (o `Retry-After` da resposta, ou 15, 30, 60 e 120 s, crescendo a cada 429
//   seguido) e tenta **a mesma conta** de novo, sem refresh de sessão. Ninguém
//   sai da fila; o X e o "Stop queue" continuam valendo durante a espera,
//   porque a conta está `queued`. O limite de tentativas (`LaunchRetryLimit`,
//   0 = sem limite) vale aqui também.
// - **429 dentro do cliente** (o diálogo do caso de suporte: o ticket saiu,
//   o resgate falhou no cliente): só se enxerga pelo log do Roblox
//   (`client_health::join_failure`, código 403/429/525). A espera pelo jogo
//   acaba na hora e a fila espera do mesmo jeito antes da próxima conta. Essa
//   conta **não** é reaberta sozinha: reabrir seria fechar o cliente dela (com
//   o diálogo) ou abrir um segundo cliente da mesma conta.
// - O aviso explicando ("Roblox is limiting logins from this connection") sai
//   **uma vez por sequência**, não uma por conta; cada espera ganha só uma
//   linha curta.
// - Sem 429, nada muda: a espera é zero (`rate_limit_wait_ms`).

/// A espera depois de cada 429 seguido, sem `Retry-After`.
const RATE_LIMIT_BACKOFF_SECS: [u64; 4] = [15, 30, 60, 120];
/// O `Retry-After` vale, mas dentro destes limites: abaixo do piso a fila
/// voltaria a bater em seguida; acima do teto ela ficaria parada à toa.
const RATE_LIMIT_RETRY_AFTER_MIN_SECS: u64 = 5;
const RATE_LIMIT_RETRY_AFTER_MAX_SECS: u64 = 300;

/// O launch de uma conta (o Play) devolve isto quando o 429 a mandou de volta
/// para a fila: `launch_roblox` não marca falha e deixa o laço tentá-la.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const RATE_LIMIT_DEFERRED: &str = "launch-rate-limit-deferred";

/// O que a linha da conta mostra na fila (Painel de Sessão) enquanto ela espera
/// a vez de novo. Em inglês: quem traduz é o front (`reconnectErrorText` em
/// src/utils/autoReconnect.ts).
const RATE_LIMIT_QUEUE_NOTE: &str = "Roblox is limiting logins from this connection, so the queue is slowing down";

/// Quanto esperar depois do `streak`-ésimo 429 seguido (1 = o primeiro).
fn rate_limit_backoff_ms(streak: u32, retry_after_secs: Option<u64>) -> u64 {
    if let Some(seconds) = retry_after_secs.filter(|s| *s > 0) {
        return seconds.clamp(RATE_LIMIT_RETRY_AFTER_MIN_SECS, RATE_LIMIT_RETRY_AFTER_MAX_SECS) * 1_000;
    }
    let index = (streak.max(1) - 1).min(RATE_LIMIT_BACKOFF_SECS.len() as u32 - 1) as usize;
    RATE_LIMIT_BACKOFF_SECS[index] * 1_000
}

/// A entrada falhou no cliente por recusa do Roblox (403/429/525), lida no log?
/// O agrupamento é o da reconexão (`join_failure_action`), nada duplicado.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn join_failure_is_refusal(code: Option<u32>) -> bool {
    join_failure_action(code) == JoinFailureAction::Refused
}

/// A fila parou por um 429: quanto espera, se é o primeiro aviso da sequência
/// e qual tentativa da conta é esta.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RateLimitPause {
    wait_ms: u64,
    first_notice: bool,
    attempt: u32,
}

impl LaunchQueue {
    /// Quanto a próxima conta desta sequência ainda espera pelo último 429.
    /// Zero sem 429 (ou de outra sequência).
    fn rate_limit_wait_ms(&self, generation: u64, now_ms: u64) -> u64 {
        if !self.is_owner(generation) {
            return 0;
        }
        self.rate_limit_until_ms.saturating_sub(now_ms)
    }

    /// Mais um 429 seguido: cresce a espera e diz se o aviso ainda não saiu.
    fn note_rate_limit(&mut self, retry_after_secs: Option<u64>, now_ms: u64) -> (u64, bool) {
        self.rate_limit_streak = self.rate_limit_streak.saturating_add(1);
        let wait_ms = rate_limit_backoff_ms(self.rate_limit_streak, retry_after_secs);
        self.rate_limit_until_ms = self.rate_limit_until_ms.max(now_ms + wait_ms);
        let first_notice = !self.rate_limit_noticed;
        self.rate_limit_noticed = true;
        (wait_ms, first_notice)
    }

    /// 429 no ticket desta conta: ela volta para `queued` no mesmo lugar (a
    /// próxima a sair) e a fila espera. `None` quando não dá para adiar — a
    /// fila é de outro lote, a conta não está abrindo, ou o limite de
    /// tentativas acabou — e aí o chamador segue o caminho de falha de sempre.
    fn defer_rate_limited(
        &mut self,
        generation: u64,
        user_id: i64,
        retry_after_secs: Option<u64>,
        retry_limit: u32,
        now_ms: u64,
    ) -> Option<RateLimitPause> {
        if !self.is_owner(generation) {
            return None;
        }
        let entry = self.entries.iter().find(|e| e.user_id == user_id)?;
        if entry.state != LaunchQueueState::Launching
            // O limite conta **novas tentativas**, como no 403 (`ticket_403_retries`).
            || retry_limit_reached(entry.rate_limit_tries, retry_limit)
        {
            return None;
        }
        let (wait_ms, first_notice) = self.note_rate_limit(retry_after_secs, now_ms);
        let entry = self.entries.iter_mut().find(|e| e.user_id == user_id)?;
        entry.rate_limit_tries = entry.rate_limit_tries.saturating_add(1);
        entry.state = LaunchQueueState::Queued;
        entry.error = Some(RATE_LIMIT_QUEUE_NOTE.to_string());
        entry.updated_at_ms = now_ms;
        Some(RateLimitPause {
            wait_ms,
            first_notice,
            attempt: entry.rate_limit_tries + 1,
        })
    }

    /// O cliente da conta anterior mostrou a recusa (429 lido no log): a fila
    /// espera antes da próxima. A conta não volta para a fila (ver o topo).
    fn note_client_refusal(&mut self, generation: u64, now_ms: u64) -> Option<RateLimitPause> {
        if !self.is_owner(generation) {
            return None;
        }
        let (wait_ms, first_notice) = self.note_rate_limit(None, now_ms);
        Some(RateLimitPause {
            wait_ms,
            first_notice,
            attempt: self.rate_limit_streak,
        })
    }

    /// Uma conta passou sem 429: o próximo 429 volta a esperar o mínimo. A
    /// espera que já está correndo não encurta.
    fn clear_rate_limit_streak(&mut self, generation: u64) {
        if self.is_owner(generation) {
            self.rate_limit_streak = 0;
        }
    }

    /// Quantas vezes esta conta já voltou para a fila por 429.
    fn rate_limit_tries_of(&self, user_id: i64) -> u32 {
        self.entries
            .iter()
            .find(|e| e.user_id == user_id)
            .map(|e| e.rate_limit_tries)
            .unwrap_or(0)
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl LaunchSequenceGuard {
    /// `LaunchQueue::defer_rate_limited` desta sequência, com o evento da fila.
    fn defer_rate_limited(&self, user_id: i64, retry_after_secs: Option<u64>, retry_limit: u32) -> Option<RateLimitPause> {
        let (pause, payload) = with_launch_queue(|queue| {
            queue.defer_rate_limited(self.generation, user_id, retry_after_secs, retry_limit, launch_queue_now_ms())
        });
        if pause.is_some() {
            emit_launch_queue(&self.app, &payload);
        }
        pause
    }

    fn note_client_refusal(&self) -> Option<RateLimitPause> {
        with_launch_queue(|queue| queue.note_client_refusal(self.generation, launch_queue_now_ms())).0
    }

    fn clear_rate_limit_streak(&self) {
        with_launch_queue(|queue| queue.clear_rate_limit_streak(self.generation));
    }

    fn rate_limit_wait(&self) -> std::time::Duration {
        let ms = with_launch_queue(|queue| queue.rate_limit_wait_ms(self.generation, launch_queue_now_ms())).0;
        std::time::Duration::from_millis(ms)
    }

    /// Esta conta já voltou para a fila por 429 (a próxima tentativa vai sem
    /// refresh de sessão)?
    fn is_rate_limit_retry(&self, user_id: i64) -> bool {
        with_launch_queue(|queue| queue.rate_limit_tries_of(user_id)).0 > 0
    }
}

/// O aviso da sequência e a linha curta de cada espera, no log da conta.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn rate_limit_pause_lines(pause: RateLimitPause, retrying_this_account: bool) -> Vec<(&'static str, LogMsg)> {
    let mut lines = Vec::new();
    if pause.first_notice {
        lines.push((
            "warn",
            log_msg!("Roblox is limiting logins from this connection (429). The queue slows down on its own and tries again; no account leaves the queue and no client is closed."),
        ));
    }
    let seconds = pause.wait_ms.div_ceil(1_000);
    lines.push(if retrying_this_account {
        (
            "info",
            log_msg!(
                "Trying this account again in {{seconds}}s (attempt {{attempt}})",
                seconds = seconds,
                attempt = pause.attempt
            ),
        )
    } else {
        ("info", log_msg!("Waiting {{seconds}}s before the next account", seconds = seconds))
    });
    lines
}

/// Espera o 429 passar antes do ticket da conta `user_id`. `true` quando a
/// espera acabou; `false` quando foi interrompida (Close All, a conta saiu da
/// fila pelo X ou pelo "Stop queue", a fila foi pausada) — o laço volta ao
/// topo e decide de lá.
#[cfg(target_os = "windows")]
async fn wait_rate_limit_gate(sequence: &LaunchSequenceGuard, user_id: i64, cancelled: impl Fn() -> bool) -> bool {
    loop {
        let left = sequence.rate_limit_wait();
        if left.is_zero() {
            return true;
        }
        if cancelled() || !sequence.is_queued(user_id) || sequence.is_paused() {
            return false;
        }
        tokio::time::sleep(next_wait_slice(left)).await;
    }
}

#[cfg(test)]
mod launch_rate_limit_tests {
    use super::*;

    const T0: u64 = 1_000_000;

    fn request() -> LaunchRequest {
        LaunchRequest {
            place_id: 1,
            ..LaunchRequest::default()
        }
    }

    /// Fila de um lote com `ids`, a primeira já abrindo.
    fn queue_with(ids: &[i64]) -> (LaunchQueue, u64) {
        let mut queue = LaunchQueue::default();
        let generation = match queue.admit(ids, &request(), T0) {
            Admission::Started(generation) => generation,
            other => panic!("unexpected {other:?}"),
        };
        (queue, generation)
    }

    fn launch_next(queue: &mut LaunchQueue, generation: u64) -> i64 {
        let next = queue.next_or_finish(generation).expect("someone queued");
        assert!(queue.set_state_owned(generation, next.user_id, LaunchQueueState::Launching, None, T0));
        next.user_id
    }

    #[test]
    fn the_backoff_grows_15_30_60_120_and_stays_there() {
        let waits: Vec<u64> = (1..=6).map(|streak| rate_limit_backoff_ms(streak, None)).collect();
        assert_eq!(waits, vec![15_000, 30_000, 60_000, 120_000, 120_000, 120_000]);
    }

    #[test]
    fn retry_after_wins_within_its_limits() {
        assert_eq!(rate_limit_backoff_ms(1, Some(42)), 42_000);
        assert_eq!(rate_limit_backoff_ms(4, Some(42)), 42_000);
        assert_eq!(rate_limit_backoff_ms(1, Some(1)), 5_000);
        assert_eq!(rate_limit_backoff_ms(1, Some(3_600)), 300_000);
        assert_eq!(rate_limit_backoff_ms(2, Some(0)), 30_000);
    }

    #[test]
    fn without_a_429_nothing_waits() {
        let (mut queue, generation) = queue_with(&[1, 2, 3]);
        assert_eq!(queue.rate_limit_wait_ms(generation, T0), 0);
        launch_next(&mut queue, generation);
        assert_eq!(queue.rate_limit_wait_ms(generation, T0 + 5), 0);
    }

    #[test]
    fn a_ticket_429_puts_the_same_account_back_first_in_line() {
        let (mut queue, generation) = queue_with(&[1, 2, 3]);
        assert_eq!(launch_next(&mut queue, generation), 1);
        let pause = queue.defer_rate_limited(generation, 1, None, 0, T0).expect("deferred");
        assert_eq!(pause, RateLimitPause { wait_ms: 15_000, first_notice: true, attempt: 2 });
        assert_eq!(queue.state_of(1), Some(LaunchQueueState::Queued));
        assert_eq!(queue.entries[0].error.as_deref(), Some(RATE_LIMIT_QUEUE_NOTE));
        // Ninguém saiu da fila e a próxima a sair é a mesma conta.
        assert_eq!(queue.queued_count_for(generation), 3);
        assert_eq!(queue.next_or_finish(generation).map(|n| n.user_id), Some(1));
        // Toda conta da sequência espera o 429 passar, não só a que tomou.
        assert_eq!(queue.rate_limit_wait_ms(generation, T0 + 5_000), 10_000);
        assert_eq!(queue.rate_limit_wait_ms(generation, T0 + 15_000), 0);
        // Na volta, o estado sai do aviso.
        assert!(queue.set_state_owned(generation, 1, LaunchQueueState::Launching, None, T0 + 15_000));
        assert_eq!(queue.entries[0].error, None);
    }

    #[test]
    fn repeated_429s_grow_the_wait_and_honour_retry_after() {
        let (mut queue, generation) = queue_with(&[1, 2]);
        launch_next(&mut queue, generation);
        let first = queue.defer_rate_limited(generation, 1, None, 0, T0).unwrap();
        launch_next(&mut queue, generation);
        let second = queue.defer_rate_limited(generation, 1, None, 0, T0 + 15_000).unwrap();
        launch_next(&mut queue, generation);
        let third = queue.defer_rate_limited(generation, 1, Some(90), 0, T0 + 45_000).unwrap();
        assert_eq!((first.wait_ms, second.wait_ms, third.wait_ms), (15_000, 30_000, 90_000));
        assert_eq!((first.attempt, second.attempt, third.attempt), (2, 3, 4));
        assert_eq!(queue.rate_limit_wait_ms(generation, T0 + 45_000), 90_000);
    }

    #[test]
    fn the_notice_goes_out_once_per_sequence_not_once_per_account() {
        let (mut queue, generation) = queue_with(&[1, 2, 3]);
        let mut notices = 0;
        for user_id in [1, 2, 3] {
            // A 1 toma 429, volta, passa; a 2 toma 429; e assim por diante.
            assert_eq!(launch_next(&mut queue, generation), user_id);
            notices += usize::from(queue.defer_rate_limited(generation, user_id, None, 0, T0).unwrap().first_notice);
            assert_eq!(launch_next(&mut queue, generation), user_id);
            assert!(queue.set_state_owned(generation, user_id, LaunchQueueState::Done, None, T0));
            queue.clear_rate_limit_streak(generation);
        }
        assert_eq!(notices, 1);
        // Uma sequência nova avisa de novo.
        assert!(queue.release(generation, T0));
        let (_, generation) = {
            let generation = match queue.admit(&[4], &request(), T0) {
                Admission::Started(g) => g,
                other => panic!("unexpected {other:?}"),
            };
            ((), generation)
        };
        assert_eq!(queue.rate_limit_wait_ms(generation, T0), 0);
        launch_next(&mut queue, generation);
        assert!(queue.defer_rate_limited(generation, 4, None, 0, T0).unwrap().first_notice);
    }

    #[test]
    fn a_pass_without_429_resets_the_growth_but_not_the_running_wait() {
        let (mut queue, generation) = queue_with(&[1, 2]);
        launch_next(&mut queue, generation);
        queue.defer_rate_limited(generation, 1, None, 0, T0).unwrap();
        launch_next(&mut queue, generation);
        queue.defer_rate_limited(generation, 1, None, 0, T0).unwrap();
        queue.clear_rate_limit_streak(generation);
        assert_eq!(queue.rate_limit_wait_ms(generation, T0), 30_000);
        launch_next(&mut queue, generation);
        assert_eq!(queue.defer_rate_limited(generation, 1, None, 0, T0 + 30_000).unwrap().wait_ms, 15_000);
    }

    #[test]
    fn the_retry_limit_still_applies() {
        let (mut queue, generation) = queue_with(&[1]);
        // Limite 2 = duas novas tentativas; o terceiro 429 falha como antes.
        for _ in 0..2 {
            launch_next(&mut queue, generation);
            assert!(queue.defer_rate_limited(generation, 1, None, 2, T0).is_some());
        }
        launch_next(&mut queue, generation);
        assert_eq!(queue.defer_rate_limited(generation, 1, None, 2, T0), None);
        assert_eq!(queue.state_of(1), Some(LaunchQueueState::Launching));
    }

    #[test]
    fn a_waiting_account_can_still_be_cancelled_or_stopped() {
        let (mut queue, generation) = queue_with(&[1, 2]);
        launch_next(&mut queue, generation);
        queue.defer_rate_limited(generation, 1, None, 0, T0).unwrap();
        assert!(queue.request_cancel(1, T0));
        assert_eq!(queue.state_of(1), Some(LaunchQueueState::Cancelled));

        let (mut queue, generation) = queue_with(&[1, 2]);
        launch_next(&mut queue, generation);
        queue.defer_rate_limited(generation, 1, None, 0, T0).unwrap();
        assert_eq!(queue.cancel_queued(T0), 2);
    }

    #[test]
    fn only_the_owner_and_a_launching_account_are_deferred() {
        let (mut queue, generation) = queue_with(&[1, 2]);
        // Ainda na fila, não abrindo.
        assert_eq!(queue.defer_rate_limited(generation, 1, None, 0, T0), None);
        launch_next(&mut queue, generation);
        assert_eq!(queue.defer_rate_limited(generation + 1, 1, None, 0, T0), None);
        assert_eq!(queue.note_client_refusal(generation + 1, T0), None);
        assert_eq!(queue.rate_limit_wait_ms(generation, T0), 0);
    }

    #[test]
    fn a_429_inside_the_client_slows_the_next_account_with_one_notice() {
        let (mut queue, generation) = queue_with(&[1, 2, 3]);
        launch_next(&mut queue, generation);
        let first = queue.note_client_refusal(generation, T0).unwrap();
        assert_eq!(first, RateLimitPause { wait_ms: 15_000, first_notice: true, attempt: 1 });
        let second = queue.note_client_refusal(generation, T0 + 15_000).unwrap();
        assert_eq!(second, RateLimitPause { wait_ms: 30_000, first_notice: false, attempt: 2 });
        assert_eq!(queue.rate_limit_wait_ms(generation, T0 + 15_000), 30_000);
        // A conta do cliente recusado não volta para a fila.
        assert_eq!(queue.state_of(1), Some(LaunchQueueState::Launching));
    }

    #[test]
    fn only_refusal_codes_from_the_client_log_count() {
        assert!(join_failure_is_refusal(Some(429)));
        assert!(join_failure_is_refusal(Some(403)));
        assert!(join_failure_is_refusal(Some(525)));
        assert!(!join_failure_is_refusal(Some(279)));
        assert!(!join_failure_is_refusal(None));
    }

    #[test]
    fn a_refused_join_ends_the_wait_after_the_anti_captcha_floor() {
        let plan = join_wait_plan(10, std::time::Duration::ZERO, 0);
        assert!(!join_wait_done(plan.floor.saturating_sub(std::time::Duration::from_millis(1)), plan, JoinSignal::Refused));
        assert!(join_wait_done(plan.floor, plan, JoinSignal::Refused));
    }

    #[test]
    fn the_notice_line_is_logged_once_and_each_wait_gets_a_short_line() {
        let first = rate_limit_pause_lines(RateLimitPause { wait_ms: 15_000, first_notice: true, attempt: 2 }, true);
        assert_eq!(first.len(), 2);
        assert_eq!(first[0].0, "warn");
        let later = rate_limit_pause_lines(RateLimitPause { wait_ms: 29_500, first_notice: false, attempt: 3 }, false);
        assert_eq!(later.len(), 1);
        assert_eq!(later[0].0, "info");
    }
}

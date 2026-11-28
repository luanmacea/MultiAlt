// Sessões de jogo da página Session (histórico de sessões, 14/11/2026): os
// eventos por conta do `RAMSessionHistory.jsonl` agrupados em "uma ida ao
// jogo" com várias contas. Incluído em data/session_history.rs. Ver
// docs/features/history.md, "Histórico de sessões na página Session".
//
// **O que é uma sessão de jogo:** o período em que uma ou mais contas ficaram
// no **mesmo jogo** (o place de entrada), sem um buraco maior que
// `GAME_SESSION_GAP_MS` entre a saída de uma e a entrada da próxima. Assim:
// - o lote que a pessoa abriu num jogo e jogou até a última conta sair é uma
//   sessão só, mesmo que as contas entrem e saiam em horas diferentes;
// - queda + volta (Auto Rejoin, reconexão) e teleporte para um sub-place não
//   partem a sessão: viram "rejoins" e "teleports" da conta;
// - duas contas em jogos diferentes ao mesmo tempo são duas sessões;
// - parar e voltar ao mesmo jogo depois de mais de 5 min é sessão nova.
//
// Puro: nada aqui lê disco nem relógio — `now_ms` e quem está em jogo agora
// vêm de quem chama.

/// Buraco máximo entre uma conta sair e a próxima entrar no mesmo jogo para a
/// sessão continuar a mesma (cobre a volta do Auto Rejoin e da reconexão).
pub const GAME_SESSION_GAP_MS: i64 = 5 * 60_000;
/// Quantas sessões a tela recebe no máximo (a retenção do arquivo já limita a
/// 90 dias; isto só segura uma lista absurda).
pub const MAX_GAME_SESSIONS: usize = 300;

/// Uma conta dentro de uma sessão de jogo (a linha da sessão expandida).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSessionAccount {
    pub user_id: i64,
    /// Primeira entrada da conta nesta sessão.
    pub joined_at: i64,
    /// Última saída; `None` em jogo ou sem fim registrado.
    pub left_at: Option<i64>,
    /// Tempo em jogo somado (sem os intervalos entre queda e volta).
    pub play_ms: i64,
    /// Quantas vezes caiu (desconectou, kick, servidor fechou, crash).
    pub drops: u32,
    /// Quantas vezes entrou de novo depois da primeira entrada.
    pub rejoins: u32,
    /// Teleportes para outro place/servidor sem sair.
    pub teleports: u32,
    /// Job IDs por onde passou, na ordem.
    pub servers: Vec<String>,
    /// Região do último servidor (quando a geolocalização respondeu).
    pub region: Option<String>,
    /// Como a conta terminou a sessão (o fim do último trecho).
    pub end: SessionEnd,
    pub drop_kind: Option<String>,
    pub reason: Option<String>,
    pub code: Option<u32>,
    pub message: Option<String>,
}

/// Uma sessão de jogo: a linha do histórico da página Session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSession {
    /// `<place>-<início>`: estável enquanto a primeira entrada continuar no arquivo.
    pub id: String,
    pub place_id: Option<i64>,
    pub started_at: i64,
    /// Quando a última conta saiu; `None` com alguém em jogo.
    pub ended_at: Option<i64>,
    pub ongoing: bool,
    pub account_count: usize,
    /// Do início ao fim (relógio de parede; em jogo, até `now_ms`).
    pub duration_ms: i64,
    /// Soma do tempo em jogo de cada conta (PRO).
    pub play_ms: i64,
    /// Contas em jogo agora (a tela soma o tempo delas enquanto anda).
    pub playing_accounts: usize,
    pub drops: u32,
    pub rejoins: u32,
    /// Como a sessão acabou: o fim da última conta a sair.
    pub end: SessionEnd,
    /// Uma linha por conta (PRO; vazio na grátis).
    pub accounts: Vec<GameSessionAccount>,
    /// Linhas do arquivo que formam a sessão (apagar = tirar estas).
    #[serde(skip)]
    events: Vec<usize>,
}

impl GameSession {
    /// Só o resumo (build grátis): quando, jogo, quantas contas, duração.
    pub fn summary_only(mut self) -> Self {
        self.accounts = Vec::new();
        self.play_ms = 0;
        self.playing_accounts = 0;
        self.drops = 0;
        self.rejoins = 0;
        self.end = if self.ongoing { SessionEnd::Ongoing } else { SessionEnd::Unknown };
        self
    }
}

/// Um trecho contínuo de uma conta num jogo: da entrada até sair, cair ou
/// fechar (teleporte não corta).
#[derive(Debug, Clone)]
struct Stint {
    user_id: i64,
    place_id: Option<i64>,
    start: i64,
    end: Option<i64>,
    end_kind: SessionEnd,
    drop_kind: Option<String>,
    reason: Option<String>,
    code: Option<u32>,
    message: Option<String>,
    servers: Vec<String>,
    region: Option<String>,
    teleports: u32,
    events: Vec<usize>,
}

impl Stint {
    fn open(index: usize, event: &HistoryEvent) -> Self {
        Self {
            user_id: event.user_id,
            place_id: event.place_id,
            start: event.at,
            end: None,
            end_kind: SessionEnd::Ongoing,
            drop_kind: None,
            reason: None,
            code: None,
            message: None,
            servers: event.job_id.iter().cloned().collect(),
            region: None,
            teleports: 0,
            events: vec![index],
        }
    }

    fn add_server(&mut self, job_id: &Option<String>) {
        if let Some(job) = job_id {
            if !self.servers.contains(job) {
                self.servers.push(job.clone());
            }
        }
    }

    fn close(&mut self, index: usize, event: &HistoryEvent, kind: SessionEnd) {
        self.end = Some(event.at.max(self.start));
        self.end_kind = kind;
        self.events.push(index);
        if kind == SessionEnd::Dropped {
            self.drop_kind = event.drop_kind.clone();
            self.reason = event.reason.clone();
            self.code = event.code;
            self.message = event.message.clone();
        }
    }

    /// Até onde o trecho alcança para juntar o próximo (em jogo: sem fim).
    fn reach(&self) -> i64 {
        match (self.end_kind, self.end) {
            (SessionEnd::Ongoing, _) => i64::MAX,
            (_, Some(end)) => end,
            (_, None) => self.start,
        }
    }

    fn play_ms(&self, now_ms: i64) -> i64 {
        let end = match (self.end_kind, self.end) {
            (_, Some(end)) => end,
            (SessionEnd::Ongoing, None) => now_ms,
            (_, None) => self.start,
        };
        (end - self.start).max(0)
    }
}

/// Os trechos de cada conta. Eventos sem sessão aberta (fim sem entrada,
/// moderação) não entram em trecho nenhum.
fn stints_of(events: &[HistoryEvent], playing: &HashSet<i64>) -> Vec<Stint> {
    let mut order: Vec<usize> = (0..events.len()).collect();
    order.sort_by_key(|&i| (events[i].user_id, events[i].at, i));

    let mut out = Vec::new();
    let mut open: Option<Stint> = None;
    let mut current_user: Option<i64> = None;
    let finish = |open: &mut Option<Stint>, out: &mut Vec<Stint>, user: i64| {
        if let Some(mut stint) = open.take() {
            if !playing.contains(&user) {
                stint.end_kind = SessionEnd::Unknown;
            }
            out.push(stint);
        }
    };
    for i in order {
        let event = &events[i];
        if current_user != Some(event.user_id) {
            if let Some(user) = current_user {
                finish(&mut open, &mut out, user);
            }
            current_user = Some(event.user_id);
        }
        match event.kind {
            HistoryEventKind::Joined => {
                if let Some(mut stint) = open.take() {
                    // Entrou de novo sem fim registrado: o trecho anterior acabou aqui.
                    stint.end = Some(event.at.max(stint.start));
                    stint.end_kind = SessionEnd::Closed;
                    out.push(stint);
                }
                open = Some(Stint::open(i, event));
            }
            HistoryEventKind::Teleported => match open.as_mut() {
                Some(stint) => {
                    stint.teleports += 1;
                    stint.add_server(&event.job_id);
                    stint.region = None;
                    stint.events.push(i);
                }
                None => open = Some(Stint::open(i, event)),
            },
            HistoryEventKind::Region => {
                if let Some(stint) = open.as_mut() {
                    stint.region = event.region.clone();
                    stint.events.push(i);
                }
            }
            HistoryEventKind::Left
            | HistoryEventKind::Dropped
            | HistoryEventKind::Closed
            | HistoryEventKind::AppClosed => {
                if let Some(mut stint) = open.take() {
                    let kind = match event.kind {
                        HistoryEventKind::Left => SessionEnd::Left,
                        HistoryEventKind::Dropped => SessionEnd::Dropped,
                        HistoryEventKind::AppClosed => SessionEnd::AppClosed,
                        _ => SessionEnd::Closed,
                    };
                    stint.close(i, event, kind);
                    out.push(stint);
                }
            }
            HistoryEventKind::Moderated | HistoryEventKind::Reconnect => {}
        }
    }
    if let Some(user) = current_user {
        finish(&mut open, &mut out, user);
    }
    out
}

fn account_of(stints: &[&Stint], now_ms: i64) -> GameSessionAccount {
    let last = stints.last().expect("an account has at least one stint");
    let mut servers: Vec<String> = Vec::new();
    for stint in stints {
        for job in &stint.servers {
            if !servers.contains(job) {
                servers.push(job.clone());
            }
        }
    }
    let ongoing = last.end_kind == SessionEnd::Ongoing;
    GameSessionAccount {
        user_id: last.user_id,
        joined_at: stints.iter().map(|s| s.start).min().unwrap_or(last.start),
        left_at: if ongoing || last.end.is_none() { None } else { stints.iter().filter_map(|s| s.end).max() },
        play_ms: stints.iter().map(|s| s.play_ms(now_ms)).sum(),
        drops: stints.iter().filter(|s| s.end_kind == SessionEnd::Dropped).count() as u32,
        rejoins: stints.len().saturating_sub(1) as u32,
        teleports: stints.iter().map(|s| s.teleports).sum(),
        servers,
        region: stints.iter().rev().find_map(|s| s.region.clone()),
        end: last.end_kind,
        drop_kind: last.drop_kind.clone(),
        reason: last.reason.clone(),
        code: last.code,
        message: last.message.clone(),
    }
}

fn session_of(mut stints: Vec<Stint>, now_ms: i64) -> GameSession {
    stints.sort_by_key(|s| (s.start, s.user_id));
    let started_at = stints.first().map(|s| s.start).unwrap_or(0);
    let place_id = stints.first().and_then(|s| s.place_id);
    let ongoing = stints.iter().any(|s| s.end_kind == SessionEnd::Ongoing);

    let mut users: Vec<i64> = stints.iter().map(|s| s.user_id).collect();
    users.dedup();
    let mut seen = HashSet::new();
    users.retain(|u| seen.insert(*u));
    let accounts: Vec<GameSessionAccount> = users
        .iter()
        .map(|user| {
            let mine: Vec<&Stint> = stints.iter().filter(|s| s.user_id == *user).collect();
            account_of(&mine, now_ms)
        })
        .collect();

    // Quem saiu por último diz como a sessão acabou.
    let last_out = stints.iter().max_by_key(|s| (s.end.unwrap_or(s.start), s.start));
    let ended_at = if ongoing { None } else { last_out.map(|s| s.end.unwrap_or(s.start)) };
    let end = if ongoing {
        SessionEnd::Ongoing
    } else {
        last_out.map(|s| s.end_kind).unwrap_or(SessionEnd::Unknown)
    };
    let mut events: Vec<usize> = stints.iter().flat_map(|s| s.events.iter().copied()).collect();
    events.sort_unstable();
    GameSession {
        id: format!("{}-{started_at}", place_id.unwrap_or(0)),
        place_id,
        started_at,
        ended_at,
        ongoing,
        account_count: accounts.len(),
        duration_ms: (ended_at.unwrap_or(now_ms) - started_at).max(0),
        play_ms: accounts.iter().map(|a| a.play_ms).sum(),
        playing_accounts: accounts.iter().filter(|a| a.end == SessionEnd::Ongoing).count(),
        drops: accounts.iter().map(|a| a.drops).sum(),
        rejoins: accounts.iter().map(|a| a.rejoins).sum(),
        end,
        accounts,
        events,
    }
}

/// As sessões de jogo, da mais nova para a mais velha. `playing`: contas em
/// jogo agora (sessão sem fim de quem não está mais em jogo não é "em jogo").
pub fn build_game_sessions(events: &[HistoryEvent], playing: &HashSet<i64>, now_ms: i64) -> Vec<GameSession> {
    let mut stints = stints_of(events, playing);
    stints.sort_by_key(|s| (s.start, s.user_id));

    // Cada grupo: os trechos e até onde ele alcança.
    let mut groups: Vec<(Vec<Stint>, i64)> = Vec::new();
    for stint in stints {
        let target = groups.iter().rposition(|(members, reach)| {
            members[0].place_id == stint.place_id && reach.saturating_add(GAME_SESSION_GAP_MS) >= stint.start
        });
        let reach = stint.reach();
        match target {
            Some(index) => {
                let group = &mut groups[index];
                group.1 = group.1.max(reach);
                group.0.push(stint);
            }
            None => groups.push((vec![stint], reach)),
        }
    }
    let mut sessions: Vec<GameSession> = groups.into_iter().map(|(members, _)| session_of(members, now_ms)).collect();
    sessions.sort_by(|a, b| b.started_at.cmp(&a.started_at).then_with(|| a.id.cmp(&b.id)));
    sessions
}

/// O que a tela recebe: as sessões, quantas existem e se é a lista inteira
/// com os detalhes (PRO) ou só a última, em resumo (grátis).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct GameSessionsPage {
    pub sessions: Vec<GameSession>,
    pub total: usize,
    pub full: bool,
    /// Quando o backend contou o tempo (a tela soma daqui em diante).
    pub as_of: i64,
}

/// PRO: todas (até `MAX_GAME_SESSIONS`) com as contas. Grátis: só a mais nova,
/// em resumo. Puro.
pub fn game_sessions_page(mut sessions: Vec<GameSession>, pro: bool, now_ms: i64) -> GameSessionsPage {
    let total = sessions.len();
    if pro {
        sessions.truncate(MAX_GAME_SESSIONS);
    } else {
        sessions.truncate(1);
        sessions = sessions.into_iter().map(GameSession::summary_only).collect();
    }
    GameSessionsPage { sessions, total, full: pro, as_of: now_ms }
}

/// Tira do arquivo as sessões pedidas (nunca a que está em jogo agora).
/// Devolve (o que fica, o que saiu). Puro.
pub fn without_game_sessions(
    events: Vec<HistoryEvent>,
    ids: &[String],
    playing: &HashSet<i64>,
    now_ms: i64,
) -> (Vec<HistoryEvent>, Vec<HistoryEvent>) {
    let doomed: HashSet<usize> = build_game_sessions(&events, playing, now_ms)
        .into_iter()
        .filter(|s| !s.ongoing && ids.contains(&s.id))
        .flat_map(|s| s.events)
        .collect();
    split_events(events, |i, _| doomed.contains(&i))
}

fn split_events(
    events: Vec<HistoryEvent>,
    remove: impl Fn(usize, &HistoryEvent) -> bool,
) -> (Vec<HistoryEvent>, Vec<HistoryEvent>) {
    let mut kept = Vec::with_capacity(events.len());
    let mut removed = Vec::new();
    for (i, event) in events.into_iter().enumerate() {
        if remove(i, &event) {
            removed.push(event);
        } else {
            kept.push(event);
        }
    }
    (kept, removed)
}

#[cfg(test)]
mod game_sessions_tests {
    use super::*;

    const MIN: i64 = 60_000;

    fn joined(at: i64, uid: i64, place: i64, job: &str) -> HistoryEvent {
        HistoryEvent::new(at, uid, HistoryEventKind::Joined).at_place(Some(place), Some(job.into()))
    }
    fn ev(at: i64, uid: i64, kind: HistoryEventKind) -> HistoryEvent {
        HistoryEvent::new(at, uid, kind)
    }
    fn none() -> HashSet<i64> {
        HashSet::new()
    }

    /// O lote aberto num jogo é uma sessão só, mesmo com as contas entrando e
    /// saindo em horas diferentes; o fim é o da última a sair.
    #[test]
    fn accounts_in_the_same_game_at_overlapping_times_are_one_session() {
        let events = vec![
            joined(0, 1, 10, "a"),
            joined(30_000, 2, 10, "a"),
            joined(60_000, 3, 10, "b"),
            ev(40 * MIN, 2, HistoryEventKind::Left),
            ev(50 * MIN, 1, HistoryEventKind::Closed),
            ev(70 * MIN, 3, HistoryEventKind::Left),
        ];
        let sessions = build_game_sessions(&events, &none(), 100 * MIN);
        assert_eq!(sessions.len(), 1);
        let s = &sessions[0];
        assert_eq!((s.place_id, s.account_count, s.started_at, s.ended_at), (Some(10), 3, 0, Some(70 * MIN)));
        assert_eq!(s.duration_ms, 70 * MIN);
        assert_eq!(s.end, SessionEnd::Left);
        assert_eq!(s.play_ms, 50 * MIN + (40 * MIN - 30_000) + (70 * MIN - 60_000));
        assert!(!s.ongoing);
        assert_eq!(s.id, "10-0");
        assert_eq!(s.accounts.iter().map(|a| a.user_id).collect::<Vec<_>>(), vec![1, 2, 3]);
    }

    /// Queda e volta (Auto Rejoin) e teleporte não partem a sessão: viram
    /// contadores da conta.
    #[test]
    fn a_drop_and_rejoin_and_a_teleport_stay_in_the_same_session() {
        let mut drop = ev(10 * MIN, 1, HistoryEventKind::Dropped);
        drop.drop_kind = Some("disconnected".into());
        drop.reason = Some("connectionLost".into());
        drop.code = Some(277);
        let mut region = ev(11 * MIN, 1, HistoryEventKind::Region);
        region.region = Some("Miami, US".into());
        let events = vec![
            joined(0, 1, 10, "a"),
            drop,
            joined(11 * MIN, 1, 10, "b"),
            region,
            HistoryEvent::new(20 * MIN, 1, HistoryEventKind::Teleported).at_place(Some(99), Some("c".into())),
            ev(30 * MIN, 1, HistoryEventKind::Left),
        ];
        let sessions = build_game_sessions(&events, &none(), 40 * MIN);
        assert_eq!(sessions.len(), 1);
        let a = &sessions[0].accounts[0];
        assert_eq!((a.drops, a.rejoins, a.teleports), (1, 1, 1));
        assert_eq!(a.servers, vec!["a", "b", "c"]);
        assert_eq!(a.play_ms, 10 * MIN + 19 * MIN);
        assert_eq!((a.joined_at, a.left_at), (0, Some(30 * MIN)));
        assert_eq!(a.end, SessionEnd::Left);
        // O teleporte zera a região: o servidor novo ainda não foi localizado.
        assert_eq!(a.region, None);
        assert_eq!(sessions[0].place_id, Some(10), "the entry place names the session, not the sub-place");
        assert_eq!((sessions[0].drops, sessions[0].rejoins), (1, 1));
    }

    #[test]
    fn the_region_of_the_server_is_kept_and_the_last_drop_says_how_it_ended() {
        let mut region = ev(MIN, 1, HistoryEventKind::Region);
        region.region = Some("Frankfurt, DE".into());
        let mut drop = ev(5 * MIN, 1, HistoryEventKind::Dropped);
        drop.drop_kind = Some("kicked".into());
        drop.code = Some(267);
        drop.message = Some("AFK".into());
        let sessions = build_game_sessions(&[joined(0, 1, 10, "a"), region, drop], &none(), 60 * MIN);
        let a = &sessions[0].accounts[0];
        assert_eq!(a.region.as_deref(), Some("Frankfurt, DE"));
        assert_eq!((a.end, a.drop_kind.as_deref(), a.code), (SessionEnd::Dropped, Some("kicked"), Some(267)));
        assert_eq!(sessions[0].end, SessionEnd::Dropped);
    }

    #[test]
    fn different_games_or_a_long_break_are_different_sessions() {
        let events = vec![
            joined(0, 1, 10, "a"),
            joined(0, 2, 20, "x"),
            ev(10 * MIN, 1, HistoryEventKind::Left),
            ev(10 * MIN, 2, HistoryEventKind::Left),
            // Volta ao jogo 10 depois de 4 min: a mesma sessão.
            joined(14 * MIN, 1, 10, "b"),
            ev(20 * MIN, 1, HistoryEventKind::Left),
            // Volta depois de 6 min: sessão nova.
            joined(26 * MIN, 1, 10, "c"),
            ev(30 * MIN, 1, HistoryEventKind::Left),
        ];
        let sessions = build_game_sessions(&events, &none(), 60 * MIN);
        let summary: Vec<(Option<i64>, i64, usize)> =
            sessions.iter().map(|s| (s.place_id, s.started_at, s.account_count)).collect();
        assert_eq!(summary, vec![(Some(10), 26 * MIN, 1), (Some(10), 0, 1), (Some(20), 0, 1)]);
        assert_eq!(sessions[1].accounts[0].rejoins, 1);
    }

    #[test]
    fn a_session_with_someone_still_in_game_is_ongoing_and_counts_until_now() {
        let events = vec![joined(0, 1, 10, "a"), joined(MIN, 2, 10, "a"), ev(5 * MIN, 2, HistoryEventKind::Left)];
        let playing: HashSet<i64> = [1].into();
        let s = &build_game_sessions(&events, &playing, 20 * MIN)[0];
        assert!(s.ongoing);
        assert_eq!((s.ended_at, s.end, s.duration_ms), (None, SessionEnd::Ongoing, 20 * MIN));
        assert_eq!(s.play_ms, 20 * MIN + 4 * MIN);
        assert_eq!(s.playing_accounts, 1);
        // Uma conta que entra agora no mesmo jogo cai na sessão em andamento.
        let mut later = events.clone();
        later.push(joined(90 * MIN, 3, 10, "z"));
        let playing: HashSet<i64> = [1, 3].into();
        let sessions = build_game_sessions(&later, &playing, 95 * MIN);
        assert_eq!((sessions.len(), sessions[0].account_count), (1, 3));
    }

    /// Sessão sem fim de quem já não está em jogo: não fica "em jogo" para
    /// sempre nem soma tempo inventado.
    #[test]
    fn an_open_stint_of_an_account_not_playing_has_no_end_and_no_time() {
        let s = &build_game_sessions(&[joined(0, 1, 10, "a")], &none(), 60 * MIN)[0];
        assert!(!s.ongoing);
        assert_eq!((s.end, s.ended_at, s.play_ms, s.duration_ms), (SessionEnd::Unknown, Some(0), 0, 0));
        assert_eq!(s.accounts[0].left_at, None);
    }

    #[test]
    fn moderation_marks_and_ends_without_a_join_are_not_sessions() {
        let events = vec![
            ev(0, 1, HistoryEventKind::Moderated),
            ev(MIN, 2, HistoryEventKind::Left),
            ev(MIN, 2, HistoryEventKind::Region),
        ];
        assert!(build_game_sessions(&events, &none(), 10 * MIN).is_empty());
    }

    /// Linhas antigas (sem `region`, gravadas antes desta versão) e um tipo
    /// novo que esta build não conhece continuam lidos / pulados.
    #[test]
    fn legacy_lines_without_region_still_group() {
        let lines = [
            r#"{"at":0,"userId":7,"kind":"joined","placeId":10,"jobId":"a"}"#,
            r#"{"at":60000,"userId":8,"kind":"joined","placeId":10}"#,
            r#"{"at":120000,"userId":7,"kind":"left"}"#,
            r#"{"at":180000,"userId":8,"kind":"closed"}"#,
            r#"{"at":190000,"userId":8,"kind":"somethingNew"}"#,
        ];
        let events: Vec<HistoryEvent> = lines.iter().filter_map(|l| serde_json::from_str(l).ok()).collect();
        assert_eq!(events.len(), 4);
        let sessions = build_game_sessions(&events, &none(), 10 * MIN);
        assert_eq!(sessions.len(), 1);
        assert_eq!((sessions[0].account_count, sessions[0].duration_ms), (2, 180_000));
        assert_eq!(sessions[0].accounts[1].servers, Vec::<String>::new());
    }

    #[test]
    fn free_gets_only_the_newest_session_in_summary_and_pro_gets_all_with_accounts() {
        let events = vec![
            joined(0, 1, 10, "a"),
            ev(MIN, 1, HistoryEventKind::Left),
            joined(60 * MIN, 1, 20, "b"),
            joined(60 * MIN, 2, 20, "b"),
            ev(70 * MIN, 1, HistoryEventKind::Left),
            ev(71 * MIN, 2, HistoryEventKind::Dropped),
        ];
        let sessions = build_game_sessions(&events, &none(), 80 * MIN);

        let free = game_sessions_page(sessions.clone(), false, 80 * MIN);
        assert_eq!((free.total, free.full, free.sessions.len()), (2, false, 1));
        let last = &free.sessions[0];
        assert_eq!((last.place_id, last.account_count, last.duration_ms), (Some(20), 2, 11 * MIN));
        assert!(last.accounts.is_empty(), "free shows no per-account detail");
        assert_eq!((last.play_ms, last.drops, last.end), (0, 0, SessionEnd::Unknown));

        let pro = game_sessions_page(sessions, true, 80 * MIN);
        assert_eq!((pro.total, pro.full, pro.sessions.len()), (2, true, 2));
        assert_eq!(pro.sessions[0].accounts.len(), 2);
        assert_eq!(pro.sessions[0].end, SessionEnd::Dropped);
    }

    #[test]
    fn the_page_serializes_in_camel_case_without_the_event_indexes() {
        let sessions = build_game_sessions(&[joined(0, 1, 10, "a")], &[1].into(), MIN);
        let json = serde_json::to_value(game_sessions_page(sessions, true, MIN)).unwrap();
        let s = &json["sessions"][0];
        assert_eq!(s["accountCount"], 1);
        assert_eq!(s["playingAccounts"], 1);
        assert_eq!(s["accounts"][0]["userId"], 1);
        assert!(s.get("events").is_none());
        assert_eq!(json["asOf"], MIN);
    }

    #[test]
    fn deleting_a_session_removes_only_its_lines() {
        let events = vec![
            joined(0, 1, 10, "a"),
            ev(MIN, 1, HistoryEventKind::Left),
            ev(2 * MIN, 1, HistoryEventKind::Moderated),
            joined(60 * MIN, 1, 20, "b"),
            ev(61 * MIN, 1, HistoryEventKind::Left),
        ];
        let (kept, removed) = without_game_sessions(events.clone(), &["10-0".into()], &none(), 90 * MIN);
        assert_eq!(removed, events[..2].to_vec());
        assert_eq!(kept, events[2..].to_vec());
        let left = build_game_sessions(&kept, &none(), 90 * MIN);
        assert_eq!(left.iter().map(|s| s.id.clone()).collect::<Vec<_>>(), vec![format!("20-{}", 60 * MIN)]);
        // Um id que não existe não apaga nada.
        let (kept, removed) = without_game_sessions(events.clone(), &["nope".into()], &none(), 90 * MIN);
        assert_eq!((kept.len(), removed.len()), (5, 0));
    }

    #[test]
    fn a_session_still_in_game_is_never_deleted() {
        let events = vec![joined(0, 1, 10, "a")];
        let (kept, removed) = without_game_sessions(events.clone(), &["10-0".into()], &[1].into(), MIN);
        assert_eq!((kept, removed.len()), (events, 0));
    }
}

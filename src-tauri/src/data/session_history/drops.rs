// Relatório de quedas da página Session (pedido do dono, 14/11/2026): "vejo o
// tempo todo pessoas perguntando se a culpa de cair é do MultiAlt". A partir do
// que o histórico já grava, cada queda vira um registro (`DropRecord`) com o
// motivo agrupado em linguagem simples (`DropCategory`), e o relatório ranqueia
// os motivos num período. O relatório é PRO (`ProFeature::DropReport`: o
// comando `get_drop_report` exige licença); a gravação das quedas é das duas
// builds. O diagnóstico com evidência (session_history/drop_diagnosis.rs) só
// existe na build PRO.
// Ver docs/features/history.md, "Por que as contas caíram".
//
// Incluído em data/session_history.rs: usa os trechos (`stints_of`) das
// sessões de jogo.

/// Outras contas que caíram até este tanto antes ou depois contam como "caíram
/// juntas" (a internet ou o roteador, não o MultiAlt).
pub const DROP_TOGETHER_WINDOW_MS: i64 = 60_000;
/// Entrou de novo até este tanto depois de cair: é uma volta (reconexão,
/// Auto Rejoin ou a pessoa).
pub const DROP_REJOIN_WINDOW_MS: i64 = 10 * 60_000;
/// A reconexão automática que terminou até este tanto depois da queda é dela.
const DROP_RECONNECT_WINDOW_MS: i64 = 30 * 60_000;
/// A decisão da reconexão (Report a problem) pode chegar bem depois: sem teto
/// de tentativas, uma conta volta horas depois. Vale até a próxima queda.
const DROP_DECISION_WINDOW_MS: i64 = 24 * 3_600_000;
/// Desfechos da reconexão que contam como "o que veio depois" (`recovery`).
/// `notAttempted` e `cancelled` (15/11/2026) são decisões, não desfechos.
const RECOVERY_OUTCOMES: [&str; 4] = ["reconnected", "backByItself", "gaveUp", "stopped"];
/// Pontos da linha do tempo que vão para a tela (os mais novos).
#[cfg(test)]
pub const MAX_DROP_POINTS: usize = 2_000;
/// Quedas que vão para a lista com os detalhes de cada uma (as mais novas).
#[cfg(test)]
pub const MAX_DROP_DETAILS: usize = 50;
/// Abaixo disto a RAM livre conta como pouca, mesmo sem o `tight_memory`.
pub const LOW_FREE_MEMORY_MB: u64 = 1_024;

/// O motivo da queda em linguagem simples. A ordem é a do desempate do ranking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DropCategory {
    /// A conexão com o servidor caiu (277, 279, 266, 256…).
    Network,
    /// O jogo tirou a conta (267, o kick do script do jogo).
    Kicked,
    /// Parada tempo demais: o kick de inatividade do Roblox (278).
    Idle,
    /// A mesma conta foi aberta em outro lugar (273, 264).
    Elsewhere,
    /// O servidor fechou ou reiniciou (274, 275, 288).
    ServerShutdown,
    /// O cliente do Roblox quebrou ou fechou sozinho (sem código; 284, 292).
    Client,
    /// Teleporte ou entrada recusados pelo jogo (769–775, 517, 518…).
    JoinFailed,
    /// O Roblox recusou a conta, o IP ou o jogo (268, 281, 282, 286, 287…).
    Blocked,
    /// Sem código conhecido.
    Unknown,
}

/// O grupo de um código de desconexão (`Enum.ConnectionError` do Roblox) e se
/// o agrupamento é incerto (o nome oficial não diz com certeza o que a pessoa
/// viu). Nomes oficiais: create.roblox.com › Enum.ConnectionError.
pub fn category_for_code(code: u32) -> Option<(DropCategory, bool)> {
    use DropCategory::*;
    let found = match code {
        // DisconnectReceivePacketError, ...StreamError, SendPacketError,
        // DisconnectTimeout, ConnectionLost, RaknetErrors, NetworkInternal/Send/Timeout.
        260 | 261 | 262 | 266 | 277 | 279 | 296 | 297 | 298 => (Network, false),
        // DisconnectErrors: a base da faixa; a tela diz "Lost connection due
        // to an unknown error". ReplicatorTimeout, NetworkMisbehavior.
        256 | 290 | 299 => (Network, true),
        267 => (Kicked, false),
        // PlayerRemoved: o jogo tirou o jogador (sem certeza de que é kick).
        291 => (Kicked, true),
        278 => (Idle, false),
        // DuplicatePlayer, Evicted ("same account launched from another device").
        264 | 273 => (Elsewhere, false),
        // DuplicateTicket, Rejoin (os concorrentes tratam como "entrou em outro lugar").
        265 | 276 => (Elsewhere, true),
        // DevMaintenance, RobloxMaintenance, ServerShutdown.
        274 | 275 | 288 => (ServerShutdown, false),
        // Playerless: servidor sem jogadores fechando.
        271 => (ServerShutdown, true),
        // ClientFailure, OutOfMemoryKeepPlayingLeave, WrongVersion.
        284 | 292 | 280 => (Client, false),
        // Badhash, SecurityKeyMismatch, ProtocolMismatch, HashTimeout, NewSecurityKeyMismatch.
        257 | 258 | 259 | 269 | 272 => (Client, true),
        // TeleportFailure..IsTeleporting, Placelaunch GameEnded/GameFull/UserLeft/Flooded/HttpError.
        769..=775 | 517 | 518 | 522 | 525 | 529 => (JoinFailed, false),
        // IllegalTeleport, Placelaunch Error/HashExpired/HashException/PartyCannotFit.
        263 | 516 | 526 | 527 | 528 => (JoinFailed, true),
        // BySecurityPolicy, PrivateServerKickout, ModeratedGame, Placelaunch
        // Disabled/Restricted/Unauthorized, privacidade, banida pelo criador, colaborador.
        281 | 286 | 287 | 515 | 523 | 524 | 533 | 600 | 270 | 294 | 295 => (Blocked, false),
        // OnRemoteSysStats ("unexpected client behavior"), BlockedIP (o nome
        // oficial diz IP bloqueado; quem vê costuma estar com VPN/proxy, ou nada
        // disso), NetworkSecurity.
        268 | 282 | 300 => (Blocked, true),
        _ => return None,
    };
    Some(found)
}

/// O grupo de uma queda: pelo código quando ele é conhecido, senão pelo que o
/// monitor disse (`dropKind`, `reason`).
pub fn drop_category(drop_kind: Option<&str>, reason: Option<&str>, code: Option<u32>) -> (DropCategory, bool) {
    if let Some(found) = code.and_then(category_for_code) {
        return found;
    }
    let category = match (drop_kind, reason) {
        (Some("crashed"), _) => DropCategory::Client,
        (Some("kicked"), _) => DropCategory::Kicked,
        (Some("serverShutdown"), _) => DropCategory::ServerShutdown,
        (_, Some("connectionLost")) => DropCategory::Network,
        (_, Some("joinedElsewhere")) => DropCategory::Elsewhere,
        (_, Some("idle")) => DropCategory::Idle,
        (_, Some("noAccess")) => DropCategory::Blocked,
        _ => DropCategory::Unknown,
    };
    (category, false)
}

/// Uma queda, com o que se sabe dela. Puro dado: o arquivo é a fonte. As
/// mais novas do período vão para a tela (`DropReport::recent`, a lista com a
/// autópsia de cada queda — grátis: são só fatos).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropRecord {
    pub at: i64,
    pub user_id: i64,
    /// O jogo (place de entrada, não o sub-place de um teleporte).
    pub place_id: Option<i64>,
    pub region: Option<String>,
    pub category: DropCategory,
    pub uncertain: bool,
    pub code: Option<u32>,
    pub message: Option<String>,
    pub detected: Option<String>,
    /// Quanto tempo a conta estava no jogo quando caiu.
    pub in_game_ms: i64,
    /// Outras contas que caíram até `DROP_TOGETHER_WINDOW_MS` antes ou depois.
    pub others_nearby: u32,
    /// Contas em jogo naquele instante (esta inclusive).
    pub concurrent: u32,
    pub free_memory_mb: Option<u64>,
    pub total_memory_mb: Option<u64>,
    pub low_memory: bool,
    /// A caixa de erro do Roblox (ideia 37) e a autópsia do cliente que
    /// fechou sozinho (ideia 57), como o histórico gravou.
    pub dialog_title: Option<String>,
    pub dialog_text: Option<String>,
    pub last_log_error: Option<String>,
    pub ran_ms: Option<i64>,
    pub crash_dump: Option<bool>,
    /// Este trecho começou logo depois de uma queda da mesma conta (era uma volta).
    pub after_rejoin: bool,
    /// O que aconteceu depois: `reconnected`, `backByItself`, `gaveUp`,
    /// `stopped` (reconexão automática) ou `rejoined` (entrou de novo sem ela).
    pub recovery: Option<String>,
    /// A linha `reconnect` desta queda (Report a problem, 15/11/2026): o que a
    /// reconexão decidiu e por quê. Fora do JSON do relatório de quedas.
    #[serde(skip)]
    pub decision: Option<DropDecisionFacts>,
    /// Quando a conta voltou a um jogo depois da queda (o próximo trecho).
    #[serde(skip)]
    pub back_at: Option<i64>,
    /// O trecho do log guardado com a queda (já limpo).
    #[serde(skip)]
    pub log_excerpt: Option<Vec<String>>,
    /// O monitor disse como a queda foi (`disconnected`, `kicked`...) e o motivo.
    #[serde(skip)]
    pub drop_kind: Option<String>,
    #[serde(skip)]
    pub reason: Option<String>,
}

/// A decisão da reconexão gravada para uma queda (linha `reconnect`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DropDecisionFacts {
    pub at: i64,
    pub outcome: Option<String>,
    pub stop_reason: Option<String>,
    pub attempts: Option<u32>,
    pub error: Option<String>,
}

/// As quedas do arquivo, da mais velha para a mais nova. `now_ms` fecha os
/// trechos em jogo agora (contagem de contas em jogo).
pub fn drop_records(events: &[HistoryEvent], playing: &HashSet<i64>, now_ms: i64) -> Vec<DropRecord> {
    let stints = stints_of(events, playing);
    drop_records_from(events, &stints, now_ms)
}

fn stint_end(stint: &Stint, now_ms: i64) -> i64 {
    match (stint.end, stint.end_kind) {
        (Some(end), _) => end,
        (None, SessionEnd::Ongoing) => now_ms,
        (None, _) => stint.start,
    }
}

fn drop_records_from(events: &[HistoryEvent], stints: &[Stint], now_ms: i64) -> Vec<DropRecord> {
    let mut by_user: HashMap<i64, Vec<&Stint>> = HashMap::new();
    for stint in stints {
        by_user.entry(stint.user_id).or_default().push(stint);
    }
    for list in by_user.values_mut() {
        list.sort_by_key(|s| s.start);
    }
    let mut reconnects: HashMap<i64, Vec<&HistoryEvent>> = HashMap::new();
    for event in events.iter().filter(|e| e.kind == HistoryEventKind::Reconnect) {
        reconnects.entry(event.user_id).or_default().push(event);
    }
    for list in reconnects.values_mut() {
        list.sort_by_key(|e| e.at);
    }

    let mut records = Vec::new();
    for list in by_user.values() {
        for (i, stint) in list.iter().enumerate() {
            if stint.end_kind != SessionEnd::Dropped {
                continue;
            }
            let at = stint_end(stint, now_ms);
            let event = stint.events.last().and_then(|&index| events.get(index));
            let (category, uncertain) =
                drop_category(stint.drop_kind.as_deref(), stint.reason.as_deref(), stint.code);
            let previous = i.checked_sub(1).map(|p| list[p]);
            let after_rejoin = previous.is_some_and(|p| {
                p.end_kind == SessionEnd::Dropped && stint.start - stint_end(p, now_ms) <= DROP_REJOIN_WINDOW_MS
            });
            let next = list.get(i + 1);
            let next_drop_at = list[i + 1..]
                .iter()
                .find(|s| s.end_kind == SessionEnd::Dropped)
                .map(|s| stint_end(s, now_ms))
                .unwrap_or(i64::MAX);
            let decision = reconnects.get(&stint.user_id).and_then(|list| {
                list.iter()
                    .find(|e| e.at >= at && e.at <= at + DROP_DECISION_WINDOW_MS && e.at <= next_drop_at)
            });
            let reconnect = decision.filter(|e| {
                e.at <= at + DROP_RECONNECT_WINDOW_MS
                    && e.outcome.as_deref().is_some_and(|o| RECOVERY_OUTCOMES.contains(&o))
            });
            let recovery = match reconnect.and_then(|e| e.outcome.clone()) {
                Some(outcome) => Some(outcome),
                None => next
                    .filter(|n| n.start - at <= DROP_REJOIN_WINDOW_MS)
                    .map(|_| "rejoined".to_string()),
            };
            let free_memory_mb = event.and_then(|e| e.free_memory_mb);
            records.push(DropRecord {
                at,
                user_id: stint.user_id,
                place_id: stint.place_id,
                region: stint.region.clone(),
                category,
                uncertain,
                code: stint.code,
                message: stint.message.clone(),
                detected: event.and_then(|e| e.detected.clone()),
                in_game_ms: (at - stint.start).max(0),
                others_nearby: 0,
                concurrent: 0,
                free_memory_mb,
                total_memory_mb: event.and_then(|e| e.total_memory_mb),
                low_memory: event.and_then(|e| e.low_memory) == Some(true)
                    || free_memory_mb.is_some_and(|free| free < LOW_FREE_MEMORY_MB),
                dialog_title: event.and_then(|e| e.dialog_title.clone()),
                dialog_text: event.and_then(|e| e.dialog_text.clone()),
                last_log_error: event.and_then(|e| e.last_log_error.clone()),
                ran_ms: event.and_then(|e| e.ran_ms),
                crash_dump: event.and_then(|e| e.crash_dump),
                after_rejoin,
                recovery,
                decision: decision.map(|e| DropDecisionFacts {
                    at: e.at,
                    outcome: e.outcome.clone(),
                    stop_reason: e.stop_reason.clone(),
                    attempts: e.attempts,
                    error: e.error.clone(),
                }),
                back_at: next.map(|n| n.start).filter(|start| *start >= at),
                log_excerpt: event.and_then(|e| e.log_excerpt.clone()),
                drop_kind: stint.drop_kind.clone(),
                reason: stint.reason.clone(),
            });
        }
    }
    records.sort_by_key(|r| (r.at, r.user_id));

    // Quem mais caiu perto, e quantas contas estavam em jogo.
    let moments: Vec<(i64, i64)> = records.iter().map(|r| (r.at, r.user_id)).collect();
    for record in records.iter_mut() {
        let others: HashSet<i64> = moments
            .iter()
            .filter(|(at, uid)| *uid != record.user_id && (at - record.at).abs() <= DROP_TOGETHER_WINDOW_MS)
            .map(|(_, uid)| *uid)
            .collect();
        record.others_nearby = others.len() as u32;
        let in_game: HashSet<i64> = stints
            .iter()
            .filter(|s| s.start <= record.at && stint_end(s, now_ms) >= record.at)
            .map(|s| s.user_id)
            .collect();
        record.concurrent = in_game.len().max(1) as u32;
    }
    records
}

/// Os períodos da tela.
#[cfg(test)]
pub const DROP_PERIODS_DAYS: [u32; 3] = [1, 7, 30];

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropCount {
    pub id: i64,
    pub count: usize,
}

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropCodeCount {
    pub code: Option<u32>,
    pub count: usize,
    pub uncertain: bool,
}

/// Uma linha do ranking.
#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropCategoryRow {
    pub category: DropCategory,
    pub count: usize,
    /// Destas, quantas caíram junto com outra conta (±60 s).
    pub together: usize,
    pub codes: Vec<DropCodeCount>,
    /// As contas e os jogos que mais caíram por este motivo (até 3).
    pub accounts: Vec<DropCount>,
    pub games: Vec<DropCount>,
    /// O texto do Roblox mais visto neste motivo.
    pub message: Option<String>,
}

/// Um ponto da linha do tempo.
#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropPoint {
    pub at: i64,
    pub user_id: i64,
    pub category: DropCategory,
    /// Caiu junto com outra conta (±60 s).
    pub together: bool,
}

/// Uma conclusão do diagnóstico PRO, com a evidência. A tela escreve a frase
/// a partir do `kind` e dos números.
#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropFinding {
    pub kind: &'static str,
    /// `high` ou `medium`.
    pub confidence: &'static str,
    /// Quantas quedas sustentam a conclusão, de quantas olhadas.
    pub count: usize,
    pub of: usize,
    pub user_id: Option<i64>,
    pub place_id: Option<i64>,
    /// O número da conclusão (horas, MB, contas…), conforme o `kind`.
    pub value: Option<i64>,
    /// O que o app tem para ajudar: `memoryLimit`, `easySetup`, `reconnect`.
    pub fixes: Vec<&'static str>,
}

#[cfg(test)]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropDiagnosis {
    /// Há quedas suficientes para concluir alguma coisa.
    pub enough_data: bool,
    /// O mínimo de quedas no período para olhar.
    pub min_drops: usize,
    pub findings: Vec<DropFinding>,
}

/// O que a tela recebe.
#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropReport {
    pub period_days: u32,
    pub since: i64,
    pub as_of: i64,
    pub total: usize,
    pub accounts_dropped: usize,
    /// Contas que jogaram no período (com o app aberto).
    pub accounts_played: usize,
    /// Tempo em jogo somado de todas as contas no período.
    pub play_ms: i64,
    /// Momentos em que duas ou mais contas caíram juntas, e quantas quedas.
    pub together_moments: usize,
    pub together_drops: usize,
    /// Quedas que voltaram (reconexão, Auto Rejoin ou a pessoa) e as em que a
    /// reconexão automática desistiu ou parou.
    pub recovered: usize,
    pub not_recovered: usize,
    pub low_memory_drops: usize,
    pub categories: Vec<DropCategoryRow>,
    pub points: Vec<DropPoint>,
    /// As últimas quedas do período (até `MAX_DROP_DETAILS`), a mais nova
    /// primeiro, cada uma com o que se sabe dela (ideia 57).
    pub recent: Vec<DropRecord>,
    /// PRO com licença: o diagnóstico. Senão `None` e `diagnosis_locked`.
    pub diagnosis: Option<DropDiagnosis>,
    pub diagnosis_locked: bool,
}

#[cfg(test)]
fn top_counts(ids: impl Iterator<Item = i64>, limit: usize) -> Vec<DropCount> {
    let mut counts: HashMap<i64, usize> = HashMap::new();
    for id in ids {
        *counts.entry(id).or_default() += 1;
    }
    let mut out: Vec<DropCount> = counts.into_iter().map(|(id, count)| DropCount { id, count }).collect();
    out.sort_by(|a, b| b.count.cmp(&a.count).then(a.id.cmp(&b.id)));
    out.truncate(limit);
    out
}

/// Quantos momentos com duas ou mais contas caindo juntas (quedas encadeadas a
/// até `DROP_TOGETHER_WINDOW_MS` uma da outra), e quantas quedas neles.
#[cfg(test)]
fn together_moments(records: &[&DropRecord]) -> (usize, usize) {
    let mut moments = 0;
    let mut drops = 0;
    let mut i = 0;
    while i < records.len() {
        let mut j = i + 1;
        while j < records.len() && records[j].at - records[j - 1].at <= DROP_TOGETHER_WINDOW_MS {
            j += 1;
        }
        let users: HashSet<i64> = records[i..j].iter().map(|r| r.user_id).collect();
        if users.len() >= 2 {
            moments += 1;
            drops += j - i;
        }
        i = j;
    }
    (moments, drops)
}

/// Tempo em jogo de cada trecho dentro de `[since, now]`.
#[cfg(test)]
fn clipped_play_ms(stint: &Stint, since: i64, now_ms: i64) -> i64 {
    if stint.end.is_none() && stint.end_kind != SessionEnd::Ongoing {
        return 0;
    }
    (stint_end(stint, now_ms).min(now_ms) - stint.start.max(since)).max(0)
}

/// O relatório de um período. `pro`: a licença PRO está ativa (e a build é
/// PRO) — só então o diagnóstico é calculado. Puro.
///
/// Só existe na build PRO e nos testes (auditoria de 19/11/2026, A-06): o
/// comando `get_drop_report` da grátis é um molde que nem chega aqui, e a conta
/// não vai no exe grátis. O "Report a problem", das duas builds, usa
/// `drop_records`, que fica.
#[cfg(test)]
pub fn drop_report(
    events: &[HistoryEvent],
    playing: &HashSet<i64>,
    period_days: u32,
    pro: bool,
    now_ms: i64,
) -> DropReport {
    let period_days = if DROP_PERIODS_DAYS.contains(&period_days) { period_days } else { 7 };
    let since = now_ms - period_days as i64 * DAY_MS;
    let stints = stints_of(events, playing);
    let all = drop_records_from(events, &stints, now_ms);
    let records: Vec<&DropRecord> = all.iter().filter(|r| r.at >= since && r.at <= now_ms).collect();

    let in_period: Vec<&Stint> = stints
        .iter()
        .filter(|s| clipped_play_ms(s, since, now_ms) > 0 || (s.start >= since && s.start <= now_ms))
        .collect();
    let accounts_played: HashSet<i64> = in_period.iter().map(|s| s.user_id).collect();
    let play_ms = in_period.iter().map(|s| clipped_play_ms(s, since, now_ms)).sum();

    let mut categories: Vec<DropCategoryRow> = Vec::new();
    let mut by_category: HashMap<DropCategory, Vec<&DropRecord>> = HashMap::new();
    for record in &records {
        by_category.entry(record.category).or_default().push(record);
    }
    for (category, list) in by_category {
        let mut codes: HashMap<Option<u32>, (usize, bool)> = HashMap::new();
        for r in &list {
            let entry = codes.entry(r.code).or_insert((0, r.uncertain));
            entry.0 += 1;
        }
        let mut codes: Vec<DropCodeCount> = codes
            .into_iter()
            .map(|(code, (count, uncertain))| DropCodeCount { code, count, uncertain })
            .collect();
        codes.sort_by(|a, b| b.count.cmp(&a.count).then(a.code.cmp(&b.code)));
        let mut messages: HashMap<&str, usize> = HashMap::new();
        for message in list.iter().filter_map(|r| r.message.as_deref()) {
            *messages.entry(message).or_default() += 1;
        }
        let message = messages
            .into_iter()
            .max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(a.0)))
            .map(|(m, _)| m.to_string());
        categories.push(DropCategoryRow {
            category,
            count: list.len(),
            together: list.iter().filter(|r| r.others_nearby > 0).count(),
            codes,
            accounts: top_counts(list.iter().map(|r| r.user_id), 3),
            games: top_counts(list.iter().filter_map(|r| r.place_id), 3),
            message,
        });
    }
    categories.sort_by(|a, b| b.count.cmp(&a.count).then(a.category.cmp(&b.category)));

    let (together_moments, together_drops) = together_moments(&records);
    let mut points: Vec<DropPoint> = records
        .iter()
        .rev()
        .take(MAX_DROP_POINTS)
        .map(|r| DropPoint {
            at: r.at,
            user_id: r.user_id,
            category: r.category,
            together: r.others_nearby > 0,
        })
        .collect();
    points.reverse();

    let diagnosis = if pro {
        diagnosis_for(&records, &stints, since, now_ms)
    } else {
        None
    };
    DropReport {
        period_days,
        since,
        as_of: now_ms,
        total: records.len(),
        accounts_dropped: records.iter().map(|r| r.user_id).collect::<HashSet<_>>().len(),
        accounts_played: accounts_played.len(),
        play_ms,
        together_moments,
        together_drops,
        recovered: records
            .iter()
            .filter(|r| matches!(r.recovery.as_deref(), Some("reconnected" | "backByItself" | "rejoined")))
            .count(),
        not_recovered: records
            .iter()
            .filter(|r| matches!(r.recovery.as_deref(), Some("gaveUp" | "stopped")))
            .count(),
        low_memory_drops: records.iter().filter(|r| r.low_memory).count(),
        categories,
        points,
        recent: records.iter().rev().take(MAX_DROP_DETAILS).map(|r| (*r).clone()).collect(),
        diagnosis_locked: diagnosis.is_none(),
        diagnosis,
    }
}

/// O diagnóstico só existe na build PRO (session_history/drop_diagnosis.rs);
/// nos testes da edição grátis, o relatório sai sem ele.
#[cfg(test)]
fn diagnosis_for(_records: &[&DropRecord], _stints: &[Stint], _since: i64, _now_ms: i64) -> Option<DropDiagnosis> {
    None
}

#[cfg(test)]
mod drop_report_tests {
    use super::*;

    const MIN: i64 = 60_000;
    const HOUR: i64 = 60 * MIN;
    const NOW: i64 = 1_800_000_000_000;

    fn joined(at: i64, uid: i64, place: i64) -> HistoryEvent {
        HistoryEvent::new(at, uid, HistoryEventKind::Joined).at_place(Some(place), Some(format!("job-{place}")))
    }
    fn dropped(at: i64, uid: i64, kind: &str, code: Option<u32>) -> HistoryEvent {
        let mut e = HistoryEvent::new(at, uid, HistoryEventKind::Dropped);
        e.drop_kind = Some(kind.into());
        e.code = code;
        e
    }
    fn reconnect(at: i64, uid: i64, outcome: &str) -> HistoryEvent {
        let mut e = HistoryEvent::new(at, uid, HistoryEventKind::Reconnect);
        e.outcome = Some(outcome.into());
        e
    }

    #[test]
    fn each_drop_carries_its_reconnect_decision_and_log_excerpt() {
        let mut stopped = reconnect(NOW - 5 * HOUR + 1, 1, "stopped");
        stopped.stop_reason = Some("joinedElsewhere".into());
        let mut off = reconnect(NOW - 3 * HOUR + 1, 2, "notAttempted");
        off.stop_reason = Some("off".into());
        let mut slow = reconnect(NOW - HOUR, 3, "reconnected");
        slow.attempts = Some(9);
        let mut elsewhere = dropped(NOW - 5 * HOUR, 1, "disconnected", Some(273));
        elsewhere.log_excerpt = Some(vec!["Sending disconnect with reason: 273".into()]);
        let events = vec![
            joined(NOW - 6 * HOUR, 1, 10),
            elsewhere,
            stopped,
            joined(NOW - 4 * HOUR, 2, 10),
            dropped(NOW - 3 * HOUR, 2, "disconnected", Some(277)),
            off,
            // Manual: voltou 5 min depois.
            joined(NOW - 3 * HOUR + 5 * MIN, 2, 10),
            joined(NOW - 5 * HOUR, 3, 10),
            dropped(NOW - 4 * HOUR, 3, "disconnected", Some(256)),
            // Sem teto de tentativas: voltou 3 h depois, na 9ª.
            joined(NOW - HOUR - 2 * MIN, 3, 10),
            slow,
            // Linha antiga: queda sem decisão nenhuma.
            joined(NOW - 2 * HOUR, 4, 10),
            dropped(NOW - HOUR, 4, "disconnected", Some(277)),
        ];
        let records = drop_records(&events, &HashSet::new(), NOW);
        let of = |uid: i64| records.iter().find(|r| r.user_id == uid).unwrap();

        let r1 = of(1);
        let d1 = r1.decision.as_ref().unwrap();
        assert_eq!((d1.outcome.as_deref(), d1.stop_reason.as_deref()), (Some("stopped"), Some("joinedElsewhere")));
        assert_eq!(r1.log_excerpt.as_deref(), Some(&["Sending disconnect with reason: 273".to_string()][..]));
        assert_eq!(r1.drop_kind.as_deref(), Some("disconnected"));

        // "Não tentou" é decisão, não desfecho: o que veio depois é a volta manual.
        let r2 = of(2);
        assert_eq!(r2.decision.as_ref().unwrap().stop_reason.as_deref(), Some("off"));
        assert_eq!(r2.recovery.as_deref(), Some("rejoined"));
        assert_eq!(r2.back_at, Some(NOW - 3 * HOUR + 5 * MIN));

        let r3 = of(3);
        assert_eq!(r3.decision.as_ref().unwrap().attempts, Some(9));
        assert_eq!(r3.back_at, Some(NOW - HOUR - 2 * MIN));

        let r4 = of(4);
        assert_eq!((r4.decision.as_ref(), r4.log_excerpt.as_ref(), r4.back_at), (None, None, None));
        // Nada disso vai no JSON do relatório de quedas (só o Report a problem usa).
        let json = serde_json::to_value(r1).unwrap();
        assert!(json.get("decision").is_none() && json.get("logExcerpt").is_none());
    }

    #[test]
    fn every_code_lands_in_a_plain_language_group() {
        use DropCategory::*;
        for (code, category, uncertain) in [
            (277, Network, false),
            (279, Network, false),
            (266, Network, false),
            (256, Network, true),
            (267, Kicked, false),
            (278, Idle, false),
            (273, Elsewhere, false),
            (264, Elsewhere, false),
            (276, Elsewhere, true),
            (288, ServerShutdown, false),
            (274, ServerShutdown, false),
            (275, ServerShutdown, false),
            (292, Client, false),
            (284, Client, false),
            (772, JoinFailed, false),
            (263, JoinFailed, true),
            (282, Blocked, true),
            (268, Blocked, true),
            (287, Blocked, false),
            (600, Blocked, false),
        ] {
            assert_eq!(category_for_code(code), Some((category, uncertain)), "{code}");
        }
        assert_eq!(category_for_code(285), None, "the client's own exit is not a drop");
        assert_eq!(category_for_code(9999), None);
    }

    #[test]
    fn without_a_known_code_the_monitor_kind_decides() {
        use DropCategory::*;
        assert_eq!(drop_category(Some("crashed"), None, None), (Client, false));
        assert_eq!(drop_category(Some("kicked"), None, Some(9999)), (Kicked, false));
        assert_eq!(drop_category(Some("serverShutdown"), None, None), (ServerShutdown, false));
        assert_eq!(drop_category(Some("disconnected"), Some("connectionLost"), None), (Network, false));
        assert_eq!(drop_category(Some("disconnected"), Some("other"), Some(9999)), (Unknown, false));
        // O código vence o tipo: 288 chega como "disconnected".
        assert_eq!(drop_category(Some("disconnected"), Some("other"), Some(288)), (ServerShutdown, false));
    }

    #[test]
    fn a_drop_knows_its_game_region_time_in_game_and_what_came_after() {
        let mut region = HistoryEvent::new(NOW - 2 * HOUR + MIN, 1, HistoryEventKind::Region);
        region.region = Some("Miami, US".into());
        let mut first = dropped(NOW - HOUR, 1, "disconnected", Some(277));
        first.detected = Some("log".into());
        first.free_memory_mb = Some(700);
        first.total_memory_mb = Some(16_000);
        let events = vec![
            joined(NOW - 2 * HOUR, 1, 10),
            region,
            HistoryEvent::new(NOW - 90 * MIN, 1, HistoryEventKind::Teleported).at_place(Some(11), Some("b".into())),
            first,
            reconnect(NOW - HOUR + 2 * MIN, 1, "reconnected"),
            joined(NOW - HOUR + 2 * MIN, 1, 10),
            dropped(NOW - HOUR + 3 * MIN, 1, "crashed", None),
        ];
        let records = drop_records(&events, &HashSet::new(), NOW);
        assert_eq!(records.len(), 2);
        let r = &records[0];
        assert_eq!(r.place_id, Some(10), "the game, not the teleport's sub-place");
        assert_eq!(r.region, None, "the teleport reset the region");
        assert_eq!((r.category, r.code), (DropCategory::Network, Some(277)));
        assert_eq!(r.in_game_ms, HOUR);
        assert_eq!(r.detected.as_deref(), Some("log"));
        assert!(r.low_memory, "700 MB free is low");
        assert_eq!(r.recovery.as_deref(), Some("reconnected"));
        assert!(!r.after_rejoin);

        let again = &records[1];
        assert_eq!(again.category, DropCategory::Client);
        assert!(again.after_rejoin, "it was the reconnect that dropped");
        assert_eq!(again.in_game_ms, MIN);
        assert_eq!(again.recovery, None);
    }

    #[test]
    fn drops_of_other_accounts_within_a_minute_are_together() {
        let events = vec![
            joined(0, 1, 10),
            joined(0, 2, 10),
            joined(0, 3, 10),
            dropped(HOUR, 1, "disconnected", Some(277)),
            dropped(HOUR + 40_000, 2, "disconnected", Some(277)),
            dropped(3 * HOUR, 3, "disconnected", Some(277)),
        ];
        let records = drop_records(&events, &HashSet::new(), NOW);
        let nearby: Vec<u32> = records.iter().map(|r| r.others_nearby).collect();
        assert_eq!(nearby, vec![1, 1, 0]);
        assert_eq!(records[0].concurrent, 3);
        assert_eq!(records[2].concurrent, 1, "only account 3 was still in game");
    }

    #[test]
    fn the_report_ranks_the_reasons_in_the_period() {
        let day = DAY_MS;
        let mut events = vec![];
        // Fora dos 7 dias: não conta.
        events.push(joined(NOW - 9 * day, 1, 10));
        events.push(dropped(NOW - 9 * day + HOUR, 1, "kicked", Some(267)));
        // Dentro: 3 de rede (2 juntas), 1 kick, 1 crash.
        events.push(joined(NOW - 2 * day, 1, 10));
        events.push(joined(NOW - 2 * day, 2, 20));
        events.push(dropped(NOW - 2 * day + HOUR, 1, "disconnected", Some(277)));
        events.push(dropped(NOW - 2 * day + HOUR + 10_000, 2, "disconnected", Some(279)));
        events.push(joined(NOW - day, 1, 10));
        let mut kick = dropped(NOW - day + HOUR, 1, "kicked", Some(267));
        kick.message = Some("You were kicked for AFK".into());
        events.push(kick);
        events.push(joined(NOW - day, 2, 20));
        events.push(dropped(NOW - day + 2 * HOUR, 2, "disconnected", Some(277)));
        events.push(joined(NOW - 3 * HOUR, 3, 20));
        events.push(dropped(NOW - 2 * HOUR, 3, "crashed", None));
        events.push(reconnect(NOW - 2 * HOUR + MIN, 3, "gaveUp"));

        let report = drop_report(&events, &HashSet::new(), 7, false, NOW);
        assert_eq!(report.total, 5);
        assert_eq!(report.accounts_dropped, 3);
        assert_eq!(report.accounts_played, 3);
        let ranked: Vec<(DropCategory, usize)> = report.categories.iter().map(|c| (c.category, c.count)).collect();
        assert_eq!(
            ranked,
            vec![(DropCategory::Network, 3), (DropCategory::Kicked, 1), (DropCategory::Client, 1)]
        );
        let network = &report.categories[0];
        assert_eq!(network.together, 2);
        assert_eq!(network.codes[0], DropCodeCount { code: Some(277), count: 2, uncertain: false });
        assert_eq!(network.accounts[0], DropCount { id: 2, count: 2 });
        assert_eq!(network.games[0], DropCount { id: 20, count: 2 });
        assert_eq!(report.categories[1].message.as_deref(), Some("You were kicked for AFK"));
        assert_eq!((report.together_moments, report.together_drops), (1, 2));
        assert_eq!(report.not_recovered, 1);
        assert_eq!(report.points.len(), 5);
        assert!(report.points.windows(2).all(|w| w[0].at <= w[1].at));

        // 24 h: o kick e a de rede de ontem (depois de NOW - 24 h) e o crash.
        let day_report = drop_report(&events, &HashSet::new(), 1, false, NOW);
        assert_eq!(day_report.total, 3);
        // 30 dias: a de 9 dias atrás entra.
        assert_eq!(drop_report(&events, &HashSet::new(), 30, false, NOW).total, 6);
        // Período desconhecido: 7 dias.
        assert_eq!(drop_report(&events, &HashSet::new(), 3, false, NOW).period_days, 7);
    }

    #[test]
    fn without_pro_the_diagnosis_is_locked_and_never_computed() {
        let events = vec![joined(NOW - HOUR, 1, 10), dropped(NOW - MIN, 1, "crashed", None)];
        let report = drop_report(&events, &HashSet::new(), 7, false, NOW);
        assert!(report.diagnosis.is_none());
        assert!(report.diagnosis_locked);
    }

    #[test]
    fn an_empty_history_is_an_empty_report() {
        let report = drop_report(&[], &HashSet::new(), 7, true, NOW);
        assert_eq!(report.total, 0);
        assert!(report.categories.is_empty());
        assert!(report.points.is_empty());
    }

    /// Ideia 57: cada queda do período vai para a tela com os fatos dela (a
    /// autópsia), a mais nova primeiro. Os fatos são grátis.
    #[test]
    fn each_drop_of_the_period_comes_with_its_autopsy_newest_first() {
        let mut crash = dropped(NOW - MIN, 1, "crashed", None);
        crash.detected = Some("errorDialog".into());
        crash.dialog_title = Some("Roblox".into());
        crash.dialog_text = Some("Failed to load".into());
        crash.last_log_error = Some("Texture failed to load".into());
        crash.ran_ms = Some(2 * HOUR);
        crash.crash_dump = Some(true);
        crash.free_memory_mb = Some(800);
        crash.total_memory_mb = Some(16_000);
        let events = vec![
            joined(NOW - 3 * HOUR, 1, 10),
            dropped(NOW - 2 * HOUR, 1, "disconnected", Some(277)),
            joined(NOW - 2 * HOUR + MIN, 1, 10),
            crash,
            // Fora do período de 1 dia.
            joined(NOW - 3 * 24 * HOUR, 2, 10),
            dropped(NOW - 3 * 24 * HOUR + MIN, 2, "kicked", Some(267)),
        ];
        let report = drop_report(&events, &HashSet::new(), 1, false, NOW);
        assert_eq!(report.recent.len(), 2);
        let newest = &report.recent[0];
        assert_eq!(newest.at, NOW - MIN);
        assert_eq!(newest.dialog_title.as_deref(), Some("Roblox"));
        assert_eq!(newest.dialog_text.as_deref(), Some("Failed to load"));
        assert_eq!(newest.last_log_error.as_deref(), Some("Texture failed to load"));
        assert_eq!(newest.ran_ms, Some(2 * HOUR));
        assert_eq!(newest.crash_dump, Some(true));
        assert_eq!((newest.free_memory_mb, newest.total_memory_mb), (Some(800), Some(16_000)));
        assert_eq!(report.recent[1].code, Some(277));

        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(json["recent"][0]["dialogTitle"], "Roblox");
        assert_eq!(json["recent"][0]["crashDump"], true);
        assert_eq!(json["recent"][0]["category"], "client");
    }

    #[test]
    fn the_list_of_drops_keeps_only_the_newest() {
        let mut events = Vec::new();
        for i in 0..(MAX_DROP_DETAILS as i64 + 10) {
            events.push(joined(NOW - HOUR + i * 10, 1, 10));
            events.push(dropped(NOW - HOUR + i * 10 + 5, 1, "crashed", None));
        }
        let report = drop_report(&events, &HashSet::new(), 1, false, NOW);
        assert_eq!(report.recent.len(), MAX_DROP_DETAILS);
        assert!(report.recent[0].at > report.recent[1].at);
    }

    #[test]
    fn the_report_serializes_in_camel_case_without_names() {
        let events = vec![joined(NOW - HOUR, 1, 10), dropped(NOW - MIN, 1, "disconnected", Some(273))];
        let json = serde_json::to_value(drop_report(&events, &HashSet::new(), 1, false, NOW)).unwrap();
        assert_eq!(json["categories"][0]["category"], "elsewhere");
        assert_eq!(json["points"][0]["userId"], 1);
        assert!(json.get("diagnosisLocked").is_some());
    }
}

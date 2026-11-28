// "Report a problem" (pedido do dono, 15/11/2026): a conta caiu e não voltou
// quando devia, a pessoa clica um botão e manda ao dono (Discord) um texto que
// se explica sozinho — sem o dono precisar perguntar nada. Nas duas builds:
// suporte não é função paga. Ver docs/features/history.md, "Report a problem".
//
// O backend junta os fatos já limpos: versão, edição, sistema, as opções que
// importam (reconexão, Auto Rejoin, Multi Roblox), as quedas das últimas 24 h
// (até 20, a mais nova primeiro) com a decisão da reconexão **em palavras**
// (`decision_for`) e o trecho do log guardado com cada queda. Contas viram
// "Account 1, 2..." — nunca nome, id, cookie ou senha. O texto final é montado
// na tela (src/utils/reportProblem.ts) e gravado em `<pasta de dados>/logs`.
//
// Incluído em lib.rs. Sem `use` (os nomes já vêm de outros arquivos do mesmo
// módulo; importar de novo dá nome duplicado): caminhos inteiros.

/// As quedas que entram no relatório: as das últimas 24 h...
pub const PROBLEM_REPORT_WINDOW_MS: i64 = 24 * 3_600_000;
/// ...até 20, a mais nova primeiro.
pub const PROBLEM_REPORT_MAX_DROPS: usize = 20;
/// Teto do texto que a tela manda gravar.
const PROBLEM_REPORT_MAX_BYTES: usize = 512 * 1024;
/// Volta em até este tanto depois de cair conta como "voltou" sem decisão gravada.
const PROBLEM_REPORT_REJOIN_MS: i64 = 30 * 60_000;

/// Uma queda como o relatório a mostra.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemReportDrop {
    pub at: i64,
    /// "Account 1", "Account 2"... na ordem em que aparecem (a mais nova primeiro).
    pub account: String,
    pub place_id: Option<i64>,
    pub code: Option<u32>,
    /// O texto do Roblox, com nomes de conta trocados pelo rótulo.
    pub message: Option<String>,
    /// Como o monitor classificou: `disconnected`/`kicked`/`serverShutdown`/`crashed`
    /// e o motivo (`connectionLost`, `joinedElsewhere`, `idle`, `noAccess`, `other`).
    pub drop_kind: Option<String>,
    pub reason: Option<String>,
    /// O grupo do relatório de quedas (`network`, `elsewhere`...) e se é incerto.
    pub category: data::session_history::DropCategory,
    pub uncertain: bool,
    /// Como o app percebeu (`log`, `crashDialog`, `processEnded`...).
    pub detected: Option<String>,
    pub in_game_ms: i64,
    pub others_nearby: u32,
    pub free_memory_mb: Option<u64>,
    pub low_memory: bool,
    pub dialog_text: Option<String>,
    pub last_log_error: Option<String>,
    /// A decisão da reconexão: um código estável e a frase para o dono.
    pub decision: String,
    pub decision_text: String,
    /// A opção de reconexão desta conta **agora** (`on`, `off`, `default`).
    pub reconnect_setting: String,
    /// As linhas do log em volta da queda, limpas. `None`: não gravado (queda
    /// de antes de 15/11/2026, ou log não achado).
    pub log_excerpt: Option<Vec<String>>,
}

/// Uma reconexão que está acontecendo agora.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemReportReconnecting {
    pub account: String,
    pub text: String,
}

/// As opções que explicam por que uma conta voltou ou não.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemReportSettings {
    /// `General.AutoReconnect` (o padrão de todas as contas).
    pub auto_reconnect_default: bool,
    /// `General.ReconnectSameServer`.
    pub reconnect_same_server: bool,
    /// Contas com a opção ligada/desligada na própria conta (o chip ↻).
    pub accounts_reconnect_on: u32,
    pub accounts_reconnect_off: u32,
    pub multi_roblox: bool,
    pub auto_close_for_multi_roblox: bool,
    pub auto_rejoin_running: bool,
    pub auto_rejoin_accounts: u32,
    pub auto_rejoin_interval_minutes: i64,
    pub keep_pc_awake: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemReportData {
    pub version: String,
    /// `standard` / `complete` (como as releases chamam).
    pub edition: &'static str,
    pub pro_build: bool,
    pub pro_active: bool,
    pub os: String,
    pub settings: ProblemReportSettings,
    pub accounts_saved: u32,
    pub clients_open: u32,
    pub generated_at: i64,
    pub window_hours: u32,
    /// Quedas nas últimas 24 h (pode ser mais do que as listadas).
    pub drops_total: u32,
    pub drops: Vec<ProblemReportDrop>,
    pub reconnecting_now: Vec<ProblemReportReconnecting>,
}

/// "45 s", "3 min", "1 h 05 min".
pub fn plain_duration(ms: i64) -> String {
    let secs = (ms.max(0) + 500) / 1_000;
    if secs < 60 {
        format!("{secs} s")
    } else if secs < 3_600 {
        format!("{} min", secs / 60)
    } else {
        format!("{} h {:02} min", secs / 3_600, (secs % 3_600) / 60)
    }
}

fn attempts_text(attempts: Option<u32>) -> String {
    match attempts {
        Some(1) => " after 1 attempt".to_string(),
        Some(n) => format!(" after {n} attempts"),
        None => String::new(),
    }
}

/// A fase de uma reconexão em andamento, em palavras.
fn live_phase_text(view: &ReconnectEntryView, now_ms: i64) -> String {
    let next = view
        .next_attempt_at_ms
        .map(|at| format!(", next try in {}", plain_duration(at - now_ms)))
        .unwrap_or_default();
    let mut text = match view.phase {
        "waiting" => format!("waiting before attempt {}{next}", view.attempt),
        "waitingForInternet" => format!("waiting for the internet to come back (attempt {})", view.attempt),
        "waitingForMemory" => format!("waiting for Windows to free memory (attempt {}){next}", view.attempt),
        "launching" => format!("opening Roblox now (attempt {})", view.attempt),
        "checking" => format!("reopened, checking it stays in the game for 2 min (attempt {})", view.attempt),
        _ => format!(
            "stopped: {}",
            view.reason.map(stop_reason_text_of).unwrap_or("reason unknown")
        ),
    };
    if let Some(error) = view.error.as_deref().filter(|e| !e.trim().is_empty()) {
        text.push_str(&format!(". Last error: {error}"));
    }
    text
}

fn stop_reason_text_of(reason: ReconnectStopReason) -> &'static str {
    match reason {
        ReconnectStopReason::JoinedElsewhere => "the same account joined from another place",
        ReconnectStopReason::ClosedByUser => "the Roblox window was closed",
        ReconnectStopReason::Banned => "the account is banned",
        ReconnectStopReason::SessionExpired => "the login session expired",
        ReconnectStopReason::NoDestination => "no game to return to",
        ReconnectStopReason::OpenedOutsideApp => "the account was opened outside MultiAlt",
        ReconnectStopReason::NoAccess => "Roblox does not let the account back in",
    }
}

/// O que se sabe para decidir a frase de uma queda, além do registro.
#[derive(Debug, Clone, Copy, Default)]
pub struct DecisionContext<'a> {
    /// A reconexão desta conta agora, se esta é a queda mais nova dela.
    pub live: Option<&'a ReconnectEntryView>,
    /// O app foi fechado (ou reiniciado) logo depois desta queda.
    pub app_closed_after: bool,
    /// Build PRO (sem ela, a reconexão nem existe).
    pub pro_build: bool,
    pub now_ms: i64,
}

/// A decisão da reconexão para uma queda: um código estável e a frase em
/// inglês (vai para o dono). Pura.
pub fn decision_for(record: &data::session_history::DropRecord, ctx: DecisionContext) -> (&'static str, String) {
    let back = record
        .back_at
        .map(|b| format!("; back in game {} after the drop", plain_duration(b - record.at)))
        .unwrap_or_default();
    let code = record.code.map(|c| format!("code {c}")).unwrap_or_else(|| "no code".to_string());
    let Some(decision) = record.decision.as_ref() else {
        if let Some(view) = ctx.live {
            return ("inProgress", format!("Auto-reconnect is working on it right now: {}.", live_phase_text(view, ctx.now_ms)));
        }
        if let Some(back_at) = record.back_at.filter(|b| b - record.at <= PROBLEM_REPORT_REJOIN_MS) {
            return (
                "rejoined",
                format!(
                    "No reconnect decision was recorded; the account was back in a game {} after the drop (Auto Rejoin, auto-reconnect or by hand).",
                    plain_duration(back_at - record.at)
                ),
            );
        }
        if ctx.app_closed_after {
            return (
                "appClosed",
                "No reconnect decision was recorded: MultiAlt was closed or restarted soon after this drop.".to_string(),
            );
        }
        return (
            "notRecorded",
            "Not recorded: this drop happened before MultiAlt started saving reconnect decisions (older version), or the account was not open through MultiAlt.".to_string(),
        );
    };
    let error = decision
        .error
        .as_deref()
        .filter(|e| !e.trim().is_empty())
        .map(|e| format!(" Last error: {e}."))
        .unwrap_or_default();
    let reason = decision.stop_reason.as_deref();
    let (kind, text) = match decision.outcome.as_deref() {
        Some("reconnected") => (
            "reconnected",
            format!("Reconnected automatically{}{back}.", attempts_text(decision.attempts)),
        ),
        Some("backByItself") => (
            "backByItself",
            format!("Came back by itself while auto-reconnect was waiting (Roblox reconnected it, or someone opened the account again){back}."),
        ),
        Some("gaveUp") => ("gaveUp", format!("Auto-reconnect gave up{}.", attempts_text(decision.attempts))),
        Some("cancelled") => (
            "cancelled",
            format!(
                "Auto-reconnect started but was cancelled{}: it was turned off for this account, or Auto Rejoin took the account over.",
                attempts_text(decision.attempts)
            ),
        ),
        Some("stopped") => match reason {
            Some("joinedElsewhere") => (
                "stoppedJoinedElsewhere",
                format!("Not reconnected, on purpose: Roblox said the same account joined from another device or place ({code}). Relaunching would make the two sessions kick each other in a loop."),
            ),
            Some("noAccess") => (
                "stoppedNoAccess",
                format!("Stopped: Roblox does not let this account back into this game ({code}); retrying would only repeat the refusal."),
            ),
            Some("banned") => ("stoppedBanned", "Stopped: Roblox says the account is banned or closed.".to_string()),
            Some("sessionExpired") => (
                "stoppedSessionExpired",
                "Stopped: the account's login session expired; it has to be logged in again.".to_string(),
            ),
            Some("closedByUser") => (
                "stoppedClosed",
                "Stopped: the Roblox window was closed (by the person or another program) while auto-reconnect was waiting.".to_string(),
            ),
            Some("openedOutsideApp") => (
                "stoppedOutsideApp",
                "Stopped: the account was opened outside MultiAlt (for example from the website) meanwhile; MultiAlt never closes those.".to_string(),
            ),
            Some("noDestination") => (
                "stoppedNoDestination",
                "Stopped: MultiAlt did not know which game to send the account back to.".to_string(),
            ),
            Some("userStopped") => (
                "stoppedByUser",
                format!("Stopped by the person (Stop button){}.", attempts_text(decision.attempts)),
            ),
            _ => ("stopped", "Auto-reconnect stopped (the reason was not recorded by this version).".to_string()),
        },
        Some("notAttempted") => match reason {
            Some("notPro") if !ctx.pro_build => (
                "notAttemptedFree",
                "Not attempted: automatic reconnect is a MultiAlt PRO feature and this is the free version (only the timed Auto Rejoin exists here).".to_string(),
            ),
            Some("notPro") => (
                "notAttemptedNoLicense",
                "Not attempted: automatic reconnect needs an active PRO license, and none was active.".to_string(),
            ),
            Some("off") => (
                "notAttemptedOff",
                "Not attempted: automatic reconnect was off for this account (Session > Keep accounts in game, or the account's reconnect chip).".to_string(),
            ),
            Some("autoRejoin") => (
                "notAttemptedAutoRejoin",
                "Not attempted: Auto Rejoin manages this account and relaunches it on its own timer.".to_string(),
            ),
            Some("outsideApp") => (
                "notAttemptedOutsideApp",
                "Not attempted: this Roblox window was opened outside MultiAlt (for example from the website); MultiAlt never closes or relaunches those.".to_string(),
            ),
            _ => ("notAttempted", "Not attempted (the reason was not recorded).".to_string()),
        },
        _ => ("unknown", "Unknown reconnect outcome.".to_string()),
    };
    // O erro ajuda a explicar a parada; na volta, só conta como histórico.
    (kind, format!("{text}{error}"))
}

/// A opção de reconexão de uma conta, como a pessoa a vê.
fn reconnect_setting_of(field: Option<&str>) -> String {
    match field.map(str::trim) {
        Some("true") => "on".to_string(),
        Some("false") => "off".to_string(),
        _ => "default".to_string(),
    }
}

/// O que o relatório precisa das contas: id, nomes (para sumirem) e a opção
/// de reconexão de cada uma.
#[derive(Debug, Clone, Default)]
pub struct ProblemReportAccount {
    pub known: data::session_history::KnownAccount,
    pub reconnect_field: Option<String>,
}

/// As quedas do relatório, os rótulos das contas e o total. Puro.
pub fn problem_report_drops(
    events: &[data::session_history::HistoryEvent],
    playing: &HashSet<i64>,
    accounts: &[ProblemReportAccount],
    live: &[ReconnectEntryView],
    pro_build: bool,
    now_ms: i64,
) -> (Vec<ProblemReportDrop>, u32, Vec<ProblemReportReconnecting>) {
    use data::session_history::HistoryEventKind;
    let since = now_ms - PROBLEM_REPORT_WINDOW_MS;
    let records = data::session_history::drop_records(events, playing, now_ms);
    let mut recent: Vec<&data::session_history::DropRecord> = records.iter().filter(|r| r.at >= since).collect();
    let total = recent.len() as u32;
    recent.sort_by(|a, b| b.at.cmp(&a.at).then(a.user_id.cmp(&b.user_id)));
    recent.truncate(PROBLEM_REPORT_MAX_DROPS);

    let mut labels: HashMap<i64, String> = HashMap::new();
    let label_of = |labels: &mut HashMap<i64, String>, user_id: i64| -> String {
        let next = labels.len() + 1;
        labels.entry(user_id).or_insert_with(|| format!("Account {next}")).clone()
    };
    for record in &recent {
        label_of(&mut labels, record.user_id);
    }
    for view in live {
        label_of(&mut labels, view.user_id);
    }
    let known: Vec<data::session_history::KnownAccount> = accounts.iter().map(|a| a.known.clone()).collect();
    let clean = |text: &str| data::session_history::label_accounts(text, &labels, &known);
    let app_closed: Vec<i64> = events.iter().filter(|e| e.kind == HistoryEventKind::AppClosed).map(|e| e.at).collect();
    let mut newest_seen: HashSet<i64> = HashSet::new();

    let drops = recent
        .iter()
        .map(|record| {
            let newest_of_user = newest_seen.insert(record.user_id);
            let ctx = DecisionContext {
                live: live
                    .iter()
                    .find(|v| v.user_id == record.user_id && v.phase != "stopped")
                    .filter(|_| newest_of_user),
                app_closed_after: app_closed.iter().any(|at| *at >= record.at && *at <= record.at + PROBLEM_REPORT_REJOIN_MS),
                pro_build,
                now_ms,
            };
            let (decision, decision_text) = decision_for(record, ctx);
            let field = accounts
                .iter()
                .find(|a| a.known.user_id == record.user_id)
                .and_then(|a| a.reconnect_field.as_deref());
            ProblemReportDrop {
                at: record.at,
                account: labels.get(&record.user_id).cloned().unwrap_or_default(),
                place_id: record.place_id,
                code: record.code,
                message: record.message.as_deref().map(clean),
                drop_kind: record.drop_kind.clone(),
                reason: record.reason.clone(),
                category: record.category,
                uncertain: record.uncertain,
                detected: record.detected.clone(),
                in_game_ms: record.in_game_ms,
                others_nearby: record.others_nearby,
                free_memory_mb: record.free_memory_mb,
                low_memory: record.low_memory,
                dialog_text: record.dialog_text.as_deref().map(clean),
                last_log_error: record.last_log_error.as_deref().map(clean),
                decision: decision.to_string(),
                decision_text: clean(&decision_text),
                reconnect_setting: reconnect_setting_of(field),
                log_excerpt: record
                    .log_excerpt
                    .as_ref()
                    .map(|lines| lines.iter().map(|l| clean(l)).collect()),
            }
        })
        .collect();
    let reconnecting = live
        .iter()
        .map(|view| ProblemReportReconnecting {
            account: labels.get(&view.user_id).cloned().unwrap_or_default(),
            text: clean(&live_phase_text(view, now_ms)),
        })
        .collect();
    (drops, total, reconnecting)
}

/// Junta tudo (as duas builds; nada aqui é PRO). Só lê: memória e disco local.
#[tauri::command]
fn get_problem_report(app: tauri::AppHandle) -> ProblemReportData {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let settings = app.state::<SettingsStore>();
    let all_accounts = app.state::<AccountStore>().get_all().unwrap_or_default();
    let accounts: Vec<ProblemReportAccount> = all_accounts
        .iter()
        .map(|a| ProblemReportAccount {
            known: data::session_history::KnownAccount {
                user_id: a.user_id,
                names: [a.username.clone(), a.alias.clone()]
                    .into_iter()
                    .filter(|n| !n.trim().is_empty())
                    .collect(),
            },
            reconnect_field: a.fields.get("AutoReconnect").cloned(),
        })
        .collect();
    let live = with_reconnect_book(|book| book.views());
    let events = app.state::<SessionHistoryStore>().read_all();
    let (drops, drops_total, reconnecting_now) =
        problem_report_drops(&events, &playing_now(), &accounts, &live, crate::license::PRO_BUILD, now_ms);
    let botting = current_botting_status();
    #[cfg(target_os = "windows")]
    let (os, clients_open) = (
        platform::windows::os_version_label(),
        platform::windows::tracker().get_all().len() as u32,
    );
    #[cfg(not(target_os = "windows"))]
    let (os, clients_open) = (format!("{} {}", std::env::consts::OS, std::env::consts::ARCH), 0);
    let field_is = |value: &str| {
        accounts
            .iter()
            .filter(|a| a.reconnect_field.as_deref().map(str::trim) == Some(value))
            .count() as u32
    };
    ProblemReportData {
        version: app.package_info().version.to_string(),
        edition: edition_label(RUNNING_FEATURE_CHANNEL),
        pro_build: crate::license::PRO_BUILD,
        pro_active: crate::license::is_pro_active(),
        os,
        settings: ProblemReportSettings {
            auto_reconnect_default: settings.get_bool("General", "AutoReconnect"),
            reconnect_same_server: settings
                .get("General", "ReconnectSameServer")
                .ok()
                .flatten()
                .map_or(true, |v| v != "false"),
            accounts_reconnect_on: field_is("true"),
            accounts_reconnect_off: field_is("false"),
            multi_roblox: settings.get_bool("General", "EnableMultiRbx"),
            auto_close_for_multi_roblox: settings.get_bool("General", "AutoCloseRobloxForMultiRbx"),
            auto_rejoin_running: botting.active,
            auto_rejoin_accounts: botting.user_ids.len() as u32,
            auto_rejoin_interval_minutes: botting.interval_minutes,
            keep_pc_awake: settings.get_string("General", "KeepPcAwake") != "false",
        },
        accounts_saved: all_accounts.len() as u32,
        clients_open,
        generated_at: now_ms,
        window_hours: (PROBLEM_REPORT_WINDOW_MS / 3_600_000) as u32,
        drops_total,
        drops,
        reconnecting_now,
    }
}

/// Onde os relatórios ficam: `<pasta de dados>/logs`.
fn problem_report_dir() -> std::path::PathBuf {
    data::settings::get_runtime_data_dir().join("logs")
}

fn problem_report_file_name(now: chrono::DateTime<chrono::Local>) -> String {
    format!("multialt-report-{}.txt", now.format("%Y-%m-%d_%H-%M-%S"))
}

/// Grava o texto completo do relatório (o que a tela montou) e devolve o caminho.
#[tauri::command]
fn save_problem_report(text: String) -> Result<String, String> {
    if text.len() > PROBLEM_REPORT_MAX_BYTES {
        return Err("The report is too large.".into());
    }
    let dir = problem_report_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the logs folder: {e}"))?;
    let path = dir.join(problem_report_file_name(chrono::Local::now()));
    std::fs::write(&path, text.as_bytes()).map_err(|e| format!("Could not save the report: {e}"))?;
    Ok(path.display().to_string())
}

/// Abre a pasta dos relatórios no Explorer, com o arquivo marcado quando ele é
/// de lá (caminho de fora é ignorado: só a pasta abre).
#[tauri::command]
fn open_problem_report_folder(path: Option<String>) -> Result<(), String> {
    let dir = problem_report_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the logs folder: {e}"))?;
    let file = path
        .map(std::path::PathBuf::from)
        .filter(|p| p.parent() == Some(dir.as_path()) && p.is_file());
    #[cfg(target_os = "windows")]
    {
        let mut command = std::process::Command::new("explorer");
        match &file {
            Some(file) => command.arg(format!("/select,{}", file.display())),
            None => command.arg(&dir),
        };
        command.spawn().map_err(|e| format!("Could not open the folder: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = &file;
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Could not open the folder: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = &file;
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Could not open the folder: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod problem_report_tests {
    use super::*;
    use data::session_history::{DropDecisionFacts, DropRecord, HistoryEvent, HistoryEventKind, KnownAccount};

    const MIN: i64 = 60_000;
    const HOUR: i64 = 60 * MIN;
    const NOW: i64 = 1_800_000_000_000;

    fn record(code: Option<u32>, decision: Option<DropDecisionFacts>) -> DropRecord {
        let mut events = vec![HistoryEvent::new(NOW - 2 * HOUR, 1, HistoryEventKind::Joined).at_place(Some(10), None)];
        let mut drop = HistoryEvent::new(NOW - HOUR, 1, HistoryEventKind::Dropped);
        drop.code = code;
        drop.drop_kind = Some("disconnected".into());
        events.push(drop);
        let mut r = data::session_history::drop_records(&events, &HashSet::new(), NOW).remove(0);
        r.decision = decision;
        r
    }

    fn facts(outcome: &str, reason: Option<&str>, attempts: Option<u32>, error: Option<&str>) -> Option<DropDecisionFacts> {
        Some(DropDecisionFacts {
            at: NOW - HOUR + 1,
            outcome: Some(outcome.into()),
            stop_reason: reason.map(str::to_string),
            attempts,
            error: error.map(str::to_string),
        })
    }

    fn ctx() -> DecisionContext<'static> {
        DecisionContext { pro_build: true, now_ms: NOW, ..Default::default() }
    }

    #[test]
    fn every_decision_reads_as_plain_words() {
        let mut back = record(Some(256), facts("reconnected", None, Some(3), None));
        back.back_at = Some(NOW - HOUR + 95_000);
        assert_eq!(
            decision_for(&back, ctx()),
            ("reconnected", "Reconnected automatically after 3 attempts; back in game 1 min after the drop.".to_string())
        );
        let elsewhere = record(Some(273), facts("stopped", Some("joinedElsewhere"), Some(1), None));
        let (kind, text) = decision_for(&elsewhere, ctx());
        assert_eq!(kind, "stoppedJoinedElsewhere");
        assert!(text.contains("on purpose") && text.contains("code 273"), "{text}");
        let failed = record(Some(277), facts("stopped", Some("sessionExpired"), Some(2), Some("Authentication failed (401)")));
        assert_eq!(
            decision_for(&failed, ctx()).1,
            "Stopped: the account's login session expired; it has to be logged in again. Last error: Authentication failed (401)."
        );
        assert_eq!(decision_for(&record(Some(277), facts("notAttempted", Some("off"), None, None)), ctx()).0, "notAttemptedOff");
        let by_user = record(Some(277), facts("stopped", Some("userStopped"), Some(4), None));
        assert_eq!(decision_for(&by_user, ctx()).1, "Stopped by the person (Stop button) after 4 attempts.");
        // Linha velha, sem o motivo: diz que não foi gravado.
        let old = record(Some(277), facts("stopped", None, None, None));
        assert!(decision_for(&old, ctx()).1.contains("not recorded"));
    }

    #[test]
    fn the_free_build_says_reconnect_is_pro_and_a_pro_without_license_says_so() {
        let r = record(Some(277), facts("notAttempted", Some("notPro"), None, None));
        let free = DecisionContext { pro_build: false, ..ctx() };
        let (kind, text) = decision_for(&r, free);
        assert_eq!(kind, "notAttemptedFree");
        assert!(text.contains("PRO feature") && text.contains("Auto Rejoin"), "{text}");
        assert_eq!(decision_for(&r, ctx()).0, "notAttemptedNoLicense");
    }

    #[test]
    fn without_a_recorded_decision_it_says_what_is_known() {
        let mut rejoined = record(Some(277), None);
        rejoined.back_at = Some(NOW - HOUR + 3 * MIN);
        assert_eq!(decision_for(&rejoined, ctx()).0, "rejoined");
        let closed = DecisionContext { app_closed_after: true, ..ctx() };
        assert_eq!(decision_for(&record(Some(277), None), closed).0, "appClosed");
        assert_eq!(decision_for(&record(Some(277), None), ctx()).0, "notRecorded");
        let view = ReconnectEntryView {
            user_id: 1,
            phase: "waiting",
            attempt: 2,
            next_attempt_at_ms: Some(NOW + 30_000),
            reason: None,
            error: Some("Roblox refused the join, so the next tries wait longer".into()),
            drop: ClientDrop { kind: DropKind::Disconnected, reason: None, code: Some(277), message: None, since_ms: NOW },
        };
        let live = DecisionContext { live: Some(&view), ..ctx() };
        let (kind, text) = decision_for(&record(Some(277), None), live);
        assert_eq!(kind, "inProgress");
        assert!(text.contains("attempt 2") && text.contains("next try in 30 s") && text.contains("refused"), "{text}");
    }

    #[test]
    fn the_report_lists_recent_drops_newest_first_with_labels_and_no_names() {
        let account = |id: i64, name: &str, field: Option<&str>| ProblemReportAccount {
            known: KnownAccount { user_id: id, names: vec![name.to_string()] },
            reconnect_field: field.map(str::to_string),
        };
        let accounts = vec![account(11, "AliceAlt", Some("true")), account(22, "BobMain", None)];
        let mut events = Vec::new();
        events.push(HistoryEvent::new(NOW - 30 * HOUR, 11, HistoryEventKind::Joined).at_place(Some(10), None));
        events.push({
            let mut d = HistoryEvent::new(NOW - 26 * HOUR, 11, HistoryEventKind::Dropped);
            d.code = Some(277);
            d
        });
        events.push(HistoryEvent::new(NOW - 3 * HOUR, 22, HistoryEventKind::Joined).at_place(Some(20), None));
        events.push({
            let mut d = HistoryEvent::new(NOW - 2 * HOUR, 22, HistoryEventKind::Dropped).at_place(Some(20), None);
            d.code = Some(267);
            d.message = Some("BobMain was kicked: spam".into());
            d.log_excerpt = Some(vec!["kicked userid:{acct:22} {acct:11}".into()]);
            d
        });
        events.push(HistoryEvent::new(NOW - 2 * HOUR, 11, HistoryEventKind::Joined).at_place(Some(10), None));
        events.push({
            let mut d = HistoryEvent::new(NOW - HOUR, 11, HistoryEventKind::Dropped).at_place(Some(10), None);
            d.code = Some(273);
            d
        });
        events.push({
            let mut r = HistoryEvent::new(NOW - HOUR + 5, 11, HistoryEventKind::Reconnect);
            r.outcome = Some("stopped".into());
            r.stop_reason = Some("joinedElsewhere".into());
            r
        });
        let (drops, total, live) = problem_report_drops(&events, &HashSet::new(), &accounts, &[], true, NOW);
        assert_eq!(total, 2, "only the last 24 h");
        assert!(live.is_empty());
        assert_eq!(drops.iter().map(|d| d.account.as_str()).collect::<Vec<_>>(), vec!["Account 1", "Account 2"]);
        assert_eq!(drops[0].decision, "stoppedJoinedElsewhere");
        assert_eq!(drops[0].reconnect_setting, "on");
        assert_eq!(drops[1].reconnect_setting, "default");
        assert_eq!(drops[1].message.as_deref(), Some("Account 2 was kicked: spam"));
        assert_eq!(drops[1].log_excerpt.as_ref().unwrap()[0], "kicked userid:Account 2 Account 1");
        assert_eq!(drops[1].log_excerpt.as_ref().unwrap().len(), 1);
        assert!(drops[0].log_excerpt.is_none(), "no excerpt recorded: None, so the text says 'not recorded'");
        let json = serde_json::to_string(&drops).unwrap();
        for leak in ["AliceAlt", "BobMain", "\"userId\"", ":11", ":22"] {
            assert!(!json.contains(leak), "{leak} leaked: {json}");
        }
    }

    #[test]
    fn the_report_file_is_named_by_date_in_the_logs_folder() {
        let at = chrono::TimeZone::with_ymd_and_hms(&chrono::Local, 2026, 11, 15, 9, 5, 7).unwrap();
        assert_eq!(problem_report_file_name(at), "multialt-report-2026-11-15_09-05-07.txt");
        assert!(problem_report_dir().ends_with("logs"));
    }

    #[test]
    fn durations_read_naturally() {
        assert_eq!(plain_duration(45_000), "45 s");
        assert_eq!(plain_duration(3 * MIN + 10_000), "3 min");
        assert_eq!(plain_duration(HOUR + 5 * MIN), "1 h 05 min");
    }
}

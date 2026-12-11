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
// na tela (src/utils/reportProblem.ts) e gravado em `<pasta de dados>/problem-reports`.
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
        "waitingForLaunchQueue" => format!("waiting for another launch to finish (attempt {})", view.attempt),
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
        ReconnectStopReason::Locked => "Roblox wants a human check on the account",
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
    let group_defaults = data::accounts::GroupDefaults::load(&settings);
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
            // Com os padrões do grupo da conta por baixo (group_defaults.rs).
            reconnect_field: group_defaults.resolve(a).get("AutoReconnect").cloned(),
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

/// Onde os relatórios e o zip dos logs do Roblox ficam: `<pasta de dados>/problem-reports`, uma pasta só deles (dono,
/// 29/11/2026: "tem que abrir uma pasta onde só tem ele"; até então iam para `logs`, junto dos logs do app).
fn problem_report_dir() -> std::path::PathBuf {
    data::settings::get_runtime_data_dir().join("problem-reports")
}

/// Por quanto tempo um relatório ou zip gravado fica na pasta (os mais velhos saem no próximo "Save").
const REPORT_KEEP_SECS: u64 = 7 * 24 * 60 * 60;

/// Tira da pasta só o que o app gravou (`multialt-report-*`, `multialt-roblox-logs-*`) e passou do prazo. Arquivo de
/// outra origem fica; falha ao apagar é ignorada (a pasta só fica mais cheia).
fn prune_old_reports(dir: &std::path::Path, now: std::time::SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !(name.starts_with("multialt-report-") || name.starts_with("multialt-roblox-logs-")) {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age.as_secs() > REPORT_KEEP_SECS);
        if old && entry.path().is_file() {
            let _ = std::fs::remove_file(entry.path());
        }
    }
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
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the reports folder: {e}"))?;
    prune_old_reports(&dir, std::time::SystemTime::now());
    let path = dir.join(problem_report_file_name(chrono::Local::now()));
    std::fs::write(&path, text.as_bytes()).map_err(|e| format!("Could not save the report: {e}"))?;
    Ok(path.display().to_string())
}

/// Abre a pasta dos relatórios no Explorer, com o arquivo marcado quando ele é
/// de lá (caminho de fora é ignorado: só a pasta abre).
#[tauri::command]
fn open_problem_report_folder(path: Option<String>) -> Result<(), String> {
    let dir = problem_report_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the reports folder: {e}"))?;
    let file = path
        .map(std::path::PathBuf::from)
        .filter(|p| p.parent() == Some(dir.as_path()) && p.is_file());
    #[cfg(target_os = "windows")]
    {
        crate::platform::windows::reveal_in_explorer(&dir, file.as_deref()).map_err(|e| format!("Could not open the folder: {e}"))?;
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

// ── Logs do Roblox num arquivo só (dono, 29/11/2026) ─────────────────────
//
// O relato do erro 256 depois de um teleporte (28/11/2026) parou em "preciso do
// log do Roblox": achar a pasta, o arquivo certo e apagar o ticket de login à
// mão é demais para pedir. O botão do Report a problem junta os logs dos
// clientes das últimas 24 h num `.zip` em `<pasta de dados>/problem-reports`, limpos
// (ticket, cookie, IP, nome e id de conta: `redact_export_line`) quando a
// caixa está marcada, com um `info.txt` que diz como o monitor de quedas lê
// cada um. Nada sai do PC sozinho. Ver docs/features/history.md.

/// Logs mexidos neste intervalo entram.
pub const ROBLOX_LOG_EXPORT_WINDOW_MS: i64 = 24 * 3_600_000;
/// No máximo estes, os mais novos.
pub const ROBLOX_LOG_EXPORT_MAX_FILES: usize = 12;
/// De cada log, só o fim com este tamanho (o começo é o carregamento do cliente).
pub const ROBLOX_LOG_EXPORT_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Um log do Roblox lido do disco.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RobloxLogSource {
    /// O nome do arquivo (versão, hora e um código: nada da conta).
    pub name: String,
    pub modified_ms: i64,
    pub text: String,
    /// Só o fim foi lido (`ROBLOX_LOG_EXPORT_MAX_BYTES`).
    pub truncated: bool,
}

/// O que vai para o `.zip`: cada log pronto e o `info.txt`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedRobloxLogs {
    pub files: Vec<(String, String)>,
    pub info: String,
}

/// Como o monitor de quedas lê um log inteiro, em palavras.
fn roblox_log_reading(text: &str, modified_ms: i64, now_ms: i64) -> String {
    let mut session = ClientLogSession::default();
    session.absorb(text, modified_ms);
    session.settle(now_ms.max(modified_ms));
    match (session.current_drop(), session.drop_detection()) {
        (Some(drop), detection) => {
            let code = drop.code.map_or("no code".to_string(), |c| format!("code {c}"));
            let how = match detection {
                Some(DropDetection::ConnectionClosed) => "the connection closed and never came back",
                Some(DropDetection::Presence) => "Roblox presence",
                _ => "a line in the log",
            };
            format!("dropped ({code}, noticed by {how})")
        }
        (None, _) if session.in_game() => "in a game".to_string(),
        (None, _) => "not in a game (left, or never joined)".to_string(),
    }
}

/// O nome da conta que o próprio log escreve no payload de entrada
/// ("UserName":"x", também com os dois-pontos codificados como %3a): sai do
/// log limpo mesmo quando a conta não está salva no app.
fn roblox_log_account_names(text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(at) = line.find("UserName") else {
            continue;
        };
        let mut rest = &line[at + "UserName".len()..];
        loop {
            let before = rest;
            rest = rest.trim_start_matches(['"', ':', ' ']);
            for encoded in ["%3a", "%3A", "%22"] {
                rest = rest.strip_prefix(encoded).unwrap_or(rest);
            }
            if rest == before {
                break;
            }
        }
        let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
        if name.chars().count() >= 3 && !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// Monta os arquivos do `.zip`. Puro: testado abaixo.
pub fn prepare_roblox_logs(
    sources: &[RobloxLogSource],
    accounts: &[data::session_history::KnownAccount],
    redact: bool,
    header: &str,
    now_ms: i64,
) -> PreparedRobloxLogs {
    // "Account N" pela ordem em que as contas aparecem nos logs.
    let mut labels: HashMap<i64, String> = HashMap::new();
    let mut known: Vec<data::session_history::KnownAccount> = accounts.to_vec();
    let owners: Vec<Option<i64>> = sources
        .iter()
        .enumerate()
        .map(|(index, source)| {
            let owner = source.text.lines().rev().find_map(crate::roblox_log::game_join_user_id);
            // O nome que o log escreve some junto (sem dono lido, um id de mentira).
            let names = roblox_log_account_names(&source.text);
            if !names.is_empty() {
                let id = owner.unwrap_or(-(index as i64) - 1);
                match known.iter_mut().find(|a| a.user_id == id) {
                    Some(account) => account.names.extend(names),
                    None => known.push(data::session_history::KnownAccount { user_id: id, names }),
                }
            }
            let user_id = owner?;
            if !labels.contains_key(&user_id) {
                labels.insert(user_id, format!("Account {}", labels.len() + 1));
            }
            // Conta que não está salva (cliente aberto pelo site): o id some igual.
            if !known.iter().any(|a| a.user_id == user_id) {
                known.push(data::session_history::KnownAccount {
                    user_id,
                    names: Vec::new(),
                });
            }
            Some(user_id)
        })
        .collect();
    let mut files = Vec::new();
    let mut info = vec![
        header.to_string(),
        if redact {
            "Account names, user IDs, login tickets, cookies, links and IP addresses were removed.".to_string()
        } else {
            "NOT cleaned: these logs still have account names, user IDs and login tickets.".to_string()
        },
        String::new(),
    ];
    for (index, (source, owner)) in sources.iter().zip(&owners).enumerate() {
        let label = owner.and_then(|id| labels.get(&id).cloned());
        let slug = label
            .as_deref()
            .map_or("unknown-account".to_string(), |l| l.to_ascii_lowercase().replace(' ', "-"));
        let name = format!("{:02}-{slug}-{}", index + 1, source.name);
        let text = if redact {
            let mut out = String::with_capacity(source.text.len());
            for line in source.text.lines() {
                out.push_str(&data::session_history::redact_export_line(line, &labels, &known));
                out.push('\n');
            }
            out
        } else {
            source.text.clone()
        };
        let modified = chrono::DateTime::from_timestamp_millis(source.modified_ms)
            .map_or_else(String::new, |t| t.format("%Y-%m-%d %H:%M:%S UTC").to_string());
        info.push(format!(
            "{name}\n  account: {}\n  last written: {modified}\n  lines: {}{}\n  MultiAlt reads it as: {}\n",
            label.as_deref().unwrap_or("unknown (the log never said which account joined)"),
            source.text.lines().count(),
            if source.truncated { " (only the end of the file)" } else { "" },
            roblox_log_reading(&source.text, source.modified_ms, now_ms),
        ));
        files.push((name, text));
    }
    PreparedRobloxLogs {
        files,
        info: info.join("\n"),
    }
}

fn roblox_log_export_file_name(now: chrono::DateTime<chrono::Local>) -> String {
    format!("multialt-roblox-logs-{}.zip", now.format("%Y-%m-%d_%H-%M-%S"))
}

/// Grava o `.zip` (o `info.txt` primeiro, depois cada log).
fn write_roblox_logs_zip(path: &std::path::Path, prepared: &PreparedRobloxLogs) -> Result<(), String> {
    use std::io::Write;
    let failed = |e: &dyn std::fmt::Display| format!("Could not save the Roblox logs: {e}");
    let file = std::fs::File::create(path).map_err(|e| failed(&e))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    zip.start_file("info.txt", options).map_err(|e| failed(&e))?;
    zip.write_all(prepared.info.as_bytes()).map_err(|e| failed(&e))?;
    for (name, text) in &prepared.files {
        zip.start_file(name.as_str(), options).map_err(|e| failed(&e))?;
        zip.write_all(text.as_bytes()).map_err(|e| failed(&e))?;
    }
    zip.finish().map_err(|e| failed(&e))?;
    Ok(())
}

/// Os logs de cliente das últimas 24 h, o mais novo primeiro. Só leitura.
#[cfg(target_os = "windows")]
fn recent_roblox_logs(now_ms: i64) -> Vec<RobloxLogSource> {
    let Some(dir) = platform::windows::roblox_logs_dir() else {
        return Vec::new();
    };
    let mut found: Vec<(i64, u64, std::path::PathBuf, String)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.contains("_Player_") || name.contains("CrashHandler") || !name.ends_with(".log") {
                return None;
            }
            let meta = entry.metadata().ok()?;
            let modified_ms = meta
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_millis() as i64;
            (now_ms - modified_ms <= ROBLOX_LOG_EXPORT_WINDOW_MS).then(|| (modified_ms, meta.len(), entry.path(), name))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found
        .into_iter()
        .take(ROBLOX_LOG_EXPORT_MAX_FILES)
        .filter_map(|(modified_ms, size, path, name)| {
            let offset = size.saturating_sub(ROBLOX_LOG_EXPORT_MAX_BYTES);
            let bytes = platform::windows::read_roblox_log(&path, offset, ROBLOX_LOG_EXPORT_MAX_BYTES)?;
            let mut text = String::from_utf8_lossy(&bytes).into_owned();
            // Cortado no meio: a primeira linha veio pela metade.
            if offset > 0 {
                text = text.split_once('\n').map(|(_, rest)| rest.to_string()).unwrap_or_default();
            }
            Some(RobloxLogSource {
                name,
                modified_ms,
                text,
                truncated: offset > 0,
            })
        })
        .collect()
}

#[cfg(not(target_os = "windows"))]
fn recent_roblox_logs(_now_ms: i64) -> Vec<RobloxLogSource> {
    Vec::new()
}

/// O que a tela mostra depois de gravar.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RobloxLogExport {
    pub path: String,
    pub files: u32,
}

/// Junta os logs do Roblox das últimas 24 h num `.zip` em `<pasta de
/// dados>/logs` e devolve o caminho. `redact`: tira nomes e ids de conta,
/// tickets, cookies, links e IPs.
#[tauri::command]
async fn export_roblox_logs(app: tauri::AppHandle, redact: bool) -> Result<RobloxLogExport, String> {
    let accounts: Vec<data::session_history::KnownAccount> = app
        .state::<AccountStore>()
        .get_all()
        .unwrap_or_default()
        .iter()
        .map(|a| data::session_history::KnownAccount {
            user_id: a.user_id,
            names: [a.username.clone(), a.alias.clone()]
                .into_iter()
                .filter(|n| !n.trim().is_empty())
                .collect(),
        })
        .collect();
    let header = format!(
        "MultiAlt {} ({}) - Roblox logs of the last 24 hours",
        app.package_info().version,
        edition_label(RUNNING_FEATURE_CHANNEL)
    );
    let dir = problem_report_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let sources = recent_roblox_logs(now_ms);
        if sources.is_empty() {
            return Err("No Roblox log from the last 24 hours was found.".to_string());
        }
        let prepared = prepare_roblox_logs(&sources, &accounts, redact, &header, now_ms);
        std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the reports folder: {e}"))?;
        prune_old_reports(&dir, std::time::SystemTime::now());
        let path = dir.join(roblox_log_export_file_name(chrono::Local::now()));
        write_roblox_logs_zip(&path, &prepared)?;
        Ok(RobloxLogExport {
            path: path.display().to_string(),
            files: prepared.files.len() as u32,
        })
    })
    .await
    .map_err(|e| format!("Could not save the Roblox logs: {e}"))?
}

#[cfg(test)]
mod roblox_log_export_tests {
    use super::*;
    use data::session_history::KnownAccount;

    const NOW: i64 = 1_791_000_000_000;
    const TICKET: &str = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUv";

    fn line(body: &str) -> String {
        format!("2026-11-28T23:33:45.697Z,1878.697021,93c8,6 {body}")
    }

    /// Um log de verdade em miniatura (formato do 0.748), com o que não pode sair.
    fn log(user_id: i64, name: &str, place: i64) -> String {
        [
            format!("[FLog::Output] ! Joining game 'aaaaaaaa-1111-2222-3333-444444444444' place {place} at 128.116.1.2"),
            format!("[FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:{place}, join_time:0.8, universeid:9, userid:{user_id}"),
            "[DFLog::NetworkClient] Connection accepted from 128.116.1.2|59889".to_string(),
            "[FLog::Network] serverId: 128.116.1.2|59889".to_string(),
            format!("[FLog::LogWin32BTId] LogWin32BTId, App, cookie Engine => Native set RBXEventTrackerV2 as CreateDate=11/15/2026&rbxuid={user_id}"),
            "[FLog::UgcExperienceController] UgcExperienceController: doTeleport: url https://www.roblox.com/Game/PlaceLauncher.ashx?request=RequestGame".to_string(),
            format!("[FLog::UgcExperienceController] UgcExperienceController: doTeleport: ticket {TICKET}"),
            format!("[FLog::UgcExperienceController] UgcExperienceController: doTeleport: joinScriptUrl https://assetgame.roblox.com/Game/Join.ashx?ticketVersion=2&ticket={{\"UserId\"%3a{user_id}%2c\"UserName\"%3a\"{name}\"}}"),
            "[FLog::Network] Time to disconnect replication data: 0.133800".to_string(),
            format!("[FLog::Output] Player {name} joined from C:\\Users\\Joao\\AppData\\Local\\Roblox"),
            "[FLog::Network] Disconnection Notification. Reason: 277".to_string(),
        ]
        .iter()
        .map(|body| line(body))
        .collect::<Vec<_>>()
        .join("\n")
    }

    fn source(name: &str, text: String) -> RobloxLogSource {
        RobloxLogSource {
            name: name.to_string(),
            modified_ms: NOW - 60_000,
            text,
            truncated: false,
        }
    }

    fn saved() -> Vec<KnownAccount> {
        vec![KnownAccount {
            user_id: 75_444_209,
            names: vec!["CoolAlt_01".into()],
        }]
    }

    #[test]
    fn the_cleaned_logs_have_no_account_ticket_address_or_windows_user() {
        let sources = [
            source("0.748_A_Player_1_last.log", log(75_444_209, "CoolAlt_01", 111)),
            // Conta que não está salva (cliente aberto pelo site).
            source("0.748_B_Player_2_last.log", log(990_001_234, "SomeoneElse", 222)),
        ];
        let out = prepare_roblox_logs(&sources, &saved(), true, "MultiAlt 3.0.1 (PRO)", NOW);
        assert_eq!(out.files.len(), 2);
        for (name, text) in &out.files {
            for secret in [
                "75444209", "990001234", "CoolAlt_01", "SomeoneElse", TICKET, "128.116.1.2", "Joao", "PlaceLauncher",
            ] {
                assert!(!text.contains(secret), "{name} still has {secret}");
            }
        }
        assert_eq!(out.files[0].0, "01-account-1-0.748_A_Player_1_last.log");
        assert_eq!(out.files[1].0, "02-account-2-0.748_B_Player_2_last.log");
        assert!(out.files[0].1.contains("Account 1"), "the saved account shows as its label");
        for secret in ["75444209", "990001234", "CoolAlt_01", "SomeoneElse"] {
            assert!(!out.info.contains(secret), "info.txt still has {secret}");
        }
    }

    /// O log limpo tem de continuar servindo: o monitor lê nele o mesmo que no cru.
    #[test]
    fn the_monitor_reads_a_cleaned_log_the_same_way() {
        let raw = log(75_444_209, "CoolAlt_01", 111);
        let out = prepare_roblox_logs(&[source("a_Player_1_last.log", raw.clone())], &saved(), true, "h", NOW);
        let events = |text: &str| -> Vec<String> {
            text.lines()
                .filter_map(classify_log_line)
                .map(|event| match event {
                    ClientLogEvent::JoinedGame { place_id, .. } => format!("joined {place_id:?}"),
                    ClientLogEvent::ServerAddress { .. } => "server address".to_string(),
                    ClientLogEvent::JoinedAs { .. } => "joined as".to_string(),
                    // O endereço da conexão também sai de propósito.
                    ClientLogEvent::ConnectedToServer { .. } => "connected".to_string(),
                    ClientLogEvent::DisconnectFrom { .. } => "disconnect from".to_string(),
                    other => format!("{other:?}"),
                })
                // O IP e o id da conta saem de propósito.
                .filter(|e| e != "server address" && e != "joined as")
                .collect()
        };
        assert_eq!(events(&out.files[0].1), events(&raw));
        assert!(events(&raw).contains(&"joined Some(111)".to_string()));
        assert!(events(&raw).iter().any(|e| e.contains("277")));
    }

    #[test]
    fn info_says_whose_log_it_is_and_how_the_monitor_reads_it() {
        let dropped = log(75_444_209, "CoolAlt_01", 111);
        let playing: String = dropped.lines().take(4).collect::<Vec<_>>().join("\n");
        let no_join = line("[FLog::Output] Begin machine id check");
        let sources = [
            source("a_Player_1_last.log", dropped),
            source("b_Player_2_last.log", playing),
            RobloxLogSource {
                truncated: true,
                ..source("c_Player_3_last.log", no_join)
            },
        ];
        let out = prepare_roblox_logs(&sources, &saved(), true, "MultiAlt 3.0.1 (PRO)", NOW);
        assert!(out.info.starts_with("MultiAlt 3.0.1 (PRO)\n"));
        assert!(out.info.contains("were removed"));
        assert!(out.info.contains("01-account-1-a_Player_1_last.log\n  account: Account 1"));
        assert!(out.info.contains("MultiAlt reads it as: dropped (code 277, noticed by a line in the log)"));
        // O mesmo dono nos dois logs: o mesmo rótulo.
        assert!(out.info.contains("02-account-1-b_Player_2_last.log\n  account: Account 1"));
        assert!(out.info.contains("MultiAlt reads it as: in a game"));
        assert!(out.info.contains("03-unknown-account-c_Player_3_last.log\n  account: unknown"));
        assert!(out.info.contains("(only the end of the file)"));
        assert!(out.info.contains("MultiAlt reads it as: not in a game"));
    }

    #[test]
    fn with_the_cleaning_off_the_logs_go_as_they_are_and_info_says_so() {
        let raw = log(75_444_209, "CoolAlt_01", 111);
        let out = prepare_roblox_logs(&[source("a_Player_1_last.log", raw.clone())], &saved(), false, "h", NOW);
        assert_eq!(out.files[0].1, raw);
        assert!(out.info.contains("NOT cleaned"));
    }

    /// Sonda dos logs de verdade desta máquina, só leitura: limpa cada um e
    /// conta o que sobrou (id e nome da conta, ticket, IP), sem imprimir linha
    /// nenhuma. Rode à mão com
    /// `cargo test --all-features roblox_log_export_real_probe -- --ignored --nocapture`.
    #[test]
    #[ignore]
    #[cfg(target_os = "windows")]
    fn roblox_log_export_real_probe() {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let sources = recent_roblox_logs(now_ms);
        println!("logs: {}", sources.len());
        let started = std::time::Instant::now();
        let out = prepare_roblox_logs(&sources, &[], true, "probe", now_ms);
        println!("cleaned in {} ms", started.elapsed().as_millis());
        let mut leaks = 0;
        for (source, (name, text)) in sources.iter().zip(&out.files) {
            let ids: Vec<String> = source
                .text
                .lines()
                .filter_map(crate::roblox_log::game_join_user_id)
                .map(|id| id.to_string())
                .collect();
            let names = roblox_log_account_names(&source.text);
            let has = |needle: &str| text.lines().filter(|l| l.contains(needle)).count();
            let id_lines: usize = ids.iter().map(|id| has(id)).sum();
            let name_lines: usize = names.iter().map(|n| has(n)).sum();
            let ip_lines = text
                .lines()
                .filter(|l| {
                    l.split(|c: char| !(c.is_ascii_digit() || c == '.'))
                        .any(|chunk| chunk.split('.').count() == 4 && chunk.split('.').all(|p| !p.is_empty() && p.len() <= 3))
                })
                .count();
            // Revisão da 3.0.1: cookie, ticket de entrada e o "-t" da linha de comando também não podem sobrar.
            let secret_lines = text
                .lines()
                .filter(|l| {
                    let low = l.to_ascii_lowercase();
                    (low.contains("roblosecurity") || low.contains("authticket") || low.contains("gameinfo") || low.contains(" -t "))
                        && !l.contains("[removed]")
                        && !l.contains("[secret]")
                })
                .count();
            println!("   lines with a cookie, auth ticket, gameinfo or -t token: {secret_lines}");
            let raw_events = source.text.lines().filter_map(classify_log_line).count();
            let clean_events = text.lines().filter_map(classify_log_line).count();
            println!(
                "{}: {} bytes -> {} bytes, lines with the user id {id_lines}, with the name {name_lines}, with an ip {ip_lines}, with 'ticket' {}, events {raw_events} -> {clean_events}",
                &name[..name.len().min(24)],
                source.text.len(),
                text.len(),
                text.lines().filter(|l| l.to_ascii_lowercase().contains("ticket") && !l.contains("[removed]") && !l.contains("[secret]")).count(),
            );
            let kinds = |t: &str| -> Vec<String> {
                let mut kinds: Vec<String> = t
                    .lines()
                    .filter_map(classify_log_line)
                    .map(|e| format!("{e:?}").split([' ', '{', '(']).next().unwrap_or_default().to_string())
                    .collect();
                kinds.sort();
                kinds
            };
            let (raw_kinds, clean_kinds) = (kinds(&source.text), kinds(text));
            let mut lost = raw_kinds.clone();
            for kind in &clean_kinds {
                if let Some(at) = lost.iter().position(|k| k == kind) {
                    lost.remove(at);
                }
            }
            println!("   lost after cleaning: {lost:?}");
            leaks += id_lines + name_lines;
        }
        println!("{}", out.info.lines().filter(|l| l.contains("reads it as")).collect::<Vec<_>>().join("\n"));
        assert_eq!(leaks, 0, "the cleaned logs still mention the account");
    }

    #[test]
    fn the_zip_holds_info_first_and_then_every_log() {
        let dir = std::env::temp_dir().join(format!("multialt-log-export-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(roblox_log_export_file_name(chrono::Local::now()));
        let prepared = PreparedRobloxLogs {
            files: vec![("01-account-1-a.log".into(), "one\n".into()), ("02-account-2-b.log".into(), "two\n".into())],
            info: "hello".into(),
        };
        write_roblox_logs_zip(&path, &prepared).unwrap();
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        let names: Vec<String> = (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect();
        assert_eq!(names, ["info.txt", "01-account-1-a.log", "02-account-2-b.log"]);
        let mut text = String::new();
        std::io::Read::read_to_string(&mut zip.by_name("02-account-2-b.log").unwrap(), &mut text).unwrap();
        assert_eq!(text, "two\n");
        assert!(path.file_name().unwrap().to_string_lossy().starts_with("multialt-roblox-logs-"));
        let _ = std::fs::remove_dir_all(&dir);
    }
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
    fn the_report_file_is_named_by_date_in_its_own_folder() {
        let at = chrono::TimeZone::with_ymd_and_hms(&chrono::Local, 2026, 11, 15, 9, 5, 7).unwrap();
        assert_eq!(problem_report_file_name(at), "multialt-report-2026-11-15_09-05-07.txt");
        // Dono, 29/11/2026: "tem que abrir uma pasta onde só tem ele". Os logs do app ficam em `logs`; o relatório e o
        // zip dos logs do Roblox, numa pasta só deles.
        assert!(problem_report_dir().ends_with("problem-reports"));
    }

    #[test]
    fn only_old_report_files_are_cleared_from_the_reports_folder() {
        let dir = std::env::temp_dir().join(format!("ram-report-prune-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["multialt-report-old.txt", "multialt-roblox-logs-old.zip", "multialt-report-new.txt", "notes.txt"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let now = std::time::SystemTime::now();
        let old = now - std::time::Duration::from_secs(REPORT_KEEP_SECS + 60);
        for name in ["multialt-report-old.txt", "multialt-roblox-logs-old.zip", "notes.txt"] {
            std::fs::File::options().write(true).open(dir.join(name)).unwrap().set_modified(old).unwrap();
        }
        prune_old_reports(&dir, now);
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        // Só o que o app gravou e já passou do prazo sai; arquivo de outra origem fica.
        assert_eq!(left, ["multialt-report-new.txt", "notes.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn durations_read_naturally() {
        assert_eq!(plain_duration(45_000), "45 s");
        assert_eq!(plain_duration(3 * MIN + 10_000), "3 min");
        assert_eq!(plain_duration(HOUR + 5 * MIN), "1 h 05 min");
    }
}

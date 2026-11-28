//! B02: as decisões do dono de 17/11/2026 sobre o launch
//! (docs/gpl-rewrite/specs/B02-launch-multiroblox-tracking.md, "Decisões").
//! Escritas antes da troca do código: D1 (a guarda de versão pergunta em vez
//! de recusar), D2 (o cliente anterior que não fecha vira aviso), D5 (as
//! frases da fila em inglês) e D9 (o `cmd_apply_fps_unlock` sem o `settings`
//! que não existe). Nada aqui abre Roblox, toca o registro ou a rede.

use super::*;

include!("b02_source_scan.rs");

fn keys(list: &[Option<&str>]) -> HashSet<Option<String>> {
    list.iter().map(|key| key.map(str::to_string)).collect()
}

fn launch_production() -> String {
    b02_no_comments(&b02_production(&b02_read("commands/launch.rs")))
}

/// D1: com outra versão do Roblox aberta, o launch de uma conta pergunta. Só
/// um "não" (ou nenhuma resposta) recusa — com a frase de sempre.
#[test]
fn d1_the_single_launch_asks_before_refusing_a_version_conflict() {
    let production = launch_production();
    let single = b02_body(&production, "async fn launch_roblox_windows(");
    let from = b02_pos(single, "version_guard_blocks(", "launch_roblox_windows");
    let to = b02_pos(single, "ensure_multi_roblox_enabled(", "launch_roblox_windows");
    let guard = &single[from..to];
    let ask = b02_pos(guard, "ask_version_conflict(", "the version guard");
    let refusal = b02_pos(guard, "return Err(", "the version guard");
    assert!(ask < refusal, "the question comes before the refusal");
    assert!(guard.contains("version_conflict_message("), "a no keeps today's sentence");
    assert!(guard.contains("\"warn\""), "a yes goes on with a warning in the launch log");
}

/// D1 na fila: "não" pula só esta conta; as outras seguem.
#[test]
fn d1_a_no_in_the_queue_skips_only_that_account() {
    let production = launch_production();
    let queue = b02_body(&production, "async fn run_launch_queue_windows(");
    let from = b02_pos(queue, "version_guard_blocks(", "run_launch_queue_windows");
    let to = from + b02_pos(&queue[from..], "resolve_launch_job(", "run_launch_queue_windows");
    let guard = &queue[from..to];
    assert!(guard.contains("ask_version_conflict("), "the queue asks too");
    assert!(guard.contains("continue;"), "a no goes to the next account");
    assert!(guard.contains("\"version-conflict\""), "the screen still gets the skip code");
    for never in ["return Err", "abort("] {
        assert!(!guard.contains(never), "a version conflict never stops the whole queue ({never})");
    }
}

/// D1: o que a tela recebe, o tempo de espera e a resposta.
#[test]
fn d1_the_question_its_answer_and_the_warning() {
    let running = keys(&[None, Some("zcanary:version-b"), Some("LIVE:version-a")]);
    let target = Some("LIVE:version-a".to_string());
    let question = version_conflict_question(&running, &target);
    assert_eq!(
        serde_json::to_value(&question).unwrap(),
        serde_json::json!({ "target": "LIVE:version-a", "blocking": ["system install", "zcanary:version-b"] })
    );
    assert_eq!(
        version_conflict_accepted_log(&running, &target).render(),
        "Opening on LIVE:version-a with another Roblox version open (system install, zcanary:version-b), as you confirmed."
    );
    assert_eq!(VERSION_CONFLICT_WAIT, std::time::Duration::from_secs(120));

    assert!(!answer_version_conflict_confirm(true), "nothing was asked: nothing to answer");
    let older = register_version_conflict_question();
    let newer = register_version_conflict_question();
    assert_eq!(older.blocking_recv(), Ok(false), "a new question answers no to the older one");
    assert!(answer_version_conflict_confirm(true));
    assert_eq!(newer.blocking_recv(), Ok(true));
    assert!(!answer_version_conflict_confirm(false), "one answer per question");

    let shared = b02_no_comments(&b02_production(&b02_read("commands/launch_shared.rs")));
    let ask = b02_body(&shared, "async fn ask_version_conflict(");
    assert!(ask.contains("\"version-conflict-confirm\""), "event name");
    assert!(ask.contains("VERSION_CONFLICT_WAIT"), "it waits at most 120 s");
    let (params, ret, is_async) = b02_command(&shared, "answer_version_conflict_confirm");
    assert_eq!(params, vec![("allow".to_string(), "bool".to_string())]);
    assert_eq!((ret.as_str(), is_async), ("->bool", false));
    assert!(
        b02_squash(&b02_read("lib.rs")).contains("answer_version_conflict_confirm,"),
        "the answer command is registered"
    );
}

/// D2: o cliente anterior da própria conta que não fecha não recusa mais o
/// launch: aviso no log, e o launch segue.
#[test]
fn d2_a_previous_client_that_stays_open_is_a_warning() {
    let production = launch_production();
    for function in ["async fn launch_roblox_windows(", "async fn run_launch_queue_windows("] {
        let body = b02_body(&production, function);
        let kill = b02_pos(body, "kill_for_user_graceful_async(", function);
        let warn = kill + b02_pos(&body[kill..], "previous_client_still_open_log()", function);
        let span = &body[kill..warn];
        assert!(span.contains("\"warn\""), "{function}: a warning");
        for never in ["return Err", "LaunchQueueState::Failed", "continue;"] {
            assert!(!span.contains(never), "{function}: the launch goes on ({never})");
        }
    }
    assert!(!production.contains("\"Previous Roblox instance did not close before relaunch\""));
    assert_eq!(
        previous_client_still_open_log().render(),
        "The previous Roblox window of this account did not close, so another one is opening anyway"
    );
}

/// D5: as duas frases da fila em inglês (o B18 traduz).
#[test]
fn d5_the_queue_phrases_are_english() {
    assert_eq!(PID_NOT_DETECTED, "PID not detected in the expected time");
    let mut queue = LaunchQueue::default();
    let Admission::Started(generation) = queue.admit(&[1, 2], &LaunchRequest::default(), 0) else {
        panic!("the queue starts")
    };
    assert!(queue.set_state_owned(generation, 1, LaunchQueueState::Launching, None, 1));
    assert!(queue.release(generation, 2));
    let entry = queue.snapshot().entries.into_iter().find(|entry| entry.user_id == 1).unwrap();
    assert_eq!(entry.error.as_deref(), Some("The launch stopped before it finished"));
    let production = b02_production(&b02_read("commands/launch.rs"));
    for portuguese in ["PID não detectado", "Launch interrompido"] {
        assert!(!production.contains(portuguese), "{portuguese}");
    }
}

/// D9: o comando do Unlock FPS não cita um `settings` que ele não tem.
#[test]
fn d9_the_fps_unlock_command_compiles_on_every_system() {
    let production = launch_production();
    let body = b02_body(&production, "fn cmd_apply_fps_unlock(");
    assert!(!body.contains("&settings"), "{body}");
}

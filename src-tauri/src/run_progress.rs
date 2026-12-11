// Progresso das execuções que agem dentro da janela de uma conta (gravações e
// scripts Python): cada uma publica aqui um evento curto (`RunProgress`) e quem
// quiser mostrar (na build PRO, o painel por conta) escuta. Arquivo público:
// sem nome de função PRO, para a árvore aberta compilar igual.
//
// Regra nº 1: `publish` nunca espera. A fila é limitada; cheia ou sem ouvinte,
// o evento é descartado. O cadeado só protege a cópia do remetente e nunca é
// segurado por quem desenha a janela.

#![cfg_attr(not(feature = "pro"), allow(dead_code))]

use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::{Mutex, PoisonError};

/// Quem está agindo na janela.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunnerKind {
    Recording,
    Python,
}

/// Um passo como o painel o mostra. `Label` é o texto que o script Python deu
/// (palavras da pessoa, não traduzidas).
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum RunStepView {
    Key { key: String },
    KeyDown { key: String },
    KeyUp { key: String },
    #[serde(rename_all = "camelCase")]
    Click { x_pct: f64, y_pct: f64 },
    Wait { ms: u64 },
    Label { text: String },
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunPhase {
    Started,
    Step,
    Finished,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunProgress {
    pub run_id: String,
    pub runner: RunnerKind,
    pub user_id: i64,
    /// Nome da gravação / do script. Vazio = a tela mostra o nome genérico.
    pub title: String,
    /// `None` = mantém os passos do `Started` (eventos `Step`). Python sem
    /// passos declarados = `Some(vec![])`.
    pub steps: Option<Vec<RunStepView>>,
    /// Índice (0-based) do passo rodando.
    pub current: Option<usize>,
    pub run_number: u32,
    pub runs_total: Option<u32>,
    pub phase: RunPhase,
    pub at_ms: u64,
}

pub const RUN_PROGRESS_QUEUE: usize = 256;

static SENDER: Mutex<Option<SyncSender<RunProgress>>> = Mutex::new(None);

#[cfg(test)]
thread_local! {
    static CAPTURED: std::cell::RefCell<Option<Vec<RunProgress>>> = const { std::cell::RefCell::new(None) };
}

/// Agora, em ms desde 1970 (o `at_ms` dos eventos).
pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Publica sem esperar: fila cheia ou ninguém ouvindo = descartado.
pub fn publish(event: RunProgress) {
    #[cfg(test)]
    {
        let mut event = Some(event);
        CAPTURED.with(|c| {
            if let Some(list) = c.borrow_mut().as_mut() {
                list.push(event.take().unwrap());
            }
        });
        let Some(event) = event else { return };
        publish_to_listener(event);
    }
    #[cfg(not(test))]
    publish_to_listener(event);
}

fn publish_to_listener(event: RunProgress) {
    let sender = SENDER.lock().unwrap_or_else(PoisonError::into_inner).clone();
    if let Some(sender) = sender {
        // Cheia ou ouvinte que saiu: descarta. Nunca espera.
        let _: Result<(), TrySendError<RunProgress>> = sender.try_send(event);
    }
}

/// Um ouvinte só: chamar de novo troca o anterior (que para de receber).
pub fn subscribe() -> Receiver<RunProgress> {
    let (tx, rx) = sync_channel(RUN_PROGRESS_QUEUE);
    *SENDER.lock().unwrap_or_else(PoisonError::into_inner) = Some(tx);
    rx
}

/// Testes: o que esta thread publicou dentro de `f` (não chega ao ouvinte).
#[cfg(test)]
pub fn capture<R>(f: impl FnOnce() -> R) -> (R, Vec<RunProgress>) {
    CAPTURED.with(|c| *c.borrow_mut() = Some(Vec::new()));
    let out = f();
    let list = CAPTURED.with(|c| c.borrow_mut().take()).unwrap_or_default();
    (out, list)
}

#[cfg(test)]
mod run_progress_tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn ev(phase: RunPhase) -> RunProgress {
        RunProgress {
            run_id: "r1".into(),
            runner: RunnerKind::Recording,
            user_id: 1,
            title: "Fishing".into(),
            steps: None,
            current: Some(0),
            run_number: 1,
            runs_total: None,
            phase,
            at_ms: 0,
        }
    }

    /// Os testes que mexem no ouvinte global não podem rodar juntos.
    static LISTENER: Mutex<()> = Mutex::new(());

    #[test]
    fn publish_without_a_listener_is_a_no_op() {
        let _g = LISTENER.lock().unwrap_or_else(PoisonError::into_inner);
        *SENDER.lock().unwrap_or_else(PoisonError::into_inner) = None;
        publish(ev(RunPhase::Started));
    }

    #[test]
    fn publish_never_blocks_with_a_full_queue() {
        let _g = LISTENER.lock().unwrap_or_else(PoisonError::into_inner);
        let _rx = subscribe();
        let started = Instant::now();
        for _ in 0..10_000 {
            publish(ev(RunPhase::Step));
        }
        assert!(started.elapsed() < Duration::from_millis(200), "{:?}", started.elapsed());
    }

    #[test]
    fn a_listener_gets_events_in_order() {
        let _g = LISTENER.lock().unwrap_or_else(PoisonError::into_inner);
        let rx = subscribe();
        // Outros testes (Python em outras threads) publicam no mesmo hub fora
        // do `capture`: só contam os eventos desta execução.
        let mine = |phase| RunProgress { run_id: "listener-order-test".into(), ..ev(phase) };
        publish(mine(RunPhase::Started));
        publish(mine(RunPhase::Finished));
        let phases: Vec<RunPhase> =
            rx.try_iter().filter(|e| e.run_id == "listener-order-test").map(|e| e.phase).collect();
        assert_eq!(phases, vec![RunPhase::Started, RunPhase::Finished]);
    }

    #[test]
    fn a_dropped_listener_does_not_break_publish() {
        let _g = LISTENER.lock().unwrap_or_else(PoisonError::into_inner);
        drop(subscribe());
        publish(ev(RunPhase::Started));
        publish(ev(RunPhase::Started));
    }

    #[test]
    fn capture_sees_only_this_threads_events() {
        let ((), list) = capture(|| {
            publish(ev(RunPhase::Started));
            std::thread::spawn(|| publish(ev(RunPhase::Step))).join().unwrap();
            publish(ev(RunPhase::Finished));
        });
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].phase, RunPhase::Finished);
    }

    #[test]
    fn steps_serialize_for_the_window() {
        let v = serde_json::to_value(RunStepView::Click { x_pct: 40.0, y_pct: 60.0 }).unwrap();
        assert_eq!(v, serde_json::json!({"kind": "click", "xPct": 40.0, "yPct": 60.0}));
        let v = serde_json::to_value(RunStepView::KeyDown { key: "W".into() }).unwrap();
        assert_eq!(v, serde_json::json!({"kind": "keyDown", "key": "W"}));
    }

    #[test]
    fn the_hub_has_no_pro_names() {
        let src = include_str!("run_progress.rs");
        let body = &src[..src.find("#[cfg(test)]\nmod run_progress_tests").unwrap()];
        for name in ["execution_overlay", "execution-overlay", "ExecutionOverlay"] {
            assert!(!body.contains(name), "{name}");
        }
    }
}

// Portão de memória antes de abrir um cliente (ideia 34). Ver
// docs/features/multi-launch.md ("Windows sem memória").
//
// Com o Windows quase sem memória (`windows_memory_tight_now`, os mesmos
// limites da reconexão e do monitor de quedas), abrir mais um cliente pode
// travar o PC inteiro. O app **não espera sozinho**: o launch pede à pessoa
// ("Windows is low on memory") e ela escolhe esperar memória livre ou abrir
// assim mesmo. Um lote pergunta uma vez só (a resposta vale para a sequência
// inteira da fila). Sem ninguém para responder (Auto Rejoin, ou a pergunta
// sem resposta), espera um tempo limitado e abre com aviso no log do launch:
// regra nº 1, o launch nunca é recusado por isso.

/// Quanto o launch espera memória livre quando ninguém escolheu "esperar":
/// o Auto Rejoin, e a pergunta que ficou sem resposta. Passado isto, abre com
/// aviso. É o mesmo teto da reconexão (`RECONNECT_MEMORY_WAIT_MAX_MS`).
const LOW_MEMORY_UNATTENDED_WAIT: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// De quanto em quanto tempo a memória é lida de novo durante a espera.
const LOW_MEMORY_POLL: std::time::Duration = std::time::Duration::from_millis(1000);

/// A escolha da pessoa na pergunta de memória baixa.
#[derive(serde::Deserialize, serde::Serialize, Copy, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
enum LowMemoryChoice {
    /// Espera a memória liberar (sem teto: foi a pessoa que pediu).
    Wait,
    /// Abre agora, mesmo assim.
    OpenAnyway,
}

impl LowMemoryChoice {
    fn parse(value: &str) -> Option<Self> {
        match value.trim() {
            "wait" => Some(Self::Wait),
            "openAnyway" => Some(Self::OpenAnyway),
            _ => None,
        }
    }
}

/// O que o portão faz agora, a cada leitura da memória.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LowMemoryStep {
    /// Abre. `warn`: com a memória ainda baixa (escolha da pessoa ou teto).
    Open { warn: bool },
    /// Pergunta (ou continua perguntando) à pessoa.
    Ask,
    /// Espera a memória liberar, mostrando o progresso.
    Wait,
    /// A conta saiu da fila (cancelada, fila parada, Close All Roblox).
    Cancelled,
}

/// A decisão pura do portão. `attended`: há alguém para responder (launch
/// pedido pelo usuário). `choice`: o que a pessoa já respondeu neste lote.
fn low_memory_step(
    tight: bool,
    cancelled: bool,
    choice: Option<LowMemoryChoice>,
    attended: bool,
    waited: std::time::Duration,
) -> LowMemoryStep {
    if cancelled {
        return LowMemoryStep::Cancelled;
    }
    if !tight {
        return LowMemoryStep::Open { warn: false };
    }
    match choice {
        Some(LowMemoryChoice::OpenAnyway) => LowMemoryStep::Open { warn: true },
        Some(LowMemoryChoice::Wait) => LowMemoryStep::Wait,
        // Ninguém escolheu esperar: o teto vale (Auto Rejoin, pergunta sem
        // resposta). Nunca recusa: abre com aviso.
        None if waited >= LOW_MEMORY_UNATTENDED_WAIT => LowMemoryStep::Open { warn: true },
        None if attended => LowMemoryStep::Ask,
        None => LowMemoryStep::Wait,
    }
}

/// O que a tela mostra (`launch-low-memory`; `null` quando nada espera).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LowMemoryView {
    user_id: i64,
    /// `asking`: a pergunta está aberta. `waiting`: a fila espera memória.
    phase: &'static str,
    free_mb: u64,
    total_mb: u64,
    /// Quando a espera começou (ms desde a época), para o "há 1 min".
    since_ms: u64,
    /// `false` no Auto Rejoin: não há pergunta, só o aviso.
    attended: bool,
}

/// Estado compartilhado do portão: a escolha do lote atual e o que está na
/// tela. Um launch por vez passa aqui (a fila é uma sequência só); o Auto
/// Rejoin não grava escolha.
#[derive(Debug, Default)]
struct LowMemoryGate {
    /// A sequência da fila (`LaunchSequenceGuard::generation`) a que a escolha
    /// pertence. Lote novo pergunta de novo.
    generation: Option<u64>,
    choice: Option<LowMemoryChoice>,
    view: Option<LowMemoryView>,
}

impl LowMemoryGate {
    /// A escolha que vale para esta sequência (outra sequência não herda).
    fn choice_for(&self, generation: Option<u64>) -> Option<LowMemoryChoice> {
        match generation {
            Some(g) if self.generation == Some(g) => self.choice,
            _ => None,
        }
    }

    /// Grava a resposta para a sequência que perguntou. Sem pergunta aberta
    /// (`view` em `asking`) ou espera, a resposta é ignorada.
    fn answer(&mut self, choice: LowMemoryChoice) -> bool {
        let Some(view) = &self.view else {
            return false;
        };
        if !view.attended {
            return false;
        }
        self.choice = Some(choice);
        true
    }
}

static LOW_MEMORY_GATE: std::sync::LazyLock<std::sync::Mutex<LowMemoryGate>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(LowMemoryGate::default()));

fn with_low_memory_gate<R>(f: impl FnOnce(&mut LowMemoryGate) -> R) -> R {
    let mut gate = LOW_MEMORY_GATE.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut gate)
}

fn emit_low_memory_view(app: &tauri::AppHandle, view: Option<&LowMemoryView>) {
    let _ = app.emit("launch-low-memory", view);
}

/// O que está na tela agora (a tela monta depois do evento).
#[tauri::command]
fn get_launch_low_memory() -> Option<LowMemoryView> {
    with_low_memory_gate(|gate| gate.view.clone())
}

/// Resposta da pergunta: `wait` ou `openAnyway`. Vale para o lote inteiro.
/// Cancelar não passa por aqui: é o "Stop queue" / o X da conta na fila.
#[tauri::command]
fn answer_launch_low_memory(choice: String) -> bool {
    let Some(choice) = LowMemoryChoice::parse(&choice) else {
        return false;
    };
    with_low_memory_gate(|gate| gate.answer(choice))
}

/// Resultado do portão para quem chamou.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LowMemoryOutcome {
    Open,
    Cancelled,
}

/// Espera a memória do Windows antes de abrir o cliente de `user_id`.
///
/// `generation`: a sequência da fila (pergunta uma vez por lote); `None` no
/// Auto Rejoin, que não pergunta (`attended = false`). `cancelled`: a conta
/// saiu da fila. Lê a memória a cada segundo; quando ela libera, abre na hora,
/// com ou sem a pergunta respondida.
#[cfg(target_os = "windows")]
async fn wait_for_launch_memory(
    app: &tauri::AppHandle,
    user_id: i64,
    generation: Option<u64>,
    attended: bool,
    cancelled: impl Fn() -> bool,
) -> LowMemoryOutcome {
    let Some((free_mb, total_mb)) = windows_memory_tight_now() else {
        return LowMemoryOutcome::Open;
    };
    let started = std::time::Instant::now();
    let since_ms = launch_queue_now_ms();
    let mut figures = (free_mb, total_mb);
    let mut tight = true;
    let mut shown: Option<&'static str> = None;
    emit_launch_log(
        app,
        user_id,
        "warn",
        "memory",
        log_msg!(
            "Windows is low on memory ({{free}} MB free of {{total}} MB)",
            free = free_mb,
            total = total_mb
        ),
    );
    let outcome = loop {
        let choice = with_low_memory_gate(|gate| gate.choice_for(generation));
        let step = low_memory_step(tight, cancelled(), choice, attended, started.elapsed());
        match step {
            LowMemoryStep::Cancelled => break LowMemoryOutcome::Cancelled,
            LowMemoryStep::Open { warn } => {
                if warn {
                    emit_launch_log(
                        app,
                        user_id,
                        "warn",
                        "memory",
                        "Opening with Windows still low on memory: other windows may slow down or close",
                    );
                } else {
                    emit_launch_log(app, user_id, "info", "memory", "Memory freed up: opening the account");
                }
                break LowMemoryOutcome::Open;
            }
            LowMemoryStep::Ask | LowMemoryStep::Wait => {
                let phase = if step == LowMemoryStep::Ask { "asking" } else { "waiting" };
                let view = LowMemoryView {
                    user_id,
                    phase,
                    free_mb: figures.0,
                    total_mb: figures.1,
                    since_ms,
                    attended,
                };
                if shown != Some(phase) && phase == "waiting" {
                    emit_launch_log(app, user_id, "info", "memory", "Waiting for free memory before opening");
                }
                shown = Some(phase);
                let changed = with_low_memory_gate(|gate| {
                    if step == LowMemoryStep::Ask && gate.generation != generation {
                        // Lote novo: a resposta de um lote velho não vale.
                        gate.generation = generation;
                        gate.choice = None;
                    }
                    let changed = gate.view.as_ref() != Some(&view);
                    gate.view = Some(view.clone());
                    changed
                });
                if changed {
                    emit_low_memory_view(app, Some(&view));
                }
            }
        }
        tokio::time::sleep(LOW_MEMORY_POLL).await;
        match windows_memory_tight_now() {
            Some(now) => {
                figures = now;
                tight = true;
            }
            None => tight = false,
        }
    };
    // A tela fecha a pergunta / o aviso de espera.
    let cleared = with_low_memory_gate(|gate| gate.view.take().is_some());
    if cleared {
        emit_low_memory_view(app, None);
    }
    outcome
}

#[cfg(test)]
mod launch_memory_tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn with_enough_memory_the_launch_opens_without_asking() {
        assert_eq!(
            low_memory_step(false, false, None, true, Duration::ZERO),
            LowMemoryStep::Open { warn: false }
        );
    }

    #[test]
    fn a_person_is_asked_instead_of_the_launch_waiting_on_its_own() {
        assert_eq!(low_memory_step(true, false, None, true, Duration::ZERO), LowMemoryStep::Ask);
        assert_eq!(low_memory_step(true, false, None, true, Duration::from_secs(60)), LowMemoryStep::Ask);
    }

    #[test]
    fn open_anyway_opens_with_a_warning() {
        assert_eq!(
            low_memory_step(true, false, Some(LowMemoryChoice::OpenAnyway), true, Duration::ZERO),
            LowMemoryStep::Open { warn: true }
        );
    }

    #[test]
    fn wait_waits_until_memory_frees_with_no_ceiling() {
        let long = LOW_MEMORY_UNATTENDED_WAIT * 10;
        assert_eq!(low_memory_step(true, false, Some(LowMemoryChoice::Wait), true, long), LowMemoryStep::Wait);
        assert_eq!(
            low_memory_step(false, false, Some(LowMemoryChoice::Wait), true, long),
            LowMemoryStep::Open { warn: false }
        );
    }

    #[test]
    fn unattended_launches_wait_a_bounded_time_then_open_with_a_warning() {
        assert_eq!(low_memory_step(true, false, None, false, Duration::ZERO), LowMemoryStep::Wait);
        assert_eq!(
            low_memory_step(true, false, None, false, LOW_MEMORY_UNATTENDED_WAIT),
            LowMemoryStep::Open { warn: true }
        );
    }

    #[test]
    fn an_unanswered_question_never_blocks_the_launch_forever() {
        // Regra nº 1: ninguém respondeu → abre com aviso depois do teto.
        assert_eq!(
            low_memory_step(true, false, None, true, LOW_MEMORY_UNATTENDED_WAIT),
            LowMemoryStep::Open { warn: true }
        );
    }

    #[test]
    fn a_cancelled_account_stops_waiting() {
        assert_eq!(
            low_memory_step(true, true, Some(LowMemoryChoice::Wait), true, Duration::ZERO),
            LowMemoryStep::Cancelled
        );
    }

    #[test]
    fn a_batch_asks_once_and_a_new_batch_asks_again() {
        let mut gate = LowMemoryGate {
            generation: Some(7),
            choice: None,
            view: Some(LowMemoryView {
                user_id: 1,
                phase: "asking",
                free_mb: 500,
                total_mb: 16_000,
                since_ms: 0,
                attended: true,
            }),
        };
        assert!(gate.answer(LowMemoryChoice::Wait));
        assert_eq!(gate.choice_for(Some(7)), Some(LowMemoryChoice::Wait), "the rest of the batch reuses it");
        assert_eq!(gate.choice_for(Some(8)), None, "another batch asks again");
        assert_eq!(gate.choice_for(None), None, "Auto Rejoin never inherits an answer");
    }

    #[test]
    fn an_answer_with_nothing_on_screen_is_ignored() {
        let mut gate = LowMemoryGate::default();
        assert!(!gate.answer(LowMemoryChoice::OpenAnyway));
        assert_eq!(gate.choice, None);
    }

    #[test]
    fn the_choice_codes_match_the_screen() {
        assert_eq!(LowMemoryChoice::parse("wait"), Some(LowMemoryChoice::Wait));
        assert_eq!(LowMemoryChoice::parse("openAnyway"), Some(LowMemoryChoice::OpenAnyway));
        assert_eq!(LowMemoryChoice::parse("cancel"), None);
    }

    /// Os três caminhos que abrem cliente por pedido ou por ciclo passam pelo
    /// portão: o launch avulso, o laço da fila e o Auto Rejoin (sem pergunta).
    #[test]
    fn every_launch_path_goes_through_the_memory_gate() {
        let launch = include_str!("launch.rs");
        let single = launch
            .split("async fn launch_roblox(")
            .nth(1)
            .and_then(|s| s.split("async fn launch_roblox_windows(").next())
            .expect("launch_roblox");
        assert!(single.contains("wait_for_launch_memory("), "single launch");
        let queue = launch
            .split("async fn run_launch_queue_windows(")
            .nth(1)
            .and_then(|s| s.split("async fn launch_multiple(").next())
            .expect("queue loop");
        assert!(queue.contains("wait_for_launch_memory("), "launch queue");
        let botting = include_str!("botting.rs");
        let cycle = botting.split("#[cfg(test)]").next().unwrap();
        assert!(cycle.contains("botting_memory_wait("), "Auto Rejoin");
        assert!(cycle.contains("wait_for_launch_memory(app, user_id, None, false"), "Auto Rejoin never asks");
    }
}

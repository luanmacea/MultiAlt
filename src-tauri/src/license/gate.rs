//! Portão da build PRO: sem passe valendo neste PC, o app abre no modo grátis.
//!
//! **Desenho de 25/11/2026** (camada 1), no lugar da decisão de 14/11 ("sem key
//! valendo, a build PRO não abre, nem as funções grátis"): quem abre a build
//! PRO sem passe valendo — recebeu o exe de alguém, a key acabou, foi
//! bloqueada, o servidor recusou o passe, o passe é de outro PC, a data do PC
//! está errada ou o servidor está fora do ar há mais de 2 dias — nunca vê a
//! tela da key: o app abre como a build grátis ([`GateMode::FreeOnly`]). As
//! funções grátis rodam, e todo comando que só existe na build PRO
//! (`PRO_ONLY_COMMANDS`) é recusado aqui com `PRO_REQUIRED` — além do
//! `require_pro` de cada função PRO, que continua recusando porque a licença
//! não vale. O passe valendo (ativado, renovado) volta o app ao PRO sozinho,
//! sem download. Só a atualização pedida pelo servidor (`update_needed`) ainda
//! tranca ([`GateMode::Locked`], a tela de atualizar).
//!
//! Atrás do interruptor [`AUTO_SWAP_TO_FREE`] (camada 2, só na build PRO), a
//! build também se troca sozinha pela grátis na abertura, em dois estados
//! (`commands/license_expiry.rs`, `start_auto_switch_to_free`).
//!
//! A trava de verdade é esta, no Rust:
//!
//! - [`refusal`] é chamada pelo `ipc_guard::guarded` antes de **todo** comando
//!   do `generate_handler!`. Trancado, fora da lista [`ALLOWED_WHILE_LOCKED`] (o
//!   que a própria tela usa), o comando é recusado com [`LICENSE_REQUIRED`].
//!   Comando novo nasce travado, sem ninguém lembrar dele;
//! - o servidor HTTP local e o Nexus recusam pedidos com o app trancado
//!   (`api/server/middleware.rs`, `nexus/websocket/connection.rs`).
//!
//! O estado é um "trinco" ([`reevaluate`]): abre assim que a licença vale, e
//! só fecha numa checagem (abertura, `license_status`, o laço de renovação) —
//! e nunca no meio de um launch: a fila termina e a próxima checagem tranca.
//! Uma fila que não termina segura o trinco por no máximo 30 minutos
//! ([`LAUNCH_HOLD_MAX_SECS`]); depois disso tranca com a fila andando (ela
//! segue no backend, nada é recusado no launch). Ir para o modo grátis não
//! espera launch: abrir as funções grátis não fecha nada.
//! Nenhum cliente do Roblox é fechado por isso (regra nº 1).
//!
//! Na build grátis nada disto age: [`app_unlocked`] é sempre verdadeiro.

use std::sync::atomic::{AtomicU8, Ordering};

use super::{LicenseVerdict, PRO_BUILD};

/// A build está se preparando na abertura (a troca sozinha em andamento): a
/// tela segura o carregamento com uma frase neutra. Na grátis, nunca liga.
static PREPARING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Liga/desliga o "preparando" da abertura (só a troca sozinha chama).
#[allow(dead_code)]
pub fn set_preparing(on: bool) {
    PREPARING.store(on && PRO_BUILD, Ordering::SeqCst);
}

/// A build está se preparando agora? Na grátis, sempre não.
pub fn preparing() -> bool {
    PRO_BUILD && PREPARING.load(Ordering::SeqCst)
}

/// Erro de todo comando recusado com o app trancado. A tela, ao ver isto,
/// volta para a tela da key.
pub const LICENSE_REQUIRED: &str = "LICENSE_REQUIRED";

/// O comando pode rodar com o app trancado?
pub fn allowed_while_locked(command: &str) -> bool {
    {
        let _ = command;
        true
    }
}

/// Os comandos da tela de desinstalação (`MultiAlt.exe --uninstall`,
/// `uninstall/app.rs`): nunca recusados, em modo nenhum e nas duas edições.
/// Desinstalar não pode depender de key valendo, e aquele app à parte nunca
/// confere a licença (o trinco fica no padrão, trancado). Só são registrados
/// no app da desinstalação, não no principal. Comando novo daquela tela entra
/// aqui (`the_license_gate_never_refuses_the_uninstall_screen`).
pub const UNINSTALL_SCREEN_COMMANDS: &[&str] =
    &["uninstall_overview", "uninstall_run", "uninstall_remove_program", "uninstall_close"];

/// O comando só para algo que já roda (sempre permitido)? Na grátis, nenhum.
fn always_allowed_stop(command: &str) -> bool {
    {
        let _ = command;
        false
    }
}

/// O comando só existe na build PRO? Na grátis, nenhum.
pub fn pro_only_command(command: &str) -> bool {
    {
        let _ = command;
        false
    }
}

/// Como o app está aberto nesta build.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateMode {
    /// Só a tela da key (build PRO sem licença).
    Locked,
    /// Build PRO aberta como a grátis: a licença não pôde ser conferida com o
    /// servidor (passe vencido por falta de rede, nenhuma recusa assinada).
    /// Comandos PRO recusados; o resto roda.
    FreeOnly,
    /// Tudo o que a build tem (licença valendo, ou a build grátis).
    Open,
}

impl GateMode {
    fn to_u8(self) -> u8 {
        match self {
            GateMode::Locked => 0,
            GateMode::FreeOnly => 1,
            GateMode::Open => 2,
        }
    }

    fn from_u8(v: u8) -> Self {
        match v {
            1 => GateMode::FreeOnly,
            2 => GateMode::Open,
            _ => GateMode::Locked,
        }
    }
}

/// Como o app está agora. Começa trancado (0) na build PRO.
static MODE: AtomicU8 = AtomicU8::new(0);

#[cfg(test)]
thread_local! {
    static TEST_GATE: std::cell::Cell<Option<GateMode>> = const { std::cell::Cell::new(None) };
}

/// Nos testes: tranca (`Some(false)`) ou abre (`Some(true)`) o portão desta
/// thread. Sem nada (`None`), os testes rodam com o app aberto, como antes do
/// portão existir.
#[cfg(test)]
pub fn set_test_gate(unlocked: Option<bool>) {
    set_test_gate_mode(unlocked.map(|open| if open { GateMode::Open } else { GateMode::Locked }));
}

/// Nos testes: o modo do portão desta thread (inclusive o modo grátis).
#[cfg(test)]
pub fn set_test_gate_mode(mode: Option<GateMode>) {
    TEST_GATE.with(|c| c.set(mode));
}

/// Como o app está aberto agora. Na build grátis, sempre [`GateMode::Open`].
pub fn mode() -> GateMode {
    if !PRO_BUILD {
        return GateMode::Open;
    }
    #[cfg(test)]
    {
        TEST_GATE.with(|c| c.get()).unwrap_or(GateMode::Open)
    }
    #[cfg(not(test))]
    {
        GateMode::from_u8(MODE.load(Ordering::SeqCst))
    }
}

/// O app está aberto (inteiro ou no modo grátis)? Na build grátis, sempre.
pub fn app_unlocked() -> bool {
    mode() != GateMode::Locked
}

/// A build PRO está aberta no modo grátis (licença não conferida com o servidor)?
pub fn free_mode() -> bool {
    mode() == GateMode::FreeOnly
}

/// Por que recusar este comando agora (`None` = pode rodar). Puro.
///
/// No modo grátis o erro é `PRO_REQUIRED` (o mesmo prefixo do `require_pro`),
/// não `LICENSE_REQUIRED`: a tela não volta para a tela da key.
pub fn refusal(command: &str, mode: GateMode) -> Option<&'static str> {
    if !PRO_BUILD
        || UNINSTALL_SCREEN_COMMANDS.contains(&command)
        || allowed_while_locked(command)
        || always_allowed_stop(command)
    {
        return None;
    }
    match mode {
        GateMode::Open => None,
        GateMode::FreeOnly => pro_only_command(command).then_some(super::PRO_REQUIRED),
        GateMode::Locked => Some(LICENSE_REQUIRED),
    }
}

/// Quanto tempo um launch em andamento segura o app aberto com a licença
/// inativa (auditoria A-05): uma fila que nunca termina seguraria o trinco para
/// sempre. Passado isto, a próxima checagem tranca mesmo com fila. O launch não
/// é recusado nem atrasado: a fila segue no backend; só os comandos da tela e
/// dos servidores locais passam a ser recusados.
pub const LAUNCH_HOLD_MAX_SECS: u64 = 30 * 60;

/// O próximo estado do trinco. Licença valendo abre tudo; sem passe valendo
/// ([`LicenseVerdict::FreeMode`]), o modo grátis (abrir as funções grátis
/// nunca fecha nada, então não espera launch); atualização pedida, tranca —
/// menos com um launch em andamento num app já aberto, por até
/// [`LAUNCH_HOLD_MAX_SECS`] (`held_for_secs` = há quanto tempo o trinco está
/// aberto só por causa do launch): ele termina, e a checagem seguinte tranca.
/// Puro.
pub fn next_mode(was: GateMode, verdict: LicenseVerdict, launch_busy: bool, held_for_secs: u64) -> GateMode {
    match verdict {
        LicenseVerdict::Active => GateMode::Open,
        LicenseVerdict::FreeMode => GateMode::FreeOnly,
        LicenseVerdict::UpdateNeeded => {
            if was != GateMode::Locked && launch_busy && held_for_secs < LAUNCH_HOLD_MAX_SECS {
                was
            } else {
                GateMode::Locked
            }
        }
    }
}

/// Desde quando o trinco está aberto só por causa de um launch (licença
/// inativa). Relógio monotônico: mudar a hora do Windows não estica o prazo.
static HELD_SINCE: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

/// O relógio do prazo: `holding` = esta checagem seguraria o trinco só pelo
/// launch. Começa na primeira dessas checagens e zera quando deixa de ser o
/// caso. Devolve os segundos desde o começo (0 sem segurar).
fn hold_elapsed_secs(since: &mut Option<std::time::Instant>, holding: bool, now: std::time::Instant) -> u64 {
    if !holding {
        *since = None;
        return 0;
    }
    let start = *since.get_or_insert(now);
    now.saturating_duration_since(start).as_secs()
}

/// O veredito da licença. Sem o serviço (não acontece depois do `init`): nada
/// a conferir, modo grátis — nunca o PRO. Puro.
fn verdict_or_free_mode(service: Option<&super::LicenseService>, now: i64) -> LicenseVerdict {
    service.map_or(LicenseVerdict::FreeMode, |s| s.verdict(now))
}

/// Confere a licença e move o trinco. Devolve se o app está aberto (inteiro ou
/// no modo grátis).
pub fn reevaluate(now: i64, launch_busy: bool) -> bool {
    if !PRO_BUILD {
        return true;
    }
    let verdict = verdict_or_free_mode(super::service(), now);
    let active = verdict == LicenseVerdict::Active;
    let was = GateMode::from_u8(MODE.load(Ordering::SeqCst));
    let held_for = {
        let mut since = HELD_SINCE.lock().unwrap_or_else(|p| p.into_inner());
        let holding = verdict == LicenseVerdict::UpdateNeeded && was != GateMode::Locked && launch_busy;
        hold_elapsed_secs(&mut since, holding, std::time::Instant::now())
    };
    let next = next_mode(was, verdict, launch_busy, held_for);
    if next == GateMode::Locked {
        *HELD_SINCE.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
    MODE.store(next.to_u8(), Ordering::SeqCst);
    let _ = active;
    next != GateMode::Locked
}

#[cfg(test)]
mod license_gate_tests {
    use super::*;

    /// Os comandos do `generate_handler!` do lib.rs, pelo nome que a tela usa
    /// (o último pedaço do caminho). `#[cfg]` e comentários ficam de fora.
    fn registered_commands() -> Vec<String> {
        let lib = include_str!("../lib.rs");
        let start = lib.find("tauri::generate_handler![").expect("generate_handler!") + "tauri::generate_handler![".len();
        let end = start + lib[start..].find("]))").expect("end of generate_handler!");
        lib[start..end]
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with("//") && !l.starts_with("#["))
            .map(|l| l.trim_end_matches(',').rsplit("::").next().unwrap_or_default().to_string())
            .collect()
    }

    /// A passagem livre da tela de desinstalação não abre nada no app
    /// principal: nenhum daqueles comandos é registrado no lib.rs.
    #[test]
    fn the_uninstall_screen_commands_are_not_registered_in_the_main_app() {
        let commands = registered_commands();
        for name in UNINSTALL_SCREEN_COMMANDS {
            assert!(!commands.iter().any(|c| c == name), "{name} must stay out of the main app");
        }
    }

    #[test]
    fn the_command_list_is_read_from_lib_rs() {
        let commands = registered_commands();
        assert!(commands.len() > 200, "only {} commands found", commands.len());
        for name in ["license_status", "get_accounts", "launch_roblox", "frontend_painted"] {
            assert!(commands.iter().any(|c| c == name), "{name} missing");
        }
        assert!(commands.iter().all(|c| c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_')), "{commands:?}");
    }

    /// O `PRO_REQUIRED` do portão é o mesmo prefixo do `require_pro`: a tela
    /// trata como "função PRO travada", não como "volte para a tela da key".
    #[test]
    fn the_free_mode_refusal_is_not_the_key_screen_error() {
        assert!(super::super::PRO_REQUIRED.starts_with("PRO_REQUIRED"));
        assert_ne!(super::super::PRO_REQUIRED, LICENSE_REQUIRED);
    }

    /// O `invoke_handler` do app consulta o portão antes de rodar o comando.
    #[test]
    fn the_app_invoke_handler_asks_the_gate_first() {
        let guard = include_str!("../ipc_guard.rs");
        let handler = &guard[guard.find("pub fn guarded").expect("guarded")..];
        let gate = handler.find("license::gate::refusal(").expect("guarded must call license::gate::refusal");
        let inner = handler.find("inner(invoke)").expect("inner call");
        assert!(gate < inner, "the gate must run before the command");
    }

    /// O servidor HTTP local e o Nexus mandam no app sem passar pelo
    /// `invoke_handler`: os dois perguntam ao portão.
    #[test]
    fn the_local_servers_ask_the_gate_too() {
        let middleware = include_str!("../api/server/gate.rs");
        assert!(middleware.contains("crate::license::gate::app_unlocked()"), "web server");
        let connection = include_str!("../nexus/websocket/connection.rs");
        assert!(connection.contains("crate::license::gate::app_unlocked()"), "Nexus handshake");
        let server = include_str!("../nexus/websocket/server_impl.rs");
        assert!(server.contains("crate::license::gate::app_unlocked()"), "Nexus messages");
    }

    #[test]
    fn the_latch_opens_with_a_license_and_closes_only_outside_a_launch() {
        use GateMode::{Locked, Open};
        use LicenseVerdict::{Active, UpdateNeeded};
        // Abre assim que a licença vale.
        assert_eq!(next_mode(Locked, Active, false, 0), Open);
        assert_eq!(next_mode(Locked, Active, true, 0), Open);
        // Atualização pedida, tranca...
        assert_eq!(next_mode(Open, UpdateNeeded, false, 0), Locked);
        assert_eq!(next_mode(Locked, UpdateNeeded, false, 0), Locked);
        // ...menos no meio de um launch: termina, e a próxima checagem tranca.
        assert_eq!(next_mode(Open, UpdateNeeded, true, 0), Open);
        // Trancado continua trancado, com launch ou sem (um launch não abre o app).
        assert_eq!(next_mode(Locked, UpdateNeeded, true, 0), Locked);
    }

    /// Sem passe valendo (servidor fora do ar, sem key, key acabada...), a build
    /// PRO abre no modo grátis, de qualquer estado e sem esperar launch, e volta
    /// ao PRO sozinha quando o passe valendo chega. Nunca abre o PRO sem passe
    /// valendo. Só a atualização pedida tranca.
    #[test]
    fn without_a_valid_pass_the_app_opens_in_free_mode_never_pro() {
        use GateMode::{FreeOnly, Locked, Open};
        use LicenseVerdict::{Active, FreeMode, UpdateNeeded};
        for was in [Locked, FreeOnly, Open] {
            for busy in [false, true] {
                assert_eq!(next_mode(was, FreeMode, busy, 0), FreeOnly, "{was:?} busy={busy}");
                assert_eq!(next_mode(was, FreeMode, busy, u64::MAX), FreeOnly, "{was:?} busy={busy}");
            }
        }
        // O passe novo volta ao PRO; a atualização pedida tranca.
        assert_eq!(next_mode(FreeOnly, Active, false, 0), Open);
        assert_eq!(next_mode(FreeOnly, UpdateNeeded, false, 0), Locked);
        // Atualização pedida no meio de um launch no modo grátis: segura o modo grátis, não abre o PRO.
        assert_eq!(next_mode(FreeOnly, UpdateNeeded, true, 0), FreeOnly);
    }

    /// Auditoria de 19/11/2026, A-05: uma fila de launch que nunca termina
    /// segurava o trinco aberto para sempre com a licença inativa. Passados 30
    /// minutos segurando só pelo launch, tranca mesmo com fila.
    #[test]
    fn a_launch_holds_the_latch_open_for_at_most_thirty_minutes() {
        use GateMode::{Locked, Open};
        use LicenseVerdict::{Active, UpdateNeeded};
        assert_eq!(LAUNCH_HOLD_MAX_SECS, 30 * 60);
        assert_eq!(next_mode(Open, UpdateNeeded, true, LAUNCH_HOLD_MAX_SECS - 1), Open);
        assert_eq!(next_mode(Open, UpdateNeeded, true, LAUNCH_HOLD_MAX_SECS), Locked);
        assert_eq!(next_mode(Open, UpdateNeeded, true, u64::MAX), Locked);
        // Com a licença valendo o prazo não conta.
        assert_eq!(next_mode(Open, Active, true, u64::MAX), Open);
    }

    /// O relógio do prazo: começa na primeira checagem que segura o trinco só
    /// pelo launch, conta com relógio monotônico (mudar a hora do Windows não
    /// o zera) e zera quando o launch termina ou a licença volta.
    #[test]
    fn the_hold_clock_starts_on_the_first_held_check_and_resets_after() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let mut since = None;
        assert_eq!(hold_elapsed_secs(&mut since, true, t0), 0);
        assert_eq!(since, Some(t0));
        assert_eq!(hold_elapsed_secs(&mut since, true, t0 + Duration::from_secs(600)), 600);
        assert_eq!(since, Some(t0), "a later check keeps the first start");
        assert_eq!(hold_elapsed_secs(&mut since, true, t0 + Duration::from_secs(1800)), 1800);
        // A fila terminou (ou a licença voltou): o relógio zera.
        assert_eq!(hold_elapsed_secs(&mut since, false, t0 + Duration::from_secs(1900)), 0);
        assert_eq!(since, None);
        assert_eq!(hold_elapsed_secs(&mut since, true, t0 + Duration::from_secs(2000)), 0);
        assert_eq!(since, Some(t0 + Duration::from_secs(2000)));
    }

    /// O `reevaluate` usa o prazo de verdade (e o relógio monotônico).
    #[test]
    fn reevaluate_applies_the_hold_deadline() {
        let source = include_str!("gate.rs");
        let body = &source[source.find("pub fn reevaluate").expect("reevaluate")..];
        let body = &body[..body.find("\n}\n").expect("end of reevaluate")];
        assert!(body.contains("hold_elapsed_secs("), "{body}");
        assert!(body.contains("Instant::now()"), "{body}");
    }

    /// Fiscalização rodada 6, G7: sem o serviço de licença (antes do `init`, ou
    /// se ele nunca subir), a conferência põe o app no modo grátis — nunca no
    /// PRO inteiro, nunca trancado —, de qualquer estado e com launch ou sem.
    #[test]
    fn reevaluate_without_the_license_service_opens_free_mode_never_pro() {
        assert_eq!(verdict_or_free_mode(None, 0), LicenseVerdict::FreeMode);
        assert_eq!(verdict_or_free_mode(None, i64::MAX), LicenseVerdict::FreeMode);
        for was in [GateMode::Locked, GateMode::FreeOnly, GateMode::Open] {
            for busy in [false, true] {
                let next = next_mode(was, verdict_or_free_mode(None, 0), busy, 0);
                assert_eq!(next, GateMode::FreeOnly, "{was:?} busy={busy}");
            }
        }
        // E o `reevaluate` de verdade usa este veredito com o serviço global.
        let source = include_str!("gate.rs");
        let body = &source[source.find("pub fn reevaluate").expect("reevaluate")..];
        let body = &body[..body.find("\n}\n").expect("end of reevaluate")];
        assert!(body.contains("verdict_or_free_mode(super::service(), now)"), "{body}");
        assert!(!body.contains("map_or("), "the no-service answer lives in verdict_or_free_mode: {body}");
    }

    /// Desenho de 25/11/2026: depois da troca, a grátis acha o `license.dat` que
    /// ficou e nunca sobe para o PRO sozinha. Nenhum código do Rust chama o
    /// "Update to PRO" por conta própria: só a tela, por clique
    /// (src/pro/noAutoUpgrade.test.ts confere o lado da tela).
    #[test]
    fn nothing_in_the_backend_upgrades_to_pro_by_itself() {
        let updater = include_str!("../commands/updater.rs");
        let code = &updater[..updater.find("#[cfg(test)]").expect("tests")];
        let name = ["license_upgrade", "_to_pro("].concat();
        assert_eq!(code.matches(&name).count(), 1, "only the command definition");
        assert!(code.contains(&["async fn ", &name].concat()));
        let lib = include_str!("../lib.rs");
        let setup = &lib[lib.find(".setup(|app|").expect("setup")..];
        assert!(!setup[..setup.find("generate_handler!").unwrap_or(setup.len())].contains(&name));
    }

    /// Build grátis: nada muda — nenhum comando é recusado, nem trancado.
    #[test]
    fn the_free_build_never_refuses_a_command() {
        for name in registered_commands() {
            for mode in [GateMode::Locked, GateMode::FreeOnly, GateMode::Open] {
                assert_eq!(refusal(&name, mode), None, "{name}");
            }
        }
        set_test_gate(Some(false));
        assert!(app_unlocked(), "the free build has no gate");
        assert!(!free_mode(), "the free build is never in the PRO build's free mode");
        set_test_gate(None);
        assert!(reevaluate(0, false));
        assert!(!pro_only_command("license_feature_data"));
    }
}

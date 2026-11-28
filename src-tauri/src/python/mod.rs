// Automação do Roblox Player em Python (docs/features/python-automation.md).
//
// O Rust guarda o Python portátil, a pasta de trabalho e as *primitivas* (foco,
// tecla, clique, captura), e é nelas que moram as travas de segurança. Quem
// decide *como* trocar de janela e chamar o `main` do usuário é Python, nos
// blocos padrão editáveis. Os comandos da tela ficam em `commands`, sempre
// registrados; sem a feature `python-scripts` eles só dizem que a build não
// tem a funcionalidade.

pub mod commands;
pub mod errors;
pub mod types;

/// Para todas as execuções Python (o chacoalhar do mouse, `Afk.ShakeToStop`).
/// Devolve quantas receberam o parar.
pub fn emergency_stop() -> usize {
    0
}

/// O app está fechando (`RunEvent::ExitRequested`/`Exit`): para todas as
/// execuções, espera até 1 s elas saírem e solta o lease e as teclas que
/// sobraram. Uma vez só. Não fecha cliente do Roblox.
pub fn shutdown_on_exit() {
}

/// Quantas execuções Python estão vivas (rodando ou esperando o intervalo).
pub fn runs_active() -> usize {
    0
}



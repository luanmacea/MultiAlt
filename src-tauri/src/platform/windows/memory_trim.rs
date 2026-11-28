// Teto de memória (commands/memory_ceiling.rs): o único ponto que pede ao
// Windows para tirar da RAM as páginas que um cliente não está usando agora.
// Elas vão para o arquivo de paginação e voltam quando o cliente precisar —
// nada é fechado nem perdido.
//
// Só existe com a feature `memory-trim` (nas duas edições, via `standard`): é uma API nativa
// nova no binário (`K32EmptyWorkingSet`, do kernel32 — a mesma família do
// `K32GetProcessMemoryInfo` que o Watcher já usa). Sem a feature, a função
// devolve `false` e o teto fica desligado.

// Na build grátis ninguém chama (quem liberava memória no fundo era a
// otimização que segue o foco, que é PRO; auditoria de 19/11/2026, A-06).
#[cfg_attr(not(test), allow(dead_code))]
pub fn trim_working_set(_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod win_memory_trim_tests {
    use super::*;

    /// PID 0 (o processo ocioso do sistema) nunca é tocado.
    #[test]
    fn pid_zero_is_never_trimmed() {
        assert!(!trim_working_set(0));
    }

}

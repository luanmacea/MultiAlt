// Build grátis: o controle de CPU por cliente é função PRO
// (`ProFeature::CpuControl`) e o código dele (prioridade por peso, teto em
// núcleos, o Job de cada cliente) não está aqui. Sobram só os ganchos que o
// monitor de quedas, o launch, o laço do foco e o `get_running_instances` já
// chamam, com a mesma assinatura, e que não fazem nada. `include!`-ado por
// lib.rs só sem a feature `pro`. Os campos e a chave do INI gravados pela PRO
// ficam como estão (a grátis nem os lê).

/// Sem controle, nenhum cliente tem estado de CPU na tela.
pub(crate) fn client_cpu_of(_user_id: i64) -> Option<ClientCpuView> {
    None
}

/// Sem controle, o Job de todo cliente é do perfil do launch, como antes.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn cpu_control_owns_job(_pid: u32) -> bool {
    false
}

/// A passada do controle no laço do monitor de quedas: nada a fazer.
#[cfg(target_os = "windows")]
pub(crate) async fn cpu_control_tick(_app: &tauri::AppHandle) {}

/// Ao fechar o app: nada foi mexido.
#[cfg(target_os = "windows")]
pub(crate) fn release_cpu_control_on_exit(_app: &tauri::AppHandle) {}

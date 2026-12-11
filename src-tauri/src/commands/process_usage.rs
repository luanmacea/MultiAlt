// Medidor de processos (lote RAM+, onda 0; docs/features/performance.md,
// "Medidor de processos"). Só leitura: por cliente rastreado, o CPU % (a
// diferença do tempo de CPU entre duas leituras, dividida pelas threads
// lógicas, como no Gerenciador de Tarefas), a memória do Gerenciador e há
// quanto tempo o processo abriu; do PC inteiro, CPU % e RAM usada/total.
//
// As leituras do Windows são as que o app já tinha (platform/windows/
// usage_probe.rs e `system_memory_detail` em windowing.rs): nenhuma API nativa
// nova. Não existe thread própria: a amostra é tirada quando a tela pede a
// lista de clientes (`get_running_instances`, a cada ~2,5 s) ou os números do
// PC (`get_system_usage`). A leitura do Windows acontece fora da trava; a
// trava só guarda a amostra anterior. Grátis nas duas builds.

/// Uso de um cliente aberto (campo `usage` de `RunningInstance`).
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessUsage {
    /// CPU do processo em % do PC inteiro (0–100, uma casa). `None` na
    /// primeira leitura do PID: ainda não há intervalo para medir.
    pub cpu_percent: Option<f64>,
    /// Memória em MB: o número da coluna "Memória" do Gerenciador de Tarefas
    /// (working set privado; cai para o working set inteiro no Windows antigo).
    pub ram_mb: u64,
    /// Segundos desde que o processo abriu.
    pub uptime_secs: u64,
}

/// O PC inteiro (`get_system_usage`).
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SystemUsage {
    /// CPU do PC em % (0–100, uma casa). `None` na primeira leitura.
    pub cpu_percent: Option<f64>,
    /// RAM física em uso, em MB (total − livre).
    pub ram_used_mb: Option<u64>,
    /// RAM física total, em MB.
    pub ram_total_mb: Option<u64>,
}

/// Duas leituras mais próximas que isto não medem: o intervalo curto dá um
/// número que pula. Vale a última medida (vários lugares da tela pedem a
/// lista quase juntos).
const PROCESS_USAGE_MIN_INTERVAL_MS: i64 = 1_000;

/// Arredonda para uma casa e prende em 0–100.
fn usage_percent_clamped(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    (value.clamp(0.0, 100.0) * 10.0).round() / 10.0
}

/// CPU % de um processo entre duas leituras do tempo de CPU (100 ns),
/// separadas por `wall_ms`, normalizada pelas threads lógicas. `None` sem
/// intervalo válido (relógio voltou, contador menor que o anterior). Puro.
pub fn process_cpu_percent(prev_100ns: u64, now_100ns: u64, wall_ms: i64, logical_threads: u32) -> Option<f64> {
    let threads = usage_cpu_threads(prev_100ns, now_100ns, wall_ms)?;
    Some(usage_percent_clamped(threads / logical_threads.max(1) as f64 * 100.0))
}

/// CPU % do PC entre duas leituras `(ocioso, ocupado)` do `GetSystemTimes`
/// (já somadas em todas as threads lógicas: não precisa dividir). `None` se
/// nada passou ou um contador voltou. Puro.
pub fn system_cpu_percent(prev: (u64, u64), now: (u64, u64)) -> Option<f64> {
    let idle = now.0.checked_sub(prev.0)?;
    let busy = now.1.checked_sub(prev.1)?;
    let total = idle + busy;
    if total == 0 {
        return None;
    }
    Some(usage_percent_clamped(busy as f64 / total as f64 * 100.0))
}

/// Segundos desde a abertura (ms Unix). Abertura no futuro (relógio
/// mexido) = 0. Puro.
pub fn process_uptime_secs(created_ms: i64, now_ms: i64) -> u64 {
    (now_ms.saturating_sub(created_ms).max(0) / 1000) as u64
}

/// RAM física em uso a partir de `(livre, total)`. Puro.
pub fn system_ram_used_mb(free_mb: u64, total_mb: u64) -> u64 {
    total_mb.saturating_sub(free_mb)
}

/// Uma leitura crua do Windows: tempo de CPU (100 ns), abertura (ms Unix) e
/// memória (MB).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProcessReading {
    pub cpu_100ns: u64,
    pub created_ms: i64,
    pub ram_mb: u64,
}

#[derive(Clone, Copy, Debug)]
struct PidSample {
    created_ms: i64,
    at_ms: i64,
    cpu_100ns: u64,
    last_percent: Option<f64>,
}

/// A amostra anterior de cada PID e do PC. Sem relógio nem Windows dentro:
/// quem chama passa as leituras e a hora (testável).
#[derive(Default, Debug)]
pub struct UsageSampler {
    pids: std::collections::HashMap<u32, PidSample>,
    system: Option<(i64, (u64, u64), Option<f64>)>,
}

impl UsageSampler {
    /// O uso de um PID a partir da leitura de agora. Sem leitura (processo
    /// fechou, acesso recusado) = `None` e a amostra sai. PID reaproveitado
    /// (outra hora de abertura) recomeça do zero.
    pub fn sample(&mut self, pid: u32, reading: Option<ProcessReading>, now_ms: i64, logical_threads: u32) -> Option<ProcessUsage> {
        let Some(reading) = reading else {
            self.pids.remove(&pid);
            return None;
        };
        let previous = self.pids.get(&pid).copied().filter(|p| p.created_ms == reading.created_ms);
        let cpu_percent = match previous {
            Some(prev) if now_ms - prev.at_ms < PROCESS_USAGE_MIN_INTERVAL_MS => {
                // Perto demais da última: devolve a medida dela e não troca a amostra.
                prev.last_percent
            }
            Some(prev) => {
                let percent = process_cpu_percent(prev.cpu_100ns, reading.cpu_100ns, now_ms - prev.at_ms, logical_threads);
                self.pids.insert(
                    pid,
                    PidSample { created_ms: reading.created_ms, at_ms: now_ms, cpu_100ns: reading.cpu_100ns, last_percent: percent },
                );
                percent
            }
            None => {
                self.pids.insert(
                    pid,
                    PidSample { created_ms: reading.created_ms, at_ms: now_ms, cpu_100ns: reading.cpu_100ns, last_percent: None },
                );
                None
            }
        };
        Some(ProcessUsage {
            cpu_percent,
            ram_mb: reading.ram_mb,
            uptime_secs: process_uptime_secs(reading.created_ms, now_ms),
        })
    }

    /// Esquece os PIDs que não estão mais na lista de clientes.
    pub fn retain(&mut self, alive: &std::collections::HashSet<u32>) {
        self.pids.retain(|pid, _| alive.contains(pid));
    }

    /// CPU % do PC a partir de `(ocioso, ocupado)` de agora; a mesma regra do
    /// intervalo mínimo dos PIDs.
    pub fn sample_system(&mut self, times: Option<(u64, u64)>, now_ms: i64) -> Option<f64> {
        let times = times?;
        match self.system {
            Some((at, _, last)) if now_ms - at < PROCESS_USAGE_MIN_INTERVAL_MS => last,
            Some((_, prev, _)) => {
                let percent = system_cpu_percent(prev, times);
                self.system = Some((now_ms, times, percent));
                percent
            }
            None => {
                self.system = Some((now_ms, times, None));
                None
            }
        }
    }
}

#[cfg(target_os = "windows")]
static PROCESS_USAGE_SAMPLER: LazyLock<Mutex<UsageSampler>> = LazyLock::new(|| Mutex::new(UsageSampler::default()));

/// O divisor do CPU % de um processo: as threads lógicas do PC inteiro (o
/// número do Windows, todos os grupos de processadores). A conta pela
/// `available_parallelism` só entra quando o Windows não respondeu: ela segue a
/// afinidade do MultiAlt, e um app preso a 2 núcleos mostraria cada cliente com
/// o CPU multiplicado. Nunca 0. Puro.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn usage_cpu_divisor(system_logical: Option<u32>, affinity_parallelism: Option<u32>) -> u32 {
    system_logical
        .filter(|n| *n > 0)
        .or(affinity_parallelism.filter(|n| *n > 0))
        .unwrap_or(1)
}

#[cfg(target_os = "windows")]
fn usage_logical_threads() -> u32 {
    usage_cpu_divisor(
        platform::windows::logical_processor_count(),
        std::thread::available_parallelism().ok().map(|n| n.get() as u32),
    )
}

/// O uso de cada PID da lista (os que fecharam ficam de fora). Lê o Windows
/// fora da trava; trava ocupada por um erro antigo = sem números, nunca pânico.
#[cfg(target_os = "windows")]
fn process_usages(pids: &[u32]) -> std::collections::HashMap<u32, ProcessUsage> {
    let readings: Vec<(u32, Option<ProcessReading>)> = pids
        .iter()
        .map(|&pid| {
            let reading = platform::windows::process_cpu_time(pid).and_then(|(cpu_100ns, created_ms)| {
                platform::windows::process_memory_detail_mb(pid).map(|(ram_mb, _)| ProcessReading { cpu_100ns, created_ms, ram_mb })
            });
            (pid, reading)
        })
        .collect();
    let now = now_ms();
    let threads = usage_logical_threads();
    let Ok(mut sampler) = PROCESS_USAGE_SAMPLER.lock() else {
        return std::collections::HashMap::new();
    };
    let alive: std::collections::HashSet<u32> = pids.iter().copied().collect();
    sampler.retain(&alive);
    readings
        .into_iter()
        .filter_map(|(pid, reading)| sampler.sample(pid, reading, now, threads).map(|u| (pid, u)))
        .collect()
}

/// CPU e RAM do PC inteiro. `None` fora do Windows ou se nada deu para ler.
#[tauri::command]
fn get_system_usage() -> Result<Option<SystemUsage>, String> {
    #[cfg(target_os = "windows")]
    {
        let times = platform::windows::system_cpu_times();
        let memory = platform::windows::system_memory_detail().map(|(physical, _)| physical);
        let now = now_ms();
        let cpu_percent = PROCESS_USAGE_SAMPLER.lock().ok().and_then(|mut s| s.sample_system(times, now));
        if times.is_none() && memory.is_none() {
            return Ok(None);
        }
        Ok(Some(SystemUsage {
            cpu_percent,
            ram_used_mb: memory.map(|(free, total)| system_ram_used_mb(free, total)),
            ram_total_mb: memory.map(|(_, total)| total),
        }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(None)
    }
}

#[cfg(test)]
mod process_usage_tests {
    use super::*;

    fn reading(cpu_100ns: u64, created_ms: i64, ram_mb: u64) -> Option<ProcessReading> {
        Some(ProcessReading { cpu_100ns, created_ms, ram_mb })
    }

    #[test]
    fn cpu_percent_is_the_delta_over_wall_time_and_logical_threads() {
        // 1 s de CPU em 1 s de relógio num PC de 8 threads = 12,5 %.
        assert_eq!(process_cpu_percent(0, 10_000_000, 1_000, 8), Some(12.5));
        // Meio segundo de CPU em 2 s, 4 threads = 6,25 % → 6,3.
        assert_eq!(process_cpu_percent(5_000_000, 10_000_000, 2_000, 4), Some(6.3));
        // Mais que o PC inteiro (contador adiantado) prende em 100.
        assert_eq!(process_cpu_percent(0, 100_000_000, 1_000, 2), Some(100.0));
        // Zero threads não divide por zero.
        assert_eq!(process_cpu_percent(0, 10_000_000, 1_000, 0), Some(100.0));
    }

    #[test]
    fn the_divisor_is_the_whole_pc_not_the_app_affinity() {
        // PC de 16 threads, MultiAlt preso a 2 núcleos: vale o do PC.
        assert_eq!(usage_cpu_divisor(Some(16), Some(2)), 16);
        // O Windows não respondeu: a conta da afinidade é o que sobra.
        assert_eq!(usage_cpu_divisor(None, Some(8)), 8);
        assert_eq!(usage_cpu_divisor(Some(0), Some(8)), 8);
        // Nada respondeu: 1, nunca divisão por zero.
        assert_eq!(usage_cpu_divisor(None, None), 1);
        assert_eq!(usage_cpu_divisor(Some(0), Some(0)), 1);
        // 1 s de CPU em 1 s num PC de 16 threads com o app preso a 2: 6,3 %, não 50 %.
        assert_eq!(process_cpu_percent(0, 10_000_000, 1_000, usage_cpu_divisor(Some(16), Some(2))), Some(6.3));
    }

    #[test]
    fn cpu_percent_needs_a_valid_interval() {
        assert_eq!(process_cpu_percent(0, 10, 0, 8), None);
        assert_eq!(process_cpu_percent(0, 10, -5, 8), None);
        assert_eq!(process_cpu_percent(20, 10, 1_000, 8), None);
    }

    #[test]
    fn system_cpu_percent_is_busy_over_busy_plus_idle() {
        assert_eq!(system_cpu_percent((100, 100), (400, 200)), Some(25.0));
        assert_eq!(system_cpu_percent((0, 0), (0, 0)), None);
        assert_eq!(system_cpu_percent((10, 10), (5, 20)), None, "a counter going back is no reading");
    }

    #[test]
    fn uptime_and_ram_used_never_go_negative() {
        assert_eq!(process_uptime_secs(1_000, 61_999), 60);
        assert_eq!(process_uptime_secs(5_000, 1_000), 0);
        assert_eq!(system_ram_used_mb(4_000, 16_000), 12_000);
        assert_eq!(system_ram_used_mb(20_000, 16_000), 0);
    }

    #[test]
    fn the_first_sample_has_ram_and_uptime_and_the_second_has_cpu() {
        let mut s = UsageSampler::default();
        let first = s.sample(42, reading(0, 0, 900), 10_000, 8).unwrap();
        assert_eq!(first, ProcessUsage { cpu_percent: None, ram_mb: 900, uptime_secs: 10 });
        let second = s.sample(42, reading(20_000_000, 0, 950), 12_000, 8).unwrap();
        assert_eq!(second.cpu_percent, Some(12.5));
        assert_eq!(second.ram_mb, 950);
        assert_eq!(second.uptime_secs, 12);
    }

    #[test]
    fn a_reading_too_close_reuses_the_last_figure_without_moving_the_sample() {
        let mut s = UsageSampler::default();
        s.sample(1, reading(0, 0, 1), 0, 1);
        assert_eq!(s.sample(1, reading(5_000_000, 0, 1), 1_000, 1).unwrap().cpu_percent, Some(50.0));
        // 200 ms depois: a mesma medida, sem recalcular num intervalo curto.
        assert_eq!(s.sample(1, reading(7_000_000, 0, 1), 1_200, 1).unwrap().cpu_percent, Some(50.0));
        // A próxima mede desde a amostra de 1 000 ms, não desde a de 1 200.
        assert_eq!(s.sample(1, reading(10_000_000, 0, 1), 2_000, 1).unwrap().cpu_percent, Some(50.0));
    }

    #[test]
    fn a_closed_process_gives_none_and_forgets_its_sample() {
        let mut s = UsageSampler::default();
        s.sample(7, reading(0, 0, 1), 0, 1);
        assert_eq!(s.sample(7, None, 2_000, 1), None);
        assert_eq!(s.sample(7, reading(10_000_000, 0, 1), 4_000, 1).unwrap().cpu_percent, None);
    }

    #[test]
    fn a_reused_pid_starts_over() {
        let mut s = UsageSampler::default();
        s.sample(9, reading(50_000_000, 0, 1), 0, 1);
        let reused = s.sample(9, reading(1_000, 3_000, 1), 4_000, 1).unwrap();
        assert_eq!(reused.cpu_percent, None, "another process with the same PID");
        assert_eq!(reused.uptime_secs, 1);
    }

    #[test]
    fn pids_off_the_list_are_forgotten() {
        let mut s = UsageSampler::default();
        s.sample(1, reading(0, 0, 1), 0, 1);
        s.sample(2, reading(0, 0, 1), 0, 1);
        s.retain(&[2].into_iter().collect());
        assert_eq!(s.sample(1, reading(10_000_000, 0, 1), 2_000, 1).unwrap().cpu_percent, None);
        assert_eq!(s.sample(2, reading(10_000_000, 0, 1), 2_000, 1).unwrap().cpu_percent, Some(50.0));
    }

    #[test]
    fn the_system_sample_follows_the_same_rules() {
        let mut s = UsageSampler::default();
        assert_eq!(s.sample_system(None, 0), None);
        assert_eq!(s.sample_system(Some((100, 100)), 0), None);
        assert_eq!(s.sample_system(Some((400, 200)), 2_000), Some(25.0));
        assert_eq!(s.sample_system(Some((900, 900)), 2_500), Some(25.0));
    }

    #[test]
    fn usage_serializes_in_camel_case() {
        let json = serde_json::to_value(ProcessUsage { cpu_percent: Some(1.5), ram_mb: 2, uptime_secs: 3 }).unwrap();
        assert_eq!(json, serde_json::json!({ "cpuPercent": 1.5, "ramMb": 2, "uptimeSecs": 3 }));
        let json = serde_json::to_value(SystemUsage { cpu_percent: None, ram_used_mb: Some(4), ram_total_mb: Some(8) }).unwrap();
        assert_eq!(json, serde_json::json!({ "cpuPercent": null, "ramUsedMb": 4, "ramTotalMb": 8 }));
    }

    #[test]
    fn the_meter_only_reads_and_is_free() {
        let source = include_str!("process_usage.rs");
        let code = &source[..source.find("#[cfg(test)]\nmod process_usage_tests").unwrap()];
        for forbidden in ["PROCESS_SET", "PROCESS_VM_WRITE", "TerminateProcess", "WriteProcessMemory", "require_pro", "std::thread::spawn", "sleep("] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}

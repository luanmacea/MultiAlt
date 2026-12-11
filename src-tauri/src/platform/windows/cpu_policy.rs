// Controle de CPU por cliente, a parte do Windows que não é o Job (o teto e o
// peso moram em optimization.rs, `set_client_job_cpu_rate`): modo de
// eficiência (EcoQoS) e núcleos (afinidade), mais a leitura dos tipos de núcleo
// do processador (P-cores e E-cores). Quem decide quando chamar é
// commands/cpu_control.rs. Ver docs/features/performance.md ("Controle de CPU").
//
// Regras:
// - Nada aqui fecha, suspende ou espera um cliente. Cada função abre um handle
//   curto no processo, faz uma troca e fecha.
// - EcoQoS só com `PROCESS_POWER_THROTTLING_EXECUTION_SPEED`. O "ignorar o
//   timer" (`IGNORE_TIMER_RESOLUTION`) não entra: foi parte do atraso que fazia a
//   conta teleportar no teste de 11/10/2026. Desligar devolve a máscara que o
//   launch deu (0 = a decisão volta ao Windows).
// - Núcleos: só no grupo 0 de processadores. PC com mais de um grupo (mais de
//   64 threads) não ganha afinidade (`CoreTopology::single_group` falso) — a
//   máscara de afinidade do processo só vale dentro de um grupo.
// - Nunca uma máscara vazia: o pedido é cortado pelos núcleos que existem, e um
//   resultado vazio é recusado.
//
// Escrito do zero sobre o `windows-sys` (nenhum trecho copiado da referência, que só
// serviu de referência de quais controles existem).

use windows_sys::Win32::System::SystemInformation::{GetLogicalProcessorInformationEx, RelationProcessorCore};
use windows_sys::Win32::System::Threading::{GetProcessAffinityMask, SetProcessAffinityMask};

/// Um núcleo físico lido do Windows: a classe de eficiência dele e as threads
/// lógicas (grupo e máscara dentro do grupo).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CoreRecord {
    /// Maior = mais desempenho e menos eficiência (documentação do
    /// `PROCESSOR_RELATIONSHIP`). Num PC sem núcleos híbridos todos têm a mesma.
    pub class: u8,
    pub group: u16,
    pub mask: u64,
}

/// Os tipos de núcleo do PC, no grupo 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CoreTopology {
    /// Threads lógicas dos núcleos de maior classe (P-cores).
    pub performance_mask: u64,
    /// Threads lógicas dos núcleos de menor classe (E-cores).
    pub efficiency_mask: u64,
    /// Há pelo menos duas classes de núcleo (processador híbrido).
    pub hybrid: bool,
    /// Todos os processadores estão no grupo 0 (a afinidade só vale assim).
    pub single_group: bool,
}

impl CoreTopology {
    /// Dá para separar P-cores de E-cores aqui.
    pub fn can_split(&self) -> bool {
        self.hybrid && self.single_group && self.performance_mask != 0 && self.efficiency_mask != 0
    }
}

/// Lê os registros `RelationProcessorCore` de um buffer do
/// `GetLogicalProcessorInformationEx`. Cada registro começa com
/// `Relationship: u32` e `Size: u32` (o tamanho do registro inteiro); o
/// `PROCESSOR_RELATIONSHIP` vem em seguida: `Flags: u8` (+8),
/// `EfficiencyClass: u8` (+9), 20 bytes reservados, `GroupCount: u16` (+30) e
/// os `GROUP_AFFINITY` a partir de +32, 16 bytes cada (`Mask` de 64 bits,
/// `Group: u16`). Registro truncado ou de tamanho impossível encerra a leitura
/// (nunca lê fora do buffer).
pub(crate) fn parse_processor_cores(buffer: &[u8]) -> Vec<CoreRecord> {
    const HEADER: usize = 8;
    const GROUP_COUNT_AT: usize = 30;
    const GROUPS_AT: usize = 32;
    const GROUP_SIZE: usize = 16;
    let u16_at = |b: &[u8], at: usize| b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]]));
    let u32_at = |b: &[u8], at: usize| b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]));
    let u64_at = |b: &[u8], at: usize| {
        b.get(at..at + 8).map(|s| {
            let mut bytes = [0u8; 8];
            bytes.copy_from_slice(s);
            u64::from_le_bytes(bytes)
        })
    };
    let mut out = Vec::new();
    let mut offset = 0usize;
    while offset + HEADER <= buffer.len() {
        let (Some(relationship), Some(size)) = (u32_at(buffer, offset), u32_at(buffer, offset + 4)) else {
            break;
        };
        let size = size as usize;
        if size < HEADER || offset + size > buffer.len() {
            break;
        }
        let record = &buffer[offset..offset + size];
        if relationship == RelationProcessorCore as u32 {
            let class = record.get(HEADER + 1).copied().unwrap_or(0);
            let groups = u16_at(record, GROUP_COUNT_AT).unwrap_or(0) as usize;
            for g in 0..groups {
                let at = GROUPS_AT + g * GROUP_SIZE;
                let (Some(mask), Some(group)) = (u64_at(record, at), u16_at(record, at + 8)) else {
                    break;
                };
                out.push(CoreRecord { class, group, mask });
            }
        }
        offset += size;
    }
    out
}

/// Os tipos de núcleo a partir dos registros: P-cores são os da maior classe,
/// E-cores os da menor. Uma classe só = não híbrido.
pub(crate) fn core_topology(records: &[CoreRecord]) -> CoreTopology {
    let single_group = !records.is_empty() && records.iter().all(|r| r.group == 0);
    let (Some(min), Some(max)) = (
        records.iter().map(|r| r.class).min(),
        records.iter().map(|r| r.class).max(),
    ) else {
        return CoreTopology::default();
    };
    let mask_of = |class: u8| {
        records
            .iter()
            .filter(|r| r.group == 0 && r.class == class)
            .fold(0u64, |m, r| m | r.mask)
    };
    CoreTopology {
        performance_mask: mask_of(max),
        efficiency_mask: mask_of(min),
        hybrid: max > min,
        single_group,
    }
}

/// A máscara que vai de fato para o processo: o pedido cortado pelos núcleos
/// que o sistema tem. `None` quando não sobra nenhum (nunca máscara vazia).
pub(crate) fn clamp_affinity_mask(wanted: u64, system: u64) -> Option<u64> {
    Some(wanted & system).filter(|&m| m != 0)
}

/// A máscara de power throttling com o modo de eficiência: o que o launch deu
/// (`base`) mais `EXECUTION_SPEED`; desligado, só o `base`.
pub(crate) fn eco_qos_mask(on: bool, base: u32) -> u32 {
    if on {
        base | PROCESS_POWER_THROTTLING_EXECUTION_SPEED
    } else {
        base
    }
}

/// Os tipos de núcleo deste PC (lidos uma vez; não mudam com o app aberto).
pub fn cpu_core_topology() -> CoreTopology {
    static TOPOLOGY: LazyLock<CoreTopology> = LazyLock::new(|| core_topology(&read_processor_cores()));
    *TOPOLOGY
}

fn read_processor_cores() -> Vec<CoreRecord> {
    let mut length: u32 = 0;
    // SAFETY: primeira chamada só pede o tamanho (buffer nulo, comprimento 0).
    unsafe { GetLogicalProcessorInformationEx(RelationProcessorCore, std::ptr::null_mut(), &mut length) };
    if length == 0 || length > 1 << 20 {
        return Vec::new();
    }
    // u64 para o buffer sair alinhado a 8 (as máscaras são de 64 bits).
    let mut buffer = vec![0u64; (length as usize).div_ceil(8)];
    // SAFETY: o buffer tem `length` bytes ou mais; o Windows escreve até `length`.
    let ok = unsafe { GetLogicalProcessorInformationEx(RelationProcessorCore, buffer.as_mut_ptr().cast(), &mut length) };
    if ok == 0 {
        return Vec::new();
    }
    // SAFETY: os `length` primeiros bytes do buffer foram escritos pelo Windows.
    let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), length as usize) };
    parse_processor_cores(bytes)
}

/// Liga/desliga o modo de eficiência num cliente. `base`: a máscara que o
/// launch deu (desligar volta para ela).
pub fn set_client_eco_qos(pid: u32, on: bool, base: u32) -> Result<(), String> {
    let process = open_client_process(pid, PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION)
        .ok_or_else(|| "Windows refused the efficiency mode for this client".to_string())?;
    let mask = eco_qos_mask(on, base);
    set_power_throttling(process.0, mask, mask)
        .map_err(|_| "Windows refused the efficiency mode for this client".to_string())
}

/// `(máscara do processo, máscara do sistema)` de um cliente.
pub fn client_affinity(pid: u32) -> Option<(u64, u64)> {
    let process = open_client_process(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let (mut own, mut system) = (0usize, 0usize);
    // SAFETY: handle aberto com QUERY_LIMITED_INFORMATION; as saídas são locais.
    let ok = unsafe { GetProcessAffinityMask(process.0, &mut own, &mut system) };
    (ok != 0 && own != 0).then_some((own as u64, system as u64))
}

/// Põe o cliente nos núcleos de `mask` (cortada pelos que existem).
pub fn set_client_affinity(pid: u32, mask: u64) -> Result<(), String> {
    let refused = || "Windows refused the core choice for this client".to_string();
    let process = open_client_process(pid, PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION).ok_or_else(refused)?;
    let (mut own, mut system) = (0usize, 0usize);
    // SAFETY: handle aberto com QUERY_LIMITED_INFORMATION; as saídas são locais.
    if unsafe { GetProcessAffinityMask(process.0, &mut own, &mut system) } == 0 {
        return Err(refused());
    }
    let mask = clamp_affinity_mask(mask, system as u64).ok_or_else(|| "None of those CPU cores exist here".to_string())?;
    // SAFETY: handle com SET_INFORMATION; a máscara é parte da do sistema.
    if unsafe { SetProcessAffinityMask(process.0, mask as usize) } == 0 {
        return Err(refused());
    }
    Ok(())
}

/// O PID dono da janela em primeiro plano (só pergunta; nada de gancho).
pub fn foreground_window_pid() -> Option<u32> {
    // SAFETY: chamada simples, sem argumentos.
    window_pid(unsafe { GetForegroundWindow() })
}

#[cfg(test)]
mod cpu_policy_tests {
    use super::*;

    /// Um registro `RelationProcessorCore` como o Windows escreve.
    fn core(class: u8, groups: &[(u16, u64)]) -> Vec<u8> {
        let size = 32 + 16 * groups.len().max(1);
        let mut r = vec![0u8; size];
        r[0..4].copy_from_slice(&(RelationProcessorCore as u32).to_le_bytes());
        r[4..8].copy_from_slice(&(size as u32).to_le_bytes());
        r[9] = class;
        r[30..32].copy_from_slice(&(groups.len() as u16).to_le_bytes());
        for (i, (group, mask)) in groups.iter().enumerate() {
            let at = 32 + i * 16;
            r[at..at + 8].copy_from_slice(&mask.to_le_bytes());
            r[at + 8..at + 10].copy_from_slice(&group.to_le_bytes());
        }
        r
    }

    /// Um i7 híbrido pequeno: 2 P-cores com 2 threads (classe 1) e 4 E-cores (classe 0).
    fn hybrid_buffer() -> Vec<u8> {
        let mut b = Vec::new();
        b.extend(core(1, &[(0, 0b0000_0011)]));
        b.extend(core(1, &[(0, 0b0000_1100)]));
        for t in 4..8 {
            b.extend(core(0, &[(0, 1 << t)]));
        }
        b
    }

    #[test]
    fn the_parser_reads_class_group_and_mask_of_each_core() {
        let records = parse_processor_cores(&hybrid_buffer());
        assert_eq!(records.len(), 6);
        assert_eq!(records[0], CoreRecord { class: 1, group: 0, mask: 0b11 });
        assert_eq!(records[5], CoreRecord { class: 0, group: 0, mask: 1 << 7 });
    }

    /// Maior classe = P-core (documentação do `PROCESSOR_RELATIONSHIP`). Trocar
    /// o sinal mandaria as alts justo para os P-cores.
    #[test]
    fn performance_cores_are_the_highest_class_and_efficiency_the_lowest() {
        let t = core_topology(&parse_processor_cores(&hybrid_buffer()));
        assert_eq!(t.performance_mask, 0b0000_1111);
        assert_eq!(t.efficiency_mask, 0b1111_0000);
        assert!(t.hybrid && t.single_group && t.can_split());
    }

    #[test]
    fn a_pc_with_one_kind_of_core_is_not_hybrid() {
        let mut b = Vec::new();
        for t in 0..4 {
            b.extend(core(0, &[(0, 0b11 << (2 * t))]));
        }
        let t = core_topology(&parse_processor_cores(&b));
        assert!(!t.hybrid);
        assert!(!t.can_split());
        assert_eq!(t.performance_mask, 0xFF);
    }

    /// Mais de um grupo (mais de 64 threads): a afinidade do processo só vale
    /// num grupo, então não se separa nada.
    #[test]
    fn more_than_one_processor_group_turns_the_core_choice_off() {
        let mut b = hybrid_buffer();
        b.extend(core(0, &[(1, 0b1)]));
        let t = core_topology(&parse_processor_cores(&b));
        assert!(!t.single_group);
        assert!(!t.can_split());
    }

    #[test]
    fn other_relationship_records_are_skipped() {
        let mut other = vec![0u8; 48];
        other[0..4].copy_from_slice(&2u32.to_le_bytes()); // RelationCache
        other[4..8].copy_from_slice(&48u32.to_le_bytes());
        let mut b = other;
        b.extend(core(1, &[(0, 0b1)]));
        assert_eq!(parse_processor_cores(&b), vec![CoreRecord { class: 1, group: 0, mask: 1 }]);
    }

    #[test]
    fn a_truncated_or_broken_buffer_never_reads_past_its_end() {
        let b = hybrid_buffer();
        for cut in 0..b.len() {
            let records = parse_processor_cores(&b[..cut]);
            assert!(records.len() <= 6);
        }
        let mut zero_size = core(1, &[(0, 1)]);
        zero_size[4..8].copy_from_slice(&0u32.to_le_bytes());
        assert!(parse_processor_cores(&zero_size).is_empty(), "size 0 must not loop forever");
        let mut huge = core(1, &[(0, 1)]);
        huge[4..8].copy_from_slice(&9999u32.to_le_bytes());
        assert!(parse_processor_cores(&huge).is_empty());
        let mut lying = core(1, &[(0, 1)]);
        lying[30..32].copy_from_slice(&50u16.to_le_bytes());
        assert_eq!(parse_processor_cores(&lying).len(), 1, "group count past the record is cut");
        assert_eq!(core_topology(&[]), CoreTopology::default());
    }

    #[test]
    fn the_mask_is_cut_to_existing_cores_and_never_empty() {
        assert_eq!(clamp_affinity_mask(0b1111_0000, 0xFF), Some(0b1111_0000));
        assert_eq!(clamp_affinity_mask(0xFFFF, 0xFF), Some(0xFF));
        assert_eq!(clamp_affinity_mask(1 << 40, 0xFF), None);
        assert_eq!(clamp_affinity_mask(0, 0xFF), None);
    }

    /// EcoQoS só com `EXECUTION_SPEED`; o timer fica como o launch deixou.
    #[test]
    fn efficiency_mode_adds_only_the_execution_speed_bit_and_off_gives_back_the_launch_mask() {
        assert_eq!(eco_qos_mask(true, 0), PROCESS_POWER_THROTTLING_EXECUTION_SPEED);
        assert_eq!(eco_qos_mask(false, 0), 0);
        let timer = PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
        assert_eq!(eco_qos_mask(true, timer), timer | PROCESS_POWER_THROTTLING_EXECUTION_SPEED);
        assert_eq!(eco_qos_mask(false, timer), timer);
        assert_eq!(eco_qos_mask(true, 0) & timer, 0, "never adds the timer bit");
    }

    #[test]
    fn this_pcs_topology_reads_without_panicking() {
        let t = cpu_core_topology();
        if t.single_group {
            assert_ne!(t.performance_mask, 0);
        }
    }

    // ── processo de verdade (ping.exe), como a referência faz: `#[ignore]` ─────────

    fn ping() -> std::process::Child {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        std::process::Command::new(std::path::Path::new(&root).join(r"System32\PING.EXE"))
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .unwrap()
    }

    fn throttling_of(pid: u32) -> Option<(u32, u32)> {
        use windows_sys::Win32::System::Threading::GetProcessInformation;
        let process = open_client_process(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let mut s = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: 0,
            StateMask: 0,
        };
        // SAFETY: struct local do tamanho passado.
        let ok = unsafe {
            GetProcessInformation(
                process.0,
                ProcessPowerThrottling,
                &mut s as *mut _ as *mut std::ffi::c_void,
                std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            )
        };
        (ok != 0).then_some((s.ControlMask, s.StateMask))
    }

    #[test]
    #[ignore = "real process: cargo test --all-features cpu_policy_real -- --ignored"]
    fn cpu_policy_real_efficiency_mode_and_cores_set_and_come_back() {
        let mut child = ping();
        let pid = child.id();
        let (before, system) = client_affinity(pid).expect("affinity readable");
        set_client_eco_qos(pid, true, 0).unwrap();
        if let Some(masks) = throttling_of(pid) {
            assert_eq!(masks, (PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_EXECUTION_SPEED));
        }
        set_client_eco_qos(pid, false, 0).unwrap();
        if let Some(masks) = throttling_of(pid) {
            assert_eq!(masks, (0, 0));
        }
        let lowest = system & system.wrapping_neg();
        set_client_affinity(pid, lowest).unwrap();
        assert_eq!(client_affinity(pid).unwrap().0, lowest);
        assert!(set_client_affinity(pid, 0).is_err(), "an empty mask is refused");
        set_client_affinity(pid, before).unwrap();
        assert_eq!(client_affinity(pid).unwrap().0, before, "every core again");
        let _ = child.kill();
        let _ = child.wait();
    }
}

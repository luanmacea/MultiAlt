// Perfis de otimização dos clientes do Roblox (Settings › Optimization): a
// política do processo (prioridade, EcoQoS, timer, prioridade de memória), as
// FastFlags da lista oficial do Roblox e os tetos de CPU/memória por Job.
// Cada perfil de launch (Normal, Auto Rejoin Main/Alt) tem as próprias chaves
// em `[Optimization]`: `<prefixo><sufixo>`. Ver docs/features/performance.md.
//
// Segurança: nada aqui fecha cliente. Os Jobs são criados sem a opção de
// matar os processos quando o handle fecha — fechar o app (e os handles) não
// derruba nenhum cliente.

use crate::data::settings::SettingsStore;
use crate::LaunchClientProfile;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectCpuRateControlInformation,
    JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_CPU_RATE_CONTROL_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_CPU_RATE_CONTROL_ENABLE,
    JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
};
use windows_sys::Win32::System::JobObjects::JOB_OBJECT_CPU_RATE_CONTROL_WEIGHT_BASED;
use windows_sys::Win32::System::Threading::{
    ProcessMemoryPriority, ProcessPowerThrottling, SetPriorityClass, SetProcessInformation,
    BELOW_NORMAL_PRIORITY_CLASS, IDLE_PRIORITY_CLASS, MEMORY_PRIORITY_INFORMATION, NORMAL_PRIORITY_CLASS,
    PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION, PROCESS_POWER_THROTTLING_STATE,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, PROCESS_SET_QUOTA,
};

/// Valores de `MEMORY_PRIORITY_INFORMATION` que o app usa. "Low" é o 3 (o
/// `MEMORY_PRIORITY_MEDIUM` do Windows), como sempre foi neste app.
const MEMORY_PRIORITY_VERY_LOW: u32 = 1;
const MEMORY_PRIORITY_LOW: u32 = 3;
const MEMORY_PRIORITY_NORMAL: u32 = 5;

/// A lista oficial do Roblox de FastFlags aceitas na configuração local
/// ("Allowlist for local client configuration via Fast Flags", DevForum,
/// 29/09/2025). Espelhada em `src/utils/fastFlagPresets.ts`, na mesma ordem
/// (`fastFlagAllowlist.test.ts` compara). Um nome por linha.
pub const WINDOWS_FASTFLAG_ALLOWLIST: &[&str] = &[
    "DFIntCSGLevelOfDetailSwitchingDistance",
    "DFIntCSGLevelOfDetailSwitchingDistanceL12",
    "DFIntCSGLevelOfDetailSwitchingDistanceL23",
    "DFIntCSGLevelOfDetailSwitchingDistanceL34",
    "FFlagHandleAltEnterFullscreenManually",
    "DFFlagTextureQualityOverrideEnabled", // liga a troca de qualidade de textura
    "DFIntTextureQualityOverride", // o nível usado quando ela está ligada
    "FIntDebugForceMSAASamples",
    "DFFlagDisableDPIScale",
    "FFlagDebugGraphicsPreferD3D11",
    "FFlagDebugSkyGray", // céu cinza, sem textura
    "DFFlagDebugPauseVoxelizer", // pausa o voxelizador de luz
    "DFIntDebugFRMQualityLevelOverride",
    "FIntFRMMaxGrassDistance",
    "FIntFRMMinGrassDistance",
    "FFlagDebugGraphicsPreferVulkan",
    "FFlagDebugGraphicsPreferOpenGL",
    "FIntGrassMovementReducedMotionFactor",
];

// ── o perfil ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WindowsPriorityClass {
    #[default]
    Normal,
    BelowNormal,
    Idle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WindowsMemoryPriority {
    #[default]
    Normal,
    Low,
    VeryLow,
}

/// O que o app faz no processo do cliente depois do launch.
#[derive(Debug, Clone, PartialEq)]
pub struct WindowsProcessPolicy {
    pub enabled: bool,
    /// Espera depois do launch antes de mexer (o cliente carregando).
    pub delay_ms: u64,
    pub priority_class: WindowsPriorityClass,
    /// Força a prioridade mais baixa (`IDLE_PRIORITY_CLASS`).
    pub background_mode: bool,
    /// Power throttling: velocidade de execução reduzida (EcoQoS).
    pub eco_qos: bool,
    /// Power throttling: o cliente não segura o timer do Windows em alta resolução.
    pub ignore_timer_resolution: bool,
    pub memory_priority: WindowsMemoryPriority,
}

impl Default for WindowsProcessPolicy {
    fn default() -> Self {
        // Desligada e inerte; só a espera tem um valor próprio.
        Self {
            delay_ms: 1500,
            enabled: false, background_mode: false, eco_qos: false, ignore_timer_resolution: false,
            priority_class: WindowsPriorityClass::default(),
            memory_priority: WindowsMemoryPriority::default(),
        }
    }
}

/// FastFlags e os tetos do Job.
#[derive(Debug, Clone, PartialEq)]
pub struct WindowsExperimentalPolicy {
    pub enable_fast_flags: bool,
    pub fast_flags_json: String,
    pub enable_job_cpu_limit: bool,
    /// Porcentagem da máquina inteira (5–100).
    pub job_cpu_limit_percent: u32,
    pub enable_job_memory_limit: bool,
    /// Teto por processo, em MB (256–32768).
    pub job_memory_limit_mb: u64,
}

impl Default for WindowsExperimentalPolicy {
    fn default() -> Self {
        Self {
            enable_fast_flags: false,
            fast_flags_json: String::new(),
            enable_job_cpu_limit: false,
            job_cpu_limit_percent: 25,
            enable_job_memory_limit: false,
            job_memory_limit_mb: 2048,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct WindowsOptimizationProfile {
    pub process: WindowsProcessPolicy,
    pub experimental: WindowsExperimentalPolicy,
}

// ── chaves do INI ───────────────────────────────────────────────────────────

/// Prefixo das chaves de cada perfil (o Normal também tem o dele).
pub(crate) fn optimization_prefix(profile: LaunchClientProfile) -> &'static str {
    match profile {
        LaunchClientProfile::Normal => "Normal",
        LaunchClientProfile::BottingPlayer => "BottingPlayer",
        LaunchClientProfile::BottingBot => "BottingBot",
    }
}

pub(crate) fn optimization_key(profile: LaunchClientProfile, suffix: &str) -> String {
    [optimization_prefix(profile), suffix].concat()
}

/// `normal` / `below_normal` / `idle` (espaços e caixa não contam). Qualquer
/// outro valor é Normal — nunca uma prioridade acima do normal.
pub(crate) fn parse_priority_class(value: &str) -> WindowsPriorityClass {
    match value.trim().to_ascii_lowercase().as_str() {
        "below_normal" => WindowsPriorityClass::BelowNormal,
        "idle" => WindowsPriorityClass::Idle,
        _ => WindowsPriorityClass::Normal,
    }
}

/// `normal` / `low` / `very_low`; o resto é Normal.
pub(crate) fn parse_memory_priority(value: &str) -> WindowsMemoryPriority {
    match value.trim().to_ascii_lowercase().as_str() {
        "low" => WindowsMemoryPriority::Low,
        "very_low" => WindowsMemoryPriority::VeryLow,
        _ => WindowsMemoryPriority::Normal,
    }
}

/// O perfil de um tipo de launch, lido só das chaves dele. Número que falta
/// ou não é número vale o padrão; os outros são presos na faixa da tela.
pub(crate) fn load_optimization_profile(
    settings: &SettingsStore,
    profile: LaunchClientProfile,
) -> WindowsOptimizationProfile {
    let section = "Optimization";
    let flag = |suffix: &str| settings.get_bool(section, &optimization_key(profile, suffix));
    let text = |suffix: &str| settings.get_string(section, &optimization_key(profile, suffix));
    let number = |suffix: &str, fallback: i64, range: std::ops::RangeInclusive<i64>| {
        settings
            .get_int(section, &optimization_key(profile, suffix))
            .unwrap_or(fallback)
            .clamp(*range.start(), *range.end())
    };

    let process = WindowsProcessPolicy {
        enabled: flag("EnableProcessPolicy"),
        delay_ms: number("ProcessPolicyDelayMs", 1500, 0..=15_000) as u64,
        priority_class: parse_priority_class(&text("PriorityClass")),
        background_mode: flag("BackgroundMode"),
        eco_qos: flag("EcoQos"),
        ignore_timer_resolution: flag("IgnoreTimerResolution"),
        memory_priority: parse_memory_priority(&text("MemoryPriority")),
    };
    let experimental = WindowsExperimentalPolicy {
        enable_fast_flags: flag("EnableFastFlags"),
        fast_flags_json: text("FastFlagsJson"),
        enable_job_cpu_limit: flag("EnableJobCpuLimit"),
        job_cpu_limit_percent: number("JobCpuLimitPercent", 25, 5..=100) as u32,
        enable_job_memory_limit: flag("EnableJobMemoryLimit"),
        job_memory_limit_mb: number("JobMemoryLimitMb", 2048, 256..=32_768) as u64,
    };
    WindowsOptimizationProfile { process, experimental }
}

// ── FastFlags ───────────────────────────────────────────────────────────────

/// Separa as FastFlags que o Roblox aceita (lista lida do Roblox, ou a fixa
/// acima) das que ele ignoraria. As recusadas voltam em ordem alfabética, para
/// o log.
pub fn split_allowlisted_fast_flags(
    flags: &serde_json::Map<String, serde_json::Value>,
) -> (serde_json::Map<String, serde_json::Value>, Vec<String>) {
    let mut accepted = serde_json::Map::new();
    let mut ignored = Vec::new();
    for (key, value) in flags {
        if crate::api::fastflag_allowlist::is_allowed(key, WINDOWS_FASTFLAG_ALLOWLIST) {
            accepted.insert(key.clone(), value.clone());
        } else {
            ignored.push(key.clone());
        }
    }
    ignored.sort();
    (accepted, ignored)
}

/// Por que uma FastFlag ficou de fora. Só ela cai: as outras valem (decisão do
/// dono, 09/12/2026 — um erro numa flag nunca derruba as demais).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlagDropReason {
    /// O Roblox ignoraria a chave (fora da lista dele).
    NotAllowlisted,
    /// O valor não é texto, número nem verdadeiro/falso (objeto, lista, nulo,
    /// ou um pedaço que não lê).
    InvalidValue,
    /// O trecho nem tem o formato `"nome": valor`.
    Unreadable,
}

impl FlagDropReason {
    /// O código que a tela traduz.
    pub fn code(self) -> &'static str {
        match self {
            FlagDropReason::NotAllowlisted => "notAllowlisted",
            FlagDropReason::InvalidValue => "invalidValue",
            FlagDropReason::Unreadable => "unreadable",
        }
    }
}

/// Uma entrada que ficou de fora. Em `Unreadable`, `name` é o trecho (cortado).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DroppedFastFlag {
    pub name: String,
    pub reason: FlagDropReason,
}

/// O que a leitura tolerante de um JSON de FastFlags deu.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FastFlagsRead {
    /// As entradas boas (já com a lista do Roblox, em `read_allowlisted_fast_flags`).
    pub accepted: serde_json::Map<String, serde_json::Value>,
    pub dropped: Vec<DroppedFastFlag>,
    /// Chaves repetidas: a última vale.
    pub duplicates: Vec<String>,
    /// O texto todo não serve (vazio, ou não é um objeto): nada a aplicar.
    pub fatal: Option<String>,
}

/// Tira comentários (`// ...` e `/* ... */`) de fora de textos entre aspas.
fn strip_json_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    let (mut in_string, mut escaped) = (false, false);
    while let Some(c) = chars.next() {
        if in_string {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_string = false;
            }
            continue;
        }
        match (c, chars.peek().copied()) {
            ('"', _) => {
                in_string = true;
                out.push(c);
            }
            ('/', Some('/')) => {
                for n in chars.by_ref() {
                    if n == '\n' {
                        out.push('\n');
                        break;
                    }
                }
            }
            ('/', Some('*')) => {
                chars.next();
                let mut prev = '\0';
                for n in chars.by_ref() {
                    if prev == '*' && n == '/' {
                        break;
                    }
                    prev = n;
                }
                out.push(' ');
            }
            _ => out.push(c),
        }
    }
    out
}

/// Corta o texto (sem a chave que abre) nas vírgulas do nível de cima.
fn split_fast_flag_entries(body: &str) -> Vec<String> {
    let mut entries = Vec::new();
    let mut current = String::new();
    let (mut in_string, mut escaped, mut depth) = (false, false, 0i32);
    for c in body.chars() {
        if in_string {
            current.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_string = false;
            }
            continue;
        }
        match c {
            '"' => {
                in_string = true;
                current.push(c);
            }
            '{' | '[' => {
                depth += 1;
                current.push(c);
            }
            '}' | ']' if depth > 0 => {
                depth -= 1;
                current.push(c);
            }
            // A chave que fecha o objeto de fora: o resto é lixo depois do fim.
            '}' => break,
            ',' if depth == 0 => entries.push(std::mem::take(&mut current)),
            _ => current.push(c),
        }
    }
    entries.push(current);
    entries
}

fn fragment_of(text: &str) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 40 {
        format!("{}...", flat.chars().take(40).collect::<String>())
    } else {
        flat
    }
}

/// Lê o JSON de FastFlags entrada por entrada: fica com cada `"nome": valor`
/// bom e larga só o que está quebrado ou com valor de tipo errado. Aceita
/// vírgula sobrando, comentários e chave de fechar faltando; chave repetida
/// vale a última. Não olha a lista do Roblox (ver `read_allowlisted_fast_flags`).
pub fn read_fast_flags_tolerant(raw: &str) -> FastFlagsRead {
    let mut read = FastFlagsRead::default();
    let cleaned = strip_json_comments(raw);
    let text = cleaned.trim();
    if text.is_empty() {
        read.fatal = Some("The allowed FastFlags JSON is turned on but empty".to_string());
        return read;
    }
    let body = match text.chars().next() {
        Some('{') => &text[1..],
        _ => {
            read.fatal = Some("The allowed FastFlags JSON has to be an object".to_string());
            return read;
        }
    };
    for entry in split_fast_flag_entries(body) {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        let mut stream = serde_json::Deserializer::from_str(entry).into_iter::<serde_json::Value>();
        let name = match stream.next() {
            Some(Ok(serde_json::Value::String(name))) => name,
            _ => {
                read.dropped.push(DroppedFastFlag { name: fragment_of(entry), reason: FlagDropReason::Unreadable });
                continue;
            }
        };
        let rest = entry[stream.byte_offset()..].trim_start();
        let Some(value_text) = rest.strip_prefix(':') else {
            read.dropped.push(DroppedFastFlag { name: fragment_of(entry), reason: FlagDropReason::Unreadable });
            continue;
        };
        match serde_json::from_str::<serde_json::Value>(value_text.trim()) {
            Ok(value @ (serde_json::Value::String(_) | serde_json::Value::Number(_) | serde_json::Value::Bool(_))) => {
                if read.accepted.insert(name.clone(), value).is_some() && !read.duplicates.contains(&name) {
                    read.duplicates.push(name);
                }
            }
            _ => read.dropped.push(DroppedFastFlag { name, reason: FlagDropReason::InvalidValue }),
        }
    }
    read
}

/// `read_fast_flags_tolerant` + a lista do Roblox: a chave fora dela também cai,
/// sozinha, com o motivo.
pub fn read_allowlisted_fast_flags(raw: &str) -> FastFlagsRead {
    let mut read = read_fast_flags_tolerant(raw);
    let (accepted, ignored) = split_allowlisted_fast_flags(&read.accepted);
    read.accepted = accepted;
    read.dropped
        .extend(ignored.into_iter().map(|name| DroppedFastFlag { name, reason: FlagDropReason::NotAllowlisted }));
    read
}

/// O JSON do campo "FastFlags" do perfil. Só um texto que não serve inteiro
/// (vazio, ou que não é um objeto) é erro; entrada quebrada cai sozinha. As
/// recusadas pela lista do Roblox voltam em ordem alfabética.
pub fn split_allowlisted_fast_flags_json(
    raw: &str,
) -> Result<(serde_json::Map<String, serde_json::Value>, Vec<String>), String> {
    let read = read_allowlisted_fast_flags(raw);
    if let Some(fatal) = read.fatal {
        return Err(fatal);
    }
    let mut ignored: Vec<String> = read
        .dropped
        .into_iter()
        .filter(|d| d.reason == FlagDropReason::NotAllowlisted)
        .map(|d| d.name)
        .collect();
    ignored.sort();
    Ok((read.accepted, ignored))
}

// ── valores do Windows ──────────────────────────────────────────────────────

/// A máscara de power throttling da política: EcoQoS e/ou o timer.
pub(crate) fn power_throttling_mask(policy: &WindowsProcessPolicy) -> u32 {
    let mut mask = 0;
    if policy.eco_qos {
        mask |= PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
    }
    if policy.ignore_timer_resolution {
        mask |= PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
    }
    mask
}

/// `(controle, estado)` da troca ao vivo: sempre os dois iguais. `(0, 0)`
/// devolve a decisão ao Windows, como num processo que ninguém mexeu.
pub(crate) fn live_power_throttling_masks(policy: &WindowsProcessPolicy) -> (u32, u32) {
    let mask = power_throttling_mask(policy);
    (mask, mask)
}

fn priority_class_value(policy: &WindowsProcessPolicy) -> u32 {
    if policy.background_mode {
        return IDLE_PRIORITY_CLASS;
    }
    match policy.priority_class {
        WindowsPriorityClass::Normal => NORMAL_PRIORITY_CLASS,
        WindowsPriorityClass::BelowNormal => BELOW_NORMAL_PRIORITY_CLASS,
        WindowsPriorityClass::Idle => IDLE_PRIORITY_CLASS,
    }
}

fn memory_priority_value(priority: WindowsMemoryPriority) -> u32 {
    match priority {
        WindowsMemoryPriority::Normal => MEMORY_PRIORITY_NORMAL,
        WindowsMemoryPriority::Low => MEMORY_PRIORITY_LOW,
        WindowsMemoryPriority::VeryLow => MEMORY_PRIORITY_VERY_LOW,
    }
}

/// `(flags, CpuRate)` do teto rígido de CPU do Job; o Windows mede em
/// centésimos de porcento. `None` limpa o controle.
pub(crate) fn job_cpu_cap_info(percent: Option<u32>) -> (u32, u32) {
    percent.map_or((0, 0), |p| {
        (JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP, p.clamp(5, 100) * 100)
    })
}

// ── handles ─────────────────────────────────────────────────────────────────

/// Um handle que fecha sozinho (processo ou Job). `into_raw` entrega o handle
/// para quem vai guardá-lo (o tracker) sem fechar.
struct OwnedHandle(HANDLE);

impl OwnedHandle {
    fn into_raw(self) -> HANDLE {
        let raw = self.0;
        std::mem::forget(self);
        raw
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // SAFETY: o handle veio aberto por este módulo e só é fechado aqui.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn open_client_process(pid: u32, access: u32) -> Option<OwnedHandle> {
    // SAFETY: chamada simples; o retorno nulo é tratado.
    let handle = unsafe { OpenProcess(access, 0, pid) };
    (!handle.is_null()).then_some(OwnedHandle(handle))
}

fn create_job() -> Option<OwnedHandle> {
    // SAFETY: Job anônimo, atributos padrão.
    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    (!job.is_null()).then_some(OwnedHandle(job))
}

// ── aplicar ─────────────────────────────────────────────────────────────────

fn set_process_info<T>(process: HANDLE, class: i32, value: &T) -> bool {
    // SAFETY: `value` é a struct que a classe pede, viva durante a chamada.
    unsafe {
        SetProcessInformation(
            process,
            class,
            value as *const T as *const std::ffi::c_void,
            std::mem::size_of::<T>() as u32,
        ) != 0
    }
}

fn set_power_throttling(process: HANDLE, control: u32, state: u32) -> Result<(), String> {
    let throttling = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: control,
        StateMask: state,
    };
    if set_process_info(process, ProcessPowerThrottling, &throttling) {
        Ok(())
    } else {
        Err("Failed to set process power throttling".to_string())
    }
}

/// Prioridade, power throttling e prioridade de memória, nessa ordem.
/// `live`: a troca de velocidade da otimização que segue o foco, que sempre
/// manda a máscara (mesmo `0`, para devolver a decisão ao Windows); no launch
/// a máscara vazia nem é enviada.
fn apply_process_policy_to(process: HANDLE, policy: &WindowsProcessPolicy, live: bool) -> Result<(), String> {
    // SAFETY: handle aberto com PROCESS_SET_INFORMATION.
    if unsafe { SetPriorityClass(process, priority_class_value(policy)) } == 0 {
        return Err("Failed to set process priority class".to_string());
    }
    let mask = power_throttling_mask(policy);
    if live || mask != 0 {
        set_power_throttling(process, mask, mask)?;
    }
    let memory = MEMORY_PRIORITY_INFORMATION {
        MemoryPriority: memory_priority_value(policy.memory_priority),
    };
    if !set_process_info(process, ProcessMemoryPriority, &memory) {
        return Err("Failed to set process memory priority".to_string());
    }
    Ok(())
}

/// Liga/desliga o controle de CPU do Job. `WEIGHT_BASED` usa o peso; o resto,
/// a taxa.
fn set_job_cpu_rate(job: HANDLE, flags: u32, value: u32) -> bool {
    // SAFETY: struct C simples, zerada e preenchida antes do uso.
    let mut info: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION = unsafe { std::mem::zeroed() };
    info.ControlFlags = flags;
    let weight_based = flags & JOB_OBJECT_CPU_RATE_CONTROL_WEIGHT_BASED != 0;
    if weight_based {
        info.Anonymous.Weight = value;
    } else {
        info.Anonymous.CpuRate = value;
    }
    // SAFETY: `info` vive durante a chamada; o tamanho é o da struct.
    unsafe {
        SetInformationJobObject(
            job,
            JobObjectCpuRateControlInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_CPU_RATE_CONTROL_INFORMATION>() as u32,
        ) != 0
    }
}

/// Teto de memória por processo do Job (só esse limite; nenhum outro).
fn set_job_memory_limit(job: HANDLE, megabytes: u64) -> bool {
    // SAFETY: struct C simples, zerada e preenchida antes do uso.
    let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY;
    info.ProcessMemoryLimit = (megabytes.saturating_mul(1024 * 1024)) as usize;
    // SAFETY: `info` vive durante a chamada; o tamanho é o da struct.
    unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) != 0
    }
}

/// Os tetos do perfil num Job. `cpu: false` quando o controle de CPU da
/// Session (PRO) manda no CPU desse Job: só o teto de memória entra.
fn configure_job_limits(job: HANDLE, experimental: &WindowsExperimentalPolicy, cpu: bool) -> Result<(), String> {
    if cpu && experimental.enable_job_cpu_limit {
        let (flags, rate) = job_cpu_cap_info(Some(experimental.job_cpu_limit_percent));
        if !set_job_cpu_rate(job, flags, rate) {
            return Err("Failed to configure job CPU limit".to_string());
        }
    }
    if experimental.enable_job_memory_limit && !set_job_memory_limit(job, experimental.job_memory_limit_mb) {
        return Err("Failed to configure job memory limit".to_string());
    }
    Ok(())
}

/// Aplica o perfil num cliente recém-aberto. Sem política nem teto, só solta
/// o Job antigo do PID (a não ser que o controle de CPU seja dono dele).
pub fn apply_optimization_to_pid(pid: u32, profile: &WindowsOptimizationProfile) -> Result<(), String> {
    let experimental = &profile.experimental;
    let wants_job = experimental.enable_job_cpu_limit || experimental.enable_job_memory_limit;
    if !profile.process.enabled && !wants_job {
        if !crate::cpu_control_owns_job(pid) {
            tracker().clear_job_handle_for_pid(pid);
        }
        return Ok(());
    }

    let mut access = PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION;
    if wants_job {
        // O que o AssignProcessToJobObject exige do handle. Nunca usado para fechar.
        access |= PROCESS_SET_QUOTA | PROCESS_TERMINATE;
    }
    let process = open_client_process(pid, access).ok_or_else(|| format!("Failed to open Roblox process {}", pid))?;

    if profile.process.enabled {
        apply_process_policy_to(process.0, &profile.process, false)?;
    }
    if !wants_job {
        return Ok(());
    }

    if crate::cpu_control_owns_job(pid) {
        let reused = tracker().with_job_handle(pid, |job| configure_job_limits(job, experimental, false));
        if let Some(result) = reused {
            return result;
        }
    }

    let job = create_job().ok_or_else(|| "Failed to create job object".to_string())?;
    configure_job_limits(job.0, experimental, true)?;
    // SAFETY: os dois handles estão abertos (Job e processo com SET_QUOTA).
    if unsafe { AssignProcessToJobObject(job.0, process.0) } == 0 {
        return Err("Failed to assign Roblox process to job object".to_string());
    }
    tracker().set_job_handle(pid, job.into_raw());
    Ok(())
}

/// A troca de velocidade ao vivo (otimização que segue o foco).
pub fn apply_process_policy_live(pid: u32, policy: &WindowsProcessPolicy) -> Result<(), String> {
    let process = open_client_process(pid, PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION)
        .ok_or_else(|| format!("Failed to open Roblox process {}", pid))?;
    apply_process_policy_to(process.0, policy, true)
}

/// Troca o teto de CPU do Job que o launch criou. `Ok(false)`: o cliente não
/// tem Job (nada a trocar).
pub fn set_job_cpu_cap(pid: u32, cap: Option<u32>) -> Result<bool, String> {
    let (flags, rate) = job_cpu_cap_info(cap);
    match tracker().with_job_handle(pid, |job| set_job_cpu_rate(job, flags, rate)) {
        None => Ok(false),
        Some(true) => Ok(true),
        Some(false) => Err("Failed to change job CPU limit".to_string()),
    }
}

// ── controle de CPU por cliente (Session) ──────────────────────────────

/// O que a Session pede para o CPU de um cliente.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobCpuRate {
    /// Sem controle de CPU.
    Off,
    /// Peso relativo (1–9; 5 é o de todo processo).
    Weight(u32),
    /// Teto rígido em centésimos de porcento da máquina (1–10000).
    HardCap(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobCpuAction {
    Nothing,
    Create,
    Reconfigure,
}

/// `(flags, valor)` do controle. Peso e teto são exclusivos no mesmo Job.
fn job_cpu_rate_flags(rate: JobCpuRate) -> (u32, u32) {
    match rate {
        JobCpuRate::Off => (0, 0),
        JobCpuRate::Weight(weight) => (
            JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_WEIGHT_BASED,
            weight.clamp(1, 9),
        ),
        JobCpuRate::HardCap(rate) => (
            JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP,
            rate.clamp(1, 10_000),
        ),
    }
}

/// Um Job por cliente: com Job, reconfigura; sem Job, só cria se há o que pôr.
fn job_cpu_action(has_job: bool, rate: JobCpuRate) -> JobCpuAction {
    match (has_job, rate) {
        (true, _) => JobCpuAction::Reconfigure,
        (false, JobCpuRate::Off) => JobCpuAction::Nothing,
        (false, _) => JobCpuAction::Create,
    }
}

pub fn client_has_job(pid: u32) -> bool {
    tracker().with_job_handle(pid, |_| ()).is_some()
}

/// Aplica o controle de CPU da Session num cliente, reaproveitando o Job que
/// ele já tem (o do perfil, se o launch criou) ou criando um só.
pub fn set_client_job_cpu_rate(pid: u32, rate: JobCpuRate) -> Result<JobCpuAction, String> {
    let (flags, value) = job_cpu_rate_flags(rate);
    let action = job_cpu_action(client_has_job(pid), rate);
    match action {
        JobCpuAction::Nothing => {}
        JobCpuAction::Reconfigure => match tracker().with_job_handle(pid, |job| set_job_cpu_rate(job, flags, value)) {
            None => return Err("The client's job is gone".to_string()),
            Some(false) => return Err("Windows refused to change the CPU control of this client".to_string()),
            Some(true) => {}
        },
        JobCpuAction::Create => {
            let refused = || "Windows refused the CPU control for this client".to_string();
            let process = open_client_process(pid, PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION)
                .ok_or_else(refused)?;
            let job = create_job().ok_or_else(refused)?;
            // SAFETY: os dois handles estão abertos.
            let assigned = set_job_cpu_rate(job.0, flags, value)
                && unsafe { AssignProcessToJobObject(job.0, process.0) } != 0;
            if !assigned {
                return Err(refused());
            }
            tracker().set_job_handle(pid, job.into_raw());
        }
    }
    Ok(action)
}

#[cfg(test)]
mod win_optimization_tests {
    use super::*;

    // Only the configuration side is covered here: every function below maps
    // settings to plain values. The Win32 appliers (`apply_optimization_to_pid`
    // and friends) need a live process handle and are left to manual testing.

    struct TempSettings {
        store: SettingsStore,
        path: PathBuf,
    }

    impl Drop for TempSettings {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }

    impl std::ops::Deref for TempSettings {
        type Target = SettingsStore;
        fn deref(&self) -> &SettingsStore {
            &self.store
        }
    }

    fn settings(tag: &str) -> TempSettings {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("ram4-opt-{}-{}-{}.ini", tag, nanos, n));
        TempSettings {
            store: SettingsStore::new(path.clone()),
            path,
        }
    }

    fn policy(background: bool, eco: bool, ignore_timer: bool) -> WindowsProcessPolicy {
        WindowsProcessPolicy {
            enabled: true,
            background_mode: background,
            eco_qos: eco,
            ignore_timer_resolution: ignore_timer,
            ..Default::default()
        }
    }

    // ── key composition ────────────────────────────────────────────────────

    #[test]
    fn optimization_prefix_is_distinct_per_launch_profile() {
        assert_eq!(optimization_prefix(LaunchClientProfile::Normal), "Normal");
        assert_eq!(
            optimization_prefix(LaunchClientProfile::BottingPlayer),
            "BottingPlayer"
        );
        assert_eq!(
            optimization_prefix(LaunchClientProfile::BottingBot),
            "BottingBot"
        );
    }

    #[test]
    fn optimization_key_concatenates_the_prefix_and_the_suffix() {
        assert_eq!(
            optimization_key(LaunchClientProfile::Normal, "PriorityClass"),
            "NormalPriorityClass"
        );
        assert_eq!(
            optimization_key(LaunchClientProfile::BottingBot, "EnableJobCpuLimit"),
            "BottingBotEnableJobCpuLimit"
        );
    }

    #[test]
    fn the_three_profiles_never_share_a_settings_key() {
        let profiles = [
            LaunchClientProfile::Normal,
            LaunchClientProfile::BottingPlayer,
            LaunchClientProfile::BottingBot,
        ];
        let mut seen = std::collections::HashSet::new();
        for profile in profiles {
            for suffix in [
                "EnableProcessPolicy",
                "ProcessPolicyDelayMs",
                "PriorityClass",
                "BackgroundMode",
                "EcoQos",
                "IgnoreTimerResolution",
                "MemoryPriority",
                "EnableFastFlags",
                "FastFlagsJson",
                "EnableJobCpuLimit",
                "JobCpuLimitPercent",
                "EnableJobMemoryLimit",
                "JobMemoryLimitMb",
            ] {
                assert!(
                    seen.insert(optimization_key(profile, suffix)),
                    "duplicate key for {:?}/{}",
                    profile,
                    suffix
                );
            }
        }
    }

    // ── enum parsing tables ────────────────────────────────────────────────

    #[test]
    fn parse_priority_class_maps_the_known_values() {
        assert_eq!(parse_priority_class("normal"), WindowsPriorityClass::Normal);
        assert_eq!(
            parse_priority_class("below_normal"),
            WindowsPriorityClass::BelowNormal
        );
        assert_eq!(parse_priority_class("idle"), WindowsPriorityClass::Idle);
    }

    #[test]
    fn parse_priority_class_ignores_case_and_whitespace() {
        assert_eq!(
            parse_priority_class("  BELOW_NORMAL "),
            WindowsPriorityClass::BelowNormal
        );
        assert_eq!(parse_priority_class("\tIdle\n"), WindowsPriorityClass::Idle);
    }

    #[test]
    fn parse_priority_class_falls_back_to_normal() {
        for value in ["", "   ", "high", "realtime", "below normal", "below-normal"] {
            assert_eq!(
                parse_priority_class(value),
                WindowsPriorityClass::Normal,
                "{:?} should fall back to Normal",
                value
            );
        }
    }

    #[test]
    fn parse_memory_priority_maps_the_known_values_and_falls_back_to_normal() {
        assert_eq!(parse_memory_priority("low"), WindowsMemoryPriority::Low);
        assert_eq!(
            parse_memory_priority("very_low"),
            WindowsMemoryPriority::VeryLow
        );
        assert_eq!(parse_memory_priority("normal"), WindowsMemoryPriority::Normal);
        assert_eq!(
            parse_memory_priority("  VERY_LOW  "),
            WindowsMemoryPriority::VeryLow
        );
        for value in ["", "very low", "verylow", "lowest", "5"] {
            assert_eq!(
                parse_memory_priority(value),
                WindowsMemoryPriority::Normal,
                "{:?} should fall back to Normal",
                value
            );
        }
    }

    // ── power throttling mask ──────────────────────────────────────────────

    #[test]
    fn power_throttling_mask_is_the_or_of_the_two_toggles() {
        assert_eq!(power_throttling_mask(&policy(false, false, false)), 0);
        assert_eq!(
            power_throttling_mask(&policy(false, true, false)),
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED
        );
        assert_eq!(
            power_throttling_mask(&policy(false, false, true)),
            PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION
        );
        assert_eq!(
            power_throttling_mask(&policy(false, true, true)),
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION
        );
    }

    #[test]
    fn power_throttling_mask_is_unaffected_by_background_mode() {
        assert_eq!(power_throttling_mask(&policy(true, false, false)), 0);
    }

    // ── defaults ───────────────────────────────────────────────────────────

    #[test]
    fn process_policy_defaults_are_inert() {
        let default = WindowsProcessPolicy::default();
        assert!(!default.enabled);
        assert_eq!(default.delay_ms, 1500);
        assert_eq!(default.priority_class, WindowsPriorityClass::Normal);
        assert!(!default.background_mode);
        assert!(!default.eco_qos);
        assert!(!default.ignore_timer_resolution);
        assert_eq!(default.memory_priority, WindowsMemoryPriority::Normal);
    }

    #[test]
    fn experimental_policy_defaults_are_inert() {
        let default = WindowsExperimentalPolicy::default();
        assert!(!default.enable_fast_flags);
        assert!(default.fast_flags_json.is_empty());
        assert!(!default.enable_job_cpu_limit);
        assert_eq!(default.job_cpu_limit_percent, 25);
        assert!(!default.enable_job_memory_limit);
        assert_eq!(default.job_memory_limit_mb, 2048);
    }

    // ── load_optimization_profile ──────────────────────────────────────────

    #[test]
    fn load_optimization_profile_uses_defaults_for_an_untouched_settings_file() {
        let store = settings("defaults");
        let profile = load_optimization_profile(&store, LaunchClientProfile::Normal);

        assert!(!profile.process.enabled);
        assert_eq!(profile.process.delay_ms, 1500);
        assert_eq!(profile.process.priority_class, WindowsPriorityClass::Normal);
        assert_eq!(
            profile.process.memory_priority,
            WindowsMemoryPriority::Normal
        );
        assert_eq!(profile.experimental.job_cpu_limit_percent, 25);
        assert_eq!(profile.experimental.job_memory_limit_mb, 2048);
    }

    #[test]
    fn load_optimization_profile_reads_the_keys_of_the_requested_profile_only() {
        let store = settings("perprofile");
        store
            .set("Optimization", "BottingBotEnableProcessPolicy", "true")
            .unwrap();
        store
            .set("Optimization", "BottingBotPriorityClass", "idle")
            .unwrap();
        store
            .set("Optimization", "BottingBotMemoryPriority", "very_low")
            .unwrap();

        let bot = load_optimization_profile(&store, LaunchClientProfile::BottingBot);
        assert!(bot.process.enabled);
        assert_eq!(bot.process.priority_class, WindowsPriorityClass::Idle);
        assert_eq!(bot.process.memory_priority, WindowsMemoryPriority::VeryLow);

        let normal = load_optimization_profile(&store, LaunchClientProfile::Normal);
        assert!(!normal.process.enabled);
        assert_eq!(normal.process.priority_class, WindowsPriorityClass::Normal);
    }

    #[test]
    fn load_optimization_profile_clamps_the_process_policy_delay() {
        let store = settings("clampdelay");
        for (stored, expected) in [
            ("-5000", 0u64),
            ("0", 0),
            ("1200", 1200),
            ("15000", 15000),
            ("999999", 15000),
        ] {
            store
                .set("Optimization", "NormalProcessPolicyDelayMs", stored)
                .unwrap();
            let profile = load_optimization_profile(&store, LaunchClientProfile::Normal);
            assert_eq!(profile.process.delay_ms, expected, "stored {}", stored);
        }
    }

    #[test]
    fn load_optimization_profile_clamps_the_cpu_limit_percentage() {
        let store = settings("clampcpu");
        for (stored, expected) in [
            ("0", 5u32),
            ("-100", 5),
            ("5", 5),
            ("50", 50),
            ("100", 100),
            ("1000", 100),
        ] {
            store
                .set("Optimization", "NormalJobCpuLimitPercent", stored)
                .unwrap();
            let profile = load_optimization_profile(&store, LaunchClientProfile::Normal);
            assert_eq!(
                profile.experimental.job_cpu_limit_percent, expected,
                "stored {}",
                stored
            );
        }
    }

    #[test]
    fn load_optimization_profile_clamps_the_memory_limit() {
        let store = settings("clampmem");
        for (stored, expected) in [
            ("0", 256u64),
            ("-1", 256),
            ("255", 256),
            ("256", 256),
            ("4096", 4096),
            ("32768", 32768),
            ("99999999", 32768),
        ] {
            store
                .set("Optimization", "NormalJobMemoryLimitMb", stored)
                .unwrap();
            let profile = load_optimization_profile(&store, LaunchClientProfile::Normal);
            assert_eq!(
                profile.experimental.job_memory_limit_mb, expected,
                "stored {}",
                stored
            );
        }
    }

    #[test]
    fn load_optimization_profile_falls_back_to_the_default_for_an_unparsable_number() {
        let store = settings("badnumber");
        store
            .set("Optimization", "NormalProcessPolicyDelayMs", "soon")
            .unwrap();
        store
            .set("Optimization", "NormalJobMemoryLimitMb", "lots")
            .unwrap();

        let profile = load_optimization_profile(&store, LaunchClientProfile::Normal);
        assert_eq!(profile.process.delay_ms, 1500);
        assert_eq!(profile.experimental.job_memory_limit_mb, 2048);
    }

    #[test]
    fn load_optimization_profile_carries_the_experimental_toggles_through() {
        let store = settings("experimental");
        store
            .set("Optimization", "BottingPlayerEnableFastFlags", "true")
            .unwrap();
        store
            .set(
                "Optimization",
                "BottingPlayerFastFlagsJson",
                r#"{"FFlagDebugSkyGray":"True"}"#,
            )
            .unwrap();
        store
            .set("Optimization", "BottingPlayerEnableJobCpuLimit", "true")
            .unwrap();
        store
            .set("Optimization", "BottingPlayerEnableJobMemoryLimit", "true")
            .unwrap();

        let profile = load_optimization_profile(&store, LaunchClientProfile::BottingPlayer);
        assert!(profile.experimental.enable_fast_flags);
        assert_eq!(
            profile.experimental.fast_flags_json,
            r#"{"FFlagDebugSkyGray":"True"}"#
        );
        assert!(profile.experimental.enable_job_cpu_limit);
        assert!(profile.experimental.enable_job_memory_limit);
    }

    // ── fast flag allowlist ────────────────────────────────────────────────

    /// A lista oficial do Roblox ("Allowlist for local client configuration
    /// via Fast Flags", DevForum, 29/09/2025). Até 28/10/2026 o app aceitava
    /// oito chaves que o cliente ignora e recusava nove das oficiais.
    #[test]
    fn the_fastflag_allowlist_is_roblox_official_list() {
        let mut ours: Vec<&str> = WINDOWS_FASTFLAG_ALLOWLIST.to_vec();
        ours.sort();
        let mut official = vec![
            "DFIntCSGLevelOfDetailSwitchingDistance",
            "DFIntCSGLevelOfDetailSwitchingDistanceL12",
            "DFIntCSGLevelOfDetailSwitchingDistanceL23",
            "DFIntCSGLevelOfDetailSwitchingDistanceL34",
            "FFlagHandleAltEnterFullscreenManually",
            "DFFlagTextureQualityOverrideEnabled", // liga a troca de qualidade de textura
            "DFIntTextureQualityOverride", // o nível usado quando ela está ligada
            "FIntDebugForceMSAASamples",
            "DFFlagDisableDPIScale",
            "FFlagDebugGraphicsPreferD3D11",
            "FFlagDebugSkyGray", // céu cinza, sem textura
            "DFFlagDebugPauseVoxelizer", // pausa o voxelizador de luz
            "DFIntDebugFRMQualityLevelOverride",
            "FIntFRMMaxGrassDistance",
            "FIntFRMMinGrassDistance",
            "FFlagDebugGraphicsPreferVulkan",
            "FFlagDebugGraphicsPreferOpenGL",
            "FIntGrassMovementReducedMotionFactor",
        ];
        official.sort();
        assert_eq!(ours, official);
    }

    /// No launch, chave fora da lista sai e as outras valem (antes uma chave
    /// errada derrubava o JSON inteiro em silêncio). Nenhuma chave de fora
    /// chega ao cliente.
    #[test]
    fn at_launch_unlisted_keys_are_dropped_and_the_rest_still_applies() {
        let (flags, ignored) = split_allowlisted_fast_flags_json(
            r#"{"FFlagDebugSkyGray":true,"DFIntTaskSchedulerTargetFps":999,"DFIntRenderShadowIntensity":0}"#,
        )
        .unwrap();
        assert_eq!(flags.len(), 1);
        assert_eq!(flags["FFlagDebugSkyGray"], true);
        assert_eq!(ignored, vec!["DFIntRenderShadowIntensity".to_string(), "DFIntTaskSchedulerTargetFps".to_string()]);
        // Texto que não é um objeto continua sendo erro; JSON quebrado só perde a entrada quebrada.
        assert!(split_allowlisted_fast_flags_json("[1]").is_err());
        assert!(split_allowlisted_fast_flags_json("{not json").unwrap().0.is_empty());
    }

    // ── leitura tolerante das FastFlags (09/12/2026) ────────────────────────

    fn read(raw: &str) -> FastFlagsRead {
        read_allowlisted_fast_flags(raw)
    }

    #[test]
    fn a_json_with_one_broken_entry_and_two_good_applies_the_two_good() {
        let r = read(r#"{"FFlagDebugSkyGray": "True", "FIntDebugForceMSAASamples": tru, "DFFlagDisableDPIScale": "False"}"#);
        assert_eq!(r.fatal, None);
        assert_eq!(r.accepted.len(), 2, "{r:?}");
        assert_eq!(r.accepted["FFlagDebugSkyGray"], "True");
        assert_eq!(r.accepted["DFFlagDisableDPIScale"], "False");
        assert_eq!(
            r.dropped,
            vec![DroppedFastFlag { name: "FIntDebugForceMSAASamples".into(), reason: FlagDropReason::InvalidValue }]
        );
        // Um pedaço que nem lê também cai sozinho.
        let r = read(r#"{"FFlagDebugSkyGray": "True", garbage here, "DFFlagDisableDPIScale": "False"}"#);
        assert_eq!(r.accepted.len(), 2, "{r:?}");
        assert_eq!(r.dropped, vec![DroppedFastFlag { name: "garbage here".into(), reason: FlagDropReason::Unreadable }]);
    }

    #[test]
    fn a_forbidden_flag_in_the_middle_does_not_drop_the_others() {
        let r = read(r#"{"FFlagDebugSkyGray": "True", "DFIntTaskSchedulerTargetFps": 30, "DFFlagDisableDPIScale": "True"}"#);
        assert_eq!(r.accepted.len(), 2, "{r:?}");
        assert!(r.accepted.contains_key("FFlagDebugSkyGray") && r.accepted.contains_key("DFFlagDisableDPIScale"));
        assert_eq!(
            r.dropped,
            vec![DroppedFastFlag { name: "DFIntTaskSchedulerTargetFps".into(), reason: FlagDropReason::NotAllowlisted }]
        );
    }

    #[test]
    fn the_tolerant_read_accepts_trailing_commas_and_comments() {
        let r = read("{
  // sky
  \"FFlagDebugSkyGray\": \"True\", /* dpi */
  \"DFFlagDisableDPIScale\": true,
}");
        assert_eq!(r.fatal, None);
        assert_eq!(r.accepted.len(), 2, "{r:?}");
        assert!(r.dropped.is_empty(), "{r:?}");
        // `//` dentro de um texto não é comentário.
        let r = read(r#"{"FFlagDebugSkyGray": "http://x"}"#);
        assert_eq!(r.accepted["FFlagDebugSkyGray"], "http://x");
    }

    #[test]
    fn a_duplicate_key_keeps_the_last_value_and_is_reported() {
        let r = read(r#"{"FFlagDebugSkyGray": "True", "FFlagDebugSkyGray": "False"}"#);
        assert_eq!(r.accepted["FFlagDebugSkyGray"], "False");
        assert_eq!(r.duplicates, vec!["FFlagDebugSkyGray".to_string()]);
    }

    #[test]
    fn a_nested_object_value_is_dropped_alone() {
        let r = read(r#"{"FFlagDebugSkyGray": {"a": [1, 2]}, "DFFlagDisableDPIScale": true}"#);
        assert_eq!(r.accepted.len(), 1, "{r:?}");
        assert!(r.accepted.contains_key("DFFlagDisableDPIScale"));
        assert_eq!(
            r.dropped,
            vec![DroppedFastFlag { name: "FFlagDebugSkyGray".into(), reason: FlagDropReason::InvalidValue }]
        );
    }

    #[test]
    fn an_empty_text_or_a_non_object_is_the_only_whole_failure() {
        assert!(read("").fatal.is_some());
        assert!(read("   
").fatal.is_some());
        assert!(read("[1, 2]").fatal.is_some());
        let empty_object = read("{}");
        assert_eq!(empty_object.fatal, None);
        assert!(empty_object.accepted.is_empty() && empty_object.dropped.is_empty());
        // Sem a chave de fechar, o que veio antes ainda vale.
        assert_eq!(read(r#"{"FFlagDebugSkyGray": "True""#).accepted.len(), 1);
    }

    #[test]
    fn the_fastflag_allowlist_has_no_duplicates() {
        let unique: std::collections::HashSet<&&str> =
            WINDOWS_FASTFLAG_ALLOWLIST.iter().collect();
        assert_eq!(unique.len(), WINDOWS_FASTFLAG_ALLOWLIST.len());
    }

    #[test]
    fn split_allowlisted_fast_flags_json_accepts_every_allowlisted_key() {
        let object: serde_json::Map<String, serde_json::Value> = WINDOWS_FASTFLAG_ALLOWLIST
            .iter()
            .map(|k| ((*k).to_string(), serde_json::json!("True")))
            .collect();
        let payload = serde_json::to_string(&object).unwrap();

        let (parsed, ignored) = split_allowlisted_fast_flags_json(&payload).expect("allowlisted payload");
        assert_eq!(parsed.len(), WINDOWS_FASTFLAG_ALLOWLIST.len());
        assert!(ignored.is_empty());
    }

    #[test]
    fn split_allowlisted_fast_flags_json_accepts_surrounding_whitespace() {
        let (parsed, _) =
            split_allowlisted_fast_flags_json("  \n {\"FFlagDebugSkyGray\": \"True\"} \t ")
                .expect("valid payload");
        assert_eq!(parsed["FFlagDebugSkyGray"], "True");
    }

    #[test]
    fn split_allowlisted_fast_flags_json_accepts_an_empty_object() {
        let (parsed, _) = split_allowlisted_fast_flags_json("{}").expect("empty object is valid");
        assert!(parsed.is_empty());
    }

    #[test]
    fn split_allowlisted_fast_flags_json_rejects_an_empty_payload() {
        for payload in ["", "   ", "\n\t"] {
            let err = split_allowlisted_fast_flags_json(payload).unwrap_err();
            assert_eq!(err, "The allowed FastFlags JSON is turned on but empty");
        }
    }

    #[test]
    fn split_allowlisted_fast_flags_json_tolerates_malformed_json() {
        // Quebrado só perde a entrada quebrada (09/12/2026): nada é erro do texto todo.
        let (flags, ignored) = split_allowlisted_fast_flags_json("{not json").expect("tolerant read");
        assert!(flags.is_empty() && ignored.is_empty());
    }

    #[test]
    fn split_allowlisted_fast_flags_json_rejects_a_non_object_document() {
        for payload in ["[]", "\"a string\"", "42", "null", "true"] {
            let err = split_allowlisted_fast_flags_json(payload).unwrap_err();
            assert_eq!(
                err, "The allowed FastFlags JSON has to be an object",
                "payload {}",
                payload
            );
        }
    }

    #[test]
    fn a_live_switch_to_full_speed_hands_power_throttling_back_to_windows() {
        // (0, 0) = "o Windows decide", como num processo que ninguém mexeu.
        assert_eq!(live_power_throttling_masks(&policy(false, false, false)), (0, 0));
        let both = PROCESS_POWER_THROTTLING_EXECUTION_SPEED
            | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
        assert_eq!(live_power_throttling_masks(&policy(false, true, true)), (both, both));
    }

    #[test]
    fn the_job_cpu_cap_is_switched_off_by_clearing_every_flag() {
        assert_eq!(job_cpu_cap_info(None), (0, 0));
        let (flags, rate) = job_cpu_cap_info(Some(30));
        assert_eq!(
            flags,
            JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP
        );
        // O Windows mede em centésimos de porcento.
        assert_eq!(rate, 3000);
        // Fora da faixa da tela (5–100) não passa.
        assert_eq!(job_cpu_cap_info(Some(0)).1, 500);
        assert_eq!(job_cpu_cap_info(Some(500)).1, 10000);
    }

    /// Controle de CPU (Session): peso e teto rígido são flags
    /// exclusivos do mesmo Job; `Off` limpa tudo.
    #[test]
    fn the_cpu_control_flags_are_weight_or_hard_cap_never_both() {
        assert_eq!(job_cpu_rate_flags(JobCpuRate::Off), (0, 0));
        let (flags, weight) = job_cpu_rate_flags(JobCpuRate::Weight(9));
        assert_eq!(flags, JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_WEIGHT_BASED);
        assert_eq!(weight, 9);
        assert_eq!(flags & JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP, 0);
        let (flags, rate) = job_cpu_rate_flags(JobCpuRate::HardCap(179));
        assert_eq!(flags, JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP);
        assert_eq!(rate, 179);
        assert_eq!(flags & JOB_OBJECT_CPU_RATE_CONTROL_WEIGHT_BASED, 0);
    }

    #[test]
    fn the_cpu_control_values_stay_in_the_range_windows_accepts() {
        assert_eq!(job_cpu_rate_flags(JobCpuRate::Weight(0)).1, 1);
        assert_eq!(job_cpu_rate_flags(JobCpuRate::Weight(42)).1, 9);
        assert_eq!(job_cpu_rate_flags(JobCpuRate::HardCap(0)).1, 1);
        assert_eq!(job_cpu_rate_flags(JobCpuRate::HardCap(20_000)).1, 10_000);
    }

    /// Um Job por cliente: trocar peso por teto (ou o contrário) reconfigura o
    /// que existe; criar só quando não há nenhum; desligar sem Job não faz nada.
    #[test]
    fn one_job_per_client_is_reconfigured_never_doubled() {
        assert_eq!(job_cpu_action(true, JobCpuRate::Weight(1)), JobCpuAction::Reconfigure);
        assert_eq!(job_cpu_action(true, JobCpuRate::HardCap(500)), JobCpuAction::Reconfigure);
        assert_eq!(job_cpu_action(true, JobCpuRate::Off), JobCpuAction::Reconfigure);
        assert_eq!(job_cpu_action(false, JobCpuRate::Weight(9)), JobCpuAction::Create);
        assert_eq!(job_cpu_action(false, JobCpuRate::HardCap(500)), JobCpuAction::Create);
        assert_eq!(job_cpu_action(false, JobCpuRate::Off), JobCpuAction::Nothing);
    }

    #[test]
    fn keys_outside_the_allowlist_never_reach_the_client() {
        // Security boundary: arbitrary fast flags must not reach the client.
        let (flags, ignored) = split_allowlisted_fast_flags_json(
            r#"{"FFlagDebugSkyGray":"True","FFlagArbitraryThing":"True","BadTwo":"2"}"#,
        )
        .unwrap();
        assert!(!flags.contains_key("FFlagArbitraryThing"));
        assert!(flags.contains_key("FFlagDebugSkyGray"));
        assert_eq!(ignored, vec!["BadTwo".to_string(), "FFlagArbitraryThing".to_string()]);
    }

    #[test]
    fn split_allowlisted_fast_flags_json_is_case_sensitive_about_key_names() {
        let (flags, ignored) = split_allowlisted_fast_flags_json(r#"{"fflagdebugskygray":"True"}"#).unwrap();
        assert!(flags.is_empty());
        assert_eq!(ignored, vec!["fflagdebugskygray".to_string()]);
    }
}

// Contrato do lote B04 (docs/gpl-rewrite/specs/B04-versions-windows-optimization.md, §12).
#[cfg(test)]
#[path = "__contract__/b04_optimization_contract_tests.rs"]
mod b04_optimization_contract_tests;

// Isolamento pré-launch (docs/features/isolation.md; especificação do
// comportamento em docs/gpl-rewrite/specs/B03-isolation.md).
//
// Antes de abrir o Roblox, apaga os rastros locais que o cliente deixa (cache,
// logs, a chave dele no HKCU, as pastas de instalação) e, se a pessoa pediu,
// troca o MachineGuid e o MAC por um PowerShell elevado. Três regras valem
// acima de tudo aqui:
//
// 1. Com qualquer cliente, launcher ou instalador do Roblox aberto, nada roda
//    (nem limpeza nem troca de identificador) e nenhum processo é fechado.
// 2. Falha vira aviso no log do launch; quem decide isso é o launch, este
//    arquivo só devolve o erro com o que já tinha sido feito.
// 3. O canal do Roblox não é escrito: a chave do HKCU é apagada inteira e o app
//    nunca a recria.

use std::path::Path;

// Outros arquivos de `platform::windows` (launch, avisos do launch, versão do
// Windows, versões) usam estes três nomes a partir daqui.
use tauri::Emitter;
use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;

/// Classe "Network adapters" do Windows: cada adaptador é uma subchave `0000`…
pub const NETWORK_ADAPTER_CLASS_GUID: &str = "{4D36E972-E325-11CE-BFC1-08002BE10318}";
/// Onde mora o MachineGuid (HKLM).
pub const MACHINE_GUID_KEY: &str = "SOFTWARE\\Microsoft\\Cryptography";
pub const MACHINE_GUID_VALUE: &str = "MachineGuid";
/// A chave do cliente no HKCU — a única que o app apaga direto.
pub const ROBLOX_HKCU_KEY: &str = "Software\\ROBLOX Corporation";
/// Teto da linha de comando do PowerShell elevado (o script viaja nela, nunca em disco).
const MAX_ELEVATED_PARAMETERS_CHARS: usize = 30_000;
/// Fast flags pendentes valem só para o isolamento que as guardou (D10).
const PENDING_FAST_FLAGS_MAX_AGE: Duration = Duration::from_secs(15 * 60);
const SCRIPT_PREAMBLE: &str = "$ErrorActionPreference = 'Stop'\n";

/// O quanto limpar antes do launch. Valor desconhecido vira `Off`: nunca se
/// apaga mais do que a pessoa escolheu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IsolationMode {
    #[default]
    Off,
    Light,
    Medium,
    Full,
}

impl IsolationMode {
    #[allow(clippy::should_implement_trait)]
    pub fn from_str(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "light" => IsolationMode::Light,
            "medium" => IsolationMode::Medium,
            "full" => IsolationMode::Full,
            _ => IsolationMode::Off,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            IsolationMode::Off => "off",
            IsolationMode::Light => "light",
            IsolationMode::Medium => "medium",
            IsolationMode::Full => "full",
        }
    }

    /// Medium e Full apagam a chave do HKCU.
    fn clears_registry(self) -> bool {
        matches!(self, IsolationMode::Medium | IsolationMode::Full)
    }
}

fn preserve_by_default() -> bool {
    true
}

/// As opções do `[Isolation]` do INI. No JSON, o que falta fica desligado,
/// menos as duas preservações, que ficam ligadas.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolationOptions {
    #[serde(default)]
    pub mode: IsolationMode,
    #[serde(default)]
    pub spoof_machine_guid: bool,
    #[serde(default)]
    pub spoof_mac: bool,
    #[serde(default)]
    pub target_adapter: String,
    #[serde(default)]
    pub include_studio: bool,
    #[serde(default = "preserve_by_default")]
    pub preserve_fast_flags: bool,
    #[serde(default = "preserve_by_default")]
    pub preserve_basic_settings: bool,
}

impl IsolationOptions {
    /// Há trabalho a fazer? Limpeza ligada ou alguma troca de identificador.
    pub fn does_anything(&self) -> bool {
        self.mode != IsolationMode::Off || self.spoof_machine_guid || self.spoof_mac
    }
}

/// O que um isolamento fez (vai para a tela no evento `isolation-report`).
/// `captured_*` são os valores reais lidos antes da troca: viram o backup do
/// INI. `failed_items` conta o que não deu para apagar (D5).
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolationReport {
    pub paths_cleaned: u32,
    pub bytes_freed: u64,
    pub machine_guid_rotated: bool,
    pub mac_rotated: bool,
    pub skipped_reason: Option<String>,
    pub captured_machine_guid: Option<String>,
    pub captured_network_address: Option<String>,
    pub captured_adapter_subkey: Option<String>,
    pub failed_items: u32,
}

/// A prévia ("Preview what gets wiped"): o que existe e seria apagado.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolationDryRunReport {
    pub paths: Vec<String>,
    pub registry_keys: Vec<String>,
}

/// Erro do isolamento com o que já tinha sido feito até ali (o launch guarda
/// os identificadores capturados mesmo assim).
#[derive(Debug)]
pub struct IsolationFailure {
    pub message: String,
    pub partial: IsolationReport,
}

impl From<String> for IsolationFailure {
    fn from(message: String) -> Self {
        IsolationFailure { message, partial: IsolationReport::default() }
    }
}

impl From<&str> for IsolationFailure {
    fn from(message: &str) -> Self {
        IsolationFailure::from(message.to_string())
    }
}

/// Um adaptador de rede como está na classe de adaptadores do registro.
#[derive(Debug, Clone, Serialize)]
pub struct AdapterInfo {
    pub subkey: String,
    pub description: String,
    pub current_mac: Option<String>,
    pub net_cfg_instance_id: Option<String>,
}

/// Payload do evento `isolation-progress` (cartão de progresso da tela).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IsolationProgress<'a> {
    stage: &'a str,
    message: &'a str,
    paths_cleaned: u32,
    bytes_freed: u64,
    finished: bool,
}

fn emit_progress(app: &tauri::AppHandle, stage: &str, message: &str, so_far: &IsolationReport, finished: bool) {
    let payload = IsolationProgress {
        stage,
        message,
        paths_cleaned: so_far.paths_cleaned,
        bytes_freed: so_far.bytes_freed,
        finished,
    };
    let _ = app.emit("isolation-progress", payload);
}

// ── quem está aberto ─────────────────────────────────────────────────────────

/// Quantos clientes do jogo e quantos launchers/instaladores do Roblox estão
/// abertos agora: `(clients, launchers)`. É a leitura que decide o pulo do
/// isolamento e o portão das ferramentas de limpeza (`commands/cleanup.rs`).
/// O `apply_pre_launch` segue com a contagem inline: os testes de contrato o
/// leem como texto, e o caminho do launch não muda por causa da limpeza.
pub fn roblox_open_counts() -> (usize, usize) {
    let clients = get_roblox_pids().len();
    let mut launcher_pids = find_pids_for_exes(&["RobloxPlayerLauncher.exe"]);
    launcher_pids.extend(find_roblox_installers().into_iter().map(|(pid, _)| pid));
    launcher_pids.sort_unstable();
    launcher_pids.dedup();
    (clients, launcher_pids.len())
}

/// Por que o isolamento não roda agora (com o Roblox aberto agora), ou `None`
/// se pode rodar. Mesma regra do passo do launch, aberta para as ferramentas de limpeza.
pub fn current_isolation_skip_reason() -> Option<String> {
    let (clients, launchers) = roblox_open_counts();
    isolation_skip_reason(clients, launchers)
}

/// Por que o isolamento não roda agora, ou `None` se pode rodar. `clients` são
/// janelas do jogo; `launchers` são o launcher e o instalador do Roblox.
fn isolation_skip_reason(clients: usize, launchers: usize) -> Option<String> {
    match (clients, launchers) {
        (0, 0) => None,
        (1, _) => Some(
            "1 Roblox client is open. Isolation only runs with no client open, so it was skipped to keep them playing."
                .to_string(),
        ),
        (0, _) => Some("The Roblox launcher is running. Isolation was skipped so it is not interrupted.".to_string()),
        (many, _) => Some(format!(
            "{many} Roblox clients are open. Isolation only runs with no client open, so it was skipped to keep them playing."
        )),
    }
}

// ── apagar ───────────────────────────────────────────────────────────────────

fn env_dir(name: &str) -> Option<std::path::PathBuf> {
    std::env::var_os(name).filter(|value| !value.is_empty()).map(std::path::PathBuf::from)
}

/// Tamanho somado de um arquivo ou de uma árvore, sem seguir links. Caminho
/// que não existe = 0.
fn dir_size(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.file_type().is_symlink() {
        return 0;
    }
    if !meta.is_dir() {
        return meta.len();
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    entries.flatten().map(|entry| dir_size(&entry.path())).sum()
}

/// Apaga um arquivo ou uma pasta inteira (sem lixeira) e conta no relatório.
/// Com `listing`, só anota o caminho (prévia) e não apaga nada. O que não existe
/// é ignorado; o que não sai conta em `failed_items` (D5).
fn wipe_path(path: &Path, report: &mut IsolationReport, listing: Option<&mut Vec<String>>) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    if let Some(list) = listing {
        list.push(path.display().to_string());
        return;
    }
    let link = meta.file_type().is_symlink();
    let size = if link { 0 } else { dir_size(path) };
    let gone = if link {
        // Link ou junção: some o atalho, nunca o que ele aponta.
        std::fs::remove_dir(path).or_else(|_| std::fs::remove_file(path))
    } else if meta.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
    match gone {
        Ok(()) => {
            report.paths_cleaned += 1;
            report.bytes_freed += size;
        }
        Err(_) => report.failed_items += 1,
    }
}

/// Cada entrada de `dir` cujo nome começa com `prefix` (sem caixa). Pasta que
/// não abre não é erro.
fn wipe_glob_in_dir(dir: &Path, prefix: &str, report: &mut IsolationReport, mut listing: Option<&mut Vec<String>>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let wanted = prefix.to_lowercase();
    let mut matches: Vec<std::path::PathBuf> = entries
        .flatten()
        .filter(|item| item.file_name().to_string_lossy().to_lowercase().starts_with(&wanted))
        .map(|item| item.path())
        .collect();
    matches.sort();
    for target in matches {
        wipe_path(&target, report, listing.as_deref_mut());
    }
}

/// Dentro da pasta das versões instaladas pelo app? Essas nunca são apagadas.
fn is_under_ram_managed(path: &Path) -> bool {
    crate::data::versions::ram_managed_versions_root().is_some_and(|root| path.starts_with(&root))
}

/// Light: cache HTTP e logs do Roaming, `%TEMP%\Roblox*` e o prefetch do
/// cliente e do crash handler.
fn wipe_light(report: &mut IsolationReport, mut listing: Option<&mut Vec<String>>) {
    if let Some(roaming) = env_dir("APPDATA") {
        let roblox = roaming.join("Roblox");
        wipe_path(&roblox.join("http"), report, listing.as_deref_mut());
        wipe_path(&roblox.join("logs"), report, listing.as_deref_mut());
    }
    if let Some(temp) = env_dir("TEMP") {
        wipe_glob_in_dir(&temp, "Roblox", report, listing.as_deref_mut());
    }
    let windows_dir = env_dir("SystemRoot").unwrap_or_else(|| std::path::PathBuf::from("C:\\Windows"));
    let prefetch = windows_dir.join("Prefetch");
    if prefetch.is_dir() {
        for prefix in ["ROBLOXPLAYERBETA.EXE-", "ROBLOXCRASHHANDLER.EXE-"] {
            wipe_glob_in_dir(&prefetch, prefix, report, listing.as_deref_mut());
        }
    }
}

/// Medium: a chave do cliente no HKCU, inteira (canal junto). Nunca recriada.
fn delete_hkcu_roblox(report: &mut IsolationReport, listing: Option<&mut Vec<String>>) {
    use windows_sys::Win32::System::Registry::{RegDeleteTreeW, HKEY_CURRENT_USER};
    if let Some(list) = listing {
        list.push(format!("HKCU\\{}", ROBLOX_HKCU_KEY));
        return;
    }
    let key = encode_wide(ROBLOX_HKCU_KEY);
    // SAFETY: caminho UTF-16 terminado em NUL, vivo durante a chamada.
    let status = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, key.as_ptr()) };
    if status == 0 {
        report.paths_cleaned += 1;
    } else if status != ERROR_FILE_NOT_FOUND {
        report.failed_items += 1;
    }
}

/// Full: Downloads, Logs e cada versão instalada do Roblox (fora as do app e,
/// sem `include_studio`, as do Studio), o ProgramData e o que Bloxstrap,
/// Fishstrap e Voidstrap guardam.
fn wipe_full_versions(include_studio: bool, report: &mut IsolationReport, mut listing: Option<&mut Vec<String>>) {
    let local = env_dir("LOCALAPPDATA");
    // (pasta Versions, se protege as versões do app)
    let mut version_roots: Vec<(std::path::PathBuf, bool)> = Vec::new();
    if let Some(local) = &local {
        let roblox = local.join("Roblox");
        wipe_path(&roblox.join("Downloads"), report, listing.as_deref_mut());
        wipe_path(&roblox.join("Logs"), report, listing.as_deref_mut());
        version_roots.push((roblox.join("Versions"), true));
    }
    for program_files in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = env_dir(program_files) {
            version_roots.push((base.join("Roblox").join("Versions"), true));
        }
    }
    if let Some(data) = env_dir("PROGRAMDATA") {
        wipe_path(&data.join("Roblox"), report, listing.as_deref_mut());
    }
    if let Some(local) = &local {
        for launcher in ["Bloxstrap", "Fishstrap", "Voidstrap"] {
            let home = local.join(launcher);
            if !home.is_dir() {
                continue;
            }
            wipe_path(&home.join("Logs"), report, listing.as_deref_mut());
            wipe_path(&home.join("Downloads"), report, listing.as_deref_mut());
            version_roots.push((home.join("Versions"), false));
        }
    }
    let mut doomed: Vec<std::path::PathBuf> = Vec::new();
    for (root, guard_app_versions) in version_roots {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        let mut builds: Vec<std::path::PathBuf> =
            entries.flatten().map(|entry| entry.path()).filter(|path| path.is_dir()).collect();
        builds.sort();
        for build in builds {
            if guard_app_versions && is_under_ram_managed(&build) {
                continue;
            }
            let studio = build.join("RobloxStudioBeta.exe").exists();
            if studio && !include_studio {
                continue;
            }
            doomed.push(build);
        }
    }
    // A build que o Play do site abre sai só depois de o handler ir para uma
    // que fica (as do app); sem nenhuma, ela fica (protocol_handler.rs).
    let allowed = if listing.is_some() {
        let kept = roblox_builds_kept_by_handler_preview(&doomed);
        doomed.iter().filter(|b| !kept.contains(b)).cloned().collect()
    } else {
        roblox_builds_safe_to_delete(&doomed)
    };
    for build in allowed {
        wipe_path(&build, report, listing.as_deref_mut());
    }
}

// ── o que o Full guarda e devolve ────────────────────────────────────────────

/// As fast flags de uma versão, lidas antes do wipe.
struct FastFlagCopy {
    version: String,
    bytes: Vec<u8>,
    modified: SystemTime,
}

fn isolation_backup_dir() -> Option<std::path::PathBuf> {
    env_dir("LOCALAPPDATA").map(|local| local.join("Roblox Account Manager").join("IsolationBackup"))
}

fn pending_fast_flags_path() -> Option<std::path::PathBuf> {
    isolation_backup_dir().map(|dir| dir.join("PendingFastFlags.json"))
}

fn roblox_local_dir() -> Option<std::path::PathBuf> {
    env_dir("LOCALAPPDATA").map(|local| local.join("Roblox"))
}

/// O `ClientAppSettings.json` de cada versão do Roblox (as do app ficam de fora).
fn backup_fast_flags() -> Vec<FastFlagCopy> {
    let Some(versions) = roblox_local_dir().map(|roblox| roblox.join("Versions")) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(&versions) else {
        return Vec::new();
    };
    let mut copies = Vec::new();
    for entry in entries.flatten() {
        let build = entry.path();
        if !build.is_dir() || is_under_ram_managed(&build) {
            continue;
        }
        let file = build.join("ClientSettings").join("ClientAppSettings.json");
        let Ok(bytes) = std::fs::read(&file) else {
            continue;
        };
        let modified = std::fs::metadata(&file).and_then(|meta| meta.modified()).unwrap_or(UNIX_EPOCH);
        copies.push(FastFlagCopy { version: entry.file_name().to_string_lossy().into_owned(), bytes, modified });
    }
    copies
}

/// Grava as cópias desta rodada em `dir`, apaga as das rodadas anteriores
/// (D10) e põe a mais recente como pendente. Devolve o caminho da pendente.
fn store_fast_flag_backups(dir: &Path, copies: &[FastFlagCopy]) -> Option<std::path::PathBuf> {
    const SUFFIX: &str = "-ClientAppSettings.json";
    let newest = copies.iter().max_by_key(|copy| copy.modified)?;
    std::fs::create_dir_all(dir).ok()?;
    let this_round: Vec<String> = copies.iter().map(|copy| format!("{}{SUFFIX}", copy.version)).collect();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for old in entries.flatten() {
            let old_name = old.file_name().to_string_lossy().to_string();
            if old_name.ends_with(SUFFIX) && !this_round.contains(&old_name) && old.path().is_file() {
                let _ = std::fs::remove_file(old.path());
            }
        }
    }
    for (copy, name) in copies.iter().zip(&this_round) {
        let _ = std::fs::write(dir.join(name), &copy.bytes);
    }
    let pending = dir.join("PendingFastFlags.json");
    replace_file_contents(&pending, &newest.bytes).ok()?;
    Some(pending)
}

/// Troca o conteúdo de `path` de uma vez (arquivo `.tmp` ao lado e troca), e
/// só se mudou. `Ok(true)` = gravou (D11).
fn replace_file_contents(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::read(path).is_ok_and(|current| current == bytes) {
        return Ok(false);
    }
    let mut staging = path.as_os_str().to_owned();
    staging.push(".tmp");
    let staging = std::path::PathBuf::from(staging);
    std::fs::write(&staging, bytes)?;
    if let Err(error) = crate::data::versions::atomic_replace_io(&staging, path) {
        let _ = std::fs::remove_file(&staging);
        return Err(error);
    }
    Ok(true)
}

fn basic_settings_path() -> Option<std::path::PathBuf> {
    roblox_local_dir().map(|roblox| roblox.join("GlobalBasicSettings_13.xml"))
}

fn backup_basic_settings() -> Option<Vec<u8>> {
    std::fs::read(basic_settings_path()?).ok()
}

/// Devolve o `GlobalBasicSettings_13.xml` lido antes do wipe.
fn restore_basic_settings(bytes: &[u8]) {
    let Some(path) = basic_settings_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = replace_file_contents(&path, bytes);
}

/// Pendente mais velha que o prazo é de um isolamento antigo (D10).
fn pending_is_stale(written: SystemTime, now: SystemTime) -> bool {
    now.duration_since(written).is_ok_and(|age| age > PENDING_FAST_FLAGS_MAX_AGE)
}

pub fn has_pending_fast_flags() -> bool {
    pending_fast_flags_path().is_some_and(|path| path.is_file())
}

/// Põe as fast flags pendentes na versão `build_dir`. Sem pendente, ou com uma
/// velha demais (que é apagada), devolve `false`.
pub fn apply_pending_fast_flags_to(build_dir: &Path) -> bool {
    match pending_fast_flags_path() {
        Some(pending) => move_pending_fast_flags(&pending, build_dir, SystemTime::now()),
        None => false,
    }
}

fn move_pending_fast_flags(pending: &Path, build_dir: &Path, now: SystemTime) -> bool {
    let Ok(meta) = std::fs::metadata(pending) else {
        return false;
    };
    if meta.modified().is_ok_and(|written| pending_is_stale(written, now)) {
        let _ = std::fs::remove_file(pending);
        return false;
    }
    let Ok(bytes) = std::fs::read(pending) else {
        return false;
    };
    let settings_dir = build_dir.join("ClientSettings");
    if std::fs::create_dir_all(&settings_dir).is_err() {
        return false;
    }
    if replace_file_contents(&settings_dir.join("ClientAppSettings.json"), &bytes).is_err() {
        return false;
    }
    let _ = std::fs::remove_file(pending);
    true
}

// ── MachineGuid e MAC ───────────────────────────────────────────────────────

/// Chave do registro aberta só para leitura; fecha ao sair de escopo.
struct ReadOnlyKey(windows_sys::Win32::System::Registry::HKEY);

impl ReadOnlyKey {
    fn local_machine(path: &str) -> Option<Self> {
        use windows_sys::Win32::System::Registry::KEY_WOW64_64KEY;
        Self::open_under(HKEY_LOCAL_MACHINE, path, KEY_READ | KEY_WOW64_64KEY)
    }

    fn subkey(&self, name: &str) -> Option<Self> {
        Self::open_under(self.0, name, KEY_READ)
    }

    fn open_under(parent: windows_sys::Win32::System::Registry::HKEY, path: &str, access: u32) -> Option<Self> {
        let wide = encode_wide(path);
        let mut opened: windows_sys::Win32::System::Registry::HKEY = std::ptr::null_mut();
        // SAFETY: caminho terminado em NUL; a chave aberta fica com o `ReadOnlyKey`.
        let status = unsafe { RegOpenKeyExW(parent, wide.as_ptr(), 0, access, &mut opened) };
        (status == 0).then_some(ReadOnlyKey(opened))
    }

    /// Um valor REG_SZ; qualquer outro tipo (ou ausência) = `None`.
    fn string_value(&self, name: &str) -> Option<String> {
        let wide = encode_wide(name);
        let mut kind = 0u32;
        let mut byte_len = 0u32;
        // SAFETY: primeira chamada só mede o valor.
        let measured = unsafe {
            RegQueryValueExW(self.0, wide.as_ptr(), std::ptr::null_mut(), &mut kind, std::ptr::null_mut(), &mut byte_len)
        };
        if measured != 0 || kind != REG_SZ {
            return None;
        }
        let mut units = vec![0u16; (byte_len as usize).div_ceil(2) + 1];
        let mut capacity = (units.len() * 2) as u32;
        // SAFETY: `units` tem `capacity` bytes.
        let read = unsafe {
            RegQueryValueExW(
                self.0,
                wide.as_ptr(),
                std::ptr::null_mut(),
                &mut kind,
                units.as_mut_ptr().cast::<u8>(),
                &mut capacity,
            )
        };
        if read != 0 || kind != REG_SZ {
            return None;
        }
        let end = units.iter().position(|unit| *unit == 0).unwrap_or(units.len());
        Some(String::from_utf16_lossy(&units[..end]))
    }

    fn subkey_names(&self) -> Vec<String> {
        use windows_sys::Win32::System::Registry::RegEnumKeyExW;
        let mut names = Vec::new();
        let mut buffer = [0u16; 256];
        let mut index = 0u32;
        loop {
            let mut len = buffer.len() as u32;
            // SAFETY: buffer e o tamanho dele; chave aberta.
            let status = unsafe {
                RegEnumKeyExW(
                    self.0,
                    index,
                    buffer.as_mut_ptr(),
                    &mut len,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            };
            if status != 0 {
                return names;
            }
            names.push(String::from_utf16_lossy(&buffer[..len as usize]));
            index += 1;
        }
    }
}

impl Drop for ReadOnlyKey {
    fn drop(&mut self) {
        // SAFETY: chave aberta por `open_under`.
        unsafe { RegCloseKey(self.0) };
    }
}

/// Um REG_SZ de qualquer chave (`root` é o HKEY raiz como inteiro, ex.
/// `HKEY_CURRENT_USER as isize`). Só leitura.
fn read_string_value(root: isize, path: &str, name: &str) -> Option<String> {
    ReadOnlyKey::open_under(root as windows_sys::Win32::System::Registry::HKEY, path, KEY_READ)?.string_value(name)
}

fn read_machine_guid() -> Option<String> {
    ReadOnlyKey::local_machine(MACHINE_GUID_KEY)?
        .string_value(MACHINE_GUID_VALUE)
        .filter(|guid| !guid.trim().is_empty())
}

/// Os adaptadores de rede da classe de adaptadores, na ordem do registro, sem
/// os pseudo-adaptadores do Windows.
pub fn list_network_adapters() -> Result<Vec<AdapterInfo>, String> {
    let class_path = format!("SYSTEM\\CurrentControlSet\\Control\\Class\\{}", NETWORK_ADAPTER_CLASS_GUID);
    let Some(class_key) = ReadOnlyKey::local_machine(&class_path) else {
        return Err("Could not open network adapter class registry key".to_string());
    };
    let hidden = ["wan miniport", "kernel debugger", "microsoft hosted network", "packet scheduler"];
    let mut adapters = Vec::new();
    for subkey in class_key.subkey_names() {
        if !is_valid_adapter_subkey(&subkey) {
            continue;
        }
        let Some(entry) = class_key.subkey(&subkey) else {
            continue;
        };
        let Some(description) = entry.string_value("DriverDesc") else {
            continue;
        };
        let lowered = description.to_lowercase();
        if hidden.iter().any(|pattern| lowered.contains(pattern)) {
            continue;
        }
        adapters.push(AdapterInfo {
            current_mac: entry.string_value("NetworkAddress"),
            net_cfg_instance_id: entry.string_value("NetCfgInstanceId"),
            subkey,
            description,
        });
    }
    Ok(adapters)
}

/// O adaptador que recebe o MAC novo: o escolhido na tela (subkey, descrição
/// ou NetCfgInstanceId), senão o primeiro que não é virtual nem loopback,
/// senão o primeiro.
fn select_adapter<'a>(adapters: &'a [AdapterInfo], preference: &str) -> Option<&'a AdapterInfo> {
    let wanted = preference.trim();
    if !wanted.is_empty() {
        let picked = adapters.iter().find(|adapter| {
            adapter.subkey == wanted
                || adapter.description.eq_ignore_ascii_case(wanted)
                || adapter.net_cfg_instance_id.as_deref().is_some_and(|id| id.eq_ignore_ascii_case(wanted))
        });
        if picked.is_some() {
            return picked;
        }
    }
    adapters
        .iter()
        .find(|adapter| {
            let lowered = adapter.description.to_lowercase();
            !lowered.contains("virtual") && !lowered.contains("loopback")
        })
        .or_else(|| adapters.first())
}

fn is_valid_machine_guid(text: &str) -> bool {
    let groups: Vec<&str> = text.split('-').collect();
    text.len() == 36
        && groups.iter().map(|group| group.len()).eq([8usize, 4, 4, 4, 12])
        && groups.iter().all(|group| group.chars().all(|c| c.is_ascii_hexdigit()))
}

fn is_valid_mac_hex(text: &str) -> bool {
    text.len() == 12 && text.chars().all(|c| c.is_ascii_hexdigit())
}

fn is_valid_adapter_subkey(text: &str) -> bool {
    text.len() == 4 && text.chars().all(|c| c.is_ascii_digit())
}

/// Bytes do gerador aleatório do sistema.
fn system_random<const N: usize>() -> Result<[u8; N], String> {
    use windows_sys::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};
    let mut bytes = [0u8; N];
    // SAFETY: buffer de N bytes; sem algoritmo explícito (o preferido do sistema).
    let status = unsafe {
        BCryptGenRandom(std::ptr::null_mut(), bytes.as_mut_ptr(), N as u32, BCRYPT_USE_SYSTEM_PREFERRED_RNG)
    };
    if status != 0 {
        return Err(format!("BCryptGenRandom failed with NTSTATUS 0x{:08X}", status as u32));
    }
    Ok(bytes)
}

/// MAC unicast administrado localmente (2º dígito 2, 6, A ou E), em 12 hex maiúsculos.
fn new_random_mac() -> Result<String, String> {
    let mut bytes = system_random::<6>()?;
    bytes[0] = (bytes[0] & 0xFE) | 0x02;
    Ok(bytes.iter().map(|byte| format!("{byte:02X}")).collect())
}

/// GUID versão 4 (variante RFC 4122), minúsculo, sem chaves.
fn new_random_machine_guid() -> Result<String, String> {
    let mut bytes = system_random::<16>()?;
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32]))
}

fn adapter_registry_path(subkey: &str) -> String {
    format!("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{}\\{}", NETWORK_ADAPTER_CLASS_GUID, subkey)
}

fn machine_guid_line(guid: &str) -> String {
    format!("Set-ItemProperty -Path 'HKLM:\\{MACHINE_GUID_KEY}' -Name '{MACHINE_GUID_VALUE}' -Value '{guid}'\n")
}

/// Acha o adaptador pela descrição do driver e o desliga e religa (o Windows
/// lê o `NetworkAddress` novo ao religar). Com `renew_lease`, renova o DHCP só
/// desse adaptador (D3) — nunca de todos.
fn adapter_bounce_lines(registry_path: &str, renew_lease: bool) -> String {
    let mut lines = String::new();
    lines.push_str("$adapterDescription = $null\n");
    lines.push_str(&format!(
        "try {{ $adapterDescription = (Get-ItemProperty -Path '{registry_path}' -ErrorAction Stop).DriverDesc }} catch {{}}\n"
    ));
    lines.push_str("$netAdapter = $null\n");
    lines.push_str(
        "if ($adapterDescription) { try { $netAdapter = Get-NetAdapter -InterfaceDescription $adapterDescription -ErrorAction Stop | Select-Object -First 1 } catch {} }\n",
    );
    lines.push_str("if ($netAdapter) {\n");
    lines.push_str("  try { Disable-NetAdapter -Name $netAdapter.Name -Confirm:$false -ErrorAction Stop } catch {}\n");
    lines.push_str("  try { Start-Sleep -Milliseconds 600 } catch {}\n");
    lines.push_str("  try { Enable-NetAdapter -Name $netAdapter.Name -Confirm:$false -ErrorAction Stop } catch {}\n");
    if renew_lease {
        lines.push_str("  try { ipconfig /release \"$($netAdapter.Name)\" | Out-Null } catch {}\n");
        lines.push_str("  try { ipconfig /renew \"$($netAdapter.Name)\" | Out-Null } catch {}\n");
    }
    lines.push_str("}\n");
    lines
}

/// O script que troca os identificadores. Só valores validados entram, e só
/// nos dois lugares do registro que a troca usa.
fn build_spoof_script(
    opts: &IsolationOptions,
    new_machine_guid: Option<&str>,
    adapter_subkey: Option<&str>,
    new_mac: Option<&str>,
) -> Result<String, String> {
    let mut script = String::from(SCRIPT_PREAMBLE);
    if opts.spoof_machine_guid {
        if let Some(guid) = new_machine_guid {
            if !is_valid_machine_guid(guid) {
                return Err("Refusing to run spoof script: generated MachineGuid is not a valid GUID".to_string());
            }
            script.push_str(&machine_guid_line(guid));
        }
    }
    if opts.spoof_mac {
        if let (Some(subkey), Some(mac)) = (adapter_subkey, new_mac) {
            if !is_valid_adapter_subkey(subkey) {
                return Err("Refusing to run spoof script: adapter subkey is not a 4-digit identifier".to_string());
            }
            if !is_valid_mac_hex(mac) {
                return Err("Refusing to run spoof script: generated MAC is not 12 hex characters".to_string());
            }
            let registry_path = adapter_registry_path(subkey);
            script.push_str(&format!(
                "Set-ItemProperty -Path '{registry_path}' -Name 'NetworkAddress' -Value '{mac}'\n"
            ));
            script.push_str(&adapter_bounce_lines(&registry_path, true));
        }
    }
    Ok(script)
}

/// O script que devolve os identificadores guardados no INI. MAC guardado
/// vazio ou inválido = o adaptador não tinha `NetworkAddress`: tira o valor.
fn build_restore_script(
    machine_guid: Option<&str>,
    adapter_subkey: Option<&str>,
    network_address: Option<&str>,
) -> Result<String, String> {
    let mut script = String::from(SCRIPT_PREAMBLE);
    if let Some(guid) = machine_guid {
        if !is_valid_machine_guid(guid) {
            return Err("Refusing to run restore script: stored MachineGuid backup is not a valid GUID".to_string());
        }
        script.push_str(&machine_guid_line(guid));
    }
    if let Some(subkey) = adapter_subkey {
        if !is_valid_adapter_subkey(subkey) {
            return Err("Refusing to run restore script: stored adapter subkey is not a 4-digit identifier".to_string());
        }
        let registry_path = adapter_registry_path(subkey);
        match network_address.map(str::trim).filter(|mac| is_valid_mac_hex(mac)) {
            Some(mac) => script.push_str(&format!(
                "Set-ItemProperty -Path '{registry_path}' -Name 'NetworkAddress' -Value '{mac}'\n"
            )),
            None => script.push_str(&format!(
                "try {{ Remove-ItemProperty -Path '{registry_path}' -Name 'NetworkAddress' -ErrorAction Stop }} catch {{}}\n"
            )),
        }
        script.push_str(&adapter_bounce_lines(&registry_path, false));
    }
    Ok(script)
}

/// Base64 padrão (RFC 4648), com `=`.
fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let packed = group.iter().enumerate().fold(0u32, |acc, (i, byte)| acc | (u32::from(*byte) << (16 - 8 * i)));
        for slot in 0..4 {
            if slot <= group.len() {
                let index = (packed >> (18 - 6 * slot)) & 0x3F;
                text.push(char::from(ALPHABET[index as usize]));
            } else {
                text.push('=');
            }
        }
    }
    text
}

/// Os argumentos do `powershell.exe` elevado. O script vai inteiro no
/// `-EncodedCommand` (UTF-16LE em base64), embrulhado para o código de saída
/// dizer se falhou. Grande demais para a linha de comando = recusa (nunca vai
/// para um arquivo).
fn build_elevated_powershell_parameters(script: &str) -> Result<String, String> {
    let wrapped = format!("try {{\n{script}\n}} catch {{ exit 1 }}\nexit 0\n");
    let utf16: Vec<u8> = wrapped.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let parameters = format!(
        "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand {}",
        base64_encode(&utf16)
    );
    if parameters.len() > MAX_ELEVATED_PARAMETERS_CHARS {
        return Err(format!(
            "Refusing to run elevated PowerShell: the script is too large for the command line ({} of {} chars)",
            parameters.len(),
            MAX_ELEVATED_PARAMETERS_CHARS
        ));
    }
    Ok(parameters)
}

/// `<pasta do sistema>\WindowsPowerShell\v1.0\powershell.exe`. Puro.
fn powershell_under(system_dir: &Path) -> std::path::PathBuf {
    system_dir.join("WindowsPowerShell").join("v1.0").join("powershell.exe")
}

/// O `powershell.exe` do Windows pelo caminho absoluto (auditoria A-05). Pelo
/// nome, o `ShellExecuteExW` procura antes na pasta do exe do app e no `PATH`
/// (pastas que o usuário grava): um `powershell.exe` plantado ali ganharia
/// administrador no UAC. A pasta do sistema vem do próprio Windows
/// (`GetSystemDirectoryW`, o `%SystemRoot%\System32`), não de variável de
/// ambiente que o processo herda. Sem o arquivo, erro — que vira aviso no log do
/// launch, como toda falha do spoof.
fn system_powershell_path() -> Result<std::path::PathBuf, String> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buffer = [0u16; 520];
    // SAFETY: buffer válido do tamanho informado.
    let written = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if written == 0 || written >= buffer.len() {
        return Err("Could not find the Windows system folder to run PowerShell".to_string());
    }
    let system_dir = std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer[..written]));
    let program = powershell_under(&system_dir);
    if !program.is_file() {
        return Err(format!("PowerShell was not found at {}", program.display()));
    }
    Ok(program)
}

/// Roda o script num PowerShell elevado (o Windows mostra o UAC) e espera até
/// 60 s. Passou do prazo: o PowerShell continua vivo e um "sim" atrasado ainda
/// aplica a troca (D12) — o erro diz isso.
fn run_elevated_powershell(script: &str) -> Result<(), String> {
    use windows_sys::Win32::System::Threading::GetExitCodeProcess;
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    let parameters = build_elevated_powershell_parameters(script)?;
    // Versões antigas gravavam o script numa pasta; o que sobrou sai.
    if let Some(leftover) = isolation_backup_dir().map(|dir| dir.join("Scripts")) {
        if leftover.is_dir() {
            let _ = std::fs::remove_dir_all(&leftover);
        }
    }
    let verb = encode_wide("runas");
    // Caminho absoluto de `powershell.exe` (nunca o nome solto: A-05).
    let program = encode_wide(system_powershell_path()?);
    let arguments = encode_wide(&parameters);
    // SAFETY: estrutura C zerada é um valor válido; os campos usados vêm abaixo.
    let mut request: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    request.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    request.fMask = SEE_MASK_NOCLOSEPROCESS;
    request.lpVerb = verb.as_ptr();
    request.lpFile = program.as_ptr();
    request.lpParameters = arguments.as_ptr();
    request.nShow = 0;
    // SAFETY: as três strings vivem até o fim da função.
    if unsafe { ShellExecuteExW(&mut request) } == 0 {
        return Err("UAC prompt was denied or PowerShell could not be launched".to_string());
    }
    let process = request.hProcess;
    if process.is_null() {
        return Err("Elevated PowerShell did not return a process handle".to_string());
    }
    // SAFETY: handle do processo que acabou de abrir; fechado em todo caminho.
    let waited = unsafe { WaitForSingleObject(process, 60_000) };
    if waited != WAIT_OBJECT_0 {
        unsafe { CloseHandle(process) };
        return Err(
            "Elevated PowerShell did not finish within 60s. If the UAC prompt is still accepted later, the new identifiers are applied then (Restore can undo them)."
                .to_string(),
        );
    }
    let mut exit_code = 0u32;
    let read = unsafe { GetExitCodeProcess(process, &mut exit_code) };
    unsafe { CloseHandle(process) };
    if read == 0 {
        return Err("Could not read elevated PowerShell exit code".to_string());
    }
    if exit_code != 0 {
        return Err(format!("Elevated PowerShell exited with code {exit_code}"));
    }
    Ok(())
}

/// Volta o MachineGuid e o MAC guardados. Sem nada para voltar, recusa antes
/// de pedir elevação.
pub fn restore_network_identifiers(
    machine_guid: Option<&str>,
    adapter_subkey: Option<&str>,
    network_address: Option<&str>,
) -> Result<(), String> {
    if machine_guid.is_none() && adapter_subkey.is_none() {
        return Err("No backup values to restore".to_string());
    }
    let script = build_restore_script(machine_guid, adapter_subkey, network_address)?;
    run_elevated_powershell(&script)
}

// ── as duas entradas: prévia e o passo do launch ────────────────────────────

/// O que o isolamento apagaria agora, sem apagar nada (mesmos passos do
/// launch, no modo lista). Não olha clientes abertos e nunca eleva.
pub fn dry_run(opts: &IsolationOptions) -> Result<IsolationDryRunReport, String> {
    let mut preview = IsolationDryRunReport::default();
    let mut untouched = IsolationReport::default();
    match opts.mode {
        IsolationMode::Off => {}
        IsolationMode::Light => {
            wipe_light(&mut untouched, Some(&mut preview.paths));
        }
        IsolationMode::Medium => {
            wipe_light(&mut untouched, Some(&mut preview.paths));
            delete_hkcu_roblox(&mut untouched, Some(&mut preview.registry_keys));
        }
        IsolationMode::Full => {
            wipe_light(&mut untouched, Some(&mut preview.paths));
            delete_hkcu_roblox(&mut untouched, Some(&mut preview.registry_keys));
            wipe_full_versions(opts.include_studio, &mut untouched, Some(&mut preview.paths));
        }
    }
    if opts.spoof_machine_guid {
        preview.registry_keys.push(format!("HKLM\\{}\\{}", MACHINE_GUID_KEY, MACHINE_GUID_VALUE));
    }
    if opts.spoof_mac {
        let adapters = list_network_adapters().unwrap_or_default();
        let line = match select_adapter(&adapters, &opts.target_adapter) {
            Some(adapter) => format!(
                "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{}\\{}\\NetworkAddress ({})",
                NETWORK_ADAPTER_CLASS_GUID, adapter.subkey, adapter.description
            ),
            None => "MAC rotation requested but no eligible network adapter found (skipped)".to_string(),
        };
        preview.registry_keys.push(line);
    }
    Ok(preview)
}

/// O passo do launch. Ordem: quem está aberto → guardar (Full) → cache →
/// registro → versões → devolver o guardado → troca de identificadores.
pub fn apply_pre_launch(app: &tauri::AppHandle, opts: &IsolationOptions) -> Result<IsolationReport, IsolationFailure> {
    let mut report = IsolationReport::default();
    if !opts.does_anything() {
        return Ok(report);
    }

    // Antes de tudo: com o jogo, o launcher ou o instalador aberto, nada roda (D4).
    let clients = get_roblox_pids().len();
    let mut launcher_pids = find_pids_for_exes(&["RobloxPlayerLauncher.exe"]);
    launcher_pids.extend(find_roblox_installers().into_iter().map(|(pid, _)| pid));
    launcher_pids.sort_unstable();
    launcher_pids.dedup();
    if let Some(reason) = isolation_skip_reason(clients, launcher_pids.len()) {
        emit_progress(app, "skipped", &reason, &report, true);
        report.skipped_reason = Some(reason);
        return Ok(report);
    }

    emit_progress(app, "starting", "Preparing pre-launch isolation", &report, false);

    let mut fast_flags = Vec::new();
    if opts.mode == IsolationMode::Full && opts.preserve_fast_flags {
        emit_progress(app, "preserving", "Backing up fast flags before wipe", &report, false);
        fast_flags = backup_fast_flags();
    }
    let basic_settings = if opts.mode == IsolationMode::Full && opts.preserve_basic_settings {
        backup_basic_settings()
    } else {
        None
    };

    if opts.mode != IsolationMode::Off {
        emit_progress(app, "wiping-cache", "Wiping HTTP cache, logs, prefetch entries", &report, false);
        wipe_light(&mut report, None);
    }
    if opts.mode.clears_registry() {
        emit_progress(app, "wiping-registry", "Removing HKCU\\Software\\ROBLOX Corporation", &report, false);
        delete_hkcu_roblox(&mut report, None);
    }
    if opts.mode == IsolationMode::Full {
        emit_progress(app, "wiping-versions", "Removing Roblox install Versions folders", &report, false);
        wipe_full_versions(opts.include_studio, &mut report, None);
    }
    if !fast_flags.is_empty() {
        emit_progress(app, "restoring", "Restoring preserved fast flag backups", &report, false);
        if let Some(dir) = isolation_backup_dir() {
            let _ = store_fast_flag_backups(&dir, &fast_flags);
        }
    }
    if let Some(bytes) = basic_settings {
        restore_basic_settings(&bytes);
    }

    if opts.spoof_machine_guid || opts.spoof_mac {
        if opts.spoof_machine_guid {
            report.captured_machine_guid = read_machine_guid();
        }
        let mut adapter_subkey = None;
        if opts.spoof_mac {
            let adapters = list_network_adapters().unwrap_or_default();
            if let Some(chosen) = select_adapter(&adapters, &opts.target_adapter) {
                report.captured_adapter_subkey = Some(chosen.subkey.clone());
                report.captured_network_address = chosen.current_mac.clone();
                adapter_subkey = Some(chosen.subkey.clone());
            }
        }
        let new_guid = if opts.spoof_machine_guid {
            Some(new_random_machine_guid().map_err(|message| IsolationFailure { message, partial: report.clone() })?)
        } else {
            None
        };
        let new_mac = if adapter_subkey.is_some() {
            Some(new_random_mac().map_err(|message| IsolationFailure { message, partial: report.clone() })?)
        } else {
            None
        };
        let (rotate_guid, rotate_mac) = (new_guid.is_some(), new_mac.is_some());
        if !rotate_guid && !rotate_mac {
            emit_progress(app, "spoof-skipped", "MAC rotation skipped: no eligible network adapter found", &report, true);
            return Ok(report);
        }
        let script = build_spoof_script(opts, new_guid.as_deref(), adapter_subkey.as_deref(), new_mac.as_deref())
            .map_err(|message| IsolationFailure { message, partial: report.clone() })?;
        let waiting = match (rotate_guid, rotate_mac) {
            (true, true) => "Waiting for UAC consent (MachineGuid + MAC rotation)",
            (true, false) => "Waiting for UAC consent (MachineGuid rotation)",
            _ => "Waiting for UAC consent (MAC rotation)",
        };
        emit_progress(app, "requesting-elevation", waiting, &report, false);
        if let Err(message) = run_elevated_powershell(&script) {
            let shown = format!("Network identity rotation failed: {message}");
            emit_progress(app, "spoof-failed", &shown, &report, true);
            return Err(IsolationFailure { message, partial: report });
        }
        report.machine_guid_rotated = rotate_guid;
        report.mac_rotated = rotate_mac;
        emit_progress(app, "spoof-applied", "Network identity rotated", &report, false);
    }

    let mut summary = format!("Cleaned {} path(s), freed {} MB", report.paths_cleaned, report.bytes_freed / 1024 / 1024);
    if report.failed_items > 0 {
        summary.push_str(&format!(". {} item(s) could not be removed", report.failed_items));
    }
    emit_progress(app, "finished", &summary, &report, true);
    Ok(report)
}

#[cfg(test)]
mod win_isolation_tests {
    use super::*;

    // ── isolation_skip_reason ──────────────────────────────────────────────
    //
    // Ticket (21/10/2026): "6 Roblox process(es) already running" com 3
    // clientes abertos — cada cliente tem um RobloxCrashHandler.exe, e a conta
    // somava os dois. E um crash handler que sobrou sozinho barrava o
    // isolamento sem cliente nenhum aberto.

    #[test]
    fn the_skip_reason_counts_clients_not_processes() {
        let reason = isolation_skip_reason(3, 0).expect("skipped");
        assert!(reason.starts_with("3 Roblox clients are open"), "{reason}");
        let one = isolation_skip_reason(1, 0).expect("skipped");
        assert!(one.starts_with("1 Roblox client is open"), "{one}");
    }

    #[test]
    fn a_leftover_crash_handler_does_not_block_isolation() {
        // Só PlayerBeta e Launcher entram na conta: sem eles, roda.
        assert_eq!(isolation_skip_reason(0, 0), None);
    }

    #[test]
    fn the_roblox_launcher_still_blocks_isolation() {
        // O launcher pode estar instalando a build: apagar por baixo dele
        // quebraria o launch em andamento.
        let reason = isolation_skip_reason(0, 1).expect("skipped");
        assert!(reason.contains("launcher"), "{reason}");
    }

    // ── helpers ────────────────────────────────────────────────────────────
    //
    // Nothing here may touch a real Roblox path or the registry: every
    // filesystem test runs inside a uniquely named folder under the OS temp
    // dir, and the registry is only ever exercised through the *dry-run*
    // branches, which build strings instead of calling RegDeleteTreeW.

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("ram4-iso-{}-{}-{}", tag, nanos, n));
            std::fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn base_options(mode: IsolationMode) -> IsolationOptions {
        IsolationOptions {
            mode,
            spoof_machine_guid: false,
            spoof_mac: false,
            target_adapter: String::new(),
            include_studio: false,
            preserve_fast_flags: true,
            preserve_basic_settings: true,
        }
    }

    fn adapter(subkey: &str, description: &str, instance: Option<&str>) -> AdapterInfo {
        AdapterInfo {
            subkey: subkey.to_string(),
            description: description.to_string(),
            current_mac: None,
            net_cfg_instance_id: instance.map(|s| s.to_string()),
        }
    }

    // ── IsolationMode ──────────────────────────────────────────────────────

    #[test]
    fn isolation_mode_from_str_maps_every_known_value() {
        assert_eq!(IsolationMode::from_str("off"), IsolationMode::Off);
        assert_eq!(IsolationMode::from_str("light"), IsolationMode::Light);
        assert_eq!(IsolationMode::from_str("medium"), IsolationMode::Medium);
        assert_eq!(IsolationMode::from_str("full"), IsolationMode::Full);
    }

    #[test]
    fn isolation_mode_from_str_ignores_case_and_surrounding_whitespace() {
        assert_eq!(IsolationMode::from_str("  FULL  "), IsolationMode::Full);
        assert_eq!(IsolationMode::from_str("Medium"), IsolationMode::Medium);
        assert_eq!(IsolationMode::from_str("\tLiGhT\n"), IsolationMode::Light);
    }

    #[test]
    fn isolation_mode_from_str_falls_back_to_off_for_anything_unknown() {
        // Fail safe: an unrecognised setting must never silently enable a wipe.
        for value in ["", "   ", "nuclear", "ful", "light2", "0", "true"] {
            assert_eq!(
                IsolationMode::from_str(value),
                IsolationMode::Off,
                "{:?} should fall back to Off",
                value
            );
        }
    }

    #[test]
    fn isolation_mode_as_str_round_trips_through_from_str() {
        for mode in [
            IsolationMode::Off,
            IsolationMode::Light,
            IsolationMode::Medium,
            IsolationMode::Full,
        ] {
            assert_eq!(IsolationMode::from_str(mode.as_str()), mode);
        }
        assert_eq!(IsolationMode::Off.as_str(), "off");
        assert_eq!(IsolationMode::Light.as_str(), "light");
        assert_eq!(IsolationMode::Medium.as_str(), "medium");
        assert_eq!(IsolationMode::Full.as_str(), "full");
    }

    #[test]
    fn isolation_mode_serializes_in_lowercase() {
        let json = serde_json::to_string(&IsolationMode::Full).unwrap();
        assert_eq!(json, "\"full\"");
        let back: IsolationMode = serde_json::from_str("\"medium\"").unwrap();
        assert_eq!(back, IsolationMode::Medium);
    }

    // ── IsolationOptions::does_anything ────────────────────────────────────

    #[test]
    fn does_anything_is_the_or_of_mode_and_the_two_spoof_flags() {
        // Full truth table over (mode != Off, spoof_machine_guid, spoof_mac).
        for mode in [
            IsolationMode::Off,
            IsolationMode::Light,
            IsolationMode::Medium,
            IsolationMode::Full,
        ] {
            for guid in [false, true] {
                for mac in [false, true] {
                    let mut opts = base_options(mode);
                    opts.spoof_machine_guid = guid;
                    opts.spoof_mac = mac;
                    let expected = mode != IsolationMode::Off || guid || mac;
                    assert_eq!(
                        opts.does_anything(),
                        expected,
                        "mode={:?} guid={} mac={}",
                        mode,
                        guid,
                        mac
                    );
                }
            }
        }
    }

    #[test]
    fn does_anything_is_false_only_for_a_fully_disabled_configuration() {
        let mut opts = base_options(IsolationMode::Off);
        assert!(!opts.does_anything());
        // Options that do not by themselves cause any work.
        opts.include_studio = true;
        opts.preserve_fast_flags = false;
        opts.preserve_basic_settings = false;
        opts.target_adapter = "0007".into();
        assert!(!opts.does_anything());
    }

    #[test]
    fn isolation_options_defaults_preserve_user_settings() {
        // Missing flags must default to "preserve", never to "wipe".
        let opts: IsolationOptions = serde_json::from_str(r#"{"mode":"full"}"#).unwrap();
        assert_eq!(opts.mode, IsolationMode::Full);
        assert!(opts.preserve_fast_flags);
        assert!(opts.preserve_basic_settings);
        assert!(!opts.spoof_machine_guid);
        assert!(!opts.spoof_mac);
        assert!(!opts.include_studio);
        assert_eq!(opts.target_adapter, "");
    }

    // ── validators ─────────────────────────────────────────────────────────

    #[test]
    fn is_valid_machine_guid_accepts_canonical_guids() {
        assert!(is_valid_machine_guid("0123abcd-4567-89ef-0123-456789abcdef"));
        assert!(is_valid_machine_guid("FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF"));
    }

    #[test]
    fn is_valid_machine_guid_rejects_anything_that_is_not_a_guid() {
        for value in [
            "",
            "0123abcd-4567-89ef-0123-456789abcde",   // too short
            "0123abcd-4567-89ef-0123-456789abcdeff", // too long
            "0123abcd456789ef0123456789abcdef", // no separators
            "0123abcd-4567-89ef-0123-456789abcdeg", // non hex
            "0123abc'-4567-89ef-0123-456789abcdef", // quote injection
            "0123abcd_4567_89ef_0123_456789abcdef", // wrong separator
            "{0123abcd-4567-89ef-0123-456789abcd}",
            "0123abcd-4567-89ef-0123456789abcdef-", // wrong grouping, right length
        ] {
            assert!(!is_valid_machine_guid(value), "{:?} must be rejected", value);
        }
    }

    #[test]
    fn is_valid_mac_hex_requires_exactly_twelve_hex_digits() {
        assert!(is_valid_mac_hex("02AABBCCDDEE"));
        assert!(is_valid_mac_hex("02aabbccddee"));
        assert!(!is_valid_mac_hex(""));
        assert!(!is_valid_mac_hex("02AABBCCDDE"));
        assert!(!is_valid_mac_hex("02AABBCCDDEEF"));
        assert!(!is_valid_mac_hex("02-AA-BB-CC-DD"));
        assert!(!is_valid_mac_hex("02AABBCCDDEG"));
        assert!(!is_valid_mac_hex("02AABBCC'DEE"));
    }

    #[test]
    fn is_valid_adapter_subkey_requires_exactly_four_digits() {
        assert!(is_valid_adapter_subkey("0000"));
        assert!(is_valid_adapter_subkey("0007"));
        assert!(is_valid_adapter_subkey("9999"));
        assert!(!is_valid_adapter_subkey(""));
        assert!(!is_valid_adapter_subkey("007"));
        assert!(!is_valid_adapter_subkey("00007"));
        assert!(!is_valid_adapter_subkey("000a"));
        assert!(!is_valid_adapter_subkey("..\\.."));
        assert!(!is_valid_adapter_subkey("00'1"));
    }

    // ── random identifier generation (BCryptGenRandom, read-only) ──────────

    #[test]
    fn new_random_mac_is_a_locally_administered_unicast_address() {
        for _ in 0..40 {
            let mac = new_random_mac().expect("BCryptGenRandom");
            assert!(is_valid_mac_hex(&mac), "malformed MAC {}", mac);
            let first = u8::from_str_radix(&mac[0..2], 16).unwrap();
            assert_eq!(first & 0x02, 0x02, "{} is not locally administered", mac);
            assert_eq!(first & 0x01, 0x00, "{} is a multicast address", mac);
        }
    }

    #[test]
    fn new_random_mac_does_not_repeat() {
        let mut seen = std::collections::HashSet::new();
        for _ in 0..50 {
            assert!(
                seen.insert(new_random_mac().expect("BCryptGenRandom")),
                "new_random_mac repeated a value"
            );
        }
    }

    #[test]
    fn new_random_machine_guid_is_a_valid_v4_uuid() {
        for _ in 0..40 {
            let guid = new_random_machine_guid().expect("BCryptGenRandom");
            assert!(is_valid_machine_guid(&guid), "malformed GUID {}", guid);
            // Version nibble (4) and RFC 4122 variant (8/9/a/b).
            let bytes: Vec<&str> = guid.split('-').collect();
            assert!(bytes[2].starts_with('4'), "{} is not version 4", guid);
            assert!(
                matches!(bytes[3].chars().next(), Some('8' | '9' | 'a' | 'b')),
                "{} has the wrong variant nibble",
                guid
            );
            assert_eq!(guid, guid.to_ascii_lowercase(), "{} should be lowercase", guid);
        }
    }

    #[test]
    fn new_random_machine_guid_does_not_repeat() {
        let mut seen = std::collections::HashSet::new();
        for _ in 0..50 {
            assert!(
                seen.insert(new_random_machine_guid().expect("BCryptGenRandom")),
                "new_random_machine_guid repeated a value"
            );
        }
    }

    #[test]
    fn generated_identifiers_are_always_accepted_by_the_script_builders() {
        // Regression guard: a generator change that broke the validators would
        // make every spoof fail at runtime instead of at build time.
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        opts.spoof_mac = true;
        for _ in 0..25 {
            let guid = new_random_machine_guid().unwrap();
            let mac = new_random_mac().unwrap();
            build_spoof_script(&opts, Some(&guid), Some("0007"), Some(&mac))
                .expect("generated values must pass validation");
        }
    }

    // ── build_spoof_script ─────────────────────────────────────────────────

    #[test]
    fn build_spoof_script_is_empty_apart_from_the_preamble_when_nothing_is_enabled() {
        let opts = base_options(IsolationMode::Full);
        let script = build_spoof_script(&opts, None, None, None).unwrap();
        assert_eq!(script, "$ErrorActionPreference = 'Stop'\n");
    }

    #[test]
    fn build_spoof_script_writes_the_machine_guid_when_requested() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        let guid = "0123abcd-4567-89ef-0123-456789abcdef";
        let script = build_spoof_script(&opts, Some(guid), None, None).unwrap();

        assert!(script.starts_with("$ErrorActionPreference = 'Stop'\n"));
        assert!(script.contains(
            "Set-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography' -Name 'MachineGuid'"
        ));
        assert!(script.contains(&format!("-Value '{}'", guid)));
        assert!(!script.contains("NetworkAddress"));
    }

    #[test]
    fn build_spoof_script_ignores_a_guid_when_the_flag_is_off() {
        let opts = base_options(IsolationMode::Off); // spoof_machine_guid = false
        let script =
            build_spoof_script(&opts, Some("0123abcd-4567-89ef-0123-456789abcdef"), None, None)
                .unwrap();
        assert!(!script.contains("MachineGuid"));
    }

    #[test]
    fn build_spoof_script_writes_the_mac_and_bounces_the_adapter() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_mac = true;
        let script =
            build_spoof_script(&opts, None, Some("0012"), Some("02AABBCCDDEE")).unwrap();

        let expected_path = format!(
            "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{}\\0012",
            NETWORK_ADAPTER_CLASS_GUID
        );
        assert!(script.contains(&expected_path), "script was: {}", script);
        assert!(script.contains("-Name 'NetworkAddress' -Value '02AABBCCDDEE'"));
        assert!(script.contains("Disable-NetAdapter"));
        assert!(script.contains("Enable-NetAdapter"));
        assert!(script.contains("ipconfig /release"));
        assert!(script.contains("ipconfig /renew"));
        assert!(!script.contains("MachineGuid"));
    }

    #[test]
    fn build_spoof_script_can_do_both_rotations_at_once() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        opts.spoof_mac = true;
        let script: String = build_spoof_script(
            &opts,
            Some("0123abcd-4567-89ef-0123-456789abcdef"),
            Some("0012"),
            Some("02AABBCCDDEE"),
        )
        .unwrap();
        assert!(script.contains("MachineGuid"));
        assert!(script.contains("NetworkAddress"));
    }

    #[test]
    fn build_spoof_script_skips_the_mac_block_when_a_piece_is_missing() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_mac = true;
        assert!(!build_spoof_script(&opts, None, None, Some("02AABBCCDDEE"))
            .unwrap()
            .contains("NetworkAddress"));
        assert!(!build_spoof_script(&opts, None, Some("0012"), None)
            .unwrap()
            .contains("NetworkAddress"));
    }

    // ── build_spoof_script: PowerShell injection safety ────────────────────
    //
    // Every value interpolated into the script is inside a single-quoted
    // PowerShell literal, so a value containing `'` would terminate it and let
    // the rest run as code. The builders must reject such values outright
    // rather than emit them. These are regression tests: do not "fix" them by
    // relaxing a validator.

    #[test]
    fn build_spoof_script_refuses_a_machine_guid_that_could_break_out_of_the_quoting() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        for hostile in [
            "'; Remove-Item C:\\ -Recurse -Force; '",
            "aaaaaaaa-bbbb-cccc-dddd-ee'; calc; '",
            "$(calc)",
            "a'-b",
            "",
        ] {
            let err = build_spoof_script(&opts, Some(hostile), None, None).unwrap_err();
            assert!(
                err.contains("Refusing to run spoof script"),
                "{:?} produced {}",
                hostile,
                err
            );
        }
    }

    #[test]
    fn build_spoof_script_refuses_a_hostile_adapter_subkey_or_mac() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_mac = true;

        let err =
            build_spoof_script(&opts, None, Some("00'; calc; '"), Some("02AABBCCDDEE")).unwrap_err();
        assert!(err.contains("4-digit identifier"), "got {}", err);

        let err = build_spoof_script(&opts, None, Some("0012"), Some("'; calc; '")).unwrap_err();
        assert!(err.contains("12 hex characters"), "got {}", err);

        // ..and traversal-flavoured subkeys are rejected too.
        for subkey in ["..\\..", "../..", "0012\\x", "0012'"] {
            assert!(
                build_spoof_script(&opts, None, Some(subkey), Some("02AABBCCDDEE")).is_err(),
                "subkey {:?} must be rejected",
                subkey
            );
        }
    }

    #[test]
    fn a_built_spoof_script_never_contains_an_unbalanced_single_quote() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        opts.spoof_mac = true;
        let script: String = build_spoof_script(
            &opts,
            Some(&new_random_machine_guid().unwrap()),
            Some("0007"),
            Some(&new_random_mac().unwrap()),
        )
        .unwrap();
        assert_eq!(
            script.matches('\'').count() % 2,
            0,
            "odd number of single quotes means a literal was left open:\n{}",
            script
        );
    }

    // ── linha de comando elevada (sem arquivo intermediário) ───────────────

    /// Desfaz o `-EncodedCommand`: base64 → UTF-16LE → String.
    fn decode_encoded_command(parameters: &str) -> String {
        let marker = "-EncodedCommand ";
        let start = parameters
            .find(marker)
            .expect("parameters must carry -EncodedCommand")
            + marker.len();
        let b64 = parameters[start..].trim();

        let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut bits: Vec<u8> = Vec::new();
        let mut acc: u32 = 0;
        let mut acc_bits = 0u32;
        for ch in b64.bytes() {
            if ch == b'=' {
                break;
            }
            let value = alphabet
                .iter()
                .position(|c| *c == ch)
                .unwrap_or_else(|| panic!("character outside the base64 alphabet: {}", ch as char))
                as u32;
            acc = (acc << 6) | value;
            acc_bits += 6;
            if acc_bits >= 8 {
                acc_bits -= 8;
                bits.push(((acc >> acc_bits) & 0xff) as u8);
            }
        }

        assert_eq!(bits.len() % 2, 0, "UTF-16LE payload must have even length");
        let units: Vec<u16> = bits
            .chunks(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        String::from_utf16(&units).expect("valid UTF-16")
    }

    #[test]
    fn base64_encode_matches_the_reference_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(&[0xfb, 0xff, 0xfe]), "+//+");
    }

    #[test]
    fn the_elevated_command_line_never_points_at_a_file_on_disk() {
        // TOCTOU: um arquivo .ps1 em pasta gravável pelo usuário podia ser
        // trocado entre a gravação e a elevação. O script agora viaja inteiro
        // na linha de comando.
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        opts.spoof_mac = true;
        let script: String = build_spoof_script(
            &opts,
            Some(&new_random_machine_guid().unwrap()),
            Some("0007"),
            Some(&new_random_mac().unwrap()),
        )
        .unwrap();

        let parameters = build_elevated_powershell_parameters(&script).unwrap();
        assert!(!parameters.contains("-File"), "got {}", parameters);
        assert!(!parameters.to_ascii_lowercase().contains(".ps1"), "got {}", parameters);
        assert!(parameters.contains("-NoProfile"));
        assert!(parameters.contains("-NonInteractive"));
        assert!(parameters.contains("-ExecutionPolicy Bypass"));
        assert!(parameters.contains("-WindowStyle Hidden"));
        assert!(parameters.contains("-EncodedCommand "));
    }

    #[test]
    fn the_encoded_command_carries_the_whole_script_and_reports_failures() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        let guid = "0123abcd-4567-89ef-0123-456789abcdef";
        let script = build_spoof_script(&opts, Some(guid), None, None).unwrap();

        let decoded = decode_encoded_command(&build_elevated_powershell_parameters(&script).unwrap());
        assert!(decoded.contains(&format!("-Value '{}'", guid)), "got {}", decoded);
        assert!(decoded.contains("$ErrorActionPreference = 'Stop'"));
        // Sem -File, o exit code precisa ser explícito: erro = 1, sucesso = 0.
        assert!(decoded.contains("exit 1"), "got {}", decoded);
        assert!(decoded.trim_end().ends_with("exit 0"), "got {}", decoded);
    }

    #[test]
    fn the_real_spoof_and_restore_scripts_fit_in_the_command_line() {
        let mut opts = base_options(IsolationMode::Full);
        opts.spoof_machine_guid = true;
        opts.spoof_mac = true;
        let spoof = build_spoof_script(
            &opts,
            Some(&new_random_machine_guid().unwrap()),
            Some("0007"),
            Some(&new_random_mac().unwrap()),
        )
        .unwrap();
        let restore = build_restore_script(
            Some("0123abcd-4567-89ef-0123-456789abcdef"),
            Some("0007"),
            Some("AABBCCDDEEFF"),
        )
        .unwrap();

        for script in [spoof, restore] {
            let parameters = build_elevated_powershell_parameters(&script).unwrap();
            assert!(
                parameters.len() < MAX_ELEVATED_PARAMETERS_CHARS / 2,
                "o script real precisa caber com folga na linha de comando: {} chars",
                parameters.len()
            );
        }
    }

    #[test]
    fn a_script_too_large_for_the_command_line_is_refused_instead_of_written_to_disk() {
        let huge = "Write-Output 'x'\n".repeat(4096);
        let err = build_elevated_powershell_parameters(&huge).unwrap_err();
        assert!(err.contains("too large"), "got {}", err);
    }

    // ── build_restore_script ───────────────────────────────────────────────

    #[test]
    fn build_restore_script_restores_the_machine_guid() {
        let guid = "0123abcd-4567-89ef-0123-456789abcdef";
        let script = build_restore_script(Some(guid), None, None).unwrap();
        assert!(script.contains("HKLM:\\SOFTWARE\\Microsoft\\Cryptography"));
        assert!(script.contains(&format!("-Value '{}'", guid)));
        assert!(!script.contains("NetworkAddress"));
    }

    #[test]
    fn build_restore_script_puts_the_previous_mac_back_when_there_was_one() {
        let script = build_restore_script(None, Some("0012"), Some("AABBCCDDEEFF")).unwrap();
        assert!(script.contains("-Name 'NetworkAddress' -Value 'AABBCCDDEEFF'"));
        assert!(!script.contains("Remove-ItemProperty"));
    }

    #[test]
    fn build_restore_script_removes_the_override_when_there_was_no_previous_mac() {
        for previous in [None, Some(""), Some("   "), Some("not-a-mac"), Some("AABBCC")] {
            let script = build_restore_script(None, Some("0012"), previous).unwrap();
            assert!(
                script.contains("Remove-ItemProperty"),
                "previous {:?} should clear the override, got:\n{}",
                previous,
                script
            );
            assert!(!script.contains("-Name 'NetworkAddress' -Value"));
        }
    }

    #[test]
    fn build_restore_script_refuses_corrupt_backups_instead_of_interpolating_them() {
        let err = build_restore_script(Some("'; calc; '"), None, None).unwrap_err();
        assert!(err.contains("Refusing to run restore script"), "got {}", err);

        let err = build_restore_script(None, Some("00'; calc; '"), None).unwrap_err();
        assert!(err.contains("4-digit identifier"), "got {}", err);
    }

    #[test]
    fn build_restore_script_with_no_values_is_just_the_preamble() {
        let script = build_restore_script(None, None, None).unwrap();
        assert_eq!(script, "$ErrorActionPreference = 'Stop'\n");
    }

    #[test]
    fn a_built_restore_script_never_contains_an_unbalanced_single_quote() {
        for previous in [None, Some("AABBCCDDEEFF"), Some("garbage")] {
            let script = build_restore_script(
                Some("0123abcd-4567-89ef-0123-456789abcdef"),
                Some("0007"),
                previous,
            )
            .unwrap();
            assert_eq!(
                script.matches('\'').count() % 2,
                0,
                "odd number of single quotes for previous={:?}:\n{}",
                previous,
                script
            );
        }
    }

    // ── select_adapter ─────────────────────────────────────────────────────

    #[test]
    fn select_adapter_prefers_an_explicit_subkey_description_or_instance_id() {
        let adapters = vec![
            adapter("0001", "Intel Ethernet", Some("{AAA}")),
            adapter("0002", "Realtek Wi-Fi", Some("{BBB}")),
        ];
        assert_eq!(select_adapter(&adapters, "0002").unwrap().subkey, "0002");
        assert_eq!(
            select_adapter(&adapters, "realtek wi-fi").unwrap().subkey,
            "0002"
        );
        assert_eq!(select_adapter(&adapters, "{bbb}").unwrap().subkey, "0002");
        assert_eq!(select_adapter(&adapters, "  0002  ").unwrap().subkey, "0002");
    }

    #[test]
    fn select_adapter_skips_virtual_and_loopback_adapters_by_default() {
        let adapters = vec![
            adapter("0001", "VMware Virtual Ethernet Adapter", None),
            adapter("0002", "Microsoft Loopback Adapter", None),
            adapter("0003", "Intel Ethernet", None),
        ];
        assert_eq!(select_adapter(&adapters, "").unwrap().subkey, "0003");
    }

    #[test]
    fn select_adapter_falls_back_to_the_first_adapter_when_all_are_virtual() {
        let adapters = vec![
            adapter("0001", "VMware Virtual Ethernet Adapter", None),
            adapter("0002", "Hyper-V Virtual Switch", None),
        ];
        assert_eq!(select_adapter(&adapters, "").unwrap().subkey, "0001");
    }

    #[test]
    fn select_adapter_falls_back_to_the_heuristic_when_the_preference_matches_nothing() {
        let adapters = vec![
            adapter("0001", "VMware Virtual Ethernet Adapter", None),
            adapter("0003", "Intel Ethernet", None),
        ];
        assert_eq!(select_adapter(&adapters, "9999").unwrap().subkey, "0003");
    }

    #[test]
    fn select_adapter_returns_none_when_there_are_no_adapters() {
        let empty: Vec<AdapterInfo> = Vec::new();
        assert!(select_adapter(&empty, "").is_none());
        assert!(select_adapter(&empty, "0001").is_none());
    }

    // ── filesystem wipe helpers (temp dirs only) ───────────────────────────

    #[test]
    fn dir_size_sums_recursively_and_is_zero_for_a_missing_path() {
        let temp = TempDir::new("dirsize");
        assert_eq!(dir_size(&temp.path().join("nope")), 0);
        std::fs::write(temp.path().join("a"), vec![0u8; 7]).unwrap();
        let nested = temp.path().join("x").join("y");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("b"), vec![0u8; 13]).unwrap();
        assert_eq!(dir_size(temp.path()), 20);
    }

    #[test]
    fn wipe_path_deletes_a_file_and_accounts_for_it() {
        let temp = TempDir::new("wipefile");
        let file = temp.path().join("cache.bin");
        std::fs::write(&file, vec![0u8; 128]).unwrap();

        let mut report: IsolationReport = Default::default();
        wipe_path(&file, &mut report, None);

        assert!(!file.exists());
        assert_eq!(report.paths_cleaned, 1);
        assert_eq!(report.bytes_freed, 128);
    }

    #[test]
    fn wipe_path_deletes_a_directory_tree_and_accounts_for_its_size() {
        let temp = TempDir::new("wipedir");
        let dir = temp.path().join("http");
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a"), vec![0u8; 100]).unwrap();
        std::fs::write(dir.join("sub").join("b"), vec![0u8; 50]).unwrap();

        let mut report: IsolationReport = Default::default();
        wipe_path(&dir, &mut report, None);

        assert!(!dir.exists());
        assert_eq!(report.paths_cleaned, 1);
        assert_eq!(report.bytes_freed, 150);
    }

    #[test]
    fn wipe_path_is_a_no_op_for_a_path_that_does_not_exist() {
        let temp = TempDir::new("wipemissing");
        let mut report: IsolationReport = Default::default();
        wipe_path(&temp.path().join("missing"), &mut report, None);
        assert_eq!(report.paths_cleaned, 0);
        assert_eq!(report.bytes_freed, 0);
    }

    #[test]
    fn wipe_path_in_dry_mode_lists_the_path_and_deletes_nothing() {
        let temp = TempDir::new("wipedry");
        let file = temp.path().join("cache.bin");
        std::fs::write(&file, vec![0u8; 64]).unwrap();

        let mut report: IsolationReport = Default::default();
        let mut listed = Vec::new();
        wipe_path(&file, &mut report, Some(&mut listed));

        assert!(file.exists(), "dry run must not delete anything");
        assert_eq!(listed, vec![file.display().to_string()]);
        assert_eq!(report.paths_cleaned, 0);
        assert_eq!(report.bytes_freed, 0);
    }

    #[test]
    fn wipe_path_in_dry_mode_does_not_list_a_missing_path() {
        let temp = TempDir::new("wipedrymissing");
        let mut report: IsolationReport = Default::default();
        let mut listed = Vec::new();
        wipe_path(&temp.path().join("missing"), &mut report, Some(&mut listed));
        assert!(listed.is_empty());
    }

    #[test]
    fn wipe_glob_in_dir_matches_the_prefix_case_insensitively_and_leaves_the_rest() {
        let temp = TempDir::new("wipeglob");
        for name in [
            "RobloxCache1",
            "robloxcache2",
            "ROBLOXCACHE3",
            "KeepMe",
            "NotRoblox",
        ] {
            std::fs::write(temp.path().join(name), vec![0u8; 10]).unwrap();
        }

        let mut report: IsolationReport = Default::default();
        wipe_glob_in_dir(temp.path(), "Roblox", &mut report, None);

        assert!(!temp.path().join("RobloxCache1").exists());
        assert!(!temp.path().join("robloxcache2").exists());
        assert!(!temp.path().join("ROBLOXCACHE3").exists());
        assert!(temp.path().join("KeepMe").exists());
        assert!(temp.path().join("NotRoblox").exists());
        assert_eq!(report.paths_cleaned, 3);
        assert_eq!(report.bytes_freed, 30);
    }

    #[test]
    fn wipe_glob_in_dir_in_dry_mode_lists_matches_without_deleting() {
        let temp = TempDir::new("wipeglobdry");
        std::fs::write(temp.path().join("RobloxA"), b"x").unwrap();
        std::fs::write(temp.path().join("Other"), b"x").unwrap();

        let mut report: IsolationReport = Default::default();
        let mut listed = Vec::new();
        wipe_glob_in_dir(temp.path(), "roblox", &mut report, Some(&mut listed));

        assert!(temp.path().join("RobloxA").exists());
        assert_eq!(listed.len(), 1);
        assert!(listed[0].ends_with("RobloxA"));
    }

    #[test]
    fn wipe_glob_in_dir_is_a_no_op_for_an_unreadable_directory() {
        let temp = TempDir::new("wipeglobmissing");
        let mut report: IsolationReport = Default::default();
        wipe_glob_in_dir(&temp.path().join("nope"), "Roblox", &mut report, None);
        assert_eq!(report.paths_cleaned, 0);
    }

    #[test]
    fn is_under_ram_managed_only_matches_paths_inside_the_managed_versions_root() {
        let Some(root) = crate::data::versions::ram_managed_versions_root() else {
            return; // no LOCALAPPDATA in this environment
        };
        assert!(is_under_ram_managed(&root));
        assert!(is_under_ram_managed(&root.join("LIVE").join("version-aabb")));
        assert!(!is_under_ram_managed(Path::new(
            "C:\\Users\\x\\AppData\\Local\\Roblox\\Versions\\version-aabb"
        )));
        assert!(!is_under_ram_managed(Path::new("C:\\")));
        assert!(!is_under_ram_managed(&std::env::temp_dir()));
    }

    // ── registry helpers: dry-run branch only ──────────────────────────────

    #[test]
    fn delete_hkcu_roblox_in_dry_mode_only_names_the_key() {
        let mut report: IsolationReport = Default::default();
        let mut keys = Vec::new();
        delete_hkcu_roblox(&mut report, Some(&mut keys));
        assert_eq!(keys, vec![format!("HKCU\\{}", ROBLOX_HKCU_KEY)]);
        assert_eq!(report.paths_cleaned, 0);
    }

    #[test]
    fn dry_run_with_isolation_off_reports_nothing_to_do() {
        let report = dry_run(&base_options(IsolationMode::Off)).unwrap();
        assert!(report.paths.is_empty());
        assert!(report.registry_keys.is_empty());
    }

    #[test]
    fn dry_run_lists_the_machine_guid_value_when_the_spoof_is_enabled() {
        let mut opts = base_options(IsolationMode::Off);
        opts.spoof_machine_guid = true;
        let report = dry_run(&opts).unwrap();
        assert!(report.paths.is_empty());
        assert_eq!(
            report.registry_keys,
            vec![format!("HKLM\\{}\\{}", MACHINE_GUID_KEY, MACHINE_GUID_VALUE)]
        );
    }

    // ── report/failure plumbing ────────────────────────────────────────────

    #[test]
    fn isolation_failure_from_a_message_carries_an_empty_partial_report() {
        let failure: IsolationFailure = "boom".into();
        assert_eq!(failure.message, "boom");
        assert_eq!(failure.partial.paths_cleaned, 0);
        assert!(!failure.partial.machine_guid_rotated);

        let failure: IsolationFailure = String::from("kaboom").into();
        assert_eq!(failure.message, "kaboom");
        assert_eq!(failure.partial.bytes_freed, 0);
    }

    #[test]
    fn isolation_report_serializes_in_camel_case() {
        let report = IsolationReport {
            paths_cleaned: 3,
            bytes_freed: 42,
            machine_guid_rotated: true,
            ..Default::default()
        };
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(json["pathsCleaned"], 3);
        assert_eq!(json["bytesFreed"], 42);
        assert_eq!(json["machineGuidRotated"], true);
        assert!(json["skippedReason"].is_null());
    }
}

// Decisões da reescrita B03 (spec, "Decisões (17/11/2026)"). Nada aqui toca o
// registro, a rede ou uma pasta do Roblox: só pasta temporária própria e a
// leitura deste arquivo.
#[cfg(test)]
mod b03_decision_isolation_tests {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;

    fn this_file() -> String {
        include_str!("isolation.rs").replace("\r\n", "\n")
    }

    fn body_of(name: &str) -> String {
        let source = this_file();
        let start = source.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("fn {name}"));
        let rest = &source[start..];
        rest[..rest.find("\n}\n").expect("end of fn")].to_string()
    }

    struct Scratch(std::path::PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("b03-decision-{tag}-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Arquivo aberto sem compartilhar a exclusão: o Windows recusa apagá-lo.
    fn hold(path: &Path) -> std::fs::File {
        std::fs::OpenOptions::new().read(true).share_mode(0).open(path).unwrap()
    }

    fn copy(version: &str, bytes: &[u8], age_secs: u64) -> FastFlagCopy {
        FastFlagCopy {
            version: version.to_string(),
            bytes: bytes.to_vec(),
            modified: SystemTime::now() - Duration::from_secs(age_secs),
        }
    }

    #[test]
    fn d2_no_helper_writes_the_real_machine_guid() {
        assert!(!this_file().contains(concat!("write_machine", "_guid")));
    }

    #[test]
    fn d3_dhcp_is_renewed_only_on_the_spoofed_adapter() {
        let mut opts = IsolationOptions {
            mode: IsolationMode::Off,
            spoof_machine_guid: false,
            spoof_mac: true,
            target_adapter: String::new(),
            include_studio: false,
            preserve_fast_flags: true,
            preserve_basic_settings: true,
        };
        let script = build_spoof_script(&opts, None, Some("0007"), Some("02AABBCCDDEE")).unwrap();
        let ipconfig: Vec<&str> = script.lines().filter(|line| line.contains("ipconfig")).collect();
        assert_eq!(ipconfig.len(), 2, "{script}");
        for line in ipconfig {
            assert!(line.contains("\"$($netAdapter.Name)\""), "ipconfig without the adapter name renews every adapter: {line}");
        }
        let guard = script.find("if ($netAdapter) {").expect("bounce only a found adapter");
        assert!(guard < script.find("ipconfig").unwrap());
        opts.spoof_mac = false;
        assert!(!build_spoof_script(&opts, None, Some("0007"), Some("02AABBCCDDEE")).unwrap().contains("ipconfig"));
    }

    #[test]
    fn d4_the_roblox_installer_also_skips_isolation() {
        let body = body_of("apply_pre_launch");
        let installers = body.find("find_roblox_installers()").expect("installers are counted");
        let check = body.find("isolation_skip_reason(").unwrap();
        assert!(installers < check);
    }

    #[test]
    fn d5_a_file_that_cannot_be_deleted_is_counted_not_hidden() {
        let scratch = Scratch::new("locked");
        let file = scratch.0.join("RobloxLocked.tmp");
        std::fs::write(&file, [1u8; 9]).unwrap();
        let tree = scratch.0.join("tree");
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(tree.join("inner.bin"), [2u8; 4]).unwrap();

        let mut report: IsolationReport = Default::default();
        {
            let _file = hold(&file);
            let _inner = hold(&tree.join("inner.bin"));
            wipe_path(&file, &mut report, None);
            wipe_path(&tree, &mut report, None);
        }
        assert!(file.exists());
        assert_eq!(report.failed_items, 2);
        assert_eq!(report.paths_cleaned, 0);

        wipe_glob_in_dir(&scratch.0, "roblox", &mut report, None);
        assert!(!file.exists(), "released: it goes on the next try");
        assert_eq!(report.paths_cleaned, 1);
        assert_eq!(report.failed_items, 2);
    }

    #[test]
    fn d5_failures_reach_the_report_and_the_finished_message() {
        let report = IsolationReport { failed_items: 2, ..Default::default() };
        assert_eq!(serde_json::to_value(&report).unwrap()["failedItems"], 2);
        let registry = body_of("delete_hkcu_roblox");
        assert!(registry.contains("ERROR_FILE_NOT_FOUND"), "a key that is not there is not a failure");
        assert!(registry.contains("failed_items += 1"));
        assert!(body_of("apply_pre_launch").contains("item(s) could not be removed"));
    }

    #[test]
    fn d10_a_new_round_replaces_older_fast_flag_copies() {
        let scratch = Scratch::new("ffround");
        std::fs::write(scratch.0.join("version-old-ClientAppSettings.json"), b"old").unwrap();
        std::fs::write(scratch.0.join("notes.txt"), b"keep").unwrap();
        let copies = [copy("version-a", b"{\"a\":1}", 600), copy("version-b", b"{\"b\":2}", 5)];

        let pending = store_fast_flag_backups(&scratch.0, &copies).expect("pending written");
        assert!(!scratch.0.join("version-old-ClientAppSettings.json").exists(), "previous round pruned");
        assert!(scratch.0.join("notes.txt").exists(), "only fast-flag copies are pruned");
        assert_eq!(std::fs::read(scratch.0.join("version-a-ClientAppSettings.json")).unwrap(), b"{\"a\":1}");
        assert_eq!(std::fs::read(&pending).unwrap(), b"{\"b\":2}", "the newest becomes pending");
    }

    #[test]
    fn d10_a_round_that_read_nothing_keeps_the_previous_copies() {
        let scratch = Scratch::new("ffempty");
        std::fs::write(scratch.0.join("version-old-ClientAppSettings.json"), b"old").unwrap();
        assert!(store_fast_flag_backups(&scratch.0, &[]).is_none());
        assert!(scratch.0.join("version-old-ClientAppSettings.json").exists());
    }

    #[test]
    fn d10_pending_fast_flags_from_an_old_isolation_are_discarded() {
        let now = SystemTime::now();
        assert!(!pending_is_stale(now - Duration::from_secs(60), now));
        assert!(!pending_is_stale(now - Duration::from_secs(300), now), "the launch waits up to 240 s");
        assert!(pending_is_stale(now - Duration::from_secs(16 * 60), now));
        assert!(!pending_is_stale(now + Duration::from_secs(60), now), "a clock ahead is not stale");

        let scratch = Scratch::new("ffpending");
        let pending = scratch.0.join("PendingFastFlags.json");
        let build = scratch.0.join("version-new");
        std::fs::write(&pending, b"{\"x\":true}").unwrap();
        let written = std::fs::metadata(&pending).unwrap().modified().unwrap();

        assert!(!move_pending_fast_flags(&pending, &build, written + Duration::from_secs(3600)));
        assert!(!pending.exists(), "stale: thrown away");
        assert!(!build.join("ClientSettings").exists(), "and never applied");

        std::fs::write(&pending, b"{\"x\":true}").unwrap();
        assert!(move_pending_fast_flags(&pending, &build, SystemTime::now()));
        assert_eq!(std::fs::read(build.join("ClientSettings").join("ClientAppSettings.json")).unwrap(), b"{\"x\":true}");
        assert!(!pending.exists(), "applied once");
    }

    #[test]
    fn d11_files_are_replaced_in_one_step_and_only_when_changed() {
        let scratch = Scratch::new("atomic");
        let file = scratch.0.join("GlobalBasicSettings_13.xml");
        assert!(replace_file_contents(&file, b"<a/>").unwrap(), "created");
        assert!(!replace_file_contents(&file, b"<a/>").unwrap(), "same content: not rewritten");
        assert!(replace_file_contents(&file, b"<b/>").unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), b"<b/>");
        let leftovers: Vec<_> = std::fs::read_dir(&scratch.0)
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "no staging file left behind");
        let restore = body_of("restore_basic_settings");
        assert!(restore.contains("replace_file_contents(") && !restore.contains("fs::write"));
    }

    /// Auditoria de 19/11/2026, A-05: o PowerShell elevado era pedido pelo nome
    /// (`powershell.exe`), e o `ShellExecuteExW` procura o nome na pasta do
    /// próprio exe e no `PATH` antes da pasta do sistema. Um `powershell.exe`
    /// plantado numa pasta gravável pelo usuário ganharia administrador no UAC.
    /// Agora vai o caminho absoluto da pasta do sistema; sem ele, falha (aviso
    /// no log do launch, que segue).
    #[test]
    fn a05_the_elevated_powershell_is_the_absolute_system_path() {
        let system_dir = std::path::Path::new(r"C:\Windows\System32");
        assert_eq!(
            powershell_under(system_dir),
            std::path::PathBuf::from(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe")
        );
        let resolved = system_powershell_path().expect("this machine has the system PowerShell");
        assert!(resolved.is_absolute(), "{}", resolved.display());
        assert!(resolved.is_file(), "{}", resolved.display());
        assert!(resolved.ends_with(r"WindowsPowerShell\v1.0\powershell.exe"));

        let body = body_of("run_elevated_powershell");
        assert!(body.contains("system_powershell_path()"), "{body}");
        assert!(!body.contains("encode_wide(\"powershell.exe\")"), "never by bare name");
        let resolver = body_of("system_powershell_path");
        assert!(resolver.contains("GetSystemDirectoryW"), "the system folder comes from Windows, not from PATH");
        assert!(!resolver.contains("\"PATH\""));
    }

    #[test]
    fn d12_the_timeout_says_a_late_uac_yes_still_applies_the_change() {
        let body = body_of("run_elevated_powershell");
        let start = body.find("did not finish within 60s").expect("timeout message");
        let message = &body[start..start + body[start..].find('"').unwrap()];
        assert!(message.contains("later") && message.contains("applied"), "{message}");
        assert!(!message.contains("close the running script"));
    }
}

// Contrato do lote B03 (docs/gpl-rewrite/specs/B03-isolation.md, §12).
#[cfg(test)]
#[path = "__contract__/b03_isolation_contract_tests.rs"]
mod b03_isolation_contract_tests;

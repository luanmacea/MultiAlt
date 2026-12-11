//! A tela de desinstalação: o próprio app aberto com `--uninstall`
//! (docs/features/uninstall.md).
//!
//! É um app Tauri à parte, mínimo, montado em [`run_uninstall_app`] antes de
//! qualquer outra coisa do `run()`: sem instância única, sem bandeja, sem
//! laços de fundo, sem atualizador, sem carregar as contas. Uma janela só
//! (`uninstall`, `index.html?view=uninstall`), com a pasta do WebView2 no
//! `%TEMP%` — a do app (`%LOCALAPPDATA%\<identificador>\EBWebView`) fica livre
//! para ser apagada.
//!
//! Ordem:
//! 1. Outra cópia do MultiAlt aberta? Ela é **convidada a fechar** (abre-se
//!    `MultiAlt.exe --quit-for-uninstall`, que o plugin de instância única
//!    entrega à que roda, e ela sai pelo caminho normal — que nunca fecha
//!    cliente do Roblox). Enquanto ela não fecha, nada é apagado.
//! 2. A pessoa escolhe (padrão: manter os dados) e, para apagar, confirma.
//! 3. O plano roda ([`super::uninstall_plan`]); o relatório volta à tela.
//! 4. "Remover o programa": `msiexec /x {código do produto} /passive`, e o app
//!    sai. Só quando dá para saber que este exe é o da instalação (pasta do
//!    `InstallDir` do MSI) e o código do produto foi achado; senão a tela
//!    manda remover pelas Configurações do Windows.
//!
//! O Roblox nunca é fechado nem tocado: com cliente aberto, tudo segue e ele
//! continua aberto.

use super::{execute_plan, target_size, uninstall_plan, Guard, Item, Outcome, RegistryCleaner, TargetReport, UninstallChoice, UninstallPaths};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Wry};

/// Abre a tela de desinstalação.
pub const UNINSTALL_FLAG: &str = "--uninstall";
/// Pede à cópia que já roda para fechar (a tela de desinstalação manda).
pub const QUIT_FOR_UNINSTALL_FLAG: &str = "--quit-for-uninstall";
/// Rótulo da janela (capabilities/uninstall.json).
pub const WINDOW_LABEL: &str = "uninstall";
/// Nome do valor "Iniciar com o Windows" (o mesmo do `autostart_plugin` do
/// lib.rs, que guarda o nome de antes do rebrand).
pub const AUTOSTART_VALUE_NAME: &str = "Roblox Account Manager";

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().skip(1).any(|a| a == flag)
}

/// `MultiAlt.exe --uninstall`: abre a tela de desinstalação em vez do app.
pub fn wants_uninstall(args: &[String]) -> bool {
    has_flag(args, UNINSTALL_FLAG) && !has_flag(args, QUIT_FOR_UNINSTALL_FLAG)
}

/// `MultiAlt.exe --quit-for-uninstall`: a cópia aberta deve fechar.
pub fn wants_quit_for_uninstall(args: &[String]) -> bool {
    has_flag(args, QUIT_FOR_UNINSTALL_FLAG)
}

// ── processos ────────────────────────────────────────────────────────────────

/// Abre um programa sem janela de console (regra do projeto: nenhum console
/// na tela do dono; `console_window_tests`).
fn spawn_hidden(program: &Path, args: &[&str]) -> Result<(), String> {
    let mut command = std::process::Command::new(program);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.spawn().map(|_| ()).map_err(|e| format!("Could not start {}: {e}", program.display()))
}

/// Settings › App › "Uninstall MultiAlt…": abre a tela de desinstalação e
/// fecha este app pelo caminho normal (os clientes do Roblox ficam abertos).
#[tauri::command]
pub fn start_uninstall(app: AppHandle<Wry>) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("Could not find the app: {e}"))?;
    spawn_hidden(&exe, &[UNINSTALL_FLAG])?;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        app.exit(0);
    });
    Ok(())
}

// ── outra cópia aberta ──────────────────────────────────────────────────────

/// Nome do mutex do plugin de instância única (`<identificador>-sim`; sem a
/// feature `semver` do plugin, conferido em `the_single_instance_mutex_name_matches_the_plugin`).
fn single_instance_mutex_name(identifier: &str) -> String {
    format!("{identifier}-sim")
}

#[cfg(windows)]
fn other_instance_running(identifier: &str) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::OpenMutexW;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    let name = crate::platform::windows::encode_wide(single_instance_mutex_name(identifier));
    // SAFETY: nome terminado em zero; o handle aberto é fechado logo.
    unsafe {
        let handle = OpenMutexW(SYNCHRONIZE, 0, name.as_ptr());
        if handle.is_null() {
            return false;
        }
        CloseHandle(handle);
        true
    }
}

#[cfg(not(windows))]
fn other_instance_running(_identifier: &str) -> bool {
    false
}

/// O identificador do app (`tauri.conf.json`), para o começo do `run()`, que
/// ainda não tem a config carregada. Conferido em
/// `the_constants_match_the_app_config_and_the_plugins`.
pub const APP_IDENTIFIER: &str = "com.luanmacea.roblox-account-manager";

/// `--quit-for-uninstall` e nenhuma cópia aberta: o processo só sai.
pub fn nothing_to_quit_for_uninstall(args: &[String]) -> bool {
    wants_quit_for_uninstall(args) && !other_instance_running(APP_IDENTIFIER)
}

/// Quanto esperar a cópia aberta fechar sozinha (quem veio de Settings já
/// está fechando) antes de pedir.
const QUIT_GRACE: Duration = Duration::from_secs(2);
/// Intervalo mínimo entre dois pedidos de fechar.
const QUIT_RETRY: Duration = Duration::from_secs(10);

/// O que a tela está esperando.
#[derive(Default)]
struct InstanceState {
    first_seen: Option<Instant>,
    last_request: Option<Instant>,
}

/// Decide se agora é hora de (re)pedir à outra cópia que feche. Puro.
fn should_request_quit(state: &InstanceState, now: Instant) -> bool {
    let Some(first) = state.first_seen else { return false };
    if now.duration_since(first) < QUIT_GRACE {
        return false;
    }
    state.last_request.is_none_or(|last| now.duration_since(last) >= QUIT_RETRY)
}

/// Olha a outra cópia e, se for a hora, pede que ela feche.
fn poll_other_instance(app: &AppHandle<Wry>) -> bool {
    let running = other_instance_running(&app.config().identifier);
    let Some(state) = app.try_state::<UninstallState>() else { return running };
    let Ok(mut instance) = state.instance.lock() else { return running };
    if !running {
        *instance = InstanceState::default();
        return false;
    }
    let now = Instant::now();
    instance.first_seen.get_or_insert(now);
    if should_request_quit(&instance, now) {
        instance.last_request = Some(now);
        if let Ok(exe) = std::env::current_exe() {
            if let Err(e) = spawn_hidden(&exe, &[QUIT_FOR_UNINSTALL_FLAG]) {
                eprintln!("[uninstall] {e}");
            }
        }
    }
    true
}

// ── onde as coisas estão ────────────────────────────────────────────────────

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Pastas e trava desta máquina. Sem efeito colateral.
fn resolve(app: &AppHandle<Wry>) -> (UninstallPaths, Guard) {
    let (data_dir, forced) = crate::data::settings::resolve_data_dir_for_uninstall();
    let identifier = app.config().identifier.clone();
    let mut forbidden: Vec<PathBuf> = [
        "USERPROFILE", "HOME", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "SystemRoot", "windir",
        "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "PUBLIC",
    ]
    .iter()
    .filter_map(|v| env_dir(v))
    .collect();
    if let Some(local) = env_dir("LOCALAPPDATA") {
        forbidden.push(local.join("Programs"));
        forbidden.push(local.join("Roblox"));
    }
    let whole_parents: Vec<PathBuf> = ["LOCALAPPDATA", "APPDATA"].iter().filter_map(|v| env_dir(v)).collect();
    let guard = Guard {
        forbidden,
        whole_parents,
        whole_names: vec![crate::data::settings::APP_DIR_NAME.to_string(), identifier],
    };
    let paths = UninstallPaths {
        data_dir,
        data_dir_forced: forced,
        profile_root: crate::data::settings::app_data_root(),
        exe_dir: std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)),
        tauri_local: app.path().app_local_data_dir().ok(),
        tauri_config: app.path().app_config_dir().ok(),
        keep_settings_restore: false,
    };
    (paths, guard)
}

/// Ainda há configurações do Roblox da pessoa para devolver?
#[cfg(windows)]
fn pending_settings_restore(data_dir: &Path) -> bool {
    crate::platform::windows::has_pending_roblox_settings_restore_in(data_dir)
}
#[cfg(not(windows))]
fn pending_settings_restore(_data_dir: &Path) -> bool {
    false
}

#[cfg(windows)]
fn roblox_running() -> bool {
    !crate::platform::windows::get_roblox_pids().is_empty()
}
#[cfg(not(windows))]
fn roblox_running() -> bool {
    false
}

/// `General.Language` do INI, sem gravar nada (o `SettingsStore` regrava o
/// arquivo ao abrir). Puro.
fn language_from_ini(text: &str) -> Option<String> {
    let mut in_general = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_general = line[1..line.len() - 1].trim().eq_ignore_ascii_case("General");
            continue;
        }
        if !in_general {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            if key.trim() == "Language" {
                let value = value.trim();
                return (!value.is_empty()).then(|| value.to_string());
            }
        }
    }
    None
}

// ── programa instalado (Windows Installer) ──────────────────────────────────

/// GUID no formato `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}` (maiúsculas), ou nada.
fn normalize_guid(raw: &str) -> Option<String> {
    let hex: String = raw.trim().trim_start_matches('{').trim_end_matches('}').chars().filter(|c| *c != '-').collect();
    if hex.len() != 32 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let raw_trim = raw.trim().trim_start_matches('{').trim_end_matches('}');
    let groups: Vec<&str> = raw_trim.split('-').collect();
    if groups.iter().map(|g| g.len()).collect::<Vec<_>>() != [8, 4, 4, 4, 12] {
        return None;
    }
    let h = hex.to_ascii_uppercase();
    Some(format!("{{{}-{}-{}-{}-{}}}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]))
}

/// O GUID "compactado" que o Windows Installer usa nas chaves do registro
/// (`UpgradeCodes`, `Products`): os três primeiros grupos invertidos e o resto
/// com cada par de dígitos trocado. A mesma função desfaz.
fn pack_guid(guid: &str) -> Option<String> {
    let g = normalize_guid(guid)?;
    let hex: Vec<char> = g.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    let mut out = String::with_capacity(32);
    for (start, end) in [(0, 8), (8, 12), (12, 16)] {
        out.extend(hex[start..end].iter().rev());
    }
    for pair in hex[16..32].chunks(2) {
        out.push(pair[1]);
        out.push(pair[0]);
    }
    Some(out)
}

/// O contrário de [`pack_guid`].
fn unpack_guid(packed: &str) -> Option<String> {
    let p: Vec<char> = packed.trim().chars().collect();
    if p.len() != 32 || !p.iter().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let mut hex = String::with_capacity(32);
    for (start, end) in [(0, 8), (8, 12), (12, 16)] {
        hex.extend(p[start..end].iter().rev());
    }
    for pair in p[16..32].chunks(2) {
        hex.push(pair[1]);
        hex.push(pair[0]);
    }
    normalize_guid(&format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32]))
}

/// O exe que roda é o da pasta onde o MSI instalou? Puro.
fn exe_is_in_install_dir(exe_dir: &Path, install_dir: &str) -> bool {
    let install = install_dir.trim().trim_matches('"').trim_end_matches(['\\', '/']);
    !install.is_empty() && super::same_path(exe_dir, Path::new(install))
}

/// Escolhe o código do produto: o único registrado com o código de
/// atualização; com mais de um (ou nenhum), o da entrada de "Aplicativos" cuja
/// pasta é a da instalação. Puro.
fn pick_product_code(from_upgrade_codes: &[String], uninstall_entries: &[(String, String)], install_dir: &str) -> Option<String> {
    let codes: Vec<String> = from_upgrade_codes.iter().filter_map(|c| normalize_guid(c)).collect();
    if codes.len() == 1 {
        return codes.into_iter().next();
    }
    uninstall_entries
        .iter()
        .filter(|(_, location)| exe_is_in_install_dir(Path::new(location.trim().trim_end_matches(['\\', '/'])), install_dir))
        .filter_map(|(key, _)| normalize_guid(key))
        .find(|code| codes.is_empty() || codes.contains(code))
}

/// O comando de remoção (sempre o `msiexec.exe` do sistema, nunca o nome solto).
fn msiexec_args(product_code: &str) -> Option<Vec<String>> {
    let code = normalize_guid(product_code)?;
    Some(vec!["/x".into(), code, "/passive".into(), "/norestart".into()])
}

/// O valor da entrada de "Iniciar com o Windows" em `HKCU\...\Run`, só leitura
/// (o refresh do `--autostart` decide por ele). O módulo `registry` fica
/// privado: quem está fora daqui não alcança as funções que apagam.
#[cfg(windows)]
pub(crate) fn autostart_entry() -> Option<String> {
    registry::read_string(registry::RUN_KEY, AUTOSTART_VALUE_NAME)
}

#[cfg(windows)]
mod registry {
    //! Leitura e remoção no `HKCU`, só nas chaves listadas aqui.
    use crate::platform::windows::encode_wide;
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteKeyValueW, RegDeleteKeyW, RegDeleteTreeW, RegEnumKeyExW, RegEnumValueW, RegGetValueW,
        RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ, RRF_RT_REG_SZ,
    };

    pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    pub const STARTUP_APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    pub const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
    pub const UPGRADE_CODES_KEY: &str = r"Software\Microsoft\Installer\UpgradeCodes";

    pub fn read_string(key: &str, value: &str) -> Option<String> {
        let (k, v) = (encode_wide(key), encode_wide(value));
        let mut size: u32 = 0;
        // SAFETY: primeira chamada só mede; a segunda escreve no buffer do tamanho pedido.
        unsafe {
            if RegGetValueW(HKEY_CURRENT_USER, k.as_ptr(), v.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) != 0 {
                return None;
            }
            let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
            let mut size = (buf.len() * 2) as u32;
            if RegGetValueW(HKEY_CURRENT_USER, k.as_ptr(), v.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut size) != 0 {
                return None;
            }
            let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..len]))
        }
    }

    fn open(key: &str) -> Option<HKEY> {
        let k = encode_wide(key);
        let mut hkey: HKEY = std::ptr::null_mut();
        // SAFETY: nome terminado em zero; quem recebe a chave a fecha.
        let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, k.as_ptr(), 0, KEY_READ, &mut hkey) };
        (status == 0).then_some(hkey)
    }

    /// Nomes dos valores de uma chave.
    pub fn value_names(key: &str) -> Vec<String> {
        let Some(hkey) = open(key) else { return Vec::new() };
        let mut out = Vec::new();
        for index in 0..256u32 {
            let mut name = vec![0u16; 256];
            let mut len = name.len() as u32;
            // SAFETY: buffer do tamanho informado; a chave é fechada no fim.
            let status = unsafe {
                RegEnumValueW(hkey, index, name.as_mut_ptr(), &mut len, std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut())
            };
            if status != 0 {
                break;
            }
            out.push(String::from_utf16_lossy(&name[..len as usize]));
        }
        // SAFETY: chave aberta acima.
        unsafe { RegCloseKey(hkey) };
        out
    }

    /// Nomes das subchaves de uma chave.
    pub fn subkey_names(key: &str) -> Vec<String> {
        let Some(hkey) = open(key) else { return Vec::new() };
        let mut out = Vec::new();
        for index in 0..4096u32 {
            let mut name = vec![0u16; 256];
            let mut len = name.len() as u32;
            // SAFETY: buffer do tamanho informado; a chave é fechada no fim.
            let status = unsafe {
                RegEnumKeyExW(hkey, index, name.as_mut_ptr(), &mut len, std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut())
            };
            if status != 0 {
                break;
            }
            out.push(String::from_utf16_lossy(&name[..len as usize]));
        }
        // SAFETY: chave aberta acima.
        unsafe { RegCloseKey(hkey) };
        out
    }

    fn missing(status: u32) -> bool {
        status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND
    }

    /// Apaga uma chave e o que há embaixo. `Ok(false)`: não existia.
    pub fn delete_tree(key: &str) -> Result<bool, String> {
        let k = encode_wide(key);
        // SAFETY: nome terminado em zero.
        let status = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, k.as_ptr()) };
        if status == 0 {
            // `RegDeleteTreeW` esvazia; a própria chave sai com `RegDeleteKeyW`.
            // SAFETY: idem.
            let _ = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, k.as_ptr()) };
            Ok(true)
        } else if missing(status) {
            Ok(false)
        } else {
            Err(format!("error {status}"))
        }
    }

    /// Tira a chave só se ela não tiver subchaves.
    pub fn delete_key_if_leaf(key: &str) {
        let k = encode_wide(key);
        // SAFETY: nome terminado em zero. Falha (tem subchaves) é o combinado.
        let _ = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, k.as_ptr()) };
    }

    pub fn delete_value(key: &str, value: &str) -> Result<bool, String> {
        let (k, v) = (encode_wide(key), encode_wide(value));
        // SAFETY: nomes terminados em zero.
        let status = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, k.as_ptr(), v.as_ptr()) };
        if status == 0 {
            Ok(true)
        } else if missing(status) {
            Ok(false)
        } else {
            Err(format!("error {status}"))
        }
    }
}

/// A entrada "Iniciar com o Windows" é deste exe? (O nome do valor é o antigo,
/// "Roblox Account Manager": só sai se o comando apontar para cá.) Puro.
fn autostart_points_here(command: &str, exe: &Path) -> bool {
    let exe = exe.to_string_lossy().to_lowercase();
    !exe.is_empty() && command.to_lowercase().contains(&exe)
}

/// Os alvos de registro de verdade.
struct WindowsRegistry;

impl RegistryCleaner for WindowsRegistry {
    fn remove(&self, item: Item) -> (Outcome, Option<String>, String) {
        #[cfg(windows)]
        {
            match item {
                Item::LicenseAnchor => {
                    let key = crate::license::anchor::REGISTRY_KEY;
                    let label = format!("HKCU\\{key}");
                    let parent = key.rsplit_once('\\').map(|(p, _)| p).unwrap_or(key);
                    match registry::delete_tree(key) {
                        Ok(found) => {
                            registry::delete_key_if_leaf(parent);
                            (if found { Outcome::Deleted } else { Outcome::Missing }, None, label)
                        }
                        Err(e) => (Outcome::Failed, Some(e), label),
                    }
                }
                Item::Autostart => {
                    let label = format!("HKCU\\{}\\{AUTOSTART_VALUE_NAME}", registry::RUN_KEY);
                    let Some(command) = registry::read_string(registry::RUN_KEY, AUTOSTART_VALUE_NAME) else {
                        return (Outcome::Missing, None, label);
                    };
                    let exe = std::env::current_exe().unwrap_or_default();
                    if !autostart_points_here(&command, &exe) {
                        return (Outcome::Kept, Some("it starts another program".into()), label);
                    }
                    let _ = registry::delete_value(registry::STARTUP_APPROVED_KEY, AUTOSTART_VALUE_NAME);
                    match registry::delete_value(registry::RUN_KEY, AUTOSTART_VALUE_NAME) {
                        Ok(true) => (Outcome::Deleted, None, label),
                        Ok(false) => (Outcome::Missing, None, label),
                        Err(e) => (Outcome::Failed, Some(e), label),
                    }
                }
                other => (Outcome::Refused, Some("not a registry item".into()), format!("{other:?}")),
            }
        }
        #[cfg(not(windows))]
        {
            (Outcome::Missing, None, format!("{item:?}"))
        }
    }
}

/// O código do produto instalado, se este exe é o da instalação.
#[cfg(windows)]
fn installed_product_code(app: &AppHandle<Wry>) -> Option<String> {
    let config = app.config();
    let manufacturer = config.bundle.publisher.clone()?;
    let product = config.product_name.clone()?;
    let install_dir = registry::read_string(&format!(r"Software\{manufacturer}\{product}"), "InstallDir")?;
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    if !exe_is_in_install_dir(&exe_dir, &install_dir) {
        return None;
    }
    let upgrade = config.bundle.windows.wix.as_ref()?.upgrade_code?.to_string();
    let packed = pack_guid(&upgrade)?;
    let from_upgrade: Vec<String> = registry::value_names(&format!(r"{}\{packed}", registry::UPGRADE_CODES_KEY))
        .iter()
        .filter_map(|v| unpack_guid(v))
        .collect();
    let entries: Vec<(String, String)> = registry::subkey_names(registry::UNINSTALL_KEY)
        .into_iter()
        .filter(|k| normalize_guid(k).is_some())
        .filter_map(|k| {
            let location = registry::read_string(&format!(r"{}\{k}", registry::UNINSTALL_KEY), "InstallLocation")?;
            Some((k, location))
        })
        .collect();
    pick_product_code(&from_upgrade, &entries, &install_dir)
}

#[cfg(not(windows))]
fn installed_product_code(_app: &AppHandle<Wry>) -> Option<String> {
    None
}

// ── estado e comandos da tela ───────────────────────────────────────────────

#[derive(Default)]
pub struct UninstallState {
    instance: Mutex<InstanceState>,
    busy: Mutex<()>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewItem {
    pub item: Item,
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewChoice {
    pub choice: UninstallChoice,
    pub bytes: u64,
    pub items: Vec<OverviewItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallOverview {
    pub language: Option<String>,
    pub data_dir: String,
    pub test_mode: bool,
    pub other_instance_running: bool,
    pub roblox_running: bool,
    pub can_remove_program: bool,
    pub choices: Vec<OverviewChoice>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallReport {
    pub choice: UninstallChoice,
    pub targets: Vec<TargetReport>,
    pub deleted: usize,
    pub failed: usize,
    pub refused: usize,
    /// As configurações do Roblox da pessoa ainda estavam para ser devolvidas
    /// (Roblox aberto): o diário ficou na pasta de dados.
    pub kept_settings_restore: bool,
    pub can_remove_program: bool,
}

/// Junta os alvos de um plano por item, com o tamanho de cada um.
fn overview_items(plan: &[super::Target]) -> Vec<OverviewItem> {
    let mut items: Vec<OverviewItem> = Vec::new();
    for target in plan {
        let bytes = target_size(target);
        let exists = target.path().is_none_or(|p| std::fs::symlink_metadata(p).is_ok());
        if !exists || matches!(target.item(), Item::EmptyFolder) {
            continue;
        }
        let path = target.path().map(|p| p.display().to_string()).unwrap_or_default();
        match items.iter_mut().find(|i| i.item == target.item()) {
            Some(existing) => existing.bytes += bytes,
            None => items.push(OverviewItem { item: target.item(), path, bytes }),
        }
    }
    items
}

#[tauri::command(async)]
fn uninstall_overview(app: AppHandle<Wry>) -> Result<UninstallOverview, String> {
    let other = poll_other_instance(&app);
    let (mut paths, guard) = resolve(&app);
    paths.keep_settings_restore = pending_settings_restore(&paths.data_dir);
    let choices = [UninstallChoice::KeepData, UninstallChoice::Accounts, UninstallChoice::Everything]
        .into_iter()
        .map(|choice| {
            let items = overview_items(&uninstall_plan(choice, &paths, &guard));
            OverviewChoice { choice, bytes: items.iter().map(|i| i.bytes).sum(), items }
        })
        .collect();
    let language = std::fs::read(paths.data_dir.join("RAMSettings.ini"))
        .ok()
        .and_then(|bytes| language_from_ini(&String::from_utf8_lossy(&bytes)));
    Ok(UninstallOverview {
        language,
        data_dir: paths.data_dir.display().to_string(),
        test_mode: paths.data_dir_forced,
        other_instance_running: other,
        roblox_running: roblox_running(),
        can_remove_program: !paths.data_dir_forced && installed_product_code(&app).is_some(),
        choices,
    })
}

/// Erros que a tela traduz (códigos, nunca frases).
pub const ERR_STILL_OPEN: &str = "UNINSTALL_APP_STILL_OPEN";
pub const ERR_NOT_CONFIRMED: &str = "UNINSTALL_NOT_CONFIRMED";
pub const ERR_BUSY: &str = "UNINSTALL_BUSY";

/// A porta de entrada do plano: confere a confirmação e a outra cópia. Pura
/// (o que roda fica com quem chama).
fn run_gate(choice: UninstallChoice, confirmed: bool, other_instance: bool) -> Result<(), &'static str> {
    if other_instance {
        return Err(ERR_STILL_OPEN);
    }
    if choice != UninstallChoice::KeepData && !confirmed {
        return Err(ERR_NOT_CONFIRMED);
    }
    Ok(())
}

#[tauri::command(async)]
fn uninstall_run(app: AppHandle<Wry>, choice: UninstallChoice, confirmed: bool) -> Result<UninstallReport, String> {
    let state = app.state::<UninstallState>();
    let _busy = state.busy.try_lock().map_err(|_| ERR_BUSY.to_string())?;
    run_gate(choice, confirmed, poll_other_instance(&app)).map_err(str::to_string)?;
    let (mut paths, guard) = resolve(&app);
    // Antes de apagar tudo: devolve as configurações do Roblox da pessoa, como
    // o app faz ao fechar — só com o Roblox fechado (aberto, ele regrava por
    // cima ao sair, e o diário fica para não se perder).
    #[cfg(windows)]
    if choice == UninstallChoice::Everything && pending_settings_restore(&paths.data_dir) && !roblox_running() {
        crate::platform::windows::restore_roblox_settings_in(&paths.data_dir);
    }
    paths.keep_settings_restore = pending_settings_restore(&paths.data_dir);
    let plan = uninstall_plan(choice, &paths, &guard);
    let targets = execute_plan(&plan, &guard, &WindowsRegistry);
    let count = |o: Outcome| targets.iter().filter(|t| t.outcome == o).count();
    for t in targets.iter().filter(|t| matches!(t.outcome, Outcome::Failed | Outcome::Refused)) {
        eprintln!("[uninstall] {:?} {}: {}", t.outcome, t.path, t.reason.clone().unwrap_or_default());
    }
    Ok(UninstallReport {
        choice,
        deleted: count(Outcome::Deleted),
        failed: count(Outcome::Failed),
        refused: count(Outcome::Refused),
        kept_settings_restore: choice == UninstallChoice::Everything && paths.keep_settings_restore,
        can_remove_program: !paths.data_dir_forced && installed_product_code(&app).is_some(),
        targets,
    })
}

/// Chama o Windows Installer para tirar o programa e fecha a tela. `false`:
/// não deu para saber qual é a instalação (a tela manda usar as
/// Configurações do Windows).
#[tauri::command(async)]
fn uninstall_remove_program(app: AppHandle<Wry>) -> Result<bool, String> {
    let (paths, _) = resolve(&app);
    if paths.data_dir_forced {
        return Ok(false);
    }
    let Some(args) = installed_product_code(&app).and_then(|code| msiexec_args(&code)) else {
        return Ok(false);
    };
    let system = env_dir("SystemRoot").unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let msiexec = system.join("System32").join("msiexec.exe");
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    spawn_hidden(&msiexec, &args)?;
    // Sai logo: o Windows Installer precisa do exe livre.
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        handle.exit(0);
    });
    Ok(true)
}

#[tauri::command]
fn uninstall_close(app: AppHandle<Wry>) {
    app.exit(0);
}

/// Pasta do WebView2 da tela (fora das pastas que ela pode apagar).
fn webview_data_dir() -> PathBuf {
    std::env::temp_dir().join("MultiAlt-uninstall")
}

/// Sobe a tela de desinstalação. Chamado no começo do `run()` do lib.rs.
pub fn run_uninstall_app(mut context: tauri::Context<Wry>) {
    // A janela principal do tauri.conf.json não abre aqui.
    context.config_mut().app.windows.clear();
    let result = tauri::Builder::default()
        .manage(UninstallState::default())
        .setup(|app| {
            let title = format!("Uninstall {}", app.config().product_name.clone().unwrap_or_else(|| "MultiAlt".into()));
            tauri::WebviewWindowBuilder::new(app, WINDOW_LABEL, tauri::WebviewUrl::App("index.html?view=uninstall".into()))
                .title(title)
                .inner_size(600.0, 680.0)
                .min_inner_size(520.0, 560.0)
                .center()
                .data_directory(webview_data_dir())
                .build()?;
            poll_other_instance(app.handle());
            Ok(())
        })
        .invoke_handler(crate::ipc_guard::guarded(tauri::generate_handler![
            uninstall_overview,
            uninstall_run,
            uninstall_remove_program,
            uninstall_close,
        ]))
        .build(context);
    match result {
        Ok(app) => app.run(|_, _| {}),
        Err(e) => eprintln!("[uninstall] could not open the uninstall screen: {e}"),
    }
}

#[cfg(test)]
mod uninstall_app_tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        std::iter::once("MultiAlt.exe").chain(list.iter().copied()).map(str::to_string).collect()
    }

    #[test]
    fn the_flags_are_exact_and_skip_the_exe_path() {
        assert!(wants_uninstall(&args(&["--uninstall"])));
        assert!(wants_uninstall(&args(&["--minimized", "--uninstall"])));
        assert!(!wants_uninstall(&args(&[])));
        assert!(!wants_uninstall(&args(&["--uninstalls"])));
        assert!(!wants_uninstall(&args(&["--launch", "--uninstall-me"])));
        assert!(!wants_uninstall(&["--uninstall".to_string()]), "the exe path itself is not a flag");
        assert!(wants_quit_for_uninstall(&args(&["--quit-for-uninstall"])));
        assert!(!wants_quit_for_uninstall(&args(&["--uninstall"])));
        // O pedido de fechar nunca abre outra tela de desinstalação.
        assert!(!wants_uninstall(&args(&["--uninstall", "--quit-for-uninstall"])));
    }

    #[test]
    fn the_command_line_parser_ignores_the_new_flags() {
        assert_eq!(crate::parse_cli_args(&args(&["--uninstall"])), Ok(None));
        assert_eq!(crate::parse_cli_args(&args(&["--quit-for-uninstall"])), Ok(None));
    }

    #[test]
    fn deleting_needs_the_confirmation_and_the_other_copy_closed() {
        assert_eq!(run_gate(UninstallChoice::KeepData, false, false), Ok(()));
        assert_eq!(run_gate(UninstallChoice::Accounts, false, false), Err(ERR_NOT_CONFIRMED));
        assert_eq!(run_gate(UninstallChoice::Everything, false, false), Err(ERR_NOT_CONFIRMED));
        assert_eq!(run_gate(UninstallChoice::Everything, true, false), Ok(()));
        for choice in [UninstallChoice::KeepData, UninstallChoice::Accounts, UninstallChoice::Everything] {
            assert_eq!(run_gate(choice, true, true), Err(ERR_STILL_OPEN), "{choice:?}");
        }
    }

    #[test]
    fn the_other_copy_gets_a_grace_period_then_one_request_every_ten_seconds() {
        let t0 = Instant::now();
        let mut state = InstanceState::default();
        assert!(!should_request_quit(&state, t0), "nothing seen yet");
        state.first_seen = Some(t0);
        assert!(!should_request_quit(&state, t0 + Duration::from_millis(500)));
        assert!(should_request_quit(&state, t0 + QUIT_GRACE));
        state.last_request = Some(t0 + QUIT_GRACE);
        assert!(!should_request_quit(&state, t0 + QUIT_GRACE + Duration::from_secs(3)));
        assert!(should_request_quit(&state, t0 + QUIT_GRACE + QUIT_RETRY));
    }

    #[test]
    fn the_language_is_read_from_the_general_section_only() {
        assert_eq!(language_from_ini("[General]\nLanguage=pt\n").as_deref(), Some("pt"));
        assert_eq!(language_from_ini("[Other]\nLanguage=de\n[General]\nLanguage = es \n").as_deref(), Some("es"));
        assert_eq!(language_from_ini("[General]\nLanguage=\n"), None);
        assert_eq!(language_from_ini(""), None);
    }

    #[test]
    fn guids_are_packed_like_the_windows_installer_does() {
        assert_eq!(
            pack_guid("{12345678-ABCD-EF01-2345-6789ABCDEF01}").as_deref(),
            Some("87654321DCBA10FE32547698BADCFE10")
        );
        assert_eq!(
            unpack_guid("87654321DCBA10FE32547698BADCFE10").as_deref(),
            Some("{12345678-ABCD-EF01-2345-6789ABCDEF01}")
        );
        let upgrade = "ea97e4e5-4634-554b-8c91-822b0b369761";
        assert_eq!(unpack_guid(&pack_guid(upgrade).unwrap()), normalize_guid(upgrade));
        for bad in ["", "not-a-guid", "{12345678-ABCD-EF01-2345-6789ABCDEF0}", "12345678ABCDEF0123456789ABCDEF01x", "{1234-5678}"] {
            assert_eq!(normalize_guid(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_product_code_comes_from_the_upgrade_code_or_the_install_folder() {
        let a = "{11111111-1111-1111-1111-111111111111}".to_string();
        let b = "{22222222-2222-2222-2222-222222222222}".to_string();
        let dir = r"C:\Users\x\AppData\Local\Programs\MultiAlt\";
        assert_eq!(pick_product_code(&[a.clone()], &[], dir), Some(a.clone()));
        let entries = vec![(a.clone(), r"C:\Elsewhere".to_string()), (b.clone(), dir.to_string())];
        assert_eq!(pick_product_code(&[], &entries, dir), Some(b.clone()));
        assert_eq!(pick_product_code(&[a.clone(), b.clone()], &entries, dir), Some(b.clone()));
        assert_eq!(pick_product_code(&[], &[], dir), None);
        assert_eq!(pick_product_code(&["junk".into()], &[("junk".into(), dir.into())], dir), None);
    }

    #[test]
    fn msiexec_only_gets_a_real_guid() {
        assert_eq!(
            msiexec_args("{12345678-abcd-ef01-2345-6789abcdef01}").unwrap(),
            vec!["/x", "{12345678-ABCD-EF01-2345-6789ABCDEF01}", "/passive", "/norestart"]
        );
        assert_eq!(msiexec_args("{x} & del C:\\"), None);
        assert_eq!(msiexec_args("/qn"), None);
    }

    #[test]
    fn the_exe_must_be_the_installed_one() {
        let dir = Path::new(r"C:\Users\x\AppData\Local\Programs\MultiAlt");
        assert!(exe_is_in_install_dir(dir, r"C:\Users\x\AppData\Local\Programs\MultiAlt\"));
        assert!(exe_is_in_install_dir(dir, r"c:\users\x\appdata\local\programs\multialt"));
        assert!(!exe_is_in_install_dir(Path::new(r"C:\dev\target\release"), r"C:\Users\x\AppData\Local\Programs\MultiAlt\"));
        assert!(!exe_is_in_install_dir(dir, ""));
    }

    #[test]
    fn autostart_is_only_removed_when_it_starts_this_exe() {
        let exe = Path::new(r"C:\Users\x\AppData\Local\Programs\MultiAlt\MultiAlt.exe");
        assert!(autostart_points_here(r#""C:\Users\x\AppData\Local\Programs\MultiAlt\MultiAlt.exe" --minimized"#, exe));
        assert!(autostart_points_here(r"c:\users\x\appdata\local\programs\multialt\multialt.exe", exe));
        assert!(!autostart_points_here(r#""C:\Tools\Roblox Account Manager.exe""#, exe));
        assert!(!autostart_points_here("anything", Path::new("")));
    }

    #[test]
    fn the_constants_match_the_app_config_and_the_plugins() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let identifier = conf["identifier"].as_str().unwrap();
        assert_eq!(APP_IDENTIFIER, identifier);
        assert_eq!(single_instance_mutex_name(identifier), format!("{identifier}-sim"));
        assert!(normalize_guid(conf["bundle"]["windows"]["wix"]["upgradeCode"].as_str().unwrap()).is_some());
        let lib = include_str!("../lib.rs");
        assert!(lib.contains(&format!(".app_name(\"{AUTOSTART_VALUE_NAME}\")")), "autostart value name drifted");
    }

    /// O nome do mutex do plugin muda com a feature `semver` dele (ganha a
    /// versão do app): ligada, a tela não enxergaria a outra cópia aberta.
    #[test]
    fn the_single_instance_mutex_name_matches_the_plugin() {
        let cargo = include_str!("../../Cargo.toml");
        let line = cargo.lines().find(|l| l.trim_start().starts_with("tauri-plugin-single-instance")).unwrap();
        assert!(!line.contains("semver"), "{line}");
    }

    /// Os comandos do `generate_handler!` desta tela, lidos do próprio fonte.
    fn registered_uninstall_commands() -> Vec<String> {
        let source = include_str!("app.rs");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let start = production.find("tauri::generate_handler![").expect("generate_handler!") + "tauri::generate_handler![".len();
        let end = start + production[start..].find(']').expect("end of generate_handler!");
        production[start..end].split(',').map(str::trim).filter(|c| !c.is_empty()).map(str::to_string).collect()
    }

    /// A tela de desinstalação tem de funcionar sempre: sem key, com a key
    /// vencida, com o servidor fora do ar. Ela é um app à parte que nunca liga o
    /// trinco da licença (fica no padrão, trancado), e o `ipc_guard::guarded`
    /// consulta o portão: na build PRO, todo comando dela era recusado com
    /// `LICENSE_REQUIRED` e a tela não listava nada (28/11/2026). Nenhum modo
    /// do portão recusa um comando dela; comando novo aqui entra na lista.
    #[test]
    fn the_license_gate_never_refuses_the_uninstall_screen() {
        use crate::license::gate::{refusal, GateMode};
        let commands = registered_uninstall_commands();
        assert_eq!(commands, ["uninstall_overview", "uninstall_run", "uninstall_remove_program", "uninstall_close"]);
        assert_eq!(commands, crate::license::gate::UNINSTALL_SCREEN_COMMANDS);
        for command in &commands {
            for mode in [GateMode::Locked, GateMode::FreeOnly, GateMode::Open] {
                assert_eq!(refusal(command, mode), None, "{command} refused with the gate {mode:?}");
            }
        }
    }

    #[test]
    fn the_uninstall_screen_never_touches_roblox_nor_runs_the_updater() {
        let source = include_str!("app.rs");
        let production = source.split("#[cfg(test)]").next().unwrap();
        for forbidden in ["kill_", "TerminateProcess", "tauri_plugin_updater", "single_instance::init", "launch_roblox", "ROBLOX Corporation"] {
            assert!(!production.contains(forbidden), "{forbidden}");
        }
        let plan = include_str!("mod.rs");
        let plan = plan.split("#[cfg(test)]").next().unwrap();
        assert!(!plan.contains("\"Roblox\""), "the plan must never name Roblox's own folder");
    }

    /// O atualizador (MSI silencioso) e o template nunca chegam ao plano: só a
    /// tela, com a escolha e a confirmação.
    #[test]
    fn only_the_uninstall_screen_runs_the_plan() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let p = entry.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().is_some_and(|e| e == "rs") {
                    out.push(p);
                }
            }
        }
        let mut files = Vec::new();
        walk(&src, &mut files);
        let call = ["execute", "_plan("].concat();
        for file in files {
            if file.parent().is_some_and(|p| p.ends_with("uninstall")) {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap_or_default();
            assert!(!text.contains(&call), "{} runs the uninstall plan", file.display());
        }
        let updater = include_str!("../commands/updater.rs");
        assert!(!updater.contains("uninstall::"), "the updater must never reach the uninstall code");
        let wxs = include_str!("../../wix-peruser.wxs");
        assert!(!wxs.contains(UNINSTALL_FLAG), "the installer must not run the uninstall screen (entry point b is off)");
    }

    #[test]
    fn the_main_app_quits_on_request_and_opens_the_screen_first_thing() {
        let lib = include_str!("../lib.rs");
        let run = &lib[lib.find("pub fn run()").unwrap()..];
        let uninstall = run.find("wants_uninstall(").expect("run() must check --uninstall");
        let accounts = run.find("AccountStore::new").unwrap();
        assert!(uninstall < accounts, "the uninstall screen opens before the accounts are loaded");
        assert!(lib.contains("wants_quit_for_uninstall(&args)"), "the running copy must quit when asked");
    }

    #[test]
    fn the_overview_reaches_the_screen_in_camel_case() {
        let overview = UninstallOverview {
            language: Some("pt".into()),
            data_dir: "d".into(),
            test_mode: false,
            other_instance_running: true,
            roblox_running: false,
            can_remove_program: true,
            choices: vec![OverviewChoice { choice: UninstallChoice::Accounts, bytes: 3, items: vec![] }],
        };
        let v = serde_json::to_value(overview).unwrap();
        assert_eq!(v["otherInstanceRunning"], true);
        assert_eq!(v["canRemoveProgram"], true);
        assert_eq!(v["choices"][0]["choice"], "accounts");
    }
}

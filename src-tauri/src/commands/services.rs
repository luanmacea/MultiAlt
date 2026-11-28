// Comandos do servidor web local e do Nexus (com os moldes de quando a feature
// não entra na build), `export_nexus_lua`, e os comandos que só abrem um
// endereço fixo no navegador. Incluído na raiz do crate por `lib.rs`.

/// O repositório **público** (mesmo na versão paga): issues, estrela, docs.
const REPO_URL: &str = "https://github.com/luanmacea/MultiAlt";
const DISCORD_INVITE_URL: &str = "https://discord.gg/NPvyWgKbfH";

/// Os stores que o Tauri gerencia vivem até o processo acabar: o servidor web
/// os recebe como `'static`.
#[cfg(feature = "webserver")]
fn managed_for_app_lifetime<T>(store: &T) -> &'static T {
    // SAFETY: `store` é um estado gerenciado pelo Tauri (`app.manage`), que
    // nunca é removido nem solto enquanto o processo roda.
    unsafe { &*(store as *const T) }
}

// ---------------------------------------------------------------------------
// Web server
// ---------------------------------------------------------------------------

#[cfg(feature = "webserver")]
#[tauri::command]
async fn start_web_server(
    accounts: tauri::State<'_, AccountStore>,
    settings: tauri::State<'_, SettingsStore>,
) -> Result<u16, String> {
    let accounts = managed_for_app_lifetime(accounts.inner());
    let settings = managed_for_app_lifetime(settings.inner());
    api::server::start(accounts, settings).await
}

#[cfg(feature = "webserver")]
#[tauri::command]
fn stop_web_server() -> Result<(), String> {
    api::server::stop()
}

#[cfg(feature = "webserver")]
#[tauri::command]
fn get_web_server_status() -> serde_json::Value {
    serde_json::json!({ "running": api::server::is_running(), "port": api::server::get_port() })
}

#[cfg(not(feature = "webserver"))]
const WEB_SERVER_DISABLED: &str = "Web server is disabled in this build";

#[cfg(not(feature = "webserver"))]
#[tauri::command]
fn start_web_server() -> Result<u16, String> {
    Err(WEB_SERVER_DISABLED.to_string())
}

#[cfg(not(feature = "webserver"))]
#[tauri::command]
fn stop_web_server() -> Result<(), String> {
    Err(WEB_SERVER_DISABLED.to_string())
}

#[cfg(not(feature = "webserver"))]
#[tauri::command]
fn get_web_server_status() -> serde_json::Value {
    serde_json::json!({ "running": false, "port": 0 })
}

// ---------------------------------------------------------------------------
// Nexus
// ---------------------------------------------------------------------------

/// O `Nexus.lua` que vai dentro do binário.
#[cfg(feature = "nexus")]
pub(crate) fn nexus_lua_asset() -> &'static str {
    include_str!("../../assets/Nexus.lua")
}

#[cfg(feature = "nexus")]
#[tauri::command]
async fn start_nexus_server(app: tauri::AppHandle, settings: tauri::State<'_, SettingsStore>) -> Result<u16, String> {
    let port = nexus::port_or_default(settings.get_int("AccountControl", "NexusPort"));
    let allow_external = settings.get_bool("AccountControl", "AllowExternalConnections");
    nexus::websocket::nexus().start(port, allow_external, app).await
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn stop_nexus_server() -> Result<(), String> {
    nexus::websocket::nexus().stop();
    Ok(())
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn get_nexus_status() -> nexus::websocket::NexusStatus {
    nexus::websocket::nexus().get_status()
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn get_nexus_accounts() -> Vec<nexus::websocket::AccountView> {
    nexus::websocket::nexus().get_accounts()
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn add_nexus_account(username: String) -> Result<(), String> {
    nexus::websocket::nexus().add_account(&username)
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn remove_nexus_accounts(usernames: Vec<String>) -> Result<(), String> {
    nexus::websocket::nexus().remove_accounts(&usernames);
    Ok(())
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn update_nexus_account(account: nexus::websocket::AccountView) -> Result<(), String> {
    nexus::websocket::nexus().update_account(account);
    Ok(())
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn nexus_send_command(message: String) -> Result<(), String> {
    nexus::websocket::nexus().send_command(&message);
    Ok(())
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn nexus_send_to_all(message: String) -> Result<(), String> {
    nexus::websocket::nexus().send_to_all(&message);
    Ok(())
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn get_nexus_log() -> Vec<String> {
    nexus::websocket::nexus().get_log()
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn clear_nexus_log() -> Result<(), String> {
    nexus::websocket::nexus().clear_log();
    Ok(())
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn get_nexus_elements() -> Vec<nexus::websocket::CustomElement> {
    nexus::websocket::nexus().get_elements()
}

#[cfg(feature = "nexus")]
#[tauri::command]
fn set_nexus_element_value(name: String, value: String) -> Result<(), String> {
    nexus::websocket::nexus().set_element_value(&name, &value);
    Ok(())
}

/// A linha do `Nexus.lua` embutido que o export preenche com a senha.
#[cfg(feature = "nexus")]
const NEXUS_LUA_PASSWORD_LINE: &str = "local NEXUS_PASSWORD = \"\"";

/// O `Nexus.lua` com a senha do Nexus já preenchida (auditoria A-02). A senha
/// vai como string Lua de escapes decimais (`"\104\105"`): nenhum caractere
/// dela (aspas, `]]`, barra, quebra de linha) consegue sair da string. Senha
/// vazia: o arquivo sai igual ao embutido.
#[cfg(feature = "nexus")]
fn nexus_lua_with_password(asset: &str, password: &str) -> String {
    if password.is_empty() {
        return asset.to_string();
    }
    let literal: String = password.bytes().map(|b| format!("\\{b}")).collect();
    asset.replacen(NEXUS_LUA_PASSWORD_LINE, &format!("local NEXUS_PASSWORD = \"{literal}\""), 1)
}

/// Grava o `Nexus.lua` na pasta de trabalho do processo e devolve o caminho.
/// Com senha do Nexus configurada, o arquivo já sai com ela.
#[cfg(feature = "nexus")]
#[tauri::command]
fn export_nexus_lua(settings: tauri::State<'_, SettingsStore>) -> Result<String, String> {
    let dir = std::env::current_dir().map_err(|e| format!("Failed to read current directory: {e}"))?;
    let path = dir.join("Nexus.lua");
    let password = settings.get_string("AccountControl", "NexusPassword");
    let script = nexus_lua_with_password(nexus_lua_asset(), &password);
    std::fs::write(&path, script).map_err(|e| format!("Failed to write Nexus.lua: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(not(feature = "nexus"))]
const NEXUS_DISABLED: &str = "Nexus is disabled in this build";

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn start_nexus_server() -> Result<u16, String> {
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn stop_nexus_server() -> Result<(), String> {
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn get_nexus_status() -> serde_json::Value {
    serde_json::json!({ "running": false, "port": null, "connected_count": 0 })
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn get_nexus_accounts() -> Vec<serde_json::Value> {
    Vec::new()
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn add_nexus_account(username: String) -> Result<(), String> {
    let _ = username;
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn remove_nexus_accounts(usernames: Vec<String>) -> Result<(), String> {
    let _ = usernames;
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn update_nexus_account(account: serde_json::Value) -> Result<(), String> {
    let _ = account;
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn nexus_send_command(message: String) -> Result<(), String> {
    let _ = message;
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn nexus_send_to_all(message: String) -> Result<(), String> {
    let _ = message;
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn get_nexus_log() -> Vec<String> {
    Vec::new()
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn clear_nexus_log() -> Result<(), String> {
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn get_nexus_elements() -> Vec<serde_json::Value> {
    Vec::new()
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn set_nexus_element_value(name: String, value: String) -> Result<(), String> {
    let _ = (name, value);
    Err(NEXUS_DISABLED.to_string())
}

#[cfg(not(feature = "nexus"))]
#[tauri::command]
fn export_nexus_lua() -> Result<String, String> {
    Err(NEXUS_DISABLED.to_string())
}

// ---------------------------------------------------------------------------
// Endereços fixos no navegador
// ---------------------------------------------------------------------------

/// No Windows o endereço passa por `cmd /C start`: só vai para lá endereço
/// fixo, sem nada que o `cmd` leia como outro comando ou argumento.
fn url_is_safe_to_open(url: &str) -> bool {
    (url.starts_with("https://") || url.starts_with("http://"))
        && !url.chars().any(|c| c.is_whitespace() || c.is_control() || "&|^<>\"'%`".contains(c))
}

/// Abre `url` no navegador padrão, sem janela de console.
pub(crate) fn open_url_in_browser(url: &str) -> Result<(), String> {
    if !url_is_safe_to_open(url) {
        return Err(format!("Refusing to open this address: {url}"));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut opener = std::process::Command::new("cmd");
        // `start` abre no programa padrão; o "" vazio é o título que ele espera
        opener.args(["/C", "start", "", url]).creation_flags(CREATE_NO_WINDOW);
        return opener
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open URL: {e}"));
    }
    #[cfg(target_os = "macos")]
    {
        return std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open URL: {e}"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        return std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open URL: {e}"));
    }
    #[cfg(not(any(target_os = "windows", unix)))]
    {
        return Err("Opening URL is not supported on this platform".to_string());
    }
}

#[tauri::command]
fn open_repo_url() -> Result<(), String> {
    open_url_in_browser(REPO_URL)
}

#[tauri::command]
fn open_discord_invite() -> Result<(), String> {
    open_url_in_browser(DISCORD_INVITE_URL)
}

#[tauri::command]
fn license_open_store() -> Result<(), String> {
    open_url_in_browser(crate::license::client::LICENSE_STORE_URL)
}

/// O formulário de issue de cada tipo. A tela escolhe o tipo, nunca o endereço.
fn feedback_form_url(kind: &str) -> Result<String, String> {
    let template = match kind {
        "bug" => "bug_report.yml",
        "idea" => "feature_request.yml",
        other => return Err(format!("Unknown feedback kind: {other}")),
    };
    Ok(format!("{REPO_URL}/issues/new?template={template}"))
}

#[tauri::command]
fn open_feedback_form(kind: String) -> Result<(), String> {
    open_url_in_browser(&feedback_form_url(&kind)?)
}

/// O nome da edição que vai no relatório, a partir do canal de features da build.
fn edition_label(feature_channel: &str) -> &'static str {
    if feature_channel == PRO_FEATURE_CHANNEL {
        "PRO complete"
    } else if feature_channel == PRO_STANDARD_FEATURE_CHANNEL {
        "PRO standard"
    } else if feature_channel == "nexus-ws" {
        "complete"
    } else {
        "standard"
    }
}

fn os_label() -> String {
    #[cfg(target_os = "windows")]
    {
        return platform::windows::os_version_label();
    }
    #[cfg(not(target_os = "windows"))]
    {
        return format!("{} {}", std::env::consts::OS, std::env::consts::ARCH);
    }
}

/// Versão, edição e sistema, para o relatório de problema e o formulário.
#[tauri::command]
fn get_report_environment(app: tauri::AppHandle) -> serde_json::Value {
    serde_json::json!({
        "version": app.package_info().version.to_string(),
        "edition": edition_label(RUNNING_FEATURE_CHANNEL),
        "os": os_label(),
    })
}

/// A barra de título das janelas no Windows: escura ou clara conforme o tema
/// do app (`General.ThemeWindowsNavbar` ligado), ou a do sistema (desligado).
#[tauri::command]
fn sync_windows_navbar_theme(
    app: tauri::AppHandle,
    settings: tauri::State<'_, SettingsStore>,
    theme: tauri::State<'_, ThemeStore>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let wanted = if settings.get_bool("General", "ThemeWindowsNavbar") {
            let dark = theme.get().map(|t| t.dark_top_bar).unwrap_or(true);
            Some(if dark { tauri::Theme::Dark } else { tauri::Theme::Light })
        } else {
            None
        };
        for window in app.webview_windows().values() {
            let _ = window.set_theme(wanted);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&app, &settings, &theme);
    }
    Ok(())
}

#[cfg(test)]
mod services_command_tests {
    use super::*;

    #[test]
    fn feedback_kinds_map_to_the_public_issue_forms() {
        assert_eq!(
            feedback_form_url("bug").unwrap(),
            "https://github.com/luanmacea/MultiAlt/issues/new?template=bug_report.yml"
        );
        assert_eq!(
            feedback_form_url("idea").unwrap(),
            "https://github.com/luanmacea/MultiAlt/issues/new?template=feature_request.yml"
        );
        for other in ["Bug", "", "https://evil.example", "bug&calc"] {
            assert_eq!(feedback_form_url(other), Err(format!("Unknown feedback kind: {other}")));
        }
    }

    #[test]
    fn only_fixed_addresses_reach_the_browser() {
        for url in [REPO_URL, DISCORD_INVITE_URL, crate::license::client::LICENSE_STORE_URL] {
            assert!(url_is_safe_to_open(url), "{url}");
        }
        assert!(url_is_safe_to_open(&feedback_form_url("bug").unwrap()));
        for bad in ["https://a.example/?x=1&calc", "https://a b", "file:///c:/x", "https://a\"b", "https://a^b", "https://a|b"] {
            assert!(!url_is_safe_to_open(bad), "{bad}");
            assert!(open_url_in_browser(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_edition_comes_from_the_feature_channel() {
        assert_eq!(edition_label("nexus-ws"), "complete");
        assert_eq!(edition_label(PRO_FEATURE_CHANNEL), "PRO complete");
        assert_eq!(edition_label(PRO_STANDARD_FEATURE_CHANNEL), "PRO standard");
        assert_eq!(edition_label("standard"), "standard");
        assert_eq!(edition_label("anything"), "standard");
    }

    #[cfg(not(feature = "webserver"))]
    #[test]
    fn without_the_web_server_its_commands_say_so() {
        assert_eq!(start_web_server(), Err("Web server is disabled in this build".to_string()));
        assert_eq!(stop_web_server(), Err("Web server is disabled in this build".to_string()));
        assert_eq!(get_web_server_status(), serde_json::json!({ "running": false, "port": 0 }));
    }

    #[cfg(feature = "webserver")]
    #[test]
    fn the_web_server_status_is_stopped_with_port_zero() {
        assert_eq!(get_web_server_status(), serde_json::json!({ "running": false, "port": 0 }));
    }

    #[cfg(not(feature = "nexus"))]
    #[test]
    fn without_nexus_its_commands_are_empty_or_refused() {
        assert_eq!(
            get_nexus_status(),
            serde_json::json!({ "running": false, "port": null, "connected_count": 0 })
        );
        assert!(get_nexus_accounts().is_empty());
        assert_eq!(export_nexus_lua(), Err("Nexus is disabled in this build".to_string()));
    }
}

/// Guarda do projeto todo: programa de console aberto pelo backend vai com
/// `CREATE_NO_WINDOW` (senão abre uma janela preta na tela do usuário). Varre
/// os `.rs` de `src/` atrás de `Command::new("<programa de console>")` e exige
/// `creation_flags` logo depois.
#[cfg(test)]
mod console_window_tests {
    use std::path::Path;

    /// Programas de console (com e sem `.exe`).
    const CONSOLE_PROGRAMS: &[&str] = &[
        "cmd", "powershell", "pwsh", "python", "py", "pythonw", "taskkill", "tasklist", "reg", "netsh",
        "wmic", "sc", "schtasks", "ipconfig", "getmac", "where", "whoami", "icacls", "attrib", "robocopy",
    ];
    /// Quantas linhas depois da criação o `creation_flags` pode aparecer.
    const WINDOW: usize = 20;

    fn rust_files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                rust_files(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    /// O programa entre aspas logo depois de `Command::new(`, se houver.
    fn spawned_program(line: &str) -> Option<String> {
        let marker = ["Command", "::new(\""].concat();
        let start = line.find(&marker)? + marker.len();
        let rest = &line[start..];
        let program = &rest[..rest.find('"')?];
        Some(program.to_ascii_lowercase().trim_end_matches(".exe").to_string())
    }

    #[test]
    fn console_programs_are_started_without_a_window() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        rust_files(&src, &mut files);
        assert!(files.len() > 50, "the scan must see the source tree ({} files)", files.len());

        let mut offenders = Vec::new();
        for file in &files {
            let text = std::fs::read_to_string(file).unwrap_or_default();
            let lines: Vec<&str> = text.lines().collect();
            for (i, line) in lines.iter().enumerate() {
                let Some(program) = spawned_program(line) else { continue };
                if !CONSOLE_PROGRAMS.contains(&program.as_str()) {
                    continue;
                }
                let end = (i + WINDOW).min(lines.len());
                if !lines[i..end].iter().any(|l| l.contains("creation_flags(")) {
                    offenders.push(format!("{}:{} ({program})", file.display(), i + 1));
                }
            }
        }
        assert!(offenders.is_empty(), "console programs started without CREATE_NO_WINDOW: {offenders:#?}");
    }

    #[test]
    fn the_scan_recognises_a_console_spawn() {
        let line = ["let c = std::process::", "Command", "::new(\"CMD.exe\")"].concat();
        assert_eq!(spawned_program(&line).as_deref(), Some("cmd"));
        assert_eq!(spawned_program("no spawn here"), None);
    }
}

// Auditoria A-02 (19/11/2026): o `Nexus.lua` exportado sai com a senha do
// Nexus (`AccountControl.NexusPassword`) já preenchida, e manda `password=` no
// handshake. Senha vazia: o arquivo sai igual ao embutido.
#[cfg(all(test, feature = "nexus"))]
mod nexus_lua_password_tests {
    use super::*;

    /// Lê de volta a string Lua `"\ddd\ddd..."` que o export grava.
    fn decode_lua_decimal(literal: &str) -> String {
        let inner = literal.trim().trim_start_matches('"').trim_end_matches('"');
        let bytes: Vec<u8> = inner.split('\\').filter(|p| !p.is_empty()).map(|p| p.parse::<u8>().unwrap()).collect();
        String::from_utf8(bytes).unwrap()
    }

    #[test]
    fn the_shipped_script_has_one_password_slot_and_sends_it_in_the_handshake() {
        let lua = nexus_lua_asset();
        assert_eq!(lua.matches(NEXUS_LUA_PASSWORD_LINE).count(), 1, "one empty slot");
        assert!(lua.contains("&password=%s"), "the handshake sends the password next to the name");
        assert!(lua.contains("env.Nexus_Password or NEXUS_PASSWORD"), "a script can still set it itself");
    }

    #[test]
    fn an_empty_password_leaves_the_script_as_shipped() {
        assert_eq!(nexus_lua_with_password(nexus_lua_asset(), ""), nexus_lua_asset());
    }

    #[test]
    fn the_password_is_written_as_a_lua_escape_that_reads_back_exactly() {
        for password in ["hunter22", "a\"b]]c\\d\n'e", "senha çé 密码"] {
            let lua = nexus_lua_with_password(nexus_lua_asset(), password);
            assert!(!lua.contains(NEXUS_LUA_PASSWORD_LINE), "the slot is filled");
            let line = lua.lines().find(|l| l.starts_with("local NEXUS_PASSWORD = ")).unwrap();
            let literal = &line["local NEXUS_PASSWORD = ".len()..];
            assert!(literal.chars().all(|c| c == '"' || c == '\\' || c.is_ascii_digit()), "{literal}");
            assert_eq!(decode_lua_decimal(literal), password);
        }
    }

    #[test]
    fn the_export_reads_the_password_from_the_settings() {
        let source = include_str!("services.rs");
        let export = &source[source.find("fn export_nexus_lua(settings").expect("export takes the settings")..];
        let export = &export[..export.find("\n}\n").unwrap()];
        assert!(export.contains("\"AccountControl\", \"NexusPassword\""), "{export}");
        assert!(export.contains("nexus_lua_with_password("), "{export}");
    }
}

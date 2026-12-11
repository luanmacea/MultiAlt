// "Iniciar com o Windows" com um argumento próprio (onda 3 do lote RAM+). Ver
// docs/features/presets.md ("Ao ligar o Windows").
//
// A entrada de inicialização é a do plugin de autostart (a mesma de sempre,
// ligada em Settings › App); agora ela passa `--autostart`, e só assim o app
// sabe que foi aberto pelo Windows — é o que deixa o preset de inicialização
// (PRO, commands/launch_preset_startup.rs) rodar só nessa hora e nunca quando
// a pessoa abre o app à mão.
//
// Quem ligou a opção antes desta versão tem a entrada sem o argumento: ao
// abrir, ela é regravada (`refresh_autostart_entry`) **só se abre este mesmo
// exe**. Outra cópia (o exe de teste, um portátil, a outra edição instalada em
// outro lugar) nunca toca a entrada: o plugin grava o `current_exe()`, e
// regravar a tomaria para essa cópia. Desligada, nada é tocado.

/// O argumento que a entrada de inicialização passa.
const AUTOSTART_ARG: &str = "--autostart";

/// O app foi aberto pela entrada de inicialização do Windows?
#[allow(dead_code)]
fn started_by_windows(args: &[String]) -> bool {
    args.iter().skip(1).any(|arg| arg == AUTOSTART_ARG)
}

/// O exe que a linha de comando da entrada abre (com ou sem aspas).
fn entry_exe(entry: &str) -> &str {
    let entry = entry.trim();
    match entry.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(""),
        None => entry.split(" --").next().unwrap_or(entry).trim(),
    }
}

/// A entrada de inicialização que existe precisa ganhar o `--autostart`? Só
/// quando ela abre **este mesmo exe** e ainda não tem o argumento. Entrada de
/// outra cópia (o exe de teste, um portátil, a outra edição) nunca é tocada:
/// o plugin grava o `current_exe()`, e regravar tomaria a entrada para esta
/// cópia (auditoria da onda 3).
fn entry_needs_argument(existing: Option<&str>, current_exe: &str) -> bool {
    let Some(entry) = existing.map(str::trim).filter(|e| !e.is_empty()) else {
        return false;
    };
    let has_argument = entry.split_whitespace().any(|part| part == AUTOSTART_ARG);
    !has_argument && entry_exe(entry).eq_ignore_ascii_case(current_exe.trim())
}

/// O valor que o plugin grava em `HKCU\...\Run` (nome "Roblox Account Manager").
#[cfg(windows)]
fn current_autostart_entry() -> Option<String> {
    crate::uninstall::app::autostart_entry()
}

/// Fora do Windows não há entrada antiga para corrigir: nada é regravado.
#[cfg(not(windows))]
fn current_autostart_entry() -> Option<String> {
    None
}

/// Regrava a entrada de inicialização com o argumento só quando ela é a deste
/// mesmo exe e ainda não o tem (`entry_needs_argument`). Falha vira log: não
/// muda nada do resto do app.
fn refresh_autostart_entry(app: &tauri::AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    if !entry_needs_argument(current_autostart_entry().as_deref(), &exe.to_string_lossy()) {
        return;
    }
    if let Err(e) = app.autolaunch().enable() {
        eprintln!("Could not refresh the start-with-Windows entry: {e}");
    }
}

/// Build grátis: rodar presets é PRO (`launch_presets`), não há o que abrir.
fn start_startup_preset(_app: tauri::AppHandle) {}

#[cfg(test)]
mod autostart_args_tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        std::iter::once("MultiAlt.exe").chain(list.iter().copied()).map(str::to_string).collect()
    }

    #[test]
    fn only_the_windows_entry_counts_as_a_start_up() {
        assert!(started_by_windows(&args(&["--autostart"])));
        assert!(started_by_windows(&args(&["--minimized", "--autostart"])));
        assert!(!started_by_windows(&args(&[])));
        assert!(!started_by_windows(&args(&["--preset", "--autostart-later"])));
        // O caminho do executável não conta, mesmo que tenha o texto.
        assert!(!started_by_windows(&["--autostart".to_string()]));
    }

    /// A entrada nova passa o argumento (lib.rs, `autostart_plugin`).
    #[test]
    fn the_autostart_entry_passes_the_argument() {
        let lib = include_str!("../lib.rs");
        let plugin = lib.split("fn autostart_plugin()").nth(1).expect("autostart_plugin");
        let body = &plugin[..plugin.find("\n}\n").expect("end")];
        assert!(body.contains(".arg(AUTOSTART_ARG)"), "{body}");
        assert!(body.contains(".app_name(\"Roblox Account Manager\")"), "o nome antigo fica: {body}");
    }

    // ── só a entrada deste mesmo exe ganha o argumento (auditoria da onda 3) ──
    // O plugin grava o `current_exe()`: regravar em toda abertura fazia qualquer
    // cópia aberta (o exe de teste, um portátil em Downloads, a outra edição)
    // tomar a entrada de inicialização para si.

    const EXE: &str = r"C:\Users\me\AppData\Local\MultiAlt\MultiAlt.exe";

    #[test]
    fn the_old_entry_of_this_same_exe_gets_the_argument() {
        let old = format!("\"{EXE}\"");
        assert!(entry_needs_argument(Some(&old), EXE));
        assert!(entry_needs_argument(Some(&old.to_uppercase()), EXE), "o Windows não diferencia caixa");
        assert!(entry_needs_argument(Some(EXE), EXE), "sem aspas também");
        assert!(entry_needs_argument(Some(&format!("\"{EXE}\" --minimized")), EXE));
        // Formato real do plugin (auto-launch 0.5): caminho sem aspas, um espaço
        // e os argumentos, que antes desta versão eram nenhum.
        let spaced = r"C:\Program Files\MultiAlt\MultiAlt.exe";
        assert!(entry_needs_argument(Some(&format!("{spaced} ")), spaced));
        assert!(!entry_needs_argument(Some(&format!("{spaced} --autostart")), spaced));
        assert!(!entry_needs_argument(Some(&format!("{spaced} ")), EXE));
    }

    #[test]
    fn opening_from_another_path_leaves_the_entry_alone() {
        let other = r#""C:\Users\me\Desktop\MultiAlt-testes\MultiAlt-test-pro.exe""#;
        assert!(!entry_needs_argument(Some(other), EXE));
        let portable = r"C:\Users\me\Downloads\MultiAlt.exe";
        assert!(!entry_needs_argument(Some(&format!("\"{EXE}\"")), portable));
    }

    #[test]
    fn an_entry_that_already_has_the_argument_or_none_is_left_alone() {
        assert!(!entry_needs_argument(Some(&format!("\"{EXE}\" --autostart")), EXE));
        assert!(!entry_needs_argument(None, EXE));
        assert!(!entry_needs_argument(Some(""), EXE));
    }

    /// `refresh_autostart_entry` só chama o `enable()` do plugin quando a
    /// decisão acima diz sim (nunca só por estar ligada).
    #[test]
    fn the_refresh_only_rewrites_when_the_decision_says_so() {
        let src = include_str!("autostart_args.rs").replace("\r\n", "\n");
        let from = src.find("fn refresh_autostart_entry(").expect("refresh");
        let body = &src[from..from + src[from..].find("\n}\n").expect("end")];
        let decision = body.find("entry_needs_argument(").expect("usa a decisão");
        let enable = body.find(".enable()").expect("enable");
        assert!(decision < enable, "{body}");
        assert!(!body.contains("is_enabled()"), "estar ligada não basta: {body}");
    }

    /// O argumento não é opção da linha de comando: `parse_cli_args` o ignora.
    #[test]
    fn the_command_line_ignores_the_argument() {
        assert_eq!(parse_cli_args(&args(&["--autostart"])), Ok(None));
    }
}

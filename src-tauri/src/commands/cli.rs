// Linha de comando (ideia 52, docs/features/command-line.md):
//
//   MultiAlt.exe --launch "<conta>" [--place <id>]
//   MultiAlt.exe --preset "<nome>"
//   MultiAlt.exe --join "<link do Roblox>" [--launch "<conta>"]
//
// Funciona com o app fechado (ele abre e executa) e aberto (o plugin de
// instância única entrega os argumentos à instância que já roda). Nada de
// atalho de teclado global: é o que scripts, o Agendador de Tarefas ou um
// atalho do Windows chamam.
//
// O backend só **entende e entrega** o pedido. Quem executa é a tela, pelo
// fluxo normal dela — o mesmo da bandeja (`tray-launch-preset`): pergunta antes
// de entrar com uma conta que já está num jogo e respeita a regra nº 1 (o
// launch não é recusado à toa). Aqui nunca se abre cliente nenhum.

/// O pedido da linha de comando, já entendido. `account` é o apelido, o nome de
/// usuário ou o user id, como a pessoa digitou; quem acha a conta é a tela.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum CliCommand {
    #[serde(rename_all = "camelCase")]
    Launch { account: String, place_id: Option<i64> },
    #[serde(rename_all = "camelCase")]
    Preset { name: String },
    /// Entrar por um link do Roblox (ideia 80, 02/12/2026): com `account`, só ela;
    /// sem, as contas selecionadas na tela. Quem entende o link é o
    /// `resolve_join_link`, como no campo Join link.
    #[serde(rename_all = "camelCase")]
    Join { link: String, account: Option<String> },
}

/// O link do `--join` mais longo que se aceita (um link do Roblox cabe com folga).
const JOIN_LINK_MAX: usize = 2048;

/// Lê os argumentos (o primeiro é o caminho do executável). `Ok(None)`: nada
/// para fazer (nenhuma das duas opções, ou só opções que este app não conhece —
/// o iniciar com o Windows, por exemplo, passa as suas). `Err`: opção nossa mal
/// escrita; vai para o log e o app segue como se nada tivesse sido pedido.
fn parse_cli_args(args: &[String]) -> Result<Option<CliCommand>, String> {
    let mut launch: Option<String> = None;
    let mut preset: Option<String> = None;
    let mut place: Option<String> = None;
    let mut join: Option<String> = None;

    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag, Some(value.to_string())),
            _ => (arg.as_str(), None),
        };
        let slot = match flag {
            "--launch" => &mut launch,
            "--preset" => &mut preset,
            "--place" => &mut place,
            "--join" => &mut join,
            _ => continue,
        };
        let value = match inline {
            Some(value) => value,
            None => iter
                .next()
                .filter(|next| !next.starts_with("--"))
                .cloned()
                .ok_or_else(|| format!("{flag} needs a value"))?,
        };
        if value.trim().is_empty() {
            return Err(format!("{flag} needs a value"));
        }
        *slot = Some(value.trim().to_string());
    }

    if let Some(link) = join {
        if link.len() > JOIN_LINK_MAX || link.chars().any(char::is_whitespace) {
            return Err("--join needs a Roblox link without spaces".to_string());
        }
        if preset.is_some() {
            return Err("Use either --join or --preset, not both".to_string());
        }
        if place.is_some() {
            return Err("--place does not go with --join: the link already says where to go".to_string());
        }
        return Ok(Some(CliCommand::Join { link, account: launch }));
    }

    match (launch, preset, place) {
        (None, None, None) => Ok(None),
        (None, None, Some(_)) => Err("--place only works together with --launch".to_string()),
        (Some(_), Some(_), _) => Err("Use either --launch or --preset, not both".to_string()),
        (None, Some(_), Some(_)) => Err("--place only works together with --launch".to_string()),
        (None, Some(name), None) => Ok(Some(CliCommand::Preset { name })),
        (Some(account), None, place) => {
            let place_id = match place {
                None => None,
                Some(raw) => Some(
                    raw.parse::<i64>()
                        .ok()
                        .filter(|id| *id > 0)
                        .ok_or_else(|| format!("--place must be a number, got \"{raw}\""))?,
                ),
            };
            Ok(Some(CliCommand::Launch { account, place_id }))
        }
    }
}

/// O pedido que a tela ainda não pegou (app abrindo agora, ou tela ocupada).
static CLI_PENDING: std::sync::LazyLock<std::sync::Mutex<Option<CliCommand>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(None));

/// A tela busca o pedido guardado ao abrir, e limpa o que acabou de tratar
/// pelo evento: assim ele nunca roda duas vezes.
#[tauri::command]
fn take_cli_command() -> Option<CliCommand> {
    CLI_PENDING.lock().ok().and_then(|mut pending| pending.take())
}

/// Entende os argumentos e entrega o pedido: guarda para a tela que ainda vai
/// abrir, traz a janela à frente e avisa a que já está aberta. Com o app
/// trancado por inatividade nada é entregue (como na bandeja).
fn handle_cli_args(app: &AppHandle<Wry>, args: &[String]) {
    let command = match parse_cli_args(args) {
        Ok(Some(command)) => command,
        Ok(None) => return,
        Err(e) => {
            eprintln!("Command line ignored: {e}");
            return;
        }
    };
    show_main_window(app);
    if app_is_locked() {
        let _ = app.emit("tray-launch-blocked", ());
        return;
    }
    if let Ok(mut pending) = CLI_PENDING.lock() {
        *pending = Some(command.clone());
    }
    let _ = app.emit("cli-command", &command);
}

#[cfg(test)]
mod cli_tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        std::iter::once("MultiAlt.exe").chain(list.iter().copied()).map(str::to_string).collect()
    }

    #[test]
    fn join_takes_a_link_and_optionally_one_account() {
        let link = "https://www.roblox.com/games/606849621/Jailbreak?privateServerLinkCode=abc";
        assert_eq!(
            parse_cli_args(&args(&["--join", link])),
            Ok(Some(CliCommand::Join { link: link.to_string(), account: None }))
        );
        assert_eq!(
            parse_cli_args(&args(&["--launch", "alt1", "--join", link])),
            Ok(Some(CliCommand::Join { link: link.to_string(), account: Some("alt1".to_string()) }))
        );
        assert_eq!(
            parse_cli_args(&args(&[&format!("--join={link}")])),
            Ok(Some(CliCommand::Join { link: link.to_string(), account: None }))
        );
    }

    #[test]
    fn join_refuses_what_it_cannot_use() {
        assert!(parse_cli_args(&args(&["--join"])).is_err(), "needs a value");
        assert!(parse_cli_args(&args(&["--join", "vip:abc", "--preset", "x"])).is_err());
        assert!(parse_cli_args(&args(&["--join", "vip:abc", "--place", "5"])).is_err());
        assert!(parse_cli_args(&args(&["--join", "a b"])).is_err(), "no spaces");
        assert!(parse_cli_args(&args(&["--join", &"x".repeat(JOIN_LINK_MAX + 1)])).is_err());
    }

    #[test]
    fn join_goes_to_the_screen_as_kind_join() {
        let json = serde_json::to_value(CliCommand::Join { link: "vip:abc".into(), account: None }).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "join", "link": "vip:abc", "account": null }));
    }

    #[test]
    fn no_arguments_or_unknown_ones_do_nothing() {
        assert_eq!(parse_cli_args(&args(&[])), Ok(None));
        assert_eq!(parse_cli_args(&args(&["--minimized"])), Ok(None));
        assert_eq!(parse_cli_args(&args(&["--flag", "value", "positional"])), Ok(None));
    }

    #[test]
    fn launch_takes_an_account() {
        assert_eq!(
            parse_cli_args(&args(&["--launch", "My Alt"])),
            Ok(Some(CliCommand::Launch { account: "My Alt".into(), place_id: None }))
        );
    }

    #[test]
    fn launch_takes_a_place() {
        assert_eq!(
            parse_cli_args(&args(&["--launch", "alt1", "--place", "606849621"])),
            Ok(Some(CliCommand::Launch { account: "alt1".into(), place_id: Some(606849621) }))
        );
        // A ordem não importa.
        assert_eq!(
            parse_cli_args(&args(&["--place", "5", "--launch", "alt1"])),
            Ok(Some(CliCommand::Launch { account: "alt1".into(), place_id: Some(5) }))
        );
    }

    #[test]
    fn the_equals_form_works() {
        assert_eq!(
            parse_cli_args(&args(&["--launch=alt1", "--place=12"])),
            Ok(Some(CliCommand::Launch { account: "alt1".into(), place_id: Some(12) }))
        );
        assert_eq!(
            parse_cli_args(&args(&["--preset=Night farm"])),
            Ok(Some(CliCommand::Preset { name: "Night farm".into() }))
        );
    }

    #[test]
    fn preset_takes_a_name() {
        assert_eq!(
            parse_cli_args(&args(&["--preset", "Night farm"])),
            Ok(Some(CliCommand::Preset { name: "Night farm".into() }))
        );
    }

    #[test]
    fn values_are_trimmed_and_may_not_be_empty() {
        assert_eq!(
            parse_cli_args(&args(&["--launch", "  alt1  "])),
            Ok(Some(CliCommand::Launch { account: "alt1".into(), place_id: None }))
        );
        assert!(parse_cli_args(&args(&["--launch", "  "])).is_err());
        assert!(parse_cli_args(&args(&["--launch="])).is_err());
    }

    #[test]
    fn a_flag_without_a_value_is_an_error_and_never_eats_the_next_flag() {
        assert!(parse_cli_args(&args(&["--launch"])).is_err());
        assert!(parse_cli_args(&args(&["--launch", "--place", "5"])).is_err());
        assert!(parse_cli_args(&args(&["--preset"])).is_err());
    }

    #[test]
    fn a_place_must_be_a_positive_number() {
        for bad in ["abc", "0", "-5", "1.5", ""] {
            assert!(
                parse_cli_args(&args(&["--launch", "alt1", "--place", bad])).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn place_alone_or_with_a_preset_is_refused() {
        assert!(parse_cli_args(&args(&["--place", "5"])).is_err());
        assert!(parse_cli_args(&args(&["--preset", "x", "--place", "5"])).is_err());
    }

    #[test]
    fn launch_and_preset_together_are_refused() {
        assert!(parse_cli_args(&args(&["--launch", "a", "--preset", "b"])).is_err());
    }

    #[test]
    fn the_payload_reaches_the_screen_in_camel_case() {
        let launch = serde_json::to_value(CliCommand::Launch { account: "a".into(), place_id: Some(7) }).unwrap();
        assert_eq!(launch, serde_json::json!({ "kind": "launch", "account": "a", "placeId": 7 }));
        let preset = serde_json::to_value(CliCommand::Preset { name: "n".into() }).unwrap();
        assert_eq!(preset, serde_json::json!({ "kind": "preset", "name": "n" }));
    }

    #[test]
    fn the_command_line_is_wired_to_the_single_instance_plugin_and_to_startup() {
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("handle_cli_args(app, &args)"), "second launch must hand its arguments over");
        assert!(lib.contains("handle_cli_args(app.handle(), &std::env::args().collect::<Vec<_>>())"), "first launch handles its own");
        assert!(lib.contains("take_cli_command,"));
    }

    #[test]
    fn the_command_line_never_opens_a_client_itself() {
        let source = include_str!("cli.rs");
        let production = source.split("#[cfg(test)]").next().unwrap();
        for forbidden in ["launch_roblox", "launch_multiple", "launch_preset", "kill_", "tracker()"] {
            assert!(!production.contains(forbidden), "cli.rs must only hand the request to the screen: {forbidden}");
        }
    }
}

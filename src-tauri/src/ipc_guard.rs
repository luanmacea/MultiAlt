//! Webviews que mostram site de fora nunca chegam a um comando do app.
//!
//! O Tauri injeta o `__TAURI_INTERNALS__` (com o `invoke`) em **todo** webview
//! que ele cria, inclusive numa página remota, e os comandos do app (os do
//! `generate_handler!`) não passam pelo ACL das capabilities quando o app não
//! tem manifesto de ACL próprio — é o caso aqui. Sem esta trava, um script do
//! roblox.com aberto na aba Webview poderia chamar `get_cookie` e levar o
//! cookie de todas as contas. Por isso:
//!
//! - todo webview de site de fora nasce com rótulo começando por
//!   [`REMOTE_WEBVIEW_PREFIX`];
//! - [`guarded`] embrulha o `invoke_handler` do app e recusa **qualquer**
//!   comando vindo de um rótulo assim, antes de chegar ao comando;
//! - os comandos de plugin já são recusados pelo ACL: nenhuma capability cobre
//!   esses rótulos nem URL remota (`remote_webview_capability_tests`).
//!
//! Vai nas duas builds: é barato e não depende da função PRO existir. O
//! portão da licença da build PRO também passa por aqui (`license/gate.rs`).
//! Ver "Exceções à regra" em docs/architecture.md e docs/features/roblox-webview.md.

/// Começo do rótulo de todo webview que carrega site de fora.
pub const REMOTE_WEBVIEW_PREFIX: &str = "rbxweb-";

/// O webview com este rótulo mostra site de fora (não fala com o backend).
pub fn is_remote_webview(label: &str) -> bool {
    label.starts_with(REMOTE_WEBVIEW_PREFIX)
}

/// O plugin de estado das janelas guarda posição e tamanho desta janela?
/// As de site de fora ficam de fora: são filhas da principal, posicionadas
/// pela tela, e o rótulo muda a cada sessão. O overlay também: ele guarda o
/// próprio lugar (`Overlay.Bounds`), porque a escolha do canto o recoloca
/// (commands/overlay.rs). E o seletor de ponto do Marcar, que nasce cobrindo a
/// tela virtual e some no clique (commands/afk_point_picker.rs). E o painel de
/// execução, que segue a janela da conta (commands/execution_overlay.rs).
pub fn tracks_window_state(label: &str) -> bool {
    !is_remote_webview(label) && label != "overlay" && label != "point-picker" && label != "execution-overlay"
}

/// Mensagem devolvida ao webview recusado. Genérica de propósito.
pub const REMOTE_WEBVIEW_REFUSAL: &str = "Not available";

/// Embrulha o `invoke_handler` do app: comando vindo de webview de site de
/// fora é recusado sem chegar ao comando. Na build PRO, também o portão da
/// licença (`license/gate.rs`): sem key valendo, só passa o que a tela da key
/// usa — e todo comando novo nasce travado, sem precisar lembrar dele. No modo
/// grátis da build PRO (servidor de licenças fora de alcance), passa tudo menos
/// os comandos só-PRO.
pub fn guarded<R, F>(inner: F) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    R: tauri::Runtime,
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    move |invoke: tauri::ipc::Invoke<R>| {
        if is_remote_webview(invoke.message.webview_ref().label()) {
            invoke.resolver.reject(REMOTE_WEBVIEW_REFUSAL);
            return true;
        }
        if let Some(error) =
            crate::license::gate::refusal(invoke.message.command(), crate::license::gate::mode())
        {
            invoke.resolver.reject(error);
            return true;
        }
        inner(invoke)
    }
}

#[cfg(test)]
mod ipc_guard_tests {
    use super::*;

    #[test]
    fn only_labels_with_the_prefix_are_remote() {
        assert!(is_remote_webview("rbxweb-1"));
        assert!(is_remote_webview("rbxweb-42"));
        assert!(!is_remote_webview("main"));
        assert!(!is_remote_webview("live"));
        assert!(!is_remote_webview(""));
        // O prefixo vale só no começo: "main-rbxweb-1" é do app.
        assert!(!is_remote_webview("main-rbxweb-1"));
        // Maiúscula não é o rótulo que o app cria.
        assert!(!is_remote_webview("RBXWEB-1"));
    }

    #[test]
    fn remote_webviews_are_kept_out_of_the_window_state_file() {
        assert!(tracks_window_state("main"));
        assert!(tracks_window_state("live"));
        assert!(!tracks_window_state("rbxweb-3"));
        assert!(!tracks_window_state("overlay"));
        assert!(!tracks_window_state("point-picker"));
        assert!(!tracks_window_state("execution-overlay"));
    }

    /// A trava só vale se o `invoke_handler` do app passar por ela, e o plugin
    /// de estado das janelas tem que ignorar os webviews de site de fora.
    #[test]
    fn the_app_invoke_handler_and_window_state_plugin_go_through_the_guard() {
        let lib = include_str!("lib.rs");
        assert!(
            lib.contains(".invoke_handler(ipc_guard::guarded(tauri::generate_handler!["),
            "lib.rs must wrap generate_handler! in ipc_guard::guarded"
        );
        assert_eq!(
            lib.matches(".invoke_handler(").count(),
            1,
            "a second invoke_handler would replace the guarded one"
        );
        assert!(
            lib.contains(".with_filter(ipc_guard::tracks_window_state)"),
            "the window-state plugin must skip remote webviews"
        );
    }
}

/// Nenhuma capability pode cobrir os webviews de site de fora nem URL remota:
/// é o ACL que recusa os comandos de plugin vindos deles.
#[cfg(test)]
mod remote_webview_capability_tests {
    use super::*;

    const CAPABILITIES: &[(&str, &str)] = &[
        ("default.json", include_str!("../capabilities/default.json")),
        ("live.json", include_str!("../capabilities/live.json")),
        ("overlay.json", include_str!("../capabilities/overlay.json")),
        ("execution-overlay.json", include_str!("../capabilities/execution-overlay.json")),
        ("point-picker.json", include_str!("../capabilities/point-picker.json")),
        ("uninstall.json", include_str!("../capabilities/uninstall.json")),
    ];

    #[test]
    fn no_capability_reaches_remote_urls_or_remote_webviews() {
        for (name, text) in CAPABILITIES {
            let json: serde_json::Value = serde_json::from_str(text).expect(name);
            assert!(json.get("remote").is_none(), "{name} must not grant remote URLs");
            for key in ["windows", "webviews"] {
                for label in json[key].as_array().into_iter().flatten() {
                    let label = label.as_str().unwrap_or_default();
                    assert!(!label.contains('*'), "{name}: wildcard {key} would cover remote webviews");
                    assert!(!is_remote_webview(label), "{name}: {label} is a remote webview");
                }
            }
        }
    }

    /// `withGlobalTauri` poria o `window.__TAURI__` (a API inteira) também na
    /// página remota. O `__TAURI_INTERNALS__` o Tauri injeta de qualquer jeito:
    /// é para ele que existe o [`guarded`].
    #[test]
    fn the_global_tauri_api_is_not_injected() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_ne!(conf["app"]["withGlobalTauri"], serde_json::Value::Bool(true));
    }

    /// Capability nova tem que entrar na lista acima (senão escapa do teste).
    #[test]
    fn every_capability_file_is_checked() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut files: Vec<String> = std::fs::read_dir(dir)
            .expect("capabilities dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        files.sort();
        let mut listed: Vec<String> = CAPABILITIES.iter().map(|(n, _)| n.to_string()).collect();
        listed.sort();
        assert_eq!(files, listed);
    }
}

/// A aba Webview é grátis desde 03/12/2026 (dono): compila nas duas builds,
/// com as travas nativas do WebView2 (feature `roblox-web`, no `standard`).
/// As travas de endereço (este arquivo e o `nav_guard`) continuam valendo.
#[cfg(test)]
mod roblox_web_free_tests {
    #[test]
    fn the_website_tab_compiles_into_every_build() {
        assert_eq!(crate::roblox_web::HOME_URL, "https://www.roblox.com/home");
        let lib = include_str!("lib.rs");
        let lines: Vec<&str> = lib.lines().collect();
        let mut seen = 0;
        for (i, line) in lines.iter().enumerate() {
            let code = line.trim_start();
            if code.starts_with("//") || !(code.contains("roblox_web") || code.contains("commands/roblox_web.rs")) {
                continue;
            }
            let above = lines[..i].iter().rev().find(|l| !l.trim().is_empty()).map(|l| l.trim()).unwrap_or_default();
            assert!(!above.contains("feature = \"pro\""), "line {}: {line} is still PRO-only", i + 1);
            seen += 1;
        }
        // include!, 12 comandos, o gancho do `on_page_load` e a limpeza dos
        // perfis do site no início (`sweep_on_start`).
        assert_eq!(seen, 15);
    }

    /// As travas nativas (protocolo externo, logout, troca de senha) vão nas
    /// duas edições grátis: a feature `roblox-web` sai do `pro` e entra no `standard`.
    #[test]
    fn the_native_locks_ship_in_every_edition() {
        let cargo = include_str!("../Cargo.toml");
        // A árvore aberta não tem a linha do `pro` (a exportação a tira).
        let feature = |name: &str| cargo.lines().find(|l| l.starts_with(&format!("{name} = ["))).map(str::to_string);
        assert!(feature("standard").expect("standard").contains("\"roblox-web\""));
        assert!(!feature("pro").unwrap_or_default().contains("\"roblox-web\""));
    }
}

//! As janelas do app só navegam dentro do próprio app.
//!
//! Auditoria de 19/11/2026, A-03. O Tauri injeta o `__TAURI_INTERNALS__` (com o
//! `invoke`) em toda página que um webview do app carrega, e os comandos do
//! `generate_handler!` não passam pelo ACL das capabilities (ver `ipc_guard`).
//! Se a janela principal fosse levada a outro endereço — um link sem
//! `target="_blank"`, um `location.href` de uma dependência comprometida —, a
//! página de fora passaria a falar com o backend como se fosse o app. Por isso:
//!
//! - [`is_app_url`] diz se um endereço é do app (regra pura);
//! - [`plugin`] liga a regra ao gancho de navegação do Tauri, que vale para
//!   **todo** webview: a janela principal, a Live, o overlay e qualquer janela
//!   do app criada depois. Navegação para fora é cancelada antes de começar;
//! - os webviews de site de fora (aba Webview, rótulo `rbxweb-…`) ficam
//!   de fora desta trava: eles têm a cerca deles (`commands/roblox_web.rs`) e
//!   nunca chegam a um comando do app (`ipc_guard::guarded`).
//!
//! O que **não** passa por aqui: link que abre no navegador do sistema por um
//! comando do backend (`open_repo_url`, `game_page_open_link`…), `fetch`,
//! imagem, fonte e worker (isso é assunto de CSP, ver docs/architecture.md), e
//! pedido de janela nova (`target="_blank"`, `window.open`), que é outro evento
//! do WebView.

use tauri::Url;

/// Nome do plugin que carrega o gancho (não tem comando nem permissão).
pub const PLUGIN_NAME: &str = "navigation-guard";

/// O endereço do servidor de desenvolvimento, só no binário que carrega a tela
/// dele (`tauri dev`). O executável de verdade nunca o aceita.
pub fn dev_origin(is_dev: bool, dev_url: Option<&Url>) -> Option<&Url> {
    if is_dev {
        dev_url
    } else {
        None
    }
}

/// Endereço sem usuário nem senha embutidos (`http://user@host/`).
fn has_no_credentials(url: &Url) -> bool {
    url.username().is_empty() && url.password().is_none()
}

/// A página do app, sem `blob:` em volta: `http(s)://tauri.localhost` (Windows),
/// `tauri://localhost` (macOS) ou, no binário de desenvolvimento, a origem
/// exata do servidor do Vite. Porta, usuário e host parecido não passam.
fn is_app_origin(url: &Url, dev_url: Option<&Url>) -> bool {
    if !has_no_credentials(url) || url.port().is_some() {
        return dev_url.is_some_and(|dev| is_dev_origin(url, dev));
    }
    let host = url.host_str();
    let own = match url.scheme() {
        "http" | "https" => host == Some("tauri.localhost"),
        "tauri" => host == Some("localhost"),
        _ => false,
    };
    own || dev_url.is_some_and(|dev| is_dev_origin(url, dev))
}

/// Mesma origem do servidor de desenvolvimento: esquema, host e porta.
fn is_dev_origin(url: &Url, dev: &Url) -> bool {
    has_no_credentials(url)
        && url.scheme() == dev.scheme()
        && url.host_str().is_some()
        && url.host_str() == dev.host_str()
        && url.port_or_known_default() == dev.port_or_known_default()
}

/// O endereço é uma página do próprio app? `about:blank` passa (não carrega
/// nada); `blob:` vale se a origem dentro dele for a do app (um `blob:` dentro
/// de outro, não).
pub fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    match url.scheme() {
        "about" => url.path() == "blank",
        "blob" => Url::parse(url.path())
            .ok()
            .filter(|inner| inner.scheme() != "blob")
            .is_some_and(|inner| is_app_origin(&inner, dev_url)),
        _ => is_app_origin(url, dev_url),
    }
}

/// A navegação do webview `label` para `url` pode seguir? Os de site de fora
/// (`rbxweb-…`, ver `ipc_guard`) têm a cerca deles e não passam por esta.
pub fn navigation_allowed(label: &str, url: &Url, dev_url: Option<&Url>) -> bool {
    crate::ipc_guard::is_remote_webview(label) || is_app_url(url, dev_url)
}

/// O plugin que liga a regra ao gancho de navegação de todo webview do app.
/// Navegação recusada é só cancelada (a página atual fica), com uma linha no
/// log de depuração.
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new(PLUGIN_NAME)
        .on_navigation(|webview, url| {
            let config = tauri::Manager::config(webview);
            let dev_url = dev_origin(tauri::is_dev(), config.build.dev_url.as_ref());
            let allowed = navigation_allowed(webview.label(), url, dev_url);
            if !allowed {
                eprintln!("[nav-guard] blocked navigation of '{}' to {}://{}", webview.label(), url.scheme(), url.host_str().unwrap_or(""));
            }
            allowed
        })
        .build()
}

#[cfg(test)]
mod nav_guard_tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap_or_else(|e| panic!("{text}: {e}"))
    }

    fn dev() -> Url {
        url("http://localhost:1420")
    }

    /// Os três jeitos de o Tauri servir a tela: `http://tauri.localhost` no
    /// Windows (e `https` com `useHttpsScheme`), `tauri://localhost` no macOS.
    #[test]
    fn the_app_own_pages_are_allowed() {
        for address in [
            "http://tauri.localhost/",
            "http://tauri.localhost/index.html",
            "http://tauri.localhost/index.html?view=live",
            "http://tauri.localhost/index.html?view=overlay",
            "http://tauri.localhost/#section",
            "https://tauri.localhost/",
            "tauri://localhost",
            "tauri://localhost/index.html?view=live",
        ] {
            assert!(is_app_url(&url(address), None), "{address}");
        }
    }

    #[test]
    fn every_other_site_is_refused() {
        for address in [
            "https://www.roblox.com/home",
            "https://github.com/luanmacea/MultiAlt",
            "https://evil.example/",
            "http://localhost/",
            "http://localhost:1420/",
            "http://127.0.0.1:1420/",
            // Parecidos com o endereço do app.
            "http://tauri.localhost.evil.example/",
            "http://evil.example/tauri.localhost",
            "http://tauri.localhost:8080/",
            "http://tauri.localhost./",
            "http://user@tauri.localhost/",
            "http://user:pw@tauri.localhost/",
            "http://tauri.localhost@evil.example/",
            "http://xtauri.localhost/",
            "tauri://evil.example/",
            "tauri://localhost:8080/",
            // Os outros protocolos internos do Tauri não são página do app.
            "http://asset.localhost/C:/x.html",
            "http://ipc.localhost/get_accounts",
            // Outros esquemas.
            "file:///C:/Users/x/page.html",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "roblox-player://1/1+launchmode:play",
            "roblox://placeId=1",
            "mailto:someone@example.com",
            "ms-settings:privacy",
            "about:srcdoc",
        ] {
            assert!(!is_app_url(&url(address), None), "{address}");
        }
    }

    /// O servidor de desenvolvimento só vale quando o binário é o de `tauri dev`.
    #[test]
    fn the_dev_server_is_allowed_only_in_the_dev_binary() {
        let dev = dev();
        for address in ["http://localhost:1420/", "http://localhost:1420/index.html?view=live", "http://localhost:1420/src/main.tsx"] {
            assert!(is_app_url(&url(address), Some(&dev)), "{address}");
            assert!(!is_app_url(&url(address), None), "{address} in the real executable");
        }
        for address in [
            "http://localhost:1421/",
            "http://localhost/",
            "https://localhost:1420/",
            "http://127.0.0.1:1420/",
            "http://localhost.evil.example:1420/",
            "http://user@localhost:1420/",
            "https://www.roblox.com/",
        ] {
            assert!(!is_app_url(&url(address), Some(&dev)), "{address}");
        }
        // As páginas do app continuam valendo no binário de desenvolvimento.
        assert!(is_app_url(&url("http://tauri.localhost/"), Some(&dev)));

        assert_eq!(dev_origin(true, Some(&dev)), Some(&dev));
        assert_eq!(dev_origin(false, Some(&dev)), None, "the real executable never accepts the dev server");
        assert_eq!(dev_origin(true, None), None);
    }

    /// Um `blob:` só nasce de script da própria origem: o do app passa (a
    /// página Scripts baixa um script por ele), o de outra origem não.
    #[test]
    fn a_blob_follows_the_origin_inside_it() {
        assert!(is_app_url(&url("blob:http://tauri.localhost/0f8fad5b-d9cb-469f-a165-70867728950e"), None));
        assert!(is_app_url(&url("blob:tauri://localhost/0f8fad5b-d9cb-469f-a165-70867728950e"), None));
        assert!(is_app_url(&url("blob:http://localhost:1420/0f8fad5b"), Some(&dev())));
        assert!(!is_app_url(&url("blob:http://localhost:1420/0f8fad5b"), None));
        assert!(!is_app_url(&url("blob:https://evil.example/0f8fad5b"), None));
        assert!(!is_app_url(&url("blob:null/0f8fad5b"), None));
        assert!(!is_app_url(&url("blob:blob:http://tauri.localhost/0f8fad5b"), None));
    }

    /// A página em branco não carrega nada de ninguém.
    #[test]
    fn the_blank_page_is_allowed() {
        assert!(is_app_url(&url("about:blank"), None));
    }

    /// A janela principal, a Live e o overlay ficam no app; a aba Webview
    /// (`rbxweb-…`) segue a cerca dela e não é tocada por esta.
    #[test]
    fn app_windows_stay_in_the_app_and_remote_webviews_are_left_alone() {
        let outside = url("https://www.roblox.com/home");
        let inside = url("http://tauri.localhost/index.html?view=live");
        for label in ["main", "live", "overlay", "some-window-added-tomorrow", ""] {
            assert!(!navigation_allowed(label, &outside, None), "{label}");
            assert!(navigation_allowed(label, &inside, None), "{label}");
        }
        for label in ["rbxweb-1", "rbxweb-42"] {
            assert!(navigation_allowed(label, &outside, None), "{label}");
            assert!(navigation_allowed(label, &url("about:blank"), None), "{label}");
        }
        // O prefixo vale só no começo do rótulo.
        assert!(!navigation_allowed("main-rbxweb-1", &outside, None));
    }

    /// A regra só vale ligada: o plugin entra no `run()` e o gancho dele é o
    /// de navegação, que o Tauri chama para todo webview.
    #[test]
    fn the_app_registers_the_plugin_and_the_hook_uses_the_rule() {
        let lib = include_str!("lib.rs");
        assert!(lib.contains("mod nav_guard;"));
        assert_eq!(lib.matches(".plugin(nav_guard::plugin())").count(), 1);
        let source = include_str!("nav_guard.rs");
        let plugin = source.split("pub fn plugin<").nth(1).expect("plugin()");
        let plugin = &plugin[..plugin.find("\n}\n").expect("end of plugin()")];
        assert!(plugin.contains(".on_navigation("), "{plugin}");
        assert!(plugin.contains("navigation_allowed("), "{plugin}");
        assert!(plugin.contains("tauri::is_dev()"), "{plugin}");
    }

    /// Toda janela do app carrega a tela do app (`WebviewUrl::App`). Endereço
    /// de fora só no arquivo da aba Webview, cujas janelas têm o rótulo
    /// `rbxweb-…` — uma janela nova com endereço de fora e outro rótulo seria
    /// barrada pela trava, e este teste avisa antes.
    #[test]
    fn only_the_remote_webview_file_opens_outside_addresses() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut stack = vec![root.clone()];
        let mut external: Vec<String> = Vec::new();
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap();
                let code = text.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
                if code.contains(&["WebviewUrl::", "External("].concat()) {
                    external.push(path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"));
                }
            }
        }
        assert_eq!(external, ["commands/roblox_web.rs"]);
    }
}

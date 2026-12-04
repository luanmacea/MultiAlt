// Aba Webview da Choose Game: o roblox.com dentro do MultiAlt, logado na
// primeira conta selecionada. Grátis nas duas builds desde 03/12/2026 (dono);
// nasceu PRO. Desenho, riscos e o que falta conferir no exe em
// docs/features/roblox-webview.md.
//
// Resumo do desenho:
// - O site roda numa **janela filha** (WS_CHILD) da janela principal, sem
//   moldura, posicionada em cima da área da aba (a tela manda o retângulo em px
//   físicos). Nada da feature `unstable` do Tauri: ela trocaria o jeito de todo
//   webview do app (a principal perderia o redimensionar pela borda e
//   `get_webview_window("main")` passaria a falhar com a aba aberta).
// - Um webview por sessão de conta: InPrivate (o cookie não vai para o disco)
//   e pasta de dados própria **por conta** (outro processo do navegador, nada
//   compartilhado). Trocar de conta = destruir e criar de novo.
// - `roblox-player:`/`roblox:` nunca vão para o Windows: a navegação é
//   cancelada, o link vira place/job/código e quem abre é o launch normal do
//   MultiAlt (a tela chama o mesmo `launchAll` da Choose Game).
// - Site de fora abre no navegador do sistema; download é recusado; logout e
//   troca de senha são recusados (derrubariam a sessão guardada da conta).
// - O site nunca chega a um comando do app (`ipc_guard`).
//
// O cookie nunca vai para log nem para mensagem de erro.

mod roblox_web {
    use super::*;
    use serde::{Deserialize, Serialize};
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
    use std::time::{Instant, Duration};
    use std::sync::{Mutex, LazyLock};
    use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, PageLoadPayload};
    use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Url, WebviewWindow};

    /// Primeira página da sessão.
    pub(crate) const HOME_URL: &str = "https://www.roblox.com/home";
    /// Evento que leva à tela o que aconteceu no site (launch, aviso, página).
    pub(crate) const EVENT: &str = "roblox-web";
    /// Domínios que o site carrega na própria aba (e os subdomínios deles).
    const SITE_DOMAINS: &[&str] = &["roblox.com", "rbxcdn.com"];
    /// Hosts exatos que também ficam dentro: o encurtador de link do Roblox.
    const SITE_EXACT_HOSTS: &[&str] = &["ro.blox.com"];
    /// Protocolos do Roblox que o site usa para abrir o app.
    const ROBLOX_SCHEMES: &[&str] = &["roblox-player", "roblox", "robloxmobile", "roblox-studio", "roblox-studio-auth"];
    /// Menor intervalo entre dois links abertos no navegador: um script do site
    /// mandando a página para fora em laço não pode abrir cem abas.
    const EXTERNAL_GAP: Duration = Duration::from_millis(1500);
    /// Menor intervalo entre dois launches pedidos pelo site (clique duplo).
    const LAUNCH_GAP: Duration = Duration::from_secs(2);
    /// Teto do `launchData` aceito de um link (o do Roblox é bem menor).
    const MAX_LAUNCH_DATA: usize = 4096;
    /// Menor `.ROBLOSECURITY` que vale ler de volta (o real tem centenas).
    const MIN_COOKIE_LEN: usize = 50;
    /// Faixa do zoom do site (os botões da aba e o Ctrl+roda dentro dele).
    pub(crate) const ZOOM_MIN: f64 = 0.5;
    pub(crate) const ZOOM_MAX: f64 = 2.0;

    /// Zoom dentro de 50%–200%, com duas casas; lixo (NaN, zero, negativo) vira 100%.
    pub(crate) fn clamp_zoom(value: f64) -> f64 {
        if !value.is_finite() || value <= 0.0 {
            return 1.0;
        }
        (value.clamp(ZOOM_MIN, ZOOM_MAX) * 100.0).round() / 100.0
    }

    // ── O que fazer com cada endereço ───────────────────────────────────────

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum Nav {
        /// Carrega na própria aba (roblox.com).
        Load,
        /// Abre no navegador do sistema.
        External,
        /// Protocolo do Roblox: vira launch pelo MultiAlt.
        Launch,
        /// Nem aqui nem no Windows (`file:`, `javascript:`, `mailto:`...).
        Block,
    }

    /// O que a barra de endereço faz com o que a pessoa digitou.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub(crate) enum AddressGo {
        /// Site do Roblox: carrega na aba (sempre `https`).
        Load(Url),
        /// Outro site `http(s)`: navegador do sistema, pelo caminho de sempre.
        External(Url),
        /// Nem aqui nem fora (vazio, outro esquema, usuário na URL...).
        Refused,
    }

    /// Teto do endereço digitado.
    const MAX_ADDRESS_LEN: usize = 2048;

    /// Lê o endereço digitado na barra. Sem esquema vale `https://`. Só
    /// `http(s)`; a decisão de dentro/fora é a mesma cerca das navegações
    /// (`classify`), então a barra não carrega nada que um link não carregaria.
    pub(crate) fn address_target(input: &str) -> AddressGo {
        let raw = input.trim();
        if raw.is_empty() || raw.len() > MAX_ADDRESS_LEN || raw.chars().any(char::is_control) {
            return AddressGo::Refused;
        }
        let parsed = if raw.contains("://") {
            Url::parse(raw)
        } else {
            Url::parse(&format!("https://{raw}"))
        };
        let Ok(mut url) = parsed else {
            return AddressGo::Refused;
        };
        if !matches!(url.scheme(), "https" | "http") || !url.username().is_empty() || url.password().is_some() {
            return AddressGo::Refused;
        }
        match classify(&url) {
            Nav::Load => {
                if url.scheme() == "http" && url.set_scheme("https").is_err() {
                    return AddressGo::Refused;
                }
                AddressGo::Load(url)
            }
            Nav::External => AddressGo::External(url),
            Nav::Launch | Nav::Block => AddressGo::Refused,
        }
    }

    /// O host pertence ao site do Roblox?
    pub(crate) fn is_site_host(host: &str) -> bool {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        if host.is_empty() {
            return false;
        }
        SITE_EXACT_HOSTS.contains(&host.as_str())
            || SITE_DOMAINS
                .iter()
                .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
    }

    /// Para onde vai uma navegação do site (página inteira ou janela nova).
    pub(crate) fn classify(url: &Url) -> Nav {
        let scheme = url.scheme().to_ascii_lowercase();
        match scheme.as_str() {
            "https" | "http" => {
                if url.host_str().is_some_and(is_site_host) {
                    Nav::Load
                } else {
                    Nav::External
                }
            }
            "about" if url.as_str() == "about:blank" => Nav::Load,
            s if ROBLOX_SCHEMES.contains(&s) => Nav::Launch,
            _ => Nav::Block,
        }
    }

    // ── Link do protocolo → alvo do launch ──────────────────────────────────

    /// O que o launch do MultiAlt precisa. Espelho de `RobloxWebLaunchTarget`
    /// em src/components/webview/robloxWeb.ts.
    #[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(crate) struct LaunchTarget {
        pub place_id: i64,
        pub job_id: String,
        /// Código do servidor privado (access code ou link code), vazio no público.
        pub private_code: String,
        /// Entrar no servidor desta pessoa ("Join" no perfil de um amigo).
        pub follow_user_id: Option<i64>,
        pub launch_data: String,
    }

    /// Por que um link do Roblox não virou launch.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(crate) enum Refusal {
        /// Roblox Studio (o MultiAlt só abre o Player).
        Studio,
        /// O link abre o app sem jogo nenhum.
        NoGame,
        /// Não deu para ler place/servidor do link.
        Unreadable,
        /// Link de compartilhamento que o Roblox não resolveu.
        ShareLink,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub(crate) enum Protocol {
        Launch(LaunchTarget),
        /// `roblox://navigation/share_links...`: precisa perguntar ao Roblox.
        ShareLink(String),
        Refused(Refusal),
    }

    fn positive_id(value: &str) -> Option<i64> {
        value.trim().parse::<i64>().ok().filter(|id| *id > 0)
    }

    /// Job ID, access code e link code só com letra, dígito, `-` e `_`: vão
    /// para a URL do launch, e um `&` ali mudaria o pedido.
    pub(crate) fn is_safe_code(value: &str) -> bool {
        !value.is_empty()
            && value.len() <= 128
            && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    }

    fn launch_data(value: Option<String>) -> String {
        value.filter(|v| v.len() <= MAX_LAUNCH_DATA).unwrap_or_default()
    }

    /// Lê um link de protocolo do Roblox **sem** guardar nada dele: o
    /// `roblox-player:` leva o ticket de autenticação (`gameinfo:`), que é
    /// descartado aqui (o launch do MultiAlt pede o próprio).
    pub(crate) fn parse_protocol(raw: &str) -> Protocol {
        let trimmed = raw.trim();
        let Some((scheme, rest)) = trimmed.split_once(':') else {
            return Protocol::Refused(Refusal::Unreadable);
        };
        let scheme = scheme.to_ascii_lowercase();
        if scheme.starts_with("roblox-studio") {
            return Protocol::Refused(Refusal::Studio);
        }
        match scheme.as_str() {
            "roblox-player" => parse_player(rest),
            "roblox" | "robloxmobile" => parse_deep_link(trimmed),
            _ => Protocol::Refused(Refusal::Unreadable),
        }
    }

    /// `roblox-player:1+launchmode:play+gameinfo:<ticket>+...+placelauncherurl:<url>+...`
    fn parse_player(rest: &str) -> Protocol {
        let mut mode: Option<String> = None;
        let mut launcher: Option<&str> = None;
        for segment in rest.split('+') {
            let Some((key, value)) = segment.split_once(':') else {
                continue;
            };
            match key.trim().to_ascii_lowercase().as_str() {
                "launchmode" => mode = Some(value.trim().to_ascii_lowercase()),
                "placelauncherurl" => launcher = Some(value.trim()),
                _ => {}
            }
        }
        match mode.as_deref() {
            None | Some("") | Some("play") => {}
            Some("app") => return Protocol::Refused(Refusal::NoGame),
            Some("edit") | Some("plugin") | Some("build") | Some("asset") => {
                return Protocol::Refused(Refusal::Studio)
            }
            Some(_) => return Protocol::Refused(Refusal::Unreadable),
        }
        let Some(launcher) = launcher.filter(|l| !l.is_empty()) else {
            return Protocol::Refused(Refusal::NoGame);
        };
        let Ok(decoded) = urlencoding::decode(launcher) else {
            return Protocol::Refused(Refusal::Unreadable);
        };
        let Ok(url) = Url::parse(&decoded) else {
            return Protocol::Refused(Refusal::Unreadable);
        };
        let pairs: Vec<(String, String)> = url
            .query_pairs()
            .map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_string()))
            .collect();
        let param = |name: &str| -> Option<String> {
            pairs
                .iter()
                .find(|(k, v)| k == name && !v.is_empty())
                .map(|(_, v)| v.clone())
        };
        let request = param("request").unwrap_or_default().to_ascii_lowercase();
        if request == "requestfollowuser" {
            return match param("userid").as_deref().and_then(positive_id) {
                Some(user) => Protocol::Launch(LaunchTarget {
                    follow_user_id: Some(user),
                    launch_data: launch_data(param("launchdata")),
                    ..LaunchTarget::default()
                }),
                None => Protocol::Refused(Refusal::Unreadable),
            };
        }
        let Some(place_id) = param("placeid").as_deref().and_then(positive_id) else {
            return Protocol::Refused(Refusal::Unreadable);
        };
        let launch_data = launch_data(param("launchdata"));
        if request == "requestprivategame" {
            // O access code é o servidor exato; o link code, o convite dele.
            let code = param("accesscode").or_else(|| param("linkcode"));
            return match code.filter(|c| is_safe_code(c)) {
                Some(code) => Protocol::Launch(LaunchTarget {
                    place_id,
                    private_code: code,
                    launch_data,
                    ..LaunchTarget::default()
                }),
                None => Protocol::Refused(Refusal::Unreadable),
            };
        }
        let job_id = param("gameid").unwrap_or_default();
        if !job_id.is_empty() && !is_safe_code(&job_id) {
            return Protocol::Refused(Refusal::Unreadable);
        }
        Protocol::Launch(LaunchTarget {
            place_id,
            job_id,
            launch_data,
            ..LaunchTarget::default()
        })
    }

    /// `roblox://experiences/start?placeId=...` e afins: o mesmo leitor do
    /// "Join link" da aba Follow (`parse_join_link`).
    fn parse_deep_link(raw: &str) -> Protocol {
        let parsed = api::roblox::parse_join_link(raw);
        if parsed.share_code.is_some() {
            return Protocol::ShareLink(raw.to_string());
        }
        let launch_data = launch_data(parsed.launch_data.clone());
        if let Some(place_id) = parsed.place_id {
            if let Some(code) = parsed.link_code {
                return if is_safe_code(&code) {
                    Protocol::Launch(LaunchTarget {
                        place_id,
                        private_code: code,
                        launch_data,
                        ..LaunchTarget::default()
                    })
                } else {
                    Protocol::Refused(Refusal::Unreadable)
                };
            }
            let job_id = parsed.job_id.unwrap_or_default();
            if !job_id.is_empty() && !is_safe_code(&job_id) {
                return Protocol::Refused(Refusal::Unreadable);
            }
            return Protocol::Launch(LaunchTarget {
                place_id,
                job_id,
                launch_data,
                ..LaunchTarget::default()
            });
        }
        // `roblox://experiences/start?userId=<id>`: o servidor de quem.
        let user = Url::parse(raw).ok().and_then(|url| {
            url.query_pairs()
                .find(|(k, _)| k.eq_ignore_ascii_case("userid"))
                .and_then(|(_, v)| positive_id(&v))
        });
        match user {
            Some(user) => Protocol::Launch(LaunchTarget {
                follow_user_id: Some(user),
                launch_data,
                ..LaunchTarget::default()
            }),
            None => Protocol::Refused(Refusal::NoGame),
        }
    }

    /// Link de compartilhamento resolvido pelo Roblox → alvo, com a mesma regra
    /// do "Join link" da aba Follow (`JoinLinkSection` em ChooseGameScreen.tsx).
    pub(crate) fn target_from_join(target: &api::roblox::JoinTarget) -> LaunchTarget {
        let code = if !target.link_code.trim().is_empty() {
            target.link_code.trim()
        } else {
            target.access_code.trim()
        };
        let private = target.kind == "private" && !code.is_empty();
        LaunchTarget {
            place_id: target.place_id,
            job_id: if private || target.kind == "place" { String::new() } else { target.job_id.clone() },
            private_code: if private { code.to_string() } else { String::new() },
            follow_user_id: None,
            launch_data: launch_data(Some(target.launch_data.clone())),
        }
    }

    // ── Pedidos que derrubariam a sessão guardada ───────────────────────────

    /// Filtros do WebView2 (curinga `*`) para os pedidos conferidos por
    /// [`blocked_request`]. A sessão do site **é** a sessão guardada da conta.
    pub(crate) const SESSION_FILTERS: &[&str] = &[
        "https://auth.roblox.com/*",
        "https://www.roblox.com/authentication/*",
    ];

    /// O que um pedido do site faria com a conta, quando é algo que o app não
    /// deixa fazer por aqui. `None` = segue.
    pub(crate) fn blocked_request(uri: &str) -> Option<&'static str> {
        let Ok(url) = Url::parse(uri) else {
            return None;
        };
        let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
        let path = url.path().to_ascii_lowercase();
        let on_auth = host == "auth.roblox.com";
        let on_www = host == "www.roblox.com" || host == "roblox.com";
        // Sair (e "sair de todas as sessões") mata o cookie que o app guarda.
        if (on_auth && path.contains("logout")) || (on_www && path.starts_with("/authentication/signout")) {
            return Some("logout");
        }
        // Senha trocada fora do caminho do app não seria gravada (CLAUDE.md,
        // "Senha guardada nunca se perde").
        if on_auth && path.contains("/user/passwords/change") {
            return Some("password");
        }
        None
    }

    // ── Cookie e conta ──────────────────────────────────────────────────────

    pub(crate) const NO_SESSION: &str =
        "This account has no saved session. Log in again to browse roblox.com with it.";

    /// O cookie de sessão do Roblox, plantado direto no WebView2 (`native`):
    /// o `Webview::set_cookie` do Tauri passa pelo crate `cookie`, que tira o
    /// ponto do domínio — e sem o ponto o cookie valeria só para `roblox.com`,
    /// não para `www.`/`auth.`/`apis.`. Sem validade (cookie de sessão): com o
    /// webview InPrivate ele vive só na memória e some quando a aba fecha.
    pub(crate) const COOKIE_NAME: &str = ".ROBLOSECURITY";
    pub(crate) const COOKIE_DOMAIN: &str = ".roblox.com";
    pub(crate) const COOKIE_PATH: &str = "/";

    /// O valor do `.ROBLOSECURITY` guardado da conta, pronto para plantar.
    /// O erro nunca repete o que entrou.
    pub(crate) fn session_token(raw_token: &str) -> Result<String, String> {
        let token = crate::chromium::commands::normalize_security_token(raw_token);
        if token.is_empty() {
            return Err(NO_SESSION.to_string());
        }
        Ok(token)
    }

    /// Pasta de dados do WebView2 da aba: **uma só**, separada da do app.
    ///
    /// Até 13/11/2026 era uma por conta, e cada abrir (e cada troca de conta)
    /// esperava um processo do navegador novo subir — a aba demorava. Agora o
    /// processo fica aquecido (o webview vigia, [`KEEPER_SUFFIX`]) e as contas
    /// continuam sem se misturar porque cada sessão é **InPrivate** (nada vai
    /// para o disco) e começa com os dados do perfil InPrivate **apagados**
    /// (`ClearBrowsingDataAll` antes de plantar o cookie): o que sobrou de uma
    /// sessão anterior que ainda não terminou de fechar não chega à próxima.
    pub(crate) fn data_dir(base: &Path) -> PathBuf {
        base.join("RobloxWeb").join("shared")
    }

    /// Rótulo do webview vigia (prefixo `rbxweb-`, então o `ipc_guard` vale).
    pub(crate) const KEEPER_SUFFIX: &str = "keeper";

    /// O vigia só fica no `about:blank`: nunca carrega página nenhuma.
    pub(crate) fn keeper_allows(url: &Url) -> bool {
        url.as_str() == "about:blank"
    }

    /// Quanto esperar o primeiro conteúdo da página antes de mostrar o site
    /// mesmo assim (a aba mostra "carregando" até lá).
    const FIRST_CONTENT_FALLBACK: Duration = Duration::from_secs(6);

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum Plan {
        /// A mesma conta continua aberta: só ajusta posição e visibilidade.
        Reuse,
        /// Webview novo (e o anterior, de outra conta, fecha antes).
        Create { close_previous: bool },
    }

    pub(crate) fn plan(current_user: Option<i64>, current_alive: bool, requested: i64) -> Plan {
        match current_user {
            Some(user) if user == requested && current_alive => Plan::Reuse,
            Some(_) => Plan::Create { close_previous: true },
            None => Plan::Create { close_previous: false },
        }
    }

    /// O cookie que o site tinha ao fechar, quando o Roblox o trocou durante a
    /// navegação (`Set-Cookie` novo). Só um candidato: quem grava confere antes
    /// que ele é **desta** conta ([`may_adopt`]).
    pub(crate) fn rotated_cookie(stored_raw: &str, seen: Option<&str>) -> Option<String> {
        let seen = crate::chromium::commands::normalize_security_token(seen?);
        let stored = crate::chromium::commands::normalize_security_token(stored_raw);
        (seen.len() >= MIN_COOKIE_LEN && seen != stored).then_some(seen)
    }

    /// Só grava o cookie lido do site se o Roblox disse que ele é desta conta
    /// (a pessoa pode ter trocado de conta dentro do site).
    pub(crate) fn may_adopt(user_id: i64, verified_user_id: Option<i64>) -> bool {
        verified_user_id == Some(user_id)
    }

    /// Libera uma ação limitada por intervalo e marca a hora.
    pub(crate) fn throttle(last: &mut Option<Instant>, now: Instant, gap: Duration) -> bool {
        if last.is_some_and(|t| now.saturating_duration_since(t) < gap) {
            return false;
        }
        *last = Some(now);
        true
    }

    // ── Estado da sessão ────────────────────────────────────────────────────

    /// Retângulo da aba em px físicos, relativo à área da janela principal.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Bounds {
        pub x: i32,
        pub y: i32,
        pub width: u32,
        pub height: u32,
    }

    impl Bounds {
        pub(crate) fn is_usable(&self) -> bool {
            self.width >= 2 && self.height >= 2
        }
    }

    struct Session {
        label: String,
        user_id: i64,
    }

    /// Onde foi o tempo de abrir (ms), para o aviso `ready` e o log.
    #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(crate) struct OpenTimes {
        /// O processo do navegador já estava de pé (vigia aquecido).
        pub warm: bool,
        /// Subir o vigia (0 se já estava).
        pub keeper_ms: u64,
        /// Criar a janela e o webview da conta.
        pub build_ms: u64,
        /// Apagar o perfil InPrivate, plantar o cookie e ligar as travas.
        pub prepare_ms: u64,
        /// Do começo do abrir até o primeiro conteúdo da página.
        pub first_content_ms: u64,
        /// O site já estava sendo carregado (escondido) antes de a aba abrir.
        pub preloaded: bool,
        /// Quanto a aba esperou, depois de aberta, pelo primeiro conteúdo
        /// (0 = já estava pronto). É o tempo que a pessoa sente.
        pub tab_wait_ms: u64,
    }

    /// O que a aba recebe ao abrir: com o site pré-carregado, o aviso `ready`
    /// e o endereço já passaram antes de ela montar.
    #[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(crate) struct OpenState {
        /// A página já mostrou conteúdo: a janela aparece na hora.
        pub ready: bool,
        /// Host e caminho da página atual (vazio = ainda nenhuma).
        pub address: String,
        /// Os tempos, quando já está pronto.
        pub times: Option<OpenTimes>,
    }

    // ── Pré-carregar e presença ──────────────────────────────────────────────

    /// `Webview.Preload` no INI (seção da aba). Sem a chave = ligado.
    pub(crate) const SETTINGS_SECTION: &str = "Webview";
    pub(crate) const PRELOAD_KEY: &str = "Preload";

    pub(crate) fn preload_enabled(value: Option<&str>) -> bool {
        !value.is_some_and(|v| v.trim().eq_ignore_ascii_case("false"))
    }

    fn preload_setting(app: &AppHandle) -> bool {
        let value = app
            .try_state::<SettingsStore>()
            .and_then(|s| s.get(SETTINGS_SECTION, PRELOAD_KEY).ok().flatten());
        preload_enabled(value.as_deref())
    }

    /// O que o pré-carregar faz.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum PreloadStep {
        /// A aba está aberta: ela é dona da sessão (o abrir dela já trocou de conta).
        TabOwnsIt,
        /// Desligado (ou sem conta): só o vigia, como antes; a sessão escondida, se houver, fecha.
        KeeperOnly { close_hidden: bool },
        /// Carrega (ou mantém) a sessão da conta, escondida.
        Session(Plan),
    }

    pub(crate) fn preload_step(
        tab_open: bool,
        enabled: bool,
        current_user: Option<i64>,
        current_alive: bool,
        requested: i64,
    ) -> PreloadStep {
        if tab_open {
            return PreloadStep::TabOwnsIt;
        }
        if !enabled || requested <= 0 {
            return PreloadStep::KeeperOnly { close_hidden: current_user.is_some() };
        }
        PreloadStep::Session(plan(current_user, current_alive, requested))
    }

    /// Sair da aba (ficando na Choose Game): com o pré-carregar ligado o site
    /// fica escondido e volta na hora; desligado, fecha como antes.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum LeaveStep {
        Park,
        Close,
    }

    pub(crate) fn leave_step(preload: bool) -> LeaveStep {
        if preload {
            LeaveStep::Park
        } else {
            LeaveStep::Close
        }
    }

    /// Carregar o roblox.com logado deixa a conta "Online" (presença do site)
    /// por um tempo depois de fechar. Até esse tempo, o aviso de "conta online"
    /// do launch sabe que quem a deixou online foi a nossa aba.
    pub(crate) const SITE_PRESENCE_WINDOW: Duration = Duration::from_secs(180);

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) struct SiteMark {
        /// O site está aberto agora (escondido ou não).
        pub open: bool,
        /// Quando abriu ou, fechado, quando fechou.
        pub at: Instant,
    }

    pub(crate) fn mark_site(marks: &mut HashMap<i64, SiteMark>, user_id: i64, open: bool, now: Instant) {
        marks.insert(user_id, SiteMark { open, at: now });
    }

    /// Contas cuja presença "Online" (site) a aba explica agora: aberta, ou
    /// fechada há menos de [`SITE_PRESENCE_WINDOW`]. Esquece as velhas.
    pub(crate) fn site_explained(marks: &mut HashMap<i64, SiteMark>, now: Instant) -> Vec<i64> {
        marks.retain(|_, m| m.open || now.saturating_duration_since(m.at) < SITE_PRESENCE_WINDOW);
        let mut users: Vec<i64> = marks.keys().copied().collect();
        users.sort_unstable();
        users
    }

    struct OpenTiming {
        label: String,
        started: Instant,
        times: OpenTimes,
    }

    #[derive(Default)]
    struct State {
        /// Sobe a cada fechar: um abrir que termina depois disso se desfaz.
        generation: u64,
        session: Option<Session>,
        bounds: Option<Bounds>,
        visible: bool,
        /// Zoom pedido pela tela (vale para o webview atual e o próximo).
        zoom: Option<f64>,
        /// Rótulo do webview que já mostrou conteúdo (antes disso a janela
        /// nativa fica escondida e a aba mostra "carregando").
        ready_label: Option<String>,
        /// Medição do abrir em andamento (vai no aviso `ready`).
        timing: Option<OpenTiming>,
        /// Os tempos da sessão aberta depois do primeiro conteúdo (a aba que
        /// monta sobre um site pré-carregado recebe pelo `roblox_web_open`).
        ready_times: Option<OpenTimes>,
        /// A aba montada agora (cada montagem tem o seu número). `None` = o
        /// site, se houver, está escondido (pré-carregado ou estacionado).
        tab: Option<u64>,
        /// Quando a aba abriu sobre um site ainda carregando (`tabWaitMs`).
        tab_opened_at: Option<Instant>,
        /// Endereço da página atual da sessão (host + caminho).
        address: String,
        /// Contas com o site aberto ou fechado há pouco (presença).
        site_marks: HashMap<i64, SiteMark>,
        last_external: Option<Instant>,
        last_launch: Option<Instant>,
    }

    static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| Mutex::new(State::default()));
    /// Um abrir por vez (trocar de conta rápido não pode criar dois webviews).
    static OPEN_LOCK: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn state() -> std::sync::MutexGuard<'static, State> {
        STATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn current_window(app: &AppHandle) -> Option<WebviewWindow> {
        let label = state().session.as_ref().map(|s| s.label.clone())?;
        app.get_webview_window(&label)
    }

    // ── Avisos para a tela ──────────────────────────────────────────────────

    #[derive(Debug, Clone, Serialize)]
    #[serde(tag = "kind", rename_all = "camelCase")]
    pub(crate) enum Notice {
        #[serde(rename_all = "camelCase")]
        Launch { user_id: i64, target: LaunchTarget },
        #[serde(rename_all = "camelCase")]
        Refused { user_id: i64, reason: Refusal },
        #[serde(rename_all = "camelCase")]
        External { user_id: i64, host: String },
        /// `what`: "download" | "link" | "logout" | "password".
        #[serde(rename_all = "camelCase")]
        Blocked { user_id: i64, what: &'static str },
        /// Página carregando/carregada (só host e caminho, sem a query).
        #[serde(rename_all = "camelCase")]
        Page { user_id: i64, address: String, loading: bool },
        /// O zoom mudou dentro do site (Ctrl+roda, Ctrl+=, Ctrl+-), já limitado.
        #[serde(rename_all = "camelCase")]
        Zoom { user_id: i64, factor: f64 },
        /// A página mostrou conteúdo: a janela nativa aparece.
        #[serde(rename_all = "camelCase")]
        Ready { user_id: i64, times: OpenTimes },
        /// O Roblox recusou (401) o cookie guardado da conta: o site fechou e
        /// a conta ficou `Valid=false`. A aba pede para entrar de novo.
        #[serde(rename_all = "camelCase")]
        SessionExpired { user_id: i64 },
    }

    fn notify(app: &AppHandle, notice: Notice) {
        let _ = app.emit_to("main", EVENT, notice);
    }

    /// Host e caminho, para a barra da aba. A query fica de fora.
    pub(crate) fn address_of(url: &Url) -> String {
        let host = url.host_str().unwrap_or_default();
        let path = url.path();
        if path == "/" {
            host.to_string()
        } else {
            format!("{host}{path}")
        }
    }

    // ── Reações do site ─────────────────────────────────────────────────────

    /// Protocolo do Roblox pedido pelo site. Nunca vai para o Windows: vira
    /// alvo e a tela lança pelo caminho normal.
    pub(crate) fn handle_protocol(app: &AppHandle, user_id: i64, raw: &str) {
        if !throttle(&mut state().last_launch, Instant::now(), LAUNCH_GAP) {
            return;
        }
        match parse_protocol(raw) {
            Protocol::Launch(target) => notify(app, Notice::Launch { user_id, target }),
            Protocol::Refused(reason) => notify(app, Notice::Refused { user_id, reason }),
            Protocol::ShareLink(link) => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let accounts: tauri::State<'_, AccountStore> = app.state();
                    let resolved = read_without_refresh(accounts.inner(), user_id, move |cookie| async move {
                        api::roblox::resolve_join_link(&cookie, &link).await
                    })
                    .await;
                    let notice = match resolved {
                        Ok(target) if target.place_id > 0 => Notice::Launch {
                            user_id,
                            target: target_from_join(&target),
                        },
                        _ => Notice::Refused {
                            user_id,
                            reason: Refusal::ShareLink,
                        },
                    };
                    notify(&app, notice);
                });
            }
        }
    }

    fn open_external(app: &AppHandle, user_id: i64, url: &Url) {
        if !matches!(url.scheme(), "https" | "http") {
            notify(app, Notice::Blocked { user_id, what: "link" });
            return;
        }
        if !throttle(&mut state().last_external, Instant::now(), EXTERNAL_GAP) {
            return;
        }
        let target = url.as_str().to_string();
        // Fora do thread da tela: abrir o navegador pode demorar.
        let _ = std::thread::spawn(move || {
            let _ = open_in_system_browser(&target);
        });
        notify(
            app,
            Notice::External {
                user_id,
                host: url.host_str().unwrap_or_default().to_string(),
            },
        );
    }

    // Abrir no navegador padrão mora na página do jogo (grátis), que também usa.
    use super::game_page_cmd::open_in_system_browser;

    /// Navegação da página inteira (link, redirect, `location = ...`).
    fn on_navigation(app: &AppHandle, user_id: i64, url: &Url) -> bool {
        match classify(url) {
            Nav::Load => true,
            Nav::External => {
                open_external(app, user_id, url);
                false
            }
            Nav::Launch => {
                handle_protocol(app, user_id, url.as_str());
                false
            }
            Nav::Block => {
                notify(app, Notice::Blocked { user_id, what: "link" });
                false
            }
        }
    }

    /// `target=_blank` e `window.open`: nunca abre janela nova. Link do Roblox
    /// carrega na própria aba; o resto segue a regra de sempre.
    fn on_new_window(app: &AppHandle, user_id: i64, url: Url) {
        match classify(&url) {
            Nav::Load => {
                if let Some(window) = current_window(app) {
                    let _ = window.navigate(url);
                }
            }
            Nav::External => open_external(app, user_id, &url),
            Nav::Launch => handle_protocol(app, user_id, url.as_str()),
            Nav::Block => notify(app, Notice::Blocked { user_id, what: "link" }),
        }
    }

    // ── Criar, posicionar, fechar ───────────────────────────────────────────

    fn build_window(app: &AppHandle, user_id: i64) -> Result<WebviewWindow, String> {
        let main = app
            .get_webview_window("main")
            .ok_or_else(|| "The main window is not available.".to_string())?;
        let label = format!(
            "{}{}",
            crate::ipc_guard::REMOTE_WEBVIEW_PREFIX,
            SEQUENCE.fetch_add(1, AtomicOrdering::Relaxed) + 1
        );
        let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
        let blank: Url = "about:blank".parse().map_err(|_| "about:blank".to_string())?;

        let nav_app = app.clone();
        let new_window_app = app.clone();
        let download_app = app.clone();
        let page_app = app.clone();
        let page_label = label.clone();
        // Modo escuro/claro do site, escrito antes dos scripts da página.
        let theme = theme_script(user_id, dark_mode_setting(app), false);
        let builder = tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::External(blank))
            .title("roblox.com")
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .incognito(true)
            .data_directory(data_dir(&base))
            .disable_drag_drop_handler()
            // Ctrl+roda / Ctrl+= / Ctrl+- dentro do site (o wry desliga por
            // padrão); a faixa é limitada no `ZoomFactorChanged` (native).
            .zoom_hotkeys_enabled(true)
            .initialization_script(theme)
            .on_navigation(move |url| on_navigation(&nav_app, user_id, url))
            .on_new_window(move |url, _features| {
                on_new_window(&new_window_app, user_id, url);
                NewWindowResponse::Deny
            })
            .on_download(move |_webview, event| {
                if matches!(event, DownloadEvent::Requested { .. }) {
                    notify(&download_app, Notice::Blocked { user_id, what: "download" });
                }
                false
            })
            .on_page_load(move |_window, payload: PageLoadPayload<'_>| {
                let url = payload.url();
                if url.scheme() == "about" {
                    return;
                }
                let address = address_of(url);
                {
                    // A aba que montar depois (site pré-carregado) mostra este.
                    let mut s = state();
                    if s.session.as_ref().is_some_and(|session| session.label == page_label) {
                        s.address = address.clone();
                    }
                }
                notify(
                    &page_app,
                    Notice::Page {
                        user_id,
                        address,
                        loading: payload.event() == PageLoadEvent::Started,
                    },
                );
            });
        // Filha de verdade (WS_CHILD) da janela principal: anda, some e fecha
        // junto com ela, e fica presa à área dela.
        #[cfg(windows)]
        let builder = builder.parent_raw(main.hwnd().map_err(|e| e.to_string())?);
        #[cfg(not(windows))]
        let builder = builder.parent(&main).map_err(|e| e.to_string())?;
        builder.build().map_err(|e| e.to_string())
    }

    /// O webview vigia: sem página, escondido, fora do InPrivate. Só existe
    /// para o processo do navegador da pasta compartilhada continuar de pé
    /// entre um abrir e outro (o WebView2 fecha o processo quando o último
    /// webview fecha). Devolve se ele já estava aquecido.
    fn ensure_keeper(app: &AppHandle) -> Result<bool, String> {
        let label = format!("{}{}", crate::ipc_guard::REMOTE_WEBVIEW_PREFIX, KEEPER_SUFFIX);
        if app.get_webview_window(&label).is_some() {
            return Ok(true);
        }
        let main = app
            .get_webview_window("main")
            .ok_or_else(|| "The main window is not available.".to_string())?;
        let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
        let blank: Url = "about:blank".parse().map_err(|_| "about:blank".to_string())?;
        let builder = tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::External(blank))
            .title("roblox.com")
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .inner_size(1.0, 1.0)
            .data_directory(data_dir(&base))
            .disable_drag_drop_handler()
            .on_navigation(keeper_allows)
            .on_new_window(|_url, _features| NewWindowResponse::Deny)
            .on_download(|_webview, _event| false);
        #[cfg(windows)]
        let builder = builder.parent_raw(main.hwnd().map_err(|e| e.to_string())?);
        #[cfg(not(windows))]
        let builder = builder.parent(&main).map_err(|e| e.to_string())?;
        builder.build().map_err(|e| e.to_string())?;
        Ok(false)
    }

    fn destroy_keeper(app: &AppHandle) {
        let label = format!("{}{}", crate::ipc_guard::REMOTE_WEBVIEW_PREFIX, KEEPER_SUFFIX);
        if let Some(keeper) = app.get_webview_window(&label) {
            let _ = keeper.destroy();
        }
    }

    /// Primeiro conteúdo da página (ou o tempo de espera acabou): a janela do
    /// site pode aparecer. Só uma vez por webview.
    pub(crate) fn mark_ready(app: &AppHandle, label: &str, user_id: i64) {
        let (times, tab_open) = {
            let mut s = state();
            if s.ready_label.as_deref() == Some(label) {
                return;
            }
            s.ready_label = Some(label.to_string());
            let mut times = s
                .timing
                .take()
                .filter(|t| t.label == label)
                .map(|t| OpenTimes {
                    first_content_ms: t.started.elapsed().as_millis() as u64,
                    ..t.times
                })
                .unwrap_or_default();
            let tab_open = s.tab.is_some();
            if tab_open {
                // A aba já está aberta por cima: quanto ela esperou.
                times.tab_wait_ms = s
                    .tab_opened_at
                    .take()
                    .map(|at| at.elapsed().as_millis() as u64)
                    .unwrap_or(times.first_content_ms);
            }
            s.ready_times = Some(times);
            (times, tab_open)
        };
        if tab_open {
            log_open_times(&times);
        } else {
            eprintln!(
                "[roblox-web] preloaded in the background (ms): warm={} keeper={} build={} prepare={} first_content={}",
                times.warm, times.keeper_ms, times.build_ms, times.prepare_ms, times.first_content_ms
            );
        }
        notify(app, Notice::Ready { user_id, times });
        apply_layout(app);
    }

    /// A linha do log de cada abrir da aba (o que a pessoa sentiu).
    fn log_open_times(times: &OpenTimes) {
        eprintln!(
            "[roblox-web] open times (ms): preloaded={} tab_wait={} warm={} keeper={} build={} prepare={} first_content={}",
            times.preloaded,
            times.tab_wait_ms,
            times.warm,
            times.keeper_ms,
            times.build_ms,
            times.prepare_ms,
            times.first_content_ms
        );
    }

    /// Posição, tamanho e visibilidade que a tela pediu por último.
    fn apply_layout(app: &AppHandle) {
        let (bounds, visible, ready_label) = {
            let s = state();
            (s.bounds, s.visible, s.ready_label.clone())
        };
        let Some(window) = current_window(app) else {
            return;
        };
        let usable = bounds.filter(|b| b.is_usable());
        if let Some(b) = usable {
            let _ = window.set_position(PhysicalPosition::new(b.x, b.y));
            let _ = window.set_size(PhysicalSize::new(b.width, b.height));
        }
        // Antes do primeiro conteúdo a janela seria só um retângulo branco:
        // fica escondida e a aba mostra "carregando".
        let ready = ready_label.as_deref() == Some(window.label());
        if visible && ready && usable.is_some() {
            let _ = window.show();
            raise_above_app_view(&window);
        } else {
            let _ = window.hide();
        }
    }

    /// Põe a janela do site **acima** da tela do app. As duas são filhas da
    /// janela principal; a do site nascia embaixo do `WRY_WEBVIEW` do app e
    /// ficava escondida atrás dele — a aba mostrava só o fundo (relato do dono,
    /// 13/11/2026, conferido no PC dele pela ordem das janelas filhas). Sem
    /// ativar nem mexer em posição e tamanho; repete a cada ajuste, porque um
    /// redimensionamento da principal pode reordenar as filhas.
    #[cfg(windows)]
    fn raise_above_app_view(window: &WebviewWindow) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        };
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                SetWindowPos(hwnd.0 as _, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
        }
    }

    #[cfg(not(windows))]
    fn raise_above_app_view(_window: &WebviewWindow) {}

    /// Tira a sessão do estado e devolve o webview dela (se ainda existe) e a
    /// geração nova: um abrir que começou antes disto se desfaz no fim.
    fn take_session(app: &AppHandle) -> (Option<(WebviewWindow, i64)>, u64) {
        let (session, generation) = {
            let mut s = state();
            s.generation = s.generation.wrapping_add(1);
            s.ready_label = None;
            s.timing = None;
            s.ready_times = None;
            s.tab_opened_at = None;
            s.address.clear();
            let session = s.session.take();
            if let Some(session) = &session {
                // A conta fica "Online" no Roblox mais um pouco depois disto.
                mark_site(&mut s.site_marks, session.user_id, false, Instant::now());
            }
            (session, s.generation)
        };
        let window = session.and_then(|session| {
            app.get_webview_window(&session.label).map(|w| (w, session.user_id))
        });
        (window, generation)
    }

    /// Lê o cookie do site antes de fechar: se o Roblox o trocou durante a
    /// navegação, o guardado pode ter parado de valer. Só grava depois de o
    /// Roblox confirmar que ele é desta conta, e só por cima do mesmo cookie
    /// que foi plantado (`replace_token_if`).
    async fn adopt_rotation(app: &AppHandle, window: &WebviewWindow, user_id: i64) {
        let Ok(site) = Url::parse("https://www.roblox.com/") else {
            return;
        };
        let seen = window
            .cookies_for_url(site)
            .ok()
            .and_then(|cookies| {
                cookies
                    .into_iter()
                    .find(|c| c.name() == ".ROBLOSECURITY")
                    .map(|c| c.value().to_string())
            });
        let accounts: tauri::State<'_, AccountStore> = app.state();
        let Ok(stored) = get_cookie(accounts.inner(), user_id) else {
            return;
        };
        let Some(candidate) = rotated_cookie(&stored, seen.as_deref()) else {
            return;
        };
        let verified = api::auth::validate_cookie(&candidate).await.ok().map(|info| info.user_id);
        if may_adopt(user_id, verified) {
            if let Err(e) = accounts.replace_token_if(user_id, &stored, &candidate) {
                eprintln!("[roblox-web] could not save the new cookie of account {user_id}: {e}");
            }
        }
    }

    /// Fecha a sessão aberta (se houver) e devolve a geração que ficou.
    async fn close_session(app: &AppHandle) -> u64 {
        let (window, generation) = take_session(app);
        if let Some((window, user_id)) = window {
            adopt_rotation(app, &window, user_id).await;
            let _ = window.destroy();
        }
        generation
    }

    /// Planta o cookie da conta e liga as travas nativas, antes da primeira
    /// página do Roblox.
    #[cfg(all(windows, feature = "roblox-web"))]
    async fn prepare_webview(
        app: &AppHandle,
        window: &WebviewWindow,
        user_id: i64,
        token: String,
    ) -> Result<(), String> {
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let app = app.clone();
        let label = window.label().to_string();
        window
            .with_webview(move |platform| {
                let done: native::Done = Box::new(move |result: Result<(), String>| {
                    let _ = tx.send(result);
                });
                unsafe { native::install(platform.controller(), platform.environment(), app, label, user_id, token, done) };
            })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "The webview closed while opening.".to_string())?
    }

    #[cfg(not(all(windows, feature = "roblox-web")))]
    async fn prepare_webview(
        _app: &AppHandle,
        _window: &WebviewWindow,
        _user_id: i64,
        _token: String,
    ) -> Result<(), String> {
        Err("The Roblox website tab is only available on Windows.".into())
    }

    /// Cria a sessão da conta (webview InPrivate, cookie, primeira página).
    /// Só com o `OPEN_LOCK` na mão. `generation`: a de quando o pedido
    /// começou; se um fechar subiu outra no meio, o webview novo se desfaz.
    /// `preloaded`: aberto escondido, antes da aba (o tempo vai marcado).
    async fn create_session(
        app: &AppHandle,
        accounts: &AccountStore,
        user_id: i64,
        generation: u64,
        preloaded: bool,
    ) -> Result<(), String> {
        let token = session_token(&get_cookie(accounts, user_id)?)?;
        let started = Instant::now();
        // O processo do navegador da pasta compartilhada: já de pé (a Choose
        // Game aqueceu) ou sobe agora. Sem vigia o abrir ainda funciona, só
        // mais devagar.
        let warm = ensure_keeper(app).unwrap_or_else(|e| {
            eprintln!("[roblox-web] keeper: {e}");
            false
        });
        let keeper_ms = started.elapsed().as_millis() as u64;
        let window = build_window(app, user_id)?;
        let label = window.label().to_string();
        let build_ms = started.elapsed().as_millis() as u64 - keeper_ms;
        {
            let mut s = state();
            s.timing = Some(OpenTiming {
                label: label.clone(),
                started,
                times: OpenTimes { warm, keeper_ms, build_ms, preloaded, ..OpenTimes::default() },
            });
            // Aberto pela aba: o que ela espera conta do começo.
            s.tab_opened_at = if preloaded { None } else { Some(started) };
        }
        // Apaga o perfil InPrivate, planta o cookie e já começa a navegar.
        if let Err(e) = prepare_webview(app, &window, user_id, token).await {
            let _ = window.destroy();
            return Err(e);
        }
        {
            let mut s = state();
            if let Some(timing) = s.timing.as_mut().filter(|t| t.label == label) {
                timing.times.prepare_ms = started.elapsed().as_millis() as u64 - keeper_ms - build_ms;
            }
            if s.generation != generation {
                // Fechou enquanto abria. A página já tinha começado a carregar
                // logada: a conta pode aparecer "Online" um pouco.
                mark_site(&mut s.site_marks, user_id, false, Instant::now());
                drop(s);
                let _ = window.destroy();
                return Ok(());
            }
            s.session = Some(Session {
                label: label.clone(),
                user_id,
            });
            mark_site(&mut s.site_marks, user_id, true, Instant::now());
        }
        apply_zoom(app);
        apply_layout(app);
        // Se a página não avisar o primeiro conteúdo (rede lenta, erro), o
        // site aparece mesmo assim depois de um tempo.
        let fallback_app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(FIRST_CONTENT_FALLBACK).await;
            let still_open = state().session.as_ref().is_some_and(|s| s.label == label);
            if still_open {
                mark_ready(&fallback_app, &label, user_id);
            }
        });
        // Em paralelo, sem atrasar a página: o cookie guardado ainda abre
        // sessão? Sem isso a aba mostrava a tela de login do Roblox dizendo
        // "Signed in as" (relato do dono, 02/12/2026).
        let check_app = app.clone();
        let check_label = window.label().to_string();
        tauri::async_runtime::spawn(async move {
            check_site_session(check_app, check_label, user_id).await;
        });
        Ok(())
    }

    /// Só o 401 diz que a sessão morreu; moderação, 429 e rede ficam como estão.
    pub(crate) fn site_session_is_dead(check: &Result<api::roblox::SessionCheck, String>) -> bool {
        matches!(check, Ok(api::roblox::SessionCheck::Invalid))
    }

    /// Confere o cookie guardado da conta (leitura pura, **sem refresh**: o
    /// refresh derruba as sessões abertas). Morto: a conta fica `Valid=false`
    /// (o mesmo aviso do launch), o site fecha e a aba pede para entrar de
    /// novo. Nada disso toca no launch.
    async fn check_site_session(app: AppHandle, label: String, user_id: i64) {
        let accounts: tauri::State<'_, AccountStore> = app.state();
        let client = api::http_client::client();
        let check = read_without_refresh(accounts.inner(), user_id, move |cookie| async move {
            Ok(api::roblox::check_session(&cookie, &client).await)
        })
        .await;
        if !site_session_is_dead(&check) {
            return;
        }
        if accounts.set_valid(user_id, false).unwrap_or(false) {
            let _ = app.emit("account-session-dead", serde_json::json!({ "userId": user_id }));
        }
        let still_open = state().session.as_ref().is_some_and(|s| s.label == label);
        if still_open {
            close_session(&app).await;
        }
        notify(&app, Notice::SessionExpired { user_id });
    }

    /// O estado da sessão para a aba que acabou de abrir por cima dela.
    fn open_state() -> OpenState {
        let s = state();
        let ready = match (&s.session, &s.ready_label) {
            (Some(session), Some(ready)) => &session.label == ready,
            _ => false,
        };
        OpenState {
            ready,
            address: s.address.clone(),
            times: if ready { s.ready_times } else { None },
        }
    }

    /// Abre (ou ajusta) o site logado na conta `user_id`, em cima do retângulo
    /// `bounds` da aba. `tab`: o número desta montagem da aba (o sair e o
    /// mover de uma montagem velha não mexem na nova). Com o site já
    /// pré-carregado para a conta, só mostra.
    #[tauri::command]
    pub async fn roblox_web_open(
        app: AppHandle,
        accounts: tauri::State<'_, AccountStore>,
        user_id: i64,
        bounds: Bounds,
        visible: bool,
        zoom: Option<f64>,
        tab: u64,
    ) -> Result<OpenState, String> {
        // Antes da trava: o mover que chegar enquanto um pré-carregar termina
        // já vale para esta aba.
        {
            let mut s = state();
            s.tab = Some(tab);
            s.bounds = Some(bounds);
            s.visible = visible;
            if let Some(zoom) = zoom {
                s.zoom = Some(clamp_zoom(zoom));
            }
        }
        let _one_at_a_time = OPEN_LOCK.lock().await;
        let (mut generation, step) = {
            let s = state();
            if s.tab != Some(tab) {
                // A aba saiu enquanto esperava a vez.
                return Ok(OpenState::default());
            }
            let current = s.session.as_ref().map(|session| (session.user_id, session.label.clone()));
            let alive = current
                .as_ref()
                .is_some_and(|(_, label)| app.get_webview_window(label).is_some());
            (s.generation, plan(current.map(|(user, _)| user), alive, user_id))
        };
        match step {
            Plan::Reuse => {
                // Site pré-carregado (ou estacionado ao sair da aba).
                let mut opened = open_state();
                {
                    let mut s = state();
                    if opened.ready {
                        s.tab_opened_at = None;
                    } else {
                        s.tab_opened_at = Some(Instant::now());
                        if let Some(timing) = s.timing.as_mut() {
                            timing.times.preloaded = true;
                        }
                    }
                }
                if let Some(times) = opened.times.as_mut() {
                    times.preloaded = true;
                    times.tab_wait_ms = 0;
                    log_open_times(times);
                }
                apply_layout(&app);
                apply_zoom(&app);
                return Ok(opened);
            }
            Plan::Create { close_previous } => {
                if close_previous {
                    // A geração que este abrir fechou é a dele; um fechar que
                    // chegue depois (a aba saiu) sobe outra e desfaz este.
                    generation = close_session(&app).await;
                }
            }
        }
        create_session(&app, accounts.inner(), user_id, generation, false).await?;
        Ok(open_state())
    }

    /// A Choose Game abriu (ou a primeira conta mudou): carrega o roblox.com
    /// da conta **escondido**, para a aba aparecer na hora. Com o
    /// "Pré-carregar" desligado (`Webview.Preload=false`), só sobe o vigia,
    /// como antes. Não mexe na sessão enquanto a aba está aberta (ela é a
    /// dona). `async`: cria janela (`commands_that_create_a_window_are_async`).
    #[tauri::command]
    pub async fn roblox_web_preload(
        app: AppHandle,
        accounts: tauri::State<'_, AccountStore>,
        user_id: i64,
    ) -> Result<(), String> {
        if cfg!(not(windows)) {
            return Ok(());
        }
        let _one_at_a_time = OPEN_LOCK.lock().await;
        let enabled = preload_setting(&app);
        let (generation, step) = {
            let s = state();
            let current = s.session.as_ref().map(|session| (session.user_id, session.label.clone()));
            let alive = current
                .as_ref()
                .is_some_and(|(_, label)| app.get_webview_window(label).is_some());
            (
                s.generation,
                preload_step(s.tab.is_some(), enabled, current.map(|(user, _)| user), alive, user_id),
            )
        };
        match step {
            PreloadStep::TabOwnsIt | PreloadStep::Session(Plan::Reuse) => Ok(()),
            PreloadStep::KeeperOnly { close_hidden } => {
                if close_hidden {
                    close_session(&app).await;
                }
                ensure_keeper(&app).map(|_| ())
            }
            PreloadStep::Session(Plan::Create { close_previous }) => {
                let generation = if close_previous { close_session(&app).await } else { generation };
                {
                    let mut s = state();
                    if s.tab.is_none() {
                        s.visible = false;
                    }
                }
                create_session(&app, accounts.inner(), user_id, generation, true).await
            }
        }
    }

    /// Só o vigia (o processo do navegador da aba), sem página. Fica para
    /// quem ainda chama; a Choose Game chama o `roblox_web_preload`.
    ///
    /// `async` de propósito: comando síncrono roda na thread principal, e
    /// criar a janela lá travava o IPC do app inteiro no Windows
    /// (`commands_that_create_a_window_are_async`). A trava de abrir evita
    /// dois vigias quando a aba abre junto com o aquecer.
    #[tauri::command]
    pub async fn roblox_web_prewarm(app: AppHandle) -> Result<(), String> {
        // A aba só existe no Windows: fora dele não há o que aquecer.
        if cfg!(not(windows)) {
            return Ok(());
        }
        let _one_at_a_time = OPEN_LOCK.lock().await;
        ensure_keeper(&app).map(|_| ())
    }

    /// A Choose Game fechou: o site (pré-carregado ou estacionado) fecha e o
    /// processo aquecido vai embora (memória).
    #[tauri::command]
    pub async fn roblox_web_cool(app: AppHandle) -> Result<(), String> {
        cool_down(&app).await;
        Ok(())
    }

    /// Fecha o site (sessão, cookie) e o processo aquecido. Espera um abrir em
    /// andamento terminar (`OPEN_LOCK`) para não sobrar webview nenhum.
    async fn cool_down(app: &AppHandle) {
        let _one_at_a_time = OPEN_LOCK.lock().await;
        {
            let mut s = state();
            s.tab = None;
            s.visible = false;
        }
        close_session(app).await;
        destroy_keeper(app);
    }

    /// A aba saiu (a pessoa foi para outra aba da Choose Game). Pré-carregar
    /// ligado: o site fica escondido e volta na hora; desligado: fecha.
    #[tauri::command]
    pub async fn roblox_web_leave(app: AppHandle, tab: u64) -> Result<(), String> {
        {
            let mut s = state();
            if s.tab != Some(tab) {
                // Outra montagem da aba já abriu: esta não manda mais.
                return Ok(());
            }
            s.tab = None;
            s.tab_opened_at = None;
            s.visible = false;
        }
        match leave_step(preload_setting(&app)) {
            LeaveStep::Park => apply_layout(&app),
            LeaveStep::Close => {
                close_session(&app).await;
            }
        }
        Ok(())
    }

    /// Contas que a aba deixou "Online" no site do Roblox (aberta agora ou
    /// fechada há menos de 3 min). O aviso de "conta online" do launch pula
    /// essas quando a presença é só a do site (`useJoinOnlineWarning`).
    #[tauri::command]
    pub fn roblox_web_site_presence() -> Result<Vec<i64>, String> {
        let mut s = state();
        Ok(site_explained(&mut s.site_marks, Instant::now()))
    }

    /// Novo retângulo da aba (redimensionou, rolou, mudou o zoom) e se ela
    /// pode aparecer agora (diálogo por cima = escondido). Só da montagem
    /// atual: um mover atrasado de uma aba que já saiu não mostra o site.
    #[tauri::command]
    pub fn roblox_web_set_bounds(app: AppHandle, bounds: Bounds, visible: bool, tab: u64) -> Result<(), String> {
        {
            let mut s = state();
            if s.tab != Some(tab) {
                return Ok(());
            }
            s.bounds = Some(bounds);
            s.visible = visible;
        }
        apply_layout(&app);
        Ok(())
    }

    /// O zoom lembrado, no webview aberto.
    fn apply_zoom(app: &AppHandle) {
        let zoom = state().zoom;
        if let (Some(zoom), Some(window)) = (zoom, current_window(app)) {
            let _ = window.set_zoom(zoom);
        }
    }

    /// Zoom do site pelos botões da aba. Devolve o valor aplicado (já limitado).
    #[tauri::command]
    pub fn roblox_web_set_zoom(app: AppHandle, factor: f64) -> Result<f64, String> {
        let zoom = clamp_zoom(factor);
        state().zoom = Some(zoom);
        apply_zoom(&app);
        Ok(zoom)
    }

    // ── Tema do site (claro/escuro) ──────────────────────────────────────────
    //
    // Medido no PC do dono (13/11/2026): o roblox.com novo não usa mais o tema
    // da conta (`accountsettings` `v1/themes/User/{id}`: o PATCH dava certo e o
    // site continuava claro). O modo agora é "do navegador" (Preferências do
    // navegador › Modo, "seus outros dispositivos não serão afetados"),
    // guardado no localStorage `theme` e lido pelo Theme.js do site. A sessão
    // da aba é InPrivate e começa apagada, então o MultiAlt guarda a escolha
    // (`Webview.DarkMode` no INI) e a escreve no localStorage antes da página
    // (script de inicialização). Nada vai para a conta no Roblox, nada de rede.

    pub(crate) const DARK_MODE_KEY: &str = "DarkMode";
    /// O modelo do script (ver o arquivo).
    const THEME_JS: &str = include_str!("roblox_web_theme.js");

    /// `Webview.DarkMode`: sem a chave = escuro (o tema do MultiAlt); só
    /// `false` é claro.
    pub(crate) fn dark_mode_enabled(value: Option<&str>) -> bool {
        !value.is_some_and(|v| v.trim().eq_ignore_ascii_case("false"))
    }

    fn dark_mode_setting(app: &AppHandle) -> bool {
        let value = app
            .try_state::<SettingsStore>()
            .and_then(|s| s.get(SETTINGS_SECTION, DARK_MODE_KEY).ok().flatten());
        dark_mode_enabled(value.as_deref())
    }

    /// O script do modo para a conta `user_id`. `live = false`: o de
    /// inicialização (antes de toda página); `true`: o do clique (aplica na
    /// página aberta e recarrega se o site não mudar sozinho).
    pub(crate) fn theme_script(user_id: i64, dark: bool, live: bool) -> String {
        let flag = |b: bool| if b { "true" } else { "false" };
        THEME_JS
            .replace("__USER_ID__", &user_id.to_string())
            .replace("__DARK__", flag(dark))
            .replace("__LIVE__", flag(live))
    }

    fn open_user() -> Option<i64> {
        state().session.as_ref().map(|s| s.user_id)
    }

    /// Troca o modo do site na aba (só no clique da pessoa): grava no INI,
    /// vale para as próximas sessões, e aplica na página aberta. Instantâneo,
    /// sem rede. Devolve o modo que ficou.
    #[tauri::command]
    pub fn roblox_web_set_theme(app: AppHandle, dark: bool) -> Result<bool, String> {
        if let Some(settings) = app.try_state::<SettingsStore>() {
            settings.set(SETTINGS_SECTION, DARK_MODE_KEY, if dark { "true" } else { "false" })?;
        }
        if let (Some(user_id), Some(window)) = (open_user(), current_window(&app)) {
            #[cfg(all(windows, feature = "roblox-web"))]
            {
                let _ = window.with_webview(move |platform| unsafe {
                    let _ = native::set_color_scheme(&platform.controller(), dark);
                });
            }
            window.eval(&theme_script(user_id, dark, true)).map_err(|e| e.to_string())?;
        }
        Ok(dark)
    }

    /// Fecha a aba: o webview (e o cookie dele) some.
    #[tauri::command]
    pub async fn roblox_web_close(app: AppHandle) -> Result<(), String> {
        close_session(&app).await;
        Ok(())
    }

    /// Voltar, avançar, recarregar e início.
    #[tauri::command]
    pub fn roblox_web_nav(app: AppHandle, action: String) -> Result<(), String> {
        let window = current_window(&app).ok_or_else(|| "roblox.com is not open.".to_string())?;
        let result = match action.as_str() {
            "back" => window.eval("history.back()"),
            "forward" => window.eval("history.forward()"),
            "reload" => window.reload(),
            "home" => match HOME_URL.parse::<Url>() {
                Ok(home) => window.navigate(home),
                Err(_) => return Err(HOME_URL.to_string()),
            },
            other => return Err(format!("Unknown action: {other}")),
        };
        result.map_err(|e| e.to_string())
    }

    /// Barra de endereço: vai para o que a pessoa digitou. Roblox carrega na
    /// aba; outro site abre no navegador do sistema; o resto é recusado.
    /// Devolve `"load"` ou `"external"`.
    #[tauri::command]
    pub fn roblox_web_go(app: AppHandle, url: String) -> Result<String, String> {
        let user_id = state()
            .session
            .as_ref()
            .map(|s| s.user_id)
            .ok_or_else(|| "roblox.com is not open.".to_string())?;
        match address_target(&url) {
            AddressGo::Load(target) => {
                let window = current_window(&app).ok_or_else(|| "roblox.com is not open.".to_string())?;
                window.navigate(target).map_err(|e| e.to_string())?;
                Ok("load".into())
            }
            AddressGo::External(target) => {
                open_external(&app, user_id, &target);
                Ok("external".into())
            }
            AddressGo::Refused => Err("Only web addresses open from here: roblox.com in this tab, other sites in your browser.".into()),
        }
    }

    /// A tela principal recarregou: a aba que estava aberta não tem mais dono.
    pub fn on_main_page_load(webview: &tauri::Webview, payload: &PageLoadPayload<'_>) {
        if webview.label() != "main" || payload.event() != PageLoadEvent::Started {
            return;
        }
        if let (Some((window, _)), _) = take_session(webview.app_handle()) {
            let _ = window.destroy();
        }
        {
            let mut s = state();
            s.tab = None;
            s.visible = false;
        }
        destroy_keeper(webview.app_handle());
    }

    /// As travas que só o WebView2 dá: todo protocolo externo cancelado (de
    /// qualquer frame), postMessage desligado e os pedidos que derrubariam a
    /// sessão recusados.
    #[cfg(all(windows, feature = "roblox-web"))]
    mod native {
        use super::{
            blocked_request, clamp_zoom, dark_mode_setting, handle_protocol, mark_ready, notify, state, Notice,
            COOKIE_DOMAIN, COOKIE_NAME, COOKIE_PATH, HOME_URL, SESSION_FILTERS,
        };
        use std::cell::RefCell;
        use std::rc::Rc;
        use tauri::AppHandle;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2, ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2Profile2,
            ICoreWebView2_13, ICoreWebView2_18, ICoreWebView2_2, COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE,
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        };
        use webview2_com::{
            ClearBrowsingDataCompletedHandler, DOMContentLoadedEventHandler, LaunchingExternalUriSchemeEventHandler,
            WebResourceRequestedEventHandler, ZoomFactorChangedEventHandler,
        };
        use windows::core::{Interface, HSTRING, PWSTR};

        /// Chamado uma vez, no fim (pronto para navegar) ou no erro.
        pub(super) type Done = Box<dyn FnOnce(Result<(), String>) + Send>;

        /// A preferência de cor do navegador da aba (`prefers-color-scheme`).
        /// Medido em 13/11/2026: parte do CSS do roblox.com segue essa
        /// preferência no `:root`; com o Windows/WebView2 em escuro, o modo
        /// claro do site saía misturado (fundo escuro, busca branca). Vai junto
        /// com o modo escolhido na aba.
        pub(super) unsafe fn set_color_scheme(controller: &ICoreWebView2Controller, dark: bool) -> bool {
            let scheme = if dark {
                COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK
            } else {
                COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT
            };
            controller
                .CoreWebView2()
                .and_then(|w| w.cast::<ICoreWebView2_13>())
                .and_then(|w| w.Profile())
                .and_then(|p| p.SetPreferredColorScheme(scheme))
                .is_ok()
        }

        fn fail(what: &str) -> String {
            format!("Could not prepare the roblox.com tab ({what}). Update Microsoft Edge WebView2 and try again.")
        }

        /// Liga as travas e, depois de **apagar** o perfil InPrivate (a pasta
        /// é compartilhada entre as contas), planta o cookie da conta e já
        /// começa a navegar. `done` roda uma vez só.
        pub(super) unsafe fn install(
            controller: ICoreWebView2Controller,
            environment: ICoreWebView2Environment,
            app: AppHandle,
            label: String,
            user_id: i64,
            token: String,
            done: Done,
        ) {
            let done = Rc::new(RefCell::new(Some(done)));
            let finish = {
                let done = done.clone();
                move |result: Result<(), String>| {
                    if let Some(done) = done.borrow_mut().take() {
                        done(result);
                    }
                }
            };
            let _ = set_color_scheme(&controller, dark_mode_setting(&app));
            let webview = match guards(&controller, environment, app, label, user_id) {
                Ok(webview) => webview,
                Err(e) => return finish(Err(e)),
            };
            let profile = match webview
                .cast::<ICoreWebView2_13>()
                .and_then(|w| w.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile2>())
            {
                Ok(profile) => profile,
                Err(_) => return finish(Err(fail("private session"))),
            };
            let on_cleared = {
                let finish = finish.clone();
                let webview = webview.clone();
                ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                    let outcome = match result {
                        Ok(()) => plant_and_go(&webview, &token),
                        Err(_) => Err(fail("private session")),
                    };
                    finish(outcome);
                    Ok(())
                }))
            };
            if profile.ClearBrowsingDataAll(&on_cleared).is_err() {
                finish(Err(fail("private session")));
            }
        }

        /// A sessão da conta, para todo `*.roblox.com` (com o ponto), e a
        /// primeira página logo em seguida (sem esperar a volta ao Rust).
        unsafe fn plant_and_go(webview: &ICoreWebView2, token: &str) -> Result<(), String> {
            let cookies = webview
                .cast::<ICoreWebView2_2>()
                .and_then(|w| w.CookieManager())
                .map_err(|_| fail("sign-in"))?;
            let cookie = cookies
                .CreateCookie(
                    &HSTRING::from(COOKIE_NAME),
                    &HSTRING::from(token),
                    &HSTRING::from(COOKIE_DOMAIN),
                    &HSTRING::from(COOKIE_PATH),
                )
                .map_err(|_| fail("sign-in"))?;
            cookie.SetIsSecure(true).map_err(|_| fail("sign-in"))?;
            cookie.SetIsHttpOnly(true).map_err(|_| fail("sign-in"))?;
            cookie
                .SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE)
                .map_err(|_| fail("sign-in"))?;
            cookies.AddOrUpdateCookie(&cookie).map_err(|_| fail("sign-in"))?;
            webview.Navigate(&HSTRING::from(HOME_URL)).map_err(|_| fail("first page"))?;
            Ok(())
        }

        /// As travas, todas antes de qualquer página do Roblox.
        unsafe fn guards(
            controller: &ICoreWebView2Controller,
            environment: ICoreWebView2Environment,
            app: AppHandle,
            label: String,
            user_id: i64,
        ) -> Result<ICoreWebView2, String> {
            let webview = controller.CoreWebView2().map_err(|_| fail("webview"))?;

            // Primeiro conteúdo da página: a janela nativa aparece.
            let ready_app = app.clone();
            let handler = DOMContentLoadedEventHandler::create(Box::new(move |_sender, _args| {
                mark_ready(&ready_app, &label, user_id);
                Ok(())
            }));
            let mut token = 0i64;
            webview
                .cast::<ICoreWebView2_2>()
                .and_then(|w| w.add_DOMContentLoaded(&handler, &mut token))
                .map_err(|_| fail("page events"))?;

            // O IPC do Tauri por postMessage fica sem canal nesta página.
            let settings = webview.Settings().map_err(|_| fail("settings"))?;
            settings.SetIsWebMessageEnabled(false).map_err(|_| fail("settings"))?;

            // Protocolo externo de qualquer frame: cancelado sempre.
            let webview18: ICoreWebView2_18 = webview.cast().map_err(|_| fail("external links"))?;
            let protocol_app = app.clone();
            let handler = LaunchingExternalUriSchemeEventHandler::create(Box::new(move |_sender, args| {
                if let Some(args) = args {
                    let _ = args.SetCancel(true);
                    let mut uri = PWSTR::null();
                    if args.Uri(&mut uri).is_ok() {
                        let raw = webview2_com::take_pwstr(uri);
                        handle_protocol(&protocol_app, user_id, &raw);
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            webview18
                .add_LaunchingExternalUriScheme(&handler, &mut token)
                .map_err(|_| fail("external links"))?;

            // Sair / trocar a senha por aqui: 403.
            for filter in SESSION_FILTERS {
                webview
                    .AddWebResourceRequestedFilter(&HSTRING::from(*filter), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)
                    .map_err(|_| fail("session"))?;
            }
            // Zoom pelo teclado/roda dentro do site: fora da faixa volta para
            // a borda (o próprio ajuste dispara o evento de novo, já dentro);
            // dentro, a tela fica sabendo para mostrar e lembrar.
            let zoom_app = app.clone();
            let handler = ZoomFactorChangedEventHandler::create(Box::new(move |sender, _args| {
                let Some(controller) = sender else {
                    return Ok(());
                };
                let mut factor = 1.0f64;
                controller.ZoomFactor(&mut factor)?;
                let clamped = clamp_zoom(factor);
                if (clamped - factor).abs() > 0.004 {
                    controller.SetZoomFactor(clamped)?;
                    return Ok(());
                }
                state().zoom = Some(clamped);
                notify(&zoom_app, Notice::Zoom { user_id, factor: clamped });
                Ok(())
            }));
            let mut token = 0i64;
            controller
                .add_ZoomFactorChanged(&handler, &mut token)
                .map_err(|_| fail("zoom"))?;

            let request_app = app;
            let handler = WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                if let Some(what) = blocked_request(&uri) {
                    let response = environment.CreateWebResourceResponse(
                        None::<&windows::Win32::System::Com::IStream>,
                        403,
                        &HSTRING::from("Forbidden"),
                        &HSTRING::from("Content-Type: text/plain"),
                    )?;
                    args.SetResponse(&response)?;
                    notify(&request_app, Notice::Blocked { user_id, what });
                }
                Ok(())
            }));
            let mut token = 0i64;
            webview
                .add_WebResourceRequested(&handler, &mut token)
                .map_err(|_| fail("session"))?;
            Ok(webview)
        }
    }

    #[cfg(test)]
    mod roblox_web_tests {
        use super::*;

        fn url(raw: &str) -> Url {
            Url::parse(raw).unwrap()
        }

        fn launcher(query: &str) -> String {
            let place_launcher = format!("https://assetgame.roblox.com/game/PlaceLauncher.ashx?{query}");
            format!(
                "roblox-player:1+launchmode:play+gameinfo:SECRET_TICKET+launchtime:1700000000000+placelauncherurl:{}+browsertrackerid:123+robloxLocale:en_us+gameLocale:en_us+channel:+LaunchExp:InApp",
                urlencoding::encode(&place_launcher)
            )
        }

        fn target(place_id: i64, job_id: &str) -> LaunchTarget {
            LaunchTarget {
                place_id,
                job_id: job_id.to_string(),
                ..LaunchTarget::default()
            }
        }

        // ── Cerca de navegação ──

        #[test]
        fn roblox_pages_load_inside() {
            for raw in [
                "https://www.roblox.com/home",
                "https://roblox.com/games/606849621/Jailbreak",
                "https://create.roblox.com/dashboard",
                "https://en.help.roblox.com/hc/en-us",
                "https://tr.rbxcdn.com/abc/150/150/Image/Png",
                "https://ro.blox.com/Ebh5?af_dp=roblox%3A%2F%2F",
                "http://www.roblox.com/",
                "https://WWW.ROBLOX.COM/home",
                "https://www.roblox.com./home",
                "about:blank",
            ] {
                assert_eq!(classify(&url(raw)), Nav::Load, "{raw}");
            }
        }

        #[test]
        fn look_alike_hosts_and_other_sites_go_to_the_browser() {
            for raw in [
                "https://evilroblox.com/home",
                "https://roblox.com.evil.example/home",
                "https://www.roblox.co/home",
                "https://roblox.com@evil.example/",
                "https://x.blox.com/",
                "https://www.youtube.com/watch?v=1",
                "https://192.168.0.1/",
                "http://localhost:1420/",
                "http://tauri.localhost/index.html",
            ] {
                assert_eq!(classify(&url(raw)), Nav::External, "{raw}");
            }
        }

        #[test]
        fn roblox_protocols_become_launches() {
            for raw in [
                "roblox-player:1+launchmode:play",
                "ROBLOX-PLAYER:1+launchmode:play",
                "roblox://experiences/start?placeId=1",
                "robloxmobile://placeId=1",
                "roblox-studio:1+launchmode:edit",
            ] {
                assert_eq!(classify(&url(raw)), Nav::Launch, "{raw}");
            }
        }

        #[test]
        fn other_schemes_never_reach_the_os() {
            for raw in [
                "file:///C:/Windows/System32/calc.exe",
                "javascript:alert(1)",
                "mailto:someone@example.com",
                "ms-settings:privacy",
                "data:text/html,hi",
                "about:srcdoc",
                "steam://run/1",
            ] {
                assert_eq!(classify(&url(raw)), Nav::Block, "{raw}");
            }
        }

        // ── roblox-player: ──

        #[test]
        fn play_button_with_a_place_launches_that_place() {
            let raw = launcher("request=RequestGame&browserTrackerId=1&placeId=606849621&isPlayTogetherGame=false");
            assert_eq!(parse_protocol(&raw), Protocol::Launch(target(606849621, "")));
        }

        #[test]
        fn joining_a_server_keeps_its_job_id() {
            let raw = launcher(
                "request=RequestGameJob&browserTrackerId=1&placeId=920587237&gameId=0f3b8a1c-5d2e-4f6a-9b7c-1d2e3f4a5b6c&isPlayTogetherGame=false",
            );
            assert_eq!(
                parse_protocol(&raw),
                Protocol::Launch(target(920587237, "0f3b8a1c-5d2e-4f6a-9b7c-1d2e3f4a5b6c"))
            );
        }

        #[test]
        fn private_servers_prefer_the_access_code() {
            let raw = launcher(
                "request=RequestPrivateGame&placeId=1818&accessCode=11111111-2222-3333-4444-555555555555&linkCode=987654321",
            );
            assert_eq!(
                parse_protocol(&raw),
                Protocol::Launch(LaunchTarget {
                    place_id: 1818,
                    private_code: "11111111-2222-3333-4444-555555555555".into(),
                    ..LaunchTarget::default()
                })
            );
            let raw = launcher("request=RequestPrivateGame&placeId=1818&linkCode=987654321");
            assert_eq!(
                parse_protocol(&raw),
                Protocol::Launch(LaunchTarget {
                    place_id: 1818,
                    private_code: "987654321".into(),
                    ..LaunchTarget::default()
                })
            );
        }

        #[test]
        fn joining_a_friend_follows_the_user() {
            let raw = launcher("request=RequestFollowUser&userId=156");
            assert_eq!(
                parse_protocol(&raw),
                Protocol::Launch(LaunchTarget {
                    follow_user_id: Some(156),
                    ..LaunchTarget::default()
                })
            );
        }

        #[test]
        fn launch_data_rides_along() {
            let raw = launcher("request=RequestGame&placeId=1&launchData=%7B%22a%22%3A1%7D");
            assert_eq!(
                parse_protocol(&raw),
                Protocol::Launch(LaunchTarget {
                    place_id: 1,
                    launch_data: "{\"a\":1}".into(),
                    ..LaunchTarget::default()
                })
            );
        }

        #[test]
        fn the_auth_ticket_never_reaches_the_target() {
            let raw = launcher("request=RequestGame&placeId=1");
            let Protocol::Launch(t) = parse_protocol(&raw) else {
                panic!("expected a launch");
            };
            let shown = serde_json::to_string(&t).unwrap();
            assert!(!shown.contains("SECRET_TICKET"));
        }

        #[test]
        fn player_links_that_cannot_be_read_are_refused_not_passed_on() {
            // Sem place.
            assert_eq!(
                parse_protocol(&launcher("request=RequestGame")),
                Protocol::Refused(Refusal::Unreadable)
            );
            // Job ID que mudaria o pedido.
            assert_eq!(
                parse_protocol(&launcher("request=RequestGameJob&placeId=1&gameId=abc%26placeId%3D2")),
                Protocol::Refused(Refusal::Unreadable)
            );
            // Servidor privado sem código.
            assert_eq!(
                parse_protocol(&launcher("request=RequestPrivateGame&placeId=1")),
                Protocol::Refused(Refusal::Unreadable)
            );
            // "Seguir" sem pessoa.
            assert_eq!(
                parse_protocol(&launcher("request=RequestFollowUser&userId=abc")),
                Protocol::Refused(Refusal::Unreadable)
            );
            assert_eq!(parse_protocol("roblox-player"), Protocol::Refused(Refusal::Unreadable));
            assert_eq!(
                parse_protocol("roblox-player:1+launchmode:play+placelauncherurl:%%%"),
                Protocol::Refused(Refusal::Unreadable)
            );
        }

        #[test]
        fn opening_the_app_without_a_game_or_studio_is_refused() {
            assert_eq!(parse_protocol("roblox-player:1+launchmode:app"), Protocol::Refused(Refusal::NoGame));
            assert_eq!(parse_protocol("roblox-player:1+launchmode:play"), Protocol::Refused(Refusal::NoGame));
            assert_eq!(parse_protocol("roblox-player:1+launchmode:edit"), Protocol::Refused(Refusal::Studio));
            assert_eq!(
                parse_protocol("roblox-studio:1+launchmode:edit+task:EditPlace"),
                Protocol::Refused(Refusal::Studio)
            );
            assert_eq!(parse_protocol("roblox-studio-auth:x"), Protocol::Refused(Refusal::Studio));
        }

        // ── roblox:// ──

        #[test]
        fn deep_links_become_targets() {
            assert_eq!(
                parse_protocol("roblox://experiences/start?placeId=606849621"),
                Protocol::Launch(target(606849621, ""))
            );
            assert_eq!(
                parse_protocol("roblox://experiences/start?placeId=1&gameInstanceId=abc-123"),
                Protocol::Launch(target(1, "abc-123"))
            );
            assert_eq!(
                parse_protocol("roblox://experiences/start?placeId=1&linkCode=55"),
                Protocol::Launch(LaunchTarget {
                    place_id: 1,
                    private_code: "55".into(),
                    ..LaunchTarget::default()
                })
            );
            assert_eq!(
                parse_protocol("roblox://experiences/start?userId=156"),
                Protocol::Launch(LaunchTarget {
                    follow_user_id: Some(156),
                    ..LaunchTarget::default()
                })
            );
        }

        #[test]
        fn share_links_are_resolved_and_app_only_links_refused() {
            let share = "roblox://navigation/share_links?code=abcdefghijklmnopqrstuvwxyz12&type=ExperienceInvite";
            assert_eq!(parse_protocol(share), Protocol::ShareLink(share.to_string()));
            assert_eq!(parse_protocol("roblox://navigation/home"), Protocol::Refused(Refusal::NoGame));
            assert_eq!(parse_protocol("roblox://"), Protocol::Refused(Refusal::NoGame));
        }

        #[test]
        fn resolved_share_links_follow_the_join_link_rules() {
            let mut joined = api::roblox::JoinTarget {
                kind: "private".into(),
                place_id: 9,
                job_id: "job".into(),
                access_code: "access".into(),
                link_code: "link".into(),
                ..Default::default()
            };
            assert_eq!(target_from_join(&joined).private_code, "link");
            assert_eq!(target_from_join(&joined).job_id, "");
            joined.kind = "invite".into();
            assert_eq!(target_from_join(&joined).job_id, "job");
            assert_eq!(target_from_join(&joined).private_code, "");
            joined.kind = "place".into();
            assert_eq!(target_from_join(&joined).job_id, "");
        }

        // ── Sessão guardada ──

        #[test]
        fn logout_and_password_change_are_blocked() {
            for (uri, what) in [
                ("https://auth.roblox.com/v2/logout", "logout"),
                ("https://auth.roblox.com/v1/logout", "logout"),
                ("https://auth.roblox.com/v1/logoutfromallsessionsandreauthenticate", "logout"),
                ("https://www.roblox.com/authentication/signoutfromallsessionsandreauthenticate", "logout"),
                ("https://auth.roblox.com/v2/user/passwords/change", "password"),
            ] {
                assert_eq!(blocked_request(uri), Some(what), "{uri}");
            }
            for uri in [
                "https://auth.roblox.com/v2/login",
                "https://auth.roblox.com/v1/authentication-ticket",
                "https://www.roblox.com/home",
                "https://evil.example/v2/logout",
                "not a url",
            ] {
                assert_eq!(blocked_request(uri), None, "{uri}");
            }
        }

        #[test]
        fn the_session_filters_cover_every_blocked_request() {
            let covered = |uri: &str| {
                SESSION_FILTERS
                    .iter()
                    .any(|f| uri.starts_with(f.trim_end_matches('*')))
            };
            for uri in [
                "https://auth.roblox.com/v2/logout",
                "https://auth.roblox.com/v2/user/passwords/change",
                "https://www.roblox.com/authentication/signoutfromallsessionsandreauthenticate",
            ] {
                assert!(blocked_request(uri).is_some());
                assert!(covered(uri), "{uri}");
            }
        }

        #[test]
        fn the_cookie_is_the_account_session_for_every_roblox_host() {
            assert_eq!(COOKIE_NAME, ".ROBLOSECURITY");
            // Com o ponto: www., auth., apis. recebem o cookie.
            assert_eq!(COOKIE_DOMAIN, ".roblox.com");
            assert_eq!(COOKIE_PATH, "/");
            let token = session_token(".ROBLOSECURITY=_|WARNING:-token-value; Path=/").unwrap();
            assert!(token == "_|WARNING:-token-value");
            assert!(session_token("bare-token").unwrap() == "bare-token");
        }

        #[test]
        fn the_cookie_is_planted_with_the_dot_secure_http_only_and_without_expiry() {
            let src = include_str!("roblox_web.rs");
            // Só o código de produção (os testes citam as mesmas palavras).
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            let native = &production[production.find("mod native {").expect("native module")..];
            for needle in [
                "&HSTRING::from(COOKIE_DOMAIN)",
                "SetIsSecure(true)",
                "SetIsHttpOnly(true)",
                "COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE",
                "AddOrUpdateCookie",
            ] {
                assert!(native.contains(needle), "{needle}");
            }
            // Cookie com validade iria para o disco.
            assert!(!native.contains("SetExpires"));
            // O `set_cookie` do Tauri tira o ponto do domínio: não pode voltar.
            assert!(!production.contains(".set_cookie("));
        }

        #[test]
        fn an_account_without_a_session_is_refused_without_echoing_input() {
            assert_eq!(session_token("   ").unwrap_err(), NO_SESSION);
            assert_eq!(session_token(".ROBLOSECURITY=\"\"").unwrap_err(), NO_SESSION);
        }

        #[test]
        fn the_site_folder_is_shared_but_never_the_app_folder() {
            let base = Path::new("C:/data/app");
            let dir = data_dir(base);
            assert_ne!(dir, base);
            assert!(dir.starts_with(base.join("RobloxWeb")));
        }

        /// A pasta é uma só para todas as contas; o que as separa é a sessão
        /// InPrivate **apagada antes** de o cookie da conta entrar. Trava de
        /// código: se alguém tirar o InPrivate, o apagar, ou plantar o cookie
        /// antes de apagar, isto falha.
        #[test]
        fn every_session_is_in_private_and_wiped_before_the_cookie() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            let build = &production[production.find("fn build_window(").unwrap()..production.find("fn ensure_keeper(").unwrap()];
            assert!(build.contains(".incognito(true)"), "the account webview must be InPrivate");
            let install = &production[production.find("pub(super) unsafe fn install(").unwrap()..];
            let wipe = install.find(".ClearBrowsingDataAll(").expect("the InPrivate profile is wiped");
            let plant = install.find("plant_and_go(&webview").expect("the cookie is planted");
            let handler = install.find("ClearBrowsingDataCompletedHandler::create").unwrap();
            // O plantar mora dentro do retorno do apagar (só roda depois dele).
            assert!(handler < plant && plant < wipe, "plant only inside the wipe's completion");
            // O vigia nunca é InPrivate (manteria a sessão InPrivate viva entre
            // contas) nem carrega página.
            let keeper = &production[production.find("fn ensure_keeper(").unwrap()..production.find("fn destroy_keeper(").unwrap()];
            assert!(!keeper.contains("incognito"));
            assert!(keeper.contains(".on_navigation(keeper_allows)"));
        }

        #[test]
        fn the_keeper_never_loads_a_page() {
            assert!(keeper_allows(&url("about:blank")));
            for other in ["https://www.roblox.com/home", "https://example.com/", "about:srcdoc", "file:///C:/x"] {
                assert!(!keeper_allows(&url(other)), "{other}");
            }
        }

        #[test]
        fn ready_notices_carry_the_open_times() {
            let ready = serde_json::to_value(Notice::Ready {
                user_id: 3,
                times: OpenTimes {
                    warm: true,
                    keeper_ms: 0,
                    build_ms: 120,
                    prepare_ms: 40,
                    first_content_ms: 900,
                    preloaded: true,
                    tab_wait_ms: 0,
                },
            })
            .unwrap();
            assert_eq!(ready["kind"], "ready");
            assert_eq!(ready["times"]["warm"], true);
            assert_eq!(ready["times"]["firstContentMs"], 900);
            assert_eq!(ready["times"]["preloaded"], true);
            assert_eq!(ready["times"]["tabWaitMs"], 0);
        }

        /// A aba que monta sobre um site pré-carregado não ouviu o `ready`:
        /// o abrir devolve se já está pronto, o endereço e os tempos.
        #[test]
        fn the_open_answer_tells_a_late_tab_what_it_missed() {
            let opened = serde_json::to_value(OpenState {
                ready: true,
                address: "www.roblox.com/home".into(),
                times: Some(OpenTimes { preloaded: true, first_content_ms: 700, ..OpenTimes::default() }),
            })
            .unwrap();
            assert_eq!(opened["ready"], true);
            assert_eq!(opened["address"], "www.roblox.com/home");
            assert_eq!(opened["times"]["preloaded"], true);
            let loading = serde_json::to_value(OpenState::default()).unwrap();
            assert_eq!(loading, serde_json::json!({ "ready": false, "address": "", "times": null }));
        }

        #[test]
        fn preloading_is_on_unless_the_setting_says_false() {
            assert!(preload_enabled(None));
            assert!(preload_enabled(Some("true")));
            assert!(preload_enabled(Some("")));
            assert!(!preload_enabled(Some("false")));
            assert!(!preload_enabled(Some(" FALSE ")));
            assert_eq!(SETTINGS_SECTION, "Webview");
            assert_eq!(PRELOAD_KEY, "Preload");
        }

        #[test]
        fn preloading_loads_the_first_account_hidden_and_never_takes_over_the_open_tab() {
            // Choose Game abriu: nada aberto ainda → cria.
            assert_eq!(
                preload_step(false, true, None, false, 1),
                PreloadStep::Session(Plan::Create { close_previous: false })
            );
            // Mesma conta já carregada → nada a fazer.
            assert_eq!(preload_step(false, true, Some(1), true, 1), PreloadStep::Session(Plan::Reuse));
            // A primeira conta mudou → troca a escondida.
            assert_eq!(
                preload_step(false, true, Some(1), true, 2),
                PreloadStep::Session(Plan::Create { close_previous: true })
            );
            // A aba está aberta: ela é a dona (o abrir dela já troca de conta).
            assert_eq!(preload_step(true, true, Some(1), true, 2), PreloadStep::TabOwnsIt);
            assert_eq!(preload_step(true, false, None, false, 2), PreloadStep::TabOwnsIt);
            // Desligado: só o vigia, como antes; a escondida que sobrou fecha.
            assert_eq!(preload_step(false, false, None, false, 1), PreloadStep::KeeperOnly { close_hidden: false });
            assert_eq!(preload_step(false, false, Some(1), true, 1), PreloadStep::KeeperOnly { close_hidden: true });
            // Sem conta selecionada: idem.
            assert_eq!(preload_step(false, true, Some(1), true, 0), PreloadStep::KeeperOnly { close_hidden: true });
        }

        #[test]
        fn leaving_the_tab_parks_the_site_only_while_preloading_is_on() {
            assert_eq!(leave_step(true), LeaveStep::Park);
            assert_eq!(leave_step(false), LeaveStep::Close);
        }

        #[test]
        fn the_site_explains_the_online_presence_while_open_and_for_three_minutes_after() {
            let start = Instant::now();
            let mut marks = HashMap::new();
            assert!(site_explained(&mut marks, start).is_empty());
            mark_site(&mut marks, 7, true, start);
            // Aberto há uma hora: continua explicando.
            assert_eq!(site_explained(&mut marks, start + Duration::from_secs(3600)), vec![7]);
            // Fechou: mais 3 minutos.
            let closed = start + Duration::from_secs(3600);
            mark_site(&mut marks, 7, false, closed);
            mark_site(&mut marks, 9, false, closed - Duration::from_secs(100));
            assert_eq!(site_explained(&mut marks, closed + Duration::from_secs(60)), vec![7, 9]);
            assert_eq!(site_explained(&mut marks, closed + Duration::from_secs(100)), vec![7]);
            assert!(site_explained(&mut marks, closed + SITE_PRESENCE_WINDOW).is_empty());
            // O que venceu foi esquecido.
            assert!(marks.is_empty());
        }

        /// Toda sessão criada marca a conta como aberta, e todo fechar como
        /// fechada agora (é o que o aviso de "conta online" consulta).
        #[test]
        fn opening_and_closing_a_session_mark_the_site_presence() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            let create = &production[production.find("async fn create_session(").unwrap()..production.find("fn open_state(").unwrap()];
            assert!(create.contains("mark_site(&mut s.site_marks, user_id, true"));
            let take = &production[production.find("fn take_session(").unwrap()..production.find("async fn adopt_rotation(").unwrap()];
            assert!(take.contains("mark_site(&mut s.site_marks, session.user_id, false"));
        }

        /// A aba de antes não mexe na de agora: o mover e o sair levam o
        /// número da montagem.
        #[test]
        fn moving_and_leaving_belong_to_one_mount_of_the_tab() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            for command in ["pub fn roblox_web_set_bounds(", "pub async fn roblox_web_leave("] {
                let body = &production[production.find(command).expect(command)..];
                let body = &body[..body.find("
    }
").unwrap()];
                assert!(body.contains("tab: u64"), "{command}");
                assert!(body.contains("if s.tab != Some(tab)"), "{command}");
            }
        }

        #[test]
        fn switching_accounts_recreates_the_webview() {
            assert_eq!(plan(None, false, 1), Plan::Create { close_previous: false });
            assert_eq!(plan(Some(1), true, 1), Plan::Reuse);
            assert_eq!(plan(Some(1), true, 2), Plan::Create { close_previous: true });
            // Mesma conta, mas o webview sumiu (a janela principal recarregou).
            assert_eq!(plan(Some(1), false, 1), Plan::Create { close_previous: true });
        }

        #[test]
        fn a_rotated_cookie_is_only_a_candidate_when_it_changed() {
            let stored = format!(".ROBLOSECURITY={}", "a".repeat(80));
            assert_eq!(rotated_cookie(&stored, None), None);
            assert_eq!(rotated_cookie(&stored, Some(&"a".repeat(80))), None);
            assert_eq!(rotated_cookie(&stored, Some("short")), None);
            assert_eq!(rotated_cookie(&stored, Some(&"b".repeat(80))), Some("b".repeat(80)));
        }

        #[test]
        fn a_cookie_from_another_account_is_never_adopted() {
            assert!(may_adopt(7, Some(7)));
            assert!(!may_adopt(7, Some(8)));
            assert!(!may_adopt(7, None));
        }

        #[test]
        fn throttle_lets_one_through_per_gap() {
            let start = Instant::now();
            let mut last = None;
            assert!(throttle(&mut last, start, Duration::from_secs(2)));
            assert!(!throttle(&mut last, start + Duration::from_millis(500), Duration::from_secs(2)));
            assert!(throttle(&mut last, start + Duration::from_secs(3), Duration::from_secs(2)));
        }

        #[test]
        fn the_address_bar_shows_host_and_path_without_the_query() {
            assert_eq!(address_of(&url("https://www.roblox.com/")), "www.roblox.com");
            assert_eq!(
                address_of(&url("https://www.roblox.com/games/1/X?privateServerLinkCode=secret")),
                "www.roblox.com/games/1/X"
            );
        }

        #[test]
        fn notices_reach_the_screen_in_camel_case() {
            let launch = serde_json::to_value(Notice::Launch {
                user_id: 1,
                target: LaunchTarget {
                    place_id: 2,
                    follow_user_id: Some(3),
                    ..LaunchTarget::default()
                },
            })
            .unwrap();
            assert_eq!(launch["kind"], "launch");
            assert_eq!(launch["userId"], 1);
            assert_eq!(launch["target"]["placeId"], 2);
            assert_eq!(launch["target"]["followUserId"], 3);
            assert_eq!(launch["target"]["privateCode"], "");
            let refused = serde_json::to_value(Notice::Refused {
                user_id: 1,
                reason: Refusal::NoGame,
            })
            .unwrap();
            assert_eq!(refused["kind"], "refused");
            assert_eq!(refused["reason"], "noGame");
        }

        #[test]
        fn typed_roblox_addresses_load_in_the_tab_over_https() {
            for (typed, expected) in [
                ("https://usermoderation.roblox.com/v1/not-approved", "https://usermoderation.roblox.com/v1/not-approved"),
                ("usermoderation.roblox.com/v1/not-approved", "https://usermoderation.roblox.com/v1/not-approved"),
                ("  www.roblox.com/games/1/x?a=b ", "https://www.roblox.com/games/1/x?a=b"),
                ("http://www.roblox.com/home", "https://www.roblox.com/home"),
                ("roblox.com", "https://roblox.com/"),
                ("https://tr.rbxcdn.com/x.png", "https://tr.rbxcdn.com/x.png"),
            ] {
                assert_eq!(address_target(typed), AddressGo::Load(url(expected)), "{typed}");
            }
        }

        #[test]
        fn typed_addresses_of_other_sites_go_to_the_browser() {
            for typed in ["https://example.com/a", "example.com", "evilroblox.com", "roblox.com.evil.example/x"] {
                assert!(matches!(address_target(typed), AddressGo::External(_)), "{typed}");
            }
        }

        #[test]
        fn typed_addresses_that_are_not_web_pages_are_refused() {
            for typed in [
                "",
                "   ",
                "javascript:alert(1)",
                "file:///C:/Windows/win.ini",
                "roblox-player:1+launchmode:play",
                "roblox://placeId=1",
                "ms-settings:privacy",
                "https://roblox.com@evil.example/",
                "https://user:pass@www.roblox.com/",
                "https://www.roblox.com/\nX-Header: 1",
                "data:text/html,<script>1</script>",
            ] {
                assert_eq!(address_target(typed), AddressGo::Refused, "{typed:?}");
            }
            assert_eq!(address_target(&format!("roblox.com/{}", "a".repeat(3000))), AddressGo::Refused);
            assert_eq!(address_target("www.roblox.com/\u{7}"), AddressGo::Refused);
        }

        #[test]
        fn the_site_is_dark_unless_the_setting_says_false() {
            assert!(dark_mode_enabled(None));
            assert!(dark_mode_enabled(Some("true")));
            assert!(dark_mode_enabled(Some("")));
            assert!(!dark_mode_enabled(Some("false")));
            assert!(!dark_mode_enabled(Some(" False ")));
            assert_eq!(DARK_MODE_KEY, "DarkMode");
        }

        #[test]
        fn the_theme_script_writes_the_mode_of_the_signed_in_account() {
            let dark = theme_script(4242, true, false);
            assert!(dark.contains("var USER = 4242;"));
            assert!(dark.contains("var DEFAULT_DARK = true;"));
            assert!(dark.contains("var LIVE = false;"));
            assert!(!dark.contains("__USER_ID__") && !dark.contains("__DARK__") && !dark.contains("__LIVE__"));
            // A chave e o formato que o Theme.js do site lê.
            assert!(dark.contains("localStorage.setItem(\"theme\", JSON.stringify({ version: 0, data: data }))"));
            assert!(dark.contains("data.push([USER, dark ? 1 : 0])"));
            // Só nas páginas do Roblox.
            assert!(dark.contains("(^|\\.)roblox\\.com$"));
            let light_live = theme_script(7, false, true);
            assert!(light_live.contains("var DEFAULT_DARK = false;"));
            assert!(light_live.contains("var LIVE = true;"));
            assert!(light_live.contains("\"color-mode\""));
            assert!(light_live.contains("location.reload()"));
        }

        /// O modo vai no script de inicialização de todo webview de conta (antes
        /// dos scripts da página), e nada mais fala com o tema da conta no
        /// Roblox: o site novo não usa mais (medido em 13/11/2026).
        #[test]
        fn the_mode_is_local_and_never_written_to_the_roblox_account() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            let build = &production[production.find("fn build_window(").unwrap()..production.find("fn ensure_keeper(").unwrap()];
            assert!(build.contains("theme_script(user_id, dark_mode_setting(app), false)"));
            assert!(build.contains(".initialization_script(theme)"));
            assert!(!production.contains(concat!("/v1/themes/User/", "{user_id}")));
            assert!(!production.contains(concat!("host(\"account", "settings\")")));
            let set = &production[production.find("pub fn roblox_web_set_theme(").unwrap()..];
            let set = &set[..set.find("\n    }\n").unwrap()];
            assert!(!set.contains(".await"), "the toggle is instant: no network");
            assert!(set.contains("theme_script(user_id, dark, true)"));
        }

        /// O `prefers-color-scheme` da aba segue o modo escolhido, claro
        /// inclusive (o `:root` do CSS do site segue essa preferência): ao
        /// abrir e no clique, com o mesmo valor que vai para o script.
        #[test]
        fn the_webview_color_scheme_follows_the_chosen_mode_both_ways() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            let set = &production[production.find("pub fn roblox_web_set_theme(").unwrap()..];
            let set = &set[..set.find("\n    }\n").unwrap()];
            assert!(set.contains("native::set_color_scheme(&platform.controller(), dark)"));
            let install = &production[production.find("pub(super) unsafe fn install(").unwrap()..];
            assert!(install.contains("set_color_scheme(&controller, dark_mode_setting(&app))"));
            let scheme = &production[production.find("pub(super) unsafe fn set_color_scheme(").unwrap()..];
            let scheme = &scheme[..scheme.find("\n        }\n").unwrap()];
            assert!(scheme.contains("COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK"));
            assert!(scheme.contains("COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT"));
        }

        #[test]
        fn zoom_stays_between_half_and_double() {
            assert_eq!(clamp_zoom(1.0), 1.0);
            assert_eq!(clamp_zoom(0.25), ZOOM_MIN);
            assert_eq!(clamp_zoom(5.0), ZOOM_MAX);
            assert_eq!(clamp_zoom(1.104), 1.1);
            for junk in [f64::NAN, f64::INFINITY, 0.0, -1.0] {
                assert_eq!(clamp_zoom(junk), 1.0, "{junk}");
            }
        }

        #[test]
        fn zoom_notices_reach_the_screen_in_camel_case() {
            let zoom = serde_json::to_value(Notice::Zoom { user_id: 7, factor: 1.25 }).unwrap();
            assert_eq!(zoom, serde_json::json!({ "kind": "zoom", "userId": 7, "factor": 1.25 }));
        }

        /// Ctrl+roda dentro do site só funciona com as teclas de zoom ligadas
        /// (o wry desliga por padrão), e o limite vem do `ZoomFactorChanged`.
        #[test]
        fn the_site_window_takes_zoom_keys_and_clamps_them() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            assert!(production.contains(".zoom_hotkeys_enabled(true)"));
            assert!(production.contains("add_ZoomFactorChanged"));
        }

        #[test]
        fn tiny_or_collapsed_bounds_keep_the_webview_hidden() {
            assert!(Bounds { x: 0, y: 0, width: 10, height: 10 }.is_usable());
            assert!(!Bounds { x: 0, y: 0, width: 0, height: 10 }.is_usable());
            assert!(!Bounds { x: 5, y: 5, width: 300, height: 1 }.is_usable());
        }

        /// Grátis desde 03/12/2026 (dono): a aba roda nas duas builds e nenhum
        /// comando pergunta à licença.
        #[test]
        fn no_command_asks_the_licence() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find("#[cfg(test)]").unwrap_or(src.len())];
            for word in [concat!("require", "_pro"), concat!("is_pro", "_active"), concat!("ProFeature", "::")] {
                assert!(!production.contains(word), "roblox_web.rs must not ask the licence: {word}");
            }
        }

        /// 13/11/2026, no exe: o `roblox_web_prewarm` era comando síncrono e
        /// criava o webview vigia. No Windows, comando síncrono roda na thread
        /// principal, e criar janela lá trava o IPC inteiro: depois de abrir a
        /// Choose Game nenhum `invoke` voltava (Games no esqueleto, Servers e
        /// Webview em branco). Comando que cria janela tem que ser `async`.
        #[test]
        fn commands_that_create_a_window_are_async() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find("#[cfg(test)]").unwrap_or(src.len())];
            let mut checked = 0;
            for (at, _) in production.match_indices("#[tauri::command]") {
                let rest = &production[at..];
                let sig_end = rest.find('{').expect("command body");
                let sig = &rest[..sig_end];
                let body_end = rest[sig_end..].find("\n    }\n").map(|i| sig_end + i).unwrap_or(rest.len());
                let body = &rest[sig_end..body_end];
                if body.contains("ensure_keeper(") || body.contains("build_window(") || body.contains("create_session(") {
                    checked += 1;
                    assert!(
                        sig.contains("pub async fn"),
                        "a command that creates a window must be async (sync ones run on the main thread): {sig:?}"
                    );
                }
            }
            assert!(checked >= 3, "expected open, preload and prewarm to be checked, got {checked}");
        }

        /// Relato do dono (02/12/2026): três contas antigas abriam o site na
        /// tela de login do Roblox com a barra dizendo "Signed in as". O cookie
        /// entrava certo; o Roblox respondia 401 a ele (sessão morta). Só o 401
        /// conta como morta: moderação, 429 e rede não mexem na conta.
        #[test]
        fn only_a_401_means_the_site_session_is_dead() {
            use api::roblox::SessionCheck;
            assert!(site_session_is_dead(&Ok(SessionCheck::Invalid)));
            for alive_or_unknown in [
                Ok(SessionCheck::Valid(1)),
                Ok(SessionCheck::Moderated),
                Ok(SessionCheck::RateLimited),
                Ok(SessionCheck::Unknown("network".to_string())),
                Err("no cookie".to_string()),
            ] {
                assert!(!site_session_is_dead(&alive_or_unknown), "{alive_or_unknown:?}");
            }
        }

        /// Toda sessão nova do site confere o cookie guardado **sem refresh**
        /// (o refresh derruba as sessões abertas da conta), e a morta vira o
        /// mesmo `Valid=false` do launch, fecha o site e avisa a aba.
        #[test]
        fn every_new_site_session_checks_the_saved_session_without_refresh() {
            let src = include_str!("roblox_web.rs");
            let production = &src[..src.find(concat!("mod roblox_web", "_tests {")).expect("tests module")];
            let create = &production[production.find("async fn create_session(").unwrap()..production.find("fn open_state(").unwrap()];
            assert!(create.contains("check_site_session("), "create_session must check the session");
            let check = &production[production.find("async fn check_site_session(").expect("check_site_session")..];
            let check = &check[..check.find("\n    }\n").unwrap()];
            assert!(check.contains("read_without_refresh("));
            assert!(check.contains("check_session("));
            assert!(!check.contains("run_with_session_retry") && !check.contains("refresh_account_session"));
            assert!(check.contains("set_valid(user_id, false)"));
            assert!(check.contains("\"account-session-dead\""));
            assert!(check.contains("Notice::SessionExpired"));
        }

        #[test]
        fn the_expired_notice_reaches_the_tab_as_session_expired() {
            let json = serde_json::to_value(Notice::SessionExpired { user_id: 7 }).unwrap();
            assert_eq!(json, serde_json::json!({ "kind": "sessionExpired", "userId": 7 }));
        }
    }
}

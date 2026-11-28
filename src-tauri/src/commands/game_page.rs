// Página do jogo da aba Servers: a cola entre a tela e
// `api::roblox::get_game_page`, com o cache e o "abrir link" conferido. Grátis
// nas duas builds desde 14/11/2026 (é desenho; foi PRO, `game_page`, de 12 a
// 14/11). Os servidores dos amigos, dentro dela, também são grátis (14/11/2026):
// leem a lista de amigos da aba Friends.
//
// - Cache por place, 10 min: voltar à aba (ou trocar de aba e voltar) não pede
//   tudo de novo. Página guardada sem os links sociais (pedida sem conta) é
//   pedida de novo quando chega uma conta.
// - O cookie vai só para os links sociais e **sem** refresh de sessão
//   (`run_with_session_retry` derrubaria as sessões abertas da conta); o
//   cookie que o Roblox girar na resposta é adotado (`adopt_rotated_cookie`).
// - `game_page_open_link` só abre um endereço que está na página guardada
//   daquele place (link social, grupo, criador, passe, o jogo): a tela não
//   consegue mandar o app abrir um endereço qualquer. Abre por
//   `ShellExecuteW` (`open_in_system_browser`, aqui), nunca por `cmd /C start`.
// - `get_server_player_faces`: os rostos dos jogadores dos cards de servidor
//   pelo `playerToken` (como o roblox.com). Guardados por token na sessão —
//   o token é do jogador naquele servidor e não muda enquanto ele fica — e no
//   máximo `MAX_FACES_PER_CALL` por pedido (a tela só pede os cards à vista).

mod game_page_cmd {
    use super::*;
    use std::collections::HashMap;
    use std::time::{Instant, Duration};
    use std::sync::{Mutex, LazyLock};

    /// Quanto tempo a página guardada vale.
    pub(crate) const TTL: Duration = Duration::from_secs(10 * 60);
    /// Teto do cache: numa sessão longa o mapa não cresce sem fim.
    const MAX_PAGES: usize = 64;

    #[derive(Clone)]
    pub(crate) struct Cached {
        pub at: Instant,
        pub page: api::roblox::GamePage,
        /// A página foi pedida com conta (os links sociais exigem login)?
        pub with_account: bool,
    }

    static PAGES: LazyLock<Mutex<HashMap<i64, Cached>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

    /// A página guardada ainda serve para este pedido?
    pub(crate) fn still_good(entry: &Cached, now: Instant, has_account: bool) -> bool {
        now.duration_since(entry.at) < TTL && (entry.with_account || !has_account)
    }

    pub(crate) fn cached(place_id: i64) -> Option<Cached> {
        PAGES.lock().ok()?.get(&place_id).cloned()
    }

    pub(crate) fn remember(place_id: i64, page: api::roblox::GamePage, with_account: bool) {
        if let Ok(mut pages) = PAGES.lock() {
            if pages.len() >= MAX_PAGES && !pages.contains_key(&place_id) {
                pages.clear();
            }
            pages.insert(place_id, Cached { at: Instant::now(), page, with_account });
        }
    }

    /// O endereço pode ser aberto a partir da página deste place?
    pub(crate) fn may_open(place_id: i64, url: &str) -> bool {
        cached(place_id).is_some_and(|entry| entry.page.allows_url(url))
    }

    pub(crate) async fn load(
        store: &AccountStore,
        place_id: i64,
        user_id: Option<i64>,
        refresh: bool,
    ) -> Result<api::roblox::GamePage, String> {
        if place_id <= 0 {
            return Err("That Place ID is not valid".into());
        }
        // Conta que sumiu da lista não impede a página: só fica sem os links.
        let account = user_id.and_then(|id| get_cookie(store, id).ok().map(|cookie| (id, cookie)));
        if !refresh {
            if let Some(entry) = cached(place_id) {
                if still_good(&entry, Instant::now(), account.is_some()) {
                    return Ok(entry.page);
                }
            }
        }
        let page = api::roblox::get_game_page(place_id, account.as_ref().map(|(_, cookie)| cookie.as_str())).await;
        if let Some((id, cookie)) = &account {
            adopt_rotated_cookie(store, *id, cookie);
        }
        let page = page?;
        remember(place_id, page.clone(), account.is_some());
        Ok(page)
    }

    #[tauri::command]
    pub async fn get_game_page(
        state: tauri::State<'_, AccountStore>,
        place_id: i64,
        user_id: Option<i64>,
        refresh: Option<bool>,
    ) -> Result<api::roblox::GamePage, String> {
        load(&state, place_id, user_id, refresh.unwrap_or(false)).await
    }

    #[tauri::command]
    pub fn game_page_open_link(place_id: i64, url: String) -> Result<(), String> {
        if !may_open(place_id, &url) {
            return Err("This link is not on the game page".into());
        }
        // Fora do thread da tela: abrir o navegador pode demorar.
        std::thread::spawn(move || drop(open_in_system_browser(&url)));
        Ok(())
    }

    /// Abre um endereço `http(s)` já conferido no navegador padrão. Sem
    /// `cmd /C start` (que leria `&` e `%` do endereço como comando).
    #[cfg(windows)]
    pub(crate) fn open_in_system_browser(url: &str) -> Result<(), String> {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
        let verb = wide("open");
        let file = wide(url);
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (result as isize) <= 32 {
            return Err("Windows could not open the browser".into());
        }
        Ok(())
    }

    #[cfg(not(windows))]
    pub(crate) fn open_in_system_browser(_url: &str) -> Result<(), String> {
        Err("Opening the browser is only available on Windows".into())
    }

    /// Teto de tokens por pedido: 30 cards à vista x 5 rostos = 150.
    pub(crate) const MAX_FACES_PER_CALL: usize = 200;
    /// Teto do cache de rostos: numa sessão longa ele não cresce sem fim.
    const MAX_FACES: usize = 5000;

    static FACES: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

    pub(crate) fn remember_faces(faces: &[api::roblox::TokenHeadshot]) {
        if let Ok(mut cache) = FACES.lock() {
            if cache.len() + faces.len() > MAX_FACES {
                cache.clear();
            }
            for face in faces {
                cache.insert(face.token.clone(), face.image_url.clone());
            }
        }
    }

    /// Os rostos já guardados e os tokens que ainda faltam (sem repetir).
    pub(crate) fn split_cached_faces(tokens: &[String]) -> (Vec<api::roblox::TokenHeadshot>, Vec<String>) {
        let cache = FACES.lock().map(|c| c.clone()).unwrap_or_default();
        let mut found = Vec::new();
        let mut missing: Vec<String> = Vec::new();
        for token in tokens.iter().map(|t| t.trim()).filter(|t| !t.is_empty()).take(MAX_FACES_PER_CALL) {
            match cache.get(token) {
                Some(url) => {
                    if !found.iter().any(|f: &api::roblox::TokenHeadshot| f.token == token) {
                        found.push(api::roblox::TokenHeadshot { token: token.to_string(), image_url: url.clone() });
                    }
                }
                None if !missing.iter().any(|m| m == token) => missing.push(token.to_string()),
                None => {}
            }
        }
        (found, missing)
    }

    #[tauri::command]
    pub async fn get_server_player_faces(tokens: Vec<String>) -> Result<Vec<api::roblox::TokenHeadshot>, String> {
        let (mut found, missing) = split_cached_faces(&tokens);
        if !missing.is_empty() {
            let fetched = api::roblox::get_token_headshots(&missing, "48x48").await?;
            remember_faces(&fetched);
            found.extend(fetched);
        }
        Ok(found)
    }

    #[cfg(test)]
    mod game_page_cmd_tests {
        use super::*;

        fn page(place_id: i64) -> api::roblox::GamePage {
            api::roblox::GamePage {
                place_id,
                url: format!("https://www.roblox.com/games/{place_id}"),
                links: vec![api::roblox::GameLink {
                    kind: "Discord".into(),
                    title: "d".into(),
                    url: "https://discord.gg/game-page".into(),
                    icon_url: None,
                }],
                ..Default::default()
            }
        }

        fn temp_store() -> AccountStore {
            crypto::init();
            let nanos = crate::unix_nanos();
            AccountStore::new(std::env::temp_dir().join(format!("ram-game-page-{nanos}.json")))
        }

        #[test]
        fn a_saved_page_is_good_for_ten_minutes() {
            let entry = Cached { at: Instant::now(), page: page(1), with_account: true };
            assert!(still_good(&entry, entry.at + Duration::from_secs(60), true));
            assert!(!still_good(&entry, entry.at + TTL, true));
        }

        /// Pedida sem conta, a página não tem os links: chegando uma conta, pede de novo.
        #[test]
        fn a_page_without_the_social_links_is_asked_again_when_an_account_shows_up() {
            let entry = Cached { at: Instant::now(), page: page(1), with_account: false };
            assert!(still_good(&entry, entry.at, false));
            assert!(!still_good(&entry, entry.at, true));
        }

        #[test]
        fn only_links_of_the_saved_page_of_that_place_can_be_opened() {
            remember(4_530_000_001, page(4_530_000_001), true);
            assert!(may_open(4_530_000_001, "https://discord.gg/game-page"));
            assert!(may_open(4_530_000_001, "https://www.roblox.com/games/4530000001"));
            assert!(!may_open(4_530_000_001, "https://evil.example/"));
            // O link de outro place não vale aqui, e place sem página não abre nada.
            assert!(!may_open(4_530_000_002, "https://discord.gg/game-page"));
        }

        /// Grátis desde 14/11/2026: sem a licença PRO, o link conferido abre e
        /// o que não está na página continua recusado.
        #[test]
        fn without_pro_a_link_of_the_page_still_opens_and_others_do_not() {
            crate::license::set_test_pro(Some(false));
            remember(4_530_000_003, page(4_530_000_003), true);
            let refused = game_page_open_link(4_530_000_003, "https://evil.example/".into());
            crate::license::set_test_pro(None);
            assert_eq!(refused, Err("This link is not on the game page".into()));
        }

        #[tokio::test]
        async fn without_pro_the_page_is_loaded() {
            crate::license::set_test_pro(Some(false));
            remember(4_530_000_004, page(4_530_000_004), false);
            let result = load(&temp_store(), 4_530_000_004, None, false).await;
            crate::license::set_test_pro(None);
            assert_eq!(result.map(|p| p.place_id), Ok(4_530_000_004));
        }

        #[tokio::test]
        async fn without_pro_the_player_faces_are_loaded() {
            crate::license::set_test_pro(Some(false));
            remember_faces(&[api::roblox::TokenHeadshot { token: "FACE-FREE-1".into(), image_url: "u2".into() }]);
            let result = get_server_player_faces(vec!["FACE-FREE-1".into()]).await;
            crate::license::set_test_pro(None);
            assert_eq!(
                result,
                Ok(vec![api::roblox::TokenHeadshot { token: "FACE-FREE-1".into(), image_url: "u2".into() }])
            );
        }

        /// Rosto já visto volta do cache, sem ir à rede de novo.
        #[tokio::test]
        async fn a_face_already_seen_answers_without_the_network() {
            crate::license::set_test_pro(Some(true));
            remember_faces(&[api::roblox::TokenHeadshot { token: "FACE-CACHED-1".into(), image_url: "u1".into() }]);
            let result = get_server_player_faces(vec!["FACE-CACHED-1".into(), "FACE-CACHED-1".into()]).await;
            crate::license::set_test_pro(None);
            assert_eq!(
                result,
                Ok(vec![api::roblox::TokenHeadshot { token: "FACE-CACHED-1".into(), image_url: "u1".into() }])
            );
        }

        #[test]
        fn a_call_asks_for_at_most_the_faces_on_screen() {
            let tokens: Vec<String> = (0..500).map(|i| format!("FACE-MANY-{i}")).collect();
            let (_, missing) = split_cached_faces(&tokens);
            assert_eq!(missing.len(), MAX_FACES_PER_CALL);
        }

        /// Com a página guardada e fresca, a tela recebe ela sem ir à rede.
        #[tokio::test]
        async fn a_fresh_saved_page_answers_without_the_network() {
            crate::license::set_test_pro(Some(true));
            remember(4_530_000_005, page(4_530_000_005), false);
            let result = load(&temp_store(), 4_530_000_005, None, false).await;
            crate::license::set_test_pro(None);
            assert_eq!(result.map(|p| p.place_id), Ok(4_530_000_005));
        }
    }
}

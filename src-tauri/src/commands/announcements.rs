// Faixa de avisos do dono (eventos, sorteios). Ver docs/features/announcements.md.
//
// O app pergunta ao servidor (`GET /v1/announcements`) quais avisos estão no ar
// e mostra o mais novo numa faixa discreta. A pergunta **não leva nada** da
// pessoa: nem conta, nem id do aparelho, nem licença, nem parâmetro de URL.
// Qualquer falha (sem internet, tempo estourado, resposta que não é 200, JSON
// ruim) vira lista vazia, sem diálogo de erro, e nunca segura a abertura do app
// nem um launch (regra nº 1): a tela chama este comando fora do caminho crítico.
//
// O que volta do servidor é conferido aqui antes de chegar à tela: texto puro,
// ids no formato, no máximo 3 avisos, e o link só vale se o host estiver na
// lista. A mesma lista confere de novo ao abrir o link.

/// Teto de avisos que chegam à tela.
const ANNOUNCEMENTS_MAX_ITEMS: usize = 3;
/// Teto de caracteres do texto, por idioma.
const ANNOUNCEMENT_TEXT_MAX_CHARS: usize = 240;
/// Teto da pergunta ao servidor (conexão + resposta).
const ANNOUNCEMENTS_REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
/// Hosts que um link de aviso pode abrir (host exato, sempre em HTTPS).
const ANNOUNCEMENT_LINK_HOSTS: [&str; 10] = [
    "multialt.net",
    "www.multialt.net",
    "multialt.com.br",
    "www.multialt.com.br",
    "discord.gg",
    "discord.com",
    "www.youtube.com",
    "youtube.com",
    "youtu.be",
    "github.com",
];
/// No `github.com` o caminho tem de ser do dono.
const ANNOUNCEMENT_GITHUB_PATH_PREFIX: &str = "/luanmacea/";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Announcement {
    pub id: String,
    /// Idioma (`en`, `pt`, `es`) → texto. Sempre tem `en`.
    pub text: std::collections::BTreeMap<String, String>,
    pub url: Option<String>,
    /// Fim do aviso, em milissegundos Unix.
    pub ends_at: Option<i64>,
}

/// `General.ShowAnnouncements`: ligado quando não está escrito `false`.
fn announcements_enabled(raw_setting: &str) -> bool {
    !raw_setting.trim().eq_ignore_ascii_case("false")
}

fn announcement_id_is_valid(id: &str) -> bool {
    match id.strip_prefix("ann_") {
        Some(rest) => {
            (1..=64).contains(&rest.len())
                && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        }
        None => false,
    }
}

/// Texto puro de um idioma: sem controle, sem `<`/`>`, 1 a 240 caracteres.
fn announcement_text_is_valid(text: &str) -> bool {
    let n = text.chars().count();
    (1..=ANNOUNCEMENT_TEXT_MAX_CHARS).contains(&n)
        && !text.chars().any(|c| c.is_control() || c == '<' || c == '>')
}

/// O link vale? Só HTTPS, sem usuário/senha/porta, host exato da lista e, no
/// GitHub, caminho do dono. Devolve o endereço normalizado.
fn announcement_link_checked(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return None;
    }
    let host = url.host_str()?;
    if !ANNOUNCEMENT_LINK_HOSTS.contains(&host) {
        return None;
    }
    if host == "github.com" && !url.path().starts_with(ANNOUNCEMENT_GITHUB_PATH_PREFIX) {
        return None;
    }
    Some(url.to_string())
}

/// Confere a resposta inteira. Item sem id válido ou sem texto em inglês cai;
/// idioma com texto ruim cai; link ruim some e o texto fica.
fn validate_announcements(raw: &serde_json::Value) -> Vec<Announcement> {
    let Some(items) = raw.get("items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        if out.len() >= ANNOUNCEMENTS_MAX_ITEMS {
            break;
        }
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else { continue };
        if !announcement_id_is_valid(id) {
            continue;
        }
        let mut text = std::collections::BTreeMap::new();
        if let Some(map) = item.get("text").and_then(|v| v.as_object()) {
            for lang in ["en", "pt", "es"] {
                if let Some(value) = map.get(lang).and_then(|v| v.as_str()) {
                    let value = value.trim();
                    if announcement_text_is_valid(value) {
                        text.insert(lang.to_string(), value.to_string());
                    }
                }
            }
        }
        if !text.contains_key("en") {
            continue;
        }
        let url = item.get("url").and_then(|v| v.as_str()).and_then(announcement_link_checked);
        let ends_at = item.get("endsAt").and_then(|v| v.as_i64());
        out.push(Announcement { id: id.to_string(), text, url, ends_at });
    }
    out
}

/// A pergunta ao servidor. Qualquer falha é lista vazia.
async fn fetch_announcements_from(base: &str) -> Vec<Announcement> {
    let client = match crate::api::http_client::builder_with(
        ANNOUNCEMENTS_REQUEST_TIMEOUT,
        ANNOUNCEMENTS_REQUEST_TIMEOUT,
    )
    .build()
    {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let address = format!("{}/v1/announcements", base.trim_end_matches('/'));
    let response = match client.get(address).send().await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("Announcements: could not reach the server ({})", e.without_url());
            return Vec::new();
        }
    };
    if response.status() != reqwest::StatusCode::OK {
        eprintln!("Announcements: the server answered {}", response.status());
        return Vec::new();
    }
    match response.json::<serde_json::Value>().await {
        Ok(json) => validate_announcements(&json),
        Err(_) => {
            eprintln!("Announcements: the answer was not valid JSON");
            Vec::new()
        }
    }
}

/// Com a opção desligada nenhuma requisição sai do PC.
async fn fetch_announcements_if_enabled(enabled: bool, base: &str) -> Vec<Announcement> {
    if !enabled {
        return Vec::new();
    }
    fetch_announcements_from(base).await
}

#[tauri::command]
async fn get_announcements(settings: tauri::State<'_, SettingsStore>) -> Result<Vec<Announcement>, String> {
    let enabled = announcements_enabled(&settings.get_string("General", "ShowAnnouncements"));
    Ok(fetch_announcements_if_enabled(enabled, crate::license::client::LICENSE_API_BASE).await)
}

/// Os avisos que o dono mandou só para a chave deste PC: chegam com a
/// renovação da licença (nenhuma pergunta nova sai do PC) e passam pelas mesmas
/// conferências dos avisos para todos. Sem chave, lista vazia.
#[tauri::command]
fn get_key_notices() -> Vec<Announcement> {
    key_notices_from(&crate::license::key_notices_raw())
}

fn key_notices_from(raw: &serde_json::Value) -> Vec<Announcement> {
    validate_announcements(&serde_json::json!({ "items": raw }))
}

/// Abre o link de um aviso. A tela manda o endereço, mas só abre o que passa
/// de novo pela lista de hosts.
#[tauri::command]
fn open_announcement_link(url: String) -> Result<(), String> {
    match announcement_link_checked(&url) {
        Some(checked) => open_url_in_browser(&checked),
        None => Err("This link is not allowed.".to_string()),
    }
}

#[cfg(test)]
mod announcements_tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn item(id: &str) -> serde_json::Value {
        json!({ "id": id, "text": { "en": "Giveaway today" }, "url": null, "endsAt": null })
    }

    #[test]
    fn key_notices_pass_the_same_checks_as_the_public_ones() {
        let raw = serde_json::json!([
            { "id": "ann_ok", "text": { "en": "Your key moved", "pt": "Sua chave" }, "url": "https://discord.gg/x", "endsAt": null },
            { "id": "ann_bad_link", "text": { "en": "Click" }, "url": "https://evil.example/login", "endsAt": null },
            { "id": "not-an-id", "text": { "en": "x" } },
            { "id": "ann_markup", "text": { "en": "<b>x</b>" } }
        ]);
        let got = key_notices_from(&raw);
        assert_eq!(got.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["ann_ok", "ann_bad_link"]);
        assert_eq!(got[0].url.as_deref(), Some("https://discord.gg/x"));
        assert_eq!(got[1].url, None, "a link off the list is dropped, the text stays");
        assert!(key_notices_from(&serde_json::Value::Null).is_empty());
        assert!(key_notices_from(&serde_json::json!({ "items": [] })).is_empty());
    }

    #[test]
    fn a_good_item_passes_with_its_languages() {
        let raw = json!({ "items": [{
            "id": "ann_abc-1_X", "text": { "en": "Hi", "pt": "Oi", "es": "Hola", "fr": "Salut" },
            "url": "https://discord.gg/NPvyWgKbfH", "endsAt": 1790000000000i64 }] });
        let out = validate_announcements(&raw);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].text.len(), 3, "only en/pt/es are kept");
        assert_eq!(out[0].url.as_deref(), Some("https://discord.gg/NPvyWgKbfH"));
        assert_eq!(out[0].ends_at, Some(1790000000000));
    }

    #[test]
    fn bad_ids_drop_the_item() {
        let long = format!("ann_{}", "a".repeat(65));
        for id in ["", "ann_", "x_abc", "ann_a b", "ann_a/b", "ann_é", long.as_str()] {
            assert!(validate_announcements(&json!({ "items": [item(id)] })).is_empty(), "{id:?}");
        }
        let ok = format!("ann_{}", "a".repeat(64));
        assert_eq!(validate_announcements(&json!({ "items": [item(&ok)] })).len(), 1);
    }

    #[test]
    fn bad_text_is_dropped_per_language_and_english_is_required() {
        let too_long = "x".repeat(241);
        for bad in ["a<b", "a>b", "tab\there", "line\nbreak", "", "   ", too_long.as_str()] {
            let raw = json!({ "items": [{ "id": "ann_1", "text": { "en": bad } }] });
            assert!(validate_announcements(&raw).is_empty(), "{bad:?}");
        }
        let raw = json!({ "items": [{ "id": "ann_1", "text": { "en": "ok", "pt": "<b>x</b>" } }] });
        let out = validate_announcements(&raw);
        assert_eq!(out[0].text.keys().collect::<Vec<_>>(), vec!["en"]);
        let only_pt = json!({ "items": [{ "id": "ann_1", "text": { "pt": "oi" } }] });
        assert!(validate_announcements(&only_pt).is_empty());
        let exactly = json!({ "items": [{ "id": "ann_1", "text": { "en": "x".repeat(240) } }] });
        assert_eq!(validate_announcements(&exactly).len(), 1);
    }

    #[test]
    fn at_most_three_items_are_kept_in_order() {
        let raw = json!({ "items": [item("ann_1"), item("ann_2"), item("ann_3"), item("ann_4")] });
        let ids: Vec<_> = validate_announcements(&raw).into_iter().map(|a| a.id).collect();
        assert_eq!(ids, ["ann_1", "ann_2", "ann_3"]);
    }

    #[test]
    fn a_bad_link_keeps_the_text_and_loses_the_url() {
        let bad = [
            "http://multialt.net/x",
            "https://evil.com/",
            "https://multialt.net.evil.com/",
            "https://evilmultialt.net/",
            "https://sub.multialt.net/",
            "https://user:pw@multialt.net/",
            "https://multialt.net:8443/",
            "https://github.com/someoneelse/repo",
            "https://github.com/",
            "javascript:alert(1)",
            "not a url",
        ];
        for url in bad {
            let raw = json!({ "items": [{ "id": "ann_1", "text": { "en": "ok" }, "url": url }] });
            let out = validate_announcements(&raw);
            assert_eq!(out.len(), 1, "{url}");
            assert_eq!(out[0].url, None, "{url}");
        }
    }

    #[test]
    fn every_allowed_host_passes() {
        for url in [
            "https://multialt.net/",
            "https://www.multialt.net/x",
            "https://multialt.com.br/",
            "https://www.multialt.com.br/",
            "https://discord.gg/abc",
            "https://discord.com/invite/abc",
            "https://www.youtube.com/watch?v=1",
            "https://youtube.com/watch?v=1",
            "https://youtu.be/1",
            "https://github.com/luanmacea/MultiAlt/releases",
        ] {
            assert!(announcement_link_checked(url).is_some(), "{url}");
        }
    }

    #[test]
    fn opening_a_link_rechecks_the_list() {
        assert!(open_announcement_link("https://evil.com/".into()).is_err());
        assert!(open_announcement_link("http://multialt.net/".into()).is_err());
    }

    #[test]
    fn garbage_shapes_give_an_empty_list() {
        for raw in [json!(null), json!([]), json!({}), json!({ "items": "x" }), json!({ "items": [1, null, {}] })] {
            assert!(validate_announcements(&raw).is_empty());
        }
    }

    #[test]
    fn the_setting_is_on_unless_written_false() {
        assert!(announcements_enabled(""));
        assert!(announcements_enabled("true"));
        assert!(!announcements_enabled("false"));
        assert!(!announcements_enabled(" False "));
    }

    #[tokio::test]
    async fn a_mocked_200_comes_back_validated() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/announcements"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [item("ann_1"), item("bad")] })))
            .mount(&server)
            .await;
        let out = fetch_announcements_if_enabled(true, &server.uri()).await;
        assert_eq!(out.len(), 1);
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].url.query(), None, "nothing in the query");
        assert!(!requests[0].headers.contains_key("authorization"));
        assert!(!requests[0].headers.contains_key("cookie"));
    }

    #[tokio::test]
    async fn the_setting_off_sends_no_request() {
        let server = MockServer::start().await;
        let out = fetch_announcements_if_enabled(false, &server.uri()).await;
        assert!(out.is_empty());
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn every_failure_is_an_empty_list() {
        let server = MockServer::start().await;
        for response in [
            ResponseTemplate::new(500),
            ResponseTemplate::new(404),
            ResponseTemplate::new(204),
            ResponseTemplate::new(200).set_body_string("not json"),
        ] {
            server.reset().await;
            Mock::given(method("GET")).respond_with(response).mount(&server).await;
            assert!(fetch_announcements_from(&server.uri()).await.is_empty());
        }
        // sem servidor nenhum ouvindo
        assert!(fetch_announcements_from("http://127.0.0.1:1").await.is_empty());
    }
}

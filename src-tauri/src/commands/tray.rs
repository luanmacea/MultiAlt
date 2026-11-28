// Menu do ícone da bandeja: Show, "Launch preset" (um item por preset) e Quit.
// Ver docs/features/ui-layout.md ("Bandeja") e docs/features/presets.md.
//
// - Os itens levam **só o nome do preset** — nunca conta (o modo "Names
//   hidden" vale também aqui, e o menu da bandeja aparece por cima de tudo).
// - Clicar num preset **traz a janela à frente** e manda a tela rodar o launch
//   normal (evento `tray-launch-preset`): assim vale a pergunta de "conta
//   online" (Fix 4), que a janela conhece e o backend não. Com o app trancado
//   por inatividade (`app_is_locked`), a bandeja **recusa** (`tray-launch-blocked`),
//   e o submenu aparece desabilitado.
// - O submenu é refeito quando os presets mudam (salvar, apagar, restaurar
//   backup) e quando o app tranca/destranca (`refresh_tray_menu`).
// - **Rodar preset é PRO** (`ProFeature::LaunchPresets`, 13/11/2026): na build
//   grátis o menu é só Show e Quit — o submenu e o evento `tray-launch-preset`
//   só compilam com a feature `pro`. Licença vencida na PRO: o launch que a
//   janela roda recusa com `PRO_REQUIRED` e a janela de upgrade abre.

const TRAY_ID: &str = "main";
const TRAY_SHOW_ID: &str = "show";
const TRAY_QUIT_ID: &str = "quit";

/// As frases do menu da bandeja (B18 D5). São chaves do catálogo do front
/// (`src/locales/<idioma>/common.json`), e o menu sai no idioma do
/// `General.Language` do INI. O contrato B18 conta esta lista como uso das
/// chaves (o extrator do front não enxerga o Rust).
const TRAY_TEXT_KEYS: [&str; 5] = ["Show", "Quit", "Launch preset", "No presets", "Unlock MultiAlt first"];

/// As frases da bandeja em cada idioma do app (`SUPPORTED_LANGUAGES` em
/// `src/i18n/languages.ts`): `{ "<idioma>": { "<frase>": "<tradução>" } }`,
/// **só** com as `TRAY_TEXT_KEYS`. O arquivo é gerado dos catálogos do front
/// por `bun run i18n:tray` (`scripts/i18n/tray-texts.ts`); os testes reprovam
/// quando ele não acompanha os catálogos. O inglês não entra: a chave já é a
/// frase inglesa. Frase sem tradução fica de fora e cai no inglês.
///
/// O binário não leva os catálogos inteiros (levava até 19/11/2026: uns 8 MB
/// de JSON para ler cinco frases, e toda frase das funções PRO ia junto no exe
/// grátis, o que o canário acusa).
const TRAY_TEXTS_JSON: &str = include_str!("tray_texts.json");

/// Prefixos e nomes de cada idioma, na mesma regra do `normalizeLanguage` do
/// front (`src/i18n/languages.ts`): código, locale (`zh-CN`, `pt_BR`), nome em
/// inglês e nome nativo. Fora disso, inglês. O chinês tradicional vem antes
/// de todos (o prefixo `zh` pegaria `zh-tw`, e o `tr` pegaria "traditional chinese").
const TRAY_LANG_ALIASES: [(&str, &[&str]); 19] = [
    ("zh-TW", &["zh-tw", "zh-hant", "zh-hk", "zh-mo", "traditional chinese", "繁體中文", "繁体中文", "正體中文"]),
    ("de", &["de", "german"]),
    ("pt", &["pt", "portug"]),
    ("es", &["es", "spanish"]),
    ("fr", &["fr", "french"]),
    ("ru", &["ru", "russian", "русский"]),
    ("tr", &["tr", "turkish", "türkçe", "turkce"]),
    ("id", &["id", "in-", "indonesia", "bahasa"]),
    ("ar", &["ar", "arabic", "العربية"]),
    ("zh", &["zh", "chinese", "中文", "简体中文"]),
    ("ja", &["ja", "jp", "japanese", "日本語"]),
    ("ko", &["ko", "kr", "korean", "한국어"]),
    ("it", &["it", "italian"]),
    ("pl", &["pl", "polish", "polski"]),
    ("uk", &["uk", "ukrain", "україн"]),
    ("vi", &["vi", "vietnam", "tiếng việt", "tieng viet"]),
    ("th", &["th", "thai", "ไทย", "ภาษาไทย"]),
    ("hi", &["hi", "hindi", "हिन्दी", "हिंदी"]),
    ("fil", &["fil", "tl", "filipino", "tagalog"]),
];

/// O idioma do INI no código dos catálogos (ver `TRAY_LANG_ALIASES`).
fn tray_lang(setting: &str) -> &'static str {
    let value = setting.trim().to_lowercase().replace('_', "-");
    if value == "in" {
        return "id";
    }
    TRAY_LANG_ALIASES
        .iter()
        .find(|(_, prefixes)| prefixes.iter().any(|p| value.starts_with(p)))
        .map(|(lang, _)| *lang)
        .unwrap_or("en")
}

type TrayTexts = HashMap<String, HashMap<String, String>>;

/// A tabela embutida no binário, lida uma vez.
fn tray_texts() -> &'static TrayTexts {
    static TEXTS: std::sync::OnceLock<TrayTexts> = std::sync::OnceLock::new();
    TEXTS.get_or_init(|| serde_json::from_str(TRAY_TEXTS_JSON).unwrap_or_default())
}

/// O texto de uma frase da bandeja no idioma; falta no catálogo = inglês. O
/// `&` é dobrado (no Windows um `&` sozinho vira atalho e some do texto).
fn tray_text(lang: &str, key: &str) -> String {
    tray_texts()
        .get(lang)
        .and_then(|texts| texts.get(key))
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(key)
        .replace('&', "&&")
}

/// O idioma do menu agora: o `General.Language` do INI.
fn tray_language(app: &AppHandle<Wry>) -> &'static str {
    tray_lang(&app.state::<SettingsStore>().get_string("General", "Language"))
}

/// A tela está trancada por inatividade (ideia 27)? A sobreposição de bloqueio
/// é só do frontend (deixa a janela `inert`), mas o lançar pela bandeja roda no
/// **backend** e não passa por ela — sem este sinal, qualquer um no PC abriria
/// um preset com o app trancado. O frontend liga/desliga via `set_app_locked`.
/// Começa destrancado; reinicia destrancado a cada processo, que é o certo.
static APP_LOCKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// Só o submenu de presets (PRO) consulta.
#[allow(dead_code)]
pub(crate) fn app_is_locked() -> bool {
    APP_LOCKED.load(std::sync::atomic::Ordering::SeqCst)
}

/// O frontend liga ao trancar por inatividade e desliga ao destrancar.
#[tauri::command]
fn set_app_locked(app: AppHandle<Wry>, locked: bool) {
    APP_LOCKED.store(locked, std::sync::atomic::Ordering::SeqCst);
    // O submenu "Launch preset" passa a aparecer desabilitado enquanto trancado.
    refresh_tray_menu(&app);
}

fn build_tray_menu(app: &AppHandle<Wry>) -> tauri::Result<tauri::menu::Menu<Wry>> {
    // No idioma do INI (B18 D5); trocar o idioma refaz o menu (`update_setting`).
    let lang = tray_language(app);
    let show = MenuItemBuilder::with_id(TRAY_SHOW_ID, tray_text(lang, "Show")).build(app)?;
    let quit = MenuItemBuilder::with_id(TRAY_QUIT_ID, tray_text(lang, "Quit")).build(app)?;
    #[allow(unused_mut)]
    let mut menu = MenuBuilder::new(app).item(&show);
    menu.separator().item(&quit).build()
}

/// Refaz o menu da bandeja (presets mudaram). Falha só vai para o log: o menu
/// antigo continua funcionando, e um preset que sumiu responde "no longer exists".
fn refresh_tray_menu(app: &AppHandle<Wry>) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    match build_tray_menu(app) {
        Ok(menu) => {
            if let Err(e) = tray.set_menu(Some(menu)) {
                eprintln!("Tray menu refresh failed: {e}");
            }
        }
        Err(e) => eprintln!("Tray menu build failed: {e}"),
    }
}

/// Traz a janela principal de volta: aparece, sai do minimizado e ganha o
/// foco, nessa ordem. É o único lugar que faz isso — bandeja (Show e clique no
/// ícone), segunda cópia do app e clique num preset passam por aqui.
fn show_main_window(app: &AppHandle<Wry>) {
    if let Some(main) = app.get_webview_window("main") {
        // Cada passo é melhor esforço: falhar um não impede os outros.
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

fn handle_tray_menu_event(app: &AppHandle<Wry>, menu_id: &str) {
    match menu_id {
        TRAY_SHOW_ID => show_main_window(app),
        TRAY_QUIT_ID => app.exit(0),
        _ => {}
    }
}

#[cfg(test)]
mod tray_text_tests {
    use super::*;

    fn catalog(lang: &str) -> serde_json::Map<String, serde_json::Value> {
        let path = format!("{}/../src/locales/{lang}/common.json", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    /// B18 D5: o idioma vem do `General.Language` do INI, com a mesma regra do
    /// front (`normalizeLanguage`): código, locale ou nome do idioma, senão inglês.
    #[test]
    fn the_ini_language_picks_the_catalog() {
        assert_eq!(tray_lang("pt-BR"), "pt");
        assert_eq!(tray_lang("PT"), "pt");
        assert_eq!(tray_lang("portuguese"), "pt");
        assert_eq!(tray_lang("es"), "es");
        assert_eq!(tray_lang("spanish"), "es");
        assert_eq!(tray_lang("de"), "de");
        assert_eq!(tray_lang(""), "en");
        assert_eq!(tray_lang("klingon"), "en");
        assert_eq!(tray_lang("fr-CA"), "fr");
        assert_eq!(tray_lang("Русский"), "ru");
        assert_eq!(tray_lang("Türkçe"), "tr");
        assert_eq!(tray_lang("in"), "id");
        assert_eq!(tray_lang("ar-SA"), "ar");
        assert_eq!(tray_lang("zh_CN"), "zh");
        assert_eq!(tray_lang("ja-JP"), "ja");
        assert_eq!(tray_lang("한국어"), "ko");
        // Leva de 19/11/2026.
        assert_eq!(tray_lang("zh_TW"), "zh-TW");
        assert_eq!(tray_lang("zh-Hant"), "zh-TW");
        assert_eq!(tray_lang("繁體中文"), "zh-TW");
        assert_eq!(tray_lang("zh-SG"), "zh");
        assert_eq!(tray_lang("Traditional Chinese"), "zh-TW");
        assert_eq!(tray_lang("Türkçe"), "tr");
        assert_eq!(tray_lang("it-IT"), "it");
        assert_eq!(tray_lang("Polski"), "pl");
        assert_eq!(tray_lang("Українська"), "uk");
        assert_eq!(tray_lang("vi-VN"), "vi");
        assert_eq!(tray_lang("ไทย"), "th");
        assert_eq!(tray_lang("हिन्दी"), "hi");
        assert_eq!(tray_lang("Tagalog"), "fil");
    }

    /// Os idiomas do front (`SUPPORTED_LANGUAGES` em `src/i18n/languages.ts`), sem o inglês.
    fn front_languages() -> Vec<String> {
        let path = format!("{}/../src/i18n/languages.ts", env!("CARGO_MANIFEST_DIR"));
        let source = std::fs::read_to_string(path).unwrap();
        let start = source.find("SUPPORTED_LANGUAGES = [").expect("SUPPORTED_LANGUAGES");
        let list = &source[start..source[start..].find(']').map(|i| start + i).unwrap()];
        let front: Vec<String> = list.split('"').skip(1).step_by(2).map(str::to_string).collect();
        assert!(front.len() >= 20, "{front:?}");
        front.into_iter().filter(|l| l != "en").collect()
    }

    /// Todo idioma do front (`SUPPORTED_LANGUAGES`) tem as frases da bandeja
    /// embutidas aqui e é reconhecido pelo próprio código — idioma novo no
    /// front sem a bandeja reprova.
    #[test]
    fn every_front_language_has_a_tray_catalog() {
        let front = front_languages();
        for lang in &front {
            assert!(tray_texts().contains_key(lang), "no tray texts for {lang}");
            assert_eq!(tray_lang(lang), lang.as_str());
        }
        assert_eq!(tray_texts().len(), front.len(), "a tray language the front does not list");
    }

    /// Cada frase da bandeja é chave dos quatro catálogos, e a bandeja mostra
    /// o texto do catálogo do idioma (o mesmo que a tela mostraria).
    #[test]
    fn every_tray_text_comes_from_the_catalogs() {
        for lang in ["en", "pt", "es"] {
            let c = catalog(lang);
            for key in TRAY_TEXT_KEYS {
                let value = c.get(key).and_then(|v| v.as_str()).unwrap_or_else(|| panic!("{lang} lacks {key:?}"));
                assert_eq!(tray_text(lang, key), value.replace('&', "&&"), "{lang}: {key}");
            }
        }
        // Idioma parcial (de e a leva nova): o texto do catálogo quando há,
        // senão o inglês.
        for lang in front_languages() {
            let c = catalog(&lang);
            for key in TRAY_TEXT_KEYS {
                let expected = c.get(key).and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).unwrap_or(key);
                assert_eq!(
                    tray_text(&lang, key),
                    expected.replace('&', "&&"),
                    "{lang}: {key} (tray_texts.json is out of date: run `bun run i18n:tray`)"
                );
            }
        }
        assert_ne!(tray_text("pt", "Quit"), "Quit");
    }

    /// O binário leva só as frases da bandeja, nunca um catálogo inteiro: os
    /// catálogos têm as frases de todas as funções, as do PRO também, e
    /// embutidos iam parar no exe grátis (o canário acusa) e somavam uns 8 MB.
    #[test]
    fn the_binary_carries_only_the_tray_phrases() {
        for (lang, texts) in tray_texts() {
            for key in texts.keys() {
                assert!(TRAY_TEXT_KEYS.contains(&key.as_str()), "{lang}: {key:?} is not a tray phrase");
            }
        }
        assert!(TRAY_TEXTS_JSON.len() < 16 * 1024, "{} bytes of tray texts", TRAY_TEXTS_JSON.len());
        assert!(!TRAY_TEXTS_JSON.contains("since joining"), "a phrase of a PRO feature reached the binary");
        let source = include_str!("tray.rs");
        let code = source.split("mod tray_text_tests").next().unwrap();
        assert!(!code.contains("/common.json\""), "tray.rs embeds a whole catalog again");
        assert!(code.contains("include_str!(\"tray_texts.json\")"));
    }

    /// Chave que falta (ou idioma desconhecido) cai no inglês: o menu nunca
    /// fica sem texto.
    #[test]
    fn a_missing_text_falls_back_to_english() {
        assert_eq!(tray_text("pt", "No such tray key"), "No such tray key");
        assert_eq!(tray_text("xx", "Show"), "Show");
    }

    /// Trocar o idioma na tela (`update_setting` de `General.Language`) refaz
    /// o menu da bandeja.
    #[test]
    fn changing_the_language_rebuilds_the_tray_menu() {
        let src = include_str!("../data/settings/commands.rs").replace("\r\n", "\n");
        let start = src.find("pub fn update_setting(").unwrap();
        let body = &src[start..start + src[start..].find("\n}\n").unwrap()];
        assert!(body.contains("\"Language\"") && body.contains("refresh_tray_menu("), "{body}");
    }
}

#[cfg(test)]
mod tray_menu_tests {
    #[allow(unused_imports)]
    use super::*;

    #[test]
    fn the_tray_never_shows_account_data() {
        // Modo "Names hidden": o menu da bandeja não passa pela máscara da
        // tela, então não pode ter conta nenhuma. Só o nome do preset.
        let source = include_str!("tray.rs");
        let production = source.split("#[cfg(test)]").next().unwrap_or_default();
        for forbidden in ["AccountStore", "username", "alias", "user_ids"] {
            assert!(!production.contains(forbidden), "found {forbidden}");
        }
    }
}

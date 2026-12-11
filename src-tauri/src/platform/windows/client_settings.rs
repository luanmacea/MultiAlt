// O que um launch grava nos arquivos de configuração do próprio Roblox:
// `ClientAppSettings.json` da pasta da build (FPS e FastFlags) e
// `%LOCALAPPDATA%\Roblox\GlobalBasicSettings_13.xml` (FPS, volume, qualidade e
// janela). Só o trecho do app é mexido: as outras chaves do JSON e o resto do
// XML ficam como a pessoa (ou o Roblox) deixou. Ver docs/features/performance.md.

use crate::{AccountSourced, GraphicsQuality};

/// A chave do teto de FPS no `ClientAppSettings.json`.
const TARGET_FPS_KEY: &str = "DFIntTaskSchedulerTargetFps";

/// Troca o conteúdo de um arquivo do Roblox por inteiro: grava ao lado e só
/// então põe no lugar (D10 da reescrita B04) — uma queda no meio não deixa o
/// arquivo pela metade. Se a troca for recusada (arquivo preso por outro
/// programa), grava direto, como antes, para a configuração não se perder.
fn replace_roblox_file(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    // Arquivo "somente leitura" (tem quem trave o XML para o Roblox não mexer
    // nas configurações, achado 4.9 de 05/12/2026): o Windows recusa a troca e
    // a gravação direta, e o launch ficava sem FPS/volume/janela. O atributo
    // sai só durante a gravação e volta depois, com sucesso ou não.
    let read_only = std::fs::metadata(path).map(|m| m.permissions().readonly()).unwrap_or(false);
    if !read_only {
        return replace_writable_roblox_file(path, bytes);
    }
    set_read_only_flag(path, false);
    let written = replace_writable_roblox_file(path, bytes);
    set_read_only_flag(path, true);
    written
}

#[allow(clippy::permissions_set_readonly_false)]
fn set_read_only_flag(path: &std::path::Path, read_only: bool) {
    let Ok(meta) = std::fs::metadata(path) else {
        return;
    };
    let mut perms = meta.permissions();
    perms.set_readonly(read_only);
    if let Err(e) = std::fs::set_permissions(path, perms) {
        eprintln!("[client settings] {}: could not change the read-only flag ({e})", path.display());
    }
}

fn replace_writable_roblox_file(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut side_name = path.file_name().unwrap_or_default().to_os_string();
    side_name.push(".multialt-tmp");
    let side = path.with_file_name(side_name);
    if let Err(e) = crate::data::versions::write_all_synced(&side, bytes) {
        let _ = std::fs::remove_file(&side);
        return Err(e);
    }
    if let Err(swap) = crate::data::versions::atomic_replace_io(&side, path) {
        let _ = std::fs::remove_file(&side);
        eprintln!("[client settings] {}: atomic replace refused ({swap}); writing in place", path.display());
        std::fs::write(path, bytes)?;
    }
    Ok(())
}

// ── ClientAppSettings.json ──────────────────────────────────────────────────

/// O documento do arquivo; ausente, ilegível ou JSON inválido vale `{}`.
fn load_client_app_settings(path: &std::path::Path) -> serde_json::Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// Grava o documento em JSON compacto.
fn write_client_app_settings(path: &std::path::Path, settings: &serde_json::Value) -> Result<(), String> {
    let text = serde_json::to_string(settings).map_err(|e| format!("Failed to write ClientAppSettings.json: {e}"))?;
    replace_roblox_file(path, text.as_bytes()).map_err(|e| format!("Failed to write ClientAppSettings.json: {e}"))
}

/// Põe o teto de FPS e as FastFlags no documento; as outras chaves da pessoa
/// ficam. Documento que não é objeto vira `{}` antes — mas só se há algo a
/// gravar: sem nada pedido, nada muda.
fn merge_client_app_settings(
    settings: &mut serde_json::Value,
    max_fps: Option<u32>,
    fast_flags: Option<&serde_json::Map<String, serde_json::Value>>,
) {
    let flags = fast_flags.filter(|f| !f.is_empty());
    if max_fps.is_none() && flags.is_none() {
        return;
    }
    if !settings.is_object() {
        *settings = serde_json::Value::Object(serde_json::Map::new());
    }
    let Some(doc) = settings.as_object_mut() else {
        return;
    };
    if let Some(fps) = max_fps {
        doc.insert(TARGET_FPS_KEY.to_string(), serde_json::Value::from(fps));
    }
    for (key, value) in flags.into_iter().flatten() {
        doc.insert(key.clone(), value.clone());
    }
}

/// O "FPS unlock" da instalação oficial (comando `cmd_apply_fps_unlock`).
pub fn apply_fps_unlock(max_fps: u32) -> Result<(), String> {
    let file = get_client_settings_file()?;
    let mut settings = load_client_app_settings(&file);
    merge_client_app_settings(&mut settings, Some(max_fps), None);
    write_client_app_settings(&file, &settings)
}

/// Copia o ClientAppSettings.json próprio do perfil por cima do da build
/// (`None` = instalação oficial). Ele precisa existir e ser JSON; o texto vai
/// como está.
pub fn copy_custom_client_settings(base_path: Option<&str>, custom_path: &str) -> Result<(), String> {
    let source = std::path::Path::new(custom_path);
    if !source.exists() {
        return Err("Custom ClientAppSettings.json path does not exist".to_string());
    }
    let text = std::fs::read_to_string(source).map_err(|e| format!("Failed to read custom settings file: {e}"))?;
    if let Err(e) = serde_json::from_str::<serde_json::Value>(&text) {
        return Err(format!("Custom settings file is not valid JSON: {e}"));
    }
    let target = client_settings_file_for(base_path)?;
    replace_roblox_file(&target, text.as_bytes()).map_err(|e| format!("Failed to copy custom ClientAppSettings.json: {e}"))
}

/// O `ClientAppSettings.json` da pasta da build (`None` = instalação oficial).
fn client_settings_file_for(base_path: Option<&str>) -> Result<PathBuf, String> {
    base_path.map_or_else(get_client_settings_file, get_client_settings_file_in)
}

// ── GlobalBasicSettings_13.xml ──────────────────────────────────────────────

/// `%LOCALAPPDATA%\Roblox\GlobalBasicSettings_13.xml`.
fn get_global_basic_settings_file() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(local).join("Roblox").join("GlobalBasicSettings_13.xml"))
}

/// O trecho de dentro do `<Properties>` do item `UserGameSettings`. A
/// indentação da linha do `</Properties>` fica fora do trecho: o que se
/// acrescenta no fim entra antes dela (D11 da reescrita B04).
fn find_user_game_settings_properties_range(xml: &str) -> Option<(usize, usize)> {
    const OPEN: &str = "<Properties>";
    const CLOSE: &str = "</Properties>";
    let class_at = xml.find("class=\"UserGameSettings\"")?;
    xml[..class_at].rfind("<Item")?;
    let open_at = class_at + xml[class_at..].find(OPEN)?;
    if xml[class_at..open_at].contains("</Item>") {
        // O item acabou antes de ter `<Properties>`: não é o bloco dele.
        return None;
    }
    let start = open_at + OPEN.len();
    let mut end = start + xml[start..].find(CLOSE)?;
    if let Some(newline) = xml[start..end].rfind('\n') {
        let indent_at = start + newline + 1;
        if xml[indent_at..end].bytes().all(|b| b == b' ' || b == b'\t') {
            end = indent_at;
        }
    }
    Some((start, end))
}

/// Acrescenta um elemento numa linha própria no fim do bloco, com a
/// indentação das propriedades. Indentação solta no fim do bloco (o começo da
/// linha do `</Properties>`) continua no fim.
fn append_property_line(props: &mut String, element: &str) {
    let last_line = props.rfind('\n').map_or(0, |i| i + 1);
    let indent_only = last_line > 0 && props[last_line..].bytes().all(|b| b == b' ' || b == b'\t');
    let tail = if indent_only { props.split_off(last_line) } else { String::new() };
    if !props.is_empty() && !props.ends_with('\n') {
        props.push('\n');
    }
    props.push_str("\t\t\t");
    props.push_str(element);
    props.push('\n');
    props.push_str(&tail);
}

/// `<tag name="nome">valor</tag>`: troca só o valor se existe; senão acrescenta.
fn upsert_scalar_property(props: &mut String, tag: &str, name: &str, value: &str) {
    let open = format!("<{tag} name=\"{name}\">");
    let close = format!("</{tag}>");
    if let Some(at) = props.find(&open) {
        let value_at = at + open.len();
        if let Some(length) = props[value_at..].find(&close) {
            props.replace_range(value_at..value_at + length, value);
            return;
        }
    }
    append_property_line(props, &format!("{open}{value}{close}"));
}

/// O `<Vector2 name="nome">` com `X`/`Y`, trocado inteiro ou acrescentado.
fn upsert_vector2_property(props: &mut String, name: &str, x: u32, y: u32) {
    const END: &str = "</Vector2>";
    let open = format!("<Vector2 name=\"{name}\">");
    let element = format!("{open}\n\t\t\t\t<X>{x}</X>\n\t\t\t\t<Y>{y}</Y>\n\t\t\t{END}");
    if let Some(at) = props.find(&open) {
        if let Some(length) = props[at..].find(END) {
            props.replace_range(at..at + length + END.len(), &element);
            return;
        }
    }
    append_property_line(props, &element);
}

/// O XML com o que esta abertura pede no bloco `UserGameSettings`. `None` sem
/// esse bloco (nada é gravado).
///
/// Janela, nesta ordem: tela cheia; maximizada (sem tamanho — D12 da reescrita
/// B04); em janela (pedida ou porque veio um tamanho); nada pedido, nada muda.
fn rewrite_global_basic_settings(
    xml: &str,
    max_fps: Option<u32>,
    master_volume: Option<f32>,
    graphics: Option<GraphicsQuality>,
    fullscreen: Option<bool>,
    window_size: Option<(u32, u32)>,
    maximized: bool,
) -> Option<String> {
    let (start, end) = find_user_game_settings_properties_range(xml)?;
    let mut props = xml[start..end].to_string();

    if let Some(fps) = max_fps {
        upsert_scalar_property(&mut props, "int", "FramerateCap", &fps.to_string());
    }
    if let Some(volume) = master_volume {
        let volume = format!("{:.6}", volume.clamp(0.0, 1.0));
        upsert_scalar_property(&mut props, "float", "MasterVolume", &volume);
    }
    match graphics {
        None => {}
        // Automática: só o token 0; o nível manual guardado fica para quando
        // o jogador voltar ao modo manual.
        Some(GraphicsQuality::Automatic) => {
            upsert_scalar_property(&mut props, "token", "SavedQualityLevel", "0");
            upsert_scalar_property(&mut props, "bool", "MaxQualityEnabled", "false");
        }
        Some(GraphicsQuality::Level(level)) => {
            let level = level.clamp(1, 10).to_string();
            upsert_scalar_property(&mut props, "int", "GraphicsQualityLevel", &level);
            upsert_scalar_property(&mut props, "token", "SavedQualityLevel", &level);
            upsert_scalar_property(&mut props, "int", "QualityResetLevel", &level);
            upsert_scalar_property(&mut props, "bool", "MaxQualityEnabled", "false");
        }
    }

    let wants_fullscreen = fullscreen == Some(true);
    let opens_maximized = maximized && !wants_fullscreen;
    let window = if wants_fullscreen {
        Some(("true", "false"))
    } else if opens_maximized {
        Some(("false", "true"))
    } else if fullscreen == Some(false) || window_size.is_some() {
        Some(("false", "false"))
    } else {
        None
    };
    if let Some((full, max)) = window {
        upsert_scalar_property(&mut props, "bool", "Fullscreen", full);
        upsert_scalar_property(&mut props, "bool", "StartMaximized", max);
    }
    if let Some((width, height)) = window_size.filter(|_| !opens_maximized) {
        upsert_vector2_property(&mut props, "StartScreenSize", width.max(320), height.max(240));
    }

    let mut out = String::with_capacity(xml.len() + props.len());
    out.push_str(&xml[..start]);
    out.push_str(&props);
    out.push_str(&xml[end..]);
    Some(out)
}

// ── exceção de uma conta não vaza para a próxima ─────────────────────────
//
// `GlobalBasicSettings_13.xml` e `ClientAppSettings.json` são globais: a
// exceção de uma conta é gravada neles logo antes de ela abrir. A conta
// seguinte, sem exceção, só reescreve o que o perfil global define — e o que o
// global não define (qualidade, volume, FPS, janela) ficava com o valor da
// exceção. O registro abaixo guarda, por propriedade, o valor que estava lá
// **antes** da exceção e o que a exceção escreveu. Na próxima abertura sem
// exceção: se o arquivo ainda tem o valor da exceção, o antigo volta; se não
// tem, o jogador mudou dentro do jogo, e o valor dele fica.

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct LedgerEntry {
    /// O elemento como estava antes da primeira exceção. `None` = não existia.
    original: Option<String>,
    /// O que a última exceção escreveu.
    written: String,
}

/// O registro das exceções gravadas nos arquivos globais do Roblox. Persistido
/// em `ClientOverrideLedger.json`, na pasta de dados: sobrevive a fechar o app
/// entre a conta principal e as outras.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct OverrideLedger {
    entries: std::collections::BTreeMap<String, LedgerEntry>,
}

impl OverrideLedger {
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Uma propriedade depois de uma abertura. `from_account`: a exceção da
    /// conta escreveu o grupo dela; `from_global`: o perfil global escreveu.
    ///
    /// `sticky`: há cliente do Roblox aberto — o da exceção pode estar entre
    /// eles, e ele **regrava** o XML com o valor dela (a tela cheia da conta
    /// principal, 03/10/2026). Então o registro não é consumido ao desfazer:
    /// fica para a próxima conta sem exceção desfazer de novo. Só sai quando o
    /// valor no arquivo não é nem o da exceção nem o antigo (foi o jogador).
    fn settle(
        &mut self,
        key: String,
        before: Option<String>,
        after: Option<String>,
        from_account: bool,
        from_global: bool,
        sticky: bool,
    ) -> Restore {
        if from_account {
            // Grupo da exceção sem esta propriedade (qualidade automática não
            // mexe no nível manual): o registro anterior continua valendo.
            if let Some(written) = after {
                self.entries
                    .entry(key)
                    .and_modify(|e| e.written = written.clone())
                    .or_insert(LedgerEntry { original: before, written });
            }
            return Restore::Keep;
        }
        if from_global {
            // O perfil global escreveu o valor dele: é o certo para quem não
            // tem exceção, e o antigo não precisa mais voltar.
            self.entries.remove(&key);
            return Restore::Keep;
        }
        if sticky {
            let Some(entry) = self.entries.get(&key) else {
                return Restore::Keep;
            };
            if after.as_deref() == Some(entry.written.as_str()) {
                return Restore::To(entry.original.clone());
            }
            // Ainda com o valor que uma conta anterior pôs de volta.
            if after == entry.original {
                return Restore::Keep;
            }
            self.entries.remove(&key);
            return Restore::Keep;
        }
        match self.entries.remove(&key) {
            Some(entry) if after.as_deref() == Some(entry.written.as_str()) => {
                Restore::To(entry.original)
            }
            // O valor mudou desde a exceção: foi o jogador, e fica.
            _ => Restore::Keep,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Restore {
    Keep,
    To(Option<String>),
}

const FPS_PROPS: &[&str] = &["FramerateCap"];
const VOLUME_PROPS: &[&str] = &["MasterVolume"];
const GRAPHICS_PROPS: &[&str] = &[
    "GraphicsQualityLevel",
    "SavedQualityLevel",
    "QualityResetLevel",
    "MaxQualityEnabled",
];
const WINDOW_PROPS: &[&str] = &["Fullscreen", "StartMaximized", "StartScreenSize"];

/// Início e fim do elemento `<tag name="…">…</tag>` de uma propriedade.
fn property_range(props: &str, name: &str) -> Option<(usize, usize)> {
    let needle = format!(" name=\"{}\">", name);
    let at = props.find(&needle)?;
    let start = props[..at].rfind('<')?;
    let tag = &props[start + 1..at];
    if tag.is_empty() || tag.contains(|c: char| c.is_whitespace() || c == '>' || c == '/') {
        return None;
    }
    let close = format!("</{}>", tag);
    let end_rel = props[at..].find(&close)?;
    Some((start, at + end_rel + close.len()))
}

fn property_element(props: &str, name: &str) -> Option<String> {
    property_range(props, name).map(|(s, e)| props[s..e].to_string())
}

/// Põe o elemento de volta como era — ou o tira, se antes ele não existia.
fn restore_property(props: &mut String, name: &str, element: Option<&str>) {
    match (property_range(props, name), element) {
        (Some((s, e)), Some(el)) => props.replace_range(s..e, el),
        (Some((s, e)), None) => {
            // Leva junto a indentação e a quebra de linha da linha dele.
            let line_start = props[..s].rfind('\n').map(|i| i + 1).unwrap_or(0);
            let start = if props[line_start..s].trim().is_empty() { line_start } else { s };
            let end = if props[e..].starts_with('\n') { e + 1 } else { e };
            props.replace_range(start..end, "");
        }
        (None, Some(el)) => {
            append_property_line(props, el);
        }
        (None, None) => {}
    }
}

/// O valor de uma propriedade `<bool>`; `None` se ela não existe ou não é
/// `true`/`false`.
fn bool_property(props: &str, name: &str) -> Option<bool> {
    let element = property_element(props, name)?;
    let open = format!("<bool name=\"{}\">", name);
    let inner = element.strip_prefix(&open)?.strip_suffix("</bool>")?.trim();
    match inner {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

/// O XML reescrito e o que o registro decidiu sobre a tela cheia desta conta.
#[derive(Debug)]
struct GuardedRewrite {
    xml: String,
    /// Uma exceção de outra conta mexeu no `Fullscreen` e esta conta não
    /// pediu nada para a janela: o valor que ficou no arquivo é o do jogador
    /// (posto de volta pelo registro). `None` = nenhuma exceção no caminho, ou
    /// a conta/o perfil global já decidiram a janela.
    ///
    /// O launch usa isso como a tela cheia resolvida para esta conta: o cliente
    /// da exceção pode regravar `Fullscreen=true` antes de o cliente novo ler o
    /// arquivo, e é a conferência pelo PID que tira a tela cheia herdada.
    fullscreen_from_ledger: Option<bool>,
}

/// `rewrite_global_basic_settings` com o registro: grava o que a abertura pede
/// e desfaz o que uma exceção anterior deixou nas propriedades que ninguém
/// pediu desta vez. `clients_open`: há cliente do Roblox aberto (ver
/// `OverrideLedger::settle`).
#[allow(clippy::too_many_arguments)]
fn rewrite_global_basic_settings_guarded(
    xml: &str,
    max_fps: Option<u32>,
    master_volume: Option<f32>,
    graphics: Option<GraphicsQuality>,
    fullscreen: Option<bool>,
    window_size: Option<(u32, u32)>,
    maximized: bool,
    from_account: AccountSourced,
    clients_open: bool,
    ledger: &mut OverrideLedger,
) -> Option<GuardedRewrite> {
    let (start, end) = find_user_game_settings_properties_range(xml)?;
    let before = xml[start..end].to_string();
    let fullscreen_key = "xml:Fullscreen".to_string();
    let exception_touched_fullscreen = ledger.entries.contains_key(&fullscreen_key);
    let written = rewrite_global_basic_settings(
        xml,
        max_fps,
        master_volume,
        graphics,
        fullscreen,
        window_size,
        maximized,
    )?;
    let (w_start, w_end) = find_user_game_settings_properties_range(&written)?;
    let mut props = written[w_start..w_end].to_string();

    let window_written = fullscreen.is_some() || window_size.is_some() || maximized;
    let groups: [(&[&str], bool, bool); 4] = [
        (FPS_PROPS, from_account.fps, max_fps.is_some()),
        (VOLUME_PROPS, from_account.volume, master_volume.is_some()),
        (GRAPHICS_PROPS, from_account.graphics, graphics.is_some()),
        (WINDOW_PROPS, from_account.window, window_written),
    ];
    for (names, account, any_written) in groups {
        for name in names {
            let restore = ledger.settle(
                format!("xml:{}", name),
                property_element(&before, name),
                property_element(&props, name),
                account,
                any_written && !account,
                clients_open,
            );
            if let Restore::To(original) = restore {
                restore_property(&mut props, name, original.as_deref());
            }
        }
    }

    let window_decided = from_account.window || window_written;
    let fullscreen_from_ledger = if exception_touched_fullscreen && !window_decided {
        bool_property(&props, "Fullscreen")
    } else {
        None
    };

    let mut out = written[..w_start].to_string();
    out.push_str(&props);
    out.push_str(&written[w_end..]);
    Some(GuardedRewrite {
        xml: out,
        fullscreen_from_ledger,
    })
}

/// `merge_client_app_settings` com o registro, para o FPS de uma exceção não
/// ficar no `ClientAppSettings.json` da versão. `file_key` separa as pastas de
/// versão, que têm um arquivo cada.
fn merge_client_app_settings_guarded(
    settings: &mut serde_json::Value,
    max_fps: Option<u32>,
    fast_flags: Option<&serde_json::Map<String, serde_json::Value>>,
    fps_from_account: bool,
    file_key: &str,
    ledger: &mut OverrideLedger,
) {
    const FPS_KEY: &str = "DFIntTaskSchedulerTargetFps";
    let read = |v: &serde_json::Value| v.get(FPS_KEY).map(|x| x.to_string());
    let before = read(settings);
    merge_client_app_settings(settings, max_fps, fast_flags);
    let restore = ledger.settle(
        format!("json:{}:{}", file_key, FPS_KEY),
        before,
        read(settings),
        fps_from_account,
        max_fps.is_some() && !fps_from_account,
        // Cliente aberto não reescreve o `ClientAppSettings.json`.
        false,
    );
    if let Restore::To(original) = restore {
        if let Some(obj) = settings.as_object_mut() {
            match original.and_then(|raw| serde_json::from_str(&raw).ok()) {
                Some(value) => {
                    obj.insert(FPS_KEY.to_string(), value);
                }
                None => {
                    obj.remove(FPS_KEY);
                }
            }
        }
    }
}

/// De onde vieram as FastFlags desta abertura (exceção por conta, 13/11/2026;
/// ver docs/features/performance.md, "FastFlags por conta").
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FastFlagsSource {
    /// Chaves cujo valor veio da exceção da conta (`custom`), não do perfil
    /// global. O registro de exceções as desfaz na próxima conta que não as
    /// pedir — igual ao FPS da exceção.
    pub from_account: std::collections::BTreeSet<String>,
    /// A conta desligou as FastFlags só para ela (`off`): as que o **app**
    /// escreveu no arquivo voltam ao valor de antes do app (o diário da
    /// devolução sabe qual era); as chaves da pessoa ficam.
    pub off: bool,
    /// O perfil copiou o ClientAppSettings próprio por cima do arquivo: ele
    /// decide tudo, e nada do registro é desfeito nele.
    pub file_replaced: bool,
}

/// O valor de cada chave do JSON como texto (o mesmo formato do diário da
/// devolução e do registro de exceções).
fn json_key_text(settings: &serde_json::Value, key: &str) -> Option<String> {
    settings.get(key).map(|v| v.to_string())
}

/// Põe uma chave do JSON de volta ao texto anotado (`None` = não existia).
fn put_json_key(settings: &mut serde_json::Value, key: &str, raw: Option<&str>) {
    if let Some(obj) = settings.as_object_mut() {
        match raw.and_then(|raw| serde_json::from_str(raw).ok()) {
            Some(value) => {
                obj.insert(key.to_string(), value);
            }
            None => {
                obj.remove(key);
            }
        }
    }
}

/// O JSON de uma abertura: FPS e FastFlags (`merge_client_app_settings_guarded`)
/// mais o que a exceção da conta pede para as FastFlags.
///
/// - `off`: antes de tudo, cada chave que o app escreveu neste arquivo e que
///   ainda tem o valor do app volta ao valor de antes do app (`journal`, o
///   diário da devolução, anota isso sempre). O FPS fica de fora: ele segue a
///   configuração de FPS, não as FastFlags. Chave que a pessoa mudou depois, ou
///   que nunca foi do app, não é tocada.
/// - `from_account`: as chaves da exceção entram no registro de exceções e
///   voltam ao valor de antes na próxima conta que não as pedir.
#[allow(clippy::too_many_arguments)]
fn merge_client_app_settings_for_launch(
    settings: &mut serde_json::Value,
    max_fps: Option<u32>,
    fast_flags: Option<&serde_json::Map<String, serde_json::Value>>,
    fps_from_account: bool,
    source: &FastFlagsSource,
    file_key: &str,
    ledger: &mut OverrideLedger,
    journal: Option<&RestoreJournal>,
) {
    const FPS_KEY: &str = "DFIntTaskSchedulerTargetFps";

    if source.off && !source.file_replaced {
        if let Some(journal) = journal {
            for (key, original, written) in journal.json_keys(file_key) {
                if key == FPS_KEY {
                    continue;
                }
                if json_key_text(settings, &key) == written {
                    put_json_key(settings, &key, original.as_deref());
                }
            }
        }
    }

    // Chaves de FastFlag que o registro conhece neste arquivo (exceções de
    // contas anteriores), mais as desta abertura.
    let prefix = format!("json:{}:", file_key);
    let mut keys: std::collections::BTreeSet<String> = ledger
        .entries
        .keys()
        .filter_map(|k| k.strip_prefix(&prefix))
        .filter(|k| *k != FPS_KEY)
        .map(str::to_string)
        .collect();
    keys.extend(source.from_account.iter().cloned());
    if let Some(flags) = fast_flags {
        keys.extend(flags.keys().filter(|k| k.as_str() != FPS_KEY).cloned());
    }
    let before: Vec<(String, Option<String>)> = keys
        .iter()
        .map(|k| (k.clone(), json_key_text(settings, k)))
        .collect();

    merge_client_app_settings_guarded(settings, max_fps, fast_flags, fps_from_account, file_key, ledger);

    for (key, before) in before {
        let account = !source.file_replaced && source.from_account.contains(&key);
        let written = fast_flags.map(|f| f.contains_key(&key)).unwrap_or(false);
        let restore = ledger.settle(
            format!("{}{}", prefix, key),
            before,
            json_key_text(settings, &key),
            account,
            // O arquivo próprio do perfil decide como o perfil global: o
            // registro esquece a exceção sem desfazer nada nele.
            source.file_replaced || (written && !account),
            false,
        );
        if let Restore::To(original) = restore {
            put_json_key(settings, &key, original.as_deref());
        }
    }
}

fn override_ledger_file() -> PathBuf {
    crate::data::settings::get_runtime_data_dir().join("ClientOverrideLedger.json")
}

fn load_override_ledger() -> OverrideLedger {
    std::fs::read_to_string(override_ledger_file())
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_override_ledger(ledger: &OverrideLedger) {
    let path = override_ledger_file();
    if ledger.is_empty() {
        let _ = std::fs::remove_file(path);
    } else if let Ok(raw) = serde_json::to_string_pretty(ledger) {
        // D10 da reescrita B04: grava ao lado e troca, como os arquivos do Roblox.
        if let Err(e) = replace_roblox_file(&path, raw.as_bytes()) {
            eprintln!("[client settings] could not save {}: {e}", path.display());
        }
    }
}

/// Aplica a abertura no `GlobalBasicSettings_13.xml`, passando pelo registro de
/// exceções. Sem `LOCALAPPDATA` ou sem o arquivo, nada é feito (o app nunca
/// cria o arquivo do Roblox). Grava só quando o texto mudou.
#[allow(clippy::too_many_arguments)]
fn apply_global_basic_settings_overrides(
    file: Option<&std::path::Path>,
    clients_open: &dyn Fn() -> bool,
    max_fps: Option<u32>,
    master_volume: Option<f32>,
    graphics: Option<GraphicsQuality>,
    fullscreen: Option<bool>,
    window_size: Option<(u32, u32)>,
    maximized: bool,
    from_account: AccountSourced,
    ledger: &mut OverrideLedger,
) -> Result<(Option<bool>, XmlStatus), String> {
    let Some(file) = file.filter(|f| f.exists()) else {
        return Ok((None, XmlStatus::Missing));
    };
    let current = std::fs::read_to_string(file).map_err(|e| format!("Failed to read GlobalBasicSettings_13.xml: {e}"))?;
    // Com cliente aberto, o da exceção pode regravar o arquivo: o registro
    // não é consumido (ver `OverrideLedger::settle`).
    let clients_open = clients_open();
    let rewritten = rewrite_global_basic_settings_guarded(
        &current,
        max_fps,
        master_volume,
        graphics,
        fullscreen,
        window_size,
        maximized,
        from_account,
        clients_open,
        ledger,
    );
    let Some(rewritten) = rewritten else {
        return Ok((None, XmlStatus::NoSection));
    };
    if rewritten.xml != current {
        replace_roblox_file(file, rewritten.xml.as_bytes())
            .map_err(|e| format!("Failed to write GlobalBasicSettings_13.xml: {e}"))?;
    }
    Ok((rewritten.fullscreen_from_ledger, XmlStatus::Written))
}

/// Onde ficam os arquivos do Roblox desta abertura. Os testes trocam por
/// arquivos temporários (nada aqui pode cair na instalação de verdade).
struct RobloxSettingsFiles<'a> {
    /// O `ClientAppSettings.json` da build (só resolvido quando há o que gravar:
    /// resolver cria a pasta `ClientSettings`).
    json: &'a dyn Fn() -> Result<PathBuf, String>,
    /// O `GlobalBasicSettings_13.xml` (`None` = sem `LOCALAPPDATA`).
    xml: Option<PathBuf>,
    clients_open: &'a dyn Fn() -> bool,
}

/// O que a gravação desta abertura deixou: a tela cheia que o registro pôs de
/// volta (ver `GuardedRewrite::fullscreen_from_ledger`) e o primeiro erro, se
/// houve. Os dois andam juntos: uma falha no JSON não apaga a tela cheia que o
/// XML já resolveu.
#[derive(Debug, Default)]
pub struct AppliedClientSettings {
    pub fullscreen_from_ledger: Option<bool>,
    pub error: Option<String>,
    /// O `ClientAppSettings.json` que esta abertura gravou (`None` = nada gravado).
    pub json_written: Option<PathBuf>,
    /// O que aconteceu com o `GlobalBasicSettings_13.xml`.
    pub xml: XmlStatus,
}

/// O que o launch fez com o `GlobalBasicSettings_13.xml` (o Roblox o cria
/// depois da primeira vez que fecha: antes disso não há o que gravar).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum XmlStatus {
    /// Nada pedia o XML.
    #[default]
    NotNeeded,
    /// O arquivo não existe (ou não há `LOCALAPPDATA`).
    Missing,
    /// O arquivo existe mas ainda não tem `UserGameSettings`.
    NoSection,
    /// Lido e, se preciso, gravado.
    Written,
}

/// Grava as opções desta abertura nos arquivos do Roblox. `from_account` diz o
/// que veio da exceção da conta — é o que o registro guarda para desfazer na
/// próxima conta sem exceção.
///
/// Devolve a tela cheia que o registro pôs de volta para esta conta e o erro
/// (ver `AppliedClientSettings`).
#[allow(clippy::too_many_arguments)]
pub fn apply_runtime_client_settings(
    base_path: Option<&str>,
    max_fps: Option<u32>,
    master_volume: Option<f32>,
    graphics: Option<GraphicsQuality>,
    fullscreen: Option<bool>,
    window_size: Option<(u32, u32)>,
    maximized: bool,
    fast_flags: Option<&serde_json::Map<String, serde_json::Value>>,
    from_account: AccountSourced,
    fast_flags_source: &FastFlagsSource,
) -> AppliedClientSettings {
    let mut ledger = load_override_ledger();
    let files = RobloxSettingsFiles {
        json: &|| client_settings_file_for(base_path),
        xml: get_global_basic_settings_file(),
        clients_open: &|| !get_roblox_pids().is_empty(),
    };
    let result = apply_runtime_client_settings_to(
        &files,
        max_fps,
        master_volume,
        graphics,
        fullscreen,
        window_size,
        maximized,
        fast_flags,
        from_account,
        fast_flags_source,
        &mut ledger,
    );
    save_override_ledger(&ledger);
    result
}

#[allow(clippy::too_many_arguments)]
fn apply_runtime_client_settings_to(
    files: &RobloxSettingsFiles,
    max_fps: Option<u32>,
    master_volume: Option<f32>,
    graphics: Option<GraphicsQuality>,
    fullscreen: Option<bool>,
    window_size: Option<(u32, u32)>,
    maximized: bool,
    fast_flags: Option<&serde_json::Map<String, serde_json::Value>>,
    from_account: AccountSourced,
    fast_flags_source: &FastFlagsSource,
    ledger: &mut OverrideLedger,
) -> AppliedClientSettings {
    // Registro com exceção de uma conta anterior: há o que desfazer mesmo sem
    // nada pedido agora.
    let pending = !ledger.is_empty();

    // Os dois arquivos são tentados mesmo que o primeiro falhe: o FPS só vale
    // pelo `FramerateCap` do XML (o Roblox recusa a FastFlag), e uma falha no
    // JSON não pode levar o XML junto. O primeiro erro volta para o aviso.
    let json_needed = max_fps.is_some() || fast_flags.is_some() || pending || fast_flags_source.off;
    let json_result = if json_needed {
        write_runtime_client_app_settings(files, max_fps, fast_flags, from_account, fast_flags_source, ledger)
    } else {
        Ok(None)
    };

    let xml_needed = [max_fps.is_some(), master_volume.is_some(), graphics.is_some(), fullscreen.is_some()]
        .into_iter()
        .chain([window_size.is_some(), maximized, pending])
        .any(|asked| asked);
    let xml_result = if xml_needed {
        apply_global_basic_settings_overrides(
            files.xml.as_deref(),
            files.clients_open,
            max_fps,
            master_volume,
            graphics,
            fullscreen,
            window_size,
            maximized,
            from_account,
            ledger,
        )
    } else {
        Ok((None, XmlStatus::NotNeeded))
    };

    // A tela cheia vem do XML e vale mesmo com o JSON falhando; o erro que
    // volta é o primeiro (o do JSON, se houve).
    let (fullscreen_from_ledger, xml, xml_error) = match xml_result {
        Ok((fullscreen, status)) => (fullscreen, status, None),
        Err(error) => (None, XmlStatus::NotNeeded, Some(error)),
    };
    let (json_written, json_error) = match json_result {
        Ok(path) => (path, None),
        Err(error) => (None, Some(error)),
    };
    AppliedClientSettings { fullscreen_from_ledger, error: json_error.or(xml_error), json_written, xml }
}

/// A parte do `ClientAppSettings.json` de `apply_runtime_client_settings_to`.
fn write_runtime_client_app_settings(
    files: &RobloxSettingsFiles,
    max_fps: Option<u32>,
    fast_flags: Option<&serde_json::Map<String, serde_json::Value>>,
    from_account: AccountSourced,
    fast_flags_source: &FastFlagsSource,
    ledger: &mut OverrideLedger,
) -> Result<Option<PathBuf>, String> {
    let settings_file = (files.json)()?;
    let mut settings = load_client_app_settings(&settings_file);
    let before = settings.clone();
    // Só a conta com FastFlags desligadas precisa do diário da devolução.
    let journal = fast_flags_source
        .off
        .then(|| load_restore_journal(&settings_restore_dir()));
    merge_client_app_settings_for_launch(
        &mut settings,
        max_fps,
        fast_flags,
        from_account.fps,
        fast_flags_source,
        &settings_file.to_string_lossy(),
        ledger,
        journal.as_ref(),
    );
    if settings != before || max_fps.is_some() || fast_flags.is_some() {
        write_client_app_settings(&settings_file, &settings)?;
        return Ok(Some(settings_file));
    }
    Ok(None)
}

#[cfg(test)]
mod win_client_settings_tests {
    use super::*;

    // Every test here works on a temp file or an in-memory value. Nothing may
    // call `get_client_settings_file()`, which resolves the real Roblox install
    // folder and would write ClientAppSettings.json into it.

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("ram4-clientset-{}-{}-{}", tag, nanos, n));
            std::fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }

        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn flags(pairs: &[(&str, serde_json::Value)]) -> serde_json::Map<String, serde_json::Value> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), v.clone()))
            .collect()
    }

    // ── load_client_app_settings ───────────────────────────────────────────

    #[test]
    fn load_client_app_settings_returns_an_empty_object_when_the_file_is_missing() {
        let temp = TempDir::new("loadmissing");
        let value = load_client_app_settings(&temp.file("ClientAppSettings.json"));
        assert_eq!(value, serde_json::json!({}));
    }

    #[test]
    fn load_client_app_settings_reads_an_existing_document() {
        let temp = TempDir::new("loadok");
        let path = temp.file("ClientAppSettings.json");
        std::fs::write(&path, r#"{"FFlagUserHandMadeByMe":"True","DFIntX":7}"#).unwrap();

        let value = load_client_app_settings(&path);
        assert_eq!(value["FFlagUserHandMadeByMe"], "True");
        assert_eq!(value["DFIntX"], 7);
    }

    #[test]
    fn load_client_app_settings_falls_back_to_an_empty_object_for_corrupt_json() {
        let temp = TempDir::new("loadcorrupt");
        for (name, contents) in [
            ("a.json", "{ this is not json"),
            ("b.json", ""),
            ("c.json", "\u{feff}{}"),
            ("d.json", "{\"a\": 1,}"),
        ] {
            let path = temp.file(name);
            std::fs::write(&path, contents).unwrap();
            assert_eq!(
                load_client_app_settings(&path),
                serde_json::json!({}),
                "{} should have fallen back",
                name
            );
        }
    }

    // ── write_client_app_settings ──────────────────────────────────────────

    #[test]
    fn write_client_app_settings_round_trips_through_load() {
        let temp = TempDir::new("write");
        let path = temp.file("ClientAppSettings.json");
        let settings = serde_json::json!({ "DFIntTaskSchedulerTargetFps": 240, "Keep": "me" });

        write_client_app_settings(&path, &settings).expect("write");

        assert_eq!(load_client_app_settings(&path), settings);
    }

    #[test]
    fn write_client_app_settings_reports_an_unwritable_path() {
        let temp = TempDir::new("writefail");
        // A path whose parent does not exist cannot be created implicitly.
        let path = temp.file("nope").join("ClientAppSettings.json");
        let err = write_client_app_settings(&path, &serde_json::json!({})).unwrap_err();
        assert!(
            err.starts_with("Failed to write ClientAppSettings.json"),
            "got {}",
            err
        );
    }

    // ── arquivo "somente leitura" (achado 4.9, 05/12/2026) ─────────────────

    #[allow(clippy::permissions_set_readonly_false)]
    fn set_read_only(path: &std::path::Path, read_only: bool) {
        let mut perms = std::fs::metadata(path).expect("meta").permissions();
        perms.set_readonly(read_only);
        std::fs::set_permissions(path, perms).expect("set perms");
    }

    fn is_read_only(path: &std::path::Path) -> bool {
        std::fs::metadata(path).expect("meta").permissions().readonly()
    }

    /// Tem quem deixa o XML do Roblox "somente leitura" para o jogo não mexer
    /// nas configurações. O launch tirava o atributo de ninguém e a gravação
    /// falhava inteira; agora grava e devolve o atributo.
    #[test]
    fn a_read_only_roblox_file_is_written_and_stays_read_only() {
        let temp = TempDir::new("readonly");
        let path = temp.file("GlobalBasicSettings_13.xml");
        std::fs::write(&path, "old").unwrap();
        set_read_only(&path, true);

        let result = replace_roblox_file(&path, b"new");
        let content = std::fs::read_to_string(&path).unwrap();
        let still_read_only = is_read_only(&path);
        set_read_only(&path, false); // o TempDir não apaga arquivo somente leitura

        result.expect("written");
        assert_eq!(content, "new");
        assert!(still_read_only, "the person's read-only flag comes back");
        assert!(!temp.file("GlobalBasicSettings_13.xml.multialt-tmp").exists(), "no side file left");
    }

    #[test]
    fn a_writable_roblox_file_stays_writable() {
        let temp = TempDir::new("writable");
        let path = temp.file("ClientAppSettings.json");
        std::fs::write(&path, "{}").unwrap();
        replace_roblox_file(&path, b"{\"a\":1}").expect("written");
        assert!(!is_read_only(&path));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":1}");
    }

    // ── o FPS vale pelo XML mesmo sem o JSON (achado 4.3, 05/12/2026) ──────

    /// O Roblox recusa o `DFIntTaskSchedulerTargetFps` ("Denied local
    /// configuration", visto neste PC em 28/10/2026 e no cliente 0.732 pelo
    /// ROROROblox): quem limita o FPS é o `FramerateCap` do XML. Uma falha no
    /// JSON (pasta da build sem permissão, arquivo preso) parava antes do XML,
    /// e o limite de FPS se perdia inteiro.
    #[test]
    fn the_fps_cap_reaches_the_xml_even_when_the_json_cannot_be_written() {
        let temp = TempDir::new("fps-xml");
        let xml = temp.file("GlobalBasicSettings_13.xml");
        std::fs::write(&xml, SAMPLE_XML).unwrap();
        let mut ledger = OverrideLedger::default();
        let files = RobloxSettingsFiles {
            json: &|| Err("Failed to create ClientSettings: denied".to_string()),
            xml: Some(xml.clone()),
            clients_open: &|| false,
        };

        let result = apply_runtime_client_settings_to(
            &files,
            Some(240),
            None,
            None,
            None,
            None,
            false,
            None,
            AccountSourced::default(),
            &FastFlagsSource::default(),
            &mut ledger,
        );

        let written = std::fs::read_to_string(&xml).unwrap();
        assert!(written.contains("<int name=\"FramerateCap\">240</int>"), "{written}");
        assert!(result.error.as_deref().unwrap_or("").contains("denied"), "the JSON failure is still reported");
    }

    /// Nit da auditoria (05/12/2026): com o JSON falhando e o XML gravado, o
    /// `Err` do JSON levava junto a tela cheia que o registro pôs de volta, e
    /// a alt abria sem saber que é "em janela".
    #[test]
    fn a_json_failure_keeps_the_windowed_value_the_ledger_put_back() {
        let mut ledger = OverrideLedger::default();
        let main = open_fullscreen(FULLSCREEN_XML, Some(true), None, FROM_ACCOUNT_WINDOW, true, &mut ledger);
        let temp = TempDir::new("fullscreen-json-fails");
        let xml = temp.file("GlobalBasicSettings_13.xml");
        std::fs::write(&xml, &main.xml).unwrap();
        let files = RobloxSettingsFiles {
            json: &|| Err("Failed to create ClientSettings: denied".to_string()),
            xml: Some(xml.clone()),
            clients_open: &|| true,
        };

        let applied = apply_runtime_client_settings_to(
            &files,
            None,
            None,
            None,
            None,
            None,
            false,
            None,
            AccountSourced::default(),
            &FastFlagsSource::default(),
            &mut ledger,
        );

        assert!(std::fs::read_to_string(&xml).unwrap().contains("<bool name=\"Fullscreen\">false</bool>"));
        assert_eq!(applied.fullscreen_from_ledger, Some(false), "the windowed value survives the JSON error");
        assert!(applied.error.as_deref().unwrap_or("").contains("denied"), "the JSON failure is still reported");
    }

    /// O Roblox só cria o `GlobalBasicSettings_13.xml` depois de fechar uma vez:
    /// antes disso (ou com o arquivo sem `UserGameSettings`) o launch não grava
    /// gráficos nem FPS. Isso era silencioso; agora o resultado diz por quê.
    #[test]
    fn a_missing_global_basic_settings_file_is_reported_in_the_apply_result() {
        let temp = TempDir::new("xml-missing");
        let absent = temp.file("GlobalBasicSettings_13.xml");
        let json = temp.file("ClientAppSettings.json");
        let json_path = json.clone();
        let mut ledger = OverrideLedger::default();
        let files = RobloxSettingsFiles {
            json: &move || Ok(json_path.clone()),
            xml: Some(absent.clone()),
            clients_open: &|| false,
        };
        let applied = apply_runtime_client_settings_to(
            &files, Some(144), None, None, None, None, false, None,
            AccountSourced::default(), &FastFlagsSource::default(), &mut ledger,
        );
        assert_eq!(applied.xml, XmlStatus::Missing);

        let empty = temp.file("Empty_13.xml");
        std::fs::write(&empty, "<roblox></roblox>").unwrap();
        let files = RobloxSettingsFiles { xml: Some(empty), ..files };
        let applied = apply_runtime_client_settings_to(
            &files, Some(144), None, None, None, None, false, None,
            AccountSourced::default(), &FastFlagsSource::default(), &mut ledger,
        );
        assert_eq!(applied.xml, XmlStatus::NoSection);
    }

    #[test]
    fn the_apply_result_names_the_json_it_wrote() {
        let temp = TempDir::new("json-written");
        let json = temp.file("ClientAppSettings.json");
        let json_path = json.clone();
        let mut ledger = OverrideLedger::default();
        let files = RobloxSettingsFiles {
            json: &move || Ok(json_path.clone()),
            xml: None,
            clients_open: &|| false,
        };
        let mut flags = serde_json::Map::new();
        flags.insert("FFlagDebugSkyGray".into(), serde_json::json!("True"));
        let applied = apply_runtime_client_settings_to(
            &files, None, None, None, None, None, false, Some(&flags),
            AccountSourced::default(), &FastFlagsSource::default(), &mut ledger,
        );
        assert_eq!(applied.json_written.as_deref(), Some(json.as_path()));
    }

    #[test]
    fn the_fps_cap_goes_to_both_files() {
        let temp = TempDir::new("fps-both");
        let xml = temp.file("GlobalBasicSettings_13.xml");
        let json = temp.file("ClientAppSettings.json");
        std::fs::write(&xml, SAMPLE_XML).unwrap();
        let json_path = json.clone();
        let mut ledger = OverrideLedger::default();
        let files = RobloxSettingsFiles {
            json: &move || Ok(json_path.clone()),
            xml: Some(xml.clone()),
            clients_open: &|| false,
        };

        let applied = apply_runtime_client_settings_to(
            &files,
            Some(144),
            None,
            None,
            None,
            None,
            false,
            None,
            AccountSourced::default(),
            &FastFlagsSource::default(),
            &mut ledger,
        );
        assert!(applied.error.is_none(), "both written: {:?}", applied.error);

        assert!(std::fs::read_to_string(&xml).unwrap().contains("<int name=\"FramerateCap\">144</int>"));
        assert_eq!(load_client_app_settings(&json)["DFIntTaskSchedulerTargetFps"], 144, "the FastFlag stays");
    }

    // ── merge_client_app_settings ──────────────────────────────────────────

    #[test]
    fn merge_sets_the_fps_cap_under_the_task_scheduler_key() {
        let mut settings = serde_json::json!({});
        merge_client_app_settings(&mut settings, Some(240), None);
        assert_eq!(settings["DFIntTaskSchedulerTargetFps"], 240);
        assert_eq!(settings.as_object().unwrap().len(), 1);
    }

    #[test]
    fn merge_overwrites_a_previous_fps_cap() {
        let mut settings = serde_json::json!({ "DFIntTaskSchedulerTargetFps": 60 });
        merge_client_app_settings(&mut settings, Some(144), None);
        assert_eq!(settings["DFIntTaskSchedulerTargetFps"], 144);
    }

    #[test]
    fn merge_preserves_keys_the_app_does_not_own() {
        let mut settings = serde_json::json!({
            "FFlagSomethingTheUserSet": "True",
            "DFIntUserTweak": 3,
            "NestedObject": { "a": 1 },
        });
        merge_client_app_settings(
            &mut settings,
            Some(120),
            Some(&flags(&[("DFFlagDebugSkyGray", serde_json::json!("True"))])),
        );

        assert_eq!(settings["FFlagSomethingTheUserSet"], "True");
        assert_eq!(settings["DFIntUserTweak"], 3);
        assert_eq!(settings["NestedObject"]["a"], 1);
        assert_eq!(settings["DFIntTaskSchedulerTargetFps"], 120);
        assert_eq!(settings["DFFlagDebugSkyGray"], "True");
    }

    #[test]
    fn merge_lets_incoming_fast_flags_win_over_existing_values() {
        let mut settings = serde_json::json!({ "DFIntRenderShadowIntensity": 9 });
        merge_client_app_settings(
            &mut settings,
            None,
            Some(&flags(&[("DFIntRenderShadowIntensity", serde_json::json!(0))])),
        );
        assert_eq!(settings["DFIntRenderShadowIntensity"], 0);
    }

    #[test]
    fn merge_with_nothing_to_apply_leaves_the_document_untouched() {
        let original = serde_json::json!({ "Keep": "me" });
        let mut settings = original.clone();
        merge_client_app_settings(&mut settings, None, None);
        assert_eq!(settings, original);
    }

    #[test]
    fn merge_with_an_empty_flag_map_only_applies_the_fps_cap() {
        let mut settings = serde_json::json!({ "Keep": "me" });
        merge_client_app_settings(&mut settings, Some(60), Some(&flags(&[])));
        assert_eq!(settings["Keep"], "me");
        assert_eq!(settings["DFIntTaskSchedulerTargetFps"], 60);
        assert_eq!(settings.as_object().unwrap().len(), 2);
    }

    #[test]
    fn merge_replaces_a_non_object_document_before_writing_fast_flags() {
        // A ClientAppSettings.json holding a valid but non-object JSON value
        // (an array, a string, ...) is discarded rather than merged into.
        for corrupt in [
            serde_json::json!([1, 2, 3]),
            serde_json::json!("a string"),
            serde_json::json!(42),
            serde_json::Value::Null,
        ] {
            let mut settings = corrupt.clone();
            merge_client_app_settings(
                &mut settings,
                None,
                Some(&flags(&[("DFFlagDebugSkyGray", serde_json::json!("True"))])),
            );
            assert_eq!(
                settings,
                serde_json::json!({ "DFFlagDebugSkyGray": "True" }),
                "starting from {:?}",
                corrupt
            );
        }
    }

    #[test]
    fn merge_writes_the_fps_cap_into_a_null_document() {
        // serde_json turns a Null into an object on keyed assignment, so the
        // "file held null" case still produces a usable document.
        let mut settings = serde_json::Value::Null;
        merge_client_app_settings(&mut settings, Some(75), None);
        assert_eq!(settings, serde_json::json!({ "DFIntTaskSchedulerTargetFps": 75 }));
    }

    #[test]
    fn merge_result_survives_a_write_and_reload() {
        let temp = TempDir::new("mergeroundtrip");
        let path = temp.file("ClientAppSettings.json");
        std::fs::write(&path, r#"{"FFlagMine":"True"}"#).unwrap();

        let mut settings = load_client_app_settings(&path);
        merge_client_app_settings(
            &mut settings,
            Some(360),
            Some(&flags(&[("FIntDebugForceMSAASamples", serde_json::json!(0))])),
        );
        write_client_app_settings(&path, &settings).unwrap();

        let reloaded = load_client_app_settings(&path);
        assert_eq!(reloaded["FFlagMine"], "True");
        assert_eq!(reloaded["DFIntTaskSchedulerTargetFps"], 360);
        assert_eq!(reloaded["FIntDebugForceMSAASamples"], 0);
    }

    // ── GlobalBasicSettings_13.xml helpers ─────────────────────────────────

    const SAMPLE_XML: &str = concat!(
        "<roblox>\n",
        "\t<Item class=\"Other\" referent=\"RBX0\">\n",
        "\t\t<Properties>\n",
        "\t\t\t<int name=\"FramerateCap\">30</int>\n",
        "\t\t</Properties>\n",
        "\t</Item>\n",
        "\t<Item class=\"UserGameSettings\" referent=\"RBX1\">\n",
        "\t\t<Properties>\n",
        "\t\t\t<int name=\"FramerateCap\">60</int>\n",
        "\t\t\t<float name=\"MasterVolume\">0.500000</float>\n",
        "\t\t</Properties>\n",
        "\t</Item>\n",
        "</roblox>\n"
    );


    // ── exceção de uma conta não vaza para a próxima ─────────────────────
    //
    // O `GlobalBasicSettings_13.xml` é um arquivo só. A conta principal com
    // exceção de qualidade gravava a dela, e a conta seguinte, sem exceção e sem
    // qualidade no perfil global, não reescrevia nada: abria com a qualidade da
    // principal. Relatado pelo dono em 30/09/2026.

    const USER_XML: &str = concat!(
        "<roblox>\n",
        "\t<Item class=\"UserGameSettings\" referent=\"RBX1\">\n",
        "\t\t<Properties>\n",
        "\t\t\t<int name=\"GraphicsQualityLevel\">3</int>\n",
        "\t\t\t<token name=\"SavedQualityLevel\">3</token>\n",
        "\t\t\t<int name=\"FramerateCap\">60</int>\n",
        "\t\t</Properties>\n",
        "\t</Item>\n",
        "</roblox>\n"
    );

    const FROM_ACCOUNT_GRAPHICS: AccountSourced = AccountSourced {
        fps: false,
        volume: false,
        graphics: true,
        window: false,
    };

    /// Uma abertura: o que a conta pede, e o que veio da exceção dela.
    fn open(
        xml: &str,
        graphics: Option<GraphicsQuality>,
        volume: Option<f32>,
        sourced: AccountSourced,
        ledger: &mut OverrideLedger,
    ) -> String {
        rewrite_global_basic_settings_guarded(xml, None, volume, graphics, None, None, false, sourced, false, ledger)
            .expect("bloco UserGameSettings")
            .xml
    }

    #[test]
    fn an_account_exception_does_not_leak_into_the_next_account() {
        let mut ledger = OverrideLedger::default();
        let main = open(USER_XML, Some(GraphicsQuality::Level(10)), None, FROM_ACCOUNT_GRAPHICS, &mut ledger);
        assert!(main.contains("<token name=\"SavedQualityLevel\">10</token>"));

        // A alt não tem exceção e o perfil global não fala de qualidade.
        let alt = open(&main, None, None, AccountSourced::default(), &mut ledger);
        assert!(alt.contains("<token name=\"SavedQualityLevel\">3</token>"), "{alt}");
        assert!(alt.contains("<int name=\"GraphicsQualityLevel\">3</int>"), "{alt}");
        // Propriedade que a exceção criou do nada some de novo.
        assert!(!alt.contains("QualityResetLevel"), "{alt}");
        assert!(!alt.contains("MaxQualityEnabled"), "{alt}");
        // O resto do arquivo fica como estava.
        assert!(alt.contains("<int name=\"FramerateCap\">60</int>"));
    }

    #[test]
    fn a_setting_the_player_changed_in_game_is_kept() {
        let mut ledger = OverrideLedger::default();
        let main = open(USER_XML, Some(GraphicsQuality::Level(10)), None, FROM_ACCOUNT_GRAPHICS, &mut ledger);
        // Depois do launch o jogador mudou a qualidade dentro do jogo: o Roblox
        // reescreveu o arquivo, e esse valor é dele, não da exceção.
        let changed = main.replace(
            "<token name=\"SavedQualityLevel\">10</token>",
            "<token name=\"SavedQualityLevel\">6</token>",
        );
        let alt = open(&changed, None, None, AccountSourced::default(), &mut ledger);
        assert!(alt.contains("<token name=\"SavedQualityLevel\">6</token>"), "{alt}");
    }

    #[test]
    fn the_global_profile_wins_over_a_leftover_exception() {
        let mut ledger = OverrideLedger::default();
        let main = open(USER_XML, Some(GraphicsQuality::Level(10)), None, FROM_ACCOUNT_GRAPHICS, &mut ledger);
        let alt = open(&main, Some(GraphicsQuality::Level(2)), None, AccountSourced::default(), &mut ledger);
        assert!(alt.contains("<token name=\"SavedQualityLevel\">2</token>"), "{alt}");
        // E a próxima sem nada fica com o global, não volta ao antigo.
        let next = open(&alt, None, None, AccountSourced::default(), &mut ledger);
        assert!(next.contains("<token name=\"SavedQualityLevel\">2</token>"), "{next}");
    }

    #[test]
    fn two_exceptions_in_a_row_still_restore_the_players_own_value() {
        let mut ledger = OverrideLedger::default();
        let a = open(USER_XML, Some(GraphicsQuality::Level(10)), None, FROM_ACCOUNT_GRAPHICS, &mut ledger);
        let b = open(&a, Some(GraphicsQuality::Level(5)), None, FROM_ACCOUNT_GRAPHICS, &mut ledger);
        let alt = open(&b, None, None, AccountSourced::default(), &mut ledger);
        assert!(alt.contains("<token name=\"SavedQualityLevel\">3</token>"), "{alt}");
    }

    #[test]
    fn a_volume_exception_that_created_the_property_removes_it_again() {
        let mut ledger = OverrideLedger::default();
        let volume = AccountSourced { volume: true, ..Default::default() };
        let main = open(USER_XML, None, Some(0.2), volume, &mut ledger);
        assert!(main.contains("MasterVolume"));
        let alt = open(&main, None, None, AccountSourced::default(), &mut ledger);
        assert!(!alt.contains("MasterVolume"), "{alt}");
        assert!(ledger.is_empty());
    }

    #[test]
    fn the_fps_exception_in_client_app_settings_does_not_leak_either() {
        let mut ledger = OverrideLedger::default();
        let mut main = serde_json::json!({ "Keep": "me" });
        merge_client_app_settings_guarded(&mut main, Some(240), None, true, "C:/v1", &mut ledger);
        assert_eq!(main["DFIntTaskSchedulerTargetFps"], 240);

        let mut alt = main.clone();
        merge_client_app_settings_guarded(&mut alt, None, None, false, "C:/v1", &mut ledger);
        assert!(alt.get("DFIntTaskSchedulerTargetFps").is_none(), "{alt}");
        assert_eq!(alt["Keep"], "me");
    }

    // ── FastFlags por conta (13/11/2026) ───────────────────────────────────
    //
    // O `ClientAppSettings.json` é um arquivo por pasta de versão, reescrito
    // antes de cada conta. A conta pode desligar as FastFlags só para ela
    // (`off`) ou pôr as próprias por cima das globais (`custom`).

    /// Uma abertura no JSON, como o launch faz: anota no diário da devolução
    /// (`RestoreJournal`) o que mudou, igual a `record_roblox_settings_change`.
    fn open_json(
        doc: &serde_json::Value,
        fast_flags: Option<&serde_json::Map<String, serde_json::Value>>,
        source: &FastFlagsSource,
        ledger: &mut OverrideLedger,
        journal: &mut RestoreJournal,
    ) -> serde_json::Value {
        let before = serde_json::to_string(doc).unwrap();
        let mut out = doc.clone();
        merge_client_app_settings_for_launch(
            &mut out, None, fast_flags, false, source, "C:/v1", ledger, Some(journal),
        );
        let after = serde_json::to_string(&out).unwrap();
        journal.record("C:/v1", SettingsFileKind::Json, Some(&before), Some(&after), None);
        out
    }

    fn from_account(keys: &[&str]) -> FastFlagsSource {
        FastFlagsSource {
            from_account: keys.iter().map(|k| k.to_string()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn an_account_with_fast_flags_off_launches_without_the_flags_the_app_wrote() {
        let mut ledger = OverrideLedger::default();
        let mut journal = RestoreJournal::default();
        // O que a pessoa tinha antes de o app mexer: uma chave dela e um valor
        // dela numa FastFlag que o perfil global também escreve.
        let user = serde_json::json!({ "MyOwnKey": 1, "FIntDebugForceMSAASamples": "4" });
        let global = flags(&[
            ("FIntDebugForceMSAASamples", serde_json::json!("0")),
            ("FFlagDebugSkyGray", serde_json::json!("True")),
        ]);
        let main = open_json(&user, Some(&global), &FastFlagsSource::default(), &mut ledger, &mut journal);
        assert_eq!(main["FFlagDebugSkyGray"], "True");

        let off = FastFlagsSource { off: true, ..Default::default() };
        let alt = open_json(&main, None, &off, &mut ledger, &mut journal);
        // Sem as FastFlags do app, com o que a pessoa tinha antes.
        assert!(alt.get("FFlagDebugSkyGray").is_none(), "{alt}");
        assert_eq!(alt["FIntDebugForceMSAASamples"], "4", "{alt}");
        assert_eq!(alt["MyOwnKey"], 1, "{alt}");
    }

    #[test]
    fn fast_flags_off_keeps_a_value_the_person_changed_after_the_app() {
        let mut ledger = OverrideLedger::default();
        let mut journal = RestoreJournal::default();
        let global = flags(&[("FFlagDebugSkyGray", serde_json::json!("True"))]);
        let main = open_json(&serde_json::json!({}), Some(&global), &FastFlagsSource::default(), &mut ledger, &mut journal);
        // A pessoa editou o arquivo à mão depois: o valor é dela, não do app.
        let mut edited = main.clone();
        edited["FFlagDebugSkyGray"] = serde_json::json!("False");
        let off = FastFlagsSource { off: true, ..Default::default() };
        let alt = open_json(&edited, None, &off, &mut ledger, &mut journal);
        assert_eq!(alt["FFlagDebugSkyGray"], "False", "{alt}");
    }

    #[test]
    fn fast_flags_off_leaves_the_fps_cap_to_the_fps_setting() {
        let mut ledger = OverrideLedger::default();
        let mut journal = RestoreJournal::default();
        let before = serde_json::json!({});
        let mut main = before.clone();
        merge_client_app_settings_for_launch(
            &mut main, Some(144), None, false, &FastFlagsSource::default(), "C:/v1", &mut ledger, Some(&journal),
        );
        journal.record(
            "C:/v1",
            SettingsFileKind::Json,
            Some(&before.to_string()),
            Some(&main.to_string()),
            None,
        );
        let off = FastFlagsSource { off: true, ..Default::default() };
        let mut alt = main.clone();
        merge_client_app_settings_for_launch(&mut alt, Some(144), None, false, &off, "C:/v1", &mut ledger, Some(&journal));
        assert_eq!(alt["DFIntTaskSchedulerTargetFps"], 144);
    }

    #[test]
    fn an_account_flag_does_not_leak_into_the_next_account() {
        let mut ledger = OverrideLedger::default();
        let mut journal = RestoreJournal::default();
        let user = serde_json::json!({ "MyOwnKey": 1 });
        let global = flags(&[("FIntDebugForceMSAASamples", serde_json::json!("0"))]);
        // A principal: global + a dela por cima (céu cinza e MSAA diferente).
        let main_flags = flags(&[
            ("FIntDebugForceMSAASamples", serde_json::json!("8")),
            ("FFlagDebugSkyGray", serde_json::json!("True")),
        ]);
        let main = open_json(
            &user,
            Some(&main_flags),
            &from_account(&["FIntDebugForceMSAASamples", "FFlagDebugSkyGray"]),
            &mut ledger,
            &mut journal,
        );
        assert_eq!(main["FIntDebugForceMSAASamples"], "8");

        // A alt segue o global: o MSAA volta ao global e o céu cinza some.
        let alt = open_json(&main, Some(&global), &FastFlagsSource::default(), &mut ledger, &mut journal);
        assert_eq!(alt["FIntDebugForceMSAASamples"], "0", "{alt}");
        assert!(alt.get("FFlagDebugSkyGray").is_none(), "{alt}");
        assert_eq!(alt["MyOwnKey"], 1);
    }

    #[test]
    fn a_profile_with_its_own_client_app_settings_file_is_left_as_copied() {
        let mut ledger = OverrideLedger::default();
        let mut journal = RestoreJournal::default();
        let main_flags = flags(&[("FFlagDebugSkyGray", serde_json::json!("True"))]);
        open_json(&serde_json::json!({}), Some(&main_flags), &from_account(&["FFlagDebugSkyGray"]), &mut ledger, &mut journal);

        // O arquivo próprio do perfil foi copiado por cima e, por acaso, tem a
        // mesma chave com o mesmo valor: ele decide, e nada é desfeito.
        let copied = serde_json::json!({ "FFlagDebugSkyGray": "True" });
        let replaced = FastFlagsSource { file_replaced: true, ..Default::default() };
        let alt = open_json(&copied, None, &replaced, &mut ledger, &mut journal);
        assert_eq!(alt, copied);
        let next = open_json(&alt, None, &FastFlagsSource::default(), &mut ledger, &mut journal);
        assert_eq!(next, copied);
    }

    // ── grupo da janela (Fullscreen, StartMaximized, StartScreenSize) ──────
    //
    // O cenário do dono (03/10/2026): perfil global 520x420, exceção da conta
    // principal 1000x1000. O XML é um arquivo só.

    const WINDOW_XML: &str = concat!(
        "<roblox>\n",
        "\t<Item class=\"UserGameSettings\" referent=\"RBX1\">\n",
        "\t\t<Properties>\n",
        "\t\t\t<int name=\"FramerateCap\">60</int>\n",
        "\t\t\t<Vector2 name=\"StartScreenSize\">\n\t\t\t\t<X>640</X>\n\t\t\t\t<Y>480</Y>\n\t\t\t</Vector2>\n",
        "\t\t</Properties>\n",
        "\t</Item>\n",
        "</roblox>\n"
    );

    const FROM_ACCOUNT_WINDOW: AccountSourced = AccountSourced {
        fps: false,
        volume: false,
        graphics: false,
        window: true,
    };

    fn open_window(
        xml: &str,
        size: Option<(u32, u32)>,
        sourced: AccountSourced,
        ledger: &mut OverrideLedger,
    ) -> String {
        rewrite_global_basic_settings_guarded(xml, None, None, None, None, size, false, sourced, false, ledger)
            .expect("bloco UserGameSettings")
            .xml
    }

    fn screen_size(xml: &str) -> (u32, u32) {
        let (start, end) = property_range(xml, "StartScreenSize").expect("StartScreenSize");
        let block = &xml[start..end];
        let read = |tag: &str| -> u32 {
            let open = format!("<{tag}>");
            let at = block.find(&open).expect("eixo") + open.len();
            let close = block[at..].find('<').expect("fim do eixo");
            block[at..at + close].parse().expect("número")
        };
        (read("X"), read("Y"))
    }

    #[test]
    fn the_global_window_size_replaces_the_main_accounts_exception() {
        let mut ledger = OverrideLedger::default();
        let main = open_window(WINDOW_XML, Some((1000, 1000)), FROM_ACCOUNT_WINDOW, &mut ledger);
        assert_eq!(screen_size(&main), (1000, 1000));

        let alt = open_window(&main, Some((520, 420)), AccountSourced::default(), &mut ledger);
        assert_eq!(screen_size(&alt), (520, 420));
        // O global escreveu o valor dele: o da exceção não precisa mais voltar.
        assert!(ledger.is_empty(), "{ledger:?}");
    }

    #[test]
    fn a_window_size_exception_does_not_leak_into_an_account_without_a_size() {
        let mut ledger = OverrideLedger::default();
        let main = open_window(WINDOW_XML, Some((1000, 1000)), FROM_ACCOUNT_WINDOW, &mut ledger);

        let alt = open_window(&main, None, AccountSourced::default(), &mut ledger);
        assert_eq!(screen_size(&alt), (640, 480), "{alt}");
        // `Fullscreen`/`StartMaximized` foram criados pela exceção e saem junto.
        assert!(!alt.contains("Fullscreen"), "{alt}");
        assert!(!alt.contains("StartMaximized"), "{alt}");
        assert!(ledger.is_empty(), "{ledger:?}");
    }

    /// "Janela maximizada" (14/11/2026): `Fullscreen=false` e
    /// `StartMaximized=true`, sem tamanho. A conta seguinte, sem exceção, volta
    /// ao XML de antes — a maximizada não vaza.
    #[test]
    fn a_maximized_exception_opens_maximized_and_does_not_leak() {
        let mut ledger = OverrideLedger::default();
        let main = rewrite_global_basic_settings_guarded(
            WINDOW_XML,
            None,
            None,
            None,
            Some(false),
            None,
            true,
            FROM_ACCOUNT_WINDOW,
            false,
            &mut ledger,
        )
        .expect("bloco UserGameSettings")
        .xml;
        assert!(main.contains("<bool name=\"Fullscreen\">false</bool>"), "{main}");
        assert!(main.contains("<bool name=\"StartMaximized\">true</bool>"), "{main}");
        assert_eq!(screen_size(&main), (640, 480));

        let alt = open_window(&main, None, AccountSourced::default(), &mut ledger);
        assert!(!alt.contains("StartMaximized"), "{alt}");
        assert!(!alt.contains("Fullscreen"), "{alt}");
        assert!(ledger.is_empty(), "{ledger:?}");
    }

    #[test]
    fn rewrite_global_basic_settings_never_maximizes_a_fullscreen_request() {
        let out = rewrite_global_basic_settings(SAMPLE_XML, None, None, None, Some(true), None, true)
            .expect("bloco UserGameSettings");
        assert!(out.contains("<bool name=\"Fullscreen\">true</bool>"));
        assert!(out.contains("<bool name=\"StartMaximized\">false</bool>"));
    }

    #[test]
    fn a_window_the_player_resized_in_game_keeps_its_size() {
        let mut ledger = OverrideLedger::default();
        let main = open_window(WINDOW_XML, Some((1000, 1000)), FROM_ACCOUNT_WINDOW, &mut ledger);
        // O cliente da principal regravou o XML com o tamanho que o jogador deu
        // à janela: é dele, não da exceção.
        let resized = main.replace("<X>1000</X>", "<X>1200</X>");

        let alt = open_window(&resized, None, AccountSourced::default(), &mut ledger);
        assert_eq!(screen_size(&alt), (1200, 1000), "{alt}");
    }

    #[test]
    fn two_window_exceptions_in_a_row_still_restore_the_original_size() {
        let mut ledger = OverrideLedger::default();
        let a = open_window(WINDOW_XML, Some((1000, 1000)), FROM_ACCOUNT_WINDOW, &mut ledger);
        let b = open_window(&a, Some((800, 600)), FROM_ACCOUNT_WINDOW, &mut ledger);
        assert_eq!(screen_size(&b), (800, 600));

        let alt = open_window(&b, None, AccountSourced::default(), &mut ledger);
        assert_eq!(screen_size(&alt), (640, 480), "{alt}");
    }

    #[test]
    fn a_window_exception_leaves_the_other_groups_alone() {
        let mut ledger = OverrideLedger::default();
        let main = open_window(WINDOW_XML, Some((1000, 1000)), FROM_ACCOUNT_WINDOW, &mut ledger);
        assert!(main.contains("<int name=\"FramerateCap\">60</int>"));
        assert!(ledger.entries.keys().all(|k| WINDOW_PROPS.iter().any(|p| k == &format!("xml:{p}"))));
    }

    // ── tela cheia de uma exceção (03/10/2026) ─────────────────────────────
    //
    // A principal com "Tela: cheia" grava `Fullscreen=true`. A alt sem exceção
    // (e sem tamanho no perfil global) tem o valor do jogador de volta — mas o
    // cliente da principal, aberto, regrava `Fullscreen=true` no arquivo, e a
    // segunda alt não tinha mais registro para desfazer: abria em tela cheia.

    const FULLSCREEN_XML: &str = concat!(
        "<roblox>\n",
        "\t<Item class=\"UserGameSettings\" referent=\"RBX1\">\n",
        "\t\t<Properties>\n",
        "\t\t\t<bool name=\"Fullscreen\">false</bool>\n",
        "\t\t\t<bool name=\"StartMaximized\">false</bool>\n",
        "\t\t\t<Vector2 name=\"StartScreenSize\">\n\t\t\t\t<X>640</X>\n\t\t\t\t<Y>480</Y>\n\t\t\t</Vector2>\n",
        "\t\t</Properties>\n",
        "\t</Item>\n",
        "</roblox>\n"
    );

    fn open_fullscreen(
        xml: &str,
        fullscreen: Option<bool>,
        size: Option<(u32, u32)>,
        sourced: AccountSourced,
        clients_open: bool,
        ledger: &mut OverrideLedger,
    ) -> GuardedRewrite {
        rewrite_global_basic_settings_guarded(
            xml, None, None, None, fullscreen, size, false, sourced, clients_open, ledger,
        )
        .expect("bloco UserGameSettings")
    }

    /// O cliente da principal regravou o arquivo com a tela cheia dele.
    fn main_client_saves_fullscreen(xml: &str) -> String {
        xml.replace(
            "<bool name=\"Fullscreen\">false</bool>",
            "<bool name=\"Fullscreen\">true</bool>",
        )
    }

    #[test]
    fn a_fullscreen_exception_does_not_leak_into_the_next_account() {
        let mut ledger = OverrideLedger::default();
        let main = open_fullscreen(FULLSCREEN_XML, Some(true), None, FROM_ACCOUNT_WINDOW, true, &mut ledger);
        assert!(main.xml.contains("<bool name=\"Fullscreen\">true</bool>"));

        let alt = open_fullscreen(&main.xml, None, None, AccountSourced::default(), true, &mut ledger);
        assert!(alt.xml.contains("<bool name=\"Fullscreen\">false</bool>"), "{}", alt.xml);
        // O launch fica sabendo que esta conta é "em janela" — é o que manda a
        // conferência pelo PID tirar a tela cheia que o arquivo ainda der.
        assert_eq!(alt.fullscreen_from_ledger, Some(false));
    }

    #[test]
    fn while_the_fullscreen_account_is_open_every_alt_gets_the_windowed_value_back() {
        let mut ledger = OverrideLedger::default();
        let main = open_fullscreen(FULLSCREEN_XML, Some(true), None, FROM_ACCOUNT_WINDOW, true, &mut ledger);
        let alt1 = open_fullscreen(&main.xml, None, None, AccountSourced::default(), true, &mut ledger);

        let resaved = main_client_saves_fullscreen(&alt1.xml);
        let alt2 = open_fullscreen(&resaved, None, None, AccountSourced::default(), true, &mut ledger);
        assert!(alt2.xml.contains("<bool name=\"Fullscreen\">false</bool>"), "{}", alt2.xml);
        assert_eq!(alt2.fullscreen_from_ledger, Some(false));
    }

    /// O arquivo ainda está com o valor que a alt anterior pôs de volta: nada a
    /// reescrever, mas o cliente da principal pode regravar antes de esta alt
    /// ler — o launch continua sabendo que ela é "em janela".
    #[test]
    fn a_value_already_put_back_still_reports_the_account_as_windowed() {
        let mut ledger = OverrideLedger::default();
        let main = open_fullscreen(FULLSCREEN_XML, Some(true), None, FROM_ACCOUNT_WINDOW, true, &mut ledger);
        let alt1 = open_fullscreen(&main.xml, None, None, AccountSourced::default(), true, &mut ledger);
        let alt2 = open_fullscreen(&alt1.xml, None, None, AccountSourced::default(), true, &mut ledger);
        assert_eq!(alt2.xml, alt1.xml);
        assert_eq!(alt2.fullscreen_from_ledger, Some(false));
        assert!(!ledger.is_empty());
    }

    /// Com nenhum cliente aberto, o cliente da exceção já fechou: o registro é
    /// consumido como antes, e o que o arquivo tiver depois é do jogador.
    #[test]
    fn with_no_client_open_the_fullscreen_entry_is_consumed_as_before() {
        let mut ledger = OverrideLedger::default();
        let main = open_fullscreen(FULLSCREEN_XML, Some(true), None, FROM_ACCOUNT_WINDOW, true, &mut ledger);
        let alt1 = open_fullscreen(&main.xml, None, None, AccountSourced::default(), false, &mut ledger);
        assert!(alt1.xml.contains("<bool name=\"Fullscreen\">false</bool>"));
        assert!(ledger.is_empty(), "{ledger:?}");

        // O jogador pôs tela cheia dentro do jogo, sem exceção nenhuma: fica.
        let own = main_client_saves_fullscreen(&alt1.xml);
        let later = open_fullscreen(&own, None, None, AccountSourced::default(), false, &mut ledger);
        assert!(later.xml.contains("<bool name=\"Fullscreen\">true</bool>"));
        assert_eq!(later.fullscreen_from_ledger, None);
    }

    /// O jogador já jogava em tela cheia: o valor dele volta, e é tela cheia.
    #[test]
    fn a_players_own_fullscreen_comes_back_as_fullscreen() {
        let mut ledger = OverrideLedger::default();
        let own = main_client_saves_fullscreen(FULLSCREEN_XML);
        let main = open_fullscreen(&own, Some(true), None, FROM_ACCOUNT_WINDOW, true, &mut ledger);
        let alt = open_fullscreen(&main.xml, None, None, AccountSourced::default(), true, &mut ledger);
        assert!(alt.xml.contains("<bool name=\"Fullscreen\">true</bool>"));
        assert_eq!(alt.fullscreen_from_ledger, Some(true));
    }

    /// Sem exceção nenhuma no caminho, o app não fala nada sobre tela cheia.
    #[test]
    fn without_an_exception_the_ledger_reports_nothing() {
        let mut ledger = OverrideLedger::default();
        let own = main_client_saves_fullscreen(FULLSCREEN_XML);
        let alt = open_fullscreen(&own, None, None, AccountSourced::default(), true, &mut ledger);
        assert_eq!(alt.xml, own);
        assert_eq!(alt.fullscreen_from_ledger, None);
    }

    /// O cenário do dono: perfil global 520x420. O global escreve
    /// `Fullscreen=false` para a alt a cada abertura, mesmo com a principal
    /// regravando `true` no meio.
    #[test]
    fn the_global_window_size_writes_windowed_for_every_alt() {
        let mut ledger = OverrideLedger::default();
        let main = open_fullscreen(FULLSCREEN_XML, Some(true), None, FROM_ACCOUNT_WINDOW, true, &mut ledger);
        let alt1 = open_fullscreen(&main.xml, None, Some((520, 420)), AccountSourced::default(), true, &mut ledger);
        assert!(alt1.xml.contains("<bool name=\"Fullscreen\">false</bool>"));

        let resaved = main_client_saves_fullscreen(&alt1.xml);
        let alt2 = open_fullscreen(&resaved, None, Some((520, 420)), AccountSourced::default(), true, &mut ledger);
        assert!(alt2.xml.contains("<bool name=\"Fullscreen\">false</bool>"), "{}", alt2.xml);
        assert_eq!(screen_size(&alt2.xml), (520, 420));
    }

    #[test]
    fn the_override_ledger_survives_a_restart() {
        let mut ledger = OverrideLedger::default();
        open(USER_XML, Some(GraphicsQuality::Level(10)), None, FROM_ACCOUNT_GRAPHICS, &mut ledger);
        let json = serde_json::to_string(&ledger).unwrap();
        let back: OverrideLedger = serde_json::from_str(&json).unwrap();
        assert_eq!(back, ledger);
    }

    // ── rewrite_global_basic_settings: tela cheia e qualidade automática ────

    #[test]
    fn rewrite_global_basic_settings_asks_for_fullscreen() {
        let out = rewrite_global_basic_settings(SAMPLE_XML, None, None, None, Some(true), None, false)
            .expect("bloco UserGameSettings");
        assert!(out.contains("<bool name=\"Fullscreen\">true</bool>"));
        assert!(out.contains("<bool name=\"StartMaximized\">false</bool>"));
        // Tela cheia não carrega um tamanho de janela atrás.
        assert!(!out.contains("StartScreenSize"));
    }

    #[test]
    fn rewrite_global_basic_settings_keeps_fullscreen_when_a_size_comes_along() {
        // O tamanho continua gravado (serve para quando o jogador sair da tela
        // cheia), mas quem pediu tela cheia não pode receber Fullscreen=false.
        let out = rewrite_global_basic_settings(
            SAMPLE_XML,
            None,
            None,
            None,
            Some(true),
            Some((1920, 1080)),
            false,
        )
        .expect("bloco UserGameSettings");
        assert!(out.contains("<bool name=\"Fullscreen\">true</bool>"));
        assert!(out.contains("StartScreenSize"));
    }

    #[test]
    fn rewrite_global_basic_settings_still_windows_a_plain_size_request() {
        // Comportamento antigo: pedir um tamanho sem falar de tela cheia abre em
        // janela. Sem isto, 1280x720 abriria em tela cheia do mesmo jeito.
        let out =
            rewrite_global_basic_settings(SAMPLE_XML, None, None, None, None, Some((1280, 720)), false)
                .expect("bloco UserGameSettings");
        assert!(out.contains("<bool name=\"Fullscreen\">false</bool>"));
        assert!(out.contains("<bool name=\"StartMaximized\">false</bool>"));
    }

    #[test]
    fn rewrite_global_basic_settings_leaves_fullscreen_alone_when_nobody_asked() {
        let out = rewrite_global_basic_settings(SAMPLE_XML, Some(240), None, None, None, None, false)
            .expect("bloco UserGameSettings");
        assert!(out.contains("<int name=\"FramerateCap\">240</int>"));
        assert!(!out.contains("Fullscreen"));
        assert!(!out.contains("StartMaximized"));
    }

    #[test]
    fn rewrite_global_basic_settings_writes_automatic_quality_as_the_zero_token() {
        let out = rewrite_global_basic_settings(
            SAMPLE_XML,
            None,
            None,
            Some(GraphicsQuality::Automatic),
            None,
            None,
            false,
        )
        .expect("bloco UserGameSettings");
        assert!(out.contains("<token name=\"SavedQualityLevel\">0</token>"));
        assert!(out.contains("<bool name=\"MaxQualityEnabled\">false</bool>"));
        // O nível manual guardado não é mexido: o cliente o ignora enquanto o
        // token é 0, e sobrescrevê-lo com 1 daria a pior qualidade quando o
        // jogador voltasse para o modo manual.
        assert!(!out.contains("GraphicsQualityLevel"));
        assert!(!out.contains("QualityResetLevel"));
    }

    #[test]
    fn rewrite_global_basic_settings_writes_a_fixed_quality_level() {
        let out = rewrite_global_basic_settings(
            SAMPLE_XML,
            None,
            None,
            Some(GraphicsQuality::Level(7)),
            None,
            None,
            false,
        )
        .expect("bloco UserGameSettings");
        assert!(out.contains("<int name=\"GraphicsQualityLevel\">7</int>"));
        assert!(out.contains("<token name=\"SavedQualityLevel\">7</token>"));
        assert!(out.contains("<int name=\"QualityResetLevel\">7</int>"));
    }

    #[test]
    fn rewrite_global_basic_settings_returns_none_without_the_user_game_settings_item() {
        let xml = "<roblox>\n\t<Item class=\"Other\"><Properties></Properties></Item>\n</roblox>\n";
        assert!(rewrite_global_basic_settings(xml, Some(240), None, None, Some(true), None, false).is_none());
    }

    #[test]
    fn find_user_game_settings_properties_range_selects_the_right_item() {
        let (start, end) = find_user_game_settings_properties_range(SAMPLE_XML).expect("range");
        let props = &SAMPLE_XML[start..end];
        assert!(props.contains("MasterVolume"));
        assert!(props.contains("<int name=\"FramerateCap\">60</int>"));
        // The decoy Item that comes first must not be part of the range.
        assert!(!props.contains("<int name=\"FramerateCap\">30</int>"));
    }

    #[test]
    fn find_user_game_settings_properties_range_returns_none_when_the_item_is_absent() {
        assert!(find_user_game_settings_properties_range("").is_none());
        assert!(find_user_game_settings_properties_range("<roblox></roblox>").is_none());
        // Class present but no enclosing <Item>.
        assert!(find_user_game_settings_properties_range("class=\"UserGameSettings\"").is_none());
        // <Item> present but no <Properties> block.
        assert!(find_user_game_settings_properties_range(
            "<Item class=\"UserGameSettings\"></Item>"
        )
        .is_none());
    }

    #[test]
    fn upsert_scalar_property_replaces_an_existing_value_in_place() {
        let mut props = String::from("\t\t\t<int name=\"FramerateCap\">60</int>\n");
        upsert_scalar_property(&mut props, "int", "FramerateCap", "240");
        assert_eq!(props, "\t\t\t<int name=\"FramerateCap\">240</int>\n");
    }

    #[test]
    fn upsert_scalar_property_appends_when_the_property_is_missing() {
        let mut props = String::from("\t\t\t<int name=\"Other\">1</int>\n");
        upsert_scalar_property(&mut props, "bool", "Fullscreen", "false");
        assert!(props.contains("<int name=\"Other\">1</int>"));
        assert!(props.contains("<bool name=\"Fullscreen\">false</bool>"));
        assert!(props.ends_with('\n'));
    }

    #[test]
    fn upsert_scalar_property_adds_a_newline_before_appending_to_an_unterminated_block() {
        let mut props = String::from("<int name=\"Other\">1</int>");
        upsert_scalar_property(&mut props, "bool", "Fullscreen", "false");
        assert!(props.starts_with("<int name=\"Other\">1</int>\n"));
        assert!(props.contains("<bool name=\"Fullscreen\">false</bool>"));
    }

    #[test]
    fn upsert_scalar_property_only_touches_the_matching_tag_and_name() {
        let mut props = String::from(
            "\t\t\t<int name=\"FramerateCap\">60</int>\n\t\t\t<float name=\"FramerateCap\">1.0</float>\n",
        );
        upsert_scalar_property(&mut props, "float", "FramerateCap", "2.500000");
        assert!(props.contains("<int name=\"FramerateCap\">60</int>"));
        assert!(props.contains("<float name=\"FramerateCap\">2.500000</float>"));
    }

    #[test]
    fn upsert_vector2_property_replaces_an_existing_block() {
        let mut props = String::from(
            "\t\t\t<Vector2 name=\"StartScreenSize\">\n\t\t\t\t<X>800</X>\n\t\t\t\t<Y>600</Y>\n\t\t\t</Vector2>\n",
        );
        upsert_vector2_property(&mut props, "StartScreenSize", 1280, 720);
        assert!(props.contains("<X>1280</X>"));
        assert!(props.contains("<Y>720</Y>"));
        assert!(!props.contains("<X>800</X>"));
        assert_eq!(props.matches("<Vector2 name=\"StartScreenSize\">").count(), 1);
    }

    #[test]
    fn upsert_vector2_property_appends_when_missing() {
        let mut props = String::from("\t\t\t<int name=\"Other\">1</int>\n");
        upsert_vector2_property(&mut props, "StartScreenSize", 1920, 1080);
        assert!(props.contains("<Vector2 name=\"StartScreenSize\">"));
        assert!(props.contains("<X>1920</X>"));
        assert!(props.contains("<Y>1080</Y>"));
        assert!(props.contains("</Vector2>"));
    }

    // ── copy_custom_client_settings: only the branches that reject early ───

    #[test]
    fn copy_custom_client_settings_rejects_a_missing_path() {
        let temp = TempDir::new("copymissing");
        let err =
            copy_custom_client_settings(None, temp.file("nope.json").to_str().unwrap()).unwrap_err();
        assert_eq!(err, "Custom ClientAppSettings.json path does not exist");
    }

    #[test]
    fn copy_custom_client_settings_rejects_a_file_that_is_not_valid_json() {
        // Rejected before the real Roblox folder is ever resolved, so this is
        // safe to exercise in a unit test.
        let temp = TempDir::new("copybad");
        let path = temp.file("custom.json");
        std::fs::write(&path, "{ not json at all").unwrap();

        let err = copy_custom_client_settings(None, path.to_str().unwrap()).unwrap_err();
        assert!(
            err.starts_with("Custom settings file is not valid JSON"),
            "got {}",
            err
        );
    }
}

/// Decisões da reescrita B04 (docs/gpl-rewrite/specs/B04-versions-windows-optimization.md,
/// "Decisões (16/11/2026)"): D10 (arquivos do Roblox e o registro gravados com
/// troca atômica), D11 (sem linha só de tabulação no XML) e D12 (maximizada não
/// grava tamanho).
#[cfg(test)]
mod b04_decision_client_settings_tests {
    use super::*;

    const XML: &str = concat!(
        "<roblox>\n",
        "\t<Item class=\"UserGameSettings\" referent=\"RBX1\">\n",
        "\t\t<Properties>\n",
        "\t\t\t<int name=\"FramerateCap\">60</int>\n",
        "\t\t</Properties>\n",
        "\t</Item>\n",
        "</roblox>\n"
    );

    fn has_tab_only_line(text: &str) -> bool {
        text.lines().any(|line| !line.is_empty() && line.chars().all(|c| c == '\t' || c == ' '))
    }

    #[test]
    fn d10_writes_go_through_a_side_file_and_a_swap() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!("b04-d10-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("ClientAppSettings.json");
        std::fs::write(&file, "{\"Mine\":1}").unwrap();
        write_client_app_settings(&file, &serde_json::json!({ "Mine": 1, "DFIntTaskSchedulerTargetFps": 90 })).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"DFIntTaskSchedulerTargetFps":90,"Mine":1}"#);
        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["ClientAppSettings.json".to_string()], "no side file is left behind");
        let _ = std::fs::remove_dir_all(&dir);

        // As três gravações (JSON, XML e registro) passam pela troca; a escrita
        // direta só existe como reserva dentro dela.
        let source = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/platform/windows/client_settings.rs"),
        )
        .unwrap()
        .replace("\r\n", "\n");
        let production = &source[..source.find("#[cfg(test)]\nmod win_client_settings_tests").unwrap()];
        assert_eq!(production.matches("std::fs::write(").count(), 1, "only the fallback writes in place");
        assert!(production.matches("replace_roblox_file(").count() >= 5);
    }

    #[test]
    fn d11_an_added_property_keeps_the_closing_tag_indented() {
        let out = rewrite_global_basic_settings(XML, None, Some(0.5), None, Some(true), None, false).unwrap();
        assert!(!has_tab_only_line(&out), "{out:?}");
        assert!(out.contains("\t\t\t<float name=\"MasterVolume\">0.500000</float>\n"), "{out:?}");
        assert!(out.contains("\t\t\t<bool name=\"StartMaximized\">false</bool>\n\t\t</Properties>\n"), "{out:?}");

        // O registro de exceções devolve uma propriedade que tinha saído: a
        // mesma linha arrumada.
        let mut ledger = OverrideLedger::default();
        let volume = AccountSourced { volume: true, ..Default::default() };
        let with_volume = rewrite_global_basic_settings(XML, None, Some(0.3), None, None, None, false).unwrap();
        let main = rewrite_global_basic_settings_guarded(&with_volume, None, Some(0.9), None, None, None, false, volume, false, &mut ledger)
            .unwrap()
            .xml;
        let alt = rewrite_global_basic_settings_guarded(&main, None, None, None, None, None, false, AccountSourced::default(), false, &mut ledger)
            .unwrap()
            .xml;
        assert!(alt.contains("<float name=\"MasterVolume\">0.300000</float>"), "{alt:?}");
        assert!(!has_tab_only_line(&alt), "{alt:?}");
    }

    #[test]
    fn d12_a_maximized_window_never_gets_a_size() {
        let out = rewrite_global_basic_settings(XML, None, None, None, None, Some((1280, 720)), true).unwrap();
        assert!(out.contains("<bool name=\"StartMaximized\">true</bool>"));
        assert!(!out.contains("StartScreenSize"), "{out:?}");
        // Tela cheia vence a maximizada, e o tamanho continua indo junto dela.
        let full = rewrite_global_basic_settings(XML, None, None, None, Some(true), Some((1280, 720)), true).unwrap();
        assert!(full.contains("<bool name=\"Fullscreen\">true</bool>"));
        assert!(full.contains("StartScreenSize"));
    }
}

// Contrato do lote B04 (docs/gpl-rewrite/specs/B04-versions-windows-optimization.md, §12).
#[cfg(test)]
#[path = "__contract__/b04_client_settings_contract_tests.rs"]
mod b04_client_settings_contract_tests;

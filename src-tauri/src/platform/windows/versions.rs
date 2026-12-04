// Builds do Roblox gerenciadas pelo app: o catálogo do weao.xyz, o download
// de uma build pelo CDN oficial (com hash conferido e tentativas), a pasta de
// cada build, qual Roblox um launch abre e a checagem de versão velha.
//
// Regra do lote (CLAUDE.md, launch.md): a build baixada tem de ser a do canal
// que o cliente vai consultar. O launch pede a de produção com o canal `LIVE`
// (`channel_for_cdn`), e `channel_base_url` é o mapa que garante isso. Nada
// aqui escreve o canal no registro, abre o instalador do Roblox, usa o handler
// do protocolo ou fecha cliente.
//
// O formato do manifesto, a tabela de pastas dos pacotes e o AppSettings.xml
// são fatos do CDN do Roblox; a ideia do downloader veio do latte-soft/rdd (MIT),
// creditado na tela.

const CDN_HOST: &str = "https://setup-aws.rbxcdn.com";
const WEAO_CURRENT_URL: &str = "https://weao.xyz/api/versions/current";
const WEAO_PAST_URL: &str = "https://weao.xyz/api/versions/past";
/// A lista de executores com a build do Roblox que cada um suporta (ideia 75,
/// 02/12/2026). Mesmo host do catálogo: nada de host novo.
const WEAO_EXECUTORS_URL: &str = "https://weao.xyz/api/status/exploits";
const BUILD_DOWNLOAD_USER_AGENT: &str = "RobloxAccountManager/4";

/// O `AppSettings.xml` que o cliente procura ao lado do `RobloxPlayerBeta.exe`.
const APP_SETTINGS_XML: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Settings>\n\t<ContentFolder>content</ContentFolder>\n\t<BaseUrl>http://www.roblox.com</BaseUrl>\n</Settings>\n";

/// Em que subpasta da build cada pacote do manifesto é extraído (nome sem
/// caixa). Pacote fora da tabela vai para a raiz.
const EXTRACT_ROOTS: &[(&str, &str)] = &[
    // Na raiz da build.
    ("RobloxApp.zip", ""), ("Libraries.zip", ""), ("LibrariesQt5.zip", ""), ("redist.zip", ""), ("WebView2.zip", ""),
    // Uma pasta com o nome do pacote.
    ("WebView2RuntimeInstaller.zip", "WebView2RuntimeInstaller/"), ("shaders.zip", "shaders/"),
    ("ssl.zip", "ssl/"), ("Plugins.zip", "Plugins/"),
    // content/<nome> (as duas primeiras levas de texturas dividem a pasta).
    ("content-avatar.zip", "content/avatar/"), ("content-configs.zip", "content/configs/"),
    ("content-fonts.zip", "content/fonts/"), ("content-models.zip", "content/models/"),
    ("content-music.zip", "content/music/"), ("content-particles.zip", "content/particles/"),
    ("content-sky.zip", "content/sky/"), ("content-sounds.zip", "content/sounds/"),
    ("content-textures.zip", "content/textures/"), ("content-textures2.zip", "content/textures/"),
    // PlatformContent/pc/<nome>.
    ("content-textures3.zip", "PlatformContent/pc/textures/"), ("content-terrain.zip", "PlatformContent/pc/terrain/"),
    ("content-platform-fonts.zip", "PlatformContent/pc/fonts/"), ("content-platform-shaders.zip", "PlatformContent/pc/shaders/"),
    ("content-platform-dictionaries.zip", "PlatformContent/pc/shared_compression_dictionaries/"),
    // ExtraContent/<nome>.
    ("extracontent-luapackages.zip", "ExtraContent/LuaPackages/"), ("extracontent-models.zip", "ExtraContent/models/"),
    ("extracontent-places.zip", "ExtraContent/places/"), ("extracontent-scripts.zip", "ExtraContent/scripts/"),
    ("extracontent-textures.zip", "ExtraContent/textures/"), ("extracontent-translations.zip", "ExtraContent/translations/"),
];

fn extract_root_for(package: &str) -> Option<&'static str> {
    EXTRACT_ROOTS
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(package))
        .map(|&(_, root)| root)
}

// ── onde está cada build no CDN ─────────────────────────────────────────────

/// A produção (`LIVE`, em branco) fica na raiz do CDN; os outros canais em
/// `/channel/<canal em minúsculas>/`.
fn channel_base_url(channel: &str) -> String {
    let channel = channel.trim();
    if channel.is_empty() || channel.eq_ignore_ascii_case("LIVE") {
        return format!("{CDN_HOST}/");
    }
    format!("{CDN_HOST}/channel/{}/", channel.to_ascii_lowercase())
}

/// Onde o CDN guarda as builds de canais de teste que não têm pasta própria.
fn fallback_common_base_url() -> String {
    format!("{CDN_HOST}/channel/common/")
}

// ── catálogo remoto (weao.xyz) ──────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteVersionEntry {
    pub binary_type: String,
    pub version_hash: String,
    pub display_version: Option<String>,
    pub deploy_date: Option<String>,
    pub channel: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCatalog {
    pub current: Vec<RemoteVersionEntry>,
    pub past: Vec<RemoteVersionEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub past_error: Option<String>,
    /// O weao.xyz não respondeu e a build atual veio do clientsettings do
    /// Roblox: o erro do weao, para a tela avisar sem falhar.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog_warning: Option<String>,
}

/// As builds de um documento do weao.xyz: a de Windows e depois a de Mac,
/// cada uma só quando o hash dela é texto. Campos de outro tipo viram `None`.
fn parse_weao_entries(doc: &serde_json::Value) -> Vec<RemoteVersionEntry> {
    const PLATFORMS: [(&str, &str, &str, &str); 2] = [
        ("Windows", "WindowsResponse", "WindowsDate", "WindowsPlayer"),
        ("Mac", "MacResponse", "MacDate", "MacPlayer"),
    ];
    let text = |value: Option<&serde_json::Value>| value.and_then(|v| v.as_str()).map(str::to_string);
    PLATFORMS
        .iter()
        .filter_map(|&(hash_key, response_key, date_key, binary_type)| {
            let hash = doc.get(hash_key)?.as_str()?;
            Some(RemoteVersionEntry {
                binary_type: binary_type.to_string(),
                version_hash: hash.to_string(),
                display_version: text(doc.get(response_key).and_then(|r| r.get("version"))),
                deploy_date: text(doc.get(date_key)),
                channel: "LIVE".to_string(),
            })
        })
        .collect()
}

/// A lista das passadas pode chegar como um documento só ou como uma lista
/// deles; cada documento passa por `parse_weao_entries`.
fn parse_weao_list(doc: &serde_json::Value) -> Vec<RemoteVersionEntry> {
    match doc.as_array() {
        Some(items) => items.iter().flat_map(parse_weao_entries).collect(),
        None => parse_weao_entries(doc),
    }
}

/// O maior documento que se lê do weao.xyz ou do clientsettings (o maior,
/// `versions/past`, tem dezenas de KB): uma resposta gigante não enche a
/// memória do app (portão de 8e6d7e43).
const WEAO_MAX_BODY: usize = 4 * 1024 * 1024;

async fn fetch_weao_json(client: &reqwest::Client, url: &str) -> Result<serde_json::Value, String> {
    let response = client.get(url).send().await;
    let mut response = response.map_err(|e| crate::api::http_client::describe_error(&e))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {} for {}", status.as_u16(), url));
    }
    if response.content_length().is_some_and(|len| len > WEAO_MAX_BODY as u64) {
        return Err(format!("Answer too large from {url}"));
    }
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| crate::api::http_client::describe_error(&e))? {
        if body.len() + chunk.len() > WEAO_MAX_BODY {
            return Err(format!("Answer too large from {url}"));
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|e| format!("Parse error: {e}"))
}

/// O hash de build de um executor: `version-` e exatamente 16 hexa (o formato
/// das builds do Roblox; o campo de colar da tela pede o mesmo).
fn is_executor_build_hash(hash: &str) -> bool {
    hash.strip_prefix("version-")
        .is_some_and(|digits| digits.len() == 16 && digits.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// A build atual de Windows segundo o clientsettings do Roblox: o primeiro
/// host de `urls` que responde com `clientVersionUpload` válido vence.
async fn fetch_roblox_current_build(client: &reqwest::Client, urls: &[String]) -> Result<RemoteVersionEntry, String> {
    let mut last_error = "no host".to_string();
    for url in urls {
        let doc = match fetch_weao_json(client, url).await {
            Ok(doc) => doc,
            Err(error) => {
                last_error = error;
                continue;
            }
        };
        let hash = doc.get("clientVersionUpload").and_then(|v| v.as_str()).map(str::trim);
        match hash {
            Some(hash) if hash.starts_with("version-") => {
                return Ok(RemoteVersionEntry {
                    binary_type: "WindowsPlayer".to_string(),
                    version_hash: hash.to_string(),
                    display_version: doc.get("version").and_then(|v| v.as_str()).map(str::to_string),
                    deploy_date: None,
                    channel: "LIVE".to_string(),
                });
            }
            _ => last_error = format!("Unexpected answer from {url}"),
        }
    }
    Err(last_error)
}

/// O catálogo vindo de `current_url`/`past_url` (weao.xyz). Se a atual do weao
/// falha, a build atual sai do clientsettings do Roblox (`roblox_urls`) e o
/// erro do weao vira `catalog_warning`; sem nenhum dos dois, erro.
async fn fetch_remote_catalog_from(
    client: &reqwest::Client,
    current_url: &str,
    past_url: &str,
    roblox_urls: &[String],
) -> Result<RemoteCatalog, String> {
    let current = match fetch_weao_json(client, current_url).await {
        Ok(doc) => parse_weao_entries(&doc),
        Err(weao_error) => {
            // O weao não respondeu: não gasta outra espera no `past`.
            return match fetch_roblox_current_build(client, roblox_urls).await {
                Ok(entry) => Ok(RemoteCatalog {
                    current: vec![entry],
                    past: Vec::new(),
                    past_error: None,
                    catalog_warning: Some(weao_error),
                }),
                Err(roblox_error) => Err(format!("weao.xyz: {weao_error}; Roblox: {roblox_error}")),
            };
        }
    };
    let (past, past_error) = match fetch_weao_json(client, past_url).await {
        Ok(doc) => (parse_weao_list(&doc), None),
        Err(error) => (Vec::new(), Some(error)),
    };
    Ok(RemoteCatalog { current, past, past_error, catalog_warning: None })
}

/// A build atual e as anteriores do weao.xyz; com o weao fora de alcance, a
/// atual vem do clientsettings, pelos mesmos hosts do launch.
pub async fn fetch_remote_catalog() -> Result<RemoteCatalog, String> {
    let client = http_client_versioned().await;
    fetch_remote_catalog_from(&client, WEAO_CURRENT_URL, WEAO_PAST_URL, &production_version_urls()).await
}

// ── executores (weao.xyz) ───────────────────────────────────────────────────

/// Um executor da lista do weao.xyz e a build do Roblox em que ele roda. Só os
/// campos de versão: nenhum link, nada de download de executor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutorVersionEntry {
    pub name: String,
    pub version_hash: String,
    /// Roda na build atual do Roblox (`updateStatus`); `false` = pede uma mais velha.
    pub up_to_date: bool,
}

/// Os executores de Windows com um hash de build válido, em ordem de nome, um
/// por nome (sem diferenciar maiúsculas). Escondidos pelo próprio weao saem;
/// nome com caractere de controle ou maior que 40 caracteres também.
fn parse_weao_executors(doc: &serde_json::Value) -> Vec<ExecutorVersionEntry> {
    let mut out: Vec<ExecutorVersionEntry> = Vec::new();
    for item in doc.as_array().map(Vec::as_slice).unwrap_or_default() {
        let text = |key: &str| item.get(key).and_then(|v| v.as_str()).map(str::trim).unwrap_or_default();
        if !text("platform").eq_ignore_ascii_case("Windows") {
            continue;
        }
        if item.get("hidden").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let name = text("title");
        let hash = text("rbxversion").to_ascii_lowercase();
        if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
            continue;
        }
        if !is_executor_build_hash(&hash) {
            continue;
        }
        if out.iter().any(|known| known.name.eq_ignore_ascii_case(name)) {
            continue;
        }
        out.push(ExecutorVersionEntry {
            name: name.to_string(),
            version_hash: hash,
            up_to_date: item.get("updateStatus").and_then(|v| v.as_bool()).unwrap_or(false),
        });
    }
    out.sort_by_key(|entry| entry.name.to_ascii_lowercase());
    out
}

/// A lista guardada por 5 minutos: abrir e fechar a tela não pede de novo.
static EXECUTOR_LIST_CACHE: std::sync::LazyLock<std::sync::Mutex<Option<(std::time::Instant, Vec<ExecutorVersionEntry>)>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(None));
const EXECUTOR_LIST_TTL: std::time::Duration = std::time::Duration::from_secs(300);

/// Os executores do weao.xyz. Fora do ar: erro, e a tela fica com o campo de
/// colar o hash.
pub async fn fetch_executor_list() -> Result<Vec<ExecutorVersionEntry>, String> {
    if let Ok(cache) = EXECUTOR_LIST_CACHE.lock() {
        if let Some((at, list)) = cache.as_ref() {
            if at.elapsed() < EXECUTOR_LIST_TTL {
                return Ok(list.clone());
            }
        }
    }
    let client = http_client_versioned().await;
    let doc = fetch_weao_json(&client, WEAO_EXECUTORS_URL).await?;
    let list = parse_weao_executors(&doc);
    if list.is_empty() {
        return Err("weao.xyz sent no executor with a Roblox version".to_string());
    }
    if let Ok(mut cache) = EXECUTOR_LIST_CACHE.lock() {
        *cache = Some((std::time::Instant::now(), list.clone()));
    }
    Ok(list)
}

// ── manifesto e hash ────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
struct PkgManifestEntry {
    filename: String,
    hash: Option<String>,
}

fn is_hex_digest(text: &str) -> bool {
    matches!(text.len(), 32 | 64) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// O `rbxPkgManifest.txt`: `v0` e depois grupos de quatro linhas (nome do zip,
/// hash, dois tamanhos). Linha que não é nome de zip é pulada sozinha; grupo
/// do fim sem as quatro linhas é descartado.
fn parse_pkg_manifest(text: &str) -> Result<Vec<PkgManifestEntry>, String> {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    let Some((header, body)) = lines.split_first() else {
        return Err("Empty manifest".to_string());
    };
    if !header.eq_ignore_ascii_case("v0") {
        return Err(format!("Unexpected manifest header: {header}"));
    }
    let mut packages = Vec::new();
    let mut at = 0;
    while at < body.len() {
        let name = body[at];
        if !name.to_ascii_lowercase().ends_with(".zip") {
            at += 1;
            continue;
        }
        let Some(group) = body.get(at..at + 4) else {
            break;
        };
        packages.push(PkgManifestEntry {
            filename: name.to_string(),
            hash: is_hex_digest(group[1]).then(|| group[1].to_string()),
        });
        at += 4;
    }
    Ok(packages)
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
        out.push_str(&format!("{b:02x}"));
        out
    })
}

/// Confere os bytes com o hash do manifesto: 32 caracteres = MD5, 64 =
/// SHA-256, sem caixa. Hash de outro tamanho nunca confere.
fn verify_hash(bytes: &[u8], expected: &str) -> bool {
    let actual = match expected.len() {
        32 => {
            use md5::Digest as _;
            hex_of(&md5::Md5::digest(bytes))
        }
        64 => {
            use sha2::Digest as _;
            hex_of(&sha2::Sha256::digest(bytes))
        }
        _ => return false,
    };
    actual.eq_ignore_ascii_case(expected)
}

// ── download com tentativas ─────────────────────────────────────────────────

#[derive(Debug, Clone, Copy)]
struct RetryPolicy {
    attempts: u32,
    base_delay: Duration,
}

impl RetryPolicy {
    /// Espera antes da próxima tentativa depois de `failures` falhas: dobra a
    /// cada vez; `None` quando acabaram as tentativas.
    fn delay_after(&self, failures: u32) -> Option<Duration> {
        if failures == 0 || failures >= self.attempts {
            return None;
        }
        self.base_delay.checked_mul(1u32 << (failures - 1).min(30))
    }
}

/// Um pacote que falha uma vez (rede, 5xx, bytes corrompidos) não derruba a
/// instalação: 4 tentativas, esperando 1, 2 e 4 s.
const PACKAGE_RETRY_POLICY: RetryPolicy = RetryPolicy {
    attempts: 4,
    base_delay: Duration::from_secs(1),
};

/// Status que podem passar numa nova tentativa. 401/403/404 e companhia não.
fn status_is_retryable(status: u16) -> bool {
    matches!(status, 408 | 425 | 429 | 500..=599)
}

async fn http_client_versioned() -> reqwest::Client {
    crate::api::http_client::download_builder()
        .user_agent(BUILD_DOWNLOAD_USER_AGENT)
        .build()
        .expect("TLS backend for the Roblox build downloader")
}

/// Baixa `url` e, quando há hash, só aceita os bytes que conferem. Falha
/// passageira tenta de novo pela `policy`; status definitivo falha na hora.
async fn fetch_package_verified(
    client: &reqwest::Client,
    url: &str,
    expected_hash: Option<&str>,
    policy: &RetryPolicy,
) -> Result<Vec<u8>, String> {
    let mut failures = 0u32;
    loop {
        let problem = match client.get(url).send().await {
            Err(e) => crate::api::http_client::describe_error(&e),
            Ok(response) if !response.status().is_success() => {
                let status = response.status().as_u16();
                let message = format!("HTTP {} for {}", status, url);
                if !status_is_retryable(status) {
                    return Err(message);
                }
                message
            }
            Ok(response) => match response.bytes().await {
                Err(e) => crate::api::http_client::describe_error(&e),
                Ok(body) => match expected_hash {
                    Some(hash) if !verify_hash(&body, hash) => format!(
                        "Package {} failed integrity check (expected hash {})",
                        url.rsplit('/').next().unwrap_or(url),
                        hash
                    ),
                    _ => return Ok(body.to_vec()),
                },
            },
        };
        failures += 1;
        let Some(wait) = policy.delay_after(failures) else {
            return Err(problem);
        };
        eprintln!(
            "[versions] {url}: attempt {failures} of {} failed ({problem}); retrying in {} ms",
            policy.attempts,
            wait.as_millis()
        );
        tokio::time::sleep(wait).await;
    }
}

async fn fetch_manifest(client: &reqwest::Client, base: &str, version_hash: &str) -> Result<String, String> {
    let name = format!("{}-rbxPkgManifest.txt", version_hash);
    let bytes = fetch_package_verified(client, &format!("{base}{name}"), None, &PACKAGE_RETRY_POLICY).await?;
    String::from_utf8(bytes).map_err(|e| format!("Could not read response: {e}"))
}

// ── pastas e nomes ──────────────────────────────────────────────────────────

fn ensure_dir(path: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| format!("Could not create {}: {e}", path.display()))
}

fn is_valid_channel_name(channel: &str) -> bool {
    crate::data::versions::channel_name_is_valid(channel)
}

/// `version-` (minúsculo) e hexadecimal, 9 a 96 caracteres no total.
fn is_valid_version_hash(version_hash: &str) -> bool {
    match version_hash.strip_prefix("version-") {
        Some(digits) => {
            version_hash.len() <= 96 && !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_hexdigit())
        }
        None => false,
    }
}

fn versions_root_dir() -> Option<PathBuf> {
    crate::data::versions::ram_managed_versions_root()
}

/// `RobloxVersions\<canal>\<hash>`, com os dois nomes conferidos antes (nada
/// sai da pasta de versões).
fn install_target_dir(channel: &str, version_hash: &str) -> Result<PathBuf, String> {
    if !is_valid_channel_name(channel) {
        return Err(crate::data::versions::invalid_channel_message(channel));
    }
    if !is_valid_version_hash(version_hash) {
        return Err(format!(
            "Invalid version hash: must look like 'version-<hex>' (got {version_hash:?})"
        ));
    }
    let root = versions_root_dir().ok_or_else(|| "Could not resolve LOCALAPPDATA".to_string())?;
    Ok(root.join(channel).join(version_hash))
}

/// Soma dos arquivos da pasta (subpastas incluídas; atalhos não são seguidos).
/// Pasta que não existe soma 0.
fn folder_size(path: &std::path::Path) -> u64 {
    let mut total = 0u64;
    let mut pending = vec![path.to_path_buf()];
    while let Some(dir) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file() {
                total += entry.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    total
}

/// O caminho de uma entrada do zip, só se ele fica dentro da pasta: `..`,
/// caminho absoluto e unidade (`C:`) fazem a entrada ser pulada.
fn contained_zip_path(name: &str) -> Option<PathBuf> {
    if name.starts_with(['/', '\\']) {
        return None;
    }
    let mut out = PathBuf::new();
    for part in name.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => return None,
            part if part.contains(':') => return None,
            part => out.push(part),
        }
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

/// Extrai um pacote em `root/<subdir>` (a subpasta é criada mesmo com o zip
/// vazio). Entrada que sairia da pasta é pulada; arquivo que existe é trocado.
fn extract_package_into(bytes: &[u8], root: &std::path::Path, subdir: &str) -> Result<(), String> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("Bad zip: {e}"))?;
    let base = subdir
        .split('/')
        .filter(|part| !part.is_empty())
        .fold(root.to_path_buf(), |dir, part| dir.join(part));
    ensure_dir(&base)?;
    for index in 0..archive.len() {
        let mut item = archive.by_index(index).map_err(|e| format!("Bad zip: {e}"))?;
        let Some(relative) = contained_zip_path(item.name()) else {
            continue;
        };
        let destination = base.join(relative);
        if item.is_dir() {
            ensure_dir(&destination)?;
            continue;
        }
        if let Some(parent) = destination.parent() {
            ensure_dir(parent)?;
        }
        let mut file = std::fs::File::create(&destination)
            .map_err(|e| format!("Could not create {}: {e}", destination.display()))?;
        std::io::copy(&mut item, &mut file)
            .map_err(|e| format!("Could not extract {}: {e}", destination.display()))?;
    }
    Ok(())
}

// ── instalar ────────────────────────────────────────────────────────────────

/// Progresso de `versions_install`, evento `version-install-progress`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionInstallProgress {
    pub install_id: String,
    pub channel: String,
    pub version_hash: String,
    pub stage: String,
    pub package: Option<String>,
    pub message: Option<String>,
    /// Pacotes prontos / pacotes do manifesto.
    pub current: u64,
    pub total: u64,
}

fn millis_since_epoch() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis())
}

/// A pasta temporária da instalação: some em qualquer saída que não seja o
/// sucesso (erro, `?`, pânico).
struct StagingFolder {
    path: PathBuf,
    keep: bool,
}

impl Drop for StagingFolder {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

/// Baixa a build `version_hash` do `channel` para `target`. Monta tudo numa
/// pasta irmã temporária e só troca no fim: uma instalação que falha nunca
/// deixa a build pela metade no lugar da boa. Chamada também pelo launch para
/// a build de produção que falta (com o canal `LIVE`).
pub(crate) async fn install_build_to_dir(
    channel: &str,
    version_hash: &str,
    target: &std::path::Path,
    max_parallel: usize,
    progress: &(dyn Fn(&str, Option<String>, u64, u64) + Send + Sync),
) -> Result<(), String> {
    use futures_util::StreamExt as _;

    let folder_name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| format!("Invalid install folder: {}", target.display()))?;
    let stamp = millis_since_epoch();
    let staging = StagingFolder {
        path: target.with_file_name(format!("{folder_name}.staging-{stamp}")),
        keep: false,
    };
    if staging.path.exists() {
        std::fs::remove_dir_all(&staging.path)
            .map_err(|e| format!("Could not clear stale staging directory: {e}"))?;
    }

    progress("resolving", None, 0, 0);

    let client = http_client_versioned().await;
    let mut base = channel_base_url(channel);
    let manifest = match fetch_manifest(&client, &base, version_hash).await {
        Ok(text) => text,
        Err(first) if !channel.eq_ignore_ascii_case("LIVE") => {
            let common = fallback_common_base_url();
            match fetch_manifest(&client, &common, version_hash).await {
                Ok(text) => {
                    base = common;
                    text
                }
                Err(_) => return Err(first),
            }
        }
        Err(first) => return Err(first),
    };
    let packages = parse_pkg_manifest(&manifest)?;
    if packages.is_empty() {
        return Err("Manifest contained no packages".to_string());
    }
    ensure_dir(&staging.path)?;

    let total = packages.len() as u64;
    let lanes = max_parallel.clamp(1, 8);
    let mut finished = futures_util::stream::iter(packages.into_iter().map(|package| {
        let client = &client;
        let base = &base;
        let into = staging.path.clone();
        async move {
            let url = format!("{}{}-{}", base, version_hash, package.filename);
            let bytes = fetch_package_verified(client, &url, package.hash.as_deref(), &PACKAGE_RETRY_POLICY).await?;
            let subdir = extract_root_for(&package.filename).unwrap_or("");
            tokio::task::spawn_blocking(move || extract_package_into(&bytes, &into, subdir))
                .await
                .map_err(|e| format!("Extraction task panicked: {e}"))??;
            Ok::<String, String>(package.filename)
        }
    }))
    .buffer_unordered(lanes);

    let mut done = 0u64;
    while let Some(outcome) = finished.next().await {
        let name = outcome?;
        done += 1;
        progress("installing", Some(name), done, total);
    }
    drop(finished);

    std::fs::write(staging.path.join("AppSettings.xml"), APP_SETTINGS_XML)
        .map_err(|e| format!("Could not write AppSettings.xml: {e}"))?;
    if !staging.path.join("RobloxPlayerBeta.exe").is_file() {
        return Err("Install completed but RobloxPlayerBeta.exe is missing".to_string());
    }

    swap_into_place(staging, target, &folder_name, stamp)
}

/// Põe a pasta temporária no lugar da build. A que já estava sai de lado
/// primeiro e volta se a troca falhar.
fn swap_into_place(
    mut staging: StagingFolder,
    target: &std::path::Path,
    folder_name: &str,
    stamp: u128,
) -> Result<(), String> {
    let set_aside = target.with_file_name(format!("{folder_name}.old-{stamp}"));
    let had_previous = target.exists();
    if had_previous {
        std::fs::rename(target, &set_aside)
            .map_err(|e| format!("Could not set aside existing version directory: {e}"))?;
    }
    if let Err(e) = std::fs::rename(&staging.path, target) {
        if had_previous {
            let _ = std::fs::rename(&set_aside, target);
        }
        return Err(format!("Could not move staged install into place: {e}"));
    }
    staging.keep = true;
    if had_previous {
        let _ = std::fs::remove_dir_all(&set_aside);
    }
    Ok(())
}

/// `versions_install`: baixa para `RobloxVersions\<canal>\<hash>`, registra no
/// catálogo e avisa a tela a cada passo.
pub async fn install_version(
    app: tauri::AppHandle,
    install_id: String,
    channel: String,
    version_hash: String,
    label: Option<String>,
    display_version: Option<String>,
) -> Result<crate::data::versions::VersionEntry, String> {
    use tauri::Manager as _;

    let target = install_target_dir(&channel, &version_hash)?;
    let lanes = app
        .state::<crate::data::settings::SettingsStore>()
        .get_int("Versions", "MaxParallelDownloads")
        .unwrap_or(4)
        .clamp(1, 8) as usize;
    if let Some(parent) = target.parent() {
        ensure_dir(parent)?;
    }

    let last_total = AtomicU64::new(0);
    let send = |stage: &str, package: Option<String>, current: u64, total: u64| {
        let payload = VersionInstallProgress {
            install_id: install_id.clone(),
            channel: channel.clone(),
            version_hash: version_hash.clone(),
            stage: stage.to_string(),
            package,
            current,
            total,
            message: None,
        };
        let _ = app.emit("version-install-progress", payload);
    };
    let on_progress = |stage: &str, package: Option<String>, current: u64, total: u64| {
        last_total.store(total, Ordering::Relaxed);
        send(stage, package, current, total);
    };
    install_build_to_dir(&channel, &version_hash, &target, lanes, &on_progress).await?;

    let target_text = target.to_string_lossy().into_owned();
    let catalog = app.state::<crate::data::versions::VersionsCatalogStore>();
    let previous = catalog.find(&format!("{channel}:{version_hash}"));
    let display_version =
        crate::data::versions::display_version_for_install(display_version.as_deref(), previous.as_ref());
    let entry = crate::data::versions::VersionEntry {
        channel: channel.clone(),
        version_hash: version_hash.clone(),
        binary_type: "WindowsPlayer".to_string(),
        display_version,
        install_path: target_text.clone(),
        install_size_bytes: folder_size(&target),
        installed_at: Some(chrono::Utc::now()),
        last_launched_at: None,
        user_label: label.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()),
        // Reinstalar não desfaz o "manter esta versão".
        keep_outdated: previous.as_ref().is_some_and(|p| p.keep_outdated),
    };
    catalog
        .upsert(entry.clone())
        .map_err(|e| {
            format!("Files installed at {target_text} but catalog write failed: {e}. Re-run install to register.")
        })?;

    let total = last_total.load(Ordering::Relaxed);
    send("ready", None, total, total);
    Ok(entry)
}

// ── desinstalar ─────────────────────────────────────────────────────────────

/// Apaga a pasta da build (`RobloxVersions\<canal>\<hash>`). Nome inválido ou
/// pasta que não existe: nada a fazer.
pub fn uninstall_version(channel: &str, version_hash: &str) -> Result<bool, String> {
    if let Ok(folder) = install_target_dir(channel, version_hash) {
        if folder.exists() {
            std::fs::remove_dir_all(&folder).map_err(|e| format!("Could not delete version folder: {e}"))?;
        }
    }
    Ok(true)
}

/// A pasta gravada no catálogo, só se ela é uma build dentro de `root`
/// (`root\<canal>\<hash>`, dois nomes comuns, nada de `..`).
fn managed_build_folder_in(root: &std::path::Path, recorded: &str) -> Option<PathBuf> {
    let path = PathBuf::from(recorded);
    let inside = path.strip_prefix(root).ok()?;
    let parts: Vec<_> = inside.components().collect();
    let plain = parts.iter().all(|c| matches!(c, std::path::Component::Normal(_)));
    (parts.len() == 2 && plain).then_some(path)
}

/// Apaga a pasta de uma entrada pelo caminho gravado, só dentro de `root`.
/// `Ok(false)`: sobrou uma pasta que o app não apaga (fora da pasta de versões).
fn remove_recorded_build_in(root: &std::path::Path, recorded: Option<&str>) -> Result<bool, String> {
    let Some(recorded) = recorded else {
        return Ok(true);
    };
    match managed_build_folder_in(root, recorded) {
        Some(folder) => {
            if folder.exists() {
                std::fs::remove_dir_all(&folder).map_err(|e| format!("Could not delete version folder: {e}"))?;
            }
            Ok(true)
        }
        None => Ok(!std::path::Path::new(recorded).exists()),
    }
}

/// O desinstalar do comando: pelos nomes quando eles valem (a pasta de
/// sempre); senão (entrada antiga com canal que hoje é recusado, D4 da
/// reescrita B04) pelo caminho gravado, só dentro da pasta de versões.
/// `Ok(false)` = sobrou pasta no disco.
pub fn uninstall_version_folder(
    recorded: Option<&str>,
    channel: &str,
    version_hash: &str,
) -> Result<bool, String> {
    if install_target_dir(channel, version_hash).is_ok() {
        return uninstall_version(channel, version_hash);
    }
    match versions_root_dir() {
        Some(root) => remove_recorded_build_in(&root, recorded),
        None => Ok(recorded.map_or(true, |p| !std::path::Path::new(p).exists())),
    }
}

// ── qual Roblox o launch abre ───────────────────────────────────────────────

enum CatalogLookup {
    Ready(crate::data::versions::VersionEntry),
    NotInstalled,
    MissingFiles,
}

fn look_up_usable(catalog: &crate::data::versions::VersionsCatalogStore, version_id: &str) -> CatalogLookup {
    match catalog.find(version_id) {
        None => CatalogLookup::NotInstalled,
        Some(entry) if entry.has_player_exe() => {
            CatalogLookup::Ready(entry)
        }
        Some(_) => CatalogLookup::MissingFiles,
    }
}

/// A pasta do Roblox para um launch, pela ordem: a versão da conta, o padrão
/// (`Versions.DefaultVersion`), a instalação oficial. **Nunca recusa** (regra
/// nº 1): versão configurada que sumiu ou está sem arquivos vira aviso e o
/// launch segue para a próxima.
pub fn resolve_roblox_install_path_with_notice(
    account_version: Option<&str>,
    settings: &crate::data::settings::SettingsStore,
    catalog: &crate::data::versions::VersionsCatalogStore,
) -> (String, Option<String>, Vec<crate::LogMsg>) {
    let mut notices = Vec::new();

    if let Some(version) = account_version.map(str::trim).filter(|v| !v.is_empty()) {
        match look_up_usable(catalog, version) {
            CatalogLookup::Ready(entry) => return (entry.install_path.clone(), Some(entry.version_id()), notices),
            CatalogLookup::NotInstalled => notices.push(log_msg!(
                "The Roblox version {{version}} set for this account is not installed anymore, so the next available Roblox was opened.",
                version = version
            )),
            CatalogLookup::MissingFiles => notices.push(log_msg!(
                "The Roblox version {{version}} set for this account is missing its files, so the next available Roblox was opened.",
                version = version
            )),
        }
    }

    let default = settings.get_string("Versions", "DefaultVersion");
    let default = default.trim();
    if !default.is_empty() {
        match look_up_usable(catalog, default) {
            CatalogLookup::Ready(entry) => return (entry.install_path.clone(), Some(entry.version_id()), notices),
            CatalogLookup::NotInstalled => notices.push(log_msg!(
                "The default Roblox version {{version}} is not installed anymore, so the next available Roblox was opened.",
                version = default
            )),
            CatalogLookup::MissingFiles => notices.push(log_msg!(
                "The default Roblox version {{version}} is missing its files, so the next available Roblox was opened.",
                version = default
            )),
        }
    }

    (get_roblox_path().unwrap_or_default(), None, notices)
}

/// O mesmo sem os avisos (testes). Nunca `Err`.
#[cfg(test)]
pub fn resolve_roblox_install_path(
    account_version: Option<&str>,
    ini: &crate::data::settings::SettingsStore,
    installed: &crate::data::versions::VersionsCatalogStore,
) -> Result<(String, Option<String>), String> {
    let (path, id, _) = resolve_roblox_install_path_with_notice(account_version, ini, installed);
    Ok((path, id))
}

// ── versão velha ────────────────────────────────────────────────────────────

/// Versão do catálogo que ficou para trás da build atual do canal dela. O
/// launch pergunta antes de abrir (`launch_shared.rs`).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutdatedVersion {
    pub version_id: String,
    pub label: Option<String>,
    pub current: String,
}

/// Resultado do "Check for updates" para uma versão do catálogo.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogVersionCheck {
    pub version_id: String,
    pub current: Option<String>,
    pub outdated: Option<bool>,
}

/// A build atual, se a instalada ficou para trás dela (caixa não conta). Nada
/// quando não se sabe a atual ou quando a pessoa liberou versões velhas.
fn outdated_catalog_build(installed: &str, current: Option<&str>, allow_outdated: bool) -> Option<String> {
    if allow_outdated {
        return None;
    }
    let current = current.map(str::trim).filter(|c| !c.is_empty())?;
    (!current.eq_ignore_ascii_case(installed.trim())).then(|| current.to_string())
}

/// A versão escolhida para o launch, se ela ficou velha. Sem resposta do
/// Roblox sobre a build atual: `None` (abre a escolhida).
pub async fn outdated_catalog_version(
    version_id: Option<&str>,
    settings: &crate::data::settings::SettingsStore,
    catalog: &crate::data::versions::VersionsCatalogStore,
) -> Option<OutdatedVersion> {
    let entry = catalog.find(version_id?)?;
    if settings.get_bool("Versions", "AllowOutdated") {
        return None;
    }
    let query = if channel_is_production(&entry.channel) {
        PRODUCTION_CHANNEL.to_string()
    } else {
        entry.channel.clone()
    };
    let latest = build_version_for_channel(&query).await;
    let current = outdated_catalog_build(&entry.version_hash, latest.as_deref(), false)?;
    Some(OutdatedVersion {
        version_id: entry.version_id(),
        label: entry.user_label.clone().filter(|l| !l.trim().is_empty()),
        current,
    })
}

/// Cada versão do catálogo contra a build atual do canal dela, uma consulta
/// por canal. Ignora `AllowOutdated`: é a pessoa perguntando.
pub async fn check_catalog_versions(
    installed: &crate::data::versions::VersionsCatalogStore,
) -> Vec<CatalogVersionCheck> {
    let mut latest_by_channel: HashMap<String, Option<String>> = HashMap::new();
    let mut checks = Vec::new();
    let entries = installed.list();
    for entry in entries {
        let query = if channel_is_production(&entry.channel) {
            PRODUCTION_CHANNEL.to_string()
        } else {
            entry.channel.clone()
        };
        let current = match latest_by_channel.get(&query) {
            Some(known) => known.clone(),
            None => {
                let found = build_version_for_channel(&query)
                    .await
                    .map(|build| build.trim().to_owned())
                    .filter(|v| !v.is_empty());
                latest_by_channel.insert(query, found.clone());
                found
            }
        };
        let outdated = current
            .as_deref()
            .map(|build| outdated_catalog_build(&entry.version_hash, Some(build), false).is_some());
        checks.push(CatalogVersionCheck { version_id: entry.version_id(), current, outdated });
    }
    checks
}

#[cfg(test)]
mod win_versions_tests {
    use super::*;

    // Relato do Discord (31/10/2026): contas banidas por "disallowed version".
    // Versão do catálogo que não é a build atual não abre, a não ser que a
    // pessoa libere versões velhas.
    #[test]
    fn an_outdated_catalog_version_gives_way_to_the_current_build() {
        assert_eq!(
            outdated_catalog_build("version-old", Some("version-new"), false).as_deref(),
            Some("version-new")
        );
        assert_eq!(outdated_catalog_build("version-new", Some("VERSION-NEW"), false), None);
        assert_eq!(outdated_catalog_build("version-old", Some("version-new"), true), None, "allowed by the user");
        assert_eq!(outdated_catalog_build("version-old", None, false), None, "unknown current build");
        assert_eq!(outdated_catalog_build("version-old", Some("  "), false), None);
    }

    // Pedido do dono (23/10/2026): uma versão configurada que sumiu do
    // catálogo recusava o launch. Agora vale a próxima regra, com aviso.
    #[test]
    fn a_missing_configured_version_never_blocks_the_launch() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ram-resolve-{nanos}"));
        std::fs::create_dir_all(&dir).expect("dir");
        let settings = crate::data::settings::SettingsStore::new(dir.join("s.ini"));
        let _ = settings.set("Versions", "DefaultVersion", "ghost-default");
        let catalog = crate::data::versions::VersionsCatalogStore::new(dir.join("v.json"));

        let (_, id, notices) = resolve_roblox_install_path_with_notice(Some("ghost-account"), &settings, &catalog);
        assert_eq!(id, None);
        let notice = notices.iter().map(|n| n.render()).collect::<Vec<_>>().join(" ");
        assert!(notice.contains("ghost-account"), "{notice}");
        assert!(notice.contains("ghost-default"), "{notice}");
        assert!(resolve_roblox_install_path(Some("ghost-account"), &settings, &catalog).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }
    use std::io::Write as _;

    // ── temp-dir helpers ───────────────────────────────────────────────────
    // There is no `tempfile` dev-dependency in this crate, so mirror the
    // pattern used by `versions_atomic_tests` in data/versions.rs: a uniquely
    // named folder under the OS temp dir, removed by a RAII guard.

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let nanos = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("ram4-winver-{}-{}-{}", tag, nanos, n));
            std::fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }

        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn md5_hex(bytes: &[u8]) -> String {
        use md5::Digest;
        let hasher = md5::Md5::new_with_prefix(bytes);
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect()
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        use sha2::Digest;
        let hasher = sha2::Sha256::new_with_prefix(bytes);
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect()
    }

    /// Build a zip in memory from `(name, contents)` pairs. Names are written
    /// verbatim so traversal payloads survive into the archive.
    fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options =
            zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, contents) in entries {
            writer.start_file(*name, options).expect("start_file");
            writer.write_all(contents).expect("write entry");
        }
        writer.finish().expect("finish zip").into_inner()
    }

    // ── parse_pkg_manifest ─────────────────────────────────────────────────

    #[test]
    fn parse_pkg_manifest_reads_a_valid_v0_manifest() {
        let manifest = concat!(
            "v0\n",
            "RobloxApp.zip\n",
            "0123456789abcdef0123456789abcdef\n",
            "1000\n",
            "2000\n",
            "shaders.zip\n",
            "fedcba9876543210fedcba9876543210\n",
            "30\n",
            "40\n"
        );
        let packages = parse_pkg_manifest(manifest).expect("valid manifest");
        assert_eq!(packages.len(), 2);
        assert_eq!(packages[0].filename, "RobloxApp.zip");
        assert_eq!(
            packages[0].hash.as_deref(),
            Some("0123456789abcdef0123456789abcdef")
        );
        assert_eq!(packages[1].filename, "shaders.zip");
        assert_eq!(
            packages[1].hash.as_deref(),
            Some("fedcba9876543210fedcba9876543210")
        );
    }

    #[test]
    fn parse_pkg_manifest_accepts_crlf_and_surrounding_whitespace() {
        let manifest = concat!(
            "  v0  \r\n",
            "   RobloxApp.zip   \r\n",
            "  0123456789abcdef0123456789abcdef  \r\n",
            " 1000 \r\n",
            " 2000 \r\n"
        );
        let packages = parse_pkg_manifest(manifest).expect("valid manifest");
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].filename, "RobloxApp.zip");
        assert_eq!(
            packages[0].hash.as_deref(),
            Some("0123456789abcdef0123456789abcdef")
        );
    }

    #[test]
    fn parse_pkg_manifest_ignores_blank_lines_between_groups() {
        let manifest = "v0\n\n\nRobloxApp.zip\n\n0123456789abcdef0123456789abcdef\n1\n2\n\n";
        let packages = parse_pkg_manifest(manifest).expect("valid manifest");
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].filename, "RobloxApp.zip");
    }

    #[test]
    fn parse_pkg_manifest_accepts_a_sha256_hash() {
        let hash = sha256_hex(b"whatever");
        let manifest = format!("v0\nRobloxApp.zip\n{}\n1\n2\n", hash);
        let packages = parse_pkg_manifest(&manifest).expect("valid manifest");
        assert_eq!(packages[0].hash.as_deref(), Some(hash.as_str()));
    }

    #[test]
    fn parse_pkg_manifest_leaves_the_hash_empty_when_it_is_not_hex_of_the_right_length() {
        let manifest = "v0\nRobloxApp.zip\nnot-a-hash\n1\n2\n";
        let packages = parse_pkg_manifest(manifest).expect("valid manifest");
        assert_eq!(packages.len(), 1);
        assert!(
            packages[0].hash.is_none(),
            "a non-hex second line must not be taken as a hash"
        );
    }

    #[test]
    fn parse_pkg_manifest_rejects_a_wrong_header() {
        let err = parse_pkg_manifest("v1\nRobloxApp.zip\nx\n1\n2\n").unwrap_err();
        assert!(err.contains("Unexpected manifest header"), "got {}", err);
    }

    #[test]
    fn parse_pkg_manifest_accepts_the_header_in_any_case() {
        assert!(parse_pkg_manifest("V0\nRobloxApp.zip\nx\n1\n2\n").is_ok());
    }

    #[test]
    fn parse_pkg_manifest_rejects_an_empty_manifest() {
        assert_eq!(parse_pkg_manifest("").unwrap_err(), "Empty manifest");
        assert_eq!(
            parse_pkg_manifest("   \n\n\t\n").unwrap_err(),
            "Empty manifest"
        );
    }

    #[test]
    fn parse_pkg_manifest_drops_a_truncated_trailing_group() {
        // The second group is missing its last line, so there are not enough
        // lines left for a complete record.
        let manifest = concat!(
            "v0\n",
            "RobloxApp.zip\n",
            "0123456789abcdef0123456789abcdef\n",
            "1\n",
            "2\n",
            "shaders.zip\n",
            "fedcba9876543210fedcba9876543210\n",
            "3\n"
        );
        let packages = parse_pkg_manifest(manifest).expect("valid manifest");
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].filename, "RobloxApp.zip");
    }

    #[test]
    fn parse_pkg_manifest_skips_lines_that_are_not_zip_names() {
        let manifest = concat!(
            "v0\n",
            "junk-line\n",
            "RobloxApp.ZIP\n",
            "0123456789abcdef0123456789abcdef\n",
            "1\n",
            "2\n"
        );
        let packages = parse_pkg_manifest(manifest).expect("valid manifest");
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].filename, "RobloxApp.ZIP");
    }

    #[test]
    fn parse_pkg_manifest_returns_no_packages_for_a_header_only_manifest() {
        assert!(parse_pkg_manifest("v0\n").unwrap().is_empty());
    }

    // ── verify_hash ────────────────────────────────────────────────────────

    #[test]
    fn verify_hash_accepts_a_matching_md5() {
        let data = b"roblox package bytes";
        assert!(verify_hash(data, &md5_hex(data)));
    }

    #[test]
    fn verify_hash_accepts_a_matching_md5_in_uppercase() {
        let data = b"roblox package bytes";
        assert!(verify_hash(data, &md5_hex(data).to_ascii_uppercase()));
    }

    #[test]
    fn verify_hash_rejects_a_mismatched_md5() {
        let data = b"roblox package bytes";
        let other = md5_hex(b"different bytes");
        assert_eq!(other.len(), 32);
        assert!(!verify_hash(data, &other));

        // A single flipped character is still rejected.
        let mut flipped = md5_hex(data);
        let replacement = if flipped.starts_with('a') { "b" } else { "a" };
        flipped.replace_range(0..1, replacement);
        assert!(!verify_hash(data, &flipped));
    }

    #[test]
    fn verify_hash_uses_sha256_for_a_64_character_hash() {
        let data = b"roblox package bytes";
        assert!(verify_hash(data, &sha256_hex(data)));
        assert!(!verify_hash(data, &sha256_hex(b"other")));
    }

    #[test]
    fn verify_hash_rejects_a_hash_it_cannot_interpret() {
        // A hash we cannot check is not a verified package: treating it as one
        // would silently disable integrity checking for a malformed manifest.
        // Entries with no hash at all are `None` and never reach this function.
        assert!(!verify_hash(b"data", ""));
        assert!(!verify_hash(b"data", "garbage"));
        assert!(!verify_hash(b"data", &"a".repeat(40)));
    }

    // ── channel base URLs ──────────────────────────────────────────────────

    #[test]
    fn channel_base_url_uses_the_root_cdn_for_live_and_empty_channels() {
        let root = format!("{}/", CDN_HOST);
        assert_eq!(channel_base_url(""), root);
        assert_eq!(channel_base_url("   "), root);
        assert_eq!(channel_base_url("LIVE"), root);
        assert_eq!(channel_base_url("live"), root);
        assert_eq!(channel_base_url("  LiVe  "), root);
    }

    #[test]
    fn channel_base_url_lowercases_a_custom_channel_and_trims_it() {
        assert_eq!(
            channel_base_url("ZCanary"),
            format!("{}/channel/zcanary/", CDN_HOST)
        );
        assert_eq!(
            channel_base_url("  ZIntegration  "),
            format!("{}/channel/zintegration/", CDN_HOST)
        );
    }

    #[test]
    fn fallback_common_base_url_points_at_the_common_channel() {
        assert_eq!(
            fallback_common_base_url(),
            format!("{}/channel/common/", CDN_HOST)
        );
    }

    // ── extract_root_for ───────────────────────────────────────────────────

    #[test]
    fn extract_root_for_maps_every_known_package() {
        for (name, root) in EXTRACT_ROOTS {
            assert_eq!(
                extract_root_for(name),
                Some(*root),
                "package {} should extract into {:?}",
                name,
                root
            );
        }
    }

    #[test]
    fn extract_root_for_matches_case_insensitively() {
        assert_eq!(extract_root_for("robloxapp.zip"), Some(""));
        assert_eq!(
            extract_root_for("CONTENT-TEXTURES3.ZIP"),
            Some("PlatformContent/pc/textures/")
        );
    }

    #[test]
    fn extract_root_for_spot_checks_the_tricky_mappings() {
        // textures2 shares content/textures/ with textures; textures3 does not.
        assert_eq!(
            extract_root_for("content-textures.zip"),
            Some("content/textures/")
        );
        assert_eq!(
            extract_root_for("content-textures2.zip"),
            Some("content/textures/")
        );
        assert_eq!(
            extract_root_for("content-textures3.zip"),
            Some("PlatformContent/pc/textures/")
        );
        assert_eq!(
            extract_root_for("content-platform-dictionaries.zip"),
            Some("PlatformContent/pc/shared_compression_dictionaries/")
        );
    }

    #[test]
    fn extract_root_for_returns_none_for_an_unknown_package() {
        assert_eq!(extract_root_for("mystery.zip"), None);
        assert_eq!(extract_root_for(""), None);
        assert_eq!(extract_root_for("RobloxApp.zip.bak"), None);
    }

    // ── name / hash validation and path composition ────────────────────────

    #[test]
    fn is_valid_channel_name_accepts_ordinary_channel_names() {
        assert!(is_valid_channel_name("LIVE"));
        assert!(is_valid_channel_name("zcanary"));
        assert!(is_valid_channel_name("z-integration_2.1"));
        assert!(is_valid_channel_name(&"a".repeat(64)));
    }

    #[test]
    fn is_valid_channel_name_rejects_path_traversal_and_separators() {
        assert!(!is_valid_channel_name(""));
        assert!(!is_valid_channel_name("."));
        assert!(!is_valid_channel_name(".."));
        assert!(!is_valid_channel_name("../evil"));
        assert!(!is_valid_channel_name("..\\evil"));
        assert!(!is_valid_channel_name("a/b"));
        assert!(!is_valid_channel_name("a\\b"));
        assert!(!is_valid_channel_name("C:"));
        assert!(!is_valid_channel_name("with space"));
        assert!(!is_valid_channel_name(&"a".repeat(65)));
    }

    #[test]
    fn is_valid_version_hash_requires_the_version_prefix_and_hex_body() {
        assert!(is_valid_version_hash("version-abc123"));
        assert!(is_valid_version_hash("version-0"));
        assert!(!is_valid_version_hash("version-"));
        assert!(!is_valid_version_hash("version"));
        assert!(!is_valid_version_hash("Version-abc123"));
        assert!(!is_valid_version_hash("version-xyz"));
        assert!(!is_valid_version_hash("version-../escape"));
        assert!(!is_valid_version_hash(&format!("version-{}", "a".repeat(89))));
    }

    #[test]
    fn install_target_dir_composes_root_channel_version() {
        let Some(root) = versions_root_dir() else {
            return; // no LOCALAPPDATA in this environment
        };
        let target = install_target_dir("LIVE", "version-abcdef01").expect("valid target");
        assert_eq!(target, root.join("LIVE").join("version-abcdef01"));
        assert!(target.starts_with(&root));
    }

    #[test]
    fn install_target_dir_refuses_to_escape_the_versions_root() {
        for channel in ["..", "../..", "..\\..", "a/b", ""] {
            let err = install_target_dir(channel, "version-abcdef01").unwrap_err();
            assert!(
                err.contains("Invalid channel name"),
                "channel {:?}: {}",
                channel,
                err
            );
        }
        for hash in ["..", "version-../x", "notaversion", ""] {
            let err = install_target_dir("LIVE", hash).unwrap_err();
            assert!(
                err.contains("Invalid version hash"),
                "hash {:?}: {}",
                hash,
                err
            );
        }
    }

    // ── filesystem helpers ─────────────────────────────────────────────────

    #[test]
    fn ensure_dir_creates_nested_directories_and_is_idempotent() {
        let temp = TempDir::new("ensuredir");
        let nested = temp.path().join("a").join("b").join("c");
        ensure_dir(&nested).expect("first create");
        assert!(nested.is_dir());
        ensure_dir(&nested).expect("second create is a no-op");
        assert!(nested.is_dir());
    }

    #[test]
    fn folder_size_sums_files_recursively_and_ignores_missing_paths() {
        let temp = TempDir::new("foldersize");
        assert_eq!(folder_size(&temp.path().join("missing")), 0);
        assert_eq!(folder_size(temp.path()), 0);

        std::fs::write(temp.path().join("a.bin"), vec![0u8; 10]).unwrap();
        let sub = temp.path().join("sub").join("deeper");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("b.bin"), vec![0u8; 25]).unwrap();

        assert_eq!(folder_size(temp.path()), 35);
    }

    // ── extract_package_into ───────────────────────────────────────────────

    #[test]
    fn extract_package_into_writes_files_under_the_target_root() {
        let temp = TempDir::new("extract");
        let target = temp.path().join("install");
        let archive = build_zip(&[
            ("RobloxPlayerBeta.exe", b"MZ fake exe".as_slice()),
            ("nested/dir/file.txt", b"hello".as_slice()),
        ]);

        extract_package_into(&archive, &target, "").expect("extract");

        assert_eq!(
            std::fs::read(target.join("RobloxPlayerBeta.exe")).unwrap(),
            b"MZ fake exe"
        );
        assert_eq!(
            std::fs::read(target.join("nested").join("dir").join("file.txt")).unwrap(),
            b"hello"
        );
    }

    #[test]
    fn extract_package_into_honours_the_subdir_prefix() {
        let temp = TempDir::new("extractsub");
        let target = temp.path().join("install");
        let archive = build_zip(&[("pc/terrain.mesh", b"mesh".as_slice())]);

        extract_package_into(&archive, &target, "PlatformContent/pc/terrain/").expect("extract");

        let expected = target
            .join("PlatformContent")
            .join("pc")
            .join("terrain")
            .join("pc")
            .join("terrain.mesh");
        assert_eq!(std::fs::read(expected).unwrap(), b"mesh");
    }

    #[test]
    fn extract_package_into_creates_the_subdir_even_for_an_empty_archive() {
        let temp = TempDir::new("extractempty");
        let target = temp.path().join("install");
        extract_package_into(&build_zip(&[]), &target, "shaders/").expect("extract");
        assert!(target.join("shaders").is_dir());
    }

    #[test]
    fn extract_package_into_does_not_write_outside_the_target_root() {
        let temp = TempDir::new("traversal");
        let target = temp.path().join("install");
        let archive = build_zip(&[
            ("..\\evil.txt", b"pwned".as_slice()),
            ("../evil2.txt", b"pwned".as_slice()),
            ("../../evil3.txt", b"pwned".as_slice()),
            ("good.txt", b"ok".as_slice()),
        ]);

        extract_package_into(&archive, &target, "").expect("extract");

        // The only file written is the legitimate one.
        assert_eq!(std::fs::read(target.join("good.txt")).unwrap(), b"ok");
        for escaped in ["evil.txt", "evil2.txt", "evil3.txt"] {
            assert!(
                !temp.path().join(escaped).exists(),
                "{} escaped the target root",
                escaped
            );
            assert!(
                !temp.path().parent().unwrap().join(escaped).exists(),
                "{} escaped two levels up",
                escaped
            );
            assert!(
                !target.join(escaped).exists(),
                "{} was written at all",
                escaped
            );
        }
    }

    #[test]
    fn extract_package_into_rejects_bytes_that_are_not_a_zip() {
        let temp = TempDir::new("badzip");
        let err =
            extract_package_into(b"definitely not a zip", &temp.path().join("t"), "").unwrap_err();
        assert!(err.starts_with("Bad zip:"), "got {}", err);
    }

    // ── remote catalog parsing ─────────────────────────────────────────────

    #[test]
    fn parse_weao_entries_reads_windows_and_mac_builds() {
        let value = serde_json::json!({
            "Windows": "version-aabbccdd",
            "WindowsDate": "2024-01-02",
            "WindowsResponse": { "version": "0.600.1" },
            "Mac": "version-11223344",
            "MacDate": "2024-01-03",
            "MacResponse": { "version": "0.600.2" },
        });
        let entries = parse_weao_entries(&value);
        assert_eq!(entries.len(), 2);

        assert_eq!(entries[0].binary_type, "WindowsPlayer");
        assert_eq!(entries[0].version_hash, "version-aabbccdd");
        assert_eq!(entries[0].display_version.as_deref(), Some("0.600.1"));
        assert_eq!(entries[0].deploy_date.as_deref(), Some("2024-01-02"));
        assert_eq!(entries[0].channel, "LIVE");

        assert_eq!(entries[1].binary_type, "MacPlayer");
        assert_eq!(entries[1].version_hash, "version-11223344");
        assert_eq!(entries[1].display_version.as_deref(), Some("0.600.2"));
        assert_eq!(entries[1].deploy_date.as_deref(), Some("2024-01-03"));
    }

    #[test]
    fn parse_weao_entries_tolerates_missing_and_wrongly_typed_fields() {
        let value = serde_json::json!({
            "Windows": "version-aabbccdd",
            "WindowsDate": 20240102,            // not a string
            "WindowsResponse": "not-an-object", // no nested "version"
            "Mac": 12345,                       // not a string -> entry skipped
        });
        let entries = parse_weao_entries(&value);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].binary_type, "WindowsPlayer");
        assert!(entries[0].display_version.is_none());
        assert!(entries[0].deploy_date.is_none());
    }

    #[test]
    fn parse_weao_entries_returns_nothing_for_an_empty_document() {
        assert!(parse_weao_entries(&serde_json::json!({})).is_empty());
        assert!(parse_weao_entries(&serde_json::Value::Null).is_empty());
        assert!(parse_weao_entries(&serde_json::json!([1, 2, 3])).is_empty());
    }
}

#[cfg(test)]
mod remote_catalog_fallback_tests {
    use super::*;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    // Relato (25/11/2026): a aba Browse ficava vazia com um toast cru
    // "error sending request for url (https://weao.xyz/...)" quando a rede da
    // pessoa não alcançava o weao.xyz. A build atual sai do clientsettings do
    // próprio Roblox nesse caso.

    async fn server() -> MockServer {
        MockServer::start().await
    }

    async fn mount(server: &MockServer, route: &str, status: u16, body: serde_json::Value) {
        Mock::given(method("GET"))
            .and(path(route))
            .respond_with(ResponseTemplate::new(status).set_body_json(body))
            .mount(server)
            .await;
    }

    fn roblox_body() -> serde_json::Value {
        serde_json::json!({
            "version": "0.701.0.7010456",
            "clientVersionUpload": "version-0123456789abcdef",
            "bootstrapperVersion": "1, 6, 0, 7010456"
        })
    }

    #[tokio::test]
    async fn weao_down_falls_back_to_the_roblox_current_build() {
        let s = server().await;
        mount(&s, "/weao/current", 503, serde_json::json!({})).await;
        mount(&s, "/cdn/v2/client-version/WindowsPlayer", 200, roblox_body()).await;
        let base = s.uri();
        let client = http_client_versioned().await;
        let catalog = fetch_remote_catalog_from(
            &client,
            &format!("{base}/weao/current"),
            &format!("{base}/weao/past"),
            &[format!("{base}/cdn/v2/client-version/WindowsPlayer")],
        )
        .await
        .expect("the Roblox build fills in for weao");
        assert_eq!(
            catalog.current,
            vec![RemoteVersionEntry {
                binary_type: "WindowsPlayer".into(),
                version_hash: "version-0123456789abcdef".into(),
                display_version: Some("0.701.0.7010456".into()),
                deploy_date: None,
                channel: "LIVE".into(),
            }]
        );
        assert!(catalog.past.is_empty());
        assert!(catalog.catalog_warning.as_deref().is_some_and(|w| w.contains("503")), "{catalog:?}");
        let json = serde_json::to_value(&catalog).unwrap();
        assert!(json["catalogWarning"].is_string(), "{json}");
        // weao já falhou: não gasta outra espera no `past`.
        let asked_past = s.received_requests().await.unwrap().iter().any(|r| r.url.path() == "/weao/past");
        assert!(!asked_past);
    }

    #[tokio::test]
    async fn the_origin_host_answers_when_the_cdn_does_not() {
        let s = server().await;
        mount(&s, "/cdn/v2/client-version/WindowsPlayer", 500, serde_json::json!({})).await;
        mount(&s, "/origin/v2/client-version/WindowsPlayer", 200, roblox_body()).await;
        let base = s.uri();
        let client = http_client_versioned().await;
        let catalog = fetch_remote_catalog_from(
            &client,
            &format!("{base}/weao/current"),
            &format!("{base}/weao/past"),
            &[
                format!("{base}/cdn/v2/client-version/WindowsPlayer"),
                format!("{base}/origin/v2/client-version/WindowsPlayer"),
            ],
        )
        .await
        .unwrap();
        assert_eq!(catalog.current[0].version_hash, "version-0123456789abcdef");
    }

    #[tokio::test]
    async fn both_down_is_an_error_naming_both_sources() {
        let s = server().await;
        mount(&s, "/cdn/v2/client-version/WindowsPlayer", 200, serde_json::json!({ "version": "x" })).await;
        let base = s.uri();
        let client = http_client_versioned().await;
        let err = fetch_remote_catalog_from(
            &client,
            &format!("{base}/weao/current"),
            &format!("{base}/weao/past"),
            &[format!("{base}/cdn/v2/client-version/WindowsPlayer")],
        )
        .await
        .unwrap_err();
        assert!(err.contains("weao.xyz") && err.contains("Roblox"), "{err}");
    }

    #[tokio::test]
    async fn weao_up_keeps_its_catalog_and_never_asks_roblox() {
        let s = server().await;
        mount(&s, "/weao/current", 200, serde_json::json!({ "Windows": "version-aaaa" })).await;
        mount(&s, "/weao/past", 200, serde_json::json!([{ "Windows": "version-bbbb" }])).await;
        mount(&s, "/cdn/v2/client-version/WindowsPlayer", 200, roblox_body()).await;
        let base = s.uri();
        let client = http_client_versioned().await;
        let catalog = fetch_remote_catalog_from(
            &client,
            &format!("{base}/weao/current"),
            &format!("{base}/weao/past"),
            &[format!("{base}/cdn/v2/client-version/WindowsPlayer")],
        )
        .await
        .unwrap();
        assert_eq!(catalog.current[0].version_hash, "version-aaaa");
        assert_eq!(catalog.past[0].version_hash, "version-bbbb");
        assert_eq!(catalog.catalog_warning, None);
        assert!(serde_json::to_value(&catalog).unwrap().get("catalogWarning").is_none());
        let asked_roblox = s.received_requests().await.unwrap().iter().any(|r| r.url.path().starts_with("/cdn"));
        assert!(!asked_roblox);
    }
}

#[cfg(test)]
mod build_download_retry_tests {
    use super::*;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    // Regressão (ideia 29): um pacote que falhava uma vez (timeout, 5xx, bytes
    // corrompidos no caminho) abortava a instalação inteira da build, e o
    // launch caía no instalador do Roblox, que fecha todos os clientes.

    fn fast() -> RetryPolicy {
        RetryPolicy {
            attempts: 4,
            base_delay: Duration::from_millis(1),
        }
    }

    fn md5_hex(bytes: &[u8]) -> String {
        use md5::Digest;
        let hasher = md5::Md5::new_with_prefix(bytes);
        hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect()
    }

    #[test]
    fn the_package_policy_retries_with_a_growing_backoff() {
        let policy = PACKAGE_RETRY_POLICY;
        assert!((3..=5).contains(&policy.attempts));
        let delays: Vec<Duration> = (1..policy.attempts)
            .filter_map(|n| policy.delay_after(n))
            .collect();
        assert_eq!(delays.len() as u32, policy.attempts - 1);
        assert!(delays.windows(2).all(|w| w[1] > w[0]), "{delays:?}");
        assert_eq!(policy.delay_after(policy.attempts), None);
    }

    #[test]
    fn only_transient_http_statuses_are_retried() {
        for status in [408, 425, 429, 500, 502, 503, 504] {
            assert!(status_is_retryable(status), "{status}");
        }
        for status in [400, 401, 403, 404, 410] {
            assert!(!status_is_retryable(status), "{status}");
        }
    }

    #[tokio::test]
    async fn a_package_that_fails_twice_still_installs() {
        let server = MockServer::start().await;
        let body = b"zip bytes".to_vec();
        Mock::given(method("GET"))
            .and(path("/pkg.zip"))
            .respond_with(ResponseTemplate::new(503))
            .up_to_n_times(2)
            .with_priority(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/pkg.zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(body.clone()))
            .mount(&server)
            .await;
        let client = http_client_versioned().await;
        let got = fetch_package_verified(
            &client,
            &format!("{}/pkg.zip", server.uri()),
            Some(&md5_hex(&body)),
            &fast(),
        )
        .await
        .expect("a terceira tentativa devia passar");
        assert_eq!(got, body);
        assert_eq!(server.received_requests().await.unwrap().len(), 3);
    }

    #[tokio::test]
    async fn corrupted_bytes_are_downloaded_again() {
        let server = MockServer::start().await;
        let body = b"good bytes".to_vec();
        Mock::given(method("GET"))
            .and(path("/pkg.zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"bad bytes".to_vec()))
            .up_to_n_times(1)
            .with_priority(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/pkg.zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(body.clone()))
            .mount(&server)
            .await;
        let client = http_client_versioned().await;
        let got = fetch_package_verified(
            &client,
            &format!("{}/pkg.zip", server.uri()),
            Some(&md5_hex(&body)),
            &fast(),
        )
        .await
        .expect("o hash tem que ser conferido de novo e passar");
        assert_eq!(got, body);
    }

    #[tokio::test]
    async fn a_package_that_never_matches_its_hash_fails_after_the_last_attempt() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/pkg.zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"bad".to_vec()))
            .mount(&server)
            .await;
        let client = http_client_versioned().await;
        let err = fetch_package_verified(
            &client,
            &format!("{}/pkg.zip", server.uri()),
            Some(&md5_hex(b"good")),
            &fast(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("integrity"), "{err}");
        assert_eq!(server.received_requests().await.unwrap().len(), 4);
    }

    #[tokio::test]
    async fn a_missing_package_is_not_retried() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/pkg.zip"))
            .respond_with(ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let client = http_client_versioned().await;
        let err = fetch_package_verified(&client, &format!("{}/pkg.zip", server.uri()), None, &fast())
            .await
            .unwrap_err();
        assert!(err.contains("404"), "{err}");
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }

    #[test]
    fn downloads_stay_on_the_roblox_cdn_over_https() {
        assert_eq!(CDN_HOST, "https://setup-aws.rbxcdn.com");
    }
}

/// D4 da reescrita B04 (docs/gpl-rewrite/specs/B04-versions-windows-optimization.md,
/// "Decisões (16/11/2026)"): desinstalar uma entrada antiga, com canal que hoje
/// é recusado, apaga a pasta gravada dela — só dentro da pasta de versões.
#[cfg(test)]
mod b04_decision_win_versions_tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let root = std::env::temp_dir().join(format!("b04-d4-{tag}-{stamp}")).join("RobloxVersions");
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn d4_only_a_build_folder_inside_the_versions_root_is_accepted() {
        let root = temp_root("accept");
        let inside = root.join("old channel").join("version-aa");
        assert_eq!(managed_build_folder_in(&root, &inside.to_string_lossy()), Some(inside.clone()));
        // A raiz, um canal inteiro, algo fundo demais, fora da raiz ou com `..`: nunca.
        for refused in [
            root.clone(),
            root.join("LIVE"),
            root.join("LIVE").join("version-aa").join("content"),
            root.parent().unwrap().join("Other").join("version-aa"),
            root.join("LIVE").join("..").join("version-aa"),
        ] {
            assert_eq!(managed_build_folder_in(&root, &refused.to_string_lossy()), None, "{}", refused.display());
        }
        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn d4_a_legacy_entry_folder_is_deleted_and_an_outside_one_is_reported() {
        let root = temp_root("delete");
        let legacy = root.join("we:ird".replace(':', "_")).join("version-bb");
        std::fs::create_dir_all(legacy.join("content")).unwrap();
        std::fs::write(legacy.join("RobloxPlayerBeta.exe"), b"MZ").unwrap();
        assert_eq!(remove_recorded_build_in(&root, Some(&legacy.to_string_lossy())), Ok(true));
        assert!(!legacy.exists(), "the recorded build folder is gone");

        let outside = root.parent().unwrap().join("elsewhere").join("version-cc");
        std::fs::create_dir_all(&outside).unwrap();
        assert_eq!(remove_recorded_build_in(&root, Some(&outside.to_string_lossy())), Ok(false));
        assert!(outside.exists(), "a folder outside the versions root is never deleted");
        assert_eq!(remove_recorded_build_in(&root, None), Ok(true));
        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }
}

// Contrato do lote B04 (docs/gpl-rewrite/specs/B04-versions-windows-optimization.md, §12).
#[cfg(test)]
#[path = "__contract__/b04_win_versions_contract_tests.rs"]
mod b04_win_versions_contract_tests;

// Ideia 75 (02/12/2026): escolher o executor numa lista e a versão vem sozinha.
#[cfg(test)]
mod executor_list_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_windows_executors_with_a_valid_build_are_listed_in_name_order() {
        let doc = json!([
            { "title": "Volt", "platform": "Windows", "rbxversion": "version-2C6FD5E09AAF4CFA", "updateStatus": false },
            { "title": "Alpha", "platform": "Windows", "rbxversion": "version-a6be0dc9d0dd480e", "updateStatus": true, "hidden": null },
            { "title": "MacOnly", "platform": "Mac", "rbxversion": "version-a6be0dc9d0dd480e", "updateStatus": true },
            { "title": "Hidden", "platform": "Windows", "rbxversion": "version-a6be0dc9d0dd480e", "hidden": true },
            { "title": "NoBuild", "platform": "Windows", "rbxversion": "" },
            { "title": "Broken", "platform": "Windows", "rbxversion": "version-xyz" },
            { "title": "volt", "platform": "Windows", "rbxversion": "version-a6be0dc9d0dd480e" },
            { "title": "Bad\nName", "platform": "Windows", "rbxversion": "version-a6be0dc9d0dd480e" },
            { "platform": "Windows", "rbxversion": "version-a6be0dc9d0dd480e" },
            "garbage"
        ]);
        let list = parse_weao_executors(&doc);
        assert_eq!(
            list,
            vec![
                ExecutorVersionEntry { name: "Alpha".into(), version_hash: "version-a6be0dc9d0dd480e".into(), up_to_date: true },
                ExecutorVersionEntry { name: "Volt".into(), version_hash: "version-2c6fd5e09aaf4cfa".into(), up_to_date: false },
            ]
        );
    }

    #[test]
    fn the_build_hash_has_exactly_sixteen_hex_digits() {
        assert!(is_executor_build_hash("version-2c6fd5e09aaf4cfa"));
        for bad in ["version-2c6fd5e09aaf4cf", "version-2c6fd5e09aaf4cfa0", "version-2c6fd5e09aaf4cfz", "2c6fd5e09aaf4cfa", ""] {
            assert!(!is_executor_build_hash(bad), "{bad}");
        }
        let doc = json!([{ "title": "Long", "platform": "Windows", "rbxversion": "version-0123456789abcdef0123" }]);
        assert!(parse_weao_executors(&doc).is_empty());
    }

    #[test]
    fn anything_that_is_not_a_list_gives_nothing() {
        assert!(parse_weao_executors(&json!({ "title": "Volt" })).is_empty());
        assert!(parse_weao_executors(&json!(null)).is_empty());
    }

    #[test]
    fn the_list_comes_from_the_same_host_as_the_catalog() {
        assert!(WEAO_EXECUTORS_URL.starts_with("https://weao.xyz/api/"));
        assert!(WEAO_CURRENT_URL.starts_with("https://weao.xyz/api/"));
    }
}

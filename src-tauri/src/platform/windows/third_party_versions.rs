// A lista de terceiros de builds do Roblox (weao.xyz). Decisão do dono
// (09/12/2026): o caminho padrão usa só o Roblox (clientsettings e
// DeployHistory.txt, em `versions.rs`); este arquivo só é alcançado por um
// clique explícito, em dois lugares:
//
// - "Load hashes of older builds" no Browse (`versions_third_party_hashes`):
//   o Roblox esconde o hash das builds desde 17/03/2026 (`version-hidden`),
//   e esta lista preenche os que ela conhece;
// - a lista "Your executor" de Settings › Versions (`versions_executor_list`),
//   pedida quando a pessoa clica para carregá-la, nunca ao montar a tela.
//
// Nada aqui roda no boot, no launch, na atualização do Roblox nem ao abrir a
// tela de versões; nenhum cache é renovado sozinho. Só é lido o número e o
// hash da build: nenhum link, nada de download fora do CDN do Roblox (o
// download pelo hash continua sendo do `setup-aws.rbxcdn.com`, com o hash de
// cada pacote conferido). A trava é o `host_allowlist_tests` (este é o único
// arquivo que pode nomear o host) e o `third_party_on_request_tests`.

const THIRD_PARTY_PAST_URL: &str = "https://weao.xyz/api/versions/past";
/// A lista com a build do Roblox de cada executor (ideia 75, 02/12/2026).
const THIRD_PARTY_EXECUTORS_URL: &str = "https://weao.xyz/api/status/exploits";

/// As builds de Windows de um documento da lista: o hash (`version-` e 16
/// hexa) e o número no formato do Roblox. Documento sem os dois sai.
fn parse_third_party_build(doc: &serde_json::Value) -> Option<RemoteVersionEntry> {
    let hash = doc.get("Windows")?.as_str()?.trim().to_ascii_lowercase();
    if !is_build_hash(&hash) {
        return None;
    }
    let version = doc
        .get("WindowsResponse")
        .and_then(|r| r.get("version"))
        .and_then(|v| v.as_str())
        .and_then(normalize_version_number)?;
    Some(RemoteVersionEntry {
        binary_type: "WindowsPlayer".to_string(),
        version_hash: Some(hash),
        display_version: Some(version),
        deploy_date: None,
        channel: "LIVE".to_string(),
    })
}

/// A lista das passadas pode chegar como um documento só ou como uma lista
/// deles. Um número por build (o primeiro vence).
fn parse_third_party_builds(doc: &serde_json::Value) -> Vec<RemoteVersionEntry> {
    let docs: Vec<&serde_json::Value> = match doc.as_array() {
        Some(items) => items.iter().collect(),
        None => vec![doc],
    };
    let mut out: Vec<RemoteVersionEntry> = Vec::new();
    for entry in docs.into_iter().filter_map(parse_third_party_build) {
        if !out.iter().any(|known| known.display_version == entry.display_version) {
            out.push(entry);
        }
    }
    out
}

async fn fetch_third_party_past_hashes_from(client: &reqwest::Client, url: &str) -> Result<Vec<RemoteVersionEntry>, String> {
    let doc = fetch_json_capped(client, url).await?;
    let list = parse_third_party_builds(&doc);
    if list.is_empty() {
        return Err("The third-party list sent no Windows build".to_string());
    }
    Ok(list)
}

/// Os hashes das builds antigas pela lista de terceiros. Só pelo botão do
/// Browse (`versions_third_party_hashes`).
pub async fn fetch_third_party_past_hashes() -> Result<Vec<RemoteVersionEntry>, String> {
    let client = http_client_versioned().await;
    fetch_third_party_past_hashes_from(&client, THIRD_PARTY_PAST_URL).await
}

// ── a lista "Your executor" ─────────────────────────────────────────────────

/// Um executor da lista de terceiros e a build do Roblox em que ele roda. Só
/// os campos de versão: nenhum link, nada de download de executor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutorVersionEntry {
    pub name: String,
    pub version_hash: String,
    /// Roda na build atual do Roblox (`updateStatus`); `false` = pede uma mais velha.
    pub up_to_date: bool,
}

/// Os executores de Windows com um hash de build válido, em ordem de nome, um
/// por nome (sem diferenciar maiúsculas). Escondidos pela própria lista saem;
/// nome com caractere de controle ou maior que 40 caracteres também.
fn parse_executor_list(doc: &serde_json::Value) -> Vec<ExecutorVersionEntry> {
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
        if !is_build_hash(&hash) {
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

/// A lista guardada por 5 minutos depois de um clique: clicar de novo logo em
/// seguida não pede outra vez. Nada a renova sozinho.
static EXECUTOR_LIST_CACHE: std::sync::LazyLock<std::sync::Mutex<Option<(std::time::Instant, Vec<ExecutorVersionEntry>)>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(None));
const EXECUTOR_LIST_TTL: std::time::Duration = std::time::Duration::from_secs(300);

/// A lista de executores. Fora do ar: erro, e a tela fica com o campo de colar
/// o hash. Só pelo clique em Settings › Versions (`versions_executor_list`).
pub async fn fetch_executor_list() -> Result<Vec<ExecutorVersionEntry>, String> {
    if let Ok(cache) = EXECUTOR_LIST_CACHE.lock() {
        if let Some((at, list)) = cache.as_ref() {
            if at.elapsed() < EXECUTOR_LIST_TTL {
                return Ok(list.clone());
            }
        }
    }
    let client = http_client_versioned().await;
    let doc = fetch_json_capped(&client, THIRD_PARTY_EXECUTORS_URL).await?;
    let list = parse_executor_list(&doc);
    if list.is_empty() {
        return Err("The third-party list sent no executor with a Roblox version".to_string());
    }
    if let Ok(mut cache) = EXECUTOR_LIST_CACHE.lock() {
        *cache = Some((std::time::Instant::now(), list.clone()));
    }
    Ok(list)
}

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
        let list = parse_executor_list(&doc);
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
        assert!(is_build_hash("version-2c6fd5e09aaf4cfa"));
        for bad in ["version-2c6fd5e09aaf4cf", "version-2c6fd5e09aaf4cfa0", "version-2c6fd5e09aaf4cfz", "2c6fd5e09aaf4cfa", "version-hidden", ""] {
            assert!(!is_build_hash(bad), "{bad}");
        }
        let doc = json!([{ "title": "Long", "platform": "Windows", "rbxversion": "version-0123456789abcdef0123" }]);
        assert!(parse_executor_list(&doc).is_empty());
    }

    #[test]
    fn anything_that_is_not_a_list_gives_nothing() {
        assert!(parse_executor_list(&json!({ "title": "Volt" })).is_empty());
        assert!(parse_executor_list(&json!(null)).is_empty());
    }
}

/// Os hashes das builds antigas: número no formato do Roblox, hash válido,
/// e a lista inteira some quando a resposta não presta.
#[cfg(test)]
mod third_party_hashes_tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn only_windows_builds_with_a_real_hash_and_a_version_number() {
        let doc = json!([
            { "Windows": "version-2C6FD5E09AAF4CFA", "WindowsResponse": { "version": "0.713.0.7130910" }, "WindowsDate": "x" },
            { "Windows": "version-hidden", "WindowsResponse": { "version": "0.714.0.1" } },
            { "Windows": "version-a6be0dc9d0dd480e" },
            { "Windows": 5, "WindowsResponse": { "version": "0.715.0.1" } },
            { "Mac": "version-a6be0dc9d0dd480e", "MacResponse": { "version": "0.716.0.1" } },
            { "Windows": "version-1111111111111111", "WindowsResponse": { "version": "0.713.0.7130910" } },
            "garbage"
        ]);
        let list = parse_third_party_builds(&doc);
        assert_eq!(
            list,
            vec![RemoteVersionEntry {
                binary_type: "WindowsPlayer".into(),
                version_hash: Some("version-2c6fd5e09aaf4cfa".into()),
                display_version: Some("0.713.0.7130910".into()),
                deploy_date: None,
                channel: "LIVE".into(),
            }]
        );
        // Um documento só (não lista) também vale.
        let single = json!({ "Windows": "version-a6be0dc9d0dd480e", "WindowsResponse": { "version": "0.750.0.7502041" } });
        assert_eq!(parse_third_party_builds(&single).len(), 1);
    }

    #[tokio::test]
    async fn the_list_is_read_with_the_size_cap_and_fails_kindly() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/past"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                { "Windows": "version-a6be0dc9d0dd480e", "WindowsResponse": { "version": "0.713.0.7130910" } }
            ])))
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/empty"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([])))
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/huge"))
            .respond_with(ResponseTemplate::new(200).set_body_string("[".repeat(CATALOG_MAX_BODY + 1)))
            .mount(&s)
            .await;
        let client = http_client_versioned().await;
        let base = s.uri();
        let list = fetch_third_party_past_hashes_from(&client, &format!("{base}/past")).await.unwrap();
        assert_eq!(list[0].version_hash.as_deref(), Some("version-a6be0dc9d0dd480e"));
        assert!(fetch_third_party_past_hashes_from(&client, &format!("{base}/empty")).await.is_err());
        assert!(fetch_third_party_past_hashes_from(&client, &format!("{base}/down")).await.unwrap_err().contains("404"));
        let err = fetch_third_party_past_hashes_from(&client, &format!("{base}/huge")).await.unwrap_err();
        assert!(err.contains("too large"), "{err}");
    }
}

/// Só um clique alcança este arquivo: as duas funções que pedem à lista de
/// terceiros são chamadas, no código de produção inteiro, só pelos dois
/// comandos dos botões (`versions_third_party_hashes` e
/// `versions_executor_list`). Boot, launch, atualização do Roblox, a tela de
/// versões e as dicas do Nexus (que só leem o nome guardado) nunca chamam.
#[cfg(test)]
mod third_party_on_request_tests {
    fn production(source: &str) -> String {
        // Corta no primeiro módulo de teste e tira as linhas de comentário.
        let code = source.split("#[cfg(test)]\nmod ").next().unwrap_or_default();
        code.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n")
    }

    fn body_of(code: &str, signature: &str) -> String {
        let start = code.find(signature).unwrap_or_else(|| panic!("{signature} not found"));
        let rest = &code[start..];
        rest[..rest.find("\n}\n").expect("end of fn")].to_string()
    }

    fn rust_files() -> Vec<std::path::PathBuf> {
        let mut out = Vec::new();
        let mut stack = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        out
    }

    #[test]
    fn only_the_two_buttons_reach_the_third_party_list() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let calls = [
            ("fetch_third_party_past_hashes(", "async fn versions_third_party_hashes("),
            ("fetch_executor_list(", "async fn versions_executor_list("),
        ];
        let mut seen_in_commands = 0;
        for file in rust_files() {
            let rel = file.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            if rel == "platform/windows/third_party_versions.rs" || rel.contains("__contract__") {
                continue;
            }
            let code = production(&std::fs::read_to_string(&file).unwrap());
            for (call, command) in calls {
                let count = code.matches(call).count();
                if count == 0 {
                    continue;
                }
                assert_eq!(rel, "commands/versions.rs", "{call} is called from {rel}: only the button's command may ask the third-party list");
                let inside = body_of(&code, command).matches(call).count();
                assert_eq!(count, inside, "{call} is called outside {command}");
                seen_in_commands += count;
            }
            for constant in ["THIRD_PARTY_PAST_URL", "THIRD_PARTY_EXECUTORS_URL"] {
                assert!(!code.contains(constant), "{rel} uses {constant}");
            }
        }
        assert_eq!(seen_in_commands, 2, "each button command calls its fetch once");
    }

    /// As dicas do Nexus (versão errada para o executor, pasta autoexec) só
    /// leem o nome guardado quando a pessoa escolheu um; nunca pedem a lista.
    #[test]
    fn the_nexus_hints_only_read_the_saved_name() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands/services.rs");
        let Ok(source) = std::fs::read_to_string(path) else { return };
        let code = production(&source);
        assert!(code.contains("\"ExecutorName\""), "the hints still read the saved executor");
        assert!(!code.contains("fetch_executor_list") && !code.contains("versions_executor_list"));
    }
}

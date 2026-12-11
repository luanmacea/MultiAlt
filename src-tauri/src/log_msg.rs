//! Linhas do Console (evento `launch-log`) que a tela traduz.
//!
//! O backend **nunca** escreve a frase já num idioma: manda a frase em inglês
//! com `{{parametros}}` (a `key`, que é também a chave do catálogo
//! `src/locales/<idioma>/common.json`) e os valores (`params`). A tela faz
//! `t(key, params)`; `message` leva a mesma frase em inglês já montada, para
//! quem não traduz (relatório de problema, ouvintes antigos do evento).
//!
//! Texto vindo de fora (erro do Roblox, do Windows, nome de preset) entra como
//! **parâmetro**, nunca dentro da frase: a frase em volta é traduzida, o texto
//! de fora fica como veio. Regras e a trava que as vigia: `docs/features/console.md`.

use serde_json::{Map, Value};

/// Chave da linha que não tem frase própria (texto de fora, sem tradução).
/// A tela mostra o `message` como veio.
const RAW_KEY: &str = "{{text}}";

/// Uma linha do Console: frase em inglês com `{{parametros}}` e os valores.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct LogMsg {
    key: &'static str,
    params: Map<String, Value>,
}

impl LogMsg {
    /// `key` é um literal: o teste `console_language_tests` lê o fonte, confere
    /// que ele está no catálogo dos quatro idiomas e que não tem português.
    pub(crate) fn new(key: &'static str) -> Self {
        Self { key, params: Map::new() }
    }

    /// Um valor para o `{{name}}` da frase. Número e texto entram como são;
    /// outro `LogMsg` (ou uma lista deles) é traduzido pela tela antes de
    /// entrar na frase de fora.
    pub(crate) fn with(mut self, name: &str, value: impl Into<Value>) -> Self {
        self.params.insert(name.to_string(), value.into());
        self
    }

    /// Texto que vem de fora e não tem frase para traduzir.
    pub(crate) fn raw(text: impl Into<String>) -> Self {
        Self::new(RAW_KEY).with("text", text.into())
    }

    pub(crate) fn is_raw(&self) -> bool {
        self.key == RAW_KEY
    }

    pub(crate) fn key(&self) -> &'static str {
        self.key
    }

    pub(crate) fn params(&self) -> &Map<String, Value> {
        &self.params
    }

    /// A frase em inglês com os valores no lugar.
    pub(crate) fn render(&self) -> String {
        render_template(self.key, Some(&self.params))
    }
}

impl From<&'static str> for LogMsg {
    fn from(key: &'static str) -> Self {
        Self::new(key)
    }
}

/// Texto solto vira linha crua (sem tradução). Existe para o texto que já vem
/// pronto de fora; frase do app tem de ser `LogMsg::new`/`log_msg!`, e o teste
/// `console_language_tests` reprova `format!`/`String::from` direto numa linha.
impl From<String> for LogMsg {
    fn from(text: String) -> Self {
        Self::raw(text)
    }
}

/// Um `LogMsg` dentro de outro (parâmetro que também é frase).
impl From<LogMsg> for Value {
    fn from(msg: LogMsg) -> Value {
        let mut object = Map::new();
        object.insert("key".into(), Value::String(msg.key.to_string()));
        object.insert("params".into(), Value::Object(msg.params));
        Value::Object(object)
    }
}

/// Monta o `LogMsg` de uma frase literal:
/// `log_msg!("Client started (PID {{pid}})", pid = pid)`.
macro_rules! log_msg {
    ($key:literal $(, $name:ident = $value:expr)* $(,)?) => {
        $crate::log_msg::LogMsg::new($key)$(.with(stringify!($name), $value))*
    };
}

fn render_param(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Null => String::new(),
        Value::Array(items) => items.iter().map(render_param).collect::<Vec<_>>().join(", "),
        Value::Object(object) => match object.get("key").and_then(Value::as_str) {
            Some(key) => render_template(key, object.get("params").and_then(Value::as_object)),
            None => String::new(),
        },
    }
}

/// Troca cada `{{name}}` pelo valor. `{{name}}` sem valor fica como está (a
/// tela mostra o buraco e o teste de cada frase o pega).
fn render_template(template: &str, params: Option<&Map<String, Value>>) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let name = after[..end].trim();
        match params.and_then(|p| p.get(name)) {
            Some(value) => out.push_str(&render_param(value)),
            None => out.push_str(&rest[start..start + 2 + end + 2]),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

/// O payload do evento `launch-log`. `message` é sempre a frase em inglês;
/// `key`/`params` só vão quando a linha tem frase para traduzir.
pub(crate) fn launch_log_payload(user_id: Option<i64>, level: &str, step: &str, msg: &LogMsg) -> Value {
    let mut payload = serde_json::json!({
        "userId": user_id,
        "level": level,
        "step": step,
        "message": msg.render(),
    });
    if !msg.is_raw() {
        payload["key"] = Value::String(msg.key().to_string());
        payload["params"] = Value::Object(msg.params().clone());
    }
    payload
}

// ── Registro em memória das linhas do Console ────────────────────────────────

/// Quantas linhas o registro guarda (as mais antigas saem primeiro).
pub(crate) const LAUNCH_LOG_CAPACITY: usize = 2000;

/// Uma linha guardada no backend: o que o evento `launch-log` levou, mais um
/// número de sequência para a tela pedir só o que ainda não viu.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LaunchLogLine {
    /// Cresce de 1 em 1 e nunca se repete na vida do app.
    pub seq: u64,
    /// Milissegundos desde 1970.
    pub ts_ms: u64,
    pub user_id: Option<i64>,
    pub level: String,
    pub step: String,
    /// A frase em inglês com `{{parametros}}` (ausente nas linhas cruas).
    pub key: Option<String>,
    pub params: Option<Value>,
    /// A mesma frase já montada em inglês.
    pub message: String,
}

/// O cookie da conta começa assim; nunca pode ficar guardado nem na tela.
const COOKIE_MARKER: &str = "_|WARNING:-DO-NOT-SHARE-THIS";

/// Troca por `[hidden]` qualquer cookie `.ROBLOSECURITY` que apareça no texto
/// (até o próximo espaço ou aspas). As linhas já são chave + parâmetros sem
/// segredo; isto é a rede de segurança para texto de fora (erro do Roblox, do Windows).
///
/// Também esconde a URL de webhook do Discord (`[webhook]`) e o valor de um
/// `Bearer` (`[token]`): a cópia anônima da Depuração mascara de novo na tela
/// (logView.ts), mas o anel nunca deve guardar esses segredos.
///
/// E o código de servidor privado (auditoria 08/12/2026, V1): `vip:<código>`,
/// `linkCode=` (e `privateServerLinkCode=`), `accessCode=` e `share?code=`.
pub(crate) fn redact_secrets(text: &str) -> String {
    let text = mask_from_marker(text, COOKIE_MARKER, false, "[hidden]");
    let text = mask_webhooks(&text);
    let mut text = mask_from_marker(&text, "Bearer ", true, "Bearer [token]");
    for marker in PRIVATE_SERVER_MARKERS {
        text = mask_value_after(&text, marker);
    }
    text
}

/// Onde começa o código de um servidor privado (sem diferenciar maiúscula).
const PRIVATE_SERVER_MARKERS: [&str; 4] = ["vip:", "linkcode=", "accesscode=", "share?code="];

/// O texto traz o código de um servidor privado (um dos marcadores acima)?
pub(crate) fn mentions_private_server_code(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    PRIVATE_SERVER_MARKERS.iter().any(|m| lower.contains(m))
}

fn is_code_end(c: char) -> bool {
    is_secret_end(c) || matches!(c, ')' | ']' | ',' | ';')
}

/// Mantém o marcador como estava escrito e troca o valor por `[hidden]`.
fn mask_value_after(text: &str, marker: &str) -> String {
    let hay = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(found) = hay[pos..].find(marker) {
        let value_start = pos + found + marker.len();
        let end = text[value_start..].find(is_code_end).map_or(text.len(), |e| value_start + e);
        out.push_str(&text[pos..value_start]);
        if end > value_start {
            out.push_str("[hidden]");
        }
        pos = end;
    }
    out.push_str(&text[pos..]);
    out
}

fn is_secret_end(c: char) -> bool {
    c.is_whitespace() || c == '"' || c == '\'' || c == '<' || c == '>'
}

/// Troca cada `marker` + o que vem até o próximo espaço/aspas por `replacement`.
/// Com `ignore_case`, o marcador casa sem diferenciar maiúscula (só ASCII).
fn mask_from_marker(text: &str, marker: &str, ignore_case: bool, replacement: &str) -> String {
    let hay = if ignore_case { text.to_ascii_lowercase() } else { text.to_string() };
    let needle = if ignore_case { marker.to_ascii_lowercase() } else { marker.to_string() };
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(found) = hay[pos..].find(&needle) {
        let start = pos + found;
        let value_start = start + needle.len();
        let end = text[value_start..].find(is_secret_end).map_or(text.len(), |e| value_start + e);
        if end == value_start {
            // "Bearer " sem valor: nada a esconder.
            out.push_str(&text[pos..value_start]);
            pos = value_start;
            continue;
        }
        out.push_str(&text[pos..start]);
        out.push_str(replacement);
        pos = end;
    }
    out.push_str(&text[pos..]);
    out
}

/// `http(s)://[sub.]discord(app).com/api/webhooks/...` inteiro vira `[webhook]`.
fn mask_webhooks(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(found) = lower[pos..].find("/api/webhooks/") {
        let path_at = pos + found;
        // Volta até o começo da URL (o "http").
        let url_start = lower[pos..path_at].rfind("http").map(|i| pos + i);
        let Some(url_start) = url_start.filter(|&s| {
            let host = &lower[s..path_at];
            !host.contains(char::is_whitespace) && (host.contains("discord.com") || host.contains("discordapp.com"))
        }) else {
            out.push_str(&text[pos..path_at + 1]);
            pos = path_at + 1;
            continue;
        };
        let end = text[path_at..].find(is_secret_end).map_or(text.len(), |e| path_at + e);
        out.push_str(&text[pos..url_start]);
        out.push_str("[webhook]");
        pos = end;
    }
    out.push_str(&text[pos..]);
    out
}

fn redact_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(redact_secrets(text)),
        Value::Array(items) => Value::Array(items.iter().map(redact_value).collect()),
        Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), redact_value(v))).collect()),
        other => other.clone(),
    }
}

/// Anel de linhas com tamanho fixo. Puro (sem relógio global): os testes o
/// usam direto; o app tem um só, em [`record_launch_log`].
pub(crate) struct LaunchLogRing {
    capacity: usize,
    next_seq: u64,
    lines: std::collections::VecDeque<LaunchLogLine>,
}

impl LaunchLogRing {
    pub(crate) fn new(capacity: usize) -> Self {
        Self { capacity: capacity.max(1), next_seq: 1, lines: std::collections::VecDeque::new() }
    }

    pub(crate) fn push(&mut self, ts_ms: u64, user_id: Option<i64>, level: &str, step: &str, msg: &LogMsg) {
        self.prune(ts_ms);
        let raw = msg.is_raw();
        let line = LaunchLogLine {
            seq: self.next_seq,
            ts_ms,
            user_id,
            level: level.to_string(),
            step: step.to_string(),
            key: (!raw).then(|| msg.key().to_string()),
            params: (!raw).then(|| redact_value(&Value::Object(msg.params().clone()))),
            message: redact_secrets(&msg.render()),
        };
        self.next_seq += 1;
        if self.lines.len() == self.capacity {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }

    /// Tira as linhas com mais de [`CONSOLE_RETENTION_MS`] (pedido do dono,
    /// 08/12/2026: o Console guarda 24 horas, não acumula).
    pub(crate) fn prune(&mut self, now_ms: u64) {
        while self.lines.front().is_some_and(|l| l.ts_ms.saturating_add(CONSOLE_RETENTION_MS) < now_ms) {
            self.lines.pop_front();
        }
    }

    /// Apaga as linhas (botão Clear). Os números continuam de onde estavam:
    /// a tela esconde por número e um número repetido sumiria da tela.
    pub(crate) fn clear(&mut self) {
        self.lines.clear();
    }

    /// Junta as linhas lidas do arquivo (de antes de o app abrir) com as que já
    /// entraram nesta execução, que ganham números depois das antigas.
    fn adopt(&mut self, mut loaded: Vec<LaunchLogLine>, now_ms: u64) {
        loaded.retain(|l| l.ts_ms.saturating_add(CONSOLE_RETENTION_MS) >= now_ms);
        loaded.sort_by_key(|l| l.seq);
        let mut next = loaded.last().map_or(1, |l| l.seq + 1);
        let mut lines: std::collections::VecDeque<LaunchLogLine> = loaded.into();
        for mut line in std::mem::take(&mut self.lines) {
            line.seq = next;
            next += 1;
            lines.push_back(line);
        }
        while lines.len() > self.capacity {
            lines.pop_front();
        }
        self.lines = lines;
        self.next_seq = self.next_seq.max(next);
    }

    /// As linhas com `seq` maior que `since` (todas quando `None`), em ordem.
    pub(crate) fn since(&self, since: Option<u64>) -> Vec<LaunchLogLine> {
        let after = since.unwrap_or(0);
        self.lines.iter().filter(|l| l.seq > after).cloned().collect()
    }
}

// ── O Console em arquivo (sobrevive a fechar o app) ──────────────────────────

/// O arquivo do Console na pasta de dados: uma linha JSON por linha do Console,
/// já sem cookie, token nem webhook (a mesma redação do anel).
pub(crate) const CONSOLE_FILE: &str = "RAMConsole.jsonl";
/// Quanto tempo uma linha fica (pedido do dono, 08/12/2026).
pub(crate) const CONSOLE_RETENTION_MS: u64 = 24 * 3_600_000;
/// A cada tantas linhas acrescentadas, o arquivo é reescrito a partir do anel
/// (o que passou de 24 h ou de 2000 linhas sai).
pub(crate) const COMPACT_EVERY: usize = 200;
/// Teto do arquivo, por segurança.
pub(crate) const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;

pub(crate) struct ConsoleFile {
    path: std::path::PathBuf,
    appended: usize,
}

impl ConsoleFile {
    /// Lê o arquivo (linha estragada é pulada), junta com o anel e reescreve.
    /// Erro de disco nunca derruba nada: o Console segue só na memória.
    pub(crate) fn open(path: std::path::PathBuf, ring: &mut LaunchLogRing, now_ms: u64) -> Self {
        // Redação de novo ao ler: linhas gravadas antes de uma regra nova (o
        // código de servidor privado, V1) saem limpas na reescrita logo abaixo.
        let loaded = std::fs::read_to_string(&path)
            .map(|text| {
                text.lines()
                    .filter_map(|l| serde_json::from_str::<LaunchLogLine>(l).ok())
                    .map(|mut l| {
                        l.message = redact_secrets(&l.message);
                        l.params = l.params.as_ref().map(redact_value);
                        l
                    })
                    .collect()
            })
            .unwrap_or_default();
        ring.adopt(loaded, now_ms);
        let mut file = Self { path, appended: 0 };
        let _ = file.rewrite(ring);
        file
    }

    /// Acrescenta a linha que acabou de entrar no anel. De tempos em tempos (ou
    /// perto do teto) reescreve o arquivo inteiro a partir do anel.
    pub(crate) fn append(&mut self, line: &LaunchLogLine, ring: &LaunchLogRing) {
        self.appended += 1;
        let Ok(mut text) = serde_json::to_string(line) else { return };
        text.push('\n');
        let size = std::fs::metadata(&self.path).map_or(0, |m| m.len());
        if self.appended >= COMPACT_EVERY || size + text.len() as u64 > MAX_FILE_BYTES {
            let _ = self.rewrite(ring);
            return;
        }
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = f.write_all(text.as_bytes());
        }
    }

    /// Apaga o arquivo junto com o anel (botão Clear). A tela limpa sempre; o
    /// erro diz que o arquivo não pôde ser apagado (auditoria V3).
    pub(crate) fn clear(&mut self, ring: &mut LaunchLogRing) -> Result<(), String> {
        ring.clear();
        self.rewrite(ring)
    }

    /// Tira o que passou de 24 h do anel e, se algo saiu, do arquivo. Roda por
    /// relógio: com o app aberto e quieto a linha velha também sai (V3).
    pub(crate) fn expire(&mut self, ring: &mut LaunchLogRing, now_ms: u64) -> Result<(), String> {
        let before = ring.lines.len();
        ring.prune(now_ms);
        if ring.lines.len() == before {
            return Ok(());
        }
        self.rewrite(ring)
    }

    /// O arquivo vira o que o anel tem (as mais novas que cabem no teto), por
    /// troca atômica (arquivo temporário + renomear).
    fn rewrite(&mut self, ring: &LaunchLogRing) -> Result<(), String> {
        self.appended = 0;
        let mut rows: Vec<String> = ring.lines.iter().filter_map(|l| serde_json::to_string(l).ok()).collect();
        let mut total: u64 = rows.iter().map(|r| r.len() as u64 + 1).sum();
        let mut skip = 0;
        while total > MAX_FILE_BYTES && skip < rows.len() {
            total -= rows[skip].len() as u64 + 1;
            skip += 1;
        }
        rows.drain(..skip);
        let mut text = rows.join("\n");
        if !text.is_empty() {
            text.push('\n');
        }
        let tmp = self.path.with_extension("jsonl.tmp");
        if let Err(e) = std::fs::write(&tmp, text) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("console_file_write: {e}"));
        }
        replace_file(&tmp, &self.path, &mut |from, to| std::fs::rename(from, to)).map_err(|e| format!("console_file_locked: {e}"))
    }
}

/// Troca `path` por `tmp`. O `rename` falhando (antivírus segurando o
/// arquivo), apaga o arquivo e tenta de novo; o temporário nunca fica.
/// Dá certo quando o conteúdo velho sumiu (auditoria V3).
fn replace_file(
    tmp: &std::path::Path,
    path: &std::path::Path,
    rename: &mut impl FnMut(&std::path::Path, &std::path::Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    if rename(tmp, path).is_ok() {
        return Ok(());
    }
    let removed = match std::fs::remove_file(path) {
        Ok(()) => true,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    };
    let second = rename(tmp, path);
    if second.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    match second {
        Ok(()) => Ok(()),
        Err(_) if removed && !path.exists() => Ok(()),
        Err(e) => Err(e),
    }
}

fn console_file() -> &'static std::sync::Mutex<Option<ConsoleFile>> {
    static FILE: std::sync::OnceLock<std::sync::Mutex<Option<ConsoleFile>>> = std::sync::OnceLock::new();
    FILE.get_or_init(|| std::sync::Mutex::new(None))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Liga o Console em arquivo (no começo do app, com a pasta de dados pronta):
/// as linhas das últimas 24 h voltam para a tela.
pub(crate) fn init_launch_log_file(dir: &std::path::Path) {
    let Ok(mut ring) = global_launch_log().lock() else { return };
    let file = ConsoleFile::open(dir.join(CONSOLE_FILE), &mut ring, now_ms());
    if let Ok(mut slot) = console_file().lock() {
        *slot = Some(file);
    }
    drop(ring);
    // As 24 h valem com o app aberto e quieto também (auditoria V3).
    static EXPIRY: std::sync::Once = std::sync::Once::new();
    EXPIRY.call_once(|| {
        let _ = std::thread::Builder::new().name("console-expiry".into()).spawn(|| loop {
            std::thread::sleep(CONSOLE_EXPIRY_EVERY);
            expire_launch_log();
        });
    });
}

/// De quanto em quanto o Console confere as linhas de mais de 24 h.
const CONSOLE_EXPIRY_EVERY: std::time::Duration = std::time::Duration::from_secs(10 * 60);

fn expire_launch_log() {
    let Ok(mut ring) = global_launch_log().lock() else { return };
    if let Ok(mut slot) = console_file().lock() {
        match slot.as_mut() {
            Some(file) => {
                let _ = file.expire(&mut ring, now_ms());
            }
            None => ring.prune(now_ms()),
        }
    }
}

/// Botão Clear do Console: a tela e o arquivo.
pub(crate) fn clear_launch_log() -> Result<(), String> {
    let Ok(mut ring) = global_launch_log().lock() else { return Err("console_busy".into()) };
    match console_file().lock() {
        Ok(mut slot) => match slot.as_mut() {
            Some(file) => file.clear(&mut ring),
            None => {
                ring.clear();
                Ok(())
            }
        },
        Err(_) => {
            ring.clear();
            Ok(())
        }
    }
}

fn global_launch_log() -> &'static std::sync::Mutex<LaunchLogRing> {
    static RING: std::sync::OnceLock<std::sync::Mutex<LaunchLogRing>> = std::sync::OnceLock::new();
    RING.get_or_init(|| std::sync::Mutex::new(LaunchLogRing::new(LAUNCH_LOG_CAPACITY)))
}

/// Guarda a linha no registro do app (chamado junto de cada `launch-log`).
pub(crate) fn record_launch_log(user_id: Option<i64>, level: &str, step: &str, msg: &LogMsg) {
    let ts_ms = now_ms();
    if let Ok(mut ring) = global_launch_log().lock() {
        ring.push(ts_ms, user_id, level, step, msg);
        // Sempre nesta ordem (anel, depois arquivo), como no Clear.
        if let (Ok(mut slot), Some(line)) = (console_file().lock(), ring.lines.back().cloned()) {
            if let Some(file) = slot.as_mut() {
                file.append(&line, &ring);
            }
        }
    }
}

/// As linhas guardadas depois de `since` (todas sem ele).
pub(crate) fn launch_log_since(since: Option<u64>) -> Vec<LaunchLogLine> {
    global_launch_log().lock().map(|ring| ring.since(since)).unwrap_or_default()
}

#[cfg(test)]
mod console_file_tests {
    use super::*;

    const HOUR: u64 = 3_600_000;

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("mpr-console-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn line(ring: &mut LaunchLogRing, ts: u64, text: &'static str) {
        ring.push(ts, None, "info", "remote", &LogMsg::new(text));
    }

    /// Pedido do dono (08/12/2026): o Console não some ao fechar o app.
    #[test]
    fn lines_survive_a_restart_and_keep_counting_from_where_they_were() {
        let d = dir("restart");
        let path = d.join(CONSOLE_FILE);
        let now = 100 * HOUR;
        let mut ring = LaunchLogRing::new(10);
        let mut file = ConsoleFile::open(path.clone(), &mut ring, now);
        for n in 0..3 {
            line(&mut ring, now + n, "Waiting");
            file.append(ring.since(None).last().unwrap(), &ring);
        }
        let mut again = LaunchLogRing::new(10);
        line(&mut again, now + 10, "Started before the file was read");
        let _ = ConsoleFile::open(path, &mut again, now + 20);
        let lines = again.since(None);
        assert_eq!(lines.iter().map(|l| l.seq).collect::<Vec<_>>(), vec![1, 2, 3, 4], "old lines first, then the new one, numbers keep growing");
        assert_eq!(lines[3].message, "Started before the file was read");
    }

    /// 24 horas e não mais: o que passou disso sai ao abrir e enquanto o app roda.
    #[test]
    fn lines_older_than_a_day_go_away() {
        let d = dir("day");
        let path = d.join(CONSOLE_FILE);
        let start = 100 * HOUR;
        let mut ring = LaunchLogRing::new(10);
        let mut file = ConsoleFile::open(path.clone(), &mut ring, start);
        line(&mut ring, start, "Old");
        file.append(ring.since(None).last().unwrap(), &ring);
        line(&mut ring, start + 23 * HOUR, "Young");
        file.append(ring.since(None).last().unwrap(), &ring);
        ring.prune(start + 25 * HOUR);
        assert_eq!(ring.since(None).iter().map(|l| l.message.as_str()).collect::<Vec<_>>(), vec!["Young"]);
        let mut reopened = LaunchLogRing::new(10);
        let _ = ConsoleFile::open(path, &mut reopened, start + 25 * HOUR);
        assert_eq!(reopened.since(None).iter().map(|l| l.message.as_str()).collect::<Vec<_>>(), vec!["Young"]);
    }

    /// Auditoria 08/12/2026 (V3): com o app aberto e quieto, a linha velha sai
    /// do arquivo pelo relógio, sem esperar linha nova.
    #[test]
    fn an_idle_console_still_drops_lines_past_a_day() {
        let d = dir("idle");
        let path = d.join(CONSOLE_FILE);
        let mut ring = LaunchLogRing::new(10);
        let mut file = ConsoleFile::open(path.clone(), &mut ring, HOUR);
        line(&mut ring, HOUR, "Old");
        file.append(ring.since(None).last().unwrap(), &ring);
        assert!(std::fs::read_to_string(&path).unwrap().contains("Old"));
        file.expire(&mut ring, HOUR + 23 * HOUR).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("Old"), "still inside the day");
        file.expire(&mut ring, HOUR + 25 * HOUR).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("Old"));
        assert!(ring.since(None).is_empty());
    }

    /// V3: o Clear que não consegue apagar o arquivo avisa, em vez de calar.
    #[test]
    fn a_clear_that_cannot_rewrite_the_file_says_so() {
        let d = dir("clear-fail");
        let path = d.join(CONSOLE_FILE);
        let mut ring = LaunchLogRing::new(10);
        let mut file = ConsoleFile::open(path.clone(), &mut ring, HOUR);
        line(&mut ring, HOUR, "Keep me");
        file.append(ring.since(None).last().unwrap(), &ring);
        // O temporário vira uma pasta: a escrita dele falha.
        let tmp = path.with_extension("jsonl.tmp");
        std::fs::create_dir_all(tmp.join("x")).unwrap();
        // E o arquivo, uma pasta com conteúdo: nem renomear nem apagar.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir_all(path.join("x")).unwrap();
        assert!(file.clear(&mut ring).is_err());
        assert!(ring.since(None).is_empty(), "the screen is cleared anyway");
    }

    /// V3: o `rename` falhando (antivírus segurando o arquivo), o arquivo é
    /// apagado direto e o temporário não fica para trás.
    #[test]
    fn a_failed_rename_falls_back_to_deleting_the_file() {
        let d = dir("rename-fail");
        let path = d.join(CONSOLE_FILE);
        let tmp = path.with_extension("jsonl.tmp");
        std::fs::write(&path, "old").unwrap();
        std::fs::write(&tmp, "").unwrap();
        assert!(replace_file(&tmp, &path, &mut |_, _| Err(std::io::Error::other("held"))).is_ok());
        assert!(!path.exists(), "the old file is gone");
        assert!(!tmp.exists(), "no temp file left behind");
    }

    #[test]
    fn clear_empties_the_screen_and_the_file() {
        let d = dir("clear");
        let path = d.join(CONSOLE_FILE);
        let mut ring = LaunchLogRing::new(10);
        let mut file = ConsoleFile::open(path.clone(), &mut ring, HOUR);
        line(&mut ring, HOUR, "Something");
        file.append(ring.since(None).last().unwrap(), &ring);
        file.clear(&mut ring).unwrap();
        assert!(ring.since(None).is_empty());
        let mut reopened = LaunchLogRing::new(10);
        let _ = ConsoleFile::open(path, &mut reopened, HOUR);
        assert!(reopened.since(None).is_empty());
        line(&mut ring, HOUR + 1, "After");
        assert!(ring.since(None)[0].seq > 1, "in the same run, numbers never repeat after a clear (the screen hides by number)");
    }

    #[test]
    fn the_file_has_a_size_ceiling_and_never_keeps_a_cookie() {
        let d = dir("cap");
        let path = d.join(CONSOLE_FILE);
        let mut ring = LaunchLogRing::new(50);
        let mut file = ConsoleFile::open(path.clone(), &mut ring, HOUR);
        let secret = format!("x {COOKIE_MARKER}ABCDEF y");
        for n in 0..400u64 {
            ring.push(HOUR + n, None, "info", "remote", &LogMsg::raw(secret.clone()));
            file.append(ring.since(None).last().unwrap(), &ring);
        }
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("ABCDEF"), "the cookie never reaches the disk");
        assert!(text.lines().count() <= 50 + COMPACT_EVERY, "rewritten from the ring before it grows past it");
        assert!(text.len() as u64 <= MAX_FILE_BYTES);
    }

    /// Auditoria 08/12/2026 (V1): linhas gravadas antes da correção com o
    /// código de um servidor privado saem limpas do arquivo ao abrir o app.
    #[test]
    fn opening_cleans_private_server_codes_written_before() {
        let d = dir("vip-migrate");
        let path = d.join(CONSOLE_FILE);
        std::fs::write(&path, "{\"seq\":3,\"tsMs\":3600000,\"userId\":1,\"level\":\"info\",\"step\":\"s\",\"key\":\"Account {{n}} — place {{place}} ({{target}})\",\"params\":{\"target\":\"server vip:CODE123\"},\"message\":\"Account 1/3 — place 9 (server vip:CODE123)\"}
").unwrap();
        let mut ring = LaunchLogRing::new(10);
        let _ = ConsoleFile::open(path.clone(), &mut ring, HOUR);
        let lines = ring.since(None);
        assert_eq!(lines.len(), 1, "the line stays, without the code");
        assert!(!lines[0].message.contains("CODE123"), "{}", lines[0].message);
        assert!(!lines[0].params.as_ref().unwrap().to_string().contains("CODE123"));
        assert!(!std::fs::read_to_string(&path).unwrap().contains("CODE123"), "rewritten on disk");
    }

    #[test]
    fn a_broken_file_is_skipped_line_by_line() {
        let d = dir("broken");
        let path = d.join(CONSOLE_FILE);
        std::fs::write(&path, "not json
{\"seq\":7,\"tsMs\":3600000,\"userId\":null,\"level\":\"info\",\"step\":\"s\",\"key\":null,\"params\":null,\"message\":\"ok\"}
").unwrap();
        let mut ring = LaunchLogRing::new(10);
        let _ = ConsoleFile::open(path, &mut ring, HOUR);
        let lines = ring.since(None);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].seq, 7);
    }
}

#[cfg(test)]
mod launch_log_ring_tests {
    use super::*;

    fn push(ring: &mut LaunchLogRing, n: i64) {
        ring.push(n as u64, Some(n), "info", "step", &log_msg!("Waiting {{seconds}}s", seconds = n));
    }

    #[test]
    fn lines_come_back_in_order_with_growing_sequence_numbers() {
        let mut ring = LaunchLogRing::new(10);
        for n in 1..=3 {
            push(&mut ring, n);
        }
        let all = ring.since(None);
        assert_eq!(all.iter().map(|l| l.seq).collect::<Vec<_>>(), vec![1, 2, 3]);
        assert_eq!(all[2].message, "Waiting 3s");
        assert_eq!(all[2].key.as_deref(), Some("Waiting {{seconds}}s"));
    }

    #[test]
    fn the_oldest_lines_leave_when_the_ring_is_full() {
        let mut ring = LaunchLogRing::new(3);
        for n in 1..=5 {
            push(&mut ring, n);
        }
        assert_eq!(ring.since(None).iter().map(|l| l.seq).collect::<Vec<_>>(), vec![3, 4, 5]);
    }

    #[test]
    fn since_returns_only_newer_lines_and_survives_eviction() {
        let mut ring = LaunchLogRing::new(3);
        for n in 1..=5 {
            push(&mut ring, n);
        }
        assert_eq!(ring.since(Some(4)).iter().map(|l| l.seq).collect::<Vec<_>>(), vec![5]);
        assert!(ring.since(Some(5)).is_empty());
        // Um `since` mais velho que o anel devolve o que ainda existe.
        assert_eq!(ring.since(Some(1)).len(), 3);
    }

    #[test]
    fn a_debug_line_is_stored_with_its_level() {
        let mut ring = LaunchLogRing::new(4);
        ring.push(1, None, "debug", "memory", &LogMsg::new("Memory trim scheduled"));
        assert_eq!(ring.since(None)[0].level, "debug");
    }

    #[test]
    fn a_webhook_or_bearer_token_is_never_stored() {
        let mut ring = LaunchLogRing::new(5);
        ring.push(
            1,
            None,
            "error",
            "discord",
            &LogMsg::raw("POST https://discord.com/api/webhooks/123456789012345678/AbC-dEf_123 failed"),
        );
        ring.push(
            2,
            None,
            "error",
            "discord",
            &log_msg!("Failed: {{reason}}", reason = "to https://discordapp.com/api/webhooks/1/ZZtop-xy_9".to_string()),
        );
        ring.push(3, None, "error", "auth", &LogMsg::raw("Authorization: Bearer eyJhbGciOi.abc.def rejected"));
        let dump = serde_json::to_string(&ring.since(None)).unwrap();
        assert!(!dump.contains("AbC-dEf_123"), "{dump}");
        assert!(!dump.contains("123456789012345678"), "{dump}");
        assert!(!dump.contains("ZZtop-xy_9"), "{dump}");
        assert!(!dump.contains("eyJhbGciOi"), "{dump}");
        assert!(dump.contains("POST [webhook] failed"), "{dump}");
        assert!(dump.contains("Bearer [token] rejected"), "{dump}");
    }

    #[test]
    fn a_cookie_in_a_param_or_in_raw_text_is_never_stored() {
        let cookie = "_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you|_ABCDEF123";
        let mut ring = LaunchLogRing::new(5);
        ring.push(1, Some(1), "error", "auth", &log_msg!("Failed: {{reason}}", reason = format!("bad {cookie} end")));
        ring.push(2, Some(1), "error", "auth", &LogMsg::raw(format!("Roblox said {cookie}")));
        ring.push(
            3,
            Some(1),
            "error",
            "auth",
            &log_msg!("Failed: {{reason}}", reason = log_msg!("Nested {{c}}", c = cookie.to_string())),
        );
        let dump = serde_json::to_string(&ring.since(None)).unwrap();
        assert!(!dump.contains("ABCDEF123"), "{dump}");
        assert!(!dump.contains("DO-NOT-SHARE"), "{dump}");
        assert!(dump.contains("[hidden]"));
        assert!(dump.contains("bad [hidden] end"));
    }
}


#[cfg(test)]
mod log_msg_tests {
    use super::*;

    /// Auditoria 08/12/2026 (V1): o código de um servidor privado nunca fica
    /// no anel nem no arquivo, venha de onde vier o texto.
    #[test]
    fn private_server_codes_are_hidden() {
        let cases = [
            ("Account 1 (server vip:ABC123)", "Account 1 (server vip:[hidden])"),
            ("join VIP:Zz-9_x now", "join VIP:[hidden] now"),
            ("https://www.roblox.com/games/1/x?privateServerLinkCode=SECRET&a=b", "https://www.roblox.com/games/1/x?privateServerLinkCode=[hidden]"),
            ("roblox://placeId=1&linkCode=SECRET", "roblox://placeId=1&linkCode=[hidden]"),
            ("accessCode=SECRET, next", "accessCode=[hidden], next"),
            ("https://www.roblox.com/share?code=SECRET&type=Server", "https://www.roblox.com/share?code=[hidden]"),
        ];
        for (input, want) in cases {
            assert_eq!(redact_secrets(input), want, "{input}");
        }
        assert_eq!(redact_secrets("vip: nothing after"), "vip: nothing after", "no value, nothing to hide");
        assert_eq!(redact_secrets("public server"), "public server");
    }

    #[test]
    fn the_english_message_has_the_values_in_place() {
        let msg = log_msg!("Client started (PID {{pid}})", pid = 4242);
        assert_eq!(msg.render(), "Client started (PID 4242)");
        let msg = log_msg!("Waiting {{seconds}}s", seconds = 3u64);
        assert_eq!(msg.render(), "Waiting 3s");
    }

    #[test]
    fn a_nested_sentence_and_a_list_are_rendered_in_place() {
        let inner = log_msg!("AFK mode");
        let other = log_msg!("Auto Rejoin");
        let msg = log_msg!("Keeping the PC awake: {{reasons}}", reasons = vec![inner, other]);
        assert_eq!(msg.render(), "Keeping the PC awake: AFK mode, Auto Rejoin");
        let msg = log_msg!("Failed: {{reason}}", reason = log_msg!("Stopped in the middle"));
        assert_eq!(msg.render(), "Failed: Stopped in the middle");
    }

    #[test]
    fn a_missing_value_leaves_the_hole_visible() {
        assert_eq!(LogMsg::new("Hello {{name}}").render(), "Hello {{name}}");
    }

    #[test]
    fn the_payload_carries_key_and_params_next_to_the_english_message() {
        let msg = log_msg!("Client started (PID {{pid}})", pid = 7);
        let payload = launch_log_payload(Some(42), "success", "pid", &msg);
        assert_eq!(payload["userId"], 42);
        assert_eq!(payload["level"], "success");
        assert_eq!(payload["step"], "pid");
        assert_eq!(payload["message"], "Client started (PID 7)");
        assert_eq!(payload["key"], "Client started (PID {{pid}})");
        assert_eq!(payload["params"]["pid"], 7);
    }

    #[test]
    fn a_line_without_account_has_a_null_user() {
        let payload = launch_log_payload(None, "info", "rejoin", &LogMsg::new("Auto Rejoin is now off"));
        assert!(payload["userId"].is_null());
        assert_eq!(payload["key"], "Auto Rejoin is now off");
    }

    #[test]
    fn raw_text_goes_as_the_message_with_no_key() {
        let payload = launch_log_payload(Some(1), "warn", "version", &LogMsg::from(String::from("Roblox said no")));
        assert_eq!(payload["message"], "Roblox said no");
        assert!(payload.get("key").is_none());
        assert!(payload.get("params").is_none());
    }
}

/// A trava da língua do Console: nenhuma linha que o backend manda ao Console
/// (`emit_launch_log` / `emit_session_log`) pode ter português, e toda frase
/// precisa estar traduzida nos quatro idiomas do catálogo
/// (`src/locales/<idioma>/common.json`). Lê o próprio fonte (como
/// `watcher_console_tests`), então cobre também o ramo de macOS, que nem
/// compila nesta plataforma. Ver `docs/features/console.md`.
#[cfg(test)]
mod console_language_tests {
    use std::collections::BTreeSet;
    use std::path::{Path, PathBuf};

    // ── leitor mínimo de Rust: sem comentário, sem item de teste ─────────────────

    fn is_ident(c: char) -> bool {
        c.is_alphanumeric() || c == '_'
    }

    /// Se há um literal (string, string crua ou caractere) começando em `i`,
    /// o índice logo depois dele.
    fn skip_literal(cs: &[char], i: usize) -> Option<usize> {
        match cs[i] {
            '"' => {
                let mut j = i + 1;
                while j < cs.len() {
                    match cs[j] {
                        '\\' => j += 2,
                        '"' => return Some(j + 1),
                        _ => j += 1,
                    }
                }
                Some(cs.len())
            }
            '\'' => {
                if cs.get(i + 1) == Some(&'\\') {
                    let mut j = i + 3;
                    while j < cs.len() && cs[j] != '\'' {
                        j += 1;
                    }
                    Some((j + 1).min(cs.len()))
                } else if cs.get(i + 2) == Some(&'\'') {
                    Some(i + 3)
                } else {
                    None
                }
            }
            'r' if i == 0 || !is_ident(cs[i - 1]) => {
                let mut j = i + 1;
                let mut hashes = 0;
                while cs.get(j) == Some(&'#') {
                    hashes += 1;
                    j += 1;
                }
                if cs.get(j) != Some(&'"') {
                    return None;
                }
                j += 1;
                while j < cs.len() {
                    if cs[j] == '"' && (0..hashes).all(|k| cs.get(j + 1 + k) == Some(&'#')) {
                        return Some(j + 1 + hashes);
                    }
                    j += 1;
                }
                Some(cs.len())
            }
            _ => None,
        }
    }

    /// O fonte sem comentários (as quebras de linha ficam).
    fn without_comments(src: &str) -> Vec<char> {
        let cs: Vec<char> = src.chars().collect();
        let mut out = Vec::with_capacity(cs.len());
        let mut i = 0;
        while i < cs.len() {
            if cs[i] == '/' && cs.get(i + 1) == Some(&'/') {
                while i < cs.len() && cs[i] != '\n' {
                    i += 1;
                }
                continue;
            }
            if cs[i] == '/' && cs.get(i + 1) == Some(&'*') {
                i += 2;
                while i + 1 < cs.len() && !(cs[i] == '*' && cs[i + 1] == '/') {
                    if cs[i] == '\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
                i = (i + 2).min(cs.len());
                continue;
            }
            if let Some(end) = skip_literal(&cs, i) {
                out.extend_from_slice(&cs[i..end]);
                i = end;
                continue;
            }
            out.push(cs[i]);
            i += 1;
        }
        out
    }

    /// O índice do `close` que fecha o `open` em `i` (strings de fora).
    fn matching(cs: &[char], i: usize, open: char, close: char) -> usize {
        let mut depth = 0usize;
        let mut j = i;
        while j < cs.len() {
            if let Some(end) = skip_literal(cs, j) {
                j = end;
                continue;
            }
            if cs[j] == open {
                depth += 1;
            } else if cs[j] == close {
                depth -= 1;
                if depth == 0 {
                    return j;
                }
            }
            j += 1;
        }
        cs.len()
    }

    fn starts_with_at(cs: &[char], i: usize, needle: &str) -> bool {
        needle.chars().enumerate().all(|(k, c)| cs.get(i + k) == Some(&c))
    }

    /// O código de produção: tira cada item marcado `#[cfg(test)]` (ou
    /// `#[cfg(all(test, ...))]`) — módulo, função ou `use`.
    fn production_code(src: &str) -> Vec<char> {
        let cs = without_comments(src);
        let mut out: Vec<char> = Vec::with_capacity(cs.len());
        let mut i = 0;
        while i < cs.len() {
            if starts_with_at(&cs, i, "#[cfg(test)]") || starts_with_at(&cs, i, "#[cfg(all(test") {
                let mut j = i;
                while j < cs.len() && cs[j] != ']' {
                    j += 1;
                }
                j += 1;
                while j < cs.len() && cs[j] != '{' && cs[j] != ';' {
                    j = skip_literal(&cs, j).unwrap_or(j + 1);
                }
                if j < cs.len() && cs[j] == '{' {
                    j = matching(&cs, j, '{', '}');
                }
                i = j + 1;
                continue;
            }
            out.push(cs[i]);
            i += 1;
        }
        out
    }

    /// Divide `cs[from..to]` nas vírgulas de fora de qualquer par de parênteses.
    fn split_args(cs: &[char], from: usize, to: usize) -> Vec<String> {
        let mut parts = Vec::new();
        let mut current = String::new();
        let mut depth = 0i32;
        let mut j = from;
        while j < to {
            if let Some(end) = skip_literal(cs, j) {
                current.extend(cs[j..end.min(to)].iter());
                j = end;
                continue;
            }
            match cs[j] {
                '(' | '[' | '{' => depth += 1,
                ')' | ']' | '}' => depth -= 1,
                ',' if depth == 0 => {
                    parts.push(std::mem::take(&mut current));
                    j += 1;
                    continue;
                }
                _ => {}
            }
            current.push(cs[j]);
            j += 1;
        }
        if !current.trim().is_empty() {
            parts.push(current);
        }
        parts
    }

    /// O conteúdo de um literal de string simples, ou `None`.
    fn string_literal(text: &str) -> Option<String> {
        let t = text.trim();
        let inner = t.strip_prefix('"')?.strip_suffix('"')?;
        let mut out = String::new();
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' => match chars.next()? {
                    'n' => out.push('\n'),
                    't' => out.push('\t'),
                    other => out.push(other),
                },
                '"' => return None, // aspas no meio: não é um literal só
                other => out.push(other),
            }
        }
        Some(out)
    }

    #[derive(Debug)]
    struct Phrase {
        file: String,
        key: String,
        /// Os nomes dos argumentos do `log_msg!`; `None` = literal solto.
        args: Option<BTreeSet<String>>,
    }

    /// Chamada de `emit_*` cuja frase foi montada à mão (`format!`, `String::from`):
    /// vai crua, sem passar pela tradução.
    #[derive(Debug)]
    struct Offender {
        file: String,
        call: String,
    }

    fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("read src") {
            let path = entry.expect("entry").path();
            if path.is_dir() {
                rust_files(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    /// Frase em inglês montada à mão que o app ainda manda crua porque o bloco que
    /// a escreve é de outro trabalho (o aviso da versão velha do Roblox, em
    /// `resolve_launch_install`). É inglês, nunca português; sai desta lista
    /// quando virar `log_msg!`.
    const RAW_ENGLISH_ALLOWED: &[&str] = &[];

    /// Acha `needle` a partir de `from` (índice de caractere).
    fn find_from(cs: &[char], from: usize, needle: &str) -> Option<usize> {
        (from..cs.len()).find(|&i| starts_with_at(cs, i, needle))
    }

    fn scan() -> (Vec<Phrase>, Vec<Offender>) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        rust_files(&root, &mut files);
        files.sort();
        let mut phrases = Vec::new();
        let mut offenders = Vec::new();
        for path in files {
            let name = path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            let src = std::fs::read_to_string(&path).expect("read file");
            let cs = production_code(&src);

            // log_msg!("frase", nome = valor, ...)
            let mut at = 0;
            while let Some(start) = find_from(&cs, at, "log_msg!(") {
                at = start + 9;
                if start > 0 && is_ident(cs[start - 1]) {
                    continue;
                }
                let open = start + 8;
                let close = matching(&cs, open, '(', ')');
                let parts = split_args(&cs, open + 1, close);
                let Some(key) = parts.first().and_then(|p| string_literal(p)) else {
                    offenders.push(Offender { file: name.clone(), call: format!("log_msg!({})", parts.join(",")) });
                    continue;
                };
                let mut args = BTreeSet::new();
                for part in parts.iter().skip(1) {
                    if let Some((arg, _)) = part.split_once('=') {
                        args.insert(arg.trim().to_string());
                    }
                }
                phrases.push(Phrase { file: name.clone(), key, args: Some(args) });
            }

            // emit_launch_log(app, uid, "nível", "etapa", frase) — a frase é o último argumento
            for call in ["emit_launch_log(", "emit_session_log("] {
                let mut at = 0;
                while let Some(start) = find_from(&cs, at, call) {
                    at = start + call.len();
                    let before: String = cs[start.saturating_sub(3)..start].iter().collect();
                    if before.ends_with("fn ") {
                        continue;
                    }
                    if start > 0 && is_ident(cs[start - 1]) {
                        continue;
                    }
                    let open = start + call.len() - 1;
                    let close = matching(&cs, open, '(', ')');
                    let parts = split_args(&cs, open + 1, close);
                    let Some(last) = parts.last().map(|p| p.trim().to_string()) else { continue };
                    if let Some(key) = string_literal(&last) {
                        phrases.push(Phrase { file: name.clone(), key, args: None });
                    } else if !last.starts_with("log_msg!(")
                    && (last.contains("format!(")
                        || last.starts_with("String::from(")
                        || last.ends_with(".to_string()")
                        || last.ends_with(".into()"))
                        && !RAW_ENGLISH_ALLOWED.iter().any(|ok| last.contains(ok))
                    {
                        offenders.push(Offender { file: name.clone(), call: last });
                    }
                }
            }
        }
        (phrases, offenders)
    }

    /// Palavras do português sem acento (os acentos são barrados à parte). Só as
    /// que não existem em inglês: "com", "do", "no" ficam de fora.
    const PORTUGUESE_WORDS: &[&str] = &[
        "nao", "conta", "contas", "cliente", "clientes", "fechou", "fechado", "fechada", "aberto", "abriu", "tentativa",
        "tentativas", "sessao", "servidor", "aguardando", "esperando", "iniciando", "iniciado", "falha", "entrou",
        "voltou", "reconexao", "gravacao", "tocando", "caiu", "expulso", "jogo", "pelo", "pela", "para", "uma", "sem",
        "foi", "nova", "novo", "antes", "depois", "quando", "fila", "tela", "memoria", "minimo", "limite", "acima",
        "abaixo", "liberar", "pedi", "recusou", "verificacao", "dispensada", "desistiu", "parada", "parado", "conexao",
        "usuario", "reinicio", "reiniciando",
    ];

    fn portuguese_in(key: &str) -> Option<String> {
        if let Some(c) = key.chars().find(|c| !c.is_ascii() && *c != '—' && *c != '…') {
            return Some(format!("caractere {c:?}"));
        }
        key.split(|c: char| !c.is_alphabetic())
            .map(|w| w.to_lowercase())
            .find(|w| PORTUGUESE_WORDS.contains(&w.as_str()))
            .map(|w| format!("palavra {w:?}"))
    }

    fn placeholders(key: &str) -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        let mut rest = key;
        while let Some(start) = rest.find("{{") {
            let after = &rest[start + 2..];
            let Some(end) = after.find("}}") else { break };
            out.insert(after[..end].trim().to_string());
            rest = &after[end + 2..];
        }
        out
    }

    fn catalog(lang: &str) -> serde_json::Map<String, serde_json::Value> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("src")
            .join("locales")
            .join(lang)
            .join("common.json");
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        serde_json::from_str::<serde_json::Value>(&text)
            .expect("json")
            .as_object()
            .expect("object")
            .clone()
    }

    #[test]
    fn the_scan_actually_sees_the_console_lines() {
        // Protege contra o leitor morto: se ele não vê nada, nenhum teste abaixo vale.
        let (phrases, _) = scan();
        assert!(phrases.len() > 60, "só vi {} frases", phrases.len());
        assert!(phrases.iter().any(|p| p.args.is_none()), "nenhuma frase literal solta");
        assert!(
            phrases.iter().any(|p| p.args.as_ref().is_some_and(|a| !a.is_empty())),
            "nenhum log_msg! com parâmetro"
        );
    }

    #[test]
    fn no_console_line_is_in_portuguese() {
        let (phrases, _) = scan();
        let bad: Vec<String> = phrases
            .iter()
            .filter_map(|p| portuguese_in(&p.key).map(|why| format!("{}: {:?} ({why})", p.file, p.key)))
            .collect();
        assert!(
            bad.is_empty(),
            "português no Console (escreva em inglês e traduza no catálogo):\n{}",
            bad.join("\n")
        );
    }

    #[test]
    fn no_console_line_is_assembled_by_hand() {
        let (_, offenders) = scan();
        let bad: Vec<String> = offenders.iter().map(|o| format!("{}: {}", o.file, o.call)).collect();
        assert!(
            bad.is_empty(),
            "frase montada à mão vai crua, sem tradução; use log_msg!(\"... {{{{valor}}}} ...\", valor = x):\n{}",
            bad.join("\n")
        );
    }

    #[test]
    fn every_placeholder_of_a_phrase_gets_a_value_and_every_value_has_a_place() {
        let (phrases, _) = scan();
        let mut bad = Vec::new();
        for p in &phrases {
            let holes = placeholders(&p.key);
            let given = p.args.clone().unwrap_or_default();
            if holes != given {
                bad.push(format!("{}: {:?} tem {holes:?} mas recebe {given:?}", p.file, p.key));
            }
        }
        assert!(bad.is_empty(), "{}", bad.join("\n"));
    }

    #[test]
    fn every_console_phrase_is_translated_in_all_four_languages() {
        let (phrases, _) = scan();
        let en = catalog("en");
        let others = [("pt", catalog("pt")), ("es", catalog("es")), ("de", catalog("de"))];
        let mut missing = Vec::new();
        for p in &phrases {
            if en.get(&p.key).and_then(|v| v.as_str()) != Some(p.key.as_str()) {
                missing.push(format!("en: {:?}", p.key));
            }
            for (lang, dict) in &others {
                if !dict.get(&p.key).and_then(|v| v.as_str()).is_some_and(|v| !v.trim().is_empty()) {
                    missing.push(format!("{lang}: {:?}", p.key));
                }
            }
        }
        assert!(
            missing.is_empty(),
            "frase do Console fora do catálogo (src/locales/<idioma>/common.json):\n{}",
            missing.join("\n")
        );
    }

    /// `cargo test --all-features print_console_phrases -- --ignored --nocapture`
    /// lista as frases (uma por linha, com `PHRASE` na frente) para montar o catálogo.
    #[test]
    #[ignore]
    fn print_console_phrases() {
        let (phrases, _) = scan();
        let keys: BTreeSet<String> = phrases.into_iter().map(|p| p.key).collect();
        for key in keys {
            println!("PHRASE\t{key}");
        }
    }
}

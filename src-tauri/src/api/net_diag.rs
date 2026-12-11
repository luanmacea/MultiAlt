//! Erros de rede que vão para a página Console (ticket 0051, Turquia).
//!
//! O erro de "adicionar conta" na Turquia aparecia só no diálogo, como
//! `Request failed: error sending request for url (...)`: o motivo de verdade
//! (DNS, conexão derrubada, TLS recusado) fica escondido na cadeia de
//! `source()` do `reqwest::Error`, e os `eprintln!` de `validate_cookie` não
//! chegam a lugar nenhum num exe sem console. Daqui sai uma linha para o
//! Console com a cadeia inteira e o tipo do problema, para quem relata poder
//! mandar o que aconteceu sem a gente pedir teste às cegas.
//!
//! **Nunca vai cookie nem senha.** O `reqwest::Error` não carrega cabeçalho
//! (o cookie vai no `Cookie:`), mas toda linha passa por [`redact`] mesmo
//! assim: um `_|WARNING:...` ou `.ROBLOSECURITY=...` que apareça em qualquer
//! texto vira `[cookie hidden]`, e a query de URL sai.

use std::error::Error;
use std::sync::OnceLock;

/// Quem recebe a linha (o app liga ao Console em `lib.rs`).
pub type Sink = Box<dyn Fn(&str, String) + Send + Sync>;

static SINK: OnceLock<Sink> = OnceLock::new();

/// Liga a saída ao Console. Só a primeira chamada vale.
pub fn set_sink(sink: Sink) {
    let _ = SINK.set(sink);
}

/// Manda uma linha (já limpa de segredo) ao Console.
pub fn note(level: &str, line: impl Into<String>) {
    let line = redact(&line.into());
    eprintln!("[network] {line}");
    if let Some(sink) = SINK.get() {
        sink(level, line);
    }
}

/// Em que ponto da conexão o pedido caiu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportKind {
    Proxy,
    Dns,
    Refused,
    Reset,
    Timeout,
    Tls,
    Other,
}

impl TransportKind {
    /// O nome curto que vai na linha do Console.
    pub fn label(self) -> &'static str {
        match self {
            TransportKind::Proxy => "proxy",
            TransportKind::Dns => "DNS: the name did not resolve",
            TransportKind::Refused => "connection refused",
            TransportKind::Reset => "connection reset during the request (often a network block or an HTTPS filter)",
            TransportKind::Timeout => "timed out",
            TransportKind::Tls => "TLS (secure connection) failed",
            TransportKind::Other => "other",
        }
    }
}

/// O `Display` de cada elo da cadeia de `source()`, sem repetir um elo igual
/// ao anterior (o `hyper` e o `reqwest` às vezes repetem a frase).
pub fn error_chain(err: &(dyn Error + 'static)) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current: Option<&(dyn Error + 'static)> = Some(err);
    while let Some(e) = current {
        let text = e.to_string().trim().to_string();
        if !text.is_empty() && out.last() != Some(&text) {
            out.push(text);
        }
        current = e.source();
        if out.len() >= 12 {
            break;
        }
    }
    out
}

/// O tipo do problema, pelo texto da cadeia (o `hyper-util` diz "dns error",
/// o Windows dá o código do socket: 10054 = derrubada, 10061 = recusada,
/// 10060 = sem resposta; o SChannel fala em `SEC_E_`/`0x8009...`).
pub fn classify(is_timeout: bool, chain: &[String]) -> TransportKind {
    let text = chain.join(" ").to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| text.contains(n));
    if has(&["proxy"]) {
        TransportKind::Proxy
    } else if has(&["dns error", "failed to lookup address", "no such host", "nodename nor servname", "11001"]) {
        TransportKind::Dns
    } else if has(&["10061", "connection refused", "actively refused"]) {
        TransportKind::Refused
    } else if has(&["10054", "forcibly closed", "connection reset", "10053", "connection was aborted"]) {
        TransportKind::Reset
    } else if is_timeout || has(&["timed out", "10060"]) {
        TransportKind::Timeout
    } else if has(&["tls", "ssl", "schannel", "certificate", "handshake", "sec_e_", "0x8009"]) {
        TransportKind::Tls
    } else {
        TransportKind::Other
    }
}

/// A linha do Console para um erro de transporte: o que se pediu (host e
/// caminho), o tipo e a cadeia inteira.
pub fn transport_line(err: &reqwest::Error) -> String {
    let target = err
        .url()
        .map(|url| format!("{}{}", url.host_str().unwrap_or("?"), url.path()))
        .unwrap_or_else(|| "request".to_string());
    let chain = error_chain(err);
    let kind = classify(err.is_timeout(), &chain);
    format!("{target}: network error, {}. Details: {}", kind.label(), chain.join(" <- "))
}

/// Registra no Console um erro de transporte do `reqwest`.
pub fn note_transport(err: &reqwest::Error) {
    note("warn", transport_line(err));
}

/// Tira de um texto o que nunca pode ir para o Console: o valor do cookie do
/// Roblox (com ou sem o nome na frente) e a query das URLs.
pub fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    loop {
        let warning = rest.find("_|WARNING");
        let named = rest.find(".ROBLOSECURITY=").map(|i| i + ".ROBLOSECURITY=".len());
        let query = find_url_query(rest);
        let next = [warning, named, query].into_iter().flatten().min();
        let Some(start) = next else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let end = rest[start..]
            .find(|c: char| c.is_whitespace() || matches!(c, ';' | '"' | '\'' | ')' | ',' | '>'))
            .map_or(rest.len(), |i| start + i);
        if Some(start) == query {
            out.push_str("?[query hidden]");
        } else {
            out.push_str("[cookie hidden]");
        }
        rest = &rest[end..];
    }
    out
}

/// Onde começa a query (`?`) de uma URL `http(s)://` no texto.
fn find_url_query(text: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(rel) = text[from..].find("http") {
        let start = from + rel;
        let url_end = text[start..]
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ',' | '>'))
            .map_or(text.len(), |i| start + i);
        if let Some(q) = text[start..url_end].find('?') {
            return Some(start + q);
        }
        from = url_end.max(start + 4);
        if from >= text.len() {
            break;
        }
    }
    None
}

#[cfg(test)]
mod net_diag_tests {
    use super::*;
    use std::fmt;

    #[derive(Debug)]
    struct Link(&'static str, Option<Box<Link>>);
    impl fmt::Display for Link {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str(self.0)
        }
    }
    impl Error for Link {
        fn source(&self) -> Option<&(dyn Error + 'static)> {
            self.1.as_deref().map(|l| l as &(dyn Error + 'static))
        }
    }

    fn chain_of(parts: &[&'static str]) -> Link {
        let mut link: Option<Box<Link>> = None;
        for part in parts.iter().rev() {
            link = Some(Box::new(Link(part, link)));
        }
        *link.unwrap()
    }

    #[test]
    fn the_whole_source_chain_is_kept_without_repeats() {
        let err = chain_of(&[
            "error sending request for url (https://www.roblox.com/my/account/json)",
            "client error (Connect)",
            "client error (Connect)",
            "An existing connection was forcibly closed by the remote host. (os error 10054)",
        ]);
        assert_eq!(
            error_chain(&err),
            vec![
                "error sending request for url (https://www.roblox.com/my/account/json)",
                "client error (Connect)",
                "An existing connection was forcibly closed by the remote host. (os error 10054)",
            ]
        );
    }

    #[test]
    fn each_stage_is_named() {
        let kind = |parts: &[&str]| classify(false, &parts.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(kind(&["dns error", "No such host is known. (os error 11001)"]), TransportKind::Dns);
        assert_eq!(kind(&["An existing connection was forcibly closed by the remote host. (os error 10054)"]), TransportKind::Reset);
        assert_eq!(kind(&["No connection could be made because the target machine actively refused it. (os error 10061)"]), TransportKind::Refused);
        assert_eq!(kind(&["The certificate chain was issued by an authority that is not trusted. (os error -2146893019)"]), TransportKind::Tls);
        assert_eq!(kind(&["unsuccessful tunnel", "proxy"]), TransportKind::Proxy);
        assert_eq!(kind(&["A connection attempt failed because the connected party did not properly respond (os error 10060)"]), TransportKind::Timeout);
        assert_eq!(classify(true, &[]), TransportKind::Timeout);
        assert_eq!(kind(&["something else"]), TransportKind::Other);
    }

    #[test]
    fn a_cookie_or_a_url_query_never_reaches_the_console() {
        let cookie = format!("_|WARNING:-DO-NOT-SHARE-THIS.--{}", "A".repeat(60));
        let line = redact(&format!(
            "failed with {cookie}; also .ROBLOSECURITY=abc123 and https://auth.roblox.com/v1/x?ticket=SECRET&a=b done"
        ));
        assert!(!line.contains("DO-NOT-SHARE"), "{line}");
        assert!(!line.contains("abc123"), "{line}");
        assert!(!line.contains("SECRET"), "{line}");
        assert!(line.contains("[cookie hidden]"), "{line}");
        assert!(line.contains("https://auth.roblox.com/v1/x?[query hidden] done"), "{line}");
        assert_eq!(redact("plain text, nothing to hide"), "plain text, nothing to hide");
    }

    #[tokio::test]
    async fn a_real_transport_error_names_the_host_and_the_stage() {
        // Porta fechada no loopback: o Windows recusa na hora (10061).
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let err = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/my/account/json?x=1"))
            .send()
            .await
            .unwrap_err();
        let line = transport_line(&err);
        assert!(line.starts_with("127.0.0.1/my/account/json: network error, connection refused."), "{line}");
        assert!(line.contains(" <- "), "{line}");
    }
}

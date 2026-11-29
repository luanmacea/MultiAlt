// Trecho do log do Roblox guardado com cada queda (Report a problem, pedido do
// dono de 15/11/2026): as linhas que o classificador usou e algumas em volta,
// para o dono ver o que o cliente escreveu sem pedir o log à pessoa. O Roblox
// apaga os logs velhos, então o trecho vai junto do `dropped` no histórico.
//
// **Nada sensível vai para o disco**: cookie, ticket, token, chave=valor de
// segredo, link (fica só o host), IP, e-mail, caminho com o nome do usuário do
// Windows e menção a id de usuário saem aqui (`redact_log_line`). Nome e id das
// contas salvas viram `{acct:<id>}`; o relatório troca por "Account N"
// (`label_accounts`). Ver docs/features/history.md, "Report a problem".
//
// Incluído em data/session_history.rs. Sem regex (o crate não está no
// projeto): cada padrão é um casador por posição.

/// Linhas de um trecho, no máximo.
pub const LOG_EXCERPT_MAX_LINES: usize = 10;
/// Caracteres de cada linha guardada.
pub const LOG_EXCERPT_LINE_CHARS: usize = 200;
/// Caracteres do trecho inteiro (as linhas que passarem disso ficam de fora).
pub const LOG_EXCERPT_TOTAL_CHARS: usize = 1_600;
/// O que a linha crua pode ter antes de ser limpa (o resto nunca é lido).
const RAW_LINE_CHARS: usize = 600;

/// Uma conta salva: o id e os nomes (usuário, alias) que somem do trecho.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct KnownAccount {
    pub user_id: i64,
    pub names: Vec<String>,
}

/// O marcador de uma conta salva no trecho guardado.
pub fn account_marker(user_id: i64) -> String {
    format!("{{acct:{user_id}}}")
}

fn starts_with_ci(chars: &[char], at: usize, needle: &str) -> bool {
    let mut i = at;
    for n in needle.chars() {
        match chars.get(i) {
            Some(c) if c.to_lowercase().eq(n.to_lowercase()) => i += 1,
            _ => return false,
        }
    }
    true
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn word_start(chars: &[char], at: usize) -> bool {
    at == 0 || !is_word(chars[at - 1])
}

/// Troca cada pedaço que `find` reconhece (devolve o fim, exclusivo, e o texto novo).
fn replace_with(text: &str, find: impl Fn(&[char], usize) -> Option<(usize, String)>) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        match find(&chars, i) {
            Some((end, replacement)) if end > i => {
                out.push_str(&replacement);
                i = end;
            }
            _ => {
                out.push(chars[i]);
                i += 1;
            }
        }
    }
    out
}

fn run_end(chars: &[char], from: usize, keep: impl Fn(char) -> bool) -> usize {
    let mut end = from;
    while end < chars.len() && keep(chars[end]) {
        end += 1;
    }
    end
}

/// Fim de um valor (até espaço, aspas ou separador de campo).
fn value_end(chars: &[char], from: usize) -> usize {
    run_end(chars, from, |c| !c.is_whitespace() && !matches!(c, '"' | '\'' | '&' | ',' | ';' | '}' | ')' | ']' | '>'))
}

/// `_|WARNING:-DO-NOT-SHARE-THIS...|_<valor>`: o cookie do Roblox inteiro.
fn mask_cookies(text: &str) -> String {
    replace_with(text, |chars, i| {
        starts_with_ci(chars, i, "_|WARNING:").then(|| (value_end(chars, i), "[cookie]".to_string()))
    })
}

/// `https://host/caminho?query` → `https://host/…`; host que é IP → `[ip]`.
fn mask_urls(text: &str) -> String {
    replace_with(text, |chars, i| {
        if !word_start(chars, i) || !chars[i].is_ascii_alphabetic() {
            return None;
        }
        let scheme_end = run_end(chars, i, |c| c.is_ascii_alphanumeric() || c == '+' || c == '.' || c == '-');
        if !(starts_with_ci(chars, scheme_end, "://")) {
            return None;
        }
        let host_start = scheme_end + 3;
        let end = run_end(chars, host_start, |c| !c.is_whitespace() && !matches!(c, '"' | '\'' | '<' | '>' | ')'));
        let host_end = run_end(chars, host_start, |c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
        let scheme: String = chars[i..scheme_end].iter().collect();
        let host: String = chars[host_start..host_end].iter().collect();
        let host = if has_ipv4_in(&host) || host.is_empty() { "[ip]".to_string() } else { host };
        let rest = if end > host_end { "/…" } else { "" };
        Some((end, format!("{scheme}://{host}{rest}")))
    })
}

/// Nomes de campo cujo valor é segredo (cookie, ticket, token, servidor privado...).
const SECRET_KEYS: &[&str] = &[
    "rbx-authentication-ticket",
    "authenticationticket",
    "privateserverlinkcode",
    "reservedserveraccesscode",
    "privateserverid",
    "x-csrf-token",
    "authorization",
    "access_token",
    "refresh_token",
    "accesstoken",
    "refreshtoken",
    "roblosecurity",
    "auth_ticket",
    "authticket",
    "set-cookie",
    "accesscode",
    "launchdata",
    "csrftoken",
    "sessionid",
    "linkcode",
    "password",
    "api_key",
    "apikey",
    "cookie",
    "ticket",
    "secret",
    "token",
    "csrf",
];

/// `chave=valor`, `chave: valor`, `"chave":"valor"` → `chave=[secret]`.
fn mask_secret_fields(text: &str) -> String {
    replace_with(text, |chars, i| {
        if !word_start(chars, i) {
            return None;
        }
        let key = SECRET_KEYS.iter().find(|k| starts_with_ci(chars, i, k))?;
        let key_end = i + key.chars().count();
        if chars.get(key_end).is_some_and(|c| is_word(*c)) {
            return None;
        }
        let mut j = key_end;
        if matches!(chars.get(j), Some('"') | Some('\'')) {
            j += 1;
        }
        j = run_end(chars, j, |c| c == ' ');
        if !matches!(chars.get(j), Some('=') | Some(':')) {
            return None;
        }
        j += 1;
        j = run_end(chars, j, |c| c == ' ');
        let quote = matches!(chars.get(j), Some('"') | Some('\''));
        if quote {
            j += 1;
        }
        // Já mascarado (`[secret]`, `[cookie]`): limpar de novo não muda nada.
        if chars.get(j) == Some(&'[') {
            return None;
        }
        let end = value_end(chars, j);
        if end == j {
            return None;
        }
        let head: String = chars[i..j].iter().collect();
        Some((end, format!("{head}[secret]")))
    })
}

/// `C:\Users\<nome>\...` e `/Users/<nome>/...` → `<user>` no lugar do nome.
fn mask_user_paths(text: &str) -> String {
    replace_with(text, |chars, i| {
        if i == 0 || !matches!(chars[i - 1], '\\' | '/') || !starts_with_ci(chars, i, "users") {
            return None;
        }
        let sep = *chars.get(i + 5)?;
        if !matches!(sep, '\\' | '/') {
            return None;
        }
        // O nome pode ter espaço ("Joao Silva"): vai até a próxima barra, se
        // ela vier logo; senão, até o espaço.
        let name_char = |c: char| !matches!(c, '\\' | '/' | '"' | '\'' | '<' | '>' | '|' | ':' | '*' | '?');
        let with_spaces = run_end(chars, i + 6, name_char);
        let name_end = if with_spaces - (i + 6) <= 40 && matches!(chars.get(with_spaces), Some('\\') | Some('/')) {
            with_spaces
        } else {
            run_end(chars, i + 6, |c| name_char(c) && !c.is_whitespace())
        };
        if name_end == i + 6 {
            return None;
        }
        let head: String = chars[i..i + 6].iter().collect();
        Some((name_end, format!("{head}<user>")))
    })
}

/// Nome ou id de uma conta salva → `{acct:<id>}`. Nomes com 3+ letras, o mais
/// comprido primeiro (para "ana_alt" não virar "{acct}_alt" por causa de "ana").
fn mask_accounts(text: &str, accounts: &[KnownAccount]) -> String {
    let mut names: Vec<(String, i64)> = accounts
        .iter()
        .flat_map(|a| a.names.iter().map(move |n| (n.trim().to_string(), a.user_id)))
        .filter(|(n, _)| n.chars().count() >= 3)
        .collect();
    names.sort_by(|a, b| b.0.chars().count().cmp(&a.0.chars().count()));
    let ids: Vec<i64> = accounts.iter().map(|a| a.user_id).filter(|id| *id > 0).collect();
    replace_with(text, |chars, i| {
        // O número de um marcador que já está aí (`{acct:123}`) fica.
        let in_marker = i >= 6 && chars[i - 6..i].iter().collect::<String>() == "{acct:";
        if !in_marker && chars[i].is_ascii_digit() && (i == 0 || !chars[i - 1].is_ascii_digit()) {
            let end = run_end(chars, i, |c| c.is_ascii_digit());
            let digits: String = chars[i..end].iter().collect();
            if let Ok(value) = digits.parse::<i64>() {
                if ids.contains(&value) {
                    return Some((end, account_marker(value)));
                }
            }
        }
        if !word_start(chars, i) {
            return None;
        }
        names.iter().find_map(|(name, id)| {
            let end = i + name.chars().count();
            (starts_with_ci(chars, i, name) && !chars.get(end).is_some_and(|c| is_word(*c)))
                .then(|| (end, account_marker(*id)))
        })
    })
}

const USER_ID_KEYS: &[&str] = &["user_id", "userid", "playerid", "player_id", "uid"];

/// `userid:12345`, `"userId":12345`, `uid=12345` (outra pessoa) → `[user-id]`.
fn mask_user_id_mentions(text: &str) -> String {
    replace_with(text, |chars, i| {
        if !word_start(chars, i) {
            return None;
        }
        let key = USER_ID_KEYS.iter().find(|k| starts_with_ci(chars, i, k))?;
        let mut j = i + key.chars().count();
        if matches!(chars.get(j), Some('"') | Some('\'')) {
            j += 1;
        }
        j = run_end(chars, j, |c| c == ' ');
        if matches!(chars.get(j), Some('=') | Some(':') | Some('#')) {
            j += 1;
        }
        j = run_end(chars, j, |c| c == ' ' || c == '"');
        let end = run_end(chars, j, |c| c.is_ascii_digit());
        if end - j < 3 || chars.get(end).is_some_and(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        let head: String = chars[i..j].iter().collect();
        Some((end, format!("{head}[user-id]")))
    })
}

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '_' | '-' | '=')
}

/// Sequência opaca de 40+ caracteres (token, hash de sessão, base64) → `[token]`.
fn mask_long_tokens(text: &str) -> String {
    replace_with(text, |chars, i| {
        if i > 0 && token_char(chars[i - 1]) {
            return None;
        }
        let end = run_end(chars, i, token_char);
        (end - i >= 40).then(|| (end, "[token]".to_string()))
    })
}

fn mask_emails(text: &str) -> String {
    replace_with(text, |chars, i| {
        if !word_start(chars, i) {
            return None;
        }
        let local_end = run_end(chars, i, |c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '%' | '+' | '-'));
        if local_end == i || chars.get(local_end) != Some(&'@') {
            return None;
        }
        let domain_end = run_end(chars, local_end + 1, |c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'));
        let domain: String = chars[local_end + 1..domain_end].iter().collect();
        let domain = domain.trim_end_matches('.');
        (domain.contains('.') && domain.len() >= 3).then(|| (domain_end, "[email]".to_string()))
    })
}

/// `a.b.c.d` (e a porta) a partir de `at`: devolve o fim.
fn ipv4_at(chars: &[char], at: usize) -> Option<usize> {
    if at > 0 && (chars[at - 1].is_ascii_digit() || chars[at - 1] == '.') {
        return None;
    }
    let mut i = at;
    for part in 0..4 {
        let end = run_end(chars, i, |c| c.is_ascii_digit());
        let digits: String = chars[i..end].iter().collect();
        if digits.is_empty() || digits.len() > 3 || digits.parse::<u32>().ok()? > 255 {
            return None;
        }
        i = end;
        if part < 3 {
            if chars.get(i) != Some(&'.') {
                return None;
            }
            i += 1;
        }
    }
    // "0.743.0.7431129" é versão, não IP: o grupo não pode continuar.
    if chars.get(i).is_some_and(|c| c.is_ascii_digit())
        || (chars.get(i) == Some(&'.') && chars.get(i + 1).is_some_and(|c| c.is_ascii_digit()))
    {
        return None;
    }
    if chars.get(i) == Some(&':') {
        let end = run_end(chars, i + 1, |c| c.is_ascii_digit());
        if (1..=5).contains(&(end - i - 1)) {
            i = end;
        }
    }
    Some(i)
}

fn has_ipv4_in(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    (0..chars.len()).any(|i| ipv4_at(&chars, i).is_some())
}

fn mask_ips(text: &str) -> String {
    let v4 = replace_with(text, |chars, i| ipv4_at(chars, i).map(|end| (end, "[ip]".to_string())));
    // IPv6: hex e dois-pontos, com "::" (3+ dois-pontos) ou 5+ dois-pontos, e
    // 4+ dígitos hex — a hora "12:34:56" nunca chega lá.
    replace_with(&v4, |chars, i| {
        if i > 0 && (chars[i - 1].is_ascii_hexdigit() || chars[i - 1] == ':') {
            return None;
        }
        let end = run_end(chars, i, |c| c.is_ascii_hexdigit() || c == ':');
        let chunk: String = chars[i..end].iter().collect();
        let colons = chunk.matches(':').count();
        let hex = chunk.chars().filter(|c| c.is_ascii_hexdigit()).count();
        let shaped = if chunk.contains("::") { colons >= 3 } else { colons >= 5 };
        let next_is_word = chars.get(end).is_some_and(|c| c.is_alphanumeric());
        (shaped && hex >= 4 && !next_is_word).then(|| (end, "[ip]".to_string()))
    })
}

/// Uma linha do log do cliente pronta para ser guardada: sem caractere de
/// controle, sem nenhum dado sensível, nome/id das contas salvas como
/// `{acct:<id>}`, até `LOG_EXCERPT_LINE_CHARS`. Linha que fica vazia: `None`.
/// Aplicar de novo não muda nada (o histórico limpa outra vez ao gravar).
pub fn redact_log_line(raw: &str, accounts: &[KnownAccount]) -> Option<String> {
    let text: String = raw.chars().filter(|c| !c.is_control()).take(RAW_LINE_CHARS).collect();
    let text = mask_cookies(&text);
    let text = mask_urls(&text);
    let text = mask_secret_fields(&text);
    let text = mask_user_paths(&text);
    let text = mask_emails(&text);
    let text = mask_accounts(&text, accounts);
    let text = mask_user_id_mentions(&text);
    let text = mask_long_tokens(&text);
    let text = mask_ips(&text);
    let text: String = text.trim().chars().take(LOG_EXCERPT_LINE_CHARS).collect();
    let text = text.trim_end().to_string();
    (!text.is_empty()).then_some(text)
}

/// O trecho inteiro: cada linha limpa, até `LOG_EXCERPT_MAX_LINES` linhas e
/// `LOG_EXCERPT_TOTAL_CHARS` caracteres. Sem nenhuma linha: `None`.
pub fn redact_log_excerpt(lines: &[String], accounts: &[KnownAccount]) -> Option<Vec<String>> {
    let mut out = Vec::new();
    let mut total = 0;
    for line in lines {
        let Some(clean) = redact_log_line(line, accounts) else {
            continue;
        };
        let size = clean.chars().count();
        if out.len() >= LOG_EXCERPT_MAX_LINES || total + size > LOG_EXCERPT_TOTAL_CHARS {
            break;
        }
        total += size;
        out.push(clean);
    }
    (!out.is_empty()).then_some(out)
}

/// Na hora do relatório: `{acct:<id>}` e o nome/id de qualquer conta salva
/// viram o rótulo da conta no relatório ("Account 2"); conta fora do
/// relatório vira "another account". Depois, a limpeza de sempre.
pub fn label_accounts(text: &str, labels: &HashMap<i64, String>, accounts: &[KnownAccount]) -> String {
    let marked = redact_log_line_unbounded(text, accounts);
    replace_with(&marked, |chars, i| {
        if !starts_with_ci(chars, i, "{acct:") {
            return None;
        }
        let start = i + 6;
        let end = run_end(chars, start, |c| c.is_ascii_digit() || c == '-');
        if chars.get(end) != Some(&'}') {
            return None;
        }
        let id: i64 = chars[start..end].iter().collect::<String>().parse().ok()?;
        let label = labels.get(&id).cloned().unwrap_or_else(|| "another account".to_string());
        Some((end + 1, label))
    })
}

/// Caracteres de cada linha de um log do Roblox exportado inteiro.
pub const LOG_EXPORT_LINE_CHARS: usize = 1_000;

/// Rótulos depois dos quais a linha do log traz o ticket de login ou os dados
/// da conta (o `doTeleport` escreve o ticket e a URL de entrada; o payload de
/// entrada traz o nome da conta): tudo depois do rótulo sai.
const EXPORT_CUT_AFTER: &[&str] = &[
    "doTeleport: ticket",
    "doTeleport: url",
    "doTeleport: joinScriptUrl",
    "\"UserName\"",
    "\"DisplayName\"",
    "username",
    "displayname",
    "rbxuid",
];

/// Uma linha de um log do Roblox exportado inteiro (Report a problem, dono,
/// 29/11/2026): a mesma limpeza do trecho das quedas, sem o corte curto, com
/// as contas já como "Account N" e o ticket de login do teleporte fora.
/// Sobra o que o monitor de quedas lê (entrada, conexão, teleporte, motivo).
pub fn redact_export_line(raw: &str, labels: &HashMap<i64, String>, accounts: &[KnownAccount]) -> String {
    let mut text: String = raw.chars().take(LOG_EXPORT_LINE_CHARS).collect();
    let lower = text.to_ascii_lowercase();
    let cut = EXPORT_CUT_AFTER
        .iter()
        .filter_map(|marker| lower.find(&marker.to_ascii_lowercase()).map(|at| at + marker.len()))
        .min();
    if let Some(at) = cut.filter(|at| text.is_char_boundary(*at)) {
        text.truncate(at);
        text.push_str(" [removed]");
    }
    label_accounts(&text, labels, accounts)
}

/// `redact_log_line` sem cortar o tamanho (texto do relatório, não do disco).
fn redact_log_line_unbounded(text: &str, accounts: &[KnownAccount]) -> String {
    let text: String = text.chars().filter(|c| !c.is_control()).collect();
    let text = mask_cookies(&text);
    let text = mask_urls(&text);
    let text = mask_secret_fields(&text);
    let text = mask_user_paths(&text);
    let text = mask_emails(&text);
    let text = mask_accounts(&text, accounts);
    let text = mask_user_id_mentions(&text);
    let text = mask_long_tokens(&text);
    mask_ips(&text)
}

#[cfg(test)]
mod log_excerpt_redaction_tests {
    use super::*;

    fn me() -> Vec<KnownAccount> {
        vec![
            KnownAccount { user_id: 123456789, names: vec!["CoolPlayer99".into(), "Main alt".into()] },
            KnownAccount { user_id: 555000111, names: vec!["OtherGuy".into()] },
        ]
    }

    #[test]
    fn cookies_tickets_and_tokens_never_survive() {
        let line = "2026-11-15T12:00:01.123Z,1.2,a1b2,6 [FLog::Output] cookie=_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|_CAEaAhAB authenticationTicket=ABCDEF0123456789 \"token\":\"xyz987\"";
        let out = redact_log_line(line, &[]).unwrap();
        assert!(!out.contains("WARNING"), "{out}");
        assert!(!out.contains("CAEaAhAB"), "{out}");
        assert!(!out.contains("ABCDEF0123456789"), "{out}");
        assert!(!out.contains("xyz987"), "{out}");
        assert!(out.contains("[secret]"), "{out}");
        let bare = redact_log_line("ticket: 0123abcd", &[]).unwrap();
        assert_eq!(bare, "ticket: [secret]");
        let opaque = format!("session {} end", "Zx9".repeat(20));
        assert_eq!(redact_log_line(&opaque, &[]).unwrap(), "session [token] end");
    }

    #[test]
    fn links_keep_only_the_host() {
        let out = redact_log_line(
            "GET https://gamejoin.roblox.com/v1/join-game?ticket=abc&x=1 failed",
            &[],
        )
        .unwrap();
        assert_eq!(out, "GET https://gamejoin.roblox.com/… failed");
        let ip = redact_log_line("connect http://128.116.21.33:53640/x", &[]).unwrap();
        assert_eq!(ip, "connect http://[ip]/…");
    }

    #[test]
    fn ip_addresses_are_masked_but_versions_and_times_stay() {
        let out = redact_log_line(
            "12:34:56 ! Joining game 'abc' place 606849621 at 10.0.12.7 UDMUX Address = 128.116.21.33, Port = 53640 v0.743.0.7431129",
            &[],
        )
        .unwrap();
        assert!(out.contains("at [ip] UDMUX Address = [ip], Port = 53640"), "{out}");
        assert!(out.contains("12:34:56"), "{out}");
        assert!(out.contains("0.743.0.7431129"), "{out}");
        assert!(out.contains("606849621"), "the place id is public and useful: {out}");
        let v6 = redact_log_line("peer 2001:db8:85a3::8a2e:370:7334 lost", &[]).unwrap();
        assert_eq!(v6, "peer [ip] lost");
    }

    #[test]
    fn saved_accounts_become_markers_and_other_user_ids_are_hidden() {
        let line = "[FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:606849621, userid:123456789 CoolPlayer99 kicked by coolplayer99 and OtherGuy; friend userId=77777777";
        let out = redact_log_line(line, &me()).unwrap();
        // O id só fica dentro do marcador (o relatório troca por "Account N").
        assert!(!out.replace("{acct:123456789}", "").contains("123456789"), "{out}");
        assert!(!out.to_lowercase().contains("coolplayer99"), "{out}");
        assert!(!out.contains("OtherGuy"), "{out}");
        assert!(!out.contains("77777777"), "{out}");
        assert!(out.contains("userid:{acct:123456789} {acct:123456789} kicked by {acct:123456789} and {acct:555000111}"), "{out}");
        assert!(out.contains("userId=[user-id]"), "{out}");
    }

    #[test]
    fn windows_user_folders_and_emails_are_hidden() {
        let out = redact_log_line(r"open C:\Users\Joao Silva\AppData\Local\Roblox\logs failed for joao@mail.com", &[]).unwrap();
        // O nome com espaço some inteiro; o resto do caminho fica.
        assert!(!out.contains("Joao") && !out.contains("Silva"), "{out}");
        assert!(out.contains(r"C:\Users\<user>"), "{out}");
        assert!(out.contains("[email]"), "{out}");
    }

    #[test]
    fn redacting_twice_changes_nothing() {
        let line = "Sending disconnect with reason: 277 ticket=abc userid:123456789 at 128.116.1.2";
        let once = redact_log_line(line, &me()).unwrap();
        assert_eq!(redact_log_line(&once, &[]).unwrap(), once);
        assert_eq!(redact_log_line(&once, &me()).unwrap(), once);
    }

    #[test]
    fn the_excerpt_is_bounded() {
        let lines: Vec<String> = (0..40).map(|i| format!("line {i} {}", "abc ".repeat(100))).collect();
        let out = redact_log_excerpt(&lines, &[]).unwrap();
        assert!(out.len() <= LOG_EXCERPT_MAX_LINES);
        assert!(out.iter().all(|l| l.chars().count() <= LOG_EXCERPT_LINE_CHARS));
        assert!(out.iter().map(|l| l.chars().count()).sum::<usize>() <= LOG_EXCERPT_TOTAL_CHARS);
        assert_eq!(redact_log_excerpt(&["  ".to_string(), "\u{7}".to_string()], &[]), None);
    }

    #[test]
    fn the_report_turns_markers_and_names_into_labels() {
        let labels = HashMap::from([(123456789_i64, "Account 1".to_string())]);
        let text = "userid:{acct:123456789} kicked {acct:555000111}; CoolPlayer99 and OtherGuy (999)";
        let out = label_accounts(text, &labels, &me());
        assert_eq!(out, "userid:Account 1 kicked another account; Account 1 and another account (999)");
    }
}

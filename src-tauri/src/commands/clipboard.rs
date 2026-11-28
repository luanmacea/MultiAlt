// Cópia de credencial (cookie, senha, user:pass, user:pass:cookie) para a área de transferência.
//
// No Windows o texto vai marcado para não entrar no histórico do Win+V nem na
// nuvem e é apagado depois de `SECRET_CLEAR_SECS` — só se ninguém tiver copiado
// outra coisa (ver `platform/windows/clipboard.rs`, que só escreve e nunca lê).
// O texto sai do store: a tela **não tem** cookie nem senha das contas (auditoria
// de 19/11/2026, A-03; o `get_accounts` manda só indicadores). No Windows a
// credencial nunca passa pelo WebView; onde o backend não copia (macOS) a tela
// busca a de uma conta por vez (`read_account_secret`). Mora aqui também o
// `redact_saved_secrets`, que tira as credenciais guardadas do resumo do
// "Report a problem" sem as entregar a ninguém.

/// Depois de quanto tempo o app apaga a credencial copiada.
const SECRET_CLEAR_SECS: u64 = 30;

/// Resposta para quem não tem a cópia protegida (macOS): o frontend reconhece
/// este texto exato e copia pelo `navigator.clipboard`, sem limpeza.
#[cfg_attr(target_os = "windows", allow(dead_code))]
const CLIPBOARD_UNSUPPORTED: &str = "CLIPBOARD_UNSUPPORTED";
/// What a protected copy did, in the field names the screen reads.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
struct SecretCopyResult {
    count: usize,
    clears_in_secs: Option<u64>,
}

/// Os tipos de credencial que a cópia aceita.
fn is_secret_kind(kind: &str) -> bool {
    matches!(kind, "cookie" | "password" | "userpass" | "userpasscookie")
}

/// A linha de **uma** conta para um tipo de credencial (o tipo já conferido).
fn secret_line(account: &data::accounts::Account, kind: &str) -> String {
    match kind {
        "cookie" => account.security_token.clone(),
        "password" => account.password.clone(),
        "userpasscookie" => {
            format!("{}:{}:{}", account.username, account.password, account.security_token)
        }
        _ => format!("{}:{}", account.username, account.password),
    }
}

/// As linhas a copiar, na ordem dos ids pedidos. Cookie e senha vazios ficam
/// de fora (conta sem sessão não tem o que copiar); id que não existe é
/// ignorado.
fn secret_lines(
    accounts: &[data::accounts::Account],
    user_ids: &[i64],
    kind: &str,
) -> Result<Vec<String>, String> {
    if !is_secret_kind(kind) {
        return Err(format!("Unknown credential kind: {kind}"));
    }
    Ok(user_ids
        .iter()
        .filter_map(|id| accounts.iter().find(|a| a.user_id == *id))
        .filter_map(|a| {
            let line = secret_line(a, kind);
            (!line.trim().is_empty()).then_some(line)
        })
        .collect())
}

/// Resposta do `read_account_secret` onde a cópia protegida existe (Windows):
/// lá a credencial nunca vai para o WebView.
const PROTECTED_COPY_ONLY: &str = "PROTECTED_COPY_ONLY";

/// A credencial de **uma** conta, para a cópia sem proteção. Com a cópia
/// protegida disponível (`protected_copy`) recusa sempre; conta que não existe
/// e tipo desconhecido também. Cookie ou senha vazios voltam como linha vazia
/// (nada a copiar), como `secret_lines` os deixa de fora.
fn read_secret_in(
    store: &AccountStore,
    user_id: i64,
    kind: &str,
    protected_copy: bool,
) -> Result<String, String> {
    if protected_copy {
        return Err(PROTECTED_COPY_ONLY.to_string());
    }
    if !is_secret_kind(kind) {
        return Err(format!("Unknown credential kind: {kind}"));
    }
    let account = store
        .account_by_id(user_id)?
        .ok_or_else(|| format!("Account {user_id} not found"))?;
    let line = secret_line(&account, kind);
    Ok(if line.trim().is_empty() { String::new() } else { line })
}

/// A credencial de uma conta para a tela copiar com o `navigator.clipboard`,
/// **só onde o backend não sabe copiar** (macOS: `copy_account_secret` responde
/// `CLIPBOARD_UNSUPPORTED`). Uma conta por chamada, na hora da cópia.
///
/// No Windows recusa sempre: lá quem copia é o backend, e nenhum comando
/// entrega cookie ou senha guardados ao WebView (auditoria de 19/11/2026, A-03).
#[tauri::command]
fn read_account_secret(
    state: tauri::State<'_, AccountStore>,
    user_id: i64,
    kind: String,
) -> Result<String, String> {
    read_secret_in(state.inner(), user_id, &kind, cfg!(target_os = "windows"))
}

/// O marcador que fica no lugar de um segredo (o mesmo do `anonymize` da tela).
const REDACTED_SECRET: &str = "[secret]";
/// Valor mais curto que isto não é procurado: viraria buraco no texto todo.
const REDACTED_SECRET_MIN_CHARS: usize = 4;

/// `text` sem o valor exato de nenhum cookie, senha ou senha antiga das contas
/// guardadas. O mais longo primeiro, para um segredo que contém outro sair
/// inteiro.
fn redact_secrets_in(text: &str, accounts: &[data::accounts::Account]) -> String {
    let mut secrets: Vec<&str> = accounts
        .iter()
        .flat_map(|a| {
            [a.security_token.as_str(), a.password.as_str()]
                .into_iter()
                .chain(a.password_history.iter().map(String::as_str))
        })
        .map(str::trim)
        .filter(|s| s.chars().count() >= REDACTED_SECRET_MIN_CHARS)
        .collect();
    secrets.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));
    secrets.dedup();
    let mut out = text.to_string();
    for secret in secrets {
        if out.contains(secret) {
            out = out.replace(secret, REDACTED_SECRET);
        }
    }
    out
}

/// O texto de um relato, se couber no tamanho de um relato.
fn checked_report_text(text: &str) -> Result<&str, String> {
    if text.len() > PROBLEM_REPORT_MAX_BYTES {
        return Err("The report is too large.".to_string());
    }
    Ok(text)
}

/// Tira do resumo do "Report a problem" os cookies e as senhas guardados, pelo
/// valor exato. A tela fazia isto com as credenciais de todas as contas na
/// memória; agora manda o texto e recebe-o limpo — nenhuma credencial sai
/// daqui, só o texto com `[secret]` no lugar delas.
#[tauri::command]
fn redact_saved_secrets(state: tauri::State<'_, AccountStore>, text: String) -> Result<String, String> {
    let text = checked_report_text(&text)?;
    Ok(redact_secrets_in(text, &state.get_all()?))
}

#[tauri::command]
async fn copy_account_secret(
    state: tauri::State<'_, AccountStore>,
    user_ids: Vec<i64>,
    kind: String,
) -> Result<SecretCopyResult, String> {
    let lines = secret_lines(&state.get_all()?, &user_ids, &kind)?;
    if lines.is_empty() {
        return Ok(SecretCopyResult { count: 0, clears_in_secs: None });
    }
    copy_protected(lines).await
}

#[cfg(target_os = "windows")]
async fn copy_protected(lines: Vec<String>) -> Result<SecretCopyResult, String> {
    let count = lines.len();
    let text = lines.join("\n");
    let sequence = tokio::task::spawn_blocking(move || platform::windows::copy_secret_text(&text))
        .await
        .map_err(|e| e.to_string())??;
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(SECRET_CLEAR_SECS)).await;
        let _ = tokio::task::spawn_blocking(move || {
            platform::windows::clear_secret_if_unchanged(sequence)
        })
        .await;
    });
    Ok(SecretCopyResult { count, clears_in_secs: Some(SECRET_CLEAR_SECS) })
}

#[cfg(not(target_os = "windows"))]
async fn copy_protected(_lines: Vec<String>) -> Result<SecretCopyResult, String> {
    Err(CLIPBOARD_UNSUPPORTED.to_string())
}

#[cfg(test)]
mod clipboard_command_tests {
    use super::*;

    fn account(id: i64, token: &str, password: &str) -> data::accounts::Account {
        let mut a = data::accounts::Account::new(token.to_string(), format!("user{id}"), id);
        a.password = password.to_string();
        a
    }

    #[test]
    fn cookies_follow_the_requested_order_and_skip_empty_ones() {
        let accounts = vec![account(1, "C1", ""), account(2, "", ""), account(3, "C3", "")];
        assert_eq!(secret_lines(&accounts, &[3, 1, 2], "cookie").unwrap(), vec!["C3", "C1"]);
    }

    #[test]
    fn passwords_and_user_pass_pairs() {
        let accounts = vec![account(1, "C1", "p1"), account(2, "C2", "")];
        assert_eq!(secret_lines(&accounts, &[1, 2], "password").unwrap(), vec!["p1"]);
        assert_eq!(
            secret_lines(&accounts, &[1, 2], "userpass").unwrap(),
            vec!["user1:p1", "user2:"]
        );
        assert_eq!(
            secret_lines(&accounts, &[1, 2], "userpasscookie").unwrap(),
            vec!["user1:p1:C1", "user2::C2"]
        );
    }

    #[test]
    fn unknown_ids_are_ignored_and_unknown_kinds_refused() {
        let accounts = vec![account(1, "C1", "")];
        assert!(secret_lines(&accounts, &[99], "cookie").unwrap().is_empty());
        assert!(secret_lines(&accounts, &[1], "token").is_err());
    }

    /// A limpeza fica curta: o aviso na tela diz "30 s".
    #[test]
    fn the_clipboard_is_cleared_after_thirty_seconds() {
        assert_eq!(SECRET_CLEAR_SECS, 30);
    }
}

#[cfg(test)]
mod account_secret_read_tests {
    use super::*;

    fn store_with(accounts: Vec<data::accounts::Account>, tag: &str) -> AccountStore {
        crypto::init();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let store = AccountStore::new(std::env::temp_dir().join(format!("ram-secret-read-{tag}-{nanos}.json")));
        for account in accounts {
            store.add(account).unwrap();
        }
        store
    }

    fn account(id: i64, token: &str, password: &str) -> data::accounts::Account {
        let mut a = data::accounts::Account::new(token.to_string(), format!("user{id}"), id);
        a.replace_password(password);
        a
    }

    /// Onde a cópia protegida não existe (macOS), a tela busca a credencial de
    /// **uma** conta, na hora da cópia. Só a da conta pedida.
    #[test]
    fn the_unprotected_read_hands_out_only_the_asked_account() {
        let store = store_with(vec![account(1, "C1", "p1"), account(2, "C2", "p2")], "one");
        assert_eq!(read_secret_in(&store, 2, "cookie", false).unwrap(), "C2");
        assert_eq!(read_secret_in(&store, 1, "password", false).unwrap(), "p1");
        assert_eq!(read_secret_in(&store, 1, "userpass", false).unwrap(), "user1:p1");
        let line = read_secret_in(&store, 2, "userpasscookie", false).unwrap();
        assert_eq!(line, "user2:p2:C2");
        assert!(!line.contains("C1") && !line.contains("p1"), "{line}");
    }

    #[test]
    fn an_account_that_is_not_saved_and_an_unknown_kind_are_refused() {
        let store = store_with(vec![account(1, "C1", "p1")], "refuse");
        assert_eq!(read_secret_in(&store, 99, "cookie", false).unwrap_err(), "Account 99 not found");
        assert_eq!(read_secret_in(&store, 1, "token", false).unwrap_err(), "Unknown credential kind: token");
        // O histórico de senhas não é um tipo: nenhum comando o entrega.
        assert!(read_secret_in(&store, 1, "passwordhistory", false).is_err());
    }

    /// Cookie ou senha vazios: nada a copiar, como na cópia protegida.
    #[test]
    fn nothing_saved_reads_as_an_empty_line() {
        let store = store_with(vec![account(1, "", ""), account(2, "C2", "")], "empty");
        assert_eq!(read_secret_in(&store, 1, "cookie", false).unwrap(), "");
        assert_eq!(read_secret_in(&store, 2, "password", false).unwrap(), "");
        assert_eq!(read_secret_in(&store, 2, "userpass", false).unwrap(), "user2:");
    }

    /// No Windows quem copia é o backend: a credencial nunca vai para a tela,
    /// nem a de uma conta que existe.
    #[test]
    fn where_the_protected_copy_exists_nothing_is_handed_to_the_screen() {
        let store = store_with(vec![account(1, "C1", "p1")], "protected");
        for kind in ["cookie", "password", "userpass", "userpasscookie"] {
            assert_eq!(read_secret_in(&store, 1, kind, true).unwrap_err(), PROTECTED_COPY_ONLY);
        }
        let source = include_str!("clipboard.rs");
        let body = source.split("fn read_account_secret(").nth(1).unwrap_or_default();
        let body = &body[..body.find("\n}\n").unwrap_or(body.len())];
        assert!(body.contains("cfg!(target_os = \"windows\")"), "{body}");
    }

    #[test]
    fn the_new_commands_are_registered() {
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("            read_account_secret,"));
        assert!(lib.contains("            redact_saved_secrets,"));
    }
}

#[cfg(test)]
mod saved_secret_redaction_tests {
    use super::*;

    fn account(id: i64, token: &str, password: &str, old: &[&str]) -> data::accounts::Account {
        let mut a = data::accounts::Account::new(token.to_string(), format!("user{id}"), id);
        for p in old.iter().rev() {
            a.replace_password(p);
        }
        a.replace_password(password);
        a
    }

    /// O resumo do "Report a problem" era limpo na tela, com o cookie e a senha
    /// de todas as contas na memória dela. Agora quem tira é o backend.
    #[test]
    fn every_saved_cookie_password_and_old_password_is_cut_out() {
        let accounts = vec![
            account(1, "COOKIE-ONE", "hunter22", &["old-pass-1"]),
            account(2, "COOKIE-TWO", "s3nha", &[]),
        ];
        let text = "login COOKIE-ONE failed; tried hunter22 then old-pass-1; other COOKIE-TWO/s3nha. user1 ok";
        assert_eq!(
            redact_secrets_in(text, &accounts),
            "login [secret] failed; tried [secret] then [secret]; other [secret]/[secret]. user1 ok"
        );
    }

    /// Um segredo que contém outro sai inteiro (o mais longo primeiro), e
    /// valores curtos demais não viram buraco no texto todo.
    #[test]
    fn longer_secrets_go_first_and_very_short_ones_are_left_alone() {
        let accounts = vec![account(1, "abcd-EXTENDED", "abcd", &[]), account(2, "", "abc", &[])];
        assert_eq!(redact_secrets_in("x abcd-EXTENDED y abcd z abc", &accounts), "x [secret] y [secret] z abc");
        // Espaços em volta do valor guardado não impedem de achá-lo.
        let padded = vec![account(3, "  padded-cookie  ", "", &[])];
        assert_eq!(redact_secrets_in("a padded-cookie b", &padded), "a [secret] b");
    }

    #[test]
    fn a_text_without_secrets_and_a_store_without_accounts_change_nothing() {
        let accounts = vec![account(1, "COOKIE-ONE", "hunter22", &[])];
        assert_eq!(redact_secrets_in("nothing here", &accounts), "nothing here");
        assert_eq!(redact_secrets_in("COOKIE-ONE", &[]), "COOKIE-ONE");
        assert_eq!(redact_secrets_in("", &accounts), "");
    }

    #[test]
    fn a_text_larger_than_a_report_is_refused() {
        assert!(checked_report_text("ok").is_ok());
        let huge = "x".repeat(PROBLEM_REPORT_MAX_BYTES + 1);
        assert_eq!(checked_report_text(&huge).err().as_deref(), Some("The report is too large."));
    }
}

// Importar senhas de um CSV (ideia 66): o export de um gerenciador de senhas
// (Chrome, Bitwarden, 1Password, Firefox...) ou um `username,password[,userId]`
// simples. **É um caminho que grava senha**, então segue "Senha guardada nunca
// se perde" do CLAUDE.md à risca:
//
// - Só **conta que já está salva**: a linha casa pelo `UserID` (quando o CSV o
//   traz) ou pelo username exato (sem diferenciar maiúsculas). Nunca cria
//   conta, nunca casa por apelido, e-mail ou "parecido".
// - `UserID` e username na mesma linha têm que ser **da mesma conta**; se não
//   forem, a linha é recusada (nunca dá a senha a outra identidade).
// - Duas linhas para a mesma conta com senhas diferentes: nenhuma vale.
// - Senha vazia nunca apaga a guardada (a linha é pulada).
// - A troca passa por `Account::replace_password`: a guardada vai para o
//   histórico (`PasswordHistory`).
// - Senha que o app **já teve** (está no histórico) não volta a ser a guardada
//   por aqui: o CSV é mais velho que o app.
// - Prévia antes de gravar (`preview_password_import`, que não devolve senha
//   nenhuma); o `apply_password_import` refaz o casamento **sob o lock** das
//   contas, com o que está guardado agora, e só grava as contas que a pessoa
//   confirmou e que ainda casam do mesmo jeito.

/// Teto do arquivo: export de gerenciador de senhas com milhares de logins
/// cabe; um arquivo errado (um vídeo arrastado) não trava a tela.
const PASSWORD_CSV_MAX_BYTES: usize = 4 * 1024 * 1024;
const PASSWORD_CSV_MAX_ROWS: usize = 20_000;

/// Uma linha de login lida do CSV.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CsvCredential {
    /// Linha do arquivo (1 = primeira), para a prévia.
    line: usize,
    username: String,
    password: String,
    /// O `UserID` que a linha traz: `None` sem coluna/célula vazia,
    /// `Some(Err)` quando veio algo que não é número.
    user_id: Option<Result<i64, ()>>,
    /// O site do login (`url`, `login_uri`...), quando o arquivo tem a coluna.
    url: Option<String>,
}

/// O que a importação faria com uma linha.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PasswordImportStatus {
    /// A conta não tinha senha guardada: esta passa a ser.
    Add,
    /// A conta tinha outra: esta passa a ser, e a de antes vai para o histórico.
    Replace,
    /// É a mesma que já está guardada.
    Same,
    /// O app já teve esta senha (está no histórico): o CSV é mais velho.
    Older,
    /// Nenhuma conta salva com esse username/ID.
    NoMatch,
    /// O ID e o username da linha são de contas diferentes.
    Mismatch,
    /// Outra linha do arquivo dá outra senha para a mesma conta.
    Conflict,
    /// Repete outra linha (mesma conta, mesma senha).
    Duplicate,
    /// A linha não traz senha.
    EmptyPassword,
    /// O login é de outro site.
    NotRoblox,
    /// O ID não é um número.
    Invalid,
}

impl PasswordImportStatus {
    fn writes(self) -> bool {
        matches!(self, Self::Add | Self::Replace)
    }
}

/// Uma linha da prévia. **Sem a senha.**
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordImportRow {
    pub line: usize,
    /// O username como está no CSV.
    pub username: String,
    /// A conta salva que a linha casou.
    pub user_id: Option<i64>,
    pub status: PasswordImportStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordImportSummary {
    /// Contas que ganharam a senha nova.
    pub saved: usize,
    /// Contas confirmadas que, na hora de gravar, não casavam mais (ou não
    /// tinham mais o que mudar): nada gravado nelas.
    pub skipped: usize,
}

/// Divide o texto em linhas de células (RFC 4180: aspas, `""` dentro de aspas,
/// quebra de linha dentro de aspas, `\r\n`). Devolve cada linha com o número
/// da linha do arquivo em que ela começa.
fn split_csv(text: &str) -> Result<Vec<(usize, Vec<String>)>, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut rows = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut line = 1usize;
    let mut row_line = 1usize;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            match c {
                '"' if chars.peek() == Some(&'"') => {
                    chars.next();
                    cell.push('"');
                }
                '"' => quoted = false,
                '\n' => {
                    line += 1;
                    cell.push('\n');
                }
                _ => cell.push(c),
            }
            continue;
        }
        match c {
            '"' if cell.is_empty() => quoted = true,
            ',' => row.push(std::mem::take(&mut cell)),
            '\r' if chars.peek() == Some(&'\n') => {}
            '\n' | '\r' => {
                row.push(std::mem::take(&mut cell));
                rows.push((row_line, std::mem::take(&mut row)));
                line += 1;
                row_line = line;
                if rows.len() > PASSWORD_CSV_MAX_ROWS {
                    return Err("This file has too many lines for a password list.".to_string());
                }
            }
            _ => cell.push(c),
        }
    }
    if quoted {
        return Err(format!("Line {row_line} opens a quote that never closes."));
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push((row_line, row));
    }
    // Linhas em branco não contam.
    rows.retain(|(_, cells)| cells.iter().any(|c| !c.trim().is_empty()));
    Ok(rows)
}

/// Nome de coluna sem maiúsculas, espaços e pontuação: `Login Username` →
/// `loginusername`.
fn column_key(name: &str) -> String {
    name.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase()
}

const USERNAME_COLUMNS: &[&str] = &["username", "loginusername", "user", "login", "loginname", "robloxusername", "accountname"];
const PASSWORD_COLUMNS: &[&str] = &["password", "loginpassword", "pass", "robloxpassword"];
// Nunca a coluna `id` solta: em export de gerenciador de senhas ela é o id
// interno do registro, não o `UserID` do Roblox.
const USER_ID_COLUMNS: &[&str] = &["userid", "robloxuserid", "robloxid"];
const URL_COLUMNS: &[&str] = &["url", "loginuri", "uri", "website", "site", "loginurl", "origin"];

fn find_column(header: &[String], names: &[&str]) -> Option<usize> {
    let keys: Vec<String> = header.iter().map(|h| column_key(h)).collect();
    names.iter().find_map(|name| keys.iter().position(|k| k == name))
}

fn parse_user_id(cell: Option<&String>) -> Option<Result<i64, ()>> {
    let text = cell?.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.parse::<i64>().ok().filter(|id| *id > 0).ok_or(()))
}

/// Lê o CSV. Com cabeçalho (tem coluna de usuário **e** de senha), as colunas
/// valem pelo nome, em qualquer ordem; sem, é `username,password[,userId]`.
fn parse_password_csv(text: &str) -> Result<Vec<CsvCredential>, String> {
    if text.len() > PASSWORD_CSV_MAX_BYTES {
        return Err("This file is too big for a password list.".to_string());
    }
    let rows = split_csv(text)?;
    let Some((_, first)) = rows.first() else {
        return Ok(Vec::new());
    };
    let header = match (find_column(first, USERNAME_COLUMNS), find_column(first, PASSWORD_COLUMNS)) {
        (Some(user), Some(pass)) => Some((user, pass, find_column(first, USER_ID_COLUMNS), find_column(first, URL_COLUMNS))),
        _ => None,
    };
    let body = if header.is_some() { &rows[1..] } else { &rows[..] };
    let (user_col, pass_col, id_col, url_col) = header.unwrap_or((0, 1, Some(2), None));
    Ok(body
        .iter()
        .map(|(line, cells)| CsvCredential {
            line: *line,
            username: cells.get(user_col).map(|u| u.trim().trim_start_matches('@').to_string()).unwrap_or_default(),
            // A senha vai **como está** (espaço nas pontas pode ser da senha).
            password: cells.get(pass_col).cloned().unwrap_or_default(),
            user_id: id_col.and_then(|col| parse_user_id(cells.get(col))),
            url: url_col.and_then(|col| cells.get(col)).map(|u| u.trim().to_string()).filter(|u| !u.is_empty()),
        })
        .collect())
}

fn is_roblox_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let host = lower
        .split("://")
        .nth(1)
        .unwrap_or(&lower)
        .split(['/', '?', '#', ':'])
        .next()
        .unwrap_or("");
    host == "roblox.com" || host.ends_with(".roblox.com")
}

/// O plano: para cada linha, a conta salva que ela casa e o que faria. A senha
/// fica em `PlannedPassword`, nunca na prévia.
struct PlannedPassword {
    row: PasswordImportRow,
    password: String,
    /// Username da conta salva quando o plano foi feito (a gravação confere de novo).
    saved_username: String,
}

fn plan_password_import(accounts: &[Account], credentials: Vec<CsvCredential>) -> Vec<PlannedPassword> {
    let mut planned: Vec<PlannedPassword> = credentials
        .into_iter()
        .map(|cred| {
            let mut row = PasswordImportRow { line: cred.line, username: cred.username.clone(), user_id: None, status: PasswordImportStatus::NoMatch };
            let mut saved_username = String::new();
            let status = (|| {
                if cred.url.as_deref().is_some_and(|u| !is_roblox_url(u)) {
                    return PasswordImportStatus::NotRoblox;
                }
                let by_name = |name: &str| -> Vec<&Account> {
                    if name.is_empty() {
                        return Vec::new();
                    }
                    accounts.iter().filter(|a| a.username.eq_ignore_ascii_case(name)).collect()
                };
                let account = match cred.user_id {
                    Some(Err(())) => return PasswordImportStatus::Invalid,
                    Some(Ok(id)) => {
                        let Some(account) = accounts.iter().find(|a| a.user_id == id) else {
                            return PasswordImportStatus::NoMatch;
                        };
                        if !cred.username.is_empty() && !account.username.eq_ignore_ascii_case(&cred.username) {
                            return PasswordImportStatus::Mismatch;
                        }
                        account
                    }
                    None => match by_name(&cred.username).as_slice() {
                        [one] => *one,
                        [] => return PasswordImportStatus::NoMatch,
                        // Duas contas salvas com o mesmo nome: não dá para saber qual.
                        _ => return PasswordImportStatus::Mismatch,
                    },
                };
                row.user_id = Some(account.user_id);
                saved_username = account.username.clone();
                if cred.password.is_empty() {
                    PasswordImportStatus::EmptyPassword
                } else if cred.password == account.password {
                    PasswordImportStatus::Same
                } else if account.password_history.contains(&cred.password) {
                    PasswordImportStatus::Older
                } else if account.password.is_empty() {
                    PasswordImportStatus::Add
                } else {
                    PasswordImportStatus::Replace
                }
            })();
            row.status = status;
            PlannedPassword { row, password: cred.password, saved_username }
        })
        .collect();

    // Mesma conta em mais de uma linha: com senhas diferentes, nenhuma vale;
    // com a mesma, a primeira vale e as outras são repetidas.
    let mut by_account: HashMap<i64, Vec<usize>> = HashMap::new();
    for (index, plan) in planned.iter().enumerate() {
        if let (Some(id), true) = (plan.row.user_id, plan.row.status != PasswordImportStatus::EmptyPassword) {
            by_account.entry(id).or_default().push(index);
        }
    }
    for indexes in by_account.values().filter(|ix| ix.len() > 1) {
        let first = &planned[indexes[0]].password;
        if indexes.iter().all(|&i| &planned[i].password == first) {
            for &i in &indexes[1..] {
                planned[i].row.status = PasswordImportStatus::Duplicate;
            }
        } else {
            for &i in indexes {
                planned[i].row.status = PasswordImportStatus::Conflict;
            }
        }
    }
    planned
}

impl AccountStore {
    /// A prévia: o que cada linha faria, sem gravar nada e sem devolver senha.
    pub fn preview_password_import(&self, csv: &str) -> Result<Vec<PasswordImportRow>, String> {
        let credentials = parse_password_csv(csv)?;
        let accounts = self.accounts.lock().map_err(|e| e.to_string())?;
        Ok(plan_password_import(&accounts, credentials).into_iter().map(|p| p.row).collect())
    }

    /// Grava as senhas das contas `confirmed` (as que a pessoa deixou marcadas
    /// na prévia). O casamento é refeito aqui, sob o lock, com as contas de
    /// agora: só grava linha que continua `Add`/`Replace` para a mesma conta e
    /// com o mesmo username. Uma gravação só no fim.
    pub fn apply_password_import(&self, csv: &str, confirmed: &[i64]) -> Result<PasswordImportSummary, String> {
        let credentials = parse_password_csv(csv)?;
        let mut accounts = self.lock_accounts()?;
        let plan = plan_password_import(&accounts, credentials);
        // A lista nova só entra na memória depois de gravada: gravação
        // recusada não deixa senha trocada só na memória.
        let mut next = accounts.clone();
        let mut saved = 0usize;
        let mut done: HashSet<i64> = HashSet::new();
        for planned in plan.iter().filter(|p| p.row.status.writes()) {
            let Some(user_id) = planned.row.user_id else { continue };
            if !confirmed.contains(&user_id) || !done.insert(user_id) {
                continue;
            }
            let Some(account) = next
                .iter_mut()
                .find(|a| a.user_id == user_id && a.username == planned.saved_username)
            else {
                continue;
            };
            // A guardada vai para o histórico; vazia nunca chega aqui.
            account.replace_password(&planned.password);
            saved += 1;
        }
        let wanted: HashSet<i64> = confirmed.iter().copied().collect();
        let skipped = wanted.len().saturating_sub(saved);
        if saved > 0 {
            self.save_locked(&next)?;
            *accounts = next;
        }
        Ok(PasswordImportSummary { saved, skipped })
    }
}

#[cfg(test)]
mod password_import_tests {
    use super::*;

    fn store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .unwrap_or(std::time::Duration::ZERO)
            .as_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-pwimport-{tag}-{nanos}.json")))
    }

    fn saved(store: &AccountStore, id: i64, name: &str, password: &str) {
        let mut account = Account::new(format!("cookie-{id}"), name.into(), id);
        account.replace_password(password);
        store.add(account).unwrap();
    }

    fn account(store: &AccountStore, id: i64) -> Account {
        store.get_all().unwrap().into_iter().find(|a| a.user_id == id).unwrap()
    }

    fn statuses(rows: &[PasswordImportRow]) -> Vec<(usize, Option<i64>, PasswordImportStatus)> {
        rows.iter().map(|r| (r.line, r.user_id, r.status)).collect()
    }

    #[test]
    fn a_password_manager_export_is_read_by_column_name_with_quotes_and_crlf() {
        let csv = "\u{feff}name,url,username,password,note\r\n\
                   roblox.com,https://www.roblox.com/login,ann,\"pa,ss\"\"word\",\"two\r\nlines\"\r\n\
                   \r\n\
                   other,https://example.com,ann,nope,\r\n";
        let rows = parse_password_csv(csv).unwrap();
        assert_eq!(rows.len(), 2, "{rows:?}");
        assert_eq!(rows[0].username, "ann");
        assert_eq!(rows[0].password, "pa,ss\"word");
        assert_eq!(rows[0].line, 2);
        assert_eq!(rows[0].url.as_deref(), Some("https://www.roblox.com/login"));
        assert_eq!(rows[1].line, 5, "the quoted line break counts as a file line");
    }

    /// A coluna `id` de um gerenciador de senhas é o registro dele, não a conta.
    #[test]
    fn a_password_manager_record_id_is_never_taken_as_the_user_id() {
        let rows = parse_password_csv("id,username,password\n12,ann,pw\n").unwrap();
        assert_eq!(rows[0].user_id, None);
        let rows = parse_password_csv("Roblox User ID,Login Name,Password\n12,ann,pw\n").unwrap();
        assert_eq!((rows[0].user_id, rows[0].username.as_str()), (Some(Ok(12)), "ann"));
    }

    #[test]
    fn a_plain_list_is_username_password_and_optional_user_id() {
        let rows = parse_password_csv("ann,secret 1 ,11\n@bob,pw\ncid,pw,abc\n").unwrap();
        assert_eq!(rows[0].password, "secret 1 ", "the password goes exactly as written");
        assert_eq!(rows[0].user_id, Some(Ok(11)));
        assert_eq!(rows[1].username, "bob");
        assert_eq!(rows[1].user_id, None);
        assert_eq!(rows[2].user_id, Some(Err(())));
        assert!(parse_password_csv("ann,\"open").is_err(), "an unclosed quote is an error, not a guess");
    }

    #[test]
    fn the_preview_matches_only_saved_accounts_and_never_carries_a_password() {
        let s = store("preview");
        saved(&s, 11, "Ann", "");
        saved(&s, 12, "bob", "old-bob");
        saved(&s, 13, "cid", "same-pw");
        let csv = "username,password,userId\n\
                   ANN,new-ann,\n\
                   bob,new-bob,12\n\
                   cid,same-pw,\n\
                   stranger,x,\n\
                   bob,y,11\n\
                   ,z,99\n\
                   ann,,\n";
        let rows = s.preview_password_import(csv).unwrap();
        use PasswordImportStatus::*;
        assert_eq!(
            statuses(&rows),
            vec![
                (2, Some(11), Add),
                (3, Some(12), Replace),
                (4, Some(13), Same),
                (5, None, NoMatch),
                (6, None, Mismatch),
                (7, None, NoMatch),
                (8, Some(11), EmptyPassword),
            ]
        );
        let json = serde_json::to_string(&rows).unwrap();
        for secret in ["new-ann", "new-bob", "same-pw", "old-bob"] {
            assert!(!json.contains(secret), "the preview leaked {secret}: {json}");
        }
        assert_eq!(s.get_all().unwrap().len(), 3, "the preview never adds an account");
    }

    /// O ID e o nome da linha são de contas diferentes: a senha não vai para
    /// nenhuma das duas.
    #[test]
    fn an_id_of_one_account_with_the_name_of_another_writes_nothing() {
        let s = store("mismatch");
        saved(&s, 21, "ann", "a-pw");
        saved(&s, 22, "bob", "b-pw");
        let summary = s.apply_password_import("ann,stolen,22\n", &[21, 22]).unwrap();
        assert_eq!(summary.saved, 0);
        assert_eq!(account(&s, 21).password, "a-pw");
        assert_eq!(account(&s, 22).password, "b-pw");
    }

    #[test]
    fn two_different_passwords_for_one_account_write_neither() {
        let s = store("conflict");
        saved(&s, 31, "ann", "keep");
        let csv = "ann,first\nann,second\nann,first\n";
        let rows = s.preview_password_import(csv).unwrap();
        assert!(rows.iter().all(|r| r.status == PasswordImportStatus::Conflict), "{rows:?}");
        assert_eq!(s.apply_password_import(csv, &[31]).unwrap().saved, 0);
        assert_eq!(account(&s, 31).password, "keep");
        let rows = s.preview_password_import("ann,first\nann,first\n").unwrap();
        assert_eq!(rows[1].status, PasswordImportStatus::Duplicate);
    }

    /// A substituída vai para o histórico; vazia nunca apaga; a que o app já
    /// teve não volta por cima da de agora.
    #[test]
    fn applying_keeps_every_password_the_account_had() {
        let s = store("history");
        saved(&s, 41, "ann", "first");
        let mut a = account(&s, 41);
        a.replace_password("second");
        s.update(a).unwrap();

        let rows = s.preview_password_import("ann,first\n").unwrap();
        assert_eq!(rows[0].status, PasswordImportStatus::Older);
        assert_eq!(s.apply_password_import("ann,first\n", &[41]).unwrap().saved, 0);
        assert_eq!(s.apply_password_import("ann,\n", &[41]).unwrap().saved, 0);
        assert_eq!(account(&s, 41).password, "second");

        let summary = s.apply_password_import("ann,third\n", &[41]).unwrap();
        assert_eq!(summary, PasswordImportSummary { saved: 1, skipped: 0 });
        let after = account(&s, 41);
        assert_eq!(after.password, "third");
        assert_eq!(after.password_history, vec!["second".to_string(), "first".to_string()]);
    }

    #[test]
    fn only_the_confirmed_accounts_are_written_and_other_sites_are_ignored() {
        let s = store("confirmed");
        saved(&s, 51, "ann", "");
        saved(&s, 52, "bob", "");
        let csv = "url,username,password\n\
                   https://www.roblox.com/,ann,a1\n\
                   https://roblox.com.evil.example/,bob,b1\n";
        let rows = s.preview_password_import(csv).unwrap();
        assert_eq!(rows[1].status, PasswordImportStatus::NotRoblox);
        let summary = s.apply_password_import(csv, &[52]).unwrap();
        assert_eq!(summary, PasswordImportSummary { saved: 0, skipped: 1 });
        assert_eq!(s.apply_password_import(csv, &[51, 52]).unwrap().saved, 1);
        assert_eq!(account(&s, 51).password, "a1");
        assert_eq!(account(&s, 52).password, "");
    }

    /// A conta mudou entre a prévia e a gravação (outro nome no mesmo ID): o
    /// casamento refeito na hora não grava nela.
    #[test]
    fn the_match_is_redone_when_writing() {
        let s = store("redo");
        saved(&s, 61, "ann", "a-pw");
        let csv = "username,password,userid\nann,new,61\n";
        assert_eq!(s.preview_password_import(csv).unwrap()[0].status, PasswordImportStatus::Replace);
        let mut renamed = account(&s, 61);
        renamed.username = "someone_else".into();
        s.update(renamed).unwrap();
        assert_eq!(s.apply_password_import(csv, &[61]).unwrap().saved, 0);
        assert_eq!(account(&s, 61).password, "a-pw");
    }

    /// Gravação recusada: nenhuma senha muda, nem na memória.
    #[test]
    fn a_refused_write_changes_nothing_in_memory() {
        let s = store("refused");
        saved(&s, 71, "ann", "a-pw");
        s.lock_writes_until_restart("test");
        assert!(s.apply_password_import("ann,new\n", &[71]).is_err());
        assert_eq!(account(&s, 71).password, "a-pw");
        assert!(account(&s, 71).password_history.is_empty());
    }

    #[test]
    fn the_import_never_writes_the_password_field_directly() {
        let source = include_str!("password_import.rs");
        let code = source.split("#[cfg(test)]").next().unwrap_or_default();
        assert!(code.contains("replace_password(&planned.password)"));
        assert!(!code.contains(".password = "), "every write goes through replace_password");
    }
}

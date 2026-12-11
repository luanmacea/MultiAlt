// Uma conta como ela fica no `AccountData.json` (spec do B01, §4).
//
// O formato vem do app C# e é **dado do usuário**: chaves em PascalCase nesta
// ordem, datas no formato do .NET sem fuso, `null` em qualquer texto, `Fields`
// nulo, a grafia antiga `BrowserTrackerId`. Ler tudo isso e gravar sempre do
// mesmo jeito é o que deixa um arquivo velho abrir aqui e um arquivo daqui
// abrir na versão anterior.

/// Uma conta Roblox guardada.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    #[serde(rename = "Valid", default)]
    pub valid: bool,
    #[serde(rename = "SecurityToken", default, deserialize_with = "wire::text")]
    pub security_token: String,
    #[serde(rename = "Username", default, deserialize_with = "wire::text")]
    pub username: String,
    #[serde(rename = "LastUse", default = "wire::now", with = "wire::dotnet_date")]
    pub last_use: DateTime<Utc>,
    #[serde(rename = "Alias", default, deserialize_with = "wire::text")]
    pub alias: String,
    #[serde(rename = "Description", default, deserialize_with = "wire::text")]
    pub description: String,
    /// A senha guardada. Só muda por [`Account::replace_password`] numa conta
    /// que já existe (CLAUDE.md, "Senha guardada nunca se perde").
    #[serde(rename = "Password", default, deserialize_with = "wire::text")]
    pub password: String,
    /// Senhas anteriores, a mais recente primeiro (até [`PASSWORD_HISTORY_MAX`]).
    #[serde(rename = "PasswordHistory", default, skip_serializing_if = "Vec::is_empty")]
    pub password_history: Vec<String>,
    /// Grupo da lista; o padrão (`Default`) não vai para o arquivo.
    #[serde(
        rename = "Group",
        default = "wire::default_group",
        deserialize_with = "wire::group",
        skip_serializing_if = "wire::is_default_group"
    )]
    pub group: String,
    #[serde(rename = "UserID", default)]
    pub user_id: i64,
    /// Campos livres (chave → valor) usados por várias telas.
    #[serde(rename = "Fields", default, deserialize_with = "wire::fields")]
    pub fields: HashMap<String, String>,
    #[serde(
        rename = "LastAttemptedRefresh",
        default = "wire::now",
        with = "wire::dotnet_date"
    )]
    pub last_attempted_refresh: DateTime<Utc>,
    #[serde(
        rename = "BrowserTrackerID",
        alias = "BrowserTrackerId",
        default,
        deserialize_with = "wire::text"
    )]
    pub browser_tracker_id: String,
    /// Quando o Roblox pediu "confirme que é humano" (RFC 3339), se pediu.
    #[serde(rename = "HumanCheckAt", default, skip_serializing_if = "Option::is_none")]
    pub human_check_at: Option<String>,
    /// O último resultado da conferência da conta (moderação e situação), com a
    /// hora (dono, 03/12/2026). Só para a tela; some no launch (`mark_used`).
    #[serde(rename = "LastCheck", default, skip_serializing_if = "Option::is_none")]
    pub last_check: Option<SavedCheck>,
}

/// O que a conferência leu da conta, como o backend mandou para a tela
/// (`ModerationStatus`, `AccountStanding`). Guardado como JSON: o modelo da
/// conta não depende dos tipos da API, e a build grátis nem tem a situação.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SavedCheck {
    /// Quando (RFC 3339).
    #[serde(rename = "At", default)]
    pub at: String,
    #[serde(rename = "Moderation", default, skip_serializing_if = "Option::is_none")]
    pub moderation: Option<serde_json::Value>,
    #[serde(rename = "Standing", default, skip_serializing_if = "Option::is_none")]
    pub standing: Option<serde_json::Value>,
}

/// Leitura e gravação dos campos que o formato antigo complica.
mod wire {
    use chrono::{DateTime, NaiveDateTime, Utc};
    use serde::{Deserialize, Deserializer, Serializer};
    use std::collections::HashMap;

    const DEFAULT_GROUP: &str = "Default";
    /// O que se grava: o `DateTime` do .NET sem fuso (UTC), fração só quando há.
    const WRITTEN_DATE: &str = "%Y-%m-%dT%H:%M:%S%.f";
    /// O que se lê além do RFC 3339 (com e sem fração).
    const READ_DATES: [&str; 2] = ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S"];

    pub(super) fn now() -> DateTime<Utc> {
        Utc::now()
    }

    pub(super) fn default_group() -> String {
        DEFAULT_GROUP.to_string()
    }

    pub(super) fn is_default_group(group: &str) -> bool {
        group == DEFAULT_GROUP
    }

    /// Texto que pode vir `null`: vira vazio.
    pub(super) fn text<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
        Ok(Option::<String>::deserialize(d)?.unwrap_or_default())
    }

    /// Grupo que pode vir `null`: vira o padrão.
    pub(super) fn group<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
        Ok(Option::<String>::deserialize(d)?.unwrap_or_else(default_group))
    }

    /// Mapa que pode vir `null`, com valores que podem vir `null`.
    pub(super) fn fields<'de, D: Deserializer<'de>>(
        d: D,
    ) -> Result<HashMap<String, String>, D::Error> {
        let raw = Option::<HashMap<String, Option<String>>>::deserialize(d)?.unwrap_or_default();
        Ok(raw
            .into_iter()
            .map(|(key, value)| (key, value.unwrap_or_default()))
            .collect())
    }

    /// Lê uma data do arquivo. Vazia, só espaços ou `null` = agora (arquivos do
    /// app C# têm isso); texto que não é data nenhuma derruba o arquivo inteiro.
    pub(super) fn parse_date(raw: Option<&str>) -> Result<DateTime<Utc>, String> {
        let Some(text) = raw.map(str::trim).filter(|t| !t.is_empty()) else {
            return Ok(Utc::now());
        };
        if let Ok(with_zone) = DateTime::parse_from_rfc3339(text) {
            return Ok(with_zone.with_timezone(&Utc));
        }
        READ_DATES
            .iter()
            .find_map(|format| NaiveDateTime::parse_from_str(text, format).ok())
            .map(|naive| naive.and_utc())
            .ok_or_else(|| format!("Failed to parse datetime: {text}"))
    }

    pub(super) mod dotnet_date {
        use super::*;

        pub fn serialize<S: Serializer>(value: &DateTime<Utc>, s: S) -> Result<S::Ok, S::Error> {
            s.serialize_str(&value.naive_utc().format(WRITTEN_DATE).to_string())
        }

        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<DateTime<Utc>, D::Error> {
            let raw = Option::<String>::deserialize(d)?;
            parse_date(raw.as_deref()).map_err(serde::de::Error::custom)
        }
    }
}

impl Default for Account {
    fn default() -> Self {
        let now = Utc::now();
        Self {
            valid: false,
            security_token: String::new(),
            username: String::new(),
            last_use: now,
            alias: String::new(),
            description: String::new(),
            password: String::new(),
            password_history: Vec::new(),
            group: wire::default_group(),
            user_id: 0,
            fields: HashMap::new(),
            last_attempted_refresh: now,
            browser_tracker_id: String::new(),
            human_check_at: None,
            last_check: None,
        }
    }
}
/// A conta como a **tela** a recebe (`get_accounts`): tudo menos as credenciais.
///
/// Cookie, senha e histórico de senhas não vão para o WebView (auditoria de
/// 19/11/2026, A-03): uma dependência do frontend comprometida leria os de
/// todas as contas com um `invoke`. No lugar vão só os indicadores que a tela
/// usa. O valor de verdade fica no backend, que o usa por id de conta (copiar,
/// trocar senha, validar a sessão).
///
/// Os outros campos saem **iguais** aos do `Account` (mesmos nomes, mesmo
/// formato de data), porque a tela os devolve no `update_account`. Campo novo
/// no `Account` não aparece aqui sozinho: `screen_account_tests` falha até
/// alguém decidir se ele é segredo.
#[derive(Debug, Clone, Serialize)]
pub struct ScreenAccount {
    #[serde(rename = "Valid")]
    pub valid: bool,
    #[serde(rename = "Username")]
    pub username: String,
    #[serde(rename = "LastUse", serialize_with = "wire::dotnet_date::serialize")]
    pub last_use: DateTime<Utc>,
    #[serde(rename = "Alias")]
    pub alias: String,
    #[serde(rename = "Description")]
    pub description: String,
    #[serde(rename = "Group", skip_serializing_if = "wire::is_default_group")]
    pub group: String,
    #[serde(rename = "UserID")]
    pub user_id: i64,
    #[serde(rename = "Fields")]
    pub fields: HashMap<String, String>,
    #[serde(rename = "LastAttemptedRefresh", serialize_with = "wire::dotnet_date::serialize")]
    pub last_attempted_refresh: DateTime<Utc>,
    #[serde(rename = "BrowserTrackerID")]
    pub browser_tracker_id: String,
    #[serde(rename = "HumanCheckAt", skip_serializing_if = "Option::is_none")]
    pub human_check_at: Option<String>,
    #[serde(rename = "LastCheck", skip_serializing_if = "Option::is_none")]
    pub last_check: Option<SavedCheck>,
    /// Há um cookie guardado (só espaços não conta).
    #[serde(rename = "HasCookie")]
    pub has_cookie: bool,
    /// Há uma senha guardada (só espaços não conta).
    #[serde(rename = "HasPassword")]
    pub has_password: bool,
    /// Quantas senhas anteriores a conta guarda.
    #[serde(rename = "PasswordHistoryCount")]
    pub password_history_count: usize,
}

impl From<&Account> for ScreenAccount {
    fn from(account: &Account) -> Self {
        Self {
            valid: account.valid,
            username: account.username.clone(),
            last_use: account.last_use,
            alias: account.alias.clone(),
            description: account.description.clone(),
            group: account.group.clone(),
            user_id: account.user_id,
            fields: account.fields.clone(),
            last_attempted_refresh: account.last_attempted_refresh,
            browser_tracker_id: account.browser_tracker_id.clone(),
            human_check_at: account.human_check_at.clone(),
            last_check: account.last_check.clone(),
            has_cookie: !account.security_token.trim().is_empty(),
            has_password: !account.password.trim().is_empty(),
            password_history_count: account.password_history.len(),
        }
    }
}

/// Campo livre que marca a conta principal. Fica no `Fields` da própria conta
/// (vai no mesmo arquivo, sobrevive a backup e importação).
pub const MAIN_ACCOUNT_FIELD: &str = "MainAccount";

/// Campos livres que só o backend grava (cada um pelo seu comando): a conta
/// principal (`set_main_account`) e a posição na grade
/// (`set_account_window_placement`, commands/window_layout.rs). Uma edição que
/// vem da tela traz a cópia que ela tinha, possivelmente velha: estes voltam do
/// registro guardado (`keep_backend_fields_from`).
pub const BACKEND_OWNED_FIELDS: [&str; 4] = [MAIN_ACCOUNT_FIELD, "GridSlot", "GridOutside", "GridFill"];

/// Quantas senhas antigas a conta guarda.
pub const PASSWORD_HISTORY_MAX: usize = 5;

impl Account {
    /// O único jeito de trocar a senha **guardada** de uma conta que já existe:
    /// a anterior vai para o histórico, e senha vazia nunca apaga a guardada.
    pub fn replace_password(&mut self, new_password: &str) {
        if new_password.is_empty() || new_password == self.password {
            return;
        }
        let previous = std::mem::take(&mut self.password);
        if !previous.is_empty() {
            self.password_history.retain(|p| *p != previous && p != new_password);
            self.password_history.insert(0, previous);
            self.password_history.truncate(PASSWORD_HISTORY_MAX);
        } else {
            self.password_history.retain(|p| p != new_password);
        }
        self.password = new_password.to_string();
    }

    #[cfg(test)]
    /// Guarda no histórico uma senha que **pode** ser a que vale no Roblox, sem
    /// trocar a guardada: a troca para senha aleatória a põe aqui antes de pedir
    /// ao Roblox, para uma resposta perdida (ou uma gravação que falhou depois)
    /// não a apagar. Quando o Roblox confirma, `replace_password` a promove.
    pub fn remember_possible_password(&mut self, password: &str) {
        if password.is_empty() || password == self.password {
            return;
        }
        self.password_history.retain(|p| p != password);
        self.password_history.insert(0, password.to_string());
        self.password_history.truncate(PASSWORD_HISTORY_MAX);
    }

    #[cfg(test)]
    /// Tira do histórico uma senha que o Roblox recusou com certeza (nunca
    /// valeu). Nunca mexe na guardada.
    pub fn forget_refused_password(&mut self, password: &str) {
        if password.is_empty() || password == self.password {
            return;
        }
        self.password_history.retain(|p| p != password);
    }

    /// O cookie, a senha e o histórico de senhas vêm sempre do que está
    /// guardado, nunca de uma cópia da tela (que pode estar velha ou sem o
    /// histórico): editar apelido ou grupo não pode mexer em credencial.
    pub fn keep_credentials_from(&mut self, stored: &Account) {
        self.security_token = stored.security_token.clone();
        self.password = stored.password.clone();
        self.password_history = stored.password_history.clone();
    }

    /// Esta conta (`self`, a guardada) recebendo a cópia dela que veio num
    /// arquivo importado ("Import Old Account Data", 13/11/2026). O arquivo manda
    /// em tudo menos nas credenciais, que seguem "Senha guardada nunca se perde":
    /// - a senha do arquivo entra por `replace_password`: vazia, nula ou ausente
    ///   não apaga a guardada; diferente, a guardada vai para o histórico;
    /// - as senhas antigas do arquivo só ocupam vaga **livre** do histórico, sem
    ///   empurrar as daqui para fora;
    /// - cookie vazio no arquivo não apaga a sessão guardada.
    ///
    /// Quem chama garante a identidade (mesmo `UserID`).
    pub fn merged_with_import(&self, imported: Account) -> Account {
        let mut merged = imported;
        let file_password = std::mem::take(&mut merged.password);
        let file_history = std::mem::take(&mut merged.password_history);
        let file_cookie = std::mem::take(&mut merged.security_token);
        merged.keep_credentials_from(self);
        if !file_cookie.is_empty() {
            merged.security_token = file_cookie;
        }
        merged.replace_password(&file_password);
        merged.keep_older_passwords(file_history);
        merged
    }

    /// Esta conta (`self`, a de **agora**) recebendo a cópia dela que veio de um
    /// backup restaurado (e2e da PRO, 21/11/2026). O backup manda em tudo menos
    /// nas credenciais, ao contrário do import: a senha de agora é a mais nova
    /// que o app conhece (é a que vale no Roblox), então
    /// - a senha e o histórico de agora ficam; a senha e o histórico do backup
    ///   só ocupam vaga **livre** do histórico (o backup continua no zip dele);
    /// - sem senha agora, a do backup vira a guardada (nada a perder);
    /// - o cookie de agora fica; vazio, volta o do backup.
    ///
    /// Quem chama garante a identidade (mesmo `UserID`).
    pub fn merged_with_restored(&self, restored: Account) -> Account {
        let mut merged = restored;
        let backup_password = std::mem::take(&mut merged.password);
        let backup_history = std::mem::take(&mut merged.password_history);
        let backup_cookie = std::mem::take(&mut merged.security_token);
        merged.keep_credentials_from(self);
        if merged.security_token.is_empty() {
            merged.security_token = backup_cookie;
        }
        if merged.password.is_empty() {
            merged.replace_password(&backup_password);
        }
        merged.keep_older_passwords(std::iter::once(backup_password).chain(backup_history));
        merged
    }

    /// Senhas de outra cópia desta conta (arquivo importado, duplicata no
    /// store): entram no **fim** do histórico, só nas vagas livres — nunca
    /// empurram as daqui para fora nem trocam a guardada.
    pub fn keep_older_passwords(&mut self, older: impl IntoIterator<Item = String>) {
        for old in older {
            if self.password_history.len() >= PASSWORD_HISTORY_MAX {
                break;
            }
            if old.is_empty() || old == self.password || self.password_history.contains(&old) {
                continue;
            }
            self.password_history.push(old);
        }
    }

    /// Conta nova vinda de um login: sessão válida, grupo padrão, sem senha.
    pub fn new(security_token: String, username: String, user_id: i64) -> Self {
        Self {
            valid: true,
            security_token,
            username,
            user_id,
            ..Self::default()
        }
    }

    /// Esta é a conta principal (a que o app trata como "a minha")? A marca vive
    /// num campo livre só; quem a muda é `AccountStore::set_main_account`.
    pub fn is_main(&self) -> bool {
        self.fields.get(MAIN_ACCOUNT_FIELD).is_some_and(|v| v == "1")
    }

    /// Liga ou desliga a marca de conta principal (só o store a chama, para
    /// garantir que existe no máximo uma).
    pub(crate) fn mark_main(&mut self, main: bool) {
        if main {
            self.fields.insert(MAIN_ACCOUNT_FIELD.to_string(), "1".to_string());
        } else {
            self.fields.remove(MAIN_ACCOUNT_FIELD);
        }
    }

    /// Os campos de `BACKEND_OWNED_FIELDS` como estão em `stored` (presentes ou
    /// ausentes): a cópia da tela não liga, não apaga e não muda nenhum deles.
    pub(crate) fn keep_backend_fields_from(&mut self, stored: &Account) {
        for key in BACKEND_OWNED_FIELDS {
            match stored.fields.get(key) {
                Some(value) => {
                    self.fields.insert(key.to_string(), value.clone());
                }
                None => {
                    self.fields.remove(key);
                }
            }
        }
    }

    /// Valor de um campo livre.
    pub fn get_field(&self, key: &str) -> Option<&String> {
        self.fields.get(key)
    }

    /// Grava (ou troca) um campo livre.
    #[cfg(any(test, feature = "webserver"))]
    pub fn set_field(&mut self, key: String, value: String) {
        self.fields.insert(key, value);
    }

    /// Apaga um campo livre (ausente não é erro).
    #[cfg(any(test, feature = "webserver"))]
    pub fn remove_field(&mut self, key: &str) {
        self.fields.remove(key);
    }
}

#[cfg(test)]
mod model_tests {
    use super::*;

    // ── senha guardada nunca se perde (25/10/2026) ──────────────────────────
    //
    // Duas perdas de senha reais: a troca de senha de uma conta só não gravava
    // a nova (até a v2.1.0), e o criador de contas gravava a senha de outra
    // identidade por cima da conta anterior (até a v2.3.0). Toda troca da
    // senha guardada passa por `replace_password`, que guarda a anterior.

    /// A troca para senha aleatória (27/10/2026): a nova entra no histórico
    /// antes de ir ao Roblox, sem trocar a guardada; recusada, sai; aceita,
    /// vira a guardada e não fica repetida no histórico.
    #[test]
    fn a_possible_password_waits_in_the_history_without_touching_the_saved_one() {
        let mut a = Account::new("c".into(), "ann".into(), 1);
        a.replace_password("saved");
        a.remember_possible_password("random-1");
        assert_eq!(a.password, "saved");
        assert_eq!(a.password_history, vec!["random-1".to_string()]);

        a.forget_refused_password("random-1");
        assert_eq!(a.password, "saved");
        assert!(a.password_history.is_empty());
        // Nunca apaga a guardada, nem guarda vazia ou repetida.
        a.forget_refused_password("saved");
        a.remember_possible_password("");
        a.remember_possible_password("saved");
        assert_eq!(a.password, "saved");
        assert!(a.password_history.is_empty());

        a.remember_possible_password("random-2");
        a.replace_password("random-2");
        assert_eq!(a.password, "random-2");
        assert_eq!(a.password_history, vec!["saved".to_string()]);
    }

    #[test]
    fn replacing_a_password_keeps_the_previous_one_in_the_history() {
        let mut a = Account::new("c".into(), "ann".into(), 1);
        a.replace_password("first");
        a.replace_password("second");
        a.replace_password("third");
        assert_eq!(a.password, "third");
        assert_eq!(a.password_history, vec!["second".to_string(), "first".to_string()]);
    }

    /// A tela manda a conta sem o histórico (ou com cookie velho): o que vale é
    /// o guardado.
    #[test]
    fn editing_from_the_screen_keeps_the_stored_credentials_and_history() {
        let mut stored = Account::new("stored-cookie".into(), "ann".into(), 1);
        stored.replace_password("old");
        stored.replace_password("current");
        let mut from_screen = Account::new("stale-cookie".into(), "ann".into(), 1);
        from_screen.alias = "Main".into();
        from_screen.keep_credentials_from(&stored);
        assert_eq!(from_screen.security_token, "stored-cookie");
        assert_eq!(from_screen.password, "current");
        assert_eq!(from_screen.password_history, vec!["old".to_string()]);
        assert_eq!(from_screen.alias, "Main");
    }

    /// Import de arquivo (13/11/2026): a cópia da conta que veio no arquivo
    /// manda em tudo menos nas credenciais. Vazio não apaga, a senha nova passa
    /// por `replace_password`, e as antigas do arquivo só ocupam vaga livre do
    /// histórico — nunca empurram as daqui para fora.
    #[test]
    fn an_imported_copy_never_pushes_saved_passwords_out() {
        let mut stored = Account::new("stored-cookie".into(), "ann".into(), 1);
        for p in ["h5", "h4", "h3", "h2", "h1", "current"] {
            stored.replace_password(p);
        }
        assert_eq!(stored.password_history.len(), PASSWORD_HISTORY_MAX);

        let mut empty = Account::new(String::new(), "ann".into(), 1);
        empty.alias = "from file".into();
        let merged = stored.merged_with_import(empty);
        assert_eq!(merged.password, "current");
        assert_eq!(merged.password_history, stored.password_history);
        assert_eq!(merged.security_token, "stored-cookie");
        assert_eq!(merged.alias, "from file");

        let mut same = Account::new("file-cookie".into(), "ann".into(), 1);
        same.replace_password("file-old");
        same.replace_password("current");
        let merged = stored.merged_with_import(same);
        assert_eq!(merged.password, "current");
        assert_eq!(merged.password_history, stored.password_history, "cheio: a do arquivo fica de fora");
        assert_eq!(merged.security_token, "file-cookie");
    }

    /// Restaurar backup (e2e da PRO, 21/11/2026): o backup de 28/10 voltou 13
    /// contas para a senha de outubro. A cópia do backup manda em tudo menos nas
    /// credenciais, e aqui o sentido é o **contrário** do import: a senha de
    /// agora é a que vale no Roblox (é a mais nova que o app conhece), então ela
    /// continua a guardada, e a do backup vai para o histórico. O cookie de agora
    /// também fica (o do backup é mais velho); vazio, volta o do backup.
    #[test]
    fn a_restored_copy_keeps_the_current_password_and_files_the_backups_in_the_history() {
        let mut current = Account::new("current-cookie".into(), "ann".into(), 1);
        current.replace_password("october");
        current.replace_password("november");
        let mut from_backup = Account::new("old-cookie".into(), "ann".into(), 1);
        from_backup.replace_password("september");
        from_backup.replace_password("october-typo");
        from_backup.alias = "from backup".into();

        let merged = current.merged_with_restored(from_backup);
        assert_eq!(merged.password, "november");
        assert_eq!(
            merged.password_history,
            vec!["october".to_string(), "october-typo".to_string(), "september".to_string()]
        );
        assert_eq!(merged.security_token, "current-cookie");
        assert_eq!(merged.alias, "from backup");

        // Sem senha agora: a do backup vira a guardada (nada a perder).
        let bare = Account::new(String::new(), "ann".into(), 1);
        let mut with_password = Account::new("old-cookie".into(), "ann".into(), 1);
        with_password.replace_password("from-backup");
        let merged = bare.merged_with_restored(with_password);
        assert_eq!(merged.password, "from-backup");
        assert_eq!(merged.security_token, "old-cookie");

        // Backup sem senha nunca apaga a de agora; histórico cheio não é empurrado.
        let mut full = Account::new("c".into(), "ann".into(), 1);
        for p in ["h5", "h4", "h3", "h2", "h1", "current"] {
            full.replace_password(p);
        }
        let merged = full.merged_with_restored(Account::new(String::new(), "ann".into(), 1));
        assert_eq!(merged.password, "current");
        assert_eq!(merged.password_history, full.password_history);
        let mut older = Account::new(String::new(), "ann".into(), 1);
        older.replace_password("ancient");
        let merged = full.merged_with_restored(older);
        assert_eq!(merged.password, "current");
        assert_eq!(merged.password_history, full.password_history, "cheio: a do backup fica de fora");
    }

    #[test]
    fn an_empty_password_never_erases_the_saved_one() {
        let mut a = Account::new("c".into(), "ann".into(), 1);
        a.replace_password("kept");
        a.replace_password("");
        assert_eq!(a.password, "kept");
        assert!(a.password_history.is_empty());
    }

    #[test]
    fn the_same_password_again_changes_nothing_and_the_history_has_no_repeats() {
        let mut a = Account::new("c".into(), "ann".into(), 1);
        a.replace_password("one");
        a.replace_password("one");
        assert!(a.password_history.is_empty());
        a.replace_password("two");
        a.replace_password("one");
        a.replace_password("two");
        assert_eq!(a.password, "two");
        assert_eq!(a.password_history, vec!["one".to_string()]);
    }

    #[test]
    fn the_history_keeps_only_the_latest_passwords() {
        let mut a = Account::new("c".into(), "ann".into(), 1);
        for i in 0..20 {
            a.replace_password(&format!("p{i}"));
        }
        assert_eq!(a.password_history.len(), PASSWORD_HISTORY_MAX);
        assert_eq!(a.password_history[0], "p18");
    }

    #[test]
    fn the_history_survives_a_save_and_old_files_without_it_still_load() {
        let mut a = Account::new("c".into(), "ann".into(), 1);
        a.replace_password("old");
        a.replace_password("new");
        let json = serde_json::to_string(&a).unwrap();
        let back = parse(&json);
        assert_eq!(back.password_history, vec!["old".to_string()]);
        let legacy = parse(r#"{"Username":"ann","UserID":1,"Password":"x"}"#);
        assert!(legacy.password_history.is_empty());
        assert!(!serde_json::to_string(&legacy).unwrap().contains("PasswordHistory"), "vazio não vai para o arquivo");
    }

    /// A trava pega cada forma de escrita, inclusive depois de um módulo de
    /// teste, e não lê os módulos de teste.
    #[test]
    fn the_password_guard_catches_a_planted_write() {
        let planted = concat!(
            "pub fn ok(account: &Account) -> bool { account.password == \"x\" }\n",
            "\n",
            "#[cfg(test)]\n",
            "mod some_tests {\n",
            "    fn fixture(a: &mut Account) { a.password = \"t\".into(); a.password_history.clear(); }\n",
            "    const BRACE: char = '}';\n",
            "    const TEXT: &str = \"} a.password = x;\";\n",
            "}\n",
            "\n",
            "pub fn bad_assign(a: &mut Account) { a.password = String::new(); }\n",
            "pub fn bad_compact(a: &mut Account) { a.password=\"x\".into(); }\n",
            "pub fn bad_take(a: &mut Account) -> String { std::mem::take(&mut a.password) }\n",
            "pub fn bad_swap(a: &mut Account, b: &mut String) { std::mem::swap(b, &mut a.password); }\n",
            "pub fn bad_history_push(a: &mut Account) { a.password_history.push(\"x\".into()); }\n",
            "pub fn bad_history_assign(a: &mut Account) { a.password_history = Vec::new(); }\n",
            "pub fn bad_history_index(a: &mut Account) { a.password_history[0] = String::new(); }\n",
            "pub fn bad_push_str(a: &mut Account) { a.password.push_str(\"x\"); }\n",
            "pub fn bad_whole_record(store: &AccountStore, a: Account) { let _ = store.update(a); }\n",
            "pub fn bad_chained(&self, a: Account) {\n",
            "    self.state\n",
            "        .accounts\n",
            "        .update(a);\n",
            "}\n",
            "#[cfg(test)]\n",
            "const ONLY_IN_TESTS: &str = \"a.password = x;\";\n",
            "pub fn fine(a: &Account, s: &Settings) -> usize { s.update(1); a.password_history.len() + a.password.len() }\n",
        );
        let found = password_guard::findings("planted.rs", planted);
        let expected = [
            "bad_assign",
            "bad_compact",
            "bad_take",
            "bad_swap",
            "bad_history_push",
            "bad_history_assign",
            "bad_history_index",
            "bad_push_str",
            "bad_whole_record",
            "self.state.accounts.update(a);",
        ];
        for needle in expected {
            assert!(found.iter().any(|f| f.contains(needle)), "a trava não viu `{needle}`: {found:#?}");
        }
        assert_eq!(found.len(), expected.len(), "só as linhas plantadas: {found:#?}");
        assert!(found.iter().all(|f| f.starts_with("planted.rs: ")), "{found:#?}");

        // A linha morta da lista antiga, se voltar, é pega (e não está mais na lista).
        let revived = "pub fn login(mut account: Account, password: String) { account.password = password; }\n";
        assert_eq!(password_guard::findings("chromium/commands.rs", revived).len(), 1);
    }

    /// O módulo de teste num arquivo próprio (`#[cfg(test)] mod x;`, com ou sem
    /// `#[path]`) é pulado; o resto do arquivo que o declara, não.
    #[test]
    fn the_password_guard_skips_only_test_module_files() {
        let declaring = "#[cfg(test)]\n#[path = \"__contract__/x_tests.rs\"]\nmod x_tests;\n#[cfg(test)]\nmod y_tests;\npub fn f() {}\n";
        let dir = std::path::Path::new("src").join("commands");
        let skipped = password_guard::test_module_files(&dir.join("launch.rs"), declaring);
        assert!(skipped.contains(&dir.join("__contract__").join("x_tests.rs")), "{skipped:?}");
        assert!(skipped.contains(&dir.join("launch").join("y_tests.rs")), "{skipped:?}");
        let lib = std::path::Path::new("src").join("lib.rs");
        let from_lib = password_guard::test_module_files(&lib, "#[cfg(test)]\nmod z_tests;\n");
        assert!(from_lib.contains(&std::path::Path::new("src").join("z_tests.rs")), "{from_lib:?}");
    }

    /// A leitura do código que a trava faz (só texto: não compila nada).
    mod password_guard {
        use std::collections::HashSet;
        use std::path::{Path, PathBuf};

        /// Métodos que mudam a `String` da senha ou o `Vec` do histórico.
        const MUTATORS: &[&str] = &[
            "push", "push_str", "insert", "insert_str", "retain", "retain_mut", "truncate", "clear", "extend",
            "extend_from_slice", "remove", "drain", "pop", "swap_remove", "dedup", "dedup_by", "dedup_by_key",
            "sort", "sort_by", "sort_by_key", "sort_unstable", "reverse", "splice", "append", "iter_mut", "as_mut",
            "as_mut_str", "get_mut", "first_mut", "last_mut", "replace_range", "resize", "fill", "split_off",
            "make_ascii_lowercase", "make_ascii_uppercase",
        ];

        /// Quem guarda as contas: `<recebedor>.update(conta)` grava o registro inteiro.
        const STORE_RECEIVERS: &[&str] = &["store", "accounts", "account_store"];

        /// Todos os achados do código de produção sob `root`, ordenados, como
        /// `caminho/relativo.rs: linha`.
        pub fn scan_tree(root: &Path) -> Vec<String> {
            let mut files: Vec<PathBuf> = Vec::new();
            let mut stack = vec![root.to_path_buf()];
            while let Some(dir) = stack.pop() {
                for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        stack.push(path);
                    } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                        files.push(path);
                    }
                }
            }
            let texts: Vec<(PathBuf, String)> = files
                .into_iter()
                .map(|path| {
                    let text = std::fs::read_to_string(&path).unwrap().replace("\r\n", "\n");
                    (path, text)
                })
                .collect();
            // Arquivos que são módulos de teste inteiros (`#[cfg(test)] mod x;`).
            let test_only: HashSet<PathBuf> =
                texts.iter().flat_map(|(path, text)| test_module_files(path, text)).collect();
            let mut found = Vec::new();
            for (path, text) in &texts {
                if test_only.contains(path) {
                    continue;
                }
                let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                found.extend(findings(&rel, text));
            }
            found.sort();
            found
        }

        /// Os arquivos que `file` declara como módulo de teste em arquivo
        /// próprio: `#[path = "..."]` relativo à pasta do arquivo, ou o caminho
        /// padrão do Rust (`pasta/nome.rs` em `lib.rs`/`main.rs`/`mod.rs`,
        /// `pasta/<arquivo>/nome.rs` nos outros).
        pub fn test_module_files(file: &Path, text: &str) -> Vec<PathBuf> {
            let dir = file.parent().unwrap_or_else(|| Path::new(""));
            let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let base = if matches!(name, "lib.rs" | "main.rs" | "mod.rs") {
                dir.to_path_buf()
            } else {
                dir.join(file.file_stem().unwrap_or_default())
            };
            let mut out = Vec::new();
            for (path_attr, module) in strip_test_items(text).1 {
                match (path_attr, module) {
                    (Some(path), _) => out.push(join_relative(dir, &path)),
                    (None, Some(module)) => {
                        out.push(base.join(format!("{module}.rs")));
                        out.push(base.join(&module).join("mod.rs"));
                    }
                    (None, None) => {}
                }
            }
            out
        }

        fn join_relative(dir: &Path, relative: &str) -> PathBuf {
            let mut out = dir.to_path_buf();
            for part in relative.split(['/', '\\']) {
                match part {
                    "" | "." => {}
                    ".." => {
                        out.pop();
                    }
                    part => out.push(part),
                }
            }
            out
        }

        /// As linhas de produção de `text` que escrevem senha, histórico ou o
        /// registro inteiro da conta. Linhas que continuam uma chamada em
        /// cadeia (começam com `.`) são juntadas à anterior.
        pub fn findings(rel: &str, text: &str) -> Vec<String> {
            let (production, _) = strip_test_items(&text.replace("\r\n", "\n"));
            let mut logical: Vec<String> = Vec::new();
            for line in production.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with("//") {
                    continue;
                }
                if trimmed.starts_with('.') {
                    if let Some(last) = logical.last_mut() {
                        last.push_str(trimmed);
                        continue;
                    }
                }
                logical.push(trimmed.to_string());
            }
            logical
                .into_iter()
                .filter(|line| writes_a_password(line))
                .map(|line| format!("{rel}: {line}"))
                .collect()
        }

        fn is_ident(c: char) -> bool {
            c.is_alphanumeric() || c == '_'
        }

        fn writes_a_password(line: &str) -> bool {
            for (at, _) in line.match_indices(".password") {
                let after = &line[at + ".password".len()..];
                let after = after.strip_prefix("_history").unwrap_or(after);
                if after.starts_with(is_ident) {
                    continue; // outro campo (`.password_foo`)
                }
                let rest = after.trim_start();
                if (rest.starts_with('=') && !rest.starts_with("==")) || rest.starts_with("+=") {
                    return true;
                }
                if rest.starts_with('[') {
                    if let Some(close) = rest.find(']') {
                        let tail = rest[close + 1..].trim_start();
                        if tail.starts_with('=') && !tail.starts_with("==") {
                            return true;
                        }
                    }
                }
                if let Some(call) = rest.strip_prefix('.') {
                    let method: String = call.chars().take_while(|c| is_ident(*c)).collect();
                    if MUTATORS.contains(&method.as_str()) {
                        return true;
                    }
                }
                // `&mut conta.password` (mem::take/replace/swap, ou qualquer
                // empréstimo mutável do campo).
                let before = &line[..at];
                if let Some(borrow) = before.rfind("&mut ") {
                    let owner = &before[borrow + "&mut ".len()..];
                    if !owner.is_empty() && owner.chars().all(|c| is_ident(c) || c == '.') {
                        return true;
                    }
                }
            }
            STORE_RECEIVERS.iter().any(|receiver| {
                let call = format!("{receiver}.update(");
                line.match_indices(&call)
                    .any(|(at, _)| line[..at].chars().last().is_none_or(|c| !is_ident(c)))
            })
        }

        /// O texto sem os itens marcados com `#[cfg(test)]` (módulos de teste e
        /// ajudantes) — em qualquer ponto do arquivo, não só no fim — e as
        /// declarações `mod x;` de teste que ele achou (`#[path]`, nome).
        fn strip_test_items(text: &str) -> (String, Vec<(Option<String>, Option<String>)>) {
            const MARK: &str = "#[cfg(test)]";
            let mut out = String::with_capacity(text.len());
            let mut decls = Vec::new();
            let mut rest = text;
            loop {
                let Some(at) = rest
                    .match_indices(MARK)
                    .map(|(at, _)| at)
                    .find(|at| rest[..*at].rsplit('\n').next().unwrap_or("").trim().is_empty())
                else {
                    out.push_str(rest);
                    break;
                };
                out.push_str(&rest[..at]);
                let mut after = &rest[at + MARK.len()..];
                let mut path_attr = None;
                loop {
                    let trimmed = after.trim_start();
                    if !trimmed.starts_with("#[") {
                        after = trimmed;
                        break;
                    }
                    let end = attribute_len(trimmed);
                    let attribute = &trimmed[..end];
                    if let Some(path) = attribute
                        .strip_prefix("#[path = \"")
                        .and_then(|p| p.strip_suffix("\"]"))
                    {
                        path_attr = Some(path.to_string());
                    }
                    after = &trimmed[end..];
                }
                let end = item_len(after);
                let item = &after[..end];
                let module = item
                    .trim()
                    .strip_suffix(';')
                    .and_then(|decl| decl.trim().strip_prefix("pub ").or(Some(decl.trim())))
                    .and_then(|decl| decl.strip_prefix("mod "))
                    .map(|name| name.trim().to_string());
                if path_attr.is_some() || module.is_some() {
                    decls.push((path_attr, module));
                }
                out.push('\n');
                rest = &after[end..];
            }
            (out, decls)
        }

        /// Tamanho de `#[...]` (colchetes balanceados).
        fn attribute_len(text: &str) -> usize {
            let mut depth = 0usize;
            for (i, c) in text.char_indices() {
                match c {
                    '[' => depth += 1,
                    ']' => {
                        depth -= 1;
                        if depth == 0 {
                            return i + 1;
                        }
                    }
                    _ => {}
                }
            }
            text.len()
        }

        /// Tamanho do item que começa em `text`: até o `;` de uma declaração ou
        /// até fechar o primeiro bloco `{ ... }`. Pula comentários, strings
        /// (inclusive cruas) e literais de caractere, que podem ter chaves.
        fn item_len(text: &str) -> usize {
            let chars: Vec<(usize, char)> = text.char_indices().collect();
            let mut depth = 0usize;
            let mut i = 0usize;
            while i < chars.len() {
                let (at, c) = chars[i];
                let next = chars.get(i + 1).map(|(_, c)| *c);
                match c {
                    '/' if next == Some('/') => {
                        while i < chars.len() && chars[i].1 != '\n' {
                            i += 1;
                        }
                        continue;
                    }
                    '/' if next == Some('*') => {
                        i += 2;
                        while i + 1 < chars.len() && !(chars[i].1 == '*' && chars[i + 1].1 == '/') {
                            i += 1;
                        }
                        i += 2;
                        continue;
                    }
                    'r' if (next == Some('"') || next == Some('#'))
                        && (i == 0 || !is_ident(chars[i - 1].1) || chars[i - 1].1 == 'b') =>
                    {
                        let mut j = i + 1;
                        let mut hashes = 0usize;
                        while j < chars.len() && chars[j].1 == '#' {
                            hashes += 1;
                            j += 1;
                        }
                        if j < chars.len() && chars[j].1 == '"' {
                            j += 1;
                            'raw: while j < chars.len() {
                                if chars[j].1 == '"' {
                                    let closes = (1..=hashes).all(|k| chars.get(j + k).map(|(_, c)| *c) == Some('#'));
                                    if closes {
                                        j += 1 + hashes;
                                        break 'raw;
                                    }
                                }
                                j += 1;
                            }
                            i = j;
                            continue;
                        }
                    }
                    '"' => {
                        i += 1;
                        while i < chars.len() && chars[i].1 != '"' {
                            if chars[i].1 == '\\' {
                                i += 1;
                            }
                            i += 1;
                        }
                        i += 1;
                        continue;
                    }
                    '\'' => {
                        // Literal de caractere ('x', '\n', '\''); senão é lifetime.
                        if next == Some('\\') {
                            let mut j = i + 2;
                            while j < chars.len() && chars[j].1 != '\'' {
                                j += 1;
                            }
                            i = j + 1;
                            continue;
                        }
                        if chars.get(i + 2).map(|(_, c)| *c) == Some('\'') {
                            i += 3;
                            continue;
                        }
                    }
                    ';' if depth == 0 => return at + 1,
                    '{' => depth += 1,
                    '}' => {
                        depth = depth.saturating_sub(1);
                        if depth == 0 {
                            return at + 1;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            text.len()
        }
    }

    fn parse(json: &str) -> Account {
        serde_json::from_str::<Account>(json).expect("account should deserialize")
    }

    #[test]
    fn null_string_fields_become_empty_strings() {
        let account = parse(
            r#"{
                "SecurityToken": null,
                "Username": null,
                "Alias": null,
                "Description": null,
                "Password": null,
                "BrowserTrackerID": null,
                "UserID": 7
            }"#,
        );
        assert_eq!(account.security_token, "");
        assert_eq!(account.username, "");
        assert_eq!(account.alias, "");
        assert_eq!(account.description, "");
        assert_eq!(account.password, "");
        assert_eq!(account.browser_tracker_id, "");
        assert_eq!(account.user_id, 7);
    }

    #[test]
    fn missing_string_fields_become_empty_strings() {
        let account = parse(r#"{"UserID": 1}"#);
        assert_eq!(account.username, "");
        assert_eq!(account.security_token, "");
        assert!(!account.valid);
        assert!(account.fields.is_empty());
    }

    #[test]
    fn browser_tracker_id_accepts_the_legacy_camel_case_alias() {
        let account = parse(r#"{"BrowserTrackerId": "123456789012"}"#);
        assert_eq!(account.browser_tracker_id, "123456789012");
    }

    #[test]
    fn missing_or_null_group_falls_back_to_default() {
        assert_eq!(parse(r#"{"UserID": 1}"#).group, "Default");
        assert_eq!(parse(r#"{"Group": null}"#).group, "Default");
        assert_eq!(parse(r#"{"Group": "moderadas"}"#).group, "moderadas");
    }

    #[test]
    fn the_default_group_is_not_serialized() {
        let default_account = Account::default();
        assert_eq!(default_account.group, "Default");
        let json = serde_json::to_value(&default_account).expect("serialize");
        assert!(json.get("Group").is_none());

        let mut grouped = Account::default();
        grouped.group = "moderadas".to_string();
        let json = serde_json::to_value(&grouped).expect("serialize");
        assert_eq!(json.get("Group").and_then(|v| v.as_str()), Some("moderadas"));
    }

    #[test]
    fn legacy_csharp_datetimes_are_parsed() {
        let account = parse(
            r#"{"LastUse": "2020-01-02T03:04:05.1234567", "LastAttemptedRefresh": "2021-06-07T08:09:10"}"#,
        );
        assert_eq!(account.last_use.format("%Y-%m-%dT%H:%M:%S").to_string(), "2020-01-02T03:04:05");
        assert_eq!(
            account.last_attempted_refresh.format("%Y-%m-%dT%H:%M:%S").to_string(),
            "2021-06-07T08:09:10"
        );
    }

    #[test]
    fn rfc3339_datetimes_are_parsed_and_converted_to_utc() {
        let account = parse(r#"{"LastUse": "2020-01-02T05:04:05+02:00"}"#);
        assert_eq!(
            account.last_use.format("%Y-%m-%dT%H:%M:%S").to_string(),
            "2020-01-02T03:04:05"
        );
    }

    #[test]
    fn null_or_blank_datetimes_fall_back_to_now_instead_of_failing() {
        let before = Utc::now();
        let account = parse(r#"{"LastUse": null, "LastAttemptedRefresh": "   "}"#);
        let after = Utc::now();
        assert!(account.last_use >= before && account.last_use <= after);
        assert!(account.last_attempted_refresh >= before && account.last_attempted_refresh <= after);
    }

    #[test]
    fn an_unparseable_datetime_is_an_error() {
        assert!(serde_json::from_str::<Account>(r#"{"LastUse": "not-a-date"}"#).is_err());
    }

    #[test]
    fn datetimes_serialize_in_the_csharp_format() {
        let account = parse(r#"{"LastUse": "2020-01-02T03:04:05"}"#);
        let json = serde_json::to_value(&account).expect("serialize");
        assert_eq!(
            json.get("LastUse").and_then(|v| v.as_str()),
            Some("2020-01-02T03:04:05")
        );
    }

    #[test]
    fn fields_or_default_handles_a_null_map() {
        let account = parse(r#"{"Fields": null}"#);
        assert!(account.fields.is_empty());
    }

    #[test]
    fn fields_or_default_turns_null_values_into_empty_strings() {
        let account = parse(r#"{"Fields": {"Window_Width": null, "Note": "hi"}}"#);
        assert_eq!(account.fields.get("Window_Width").map(String::as_str), Some(""));
        assert_eq!(account.fields.get("Note").map(String::as_str), Some("hi"));
    }

    #[test]
    fn field_helpers_set_get_and_remove() {
        let mut account = Account::new("token".into(), "user".into(), 42);
        assert!(account.valid);
        assert_eq!(account.user_id, 42);
        assert_eq!(account.get_field("Note"), None);

        account.set_field("Note".into(), "hello".into());
        assert_eq!(account.get_field("Note").map(String::as_str), Some("hello"));

        account.set_field("Note".into(), "bye".into());
        assert_eq!(account.get_field("Note").map(String::as_str), Some("bye"));

        account.remove_field("Note");
        assert_eq!(account.get_field("Note"), None);
    }
}

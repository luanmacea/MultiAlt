// Gravação das contas que nunca falha calada (RAM+ item B, 05/12/2026).
//
// O `save_locked` (store.rs) já gravava num temporário e trocava o arquivo de
// uma vez. O que faltava, e mora aqui:
// 1. **Reler antes de trocar:** o temporário é lido de volta, aberto com a chave
//    da sessão (sem argon2: o `SessionKey` já tem a chave derivada) e comparado
//    byte a byte com o JSON que acabou de ser montado. Não bateu: o temporário
//    sai, o `AccountData.json` de antes fica, e a gravação conta como falha.
// 2. **Faixa vermelha:** toda falha de disco (escrita, troca, releitura) vira
//    `AccountSaveFailure` num slot próprio, com canal e evento próprios — não o
//    do `.key`, que tem regra de gravidade e é limpo a cada gravação cifrada.
//    Some na próxima gravação boa.
// 3. **Vigia:** vários métodos mudam a lista em memória **antes** de gravar
//    (`relogin` com a senha que funcionou, `replace_token_if`, `mark_used`...).
//    Se a gravação deles falha, a memória fica à frente do disco — e é aí que
//    uma senha nova se perderia ao fechar. O vigia tenta de novo, com espera
//    crescente, até gravar; e ao fechar o app grava o que estiver pendente.
// 4. **Cópias em rodízio:** antes de trocar o arquivo, o `AccountData.json` que
//    está no disco (o último bom) vira `AccountData.json.1`, o `.1` vira `.2`...
//    até `.5`. No máximo uma vez a cada 10 minutos (e na primeira gravação de
//    cada abertura). Ficam cifradas como o original; arquivo em texto puro
//    nunca é copiado.
//
// Recusas de política **não** são falha de disco e não acendem a faixa: arquivo
// que não abriu (`load_failed`), gravação trancada até reiniciar (restauração de
// backup) e cofre trancado. Essas já têm a tela delas, e tentar de novo não
// adianta nada.

/// Por que a última gravação do `AccountData.json` falhou. A frase que a pessoa
/// lê vem do **código**, pelo catálogo de i18n.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSaveFailure {
    /// `diskFull` | `noPermission` | `fileBusy` | `verifyFailed` | `writeFailed`.
    pub code: String,
    pub path: String,
    /// Detalhe do sistema, para reportar. Nunca tem cookie nem senha: só o texto
    /// do erro de disco ou a frase fixa da releitura.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Estado das gravações: a falha que a faixa mostra e quando o vigia tenta de novo.
#[derive(Default)]
struct SaveHealth {
    failure: Option<AccountSaveFailure>,
    /// Tentativas desde a primeira falha (a primeira gravação conta como 1).
    attempts: u32,
    last_attempt: Option<std::time::Instant>,
}

/// Erro de uma etapa de disco do `save_locked`: o código para a faixa e a
/// mensagem que volta para quem chamou.
struct SaveStepError {
    code: &'static str,
    message: String,
}

/// Como uma gravação falhou: recusa de política (nada foi tentado no disco) ou
/// falha de disco (faixa vermelha, vigia).
enum SaveError {
    Refused(String),
    Disk(String),
}

impl SaveError {
    fn into_message(self) -> String {
        match self {
            SaveError::Refused(message) | SaveError::Disk(message) => message,
        }
    }
}


/// Quantas cópias do `AccountData.json` ficam ao lado dele.
pub const ROTATED_ACCOUNT_COPIES: u32 = 5;
/// De quanto em quanto tempo, no máximo, o rodízio anda.
const ROTATION_INTERVAL: std::time::Duration = std::time::Duration::from_secs(10 * 60);
/// A primeira nova tentativa do vigia; dobra a cada tentativa, até o teto.
const RETRY_FIRST: std::time::Duration = std::time::Duration::from_secs(10);
const RETRY_MAX: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// `AccountData.json` → `AccountData.json.<n>`.
pub fn rotated_copy_path(vault: &std::path::Path, n: u32) -> PathBuf {
    vault.with_extension(format!("json.{n}"))
}

/// Espera antes da próxima tentativa, depois de `attempts` tentativas.
fn retry_delay(attempts: u32) -> std::time::Duration {
    let doublings = attempts.saturating_sub(1).min(16);
    RETRY_FIRST.saturating_mul(1u32 << doublings).min(RETRY_MAX)
}

/// Código da faixa para um erro de disco. Os números são os do Windows
/// (`ERROR_DISK_FULL`, `ERROR_HANDLE_DISK_FULL`, `ERROR_WRITE_PROTECT`,
/// `ERROR_SHARING_VIOLATION`, `ERROR_LOCK_VIOLATION`).
fn save_failure_code(err: &std::io::Error) -> &'static str {
    use std::io::ErrorKind;
    match err.raw_os_error() {
        Some(112) | Some(39) => return "diskFull",
        Some(19) => return "noPermission",
        Some(32) | Some(33) => return "fileBusy",
        _ => {}
    }
    match err.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => "diskFull",
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => "noPermission",
        ErrorKind::ResourceBusy => "fileBusy",
        _ => "writeFailed",
    }
}

/// O arquivo está preso por outro programa agora (`ERROR_SHARING_VIOLATION`,
/// `ERROR_LOCK_VIOLATION`)? Quase sempre é o antivírus olhando o arquivo que
/// acabou de ser escrito, e passa em milissegundos.
fn is_busy_io(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(32) | Some(33))
}

/// Na troca do arquivo, o `MoveFileExW` devolve também `ERROR_ACCESS_DENIED` (5)
/// quando o destino está aberto por outro programa. Só ali o 5 espera: nas outras
/// etapas ele é pasta somente leitura de verdade, e esperar só atrasaria cada
/// gravação (o `mark_used` de cada launch inclusive) segurando o lock das contas.
fn is_busy_replace(err: &std::io::Error) -> bool {
    is_busy_io(err) || err.raw_os_error() == Some(5)
}

/// Roda `op` e, se o arquivo estiver preso, tenta de novo algumas vezes com
/// espera curta (~0,8 s no total). Medido no check do repositório aberto: com o
/// disco ocupado, a troca do arquivo logo depois da releitura batia no antivírus
/// e a gravação falhava à toa.
fn with_busy_retry<T>(op: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    retry_while(is_busy_io, op)
}

fn retry_while<T>(
    busy: fn(&std::io::Error) -> bool,
    mut op: impl FnMut() -> std::io::Result<T>,
) -> std::io::Result<T> {
    let mut wait = std::time::Duration::from_millis(25);
    for _ in 0..5 {
        match op() {
            Err(e) if busy(&e) => {
                std::thread::sleep(wait);
                wait *= 2;
            }
            other => return other,
        }
    }
    op()
}

impl SessionKey {
    /// Abre um arquivo que **esta sessão** acabou de cifrar, sem argon2: o salt
    /// tem que ser o da sessão, e a chave já está derivada. Qualquer outra coisa
    /// (outro salt, cabeçalho antigo, bytes trocados) é erro — é releitura do que
    /// acabamos de gravar, não leitura de arquivo qualquer.
    fn open_own(&self, data: &[u8]) -> Result<Vec<u8>, String> {
        let body = data
            .strip_prefix(crypto::RAM_HEADER)
            .ok_or_else(|| "the header is not there".to_string())?;
        let salt_len = std::mem::size_of::<crypto::Salt>();
        let nonce_len = std::mem::size_of::<crypto::Nonce>();
        if body.len() < salt_len + nonce_len {
            return Err("the file is too short".to_string());
        }
        let (salt, rest) = body.split_at(salt_len);
        if salt != self.salt.as_slice() {
            return Err("the salt is not this session's".to_string());
        }
        let (nonce, boxed) = rest.split_at(nonce_len);
        let nonce: crypto::Nonce = nonce
            .try_into()
            .map_err(|_| "the nonce is damaged".to_string())?;
        crypto::open(boxed, &nonce, &self.key).map_err(|_| "it does not decrypt".to_string())
    }
}

/// Os bytes relidos do disco são exatamente o que foi montado? Cifrado: abre com
/// a sessão; texto puro (o caminho degradado): compara direto. E o resultado tem
/// que ser uma lista de contas que o próximo boot consiga ler.
///
/// A mensagem de erro nunca leva conteúdo do arquivo.
fn verify_written_vault(
    on_disk: &[u8],
    expected_json: &str,
    session: Option<&SessionKey>,
) -> Result<(), String> {
    let plain = match session {
        Some(session) => session
            .open_own(on_disk)
            .map_err(|why| format!("The saved account file did not read back: {why}"))?,
        None => on_disk.to_vec(),
    };
    if plain != expected_json.as_bytes() {
        return Err("The saved account file did not read back the same".to_string());
    }
    AccountStore::parse_accounts_json(&plain)
        .map(|_| ())
        .map_err(|_| "The saved account file did not read back as an account list".to_string())
}

/// Anda o rodízio: `.5` sai, `.4` → `.5` ... `.1` → `.2`, e o `vault` de agora
/// vira `.1`. A cópia é feita **primeiro** num temporário (e só depois as outras
/// andam): se ela falhar, nada se mexe.
fn rotate_vault_copies(vault: &std::path::Path, keep: u32) -> std::io::Result<()> {
    let temp = vault.with_extension("json.copy.tmp");
    let bytes = fs::read(vault)?;
    // Igual à mais nova: andar só empurraria uma cópia diferente para fora (com a
    // troca do arquivo falhando, as cinco acabavam iguais).
    if fs::read(rotated_copy_path(vault, 1)).is_ok_and(|newest| newest == bytes) {
        return Ok(());
    }
    if let Err(e) = crate::data::versions::write_all_synced(&temp, &bytes) {
        let _ = fs::remove_file(&temp);
        return Err(e);
    }
    // Sem apagar o `.keep` antes: o `rename` do `.keep-1` o substitui. Uma falha
    // no meio deixa no máximo duas cópias iguais, nunca uma a menos (auditoria).
    let result = (|| {
        for n in (1..keep).rev() {
            let from = rotated_copy_path(vault, n);
            if from.exists() {
                fs::rename(&from, rotated_copy_path(vault, n + 1))?;
            }
        }
        crate::data::versions::atomic_replace_io(&temp, &rotated_copy_path(vault, 1))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

impl AccountStore {
    fn save_health_slot(&self) -> std::sync::MutexGuard<'_, SaveHealth> {
        self.save_health
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A falha que a faixa vermelha mostra. `None` = a última gravação deu certo.
    pub fn account_save_failure(&self) -> Option<AccountSaveFailure> {
        self.save_health_slot().failure.clone()
    }

    /// Há mudança em memória que pode não estar no disco (uma gravação falhou e
    /// nenhuma deu certo depois)?
    pub fn has_unsaved_changes(&self) -> bool {
        self.save_health_slot().failure.is_some()
    }

    /// Canal com cada mudança da falha (`Some` = falhou, `None` = voltou a gravar),
    /// na ordem. Mesmo desenho do `watch_key_warning`.
    pub fn watch_save_failure(&self) -> std::sync::mpsc::Receiver<Option<AccountSaveFailure>> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.save_failure_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(tx);
        rx
    }

    /// Chamado com o slot travado: a ordem do canal é a ordem do slot.
    fn publish_save_failure(&self, failure: Option<&AccountSaveFailure>) {
        let mut watchers = self
            .save_failure_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        watchers.retain(|tx| tx.send(failure.cloned()).is_ok());
    }

    fn note_save_ok(&self) {
        let mut health = self.save_health_slot();
        health.attempts = 0;
        health.last_attempt = None;
        if health.failure.take().is_some() {
            eprintln!("The account file was saved again after a failed save");
            self.publish_save_failure(None);
        }
    }

    fn note_save_failed(&self, step: &SaveStepError) {
        let failure = AccountSaveFailure {
            code: step.code.to_string(),
            path: self.file_path.display().to_string(),
            detail: Some(step.message.clone()),
        };
        let mut health = self.save_health_slot();
        if health.failure.is_none() {
            // Primeira falha da sequência: o vigia conta daqui.
            health.attempts = 1;
            health.last_attempt = Some(std::time::Instant::now());
        }
        if health.failure.as_ref() != Some(&failure) {
            eprintln!("Account file not saved ({}): {}", failure.code, step.message);
            health.failure = Some(failure);
            self.publish_save_failure(health.failure.as_ref());
        }
    }

    /// Grava `body` no temporário, relê e confere, anda o rodízio e só então
    /// troca o `AccountData.json`. Qualquer erro tira o temporário e deixa o
    /// arquivo de antes no lugar. `Ok(synced)` como o `write_all_synced`.
    fn write_vault_verified(&self, body: &[u8], json: &str) -> Result<bool, SaveStepError> {
        let temp = self.file_path.with_extension("json.tmp");
        let fail = |code: &'static str, message: String| {
            let _ = fs::remove_file(&temp);
            SaveStepError { code, message }
        };

        let synced = with_busy_retry(|| crate::data::versions::write_all_synced(&temp, body))
            .map_err(|e| fail(save_failure_code(&e), format!("Failed to write account file: {e}")))?;
        let on_disk = with_busy_retry(|| fs::read(&temp))
            .map_err(|e| fail(save_failure_code(&e), format!("Failed to read back account file: {e}")))?;
        {
            let session = self
                .session
                .lock()
                .map_err(|_| fail("verifyFailed", "The session lock was poisoned".to_string()))?;
            verify_written_vault(&on_disk, json, session.as_ref())
                .map_err(|message| fail("verifyFailed", message))?;
        }

        self.rotate_copies_if_due(std::time::Instant::now());

        retry_while(is_busy_replace, || crate::data::versions::atomic_replace_io(&temp, &self.file_path)).map_err(|e| {
            let message = if cfg!(windows) {
                format!("Failed to replace account file: MoveFileExW failed: {e}")
            } else {
                format!("Failed to replace account file: {e}")
            };
            fail(save_failure_code(&e), message)
        })?;
        Ok(synced)
    }

    /// Copia o `AccountData.json` de agora para o rodízio, se já passou o
    /// intervalo. Só arquivo **cifrado**: no boot da migração o arquivo em disco
    /// ainda é o texto puro de antes, e no caminho degradado copiar multiplicaria
    /// cookies legíveis. Falha aqui não impede a gravação: é rede extra.
    fn rotate_copies_if_due(&self, now: std::time::Instant) {
        let mut last = self
            .last_rotation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if last.is_some_and(|at| now.saturating_duration_since(at) < ROTATION_INTERVAL) {
            return;
        }
        if !matches!(self.is_encrypted(), Ok(true)) {
            return;
        }
        match rotate_vault_copies(&self.file_path, ROTATED_ACCOUNT_COPIES) {
            Ok(()) => *last = Some(now),
            Err(e) => eprintln!("Could not keep a copy of the account file: {e}"),
        }
    }

    /// O vigia: com uma falha pendente e passada a espera, grava a lista de
    /// novo. `None` = nada a fazer agora. Passa por `save()`, que toma o lock
    /// das contas: não se intercala com `set_password` nem com outra gravação.
    pub fn retry_save_if_due(&self, now: std::time::Instant) -> Option<Result<(), String>> {
        {
            let mut health = self.save_health_slot();
            health.failure.as_ref()?;
            let due = health
                .last_attempt
                .is_none_or(|at| now.saturating_duration_since(at) >= retry_delay(health.attempts));
            if !due {
                return None;
            }
            health.attempts = health.attempts.saturating_add(1);
            health.last_attempt = Some(now);
        }
        Some(self.save())
    }

    /// Grava `next` e põe na memória (`current`, o guard da lista).
    ///
    /// **B01 §5 desde 05/12/2026** (ordem do dono: nenhuma perda de dado de
    /// novo): se a gravação falha **no disco**, `next` entra na memória mesmo
    /// assim, como mudança **pendente** — a faixa acende, o vigia e o fechamento
    /// do app gravam a lista inteira depois, e quem chamou recebe o erro. Antes a
    /// mudança era descartada, e uma senha confirmada pelo Roblox se perdia.
    /// Uma edição que chega com outra pendente parte da memória (que já tem a
    /// pendente), então a gravação seguinte leva as duas, cada uma na sua conta.
    ///
    /// O disco continua só recebendo arquivo conferido (releitura antes da troca).
    /// Recusa de política (arquivo que não abriu, gravação trancada depois de
    /// restaurar backup, cofre trancado) **não** muda a memória: ali ela é velha
    /// ou não pode ir para o disco. Remover conta também fica pendente (a faixa
    /// não pode sumir com a conta voltando ao arquivo); o lote do Undo fica.
    fn commit_locked(&self, current: &mut Vec<Account>, next: Vec<Account>) -> Result<(), String> {
        match self.save_locked_outcome(&next) {
            Ok(()) => {
                *current = next;
                Ok(())
            }
            Err(SaveError::Disk(message)) => {
                *current = next;
                Err(message)
            }
            Err(SaveError::Refused(message)) => Err(message),
        }
    }

    /// Apaga as cópias `AccountData.json.1`..`.5`. Chamado quando a proteção do
    /// cofre muda e já está no disco: as cópias ainda abrem com a senha (ou a
    /// chave) **de antes**, com os cookies dentro — e quem troca a senha porque
    /// ela vazou não pode deixá-la valendo nelas (achado da auditoria, 05/12/2026;
    /// é o mesmo motivo de o `json.rekey.bak` ter saído). O próximo rodízio
    /// recomeça já com a proteção nova.
    fn forget_rotated_copies(&self) {
        for n in 1..=ROTATED_ACCOUNT_COPIES {
            match fs::remove_file(rotated_copy_path(&self.file_path, n)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    eprintln!("Could not delete an old copy of the account file: {e}");
                }
                _ => {}
            }
        }
        *self
            .last_rotation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }

    /// "Retry" da faixa: tenta já, sem esperar o vigia.
    pub fn retry_save_now(&self) -> Result<(), String> {
        self.save()
    }

    /// Ao fechar o app: grava o que estiver pendente. Sem falha pendente não
    /// grava nada (toda mudança já foi para o disco na hora).
    pub fn flush_unsaved_on_exit(&self) -> Option<Result<(), String>> {
        if !self.has_unsaved_changes() {
            return None;
        }
        Some(self.save())
    }
}

#[cfg(test)]
mod save_safety_tests {
    use super::*;

    struct Dir(PathBuf);

    impl Dir {
        fn new(tag: &str) -> Self {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let clock = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos());
            let dir = std::env::temp_dir().join(format!("ram-save-{tag}-{clock}-{n}"));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn vault(&self) -> PathBuf {
            self.0.join("AccountData.json")
        }

        fn temp(&self) -> PathBuf {
            self.vault().with_extension("json.tmp")
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn opened(dir: &Dir) -> AccountStore {
        crypto::init();
        let store = AccountStore::new(dir.vault());
        store.load().unwrap();
        store
    }

    fn saved_password(path: &std::path::Path, user_id: i64) -> String {
        let reopened = AccountStore::new(path.to_path_buf());
        reopened.load().unwrap();
        reopened.account_by_id(user_id).unwrap().unwrap().password
    }

    /// Uma pasta no lugar do temporário faz a escrita falhar (como disco cheio
    /// ou antivírus segurando o arquivo).
    fn break_writes(dir: &Dir) {
        fs::create_dir(dir.temp()).unwrap();
    }

    fn fix_writes(dir: &Dir) {
        fs::remove_dir(dir.temp()).unwrap();
    }

    #[test]
    fn a_failed_write_raises_the_failure_and_the_next_good_save_clears_it() {
        let dir = Dir::new("banner");
        let store = opened(&dir);
        let changes = store.watch_save_failure();
        store.add(Account::new("c".into(), "u".into(), 1)).unwrap();
        assert!(store.account_save_failure().is_none());

        break_writes(&dir);
        let err = store.add(Account::new("c".into(), "u2".into(), 2)).unwrap_err();
        assert!(err.starts_with("Failed to write account file"), "{err}");
        let failure = store.account_save_failure().expect("the banner has something to say");
        assert_eq!(failure.path, dir.vault().display().to_string());
        assert!(
            ["noPermission", "writeFailed", "fileBusy"].contains(&failure.code.as_str()),
            "{failure:?}"
        );
        assert!(store.has_unsaved_changes());

        fix_writes(&dir);
        store.add(Account::new("c".into(), "u2".into(), 2)).unwrap();
        assert!(store.account_save_failure().is_none());
        assert!(!store.has_unsaved_changes());

        let seen: Vec<_> = changes.try_iter().collect();
        assert_eq!(seen.len(), 2, "one event when it broke, one when it was fixed: {seen:?}");
        assert!(seen[0].is_some() && seen[1].is_none());
    }

    #[test]
    fn a_failure_never_carries_a_cookie_or_a_password() {
        let dir = Dir::new("secret");
        let store = opened(&dir);
        let mut account = Account::new("_|WARNING:-SECRET-COOKIE".into(), "u".into(), 1);
        account.replace_password("Secret-Password-1");
        store.add(account).unwrap();
        break_writes(&dir);
        let err = store.relogin(1, "_|WARNING:-NEW-SECRET-COOKIE", Some("Secret-Password-2")).unwrap_err();
        let failure = store.account_save_failure().unwrap();
        let text = format!("{err} {failure:?} {}", serde_json::to_string(&failure).unwrap());
        for secret in ["SECRET-COOKIE", "Secret-Password"] {
            assert!(!text.contains(secret), "{text}");
        }
    }

    /// Regra 6 de "Senha guardada nunca se perde": o `relogin` põe a senha que
    /// funcionou na memória antes de gravar. Com a gravação falhando, ela só
    /// existia em memória e sumia ao fechar o app. O vigia grava quando o disco
    /// volta.
    #[test]
    fn the_watchdog_saves_a_password_that_only_reached_memory() {
        let dir = Dir::new("watchdog");
        let store = opened(&dir);
        let mut account = Account::new("cookie-1".into(), "u".into(), 7);
        account.replace_password("old-password");
        store.add(account).unwrap();

        break_writes(&dir);
        assert!(store.relogin(7, "cookie-2", Some("new-password")).is_err());
        // Logo depois da falha: reabrir o cofre abaixo roda argon2 e, com a máquina
        // ocupada, passava dos 10 s da primeira espera.
        let now = std::time::Instant::now();
        assert_eq!(saved_password(&dir.vault(), 7), "old-password", "the disk is behind");

        assert!(store.retry_save_if_due(now).is_none(), "waits ~10 s before trying again");
        let failed = store.retry_save_if_due(now + std::time::Duration::from_secs(11));
        assert!(matches!(failed, Some(Err(_))), "still broken: {failed:?}");
        assert!(store.has_unsaved_changes());
        assert!(
            store.retry_save_if_due(now + std::time::Duration::from_secs(25)).is_none(),
            "the second wait is longer (backoff)"
        );

        fix_writes(&dir);
        let saved = store.retry_save_if_due(now + std::time::Duration::from_secs(40));
        assert!(matches!(saved, Some(Ok(()))), "{saved:?}");
        assert!(!store.has_unsaved_changes());
        assert_eq!(saved_password(&dir.vault(), 7), "new-password");
        assert!(store.retry_save_if_due(now + std::time::Duration::from_secs(600)).is_none());
    }

    fn stored(path: &std::path::Path, user_id: i64) -> Account {
        let reopened = AccountStore::new(path.to_path_buf());
        reopened.load().unwrap();
        reopened.account_by_id(user_id).unwrap().unwrap()
    }

    /// B01 §5 mudou (05/12/2026, ordem do dono: nenhuma perda de dado de novo):
    /// a troca de senha confirmada pelo Roblox (`persist_password_update` →
    /// `update_with`) que bate num disco falhando **fica em memória** até uma
    /// gravação confirmar. Antes ela era descartada e a senha nova se perdia.
    #[test]
    fn a_password_change_that_failed_to_save_reaches_the_disk_on_the_retry() {
        let dir = Dir::new("pending-password");
        let store = opened(&dir);
        let mut account = Account::new("cookie-1".into(), "u".into(), 9);
        account.replace_password("old-password");
        store.add(account).unwrap();

        break_writes(&dir);
        let err = store.update_with(9, |a| a.replace_password("new-password")).unwrap_err();
        assert!(err.starts_with("Failed to write account file"), "the caller still gets the error: {err}");
        assert!(store.account_save_failure().is_some(), "and the banner shows it");
        assert_eq!(store.account_by_id(9).unwrap().unwrap().password, "new-password", "kept in memory");
        assert_eq!(stored(&dir.vault(), 9).password, "old-password", "nothing unconfirmed on disk");

        fix_writes(&dir);
        let later = std::time::Instant::now() + RETRY_MAX;
        assert!(matches!(store.retry_save_if_due(later), Some(Ok(()))));
        let on_disk = stored(&dir.vault(), 9);
        assert_eq!(on_disk.password, "new-password");
        assert_eq!(on_disk.password_history, vec!["old-password".to_string()]);
    }

    /// Uma edição que chega com outra pendente: as duas chegam ao disco na
    /// próxima gravação boa, cada uma na sua conta, e a senha mais nova vence
    /// (a de antes vai para o histórico, nunca o contrário).
    #[test]
    fn edits_made_while_one_is_pending_all_reach_the_disk_on_their_own_accounts() {
        let dir = Dir::new("pending-many");
        let store = opened(&dir);
        for (id, pw) in [(1, "a-old"), (2, "b-old")] {
            let mut account = Account::new(format!("cookie-{id}"), format!("u{id}"), id);
            account.replace_password(pw);
            store.add(account).unwrap();
        }

        break_writes(&dir);
        assert!(store.update_with(1, |a| a.replace_password("a-new")).is_err());
        assert!(store.update_with(2, |a| a.alias = "second".into()).is_err());
        assert!(store.update_with(1, |a| a.replace_password("a-newest")).is_err());
        assert!(store.add(Account::new("cookie-3".into(), "u3".into(), 3)).is_err());

        fix_writes(&dir);
        store.update_with(2, |a| a.description = "saved now".into()).expect("the next good save");
        assert!(store.account_save_failure().is_none());

        let a = stored(&dir.vault(), 1);
        assert_eq!(a.password, "a-newest");
        assert_eq!(a.password_history, vec!["a-new".to_string(), "a-old".to_string()]);
        let b = stored(&dir.vault(), 2);
        assert_eq!((b.password.as_str(), b.alias.as_str(), b.description.as_str()), ("b-old", "second", "saved now"));
        assert!(b.password_history.is_empty(), "nothing of account 1 leaked into account 2");
        assert_eq!(stored(&dir.vault(), 3).username, "u3");
    }

    /// Recusa de política continua não mexendo na memória: depois de restaurar
    /// um backup a memória é velha, e nada dela pode ficar "pendente".
    #[test]
    fn a_refused_save_still_changes_nothing_in_memory() {
        let dir = Dir::new("pending-refused");
        let store = opened(&dir);
        let mut account = Account::new("c".into(), "u".into(), 4);
        account.replace_password("old-password");
        store.add(account).unwrap();
        store.lock_writes_until_restart("a backup was restored");
        assert!(store.update_with(4, |a| a.replace_password("new-password")).is_err());
        assert_eq!(store.account_by_id(4).unwrap().unwrap().password, "old-password");
        assert!(!store.has_unsaved_changes());
    }

    /// Remover com o disco falhando fica pendente como as outras mudanças: a
    /// faixa não pode sumir com a conta voltando ao arquivo. O lote fica
    /// guardado, então o "Undo" continua possível.
    #[test]
    fn a_removal_that_failed_to_save_reaches_the_disk_on_the_retry() {
        let dir = Dir::new("pending-remove");
        let store = opened(&dir);
        store.add(Account::new("c".into(), "u5".into(), 5)).unwrap();
        store.add(Account::new("c".into(), "u6".into(), 6)).unwrap();
        break_writes(&dir);
        assert!(store.remove_many(&[5]).is_err());
        assert!(store.remove(6).is_err());
        assert!(store.get_all().unwrap().is_empty(), "pending in memory");
        fix_writes(&dir);
        assert!(matches!(store.retry_save_if_due(std::time::Instant::now() + RETRY_MAX), Some(Ok(()))));
        let reopened = AccountStore::new(dir.vault());
        reopened.load().unwrap();
        assert!(reopened.get_all().unwrap().is_empty());
    }

    /// Trocar a senha do cofre de A para B: as cópias em rodízio ainda abriam com
    /// A, com os cookies dentro (auditoria, 05/12/2026). Elas saem quando a troca
    /// chega ao disco — de primeira ou pela nova tentativa.
    #[test]
    fn changing_the_vault_protection_deletes_the_copies_made_under_the_old_one() {
        let dir = Dir::new("copies-rekey");
        let store = opened(&dir);
        store.add(Account::new("c".into(), "u".into(), 1)).unwrap();
        store.set_password(Some("password-A-long")).unwrap();
        *store.last_rotation.lock().unwrap() = None;
        store.add(Account::new("c".into(), "u2".into(), 2)).unwrap();
        assert!(rotated_copy_path(&dir.vault(), 1).exists(), "a copy under A");

        store.set_password(Some("password-B-long")).unwrap();
        for n in 1..=ROTATED_ACCOUNT_COPIES {
            assert!(!rotated_copy_path(&dir.vault(), n).exists(), "copy {n} still opens with A");
        }

        // Troca que falhou no disco não apaga nada: o disco continua sob B.
        *store.last_rotation.lock().unwrap() = None;
        store.add(Account::new("c".into(), "u3".into(), 3)).unwrap();
        assert!(rotated_copy_path(&dir.vault(), 1).exists());
        break_writes(&dir);
        assert!(store.set_password(None).is_err());
        fix_writes(&dir);
        assert!(rotated_copy_path(&dir.vault(), 1).exists(), "the disk is still under B");
        // Tirar a senha de verdade apaga as cópias feitas com B.
        store.set_password(None).unwrap();
        for n in 1..=ROTATED_ACCOUNT_COPIES {
            assert!(!rotated_copy_path(&dir.vault(), n).exists(), "copy {n} still opens with B");
        }
        let reopened = AccountStore::new(dir.vault());
        reopened.load().expect("now under the device key");
        assert_eq!(reopened.get_all().unwrap().len(), 3);
    }

    #[test]
    fn a_copy_equal_to_the_newest_is_not_made_again() {
        let dir = Dir::new("rotate-same");
        let vault = dir.vault();
        fs::write(&vault, [1u8]).unwrap();
        rotate_vault_copies(&vault, ROTATED_ACCOUNT_COPIES).unwrap();
        rotate_vault_copies(&vault, ROTATED_ACCOUNT_COPIES).unwrap();
        assert!(!rotated_copy_path(&vault, 2).exists());
    }

    /// A desinstalação lista as cópias à mão: tem que bater com o número delas.
    #[test]
    fn uninstall_lists_every_rotated_copy() {
        for n in 1..=ROTATED_ACCOUNT_COPIES {
            let name = format!("AccountData.json.{n}");
            assert!(crate::uninstall::ACCOUNT_FILES.contains(&name.as_str()), "{name}");
        }
        let extra = format!("AccountData.json.{}", ROTATED_ACCOUNT_COPIES + 1);
        assert!(!crate::uninstall::ACCOUNT_FILES.contains(&extra.as_str()));
        assert!(crate::uninstall::ACCOUNT_FILES.contains(&"AccountData.json.copy.tmp"));
    }

    /// Pôr senha no cofre com o disco falhando **não** fica pendente (auditoria
    /// de 05/12/2026): a tela diz que falhou e o INI continua sem senha, então
    /// uma gravação de fundo que cifrasse pela senha e tirasse o `.key` trancava a
    /// pessoa fora com uma senha que ela acha que nunca pôs.
    #[test]
    fn a_vault_password_that_failed_on_disk_never_takes_effect_later() {
        let dir = Dir::new("revert-vault-password");
        let store = opened(&dir);
        store.add(Account::new("c".into(), "u".into(), 6)).unwrap();
        let key = dir.vault().with_extension("key");
        assert!(key.exists());

        break_writes(&dir);
        assert!(store.set_password(Some("a long password")).is_err());
        assert!(!store.has_user_password().unwrap(), "the session went back to the device key");
        fix_writes(&dir);

        // Uma gravação de fundo que dá certo depois...
        store.mark_used(6).unwrap();
        assert!(key.exists(), "the device key stays");
        // ...e o boot seguinte abre sem senha.
        let reopened = AccountStore::new(dir.vault());
        reopened.load().expect("the next boot opens without a password");
        assert!(!reopened.has_user_password().unwrap());
        assert_eq!(reopened.get_all().unwrap()[0].user_id, 6);
    }

    /// O espelho: tirar a senha com o disco falhando também volta atrás — a
    /// senha continua valendo e o `.key` que a tentativa criou sai.
    #[test]
    fn removing_the_vault_password_that_failed_on_disk_never_takes_effect_later() {
        let dir = Dir::new("revert-device-key");
        let store = opened(&dir);
        store.add(Account::new("c".into(), "u".into(), 7)).unwrap();
        store.set_password(Some("a long password")).unwrap();
        let key = dir.vault().with_extension("key");
        assert!(!key.exists());

        break_writes(&dir);
        assert!(store.set_password(None).is_err());
        assert!(store.has_user_password().unwrap(), "the session went back to the password");
        assert!(!key.exists(), "the key this attempt created is gone");
        fix_writes(&dir);

        store.mark_used(7).unwrap();
        let reopened = AccountStore::new(dir.vault());
        assert!(reopened.load().is_err(), "the next boot still asks for the password");
        reopened.load_with_password("a long password").unwrap();
        assert_eq!(reopened.get_all().unwrap()[0].user_id, 7);
    }

    #[test]
    fn the_retry_wait_doubles_up_to_five_minutes() {
        let secs: Vec<u64> = (1..=8).map(|n| retry_delay(n).as_secs()).collect();
        assert_eq!(secs, vec![10, 20, 40, 80, 160, 300, 300, 300]);
        assert_eq!(retry_delay(u32::MAX).as_secs(), 300);
    }

    #[test]
    fn closing_the_app_saves_what_is_pending_and_writes_nothing_otherwise() {
        let dir = Dir::new("flush");
        let store = opened(&dir);
        let mut account = Account::new("cookie-1".into(), "u".into(), 8);
        account.replace_password("old-password");
        store.add(account).unwrap();
        let before = fs::read(dir.vault()).unwrap();
        assert!(store.flush_unsaved_on_exit().is_none());
        assert_eq!(fs::read(dir.vault()).unwrap(), before, "nothing pending, nothing written");

        break_writes(&dir);
        assert!(store.relogin(8, "cookie-2", Some("new-password")).is_err());
        fix_writes(&dir);
        assert!(matches!(store.flush_unsaved_on_exit(), Some(Ok(()))));
        assert_eq!(saved_password(&dir.vault(), 8), "new-password");
    }

    /// Recusa de política não é falha de disco: depois de restaurar um backup a
    /// gravação fica trancada até reiniciar, e a faixa "tentando de novo" seria
    /// alarme falso (e tentar de novo não adianta).
    #[test]
    fn a_policy_refusal_does_not_raise_the_failure() {
        let dir = Dir::new("refusal");
        let store = opened(&dir);
        store.add(Account::new("c".into(), "u".into(), 1)).unwrap();
        store.lock_writes_until_restart("a backup was restored");
        assert!(store.add(Account::new("c".into(), "u2".into(), 2)).is_err());
        assert!(store.account_save_failure().is_none());
        assert!(store.retry_save_if_due(std::time::Instant::now() + RETRY_MAX).is_none());

        let broken_dir = Dir::new("refusal-broken");
        fs::write(broken_dir.vault(), b"\x01 not json").unwrap();
        let broken = AccountStore::new(broken_dir.vault());
        assert!(broken.load().is_err());
        assert!(broken.save().is_err());
        assert!(broken.account_save_failure().is_none());
    }

    #[test]
    fn the_read_back_catches_a_file_that_does_not_match() {
        crypto::init();
        let session = SessionKey::derive("a long password").unwrap();
        let json = r#"[{"UserID":1}]"#;
        let mut sealed = session.encrypt(json).unwrap();
        verify_written_vault(&sealed, json, Some(&session)).expect("what was written reads back");

        let last = sealed.len() - 1;
        sealed[last] ^= 0x01;
        assert!(verify_written_vault(&sealed, json, Some(&session)).is_err(), "one flipped byte");
        assert!(verify_written_vault(&sealed[..10], json, Some(&session)).is_err(), "truncated");

        let other = SessionKey::derive("a long password").unwrap();
        let sealed = other.encrypt(json).unwrap();
        assert!(
            verify_written_vault(&sealed, json, Some(&session)).is_err(),
            "written under another salt"
        );

        // Caminho degradado (texto puro): compara os bytes.
        verify_written_vault(json.as_bytes(), json, None).unwrap();
        assert!(verify_written_vault(br#"[{"UserID":2}]"#, json, None).is_err());
        assert!(verify_written_vault(b"[", "[", None).is_err(), "must be a readable list");
    }

    #[test]
    fn rotation_keeps_the_last_five_copies_newest_first() {
        let dir = Dir::new("rotate");
        let vault = dir.vault();
        for n in 1..=7u8 {
            fs::write(&vault, [n]).unwrap();
            rotate_vault_copies(&vault, ROTATED_ACCOUNT_COPIES).unwrap();
        }
        let copies: Vec<Vec<u8>> = (1..=5).map(|n| fs::read(rotated_copy_path(&vault, n)).unwrap()).collect();
        assert_eq!(copies, vec![vec![7], vec![6], vec![5], vec![4], vec![3]]);
        assert!(!rotated_copy_path(&vault, 6).exists());
        assert!(!vault.with_extension("json.copy.tmp").exists());
        assert_eq!(fs::read(&vault).unwrap(), vec![7], "the original is untouched");
    }

    #[test]
    fn saves_rotate_at_most_once_per_interval_and_a_copy_restores() {
        let dir = Dir::new("rotate-store");
        let store = opened(&dir);
        store.add(Account::new("c".into(), "first".into(), 1)).unwrap();
        let first_copy = rotated_copy_path(&dir.vault(), 1);
        assert!(!first_copy.exists(), "a new install has no file to copy yet");
        store.add(Account::new("c".into(), "second".into(), 2)).unwrap();
        assert!(first_copy.exists(), "the first save over an existing file keeps a copy");
        store.add(Account::new("c".into(), "second-b".into(), 22)).unwrap();
        assert!(!rotated_copy_path(&dir.vault(), 2).exists(), "not again within 10 minutes");
        store.remove(22).unwrap();

        // Dez minutos depois.
        *store.last_rotation.lock().unwrap() = Some(std::time::Instant::now() - ROTATION_INTERVAL);
        let state_before_third = fs::read(dir.vault()).unwrap();
        store.add(Account::new("c".into(), "third".into(), 3)).unwrap();
        assert!(rotated_copy_path(&dir.vault(), 2).exists());
        let newest = fs::read(&first_copy).unwrap();
        assert_eq!(newest, state_before_third, ".1 is the file from before the save");
        assert!(crypto::is_encrypted(&newest), "copies stay encrypted");

        // Restaurar à mão: a cópia no lugar do AccountData.json abre com a mesma chave.
        drop(store);
        fs::copy(&first_copy, dir.vault()).unwrap();
        let restored = AccountStore::new(dir.vault());
        restored.load().unwrap();
        let names: Vec<String> = restored.get_all().unwrap().into_iter().map(|a| a.username).collect();
        assert_eq!(names, vec!["first", "second"]);
    }

    #[test]
    fn a_plain_file_is_never_copied() {
        let dir = Dir::new("rotate-plain");
        fs::write(dir.vault(), br#"[{"UserID":1,"Username":"legacy","SecurityToken":"c"}]"#).unwrap();
        let store = opened(&dir);
        assert!(crypto::is_encrypted(&fs::read(dir.vault()).unwrap()), "migrated");
        assert!(!rotated_copy_path(&dir.vault(), 1).exists(), "the plain file from before is not copied");
        store.add(Account::new("c".into(), "u".into(), 2)).unwrap();
        assert!(rotated_copy_path(&dir.vault(), 1).exists(), "the encrypted one is");
    }

    /// O antivírus segurando o arquivo por um instante não vira falha: a troca
    /// espera e tenta de novo.
    #[cfg(windows)]
    #[test]
    fn a_file_held_for_a_moment_does_not_fail_the_save() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = Dir::new("busy");
        let store = opened(&dir);
        store.add(Account::new("c".into(), "u".into(), 1)).unwrap();
        // Sem compartilhamento nenhum: a troca do arquivo dá ERROR_SHARING_VIOLATION.
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(dir.vault()).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(120));
            drop(held);
        });
        store.add(Account::new("c".into(), "u2".into(), 2)).expect("waits for the file and saves");
        release.join().unwrap();
        assert!(store.account_save_failure().is_none());
        let reopened = AccountStore::new(dir.vault());
        reopened.load().unwrap();
        assert_eq!(reopened.get_all().unwrap().len(), 2);
    }

    #[test]
    fn disk_errors_map_to_plain_codes() {
        use std::io::{Error, ErrorKind};
        assert_eq!(save_failure_code(&Error::from_raw_os_error(112)), "diskFull");
        assert_eq!(save_failure_code(&Error::from(ErrorKind::StorageFull)), "diskFull");
        assert_eq!(save_failure_code(&Error::from(ErrorKind::PermissionDenied)), "noPermission");
        assert_eq!(save_failure_code(&Error::from(ErrorKind::ReadOnlyFilesystem)), "noPermission");
        assert_eq!(save_failure_code(&Error::from_raw_os_error(32)), "fileBusy");
        assert_eq!(save_failure_code(&Error::other("x")), "writeFailed");
    }
}

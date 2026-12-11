/// Resultado de conferência mais novo que isto é o da consulta do próprio launch: o `mark_used` o mantém.
const LAUNCH_CHECK_FRESH: chrono::Duration = chrono::Duration::minutes(10);

/// Material de criptografia derivado uma única vez por unlock.
///
/// Por quê: `crypto::encrypt` sorteia um salt novo e chama `derive_key`
/// (argon2i, `OPSLIMIT_MODERATE`/`MEMLIMIT_MODERATE` ≈ 256 MiB) **a cada**
/// chamada. Como `save()` segura o lock de contas e os comandos Tauri síncronos
/// rodam na thread principal, mover N contas de grupo congelava a interface N
/// vezes. Agora o argon2 roda uma vez, no unlock.
///
/// Formato e segurança: o arquivo continua sendo
/// `RAM_HEADER | salt(16) | nonce(24) | ciphertext`, byte a byte igual ao que
/// `crypto::encrypt` produzia, e `crypto::decrypt` segue lendo normalmente. A
/// única diferença é que o salt passa a ser sorteado uma vez por unlock em vez
/// de uma vez por gravação. Isso não enfraquece nada: o salt existe para impedir
/// pré-computação de dicionário entre alvos diferentes (e ele continua aleatório
/// e rotacionado a cada unlock/mudança de senha); o valor que jamais pode se
/// repetir sob a mesma chave é o **nonce**, e esse continua sendo sorteado a
/// cada gravação. Reaproveitar a chave sem duplicar a montagem aqui exigiria um
/// `encrypt_with_key` em `data/crypto.rs`; enquanto aquele arquivo não puder ser
/// tocado, a montagem fica neste módulo.
/// Problema com o `AccountData.key` que a UI precisa mostrar.
///
/// **Estruturado de propósito.** A frase que o usuário lê tem que passar por
/// `t()` e pelo `i18n:extract` (Global Constraint 8), então o backend manda o
/// *código* e o *caminho*, e o catálogo tem a frase de cada código. Uma string em
/// inglês montada aqui nunca seria traduzida.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultKeyWarning {
    /// `writeFailed` | `writeFailedTransient` | `weakWrapper`.
    pub code: String,
    pub path: String,
    /// Detalhe técnico do SO, para o usuário poder reportar. Nunca tem segredo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl VaultKeyWarning {
    fn write_failed(path: &std::path::Path, detail: &str, transient: bool) -> Self {
        Self {
            code: if transient {
                "writeFailedTransient".to_string()
            } else {
                "writeFailed".to_string()
            },
            path: path.display().to_string(),
            detail: Some(detail.to_string()),
        }
    }

    fn weak_wrapper(path: &std::path::Path) -> Self {
        Self {
            code: "weakWrapper".to_string(),
            path: path.display().to_string(),
            detail: None,
        }
    }

    /// A migração para o formato cifrado falhou **fora** do arquivo de chave (a
    /// cópia de segurança ou a regravação do vault). O arquivo continua em texto
    /// puro, com o cookie de todas as contas legível, e antes disto **nada**
    /// aparecia: o `load()` devolvia `Err`, o `lib.rs` fazia `eprintln!`, o
    /// `needs_password()` era `false` e a tela dizia "Device Key". O app subia
    /// normal mentindo sobre o estado do arquivo.
    fn migration_failed(path: &std::path::Path, detail: &str) -> Self {
        Self {
            code: "migrationFailed".to_string(),
            path: path.display().to_string(),
            detail: Some(detail.to_string()),
        }
    }

    /// Gravou, mas sem confirmação do `fsync`.
    fn sync_unconfirmed(path: &std::path::Path) -> Self {
        Self {
            code: "syncUnconfirmed".to_string(),
            path: path.display().to_string(),
            detail: None,
        }
    }

    /// Peso do aviso. O slot é único, então sem isto um aviso brando **rebaixava**
    /// um grave por chegar depois — `writeFailed` ("faça backup agora") virava
    /// `syncUnconfirmed` ("pode perder a última alteração") no mesmo `save_locked`,
    /// e os dois co-ocorrem justamente no mesmo tipo de volume. Sub-avisar é o que
    /// custa contas.
    ///
    /// Cada aviso grave tem um caminho de limpeza pelo **escopo** dele
    /// (`clear_key_warning_for`), então nunca-rebaixar não deixa nada preso.
    fn severity(&self) -> u8 {
        match self.code.as_str() {
            "writeFailed" | "migrationFailed" => 2,
            _ => 1,
        }
    }
}

/// De onde veio o segredo que cifra o vault nesta sessão.
///
/// Importa porque as duas fontes têm regras diferentes: a senha do usuário é
/// pedida na tela de senha e o `.key` não existe; a chave do aparelho abre o
/// vault sozinha e vive naquele arquivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VaultSecret {
    /// Senha digitada pelo usuário (Pass Lock).
    UserPassword,
    /// Chave mestra do arquivo `.key` ao lado do vault.
    DeviceKey,
}

struct SessionKey {
    /// SHA-512 da senha. Barato, e ainda necessário para decriptar arquivos
    /// gravados com outros salts (o próprio arquivo lido no unlock, por ex.).
    password_hash: Vec<u8>,
    salt: crypto::Salt,
    key: crypto::Key,
    secret: VaultSecret,
    /// A chave mestra de 32 bytes, só quando o segredo é a chave do aparelho.
    ///
    /// Guardar isto é o que permite **recriar o `.key`** se ele desaparecer com o
    /// app rodando; com só o hash derivado, nada no processo poderia reconstruir o
    /// arquivo. Nunca sai daqui: não há `Debug`, não é serializado e nenhuma
    /// mensagem de erro a inclui.
    master: Option<Vec<u8>>,
}

impl SessionKey {
    /// Espera a senha já normalizada (com trim) pelo chamador, do mesmo jeito
    /// que `crypto::hash_password`.
    fn derive(password: &str) -> Result<Self, String> {
        Self::from_hash(
            crypto::hash_password(password),
            VaultSecret::UserPassword,
            None,
        )
    }

    /// A sessão da chave do aparelho, que carrega a chave mestra junto.
    fn from_master_key(master: Vec<u8>) -> Result<Self, String> {
        let hash = crate::data::vault_key::master_password_hash(&master);
        Self::from_hash(hash, VaultSecret::DeviceKey, Some(master))
    }

    /// Mesma montagem, mas a partir de um hash já pronto — é assim que a chave
    /// mestra do aparelho entra, já que ela não é uma senha digitada.
    fn from_hash(
        password_hash: Vec<u8>,
        secret: VaultSecret,
        master: Option<Vec<u8>>,
    ) -> Result<Self, String> {
        let salt = crypto::gen_salt();
        let key = crypto::derive_key(&password_hash, &salt)
            .map_err(|e| format!("Failed to derive key: {}", e))?;
        Ok(Self {
            password_hash,
            salt,
            key,
            secret,
            master,
        })
    }

    fn encrypt(&self, content: &str) -> Result<Vec<u8>, String> {
        if content.is_empty() {
            return Err("Failed to encrypt: Invalid encrypted data".to_string());
        }

        let nonce = crypto::gen_nonce();
        let ciphertext = crypto::seal(content.as_bytes(), &nonce, &self.key);

        let mut output =
            Vec::with_capacity(crypto::RAM_HEADER.len() + 16 + 24 + ciphertext.len());
        output.extend_from_slice(crypto::RAM_HEADER);
        output.extend_from_slice(&self.salt);
        output.extend_from_slice(&nonce);
        output.extend_from_slice(&ciphertext);
        Ok(output)
    }
}

/// O cofre das contas: a lista em memória e o `AccountData.json` que a guarda.
///
/// Regras que valem para todo método (spec do B01, §5):
/// - nada é gravado por cima de um arquivo que não abriu (`load_failed`);
/// - toda mudança da lista grava primeiro e só troca a memória se gravou;
/// - a gravação acontece segurando o lock da lista até a troca do arquivo;
/// - ordem dos locks: `accounts` → `session`, `accounts` → `write_block`,
///   `accounts` → `last_removed`.
pub struct AccountStore {
    accounts: Mutex<Vec<Account>>,
    /// O segredo que cifra o arquivo nesta execução (nenhum = texto puro ou
    /// cofre ainda trancado).
    session: Mutex<Option<SessionKey>>,
    file_path: PathBuf,
    /// O arquivo existe e não pôde ser lido: toda gravação é recusada.
    load_failed: std::sync::atomic::AtomicBool,
    /// Motivo de a gravação estar trancada até reiniciar (restauração de backup).
    write_block: Mutex<Option<String>>,
    /// O aviso do `.key`/cofre que a faixa mostra (um por vez).
    key_warning: Mutex<Option<VaultKeyWarning>>,
    key_warning_watchers: Mutex<Vec<std::sync::mpsc::Sender<Option<VaultKeyWarning>>>>,
    /// O último lote removido (id, posições e contas), para o "Undo".
    last_removed: Mutex<Option<(u64, Vec<(usize, Account)>)>>,
    removed_batch_seq: std::sync::atomic::AtomicU64,
    /// A última gravação falhou? (faixa vermelha e vigia, `save_safety.rs`).
    /// Ordem dos locks: `accounts` → `save_health`.
    save_health: Mutex<SaveHealth>,
    save_failure_watchers: Mutex<Vec<std::sync::mpsc::Sender<Option<AccountSaveFailure>>>>,
    /// Quando o rodízio das cópias `AccountData.json.<n>` andou pela última vez.
    last_rotation: Mutex<Option<std::time::Instant>>,
}

/// O resumo de "Import Old Account Data" que a tela mostra.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct OldAccountImportSummary {
    /// Registros lidos do arquivo.
    pub total: usize,
    pub added: usize,
    pub replaced: usize,
    /// Sem `UserID` válido, ou repetidos dentro do arquivo.
    pub skipped: usize,
}

/// Código (não frase) que a tela procura para pedir a senha de um arquivo
/// cifrado que nenhum segredo deste app abre.
pub const IMPORT_PASSWORD_REQUIRED: &str = "IMPORT_PASSWORD_REQUIRED";

/// Quem quer saber dos grupos depois de cada gravação das contas (o acesso
/// pelo celular tira as regras de grupos que sumiram; auditoria N2). Uma
/// função só, registrada no `setup`.
static ON_GROUPS_SAVED: std::sync::OnceLock<fn(&std::collections::BTreeSet<String>)> = std::sync::OnceLock::new();

pub fn on_groups_saved(hook: fn(&std::collections::BTreeSet<String>)) {
    let _ = ON_GROUPS_SAVED.set(hook);
}

fn notify_groups_saved(accounts: &[Account]) {
    // Lista vazia não poda nada (auditoria G2): é o que a memória mostra antes
    // de o cofre abrir, e podar com ela apagava todas as regras de grupo.
    if accounts.is_empty() {
        return;
    }
    if let Some(hook) = ON_GROUPS_SAVED.get() {
        let groups: std::collections::BTreeSet<String> = accounts.iter().map(|a| a.group.clone()).collect();
        hook(&groups);
    }
}

impl AccountStore {
    /// Um cofre sobre `file_path`, ainda sem ler nada (ver [`Self::load`]).
    pub fn new(file_path: PathBuf) -> Self {
        Self {
            accounts: Mutex::new(Vec::new()),
            session: Mutex::new(None),
            file_path,
            load_failed: std::sync::atomic::AtomicBool::new(false),
            write_block: Mutex::new(None),
            key_warning: Mutex::new(None),
            key_warning_watchers: Mutex::new(Vec::new()),
            last_removed: Mutex::new(None),
            removed_batch_seq: std::sync::atomic::AtomicU64::new(0),
            save_health: Mutex::new(SaveHealth::default()),
            save_failure_watchers: Mutex::new(Vec::new()),
            last_rotation: Mutex::new(None),
        }
    }

    /// A lista, travada. Toda mudança passa por aqui e grava antes de soltar.
    fn lock_accounts(&self) -> Result<std::sync::MutexGuard<'_, Vec<Account>>, String> {
        self.accounts
            .lock()
            .map_err(|_| "The account list lock was poisoned".to_string())
    }

    fn mark_load_failed(&self) {
        self.load_failed
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    /// Lê o arquivo do cofre. Ausente = `None` (instalação nova).
    fn read_vault_file(&self) -> Result<Option<Vec<u8>>, String> {
        match fs::read(&self.file_path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Failed to read account file: {e}")),
        }
    }
    /// Onde fica a chave mestra deste vault. Segue o **arquivo**, não um caminho
    /// fixo, então o modo portátil leva os dois juntos.
    fn vault_key_path(&self) -> PathBuf {
        crate::data::vault_key::key_file_path_for(&self.file_path)
    }

    /// Extensão da cópia em texto puro (`AccountData.json` → `AccountData.json.bak`).
    const PLAIN_BACKUP_EXTENSION: &'static str = "json.bak";

    /// Cópia do vault em `AccountData.json.bak`, **antes** da migração.
    ///
    /// Erro aqui **aborta** a migração: sem rede de segurança não se troca o
    /// formato do arquivo que guarda as contas do usuário. Esta é a única cópia em
    /// **texto puro** que o app faz, ou seja, a única que abre sem chave nenhuma —
    /// e por isso a única que vale como rede. `set_password` não faz cópia (ver lá
    /// o porquê), então não existe mais um sufixo para escolher.
    fn backup_vault_file(&self) -> Result<(), String> {
        if !self.file_path.exists() {
            return Ok(());
        }
        let backup = self.file_path.with_extension(Self::PLAIN_BACKUP_EXTENSION);
        fs::copy(&self.file_path, &backup).map_err(|e| {
            format!(
                "Failed to back up the account file to {}: {}",
                backup.display(),
                e
            )
        })?;
        Ok(())
    }

    /// A pasta de dados (onde ficam `AccountData.json` e `.key`) e a de
    /// backups, para as mensagens de bloqueio darem o caminho à mão.
    fn data_and_backups_dirs(&self) -> (std::path::PathBuf, std::path::PathBuf) {
        let data_dir = self
            .file_path
            .parent()
            .map(std::path::Path::to_path_buf)
            .unwrap_or_default();
        let backups_dir = data_dir.join(crate::BACKUPS_DIR_NAME);
        (data_dir, backups_dir)
    }

    /// Mensagem para o caso em que o vault existe, está cifrado e **nada** abre.
    ///
    /// A presença do `.key` separa os dois motivos, e eles pedem respostas
    /// diferentes do usuário: sem `.key` é vault de senha (digite a senha); com
    /// `.key` que não abre, a chave deste aparelho se perdeu (Windows
    /// reinstalado, perfil novo, arquivo trocado por antivírus) e o caminho é a
    /// cópia em `.json.bak` ou um backup do app.
    fn locked_vault_message(&self) -> String {
        let key_path = self.vault_key_path();
        if !key_path.exists() {
            return "Password required for encrypted file".to_string();
        }

        // O dono lê isto na **tela de senha**, que só tem senha e Continue:
        // Settings não abre com as contas trancadas, e mandar "restaurar pelo
        // Settings" era mandar abrir uma tela que não abre. O caminho real é à
        // mão, e a ordem importa: com o app aberto nada é relido, e pôr os
        // arquivos do backup por cima sem tirar os de agora do lugar perde o
        // vault que talvez ainda abra no aparelho que o criou.
        let (data_dir, backups_dir) = self.data_and_backups_dirs();

        // Só citar o `.json.bak` quando ele **existe**: numa instalação que nasceu
        // cifrada esse arquivo nunca existiu, e mandar restaurá-lo é mandar a
        // pessoa caçar um arquivo inexistente exatamente no momento de pânico.
        let plain_backup = self.file_path.with_extension("json.bak");
        let put_back = if plain_backup.exists() {
            format!(
                "Put back either the copy at {} renamed to AccountData.json (plain text from before \
                 encryption: accounts added since then are not in it), or AccountData.json and \
                 AccountData.key from a backup zip in {}",
                plain_backup.display(),
                backups_dir.display()
            )
        } else {
            format!(
                "Put back AccountData.json and AccountData.key from a backup zip in {}",
                backups_dir.display()
            )
        };

        format!(
            "The account vault is encrypted with this device's key and that key could not be recovered ({}). \
             Nothing was deleted or overwritten. Settings does not open while the accounts are locked, so \
             restore by hand, in this order: 1. Close the app. 2. Move AccountData.json and AccountData.key \
             out of {} and keep them. 3. {}. 4. Open the app again. A backup only opens on the PC and Windows \
             user that made it. Instead of step 3, you can also open the app with both files moved out, \
             restore a backup in Settings > Misc > Backups and restart the app. To start over with no \
             accounts, just open the app after step 2.",
            key_path.display(),
            data_dir.display(),
            put_back
        )
    }

    /// Abre o `.key` e **regrava os dois embrulhos** com os identificadores de
    /// agora. É o único ponto que recupera a chave mestra.
    ///
    /// A regravação é **incondicional**, e isso é o ponto: o embrulho que não foi
    /// usado para abrir pode estar morto sem ninguém notar. O caso que custa as
    /// contas é o silencioso — o usuário renomeia o PC, o blob do aparelho fica
    /// preso ao nome antigo, **o DPAPI continua abrindo e nada parece errado**; um
    /// perfil recriado meses depois (justamente o caso para o qual o segundo
    /// embrulho existe) não encontra caminho nenhum. Conferir sem regravar
    /// custaria o mesmo argon2 que regravar, então não há motivo para só conferir.
    ///
    /// Falha na regravação **não** é fatal: a chave em memória continua boa e o
    /// `.key` de antes continua no disco.
    fn recover_and_refresh_master_key(&self) -> Option<Vec<u8>> {
        let key_path = self.vault_key_path();
        let recovered = crate::data::vault_key::load_master_key(&key_path)?;
        self.refresh_key_file(&recovered.master);
        Some(recovered.master)
    }

    /// Regrava o `.key` com os embrulhos de agora e **registra o que deu errado**
    /// onde a UI consiga ler. Devolve `true` quando o arquivo ficou bom.
    fn refresh_key_file(&self, master: &[u8]) -> bool {
        let key_path = self.vault_key_path();
        match crate::data::vault_key::store_master_key(
            &key_path,
            master,
            &crypto::primary_device_hash(),
        ) {
            Ok(health) => {
                if cfg!(target_os = "windows") && !health.dpapi_present {
                    // O `.key` ficou só com o embrulho fraco. Não é perda, mas é
                    // degradação — e degradar calado foi exatamente o problema.
                    self.set_key_warning(VaultKeyWarning::weak_wrapper(&key_path));
                } else if !health.synced {
                    self.set_key_warning(VaultKeyWarning::sync_unconfirmed(&key_path));
                } else {
                    // **Com escopo.** Este reparo resolve o `.key` e mais nada:
                    // limpar o slot inteiro aqui apagava um `migrationFailed` (que
                    // fala do `AccountData.json`) antes de a gravação do vault
                    // sequer acontecer. A invariante é que nenhum caminho limpa
                    // aviso de escopo alheio.
                    self.clear_key_warning_for(&key_path);
                }
                true
            }
            Err(e) => {
                // Transitório (antivírio/indexador segurando o handle) recebe o
                // tom brando: a gravação seguinte tenta de novo e limpa o aviso.
                // Alarmar alto num arquivo que está perfeito treina o usuário a
                // ignorar avisos, e aí a rede contra o lockout não vale nada.
                self.set_key_warning(VaultKeyWarning::write_failed(
                    &key_path,
                    &e.message,
                    e.transient,
                ));
                false
            }
        }
    }

    /// O mutex do aviso é **destravado do envenenamento** de propósito.
    ///
    /// `if let Ok(..)` descartava a escrita e `.lock().ok()` respondia "tudo em
    /// ordem" com o mutex envenenado: falha não observável **no canal que existe
    /// para observar falhas**. O dado aqui é um aviso, não invariante de
    /// segurança — recuperá-lo com `into_inner()` é sempre melhor que engolir.
    fn key_warning_slot(&self) -> std::sync::MutexGuard<'_, Option<VaultKeyWarning>> {
        self.key_warning
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn set_key_warning(&self, warning: VaultKeyWarning) {
        let mut slot = self.key_warning_slot();
        if let Some(current) = slot.as_ref() {
            // Idêntico: não repete nem torna a logar. Sem isto, um volume que
            // nunca confirma o `fsync` escrevia a mesma linha a cada gravação.
            if *current == warning {
                return;
            }
            // Nunca rebaixa a gravidade (ver `VaultKeyWarning::severity`).
            if current.severity() > warning.severity() {
                return;
            }
        }
        eprintln!("Aviso ({}): {}", warning.code, warning.path);
        *slot = Some(warning);
        self.publish_key_warning(slot.as_ref());
    }

    fn clear_key_warning(&self) {
        let mut slot = self.key_warning_slot();
        if slot.take().is_some() {
            self.publish_key_warning(None);
        }
    }

    /// Limpa o aviso **só se ele for sobre este arquivo**.
    ///
    /// O slot é único mas os avisos falam de arquivos diferentes: `writeFailed` e
    /// `weakWrapper` são do `.key`, `migrationFailed` é do `AccountData.json`.
    /// Limpar sem escopo fazia o braço "o `.key` está saudável" apagar a faixa
    /// vermelha que dizia que o vault continua em texto puro — e apagar **antes**
    /// de a gravação acontecer, então nem o sucesso justificava.
    fn clear_key_warning_for(&self, path: &std::path::Path) {
        let mut slot = self.key_warning_slot();
        let belongs = slot
            .as_ref()
            .is_some_and(|w| w.path == path.display().to_string());
        if belongs {
            *slot = None;
            self.publish_key_warning(None);
        }
    }

    /// Canal com cada mudança do aviso, **na ordem em que aconteceram**
    /// (`Some` = aviso novo, `None` = sumiu).
    ///
    /// O store só **manda** no canal — não bloqueia, então dá para fazer segurando
    /// o lock de contas, que é de onde o aviso muda (`save_locked`). Quem fala com
    /// a janela é outra thread, fora de qualquer lock do store
    /// (`forward_vault_key_warning`): um comando síncrono na thread principal pode
    /// estar esperando justamente o lock de contas.
    pub fn watch_key_warning(&self) -> std::sync::mpsc::Receiver<Option<VaultKeyWarning>> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.key_warning_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(tx);
        rx
    }

    /// Conta a mudança para quem estiver ouvindo.
    ///
    /// Chamado **com o slot travado**, e é isso que mantém a ordem: duas threads
    /// mudando o aviso ao mesmo tempo publicam na mesma ordem em que mudaram o
    /// slot, então a UI termina no estado que o slot tem.
    fn publish_key_warning(&self, warning: Option<&VaultKeyWarning>) {
        let mut watchers = self
            .key_warning_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Quem parou de ouvir sai da lista.
        watchers.retain(|tx| tx.send(warning.cloned()).is_ok());
    }

    /// A chave do aparelho não pôde ser montada e **não há sessão**: o
    /// `AccountData.json` continua em texto puro — ou vai nascer assim, no
    /// primeiro boot. É isso que a faixa tem que dizer, e por isso o
    /// `migrationFailed` **vence** aqui.
    ///
    /// `refresh_key_file` já deixou no slot um aviso sobre o `.key`, e os dois
    /// textos possíveis mentem neste caso: o transitório promete "tento de novo na
    /// próxima alteração", mas sem sessão o `save_locked` nem toca no `.key`; o
    /// `writeFailed` diz "pode não abrir depois de fechar", mas o arquivo está
    /// legível e abre. O que importa é o cookie de todas as contas legível no
    /// disco. Com sessão (senha, ou chave do aparelho já em uso) o arquivo não
    /// está em texto puro, e isto não mexe em nada.
    fn warn_left_in_plain_text(&self, detail: &str) {
        let no_session = self
            .session
            .lock()
            .map(|session| session.is_none())
            // Envenenado: sem saber, o aviso grave é o lado seguro.
            .unwrap_or(true);
        if no_session {
            self.set_key_warning(VaultKeyWarning::migration_failed(&self.file_path, detail));
        }
    }

    /// O que a UI mostra sobre o arquivo de chave. `None` = tudo em ordem.
    ///
    /// Estruturado (código + caminho), não frase pronta: a frase mora no catálogo
    /// de i18n e passa por `t()`, como todo texto que o usuário lê.
    pub fn vault_key_warning(&self) -> Option<VaultKeyWarning> {
        self.key_warning_slot().clone()
    }

    /// Recusa a operação quando a gravação está trancada.
    ///
    /// Checado na **entrada** de `set_password`: só olhar dentro de `save_locked`
    /// deixava "somente leitura" não ser literal — ele já mexia em arquivo (cópia,
    /// e a regravação do `.key`) antes de descobrir que não podia gravar.
    fn ensure_writable(&self) -> Result<(), String> {
        let block = self.write_block.lock().map_err(|e| e.to_string())?;
        match block.as_deref() {
            Some(reason) => Err(format!(
                "Refusing to write the account file: {}. Restart the app before changing accounts.",
                reason
            )),
            None => Ok(()),
        }
    }

    /// A gravação está trancada agora?
    ///
    /// Existe para quem **tranca** poder saber se a trava já era de outro: soltar
    /// uma trava alheia é o mesmo que nunca tê-la ligado.
    pub fn writes_locked(&self) -> bool {
        self.write_block
            .lock()
            .map(|slot| slot.is_some())
            // Mutex envenenado: assumir trancado é o lado seguro.
            .unwrap_or(true)
    }

    /// Libera a gravação depois de o arquivo ter sido **relido de verdade**.
    ///
    /// Contraparte de [`Self::lock_writes_until_restart`]. Existe porque a
    /// restauração de backup passou a trancar **por padrão**: é este o único ponto
    /// que destranca, e só quem releu o arquivo pode chamá-lo.
    pub fn allow_writes_after_reload(&self) {
        if let Ok(mut slot) = self.write_block.lock() {
            *slot = None;
        }
    }

    /// Recusa **toda** gravação até o app reiniciar.
    ///
    /// Diferente de `load_failed`: ali o arquivo em disco é que está ruim; aqui o
    /// arquivo está ótimo e é a **memória** que está velha. É o caso da
    /// restauração de backup — o segredo da sessão não é mais o do arquivo, e
    /// qualquer gravação (um launch já chama `mark_used`) cifraria o vault
    /// restaurado com o segredo antigo, deixando-o sem abrir no próximo boot.
    ///
    /// **Só volta depois de a gravação em andamento terminar.** Ligar a trava não
    /// basta: `save_locked` confere a trava no começo e só publica o arquivo no
    /// fim (fsync + troca atômica), e quem já passou pela checagem com ela aberta
    /// terminava **depois** — um ciclo do Auto Rejoin no meio do `mark_used`
    /// punha o vault de antes por cima do que a extração acabara de restaurar.
    /// Toda gravação segura `accounts` da checagem até a troca do arquivo, então
    /// tomar esse mutex antes de ligar a trava espera exatamente quem já estava
    /// gravando, e quem chegar depois encontra a trava ligada. A ordem
    /// `accounts` → `write_block` é a mesma de `save_locked`.
    pub fn lock_writes_until_restart(&self, reason: &str) {
        // Envenenado quer dizer que quem segurava morreu: não há gravação em
        // andamento a esperar, e a trava tem que ligar do mesmo jeito.
        let _writers = self
            .accounts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Ok(mut slot) = self.write_block.lock() {
            *slot = Some(reason.to_string());
        }
    }

    /// Estabelece a sessão da **chave do aparelho**, reaproveitando o `.key` que
    /// já existir e criando um novo só quando não houver nenhum.
    ///
    /// Idempotente de propósito: se o processo morrer entre gravar o `.key` e
    /// regravar o vault, a abertura seguinte cai aqui de novo, reencontra a mesma
    /// chave e termina a migração.
    fn ensure_device_session(&self) -> Result<(), String> {
        {
            let session = self.session.lock().map_err(|e| e.to_string())?;
            if session.is_some() {
                return Ok(());
            }
        }

        let session = self.build_device_session()?;
        let mut slot = self.session.lock().map_err(|e| e.to_string())?;
        *slot = Some(session);
        Ok(())
    }

    /// Pode existir vault cifrado a perder? **Erro conta como "sim".**
    ///
    /// Isto guarda a decisão de sortear uma chave mestra nova, que destrói a única
    /// cópia da antiga. `is_encrypted().unwrap_or(false)` era **fail-open** nessa
    /// guarda: "não consegui saber" virava "não existe". As duas leituras falham
    /// juntas com mais frequência do que parece — varredura de antivírus e
    /// rehidratação do OneDrive pegam a **pasta inteira**, então `.key` ilegível e
    /// `AccountData.json` ilegível são eventos correlacionados, não independentes.
    /// Se depois disso a regravação do vault falhasse com o `.key` novo já
    /// publicado, o resultado era lockout permanente de todas as contas.
    fn vault_may_hold_data(&self) -> bool {
        match self.is_encrypted() {
            Ok(encrypted) => encrypted,
            Err(_) => true,
        }
    }

    /// Monta a sessão da chave do aparelho sem tocar no que já está em memória.
    ///
    /// Separado de [`Self::ensure_device_session`] para `set_password(None)`
    /// poder falhar **sem** derrubar a sessão da senha que o usuário já tinha.
    fn build_device_session(&self) -> Result<SessionKey, String> {
        let key_path = self.vault_key_path();
        let master = match self.recover_and_refresh_master_key() {
            Some(master) => master,
            // Só é proibido sortear chave nova quando **há vault cifrado a
            // perder**: aí um `.key` que não abre pode ser a única cópia da chave
            // daquele arquivo, e substituí-lo o tornaria ilegível para sempre.
            // Antes a condição era só `key_path.exists()`, o que travava também a
            // **instalação nova** quando havia qualquer coisa no lugar do `.key`
            // (um diretório, por exemplo) — sem vault nenhum para proteger.
            None if key_path.exists() && self.vault_may_hold_data() => {
                return Err(self.locked_vault_message());
            }
            None => {
                let master = crate::data::vault_key::generate_master_key();
                // O `.key` é gravado **antes** de o vault ser cifrado com ele: na
                // ordem contrária, uma falha aqui deixaria um vault que ninguém
                // abre. E passa por `refresh_key_file` justamente para o health e o
                // erro chegarem ao aviso da UI: este é o **primeiro boot** e o
                // `set_password(None)`, e antes os dois degradavam calados (o
                // health era descartado) ou morriam num `eprintln!` do `lib.rs`.
                if !self.refresh_key_file(&master) {
                    return Err(format!(
                        "The account key file ({}) could not be created, so the account file was \
                         left unencrypted. See the warning on screen.",
                        key_path.display()
                    ));
                }
                master
            }
        };

        SessionKey::from_master_key(master)
    }

    /// Os bytes no disco começam com um header RAM? Fato bruto do arquivo, usado
    /// pelas guardas de gravação — **não** é "tem senha" (ver
    /// [`Self::has_user_password`]).
    pub fn is_encrypted(&self) -> Result<bool, String> {
        use std::io::Read;
        let file = match fs::File::open(&self.file_path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(format!("Failed to read account file: {e}")),
        };
        // O cabeçalho mais longo tem menos de 128 bytes: não precisa ler tudo.
        let mut head = Vec::with_capacity(128);
        file.take(128)
            .read_to_end(&mut head)
            .map_err(|e| format!("Failed to read account file: {e}"))?;
        Ok(crypto::is_encrypted(&head))
    }
    /// O vault é protegido por **senha do usuário**?
    ///
    /// É isso que a tela de criptografia mostra. Desde que o vault sem senha
    /// também é cifrado, `is_encrypted()` deixou de responder essa pergunta: ela
    /// é "true" nos dois casos. O sinal é o arquivo `.key` — ele existe quando a
    /// chave é do aparelho e é removido quando o usuário define uma senha.
    pub fn has_user_password(&self) -> Result<bool, String> {
        {
            let session = self.session.lock().map_err(|e| e.to_string())?;
            if let Some(session) = session.as_ref() {
                return Ok(session.secret == VaultSecret::UserPassword);
            }
        }
        if !self.is_encrypted()? {
            return Ok(false);
        }
        Ok(!self.vault_key_path().exists())
    }

    /// Os grupos das contas, só quando a lista em memória é a de verdade: cofre
    /// aberto, leitura sem falha e pelo menos uma conta (auditoria G2). Com o
    /// cofre trancado ou o arquivo ilegível a memória está vazia, e quem podasse
    /// com ela apagaria todas as regras de grupo do celular.
    pub fn loaded_groups(&self) -> Option<std::collections::BTreeSet<String>> {
        if self.needs_password().unwrap_or(true) || self.load_failed.load(std::sync::atomic::Ordering::SeqCst) {
            return None;
        }
        let groups: std::collections::BTreeSet<String> = self.get_all().ok()?.into_iter().map(|a| a.group).collect();
        (!groups.is_empty()).then_some(groups)
    }

    /// Avisa o gancho dos grupos com a lista carregada (ao abrir o app e depois
    /// de destrancar o cofre). Não faz nada sem uma lista de verdade.
    pub fn notify_groups_loaded(&self) {
        if let (Some(groups), Some(hook)) = (self.loaded_groups(), ON_GROUPS_SAVED.get()) {
            hook(&groups);
        }
    }

    /// O usuário precisa digitar a senha para o app abrir as contas?
    ///
    /// Depois de `load()`, "sim" significa: o arquivo está cifrado e nada em
    /// memória abre. Isso cobre tanto o vault de senha (caso normal) quanto o
    /// vault cuja chave de aparelho se perdeu — nos dois a tela de senha é a
    /// tela certa, e a mensagem de erro do unlock explica a diferença.
    pub fn needs_password(&self) -> Result<bool, String> {
        let unlocked = self
            .session
            .lock()
            .map_err(|e| e.to_string())?
            .is_some();
        if unlocked {
            return Ok(false);
        }
        self.is_encrypted()
    }
    /// Abre o vault sem senha do usuário: chave do aparelho, ou JSON puro (que é
    /// migrado na hora).
    ///
    /// É o boot: arquivo ausente ou vazio é instalação nova (nasce cifrado
    /// pela chave do aparelho), cifrado abre pelo `.key`, texto puro é lido e
    /// migrado. Um `Err` aqui não derruba o app: ou o cofre ficou trancado
    /// (tela de senha) ou as contas estão em memória e o aviso diz o que faltou.
    pub fn load(&self) -> Result<(), String> {
        let bytes = match self.read_vault_file() {
            Ok(bytes) => bytes.unwrap_or_default(),
            Err(e) => {
                // Não saber o que há no disco é motivo para não gravar nada nele.
                self.mark_load_failed();
                return Err(e);
            }
        };

        if bytes.is_empty() {
            self.replace_memory(Vec::new())?;
            if let Err(e) = self.ensure_device_session() {
                self.warn_left_in_plain_text(&e);
                return Err(e);
            }
            return Ok(());
        }

        if crypto::is_encrypted(&bytes) {
            return self.load_encrypted(&bytes);
        }

        let accounts = match Self::decode_plain_or_legacy_accounts(&bytes) {
            Ok(accounts) => accounts,
            Err(e) => {
                self.mark_load_failed();
                return Err(e);
            }
        };
        self.replace_memory(accounts)?;
        self.migrate_plain_vault()
    }

    /// Troca a lista em memória pela que acabou de ser lida do disco.
    fn replace_memory(&self, accounts: Vec<Account>) -> Result<(), String> {
        *self.lock_accounts()? = accounts;
        self.mark_memory_fresh();
        Ok(())
    }

    /// A memória acabou de ser lida do disco, então ela **não está velha**.
    ///
    /// É o que solta o `write_block`, e é por isso que a migração de um vault em
    /// texto puro restaurado de backup consegue rodar: o latch existe para impedir
    /// que memória velha sobrescreva o arquivo, e aqui a memória é o arquivo. Sem
    /// isto, a trava que a restauração liga bloqueava o `save_locked` da própria
    /// migração — `load()` devolvia "não foi possível reler" **depois** de ler com
    /// sucesso, e o caminho "texto puro recarrega na hora" ficava inalcançável.
    fn mark_memory_fresh(&self) {
        self.load_failed
            .store(false, std::sync::atomic::Ordering::SeqCst);
        self.allow_writes_after_reload();
        // A lista em memória é outra agora (unlock, backup restaurado): enxertar
        // nela um lote removido da lista de antes misturaria as duas.
        if let Ok(mut batch) = self.last_removed.lock() {
            *batch = None;
        }
    }

    /// Regrava um vault em texto puro como vault cifrado.
    ///
    /// A ordem existe para nenhuma queda no meio custar contas:
    /// 1. `.json.bak` — sem backup, não migra;
    /// 2. `.key` — a chave antes do arquivo que ela cifra;
    /// 3. regravação do vault, atômica (`save_locked`).
    ///
    /// Morrer entre 1 e 2, ou entre 2 e 3, deixa o vault **em texto puro** e a
    /// próxima abertura recomeça daqui com a mesma chave. Morrer dentro de 3 não
    /// existe: a troca é atômica, o arquivo é o de antes ou o de depois.
    fn migrate_plain_vault(&self) -> Result<(), String> {
        // **Toda** falha daqui tem que virar aviso na tela, não só `Err`.
        //
        // Este era o pior fail-open que sobrou: `load()` devolvia `Err`, o boot
        // fazia `eprintln!` (invisível em build GUI), o `mark_memory_fresh` já
        // tinha limpado o `load_failed`, `needs_password()` era `false` porque o
        // arquivo está em texto puro, e nenhum `key_warning` era setado. Resultado:
        // o app subia normal, a tela de criptografia dizia "Device Key", e o
        // `AccountData.json` continuava em texto puro com o `.ROBLOSECURITY` de
        // todas as contas — sem um sinal em lugar nenhum. É o mesmo padrão que a
        // Quebra 1 mandou matar, sobrevivendo no caminho principal desta tarefa.
        self.backup_vault_file().map_err(|e| {
            self.set_key_warning(VaultKeyWarning::migration_failed(&self.file_path, &e));
            e
        })?;

        if let Err(e) = self.ensure_device_session() {
            // Sem chave o arquivo fica como está — em texto puro, legível, mas
            // **inteiro**. Perder o arquivo é pior que ficar sem a criptografia.
            // E a faixa diz isso **por cima** do aviso sobre o `.key` que o
            // `refresh_key_file` deixou: antes o `migrationFailed` só entrava com
            // o slot vazio, e a faixa ficava falando do `.key`.
            self.warn_left_in_plain_text(&e);
            return Err(format!(
                "Accounts are loaded, but the file could not be encrypted and was left as-is: {}",
                e
            ));
        }

        let accounts = self.lock_accounts()?;
        self.save_locked(&accounts).map_err(|e| {
            self.set_key_warning(VaultKeyWarning::migration_failed(&self.file_path, &e));
            e
        })
    }

    /// Abre um vault já cifrado sem senha do usuário.
    fn load_encrypted(&self, data: &[u8]) -> Result<(), String> {
        // Sessão já estabelecida (unlock anterior): usa o segredo que está lá.
        let session_hash = {
            let session = self.session.lock().map_err(|e| e.to_string())?;
            session.as_ref().map(|s| s.password_hash.clone())
        };
        if let Some(hash) = session_hash {
            let Ok(decrypted) = crypto::decrypt(data, &hash) else {
                // O segredo em memória não abre o arquivo que está no disco: a
                // memória está velha (arquivo restaurado por fora, por exemplo).
                // Latchar é obrigatório — sem isso a gravação seguinte cifraria o
                // arquivo novo com o segredo antigo e o próximo boot não abriria.
                self.load_failed
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                return Err(
                    "The account file on disk was not written by this session's key; \
                     refusing to touch it. Restart the app."
                        .to_string(),
                );
            };
            return self.commit_loaded(decrypted);
        }

        let key_path = self.vault_key_path();
        if !key_path.exists() {
            // Sem arquivo de chave o vault é de senha. Não vale gastar um argon2
            // por candidato de aparelho a cada boot para descobrir isso.
            self.load_failed
                .store(true, std::sync::atomic::Ordering::SeqCst);
            return Err(self.locked_vault_message());
        }

        let Some(master) = self.recover_and_refresh_master_key() else {
            // Chave irrecuperável: **não** apagar, **não** regravar, **não**
            // travar o app. Só dizer o que houve e onde está a cópia.
            self.load_failed
                .store(true, std::sync::atomic::Ordering::SeqCst);
            return Err(self.locked_vault_message());
        };

        let hash = crate::data::vault_key::master_password_hash(&master);
        let Ok(decrypted) = crypto::decrypt(data, &hash) else {
            // O `.key` abriu **mas não é a chave deste vault**. Dois caminhos
            // chegam aqui, e a mensagem tem que servir aos dois:
            //  - `.key` órfão de um `set_password` interrompido → o vault é de
            //    senha e basta digitá-la;
            //  - vault cifrado por **outra** chave de aparelho (o usuário copiou um
            //    `AccountData.json` antigo por cima, ou restaurou um vault de um zip
            //    sem a chave dele) → nunca houve senha, e pedir senha e parar é um
            //    beco sem saída.
            // Nada é gravado nos dois casos (o latch abaixo garante).
            self.load_failed
                .store(true, std::sync::atomic::Ordering::SeqCst);
            // Os passos vão à mão: isto sai na tela de senha, onde o Settings
            // não abre.
            let (data_dir, backups_dir) = self.data_and_backups_dirs();
            return Err(format!(
                "Password required for encrypted file. If you never set a password, this file was \
                 encrypted with a different device key than {}: close the app, move AccountData.json \
                 and AccountData.key out of {} (keep them), put back both from a backup zip in {} \
                 (they have to come from the same zip), and open the app again. Nothing was deleted \
                 or overwritten.",
                self.vault_key_path().display(),
                data_dir.display(),
                backups_dir.display()
            ));
        };

        let session = SessionKey::from_master_key(master)?;
        let mut slot = self.session.lock().map_err(|e| e.to_string())?;
        *slot = Some(session);
        drop(slot);

        self.commit_loaded(decrypted)
    }

    /// Põe em memória a lista de um arquivo que acabou de abrir. JSON ruim
    /// dentro de um cofre que abriu conta como arquivo ilegível.
    fn commit_loaded(&self, plain: Vec<u8>) -> Result<(), String> {
        let accounts = Self::parse_accounts_json(&plain).inspect_err(|_| self.mark_load_failed())?;
        self.replace_memory(accounts)
    }

    /// A senha abre o arquivo do disco? **Só confere**: não troca a sessão, não
    /// relê as contas para a memória, não grava nada. É o que destranca a tela
    /// de "trancado por inatividade" (ideia 27) sem mexer no que está rodando
    /// por baixo (AFK, reconexão, Auto Rejoin continuam com a sessão de agora).
    ///
    /// `Err` quando não há senha do usuário para conferir — trancar sem senha
    /// não faz sentido, e a UI nem liga o recurso nesse caso.
    pub fn verify_password(&self, password: &str) -> Result<bool, String> {
        if !self.has_user_password()? {
            return Err("No app password is set.".to_string());
        }
        let hash = crypto::hash_password(password.trim());
        match self.read_vault_file()? {
            Some(bytes) if crypto::is_encrypted(&bytes) => Ok(crypto::decrypt(&bytes, &hash).is_ok()),
            // Senha armada sobre um cofre que ainda não foi gravado: quem
            // responde é o segredo da sessão.
            _ => Ok(self
                .session
                .lock()
                .map_err(|e| e.to_string())?
                .as_ref()
                .is_some_and(|session| session.password_hash == hash)),
        }
    }

    /// Destranca com a senha do usuário (a tela de senha). A senha é aparada.
    ///
    /// - arquivo ausente ou vazio: a senha passa a ser a da sessão;
    /// - cifrado: só a senha certa abre; o Argon2 da sessão roda depois de a
    ///   senha ser aceita, e um `.key` que sobrou ao lado é apagado (a senha é
    ///   a autoridade);
    /// - texto puro: a senha digitada **não** é adotada (decisão D11): o
    ///   arquivo abre como no boot, pela chave do aparelho. Senha nova se põe
    ///   em Privacy & security, que pede confirmação.
    ///
    /// Nada é gravado aqui.
    pub fn load_with_password(&self, password: &str) -> Result<(), String> {
        let password = password.trim();
        let bytes = self.read_vault_file()?.unwrap_or_default();

        if bytes.is_empty() {
            let session = SessionKey::derive(password)?;
            self.replace_memory(Vec::new())?;
            *self.session.lock().map_err(|e| e.to_string())? = Some(session);
            return Ok(());
        }

        if !crypto::is_encrypted(&bytes) {
            return self.load();
        }

        let hash = crypto::hash_password(password);
        let Ok(plain) = crypto::decrypt(&bytes, &hash) else {
            return Err(self.wrong_password_message());
        };
        let accounts = Self::parse_accounts_json(&plain)?;
        let session = SessionKey::from_hash(hash, VaultSecret::UserPassword, None)?;
        self.replace_memory(accounts)?;
        *self.session.lock().map_err(|e| e.to_string())? = Some(session);

        let key_path = self.vault_key_path();
        if key_path.exists() {
            crate::data::vault_key::remove_key_file(&key_path);
            self.clear_key_warning_for(&key_path);
        }
        Ok(())
    }

    /// A senha digitada não abre o cofre. Com `.key` ao lado, o problema é a
    /// chave do aparelho (mensagem do cofre trancado); sem ele, ou a senha está
    /// errada ou o `.key` de um cofre sem senha sumiu.
    fn wrong_password_message(&self) -> String {
        let key_path = self.vault_key_path();
        if key_path.exists() {
            return self.locked_vault_message();
        }
        let (data_dir, backups_dir) = self.data_and_backups_dirs();
        format!(
            "Failed to decrypt: wrong password. If this vault never had a password, its device key \
             file is missing ({}) and retyping will not help: close the app, move AccountData.json \
             out of {} (keep it), put back AccountData.json and AccountData.key from a backup zip \
             in {}, and open the app again. A backup only opens on the PC and Windows user that \
             made it.",
            key_path.display(),
            data_dir.display(),
            backups_dir.display()
        )
    }

    /// Grava a lista como ela está em memória.
    pub fn save(&self) -> Result<(), String> {
        let accounts = self.lock_accounts()?;
        self.save_locked(&accounts)
    }

    /// Serializa e grava o snapshot **que o chamador ainda está segurando**.
    ///
    /// `add`/`remove`/`update`/`reorder` soltavam o lock antes de `save()`
    /// reobtê-lo, então duas escritas concorrentes podiam intercalar e deixar o
    /// arquivo uma entrada atrás da memória. Mantendo o guard vivo até o
    /// `atomic_replace`, o que vai para o disco é sempre o estado que acabou de
    /// ser produzido.
    ///
    /// Sem segredo em memória a gravação só é permitida quando o arquivo **não**
    /// está cifrado: é o caminho degradado de quem não conseguiu criar a chave do
    /// aparelho (ver `load`). Com o arquivo cifrado e nada em memória, gravar
    /// seria trocar as contas do usuário por uma lista vazia.
    fn save_locked(&self, accounts: &[Account]) -> Result<(), String> {
        self.save_locked_outcome(accounts).map_err(SaveError::into_message)
    }

    /// `save_locked` dizendo **de que jeito** falhou: recusa (nada foi tentado
    /// no disco) ou falha de disco (a faixa acendeu e o vigia vai tentar de
    /// novo). É o que decide se a mudança fica pendente em memória
    /// (`commit_locked`).
    fn save_locked_outcome(&self, accounts: &[Account]) -> Result<(), SaveError> {
        use SaveError::Refused;
        if self.load_failed.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(Refused(
                "Account file could not be loaded; refusing to overwrite it. Fix or restore \
                 AccountData.json and restart."
                    .to_string(),
            ));
        }
        self.ensure_writable().map_err(Refused)?;

        let json = serde_json::to_string_pretty(accounts)
            .map_err(|e| Refused(format!("Failed to serialize accounts: {e}")))?;

        let sealed = {
            let session = self.session.lock().map_err(|e| Refused(e.to_string()))?;
            match session.as_ref() {
                Some(session) => {
                    if let Some(master) = session.master.as_deref() {
                        self.keep_key_file_in_step(master);
                    }
                    Some(session.encrypt(&json).map_err(Refused)?)
                }
                None => None,
            }
        };
        let encrypted = sealed.is_some();
        let body = match sealed {
            Some(bytes) => bytes,
            None => {
                // Sem segredo em memória só se grava texto puro por cima de
                // texto puro: por cima de um cofre cifrado seria trocar as
                // contas por esta lista.
                if self.is_encrypted().map_err(Refused)? {
                    return Err(Refused("Accounts are locked; unlock them before making changes.".to_string()));
                }
                json.clone().into_bytes()
            }
        };

        // Temporário → releitura conferida → rodízio das cópias → troca atômica
        // (`save_safety.rs`). Falha de disco acende a faixa vermelha e o vigia;
        // as recusas acima não.
        let synced = match self.write_vault_verified(&body, &json) {
            Ok(synced) => synced,
            Err(step) => {
                self.note_save_failed(&step);
                return Err(SaveError::Disk(step.message));
            }
        };
        self.note_save_ok();
        notify_groups_saved(accounts);

        if encrypted {
            self.clear_key_warning_for(&self.file_path);
        }
        if !synced {
            self.set_key_warning(VaultKeyWarning::sync_unconfirmed(&self.file_path));
        }
        Ok(())
    }

    /// Antes de cada gravação com a chave do aparelho: o `.key` em disco ainda
    /// guarda **esta** chave? Se sim, só limpa avisos dele; se não (apagado,
    /// truncado, revertido pelo OneDrive), regrava-o com a chave da sessão.
    fn keep_key_file_in_step(&self, master: &[u8]) {
        let key_path = self.vault_key_path();
        if crate::data::vault_key::key_file_holds_master(&key_path, master) {
            self.clear_key_warning_for(&key_path);
        } else {
            self.refresh_key_file(master);
        }
    }

    /// Troca o método de proteção do cofre: `Some(senha)` = Pass Lock (a senha
    /// é aparada, mínimo de 8 caracteres); `None` = chave do aparelho (nunca
    /// texto puro). A troca só vale se a gravação der certo; senão a sessão
    /// anterior volta e o arquivo fica como estava.
    pub fn set_password(&self, password: Option<&str>) -> Result<(), String> {
        self.ensure_writable()?;
        let password = password.map(str::trim);
        if let Some(password) = password {
            if password.is_empty() {
                return Err("Password cannot be empty".to_string());
            }
            if password.chars().count() < 8 {
                return Err("The password needs 8 characters or more".to_string());
            }
        }

        let unlocked = self.session.lock().map_err(|e| e.to_string())?.is_some();
        if !unlocked && self.is_encrypted()? {
            return Err("Accounts are locked; unlock them before changing the password.".to_string());
        }

        // Sobra de versões antigas, que copiavam o cofre antes de trocar a chave.
        let _ = fs::remove_file(self.file_path.with_extension("json.rekey.bak"));

        match password {
            Some(password) => self.switch_to_password(password),
            None => self.switch_to_device_key(),
        }
    }

    fn switch_to_password(&self, password: &str) -> Result<(), String> {
        // O Argon2 roda antes de travar a lista.
        let next = SessionKey::derive(password)?;
        let accounts = self.lock_accounts()?;
        let previous = self.swap_session(Some(next))?;
        // Falhou (recusa ou disco): volta a sessão. A troca de proteção **não**
        // fica pendente como as mudanças de conta (auditoria, 05/12/2026): a tela
        // diz que falhou e o INI fica sem senha, e uma gravação de fundo que
        // cifrasse pela senha trancava a pessoa fora. Recusar não perde dado.
        if let Err(e) = self.save_locked(&accounts) {
            self.swap_session(previous)?;
            return Err(e);
        }
        self.forget_rotated_copies();
        drop(accounts);
        // Só agora, com o cofre já cifrado pela senha, a chave do aparelho sai.
        crate::data::vault_key::remove_key_file(&self.vault_key_path());
        self.clear_key_warning();
        Ok(())
    }

    fn switch_to_device_key(&self) -> Result<(), String> {
        let key_path = self.vault_key_path();
        let key_existed = key_path.exists();
        let had_password = self
            .session
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .is_some_and(|s| s.secret == VaultSecret::UserPassword);

        let device = match self.build_device_session() {
            Ok(session) => session,
            Err(e) => {
                if had_password {
                    // A senha continua valendo e o cofre está bem: o aviso do
                    // `.key` não descreve nada que exista.
                    self.clear_key_warning_for(&key_path);
                    if !key_existed {
                        return Err(password_still_in_use_message(&key_path));
                    }
                    return Err(e);
                }
                self.set_key_warning(VaultKeyWarning::migration_failed(&self.file_path, &e));
                return Err(e);
            }
        };

        let accounts = self.lock_accounts()?;
        let previous = self.swap_session(Some(device))?;
        // Falhou (recusa ou disco): volta atrás, como na troca para senha.
        if let Err(e) = self.save_locked(&accounts) {
            self.swap_session(previous)?;
            if !key_existed {
                crate::data::vault_key::remove_key_file(&key_path);
            }
            return Err(e);
        }
        self.forget_rotated_copies();
        Ok(())
    }

    /// Põe `next` como segredo da sessão e devolve o anterior.
    fn swap_session(&self, next: Option<SessionKey>) -> Result<Option<SessionKey>, String> {
        let mut slot = self.session.lock().map_err(|e| e.to_string())?;
        Ok(std::mem::replace(&mut *slot, next))
    }

    /// Cópia da lista.
    pub fn get_all(&self) -> Result<Vec<Account>, String> {
        Ok(self.lock_accounts()?.clone())
    }

    /// Cada conta projetada por `f`, sem clonar a lista: para leituras
    /// frequentes que só precisam de poucos campos (nunca cookie nem senha).
    #[allow(dead_code)]
    pub fn map_all<T>(&self, f: impl Fn(&Account) -> T) -> Result<Vec<T>, String> {
        Ok(self.lock_accounts()?.iter().map(f).collect())
    }

    /// O user id de uma conta pelo nome de usuário (sem diferenciar maiúsculas),
    /// sem clonar conta nenhuma: o diagnóstico do Nexus pergunta a cada 2 s.
    pub fn user_id_by_username(&self, username: &str) -> Result<Option<i64>, String> {
        Ok(self
            .lock_accounts()?
            .iter()
            .find(|a| a.username.eq_ignore_ascii_case(username))
            .map(|a| a.user_id))
    }

    /// Cópia de uma conta só (sem clonar a lista inteira).
    pub fn account_by_id(&self, user_id: i64) -> Result<Option<Account>, String> {
        Ok(self
            .lock_accounts()?
            .iter()
            .find(|a| a.user_id == user_id)
            .cloned())
    }

    /// Acrescenta uma conta no fim, ou atualiza a que tem o mesmo `UserID`.
    ///
    /// Na que já existe: nome, sessão e data de uso vêm da nova; a senha só
    /// muda por `replace_password` (vazia não apaga), e um cookie vazio não
    /// apaga o guardado (decisão D1: o Quick Add por nome manda cookie vazio).
    pub fn add(&self, account: Account) -> Result<(), String> {
        let mut accounts = self.lock_accounts()?;
        let mut next = accounts.clone();
        match next.iter_mut().find(|a| a.user_id == account.user_id) {
            Some(saved) => {
                let Account {
                    security_token,
                    username,
                    valid,
                    last_use,
                    password,
                    ..
                } = account;
                if !security_token.is_empty() {
                    saved.security_token = security_token;
                    saved.valid = valid;
                }
                saved.username = username;
                saved.last_use = last_use;
                saved.replace_password(&password);
            }
            None => next.push(account),
        }
        self.commit_locked(&mut accounts, next)?;
        Ok(())
    }

    /// Tira a conta da lista. `false` (sem gravar) quando ela não estava lá.
    pub fn remove(&self, user_id: i64) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        if !accounts.iter().any(|a| a.user_id == user_id) {
            return Ok(false);
        }
        let next: Vec<Account> = accounts
            .iter()
            .filter(|a| a.user_id != user_id)
            .cloned()
            .collect();
        self.commit_locked(&mut accounts, next)?;
        Ok(true)
    }

    /// Remove várias contas numa gravação só e guarda o lote para o "Undo"
    /// (`undo_remove`). O lote anterior é substituído. Devolve `(id do lote,
    /// quantas saíram)`; id `0` com contagem `0` quando nada saiu.
    ///
    /// O id identifica **este** lote: o toast que a remoção gera leva o id e só
    /// esse id desfaz esse lote (ver `undo_remove`).
    ///
    /// Gravação recusada (política): nada sai e o lote anterior continua
    /// desfazível. Falha de disco: a remoção fica pendente em memória
    /// (`commit_locked`) e o lote é guardado do mesmo jeito, para o "Undo".
    pub fn remove_many(&self, user_ids: &[i64]) -> Result<(u64, usize), String> {
        let mut accounts = self.lock_accounts()?;
        let wanted: HashSet<i64> = user_ids.iter().copied().collect();
        let mut removed: Vec<(usize, Account)> = Vec::new();
        let mut kept: Vec<Account> = Vec::with_capacity(accounts.len());
        for (index, account) in accounts.iter().enumerate() {
            if wanted.contains(&account.user_id) {
                removed.push((index, account.clone()));
            } else {
                kept.push(account.clone());
            }
        }
        if removed.is_empty() {
            return Ok((0, 0));
        }

        let saved = self.commit_locked(&mut accounts, kept);
        // Recusa: a memória não mudou, então não há lote novo a desfazer.
        if saved.is_err() && accounts.iter().any(|a| wanted.contains(&a.user_id)) {
            return Err(saved.unwrap_err());
        }
        let count = removed.len();
        let batch_id = self
            .removed_batch_seq
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        *self.last_removed.lock().map_err(|e| e.to_string())? = Some((batch_id, removed));
        saved?;
        Ok((batch_id, count))
    }

    /// Devolve o lote `batch_id` de `remove_many` às posições que as contas
    /// tinham, com tudo (cookie, senha, grupo, campos). Conta que voltou à lista
    /// nesse meio-tempo (adicionada de novo) é pulada: a de agora vale mais que a
    /// cópia velha. Funciona uma vez; devolve quantas voltaram.
    ///
    /// Só desfaz o lote guardado se o id bater. Lote já substituído por um mais
    /// novo (toast antigo) é **recusado** com erro — não cai no lote novo, que
    /// fica intacto para o toast dele. Sem lote nenhum = `Ok(0)`.
    pub fn undo_remove(&self, batch_id: u64) -> Result<usize, String> {
        let mut accounts = self.lock_accounts()?;
        let mut slot = self.last_removed.lock().map_err(|e| e.to_string())?;
        let Some((id, batch)) = slot.as_ref() else {
            return Ok(0);
        };
        if *id != batch_id {
            return Err("This removal can no longer be undone.".to_string());
        }

        let mut next = accounts.clone();
        let mut restored = 0usize;
        // Em ordem crescente de posição: cada inserção recria a lista de antes
        // até aquele ponto, então a posição seguinte continua certa.
        for (index, account) in batch {
            if next.iter().any(|a| a.user_id == account.user_id) {
                continue;
            }
            let at = (*index).min(next.len());
            next.insert(at, account.clone());
            restored += 1;
        }

        if restored > 0 {
            // `?` antes de limpar: gravação recusada mantém o lote para tentar de novo.
            self.commit_locked(&mut accounts, next)?;
        }
        *slot = None;
        Ok(restored)
    }

    /// Troca o registro inteiro da conta com o mesmo `UserID` (credenciais
    /// inclusive: quem protege as credenciais de uma edição pela tela é o
    /// comando, com `keep_credentials_from`). `false` quando ela não existe.
    pub fn update(&self, account: Account) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        let Some(index) = accounts.iter().position(|a| a.user_id == account.user_id) else {
            return Ok(false);
        };
        let mut next = accounts.clone();
        next[index] = account;
        self.commit_locked(&mut accounts, next)?;
        Ok(true)
    }

    /// Muda a conta guardada **dentro** do lock da lista e grava (decisão D4).
    ///
    /// Ler a lista, mudar a cópia e gravar o registro inteiro depois deixava
    /// uma janela em que outra gravação (cookie girado, novo login, Auto
    /// Rejoin marcando uso) era desfeita. Devolve a conta como ficou, ou `None`
    /// quando ela não existe (nada é gravado).
    pub fn update_with<F>(&self, user_id: i64, change: F) -> Result<Option<Account>, String>
    where
        F: FnOnce(&mut Account),
    {
        let mut accounts = self.lock_accounts()?;
        let Some(index) = accounts.iter().position(|a| a.user_id == user_id) else {
            return Ok(None);
        };
        let mut next = accounts.clone();
        change(&mut next[index]);
        let changed = next[index].clone();
        self.commit_locked(&mut accounts, next)?;
        Ok(Some(changed))
    }

    /// Grava uma edição da conta (apelido, grupo, campos — vinda da tela ou do
    /// Web Server) **dentro** do lock da lista, com o cookie, a senha e o
    /// histórico do registro guardado **nesse instante** (`keep_credentials_from`).
    ///
    /// F-09 (fiscalização v3): ler a conta, soltar o lock e gravar o registro
    /// inteiro depois desfazia uma troca de senha que caísse no meio. `false`
    /// (sem gravar) quando a conta não existe: edição não cria conta.
    pub fn update_keeping_credentials(&self, edited: Account) -> Result<bool, String> {
        let user_id = edited.user_id;
        let changed = self.update_with(user_id, move |stored| {
            let mut next = edited;
            next.keep_credentials_from(stored);
            // A conta principal só muda por `set_main_account`, e a posição na
            // grade só por `set_account_window_placement`: uma cópia velha da
            // tela não liga, não apaga e não muda nenhuma delas.
            next.keep_backend_fields_from(stored);
            // O resultado da conferência é do backend (conferir, launch), não da tela.
            next.last_check = stored.last_check.clone();
            *stored = next;
        })?;
        Ok(changed.is_some())
    }

    /// Define a conta principal: no máximo uma. `Some(id)` marca essa e limpa as
    /// outras; `None` limpa todas. Tudo sob o mesmo lock e numa gravação só.
    /// `false` (sem gravar nada) quando o `id` não existe. Nunca toca em credencial.
    pub fn set_main_account(&self, user_id: Option<i64>) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        if let Some(id) = user_id {
            if !accounts.iter().any(|a| a.user_id == id) {
                return Ok(false);
            }
        }
        let mut next = accounts.clone();
        for account in next.iter_mut() {
            account.mark_main(Some(account.user_id) == user_id);
        }
        self.commit_locked(&mut accounts, next)?;
        Ok(true)
    }

    /// O `UserID` da conta principal, se houver.
    pub fn main_account_id(&self) -> Result<Option<i64>, String> {
        Ok(self.lock_accounts()?.iter().find(|a| a.is_main()).map(|a| a.user_id))
    }

    /// Troca o cookie da conta por `new_token` **só se** ela ainda estiver com
    /// `old_token` — tudo sob o mesmo lock, e gravado pelo caminho normal
    /// (criptografado). É o que grava o cookie novo que o Roblox devolveu numa
    /// resposta (`api::cookie_rotation`): se a conta já ganhou outro cookie
    /// nesse meio-tempo (novo login, refresh), o da resposta velha não passa
    /// por cima. Marca `valid = true`: o Roblox acabou de entregar sessão nova.
    pub fn replace_token_if(
        &self,
        user_id: i64,
        old_token: &str,
        new_token: &str,
    ) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        let Some(account) = accounts
            .iter_mut()
            .find(|a| a.user_id == user_id && a.security_token == old_token)
        else {
            return Ok(false);
        };
        account.security_token = new_token.to_string();
        account.valid = true;
        self.save_locked(&accounts)?;
        Ok(true)
    }

    /// Novo login da conta cuja sessão morreu ("Fazer login de novo"): troca o
    /// cookie pelo do login e marca a sessão válida, sem tocar no resto (grupo,
    /// campos, senha). Quem chama garante que o cookie é **desta** conta. Devolve
    /// `false` quando a conta não existe.
    /// `typed_password`: a senha que estava no campo quando o login deu certo —
    /// ela passa a ser a guardada (a anterior vai para o histórico).
    pub fn relogin(&self, user_id: i64, new_token: &str, typed_password: Option<&str>) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        let Some(account) = accounts.iter_mut().find(|a| a.user_id == user_id) else {
            return Ok(false);
        };
        account.security_token = new_token.to_string();
        account.valid = true;
        if let Some(password) = typed_password {
            account.replace_password(password);
        }
        self.save_locked(&accounts)?;
        Ok(true)
    }

    /// Grava o `valid` da conta (o ponto vermelho de sessão inválida). Só
    /// regrava o arquivo quando o valor muda — conferir 50 contas boas não pode
    /// virar 50 gravações. Devolve `true` quando mudou.
    pub fn set_valid(&self, user_id: i64, valid: bool) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        let Some(account) = accounts.iter_mut().find(|a| a.user_id == user_id) else {
            return Ok(false);
        };
        if account.valid == valid {
            return Ok(false);
        }
        account.valid = valid;
        self.save_locked(&accounts)?;
        Ok(true)
    }

    /// Marca (`true`, com a hora) ou limpa (`false`) a verificação "confirme que
    /// é humano" que o Roblox pediu na última sessão da conta. Devolve `true`
    /// quando mudou algo.
    pub fn set_human_check(&self, user_id: i64, pending: bool) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        let Some(account) = accounts.iter_mut().find(|a| a.user_id == user_id) else {
            return Ok(false);
        };
        if account.human_check_at.is_some() == pending {
            return Ok(false);
        }
        account.human_check_at = pending.then(|| chrono::Utc::now().to_rfc3339());
        self.save_locked(&accounts)?;
        Ok(true)
    }

    /// Limpa a marca de verificação humana das contas que estão dentro de um
    /// jogo agora (o monitor passa aqui a cada 2 s). Devolve as que tinham
    /// marca; sem nenhuma, não grava nada.
    pub fn clear_human_checks(&self, user_ids: &[i64]) -> Result<Vec<i64>, String> {
        if user_ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut accounts = self.lock_accounts()?;
        let mut cleared = Vec::new();
        for account in accounts.iter_mut() {
            if account.human_check_at.is_some() && user_ids.contains(&account.user_id) {
                account.human_check_at = None;
                cleared.push(account.user_id);
            }
        }
        if !cleared.is_empty() {
            self.save_locked(&accounts)?;
        }
        Ok(cleared)
    }

    /// Marca que a conta **foi usada agora**. Chamado no sucesso do launch (app,
    /// botting e web server): sem isso `last_use` só era escrito ao criar ou
    /// re-adicionar a conta, e a coluna "3d"/"2mo" da lista media idade do
    /// cadastro em vez de inatividade de jogo. Devolve `false` quando não existe
    /// conta com esse id — lançar uma conta que saiu da lista não é erro.
    pub fn mark_used(&self, user_id: i64) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;

        let Some(account) = accounts.iter_mut().find(|a| a.user_id == user_id) else {
            return Ok(false);
        };
        account.last_use = Utc::now();
        // Abriu: o resultado guardado de ANTES deste launch deixa de valer (dono, 03/12/2026). O lido pela
        // consulta deste mesmo launch (há menos de `LAUNCH_CHECK_FRESH`) fica: apagar faria o próximo launch
        // gravar de novo o mesmo resultado (auditoria, 03/12/2026). Esta gravação já acontece pelo `last_use`.
        let fresh = account.last_check.as_ref().and_then(|c| DateTime::parse_from_rfc3339(&c.at).ok()).is_some_and(|at| {
            Utc::now().signed_duration_since(at.with_timezone(&Utc)) < LAUNCH_CHECK_FRESH
        });
        if !fresh {
            account.last_check = None;
        }

        self.save_locked(&accounts)?;
        Ok(true)
    }

    /// Guarda a moderação lida agora como o último resultado da conferência da
    /// conta (com a hora), para a lista mostrá-lo depois de fechar e abrir o app.
    /// Só mostra: nada do launch lê isto (regra nº 1). `false` = conta não existe.
    pub fn save_check_moderation(&self, user_id: i64, moderation: serde_json::Value) -> Result<bool, String> {
        let clean = moderation.get("state").and_then(|v| v.as_str()) == Some("clean");
        self.save_check(user_id, clean, |check| &mut check.moderation, moderation)
    }

    /// Como `save_check_moderation`, para a situação da conta ("Account status").
    pub fn save_check_standing(&self, user_id: i64, standing: serde_json::Value) -> Result<bool, String> {
        let good = standing.get("status").and_then(|v| v.as_str()) == Some("all_good");
        self.save_check(user_id, good, |check| &mut check.standing, standing)
    }

    fn save_check(
        &self,
        user_id: i64,
        all_good: bool,
        field: fn(&mut SavedCheck) -> &mut Option<serde_json::Value>,
        value: serde_json::Value,
    ) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        let Some(account) = accounts.iter_mut().find(|a| a.user_id == user_id) else {
            return Ok(false);
        };
        // Tudo certo e nada guardado: não há o que mostrar, e a consulta de antes do launch
        // passa por aqui — sem gravação a mais no launch.
        if all_good && account.last_check.is_none() {
            return Ok(false);
        }
        // O mesmo resultado de novo (conta advertida, conferida a cada launch): não regrava.
        if let Some(saved) = account.last_check.as_mut() {
            if field(saved).as_ref() == Some(&value) {
                // Só a hora, em memória: o `mark_used` do launch grava logo depois (e assim não apaga
                // o resultado como "de antes deste launch" quando os launches estão a mais de 10 min).
                saved.at = Utc::now().to_rfc3339();
                return Ok(false);
            }
        }
        let mut check = account.last_check.take().unwrap_or_default();
        check.at = Utc::now().to_rfc3339();
        *field(&mut check) = Some(value);
        account.last_check = Some(check);
        self.save_locked(&accounts)?;
        Ok(true)
    }

    /// `mark_used` para quem passa a toda hora (cliente aberto pelo site, presença
    /// "em jogo"): só grava quando a última marca é mais velha que `min_age` —
    /// conferir de 5 em 5 s não pode virar uma gravação do arquivo a cada vez.
    /// Devolve `true` quando marcou.
    pub fn mark_used_if_stale(&self, user_id: i64, min_age: chrono::Duration) -> Result<bool, String> {
        let mut accounts = self.lock_accounts()?;
        let Some(account) = accounts.iter_mut().find(|a| a.user_id == user_id) else {
            return Ok(false);
        };
        let now = Utc::now();
        if now - account.last_use < min_age {
            return Ok(false);
        }
        account.last_use = now;
        self.save_locked(&accounts)?;
        Ok(true)
    }

    /// Põe os `user_ids` dados primeiro, nessa ordem, e as outras contas
    /// depois, na ordem em que estavam. Ids desconhecidos são ignorados; lista
    /// vazia (de contas ou de ids) não grava nada.
    pub fn reorder(&self, user_ids: &[i64]) -> Result<(), String> {
        if user_ids.is_empty() {
            return Ok(());
        }
        let mut accounts = self.lock_accounts()?;
        if accounts.is_empty() {
            return Ok(());
        }
        let mut rest = accounts.clone();
        let mut next = Vec::with_capacity(rest.len());
        for id in user_ids {
            if let Some(index) = rest.iter().position(|a| a.user_id == *id) {
                next.push(rest.remove(index));
            }
        }
        next.append(&mut rest);
        self.commit_locked(&mut accounts, next)?;
        Ok(())
    }

    /// Renomeia um grupo: toda conta com `Group == from` passa a `to`, numa
    /// gravação só. Se `to` já existe, as contas **se juntam** a ele (a tela
    /// pede confirmação antes). Devolve quantas contas mudaram.
    ///
    /// O grupo `Default` não se renomeia: ele é o grupo implícito (vazio no
    /// arquivo), e "renomeá-lo" seria mover todas as contas sem grupo.
    pub fn rename_group(&self, from: &str, to: &str) -> Result<usize, String> {
        let to = to.trim();
        if to.is_empty() {
            return Err("Group name cannot be empty".to_string());
        }
        if is_default_group_name(from) {
            return Err("The Default group cannot be renamed".to_string());
        }
        if from == to {
            return Ok(0);
        }

        let mut accounts = self.lock_accounts()?;
        let mut next = accounts.clone();
        let mut renamed = 0usize;
        for account in next.iter_mut().filter(|a| a.group == from) {
            account.group = to.to_string();
            renamed += 1;
        }
        if renamed == 0 {
            return Ok(0);
        }
        self.commit_locked(&mut accounts, next)?;
        Ok(renamed)
    }

    /// Lê um arquivo **não cifrado**: o JSON das contas (com ou sem BOM) ou,
    /// não sendo JSON, o arquivo inteiro embrulhado no DPAPI pelo app C# (v3).
    fn decode_plain_or_legacy_accounts(bytes: &[u8]) -> Result<Vec<Account>, String> {
        let without_bom = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
        if let Ok(accounts) = Self::parse_accounts_json(without_bom) {
            return Ok(accounts);
        }
        crypto::try_decrypt_legacy_dpapi(bytes)
            .and_then(|inner| Self::parse_accounts_json(&inner).ok())
            .ok_or_else(|| {
                "Invalid account data format (failed plaintext and legacy DPAPI decode)".to_string()
            })
    }

    /// Lê um arquivo que a pessoa escolheu importar. Cifrado: com senha, só
    /// ela (aparada); sem senha, os segredos **deste** app (sessão e `.key`) —
    /// é o caso de uma cópia deste mesmo cofre. Nada abre: o código que faz a
    /// tela pedir a senha.
    fn decode_accounts_for_import(
        &self,
        bytes: &[u8],
        password: Option<&str>,
    ) -> Result<Vec<Account>, String> {
        if bytes.is_empty() {
            return Ok(Vec::new());
        }
        if !crypto::is_encrypted(bytes) {
            return Self::decode_plain_or_legacy_accounts(bytes);
        }
        let plain = match password {
            Some(password) => crypto::decrypt(bytes, &crypto::hash_password(password.trim()))
                .map_err(|_| "Import password is incorrect".to_string())?,
            None => self
                .own_secret_hashes()?
                .iter()
                .find_map(|hash| crypto::decrypt(bytes, hash).ok())
                .ok_or_else(|| IMPORT_PASSWORD_REQUIRED.to_string())?,
        };
        Self::parse_accounts_json(&plain)
    }

    /// Hashes que este app pode ter usado para cifrar um vault: o da sessão atual
    /// e o da chave mestra em disco. Nunca vaza a chave — só o hash derivado, que
    /// é o que `crypto::decrypt` consome.
    fn own_secret_hashes(&self) -> Result<Vec<Vec<u8>>, String> {
        // no máximo dois: o da sessão e o da chave mestra
        let mut hashes = Vec::<Vec<u8>>::with_capacity(2);
        {
            let session = self.session.lock().map_err(|e| e.to_string())?;
            if let Some(session) = session.as_ref() {
                hashes.push(session.password_hash.clone());
            }
        }
        if let Some(recovered) = crate::data::vault_key::load_master_key(&self.vault_key_path()) {
            let hash = crate::data::vault_key::master_password_hash(&recovered.master);
            if hashes.iter().all(|known| *known != hash) {
                hashes.push(hash);
            }
        }
        Ok(hashes)
    }

    /// A lista de contas de um JSON já aberto.
    fn parse_accounts_json(bytes: &[u8]) -> Result<Vec<Account>, String> {
        serde_json::from_slice(bytes).map_err(|e| format!("Failed to parse account JSON: {e}"))
    }

    /// "Import Old Account Data": junta as contas de um `AccountData.json`
    /// (de outra instalação, do app antigo ou um export) às daqui.
    ///
    /// - `UserID` ≤ 0 e repetições dentro do arquivo são puladas (a repetição
    ///   é mesclada na primeira cópia, e a última vence);
    /// - conta que já existe é mesclada por `merged_with_import`: as
    ///   credenciais nunca se perdem (senha vazia não apaga, a guardada vai
    ///   para o histórico);
    /// - no fim, duplicatas da lista saem sem perder senha.
    pub fn import_old_account_data(
        &self,
        bytes: &[u8],
        password: Option<&str>,
    ) -> Result<OldAccountImportSummary, String> {
        // Decifrar (Argon2) antes de travar a lista.
        let decoded = self.decode_accounts_for_import(bytes, password)?;
        let mut summary = OldAccountImportSummary {
            total: decoded.len(),
            added: 0,
            replaced: 0,
            skipped: 0,
        };

        let mut incoming: Vec<Account> = Vec::new();
        let mut position_of: HashMap<i64, usize> = HashMap::new();
        for account in decoded {
            if account.user_id <= 0 {
                summary.skipped += 1;
                continue;
            }
            match position_of.get(&account.user_id) {
                Some(&at) => {
                    summary.skipped += 1;
                    incoming[at] = incoming[at].merged_with_import(account);
                }
                None => {
                    position_of.insert(account.user_id, incoming.len());
                    incoming.push(account);
                }
            }
        }

        let mut accounts = self.lock_accounts()?;
        let mut next = accounts.clone();
        for account in incoming {
            match next.iter().position(|a| a.user_id == account.user_id) {
                Some(at) => {
                    next[at] = next[at].merged_with_import(account);
                    summary.replaced += 1;
                }
                None => {
                    next.push(account);
                    summary.added += 1;
                }
            }
        }
        dedupe_keeping_passwords(&mut next);

        if summary.added + summary.replaced > 0 {
            self.commit_locked(&mut accounts, next)?;
        }
        Ok(summary)
    }

    /// As contas cifradas com uma senha escolhida **agora** (ideia 38).
    ///
    /// Existe porque o backup sem Pass Lock não protege nem viaja: o zip leva o
    /// `AccountData.key`, cujo embrulho `device` é só o hash de
    /// `COMPUTERNAME|USERNAME`, e o DPAPI não abre em outro PC. Este arquivo
    /// depende só da senha.
    ///
    /// **Nada de formato novo:** o JSON é o mesmo que `save_locked` grava, e a
    /// cifra é a mesma do vault (`crypto::encrypt` com `sha512(senha.trim())`,
    /// Argon2i + XSalsa20-Poly1305, `RAM_HEADER`). É exatamente o que
    /// `decode_accounts_for_import` abre quando o usuário digita a senha, então o
    /// import que já existe ("Import AccountData.json") lê o arquivo em qualquer
    /// instalação. Não grava nada no vault nem mexe na sessão.
    pub fn export_with_password(&self, password: &str) -> Result<Vec<u8>, String> {
        let password = password.trim();
        if password.chars().count() < MIN_EXPORT_PASSWORD_CHARS {
            return Err(format!(
                "The export password must be at least {MIN_EXPORT_PASSWORD_CHARS} characters"
            ));
        }
        // Snapshot e lock solto **antes** do Argon2: derivar a chave com o lock de
        // contas seguro travaria toda gravação (Auto Rejoin, launch) enquanto isso.
        let json = self.export_snapshot_json()?;
        crypto::encrypt(&json, &crypto::hash_password(password))
            .map_err(|e| format!("Failed to encrypt the export: {}", e))
    }

    /// As contas **sem** senha (pedido do dono, 13/11/2026): o `AccountData.json`
    /// em texto puro — exatamente o JSON que `export_with_password` cifra, e que
    /// o "Import Old Account Data" lê sem pedir senha (`decode_plain_or_legacy_accounts`).
    /// Quem pega o arquivo leva as contas (cookies e senhas guardadas); a tela
    /// avisa em vermelho e pede confirmação antes de chamar isto. Não grava
    /// nada no vault nem mexe na chave do aparelho.
    pub fn export_without_password(&self) -> Result<Vec<u8>, String> {
        Ok(self.export_snapshot_json()?.into_bytes())
    }

    /// O conteúdo dos dois exports: a lista inteira, na ordem da lista, no JSON
    /// que `save_locked` grava. Recusa store que não carregou e lista vazia
    /// (store trancado tem lista vazia).
    fn export_snapshot_json(&self) -> Result<String, String> {
        if self.load_failed.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(
                "Account file could not be loaded; there is nothing reliable to export.".to_string(),
            );
        }
        let accounts = self.get_all()?;
        if accounts.is_empty() {
            return Err("There are no accounts to export.".to_string());
        }
        serde_json::to_string_pretty(&accounts)
            .map_err(|e| format!("Failed to serialize accounts: {}", e))
    }

    /// Abre o `AccountData.json` de um backup **sem gravar nada**, para a
    /// restauração juntar as credenciais de agora nele (ver
    /// [`merge_restored_accounts`]). Tenta, nesta ordem, a chave que veio no zip
    /// (é ela que fica em disco depois de restaurar) e os segredos deste app
    /// (sessão e `.key` em disco). `None` quando nada abre: aí a restauração não
    /// mexe nas contas, porque sem ler o backup não dá para saber que senha de
    /// agora ele trocaria por uma antiga.
    pub fn open_backup_vault(
        &self,
        vault: &[u8],
        key_file: Option<&[u8]>,
    ) -> Option<OpenedBackupVault> {
        if !crypto::is_encrypted(vault) {
            return Self::decode_plain_or_legacy_accounts(vault)
                .ok()
                .map(|accounts| OpenedBackupVault {
                    accounts,
                    secret: None,
                });
        }
        let mut candidates: Vec<Vec<u8>> = Vec::with_capacity(3);
        if let Some(recovered) = key_file.and_then(crate::data::vault_key::load_master_key_from_bytes) {
            candidates.push(crate::data::vault_key::master_password_hash(&recovered.master));
        }
        for hash in self.own_secret_hashes().ok().unwrap_or_default() {
            if !candidates.contains(&hash) {
                candidates.push(hash);
            }
        }
        candidates.into_iter().find_map(|hash| {
            let plain = crypto::decrypt(vault, &hash).ok()?;
            let accounts = Self::parse_accounts_json(&plain).ok()?;
            // A chave que cifra o resultado é derivada **aqui** (Argon2), fora da
            // trava de gravação: dentro dela fica só a cifra, que é rápida.
            let sealer = SessionKey::from_hash(hash, VaultSecret::UserPassword, None).ok()?;
            Some(OpenedBackupVault {
                accounts,
                secret: Some(sealer),
            })
        })
    }

    /// As contas de **agora**, para a restauração preservar as credenciais delas.
    ///
    /// Com a memória fresca (nenhuma restauração esperando reinício) é a lista em
    /// memória — toda mudança grava antes de trocá-la, então ela é o arquivo. Com
    /// a memória velha (outra restauração já trocou o arquivo e trancou a
    /// gravação), é o arquivo em disco, que é o que o backup de segurança guarda;
    /// se ele não abrir, a memória (que ainda é mais nova que qualquer backup).
    pub fn accounts_for_restore(&self, memory_is_fresh: bool) -> Result<Vec<Account>, String> {
        let memory = self.get_all()?;
        // Memória vazia com arquivo em disco (cofre ainda trancado, por ex.): o
        // arquivo é a única fonte das contas de agora.
        if !memory_is_fresh || memory.is_empty() {
            if let Ok(Some(bytes)) = self.read_vault_file() {
                if bytes.is_empty() {
                    return Ok(Vec::new());
                }
                if let Some(opened) = self.open_backup_vault(&bytes, None) {
                    return Ok(opened.accounts);
                }
            }
        }
        Ok(memory)
    }
}

/// O `AccountData.json` de um backup, já aberto (ver
/// [`AccountStore::open_backup_vault`]).
pub struct OpenedBackupVault {
    pub accounts: Vec<Account>,
    /// A chave derivada do hash que abriu o arquivo (`None` = texto puro). A
    /// versão com as credenciais de agora é cifrada com ela, para abrir com o
    /// mesmo segredo.
    secret: Option<SessionKey>,
}

impl OpenedBackupVault {
    /// O arquivo a gravar no lugar do do backup: `accounts` no mesmo JSON que
    /// `save_locked` grava, cifrado com o mesmo segredo que abriu o do backup
    /// (texto puro continua texto puro, como era no backup).
    pub fn seal(&self, accounts: &[Account]) -> Result<Vec<u8>, String> {
        let json = serde_json::to_string_pretty(accounts)
            .map_err(|e| format!("Failed to serialize accounts: {e}"))?;
        match self.secret.as_ref() {
            Some(sealer) => sealer.encrypt(&json),
            None => Ok(json.into_bytes()),
        }
    }
}

/// O que a restauração fez (ou fará) com as contas, para a confirmação e o
/// relatório.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRestoreSummary {
    /// Contas nos dois lados cuja senha guardada de agora difere da do backup:
    /// a de agora continua a guardada e a do backup vai para o histórico.
    pub passwords_kept: usize,
    /// Contas que existem agora e não no backup: ficam.
    pub accounts_kept: usize,
    /// Contas que só existem no backup: voltam.
    pub accounts_back: usize,
}

/// As contas de um backup restaurado com as credenciais de agora por cima
/// (e2e da PRO, 21/11/2026: restaurar o backup de 28/10 voltou 13 contas para a
/// senha de outubro e tirou uma conta cuja senha acabara de ser trocada no
/// Roblox; para conta criada pelo app, sem e-mail, a senha de agora só ficava no
/// backup de segurança). Regra: **restaurar nunca deixa uma senha de agora só no
/// backup de segurança**.
/// - conta nos dois lados: os dados do backup, as credenciais de agora
///   ([`Account::merged_with_restored`]);
/// - conta só no backup: volta como estava;
/// - conta só agora: fica, no fim da lista (apagá-la é decisão da pessoa, com o
///   "Undo" da remoção, não efeito colateral de restaurar).
pub fn merge_restored_accounts(
    current: &[Account],
    restored: Vec<Account>,
) -> (Vec<Account>, AccountRestoreSummary) {
    let mut summary = AccountRestoreSummary::default();
    let mut merged: Vec<Account> = Vec::with_capacity(restored.len() + current.len());
    let mut seen: HashSet<i64> = HashSet::new();
    for account in restored {
        seen.insert(account.user_id);
        match current.iter().find(|c| c.user_id == account.user_id) {
            Some(now) => {
                if !now.password.is_empty() && now.password != account.password {
                    summary.passwords_kept += 1;
                }
                merged.push(now.merged_with_restored(account));
            }
            None => {
                summary.accounts_back += 1;
                merged.push(account);
            }
        }
    }
    for now in current {
        if !seen.contains(&now.user_id) {
            summary.accounts_kept += 1;
            merged.push(now.clone());
        }
    }
    dedupe_keeping_passwords(&mut merged);
    (merged, summary)
}

/// Tira as duplicatas de `UserID` (fica a primeira cópia). As senhas da cópia
/// que sai não somem: viram a guardada se a que fica não tem nenhuma, e senão
/// vão para as vagas livres do histórico. O `retain` de antes as jogava fora.
fn dedupe_keeping_passwords(accounts: &mut Vec<Account>) {
    let mut first_by_user_id: HashMap<i64, usize> = HashMap::new();
    let mut kept: Vec<Account> = Vec::with_capacity(accounts.len());
    for account in accounts.drain(..) {
        match first_by_user_id.get(&account.user_id).copied() {
            Some(idx) => {
                let Account {
                    password,
                    password_history,
                    ..
                } = account;
                let target = &mut kept[idx];
                if target.password.is_empty() {
                    target.replace_password(&password);
                }
                target.keep_older_passwords(std::iter::once(password).chain(password_history));
            }
            None => {
                first_by_user_id.insert(account.user_id, kept.len());
                kept.push(account);
            }
        }
    }
    *accounts = kept;
}

/// `set_password(None)` não conseguiu criar o `.key`: a senha continua valendo.
fn password_still_in_use_message(key_path: &std::path::Path) -> String {
    format!(
        "Removing the password failed: the account key file ({}) could not be created, so the \
         password is still in use.",
        key_path.display()
    )
}

/// O grupo implícito: `Default` no modelo, vazio na tela antiga.
pub fn is_default_group_name(group: &str) -> bool {
    let group = group.trim();
    group.is_empty() || group == "Default"
}

/// Mínimo da senha do export protegido — o mesmo do Pass Lock.
pub const MIN_EXPORT_PASSWORD_CHARS: usize = 8;

#[cfg(test)]
mod tests {
    use super::*;

    /// Uma pasta temporária só deste teste, apagada no fim (cofre, `.key`,
    /// `.bak` e temporários juntos).
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let clock = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos());
            let dir = std::env::temp_dir().join(format!("ram-store-{tag}-{clock}-{n}"));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn vault(&self) -> PathBuf {
            self.0.join("AccountData.json")
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Um arquivo do app C# (v3): `null` em quase tudo, a grafia antiga
    /// `BrowserTrackerId` e a data com sete casas.
    const CSHARP_FILE: &str = r#"[
      {"Valid":true,"SecurityToken":"_|WARNING:-legacy-cookie","Username":"legacy_user",
       "LastUse":"2021-03-04T05:06:07.1234567","Alias":null,"Description":null,"Password":null,
       "Group":null,"UserID":321,"Fields":null,"LastAttemptedRefresh":null,"BrowserTrackerId":"777"}
    ]"#;

    #[test]
    fn a_plain_file_from_the_csharp_app_loads_with_its_nulls_and_ends_up_encrypted() {
        let dir = Scratch::new("csharp");
        fs::write(dir.vault(), CSHARP_FILE).unwrap();
        let store = AccountStore::new(dir.vault());
        store.load().expect("the old file loads");

        let accounts = store.get_all().unwrap();
        assert_eq!(accounts.len(), 1);
        let a = &accounts[0];
        assert_eq!((a.user_id, a.username.as_str()), (321, "legacy_user"));
        assert_eq!((a.alias.as_str(), a.password.as_str(), a.group.as_str()), ("", "", "Default"));
        assert_eq!(a.browser_tracker_id, "777");
        assert!(a.fields.is_empty());

        assert!(crypto::is_encrypted(&fs::read(dir.vault()).unwrap()), "migrated on load");
        assert_eq!(fs::read(dir.vault().with_extension("json.bak")).unwrap(), CSHARP_FILE.as_bytes());
    }

    #[test]
    fn an_encrypted_export_and_a_plain_one_both_come_back_through_the_import() {
        let source_dir = Scratch::new("export-src");
        let source = AccountStore::new(source_dir.vault());
        source.load().unwrap();
        let mut a = Account::new("cookie-a".into(), "exported".into(), 4001);
        a.replace_password("pw-a");
        source.add(a).unwrap();
        let protected = source.export_with_password("export-password-1").unwrap();
        let plain = source.export_without_password().unwrap();

        let target_dir = Scratch::new("export-dst");
        let target = AccountStore::new(target_dir.vault());
        target.load().unwrap();
        assert_eq!(
            target.import_old_account_data(&protected, None).unwrap_err(),
            IMPORT_PASSWORD_REQUIRED
        );
        let summary = target.import_old_account_data(&protected, Some("export-password-1")).unwrap();
        assert_eq!((summary.total, summary.added), (1, 1));
        let summary = target.import_old_account_data(&plain, None).unwrap();
        assert_eq!((summary.total, summary.replaced), (1, 1));
        assert_eq!(target.get_all().unwrap()[0].password, "pw-a");
    }

    #[test]
    fn nothing_is_written_while_the_vault_is_locked_or_after_a_failed_read() {
        let dir = Scratch::new("refuse");
        let locked = crypto::encrypt("[]", &crypto::hash_password("vault-password")).unwrap();
        fs::write(dir.vault(), &locked).unwrap();

        // Cofre trancado: o load falha e nada grava por cima.
        let store = AccountStore::new(dir.vault());
        assert!(store.load().is_err());
        assert!(store.add(Account::new("c".into(), "u".into(), 1)).is_err());
        assert!(store.save().is_err());
        assert_eq!(fs::read(dir.vault()).unwrap(), locked);

        // Sem sessão e sem `load()`: gravar por cima de um cofre cifrado também
        // é recusado (seria trocar as contas por uma lista vazia).
        let fresh = AccountStore::new(dir.vault());
        let err = fresh.add(Account::new("c".into(), "u".into(), 1)).unwrap_err();
        assert_eq!(err, "Accounts are locked; unlock them before making changes.");
        assert_eq!(fs::read(dir.vault()).unwrap(), locked);

        // Arquivo ilegível: idem.
        fs::write(dir.vault(), b"\x01\x02 not json").unwrap();
        let broken = AccountStore::new(dir.vault());
        assert!(broken.load().is_err());
        let err = broken.save().unwrap_err();
        assert!(err.starts_with("Account file could not be loaded; refusing to overwrite it."), "{err}");
        assert_eq!(fs::read(dir.vault()).unwrap(), b"\x01\x02 not json");
    }

    #[test]
    fn removing_the_password_goes_back_to_the_device_key() {
        let dir = Scratch::new("pw-off");
        let store = AccountStore::new(dir.vault());
        store.load().unwrap();
        store.add(Account::new("c".into(), "u".into(), 5)).unwrap();
        store.set_password(Some("a long password")).unwrap();
        assert!(!dir.vault().with_extension("key").exists());

        store.set_password(None).unwrap();
        assert!(!store.has_user_password().unwrap());
        let reopened = AccountStore::new(dir.vault());
        reopened.load().expect("opens with the device key, no password asked");
        assert_eq!(reopened.get_all().unwrap()[0].user_id, 5);
    }

    #[test]
    fn a_write_that_fails_leaves_the_previous_file_whole() {
        let dir = Scratch::new("atomic");
        let store = AccountStore::new(dir.vault());
        store.load().unwrap();
        store.add(Account::new("c".into(), "u".into(), 6)).unwrap();
        let before = fs::read(dir.vault()).unwrap();
        assert!(!dir.vault().with_extension("json.tmp").exists());

        // Uma pasta no lugar do temporário faz a gravação falhar antes da troca.
        fs::create_dir(dir.vault().with_extension("json.tmp")).unwrap();
        assert!(store.add(Account::new("c".into(), "u".into(), 7)).is_err());
        assert_eq!(fs::read(dir.vault()).unwrap(), before, "the vault on disk is untouched");
        // B01 §5 (05/12/2026): a mudança fica pendente em memória e a próxima
        // gravação boa a leva ao disco — nunca um arquivo pela metade.
        assert_eq!(store.get_all().unwrap().len(), 2, "the change waits in memory");
        fs::remove_dir(dir.vault().with_extension("json.tmp")).unwrap();
        store.save().unwrap();
        let reopened = AccountStore::new(dir.vault());
        reopened.load().unwrap();
        assert_eq!(reopened.get_all().unwrap().len(), 2, "the retry wrote the pending change");
    }
}

/// Conta principal: no máximo uma, gravada no `Fields` da própria conta.
#[cfg(test)]
mod main_account_tests {
    use super::*;

    fn store_in(tag: &str) -> (PathBuf, AccountStore) {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let clock = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!("ram-main-account-{tag}-{clock}-{n}"));
        fs::create_dir_all(&dir).unwrap();
        let store = AccountStore::new(dir.join("AccountData.json"));
        (dir, store)
    }

    fn three(store: &AccountStore) {
        for id in 1..=3 {
            let mut a = Account::new(format!("COOKIE-{id}"), format!("alt{id}"), id);
            a.replace_password(&format!("pw-{id}"));
            store.add(a).unwrap();
        }
    }

    fn mains(store: &AccountStore) -> Vec<i64> {
        store.get_all().unwrap().iter().filter(|a| a.is_main()).map(|a| a.user_id).collect()
    }

    #[test]
    fn setting_a_main_account_clears_the_previous_one() {
        let (dir, store) = store_in("unique");
        three(&store);
        assert_eq!(store.main_account_id().unwrap(), None);
        assert!(store.set_main_account(Some(2)).unwrap());
        assert_eq!(mains(&store), vec![2]);
        assert!(store.set_main_account(Some(3)).unwrap());
        assert_eq!(mains(&store), vec![3]);
        assert_eq!(store.main_account_id().unwrap(), Some(3));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn none_clears_every_main_and_an_unknown_id_changes_nothing() {
        let (dir, store) = store_in("clear");
        three(&store);
        store.set_main_account(Some(1)).unwrap();
        assert!(!store.set_main_account(Some(404)).unwrap());
        assert_eq!(mains(&store), vec![1]);
        assert!(store.set_main_account(None).unwrap());
        assert!(mains(&store).is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_main_mark_survives_save_and_load_and_credentials_are_untouched() {
        let (dir, store) = store_in("reload");
        three(&store);
        store.set_main_account(Some(2)).unwrap();
        let reloaded = AccountStore::new(store.file_path.clone());
        reloaded.load().unwrap();
        assert_eq!(reloaded.main_account_id().unwrap(), Some(2));
        let a = reloaded.get_all().unwrap().into_iter().find(|a| a.user_id == 2).unwrap();
        assert_eq!(a.security_token, "COOKIE-2");
        assert_eq!(a.password, "pw-2");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_stale_screen_edit_cannot_move_the_main_mark() {
        let (dir, store) = store_in("stale");
        three(&store);
        store.set_main_account(Some(1)).unwrap();
        // A tela tinha uma cópia velha da conta 2 com a marca ligada e da 1 sem.
        let mut two = store.get_all().unwrap().into_iter().find(|a| a.user_id == 2).unwrap();
        two.mark_main(true);
        store.update_keeping_credentials(two).unwrap();
        let mut one = store.get_all().unwrap().into_iter().find(|a| a.user_id == 1).unwrap();
        one.mark_main(false);
        store.update_keeping_credentials(one).unwrap();
        assert_eq!(mains(&store), vec![1]);
        let _ = fs::remove_dir_all(dir);
    }
}

/// Posição por conta na grade (`GridSlot`, `GridOutside`, `GridFill`): só
/// `set_account_window_placement` grava. Uma cópia velha da tela que volta pelo
/// `update_account` não pode apagá-las nem inventá-las (auditoria da onda 0).
#[cfg(test)]
mod grid_placement_stale_screen_tests {
    use super::*;

    fn store_in(tag: &str) -> (PathBuf, AccountStore) {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let clock = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!("ram-grid-stale-{tag}-{clock}-{n}"));
        fs::create_dir_all(&dir).unwrap();
        let store = AccountStore::new(dir.join("AccountData.json"));
        (dir, store)
    }

    fn stored(store: &AccountStore, id: i64) -> Account {
        store.get_all().unwrap().into_iter().find(|a| a.user_id == id).unwrap()
    }

    #[test]
    fn a_stale_screen_edit_cannot_drop_the_grid_choices() {
        let (dir, store) = store_in("drop");
        let mut a = Account::new("COOKIE-1".into(), "alt1".into(), 1);
        a.set_field("GridSlot".into(), "3".into());
        a.set_field("GridOutside".into(), "true".into());
        a.set_field("GridFill".into(), "true".into());
        store.add(a).unwrap();
        // A tela tinha a conta de antes da escolha: sem nenhum dos três campos.
        let mut stale = stored(&store, 1);
        stale.remove_field("GridSlot");
        stale.remove_field("GridOutside");
        stale.remove_field("GridFill");
        stale.alias = "renamed".into();
        assert!(store.update_keeping_credentials(stale).unwrap());
        let now = stored(&store, 1);
        assert_eq!(now.alias, "renamed", "the screen edit itself is kept");
        assert_eq!(now.get_field("GridSlot").map(String::as_str), Some("3"));
        assert_eq!(now.get_field("GridOutside").map(String::as_str), Some("true"));
        assert_eq!(now.get_field("GridFill").map(String::as_str), Some("true"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_stale_screen_edit_cannot_add_or_change_grid_choices() {
        let (dir, store) = store_in("add");
        let mut a = Account::new("COOKIE-2".into(), "alt2".into(), 2);
        a.set_field("GridSlot".into(), "1".into());
        store.add(a).unwrap();
        let mut stale = stored(&store, 2);
        stale.set_field("GridSlot".into(), "9".into());
        stale.set_field("GridOutside".into(), "true".into());
        stale.set_field("GridFill".into(), "true".into());
        stale.set_field("Note".into(), "kept".into());
        store.update_keeping_credentials(stale).unwrap();
        let now = stored(&store, 2);
        assert_eq!(now.get_field("GridSlot").map(String::as_str), Some("1"));
        assert_eq!(now.get_field("GridOutside"), None);
        assert_eq!(now.get_field("GridFill"), None);
        assert_eq!(now.get_field("Note").map(String::as_str), Some("kept"), "other fields still come from the screen");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_protected_list_names_the_fields_the_grid_writes() {
        for key in [crate::GRID_SLOT_FIELD, crate::GRID_OUTSIDE_FIELD, crate::GRID_FILL_FIELD, MAIN_ACCOUNT_FIELD] {
            assert!(BACKEND_OWNED_FIELDS.contains(&key), "{key}");
        }
    }
}

/// Decisões da reescrita do B01 (spec, "Decisões (17/11/2026)") que mudam o
/// store. Cada teste falhava com o comportamento de antes.
#[cfg(test)]
mod b01_decision_tests {
    use super::*;

    fn store_in(tag: &str) -> (PathBuf, AccountStore) {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let clock = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!("ram-b01-decision-{tag}-{clock}-{n}"));
        fs::create_dir_all(&dir).unwrap();
        let store = AccountStore::new(dir.join("AccountData.json"));
        (dir, store)
    }

    /// D1: o Quick Add por nome de uma conta já salva manda cookie vazio; o
    /// cookie guardado (e a sessão válida) ficam.
    #[test]
    fn d1_an_empty_cookie_never_replaces_the_saved_one() {
        let (dir, store) = store_in("d1");
        let mut saved = Account::new("LIVE-COOKIE".into(), "alt".into(), 9);
        saved.replace_password("kept-pw");
        store.add(saved).unwrap();

        store.add(Account::new(String::new(), "alt_renamed".into(), 9)).unwrap();
        let a = store.get_all().unwrap().remove(0);
        assert_eq!(a.security_token, "LIVE-COOKIE");
        assert!(a.valid);
        assert_eq!(a.password, "kept-pw");
        assert_eq!(a.username, "alt_renamed");

        // Um cookie de verdade continua trocando o guardado.
        store.add(Account::new("NEWER".into(), "alt".into(), 9)).unwrap();
        assert_eq!(store.get_all().unwrap()[0].security_token, "NEWER");
        let _ = fs::remove_dir_all(dir);
    }

    /// D4: a mudança acontece sobre a conta guardada, dentro do lock: o que
    /// outra gravação pôs ali (aqui, o cookie novo) não é desfeito.
    #[test]
    fn d4_update_with_changes_the_stored_record_in_place() {
        let (dir, store) = store_in("d4");
        store.add(Account::new("OLD".into(), "alt".into(), 3)).unwrap();
        let stale_copy = store.get_all().unwrap().remove(0);
        assert!(store.replace_token_if(3, "OLD", "ROTATED").unwrap());

        let changed = store
            .update_with(3, |a| a.replace_password("new-pw"))
            .unwrap()
            .expect("the account exists");
        assert_eq!(changed.security_token, "ROTATED", "the rotated cookie survives");
        assert_eq!(changed.password, "new-pw");
        assert_eq!(stale_copy.security_token, "OLD");
        assert!(store.update_with(404, |a| a.valid = false).unwrap().is_none());
        let _ = fs::remove_dir_all(dir);
    }

    /// D3: a frase de "tirar a senha falhou" tem um espaço só entre as palavras.
    #[test]
    fn d3_the_password_still_in_use_message_has_no_run_of_spaces() {
        let text = password_still_in_use_message(std::path::Path::new("C:/data/AccountData.key"));
        assert!(!text.contains("  "), "{text}");
        assert_eq!(
            text,
            "Removing the password failed: the account key file (C:/data/AccountData.key) could not \
             be created, so the password is still in use."
        );
    }

    /// D11: uma senha digitada sobre um cofre em texto puro não vira a senha
    /// do cofre em silêncio; o arquivo abre pela chave do aparelho.
    #[test]
    fn d11_a_password_typed_over_a_plain_vault_is_not_adopted() {
        let (dir, store) = store_in("d11");
        let plain = serde_json::to_vec(&vec![Account::new("c".into(), "u".into(), 4)]).unwrap();
        fs::write(&store.file_path, plain).unwrap();

        store.load_with_password("typed by accident").unwrap();
        assert_eq!(1, store.get_all().unwrap().len());
        assert!(!store.has_user_password().unwrap());
        let on_disk = fs::read(&store.file_path).unwrap();
        assert!(crypto::is_encrypted(&on_disk));
        assert!(crypto::decrypt(&on_disk, &crypto::hash_password("typed by accident")).is_err());
        assert!(store.file_path.with_extension("key").exists());
        let _ = fs::remove_dir_all(dir);
    }
}
#[cfg(test)]
mod account_store_tests {
    use super::*;
    use std::sync::OnceLock;

    const SAMPLE_PASSWORD: &str = "sample-password";

    fn temp_path(name: &str) -> PathBuf {
        let nanos = {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            format!("{clock}-{}", SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        };
        std::env::temp_dir().join(format!("ram-acct-{name}-{nanos}.json"))
    }

    /// Store + limpeza RAII do arquivo e de **tudo** que o vault pode deixar ao
    /// lado dele. Desde a criptografia por padrão isso inclui o `.key` e o
    /// `.json.bak`; sem eles na lista, cada execução deixava lixo no `%TEMP%`.
    struct TestStore {
        store: AccountStore,
    }

    impl Drop for TestStore {
        fn drop(&mut self) {
            let path = self.store.file_path.clone();
            for extra in [
                "json.tmp",
                "json.bak",
                "json.rekey.bak",
                "json.copy.tmp",
                "json.1",
                "json.2",
                "json.3",
                "json.4",
                "json.5",
                "key",
                "key.tmp",
                "key.probe",
            ] {
                let _ = fs::remove_file(path.with_extension(extra));
            }
            let _ = fs::remove_file(&path);
        }
    }

    impl std::ops::Deref for TestStore {
        type Target = AccountStore;
        fn deref(&self) -> &AccountStore {
            &self.store
        }
    }

    fn store(name: &str) -> TestStore {
        crypto::init();
        TestStore {
            store: AccountStore::new(temp_path(name)),
        }
    }

    /// Leitura frequente (o Ao vivo do celular relê o perfil a cada quadro): o
    /// projetado sai na ordem da lista, sem copiar conta nenhuma inteira.
    #[test]
    fn map_all_projects_each_account_in_order() {
        let store = store("map-all");
        store.add(account(7, "ann")).unwrap();
        store.add(account(9, "bob")).unwrap();
        assert_eq!(store.map_all(|a| (a.user_id, a.username.clone())).unwrap(), vec![(7, "ann".to_string()), (9, "bob".to_string())]);
    }

    /// `LastUse` era escrito so na criacao/re-adicao da conta: a coluna "3d"/"2mo"
    /// e a bolinha de envelhecimento mediam idade do **cadastro**, nao inatividade
    /// de jogo. Quem lanca precisa poder marcar uso.
    #[test]
    fn mark_used_moves_last_use_forward_and_persists_it() {
        let store = store("mark-used");
        let mut old = account(7, "ann");
        old.last_use = chrono::Utc::now() - chrono::Duration::days(40);
        let before = old.last_use;
        store.add(old).unwrap();

        assert!(store.mark_used(7).unwrap(), "a conta existe, entao marcou");

        let after = store.get_all().unwrap()[0].last_use;
        assert!(after > before, "last_use andou para frente: {before} -> {after}");

        // E foi para o disco, nao so para a memoria.
        let reloaded = AccountStore::new(store.file_path.clone());
        reloaded.load().unwrap();
        assert_eq!(reloaded.get_all().unwrap()[0].last_use, after);
    }

    #[test]
    fn a_clean_result_with_nothing_saved_writes_nothing() {
        // Revisão (03/12/2026): a consulta de antes do launch passa por aqui. Conta limpa sem resultado
        // guardado não grava o arquivo (o launch não pode ganhar uma gravação a mais); com um "locked"
        // guardado, o "clean" novo troca o guardado.
        let store = store("last-check-clean");
        store.add(account(7, "ann")).unwrap();
        let clean = serde_json::json!({ "state": "clean", "until": null, "note": null, "punishment": null });
        let before = std::fs::metadata(&store.file_path).unwrap().modified().unwrap();
        assert!(!store.save_check_moderation(7, clean.clone()).unwrap());
        assert!(!store.save_check_standing(7, serde_json::json!({ "status": "all_good", "description": null })).unwrap());
        assert!(store.get_all().unwrap()[0].last_check.is_none());
        assert_eq!(std::fs::metadata(&store.file_path).unwrap().modified().unwrap(), before, "no write");
        store.save_check_moderation(7, serde_json::json!({ "state": "locked", "until": null, "note": null, "punishment": null })).unwrap();
        assert!(store.save_check_moderation(7, clean.clone()).unwrap());
        assert_eq!(store.get_all().unwrap()[0].last_check.as_ref().and_then(|c| c.moderation.clone()), Some(clean));
    }

    /// Auditoria (03/12/2026): conta advertida com "conferir moderação antes do launch" e o cache
    /// vencido regravava o mesmo resultado a cada launch. Igual ao guardado = nenhuma gravação.
    #[test]
    fn a_warned_account_launched_again_and_again_writes_its_check_once() {
        // Auditoria (03/12/2026): a consulta de antes do launch grava o resultado, o launch (`mark_used`)
        // apagava, e o próximo launch gravava de novo. O resultado lido por ESTE launch fica; o próximo
        // launch acha o mesmo e não grava. O mais velho que isso continua sumindo no launch.
        let store = store("last-check-relaunch");
        store.add(account(7, "ann")).unwrap();
        let warned = serde_json::json!({ "state": "warned", "until": null, "note": null, "punishment": "Warn" });
        assert!(store.save_check_moderation(7, warned.clone()).unwrap(), "first pre-launch check");
        assert!(store.mark_used(7).unwrap());
        assert!(store.get_all().unwrap()[0].last_check.is_some(), "the check of this launch stays");
        assert!(!store.save_check_moderation(7, warned.clone()).unwrap(), "next launch: same result, no write");
        assert!(store.mark_used(7).unwrap());
        assert!(!store.save_check_moderation(7, warned).unwrap());
        // Um resultado velho (de outra sessão) some no launch.
        store.lock_accounts().unwrap()[0].last_check.as_mut().unwrap().at = (chrono::Utc::now() - chrono::Duration::minutes(30)).to_rfc3339();
        assert!(store.mark_used(7).unwrap());
        assert!(store.get_all().unwrap()[0].last_check.is_none());
    }

    #[test]
    fn launches_more_than_ten_minutes_apart_do_not_write_the_same_check_again() {
        // Auditoria (03/12/2026): o cache da moderação dura 10 min, como LAUNCH_CHECK_FRESH. Sem renovar a
        // hora no atalho "igual", o 2º launch (15 min depois) apagava e o 3º gravava de novo.
        let store = store("last-check-apart");
        store.add(account(7, "ann")).unwrap();
        let warned = serde_json::json!({ "state": "warned", "until": null, "note": null, "punishment": "Warn" });
        let age = |store: &AccountStore| {
            store.lock_accounts().unwrap()[0].last_check.as_mut().unwrap().at = (chrono::Utc::now() - chrono::Duration::minutes(15)).to_rfc3339();
        };
        assert!(store.save_check_moderation(7, warned.clone()).unwrap());
        assert!(store.mark_used(7).unwrap());
        for launch in 2..5 {
            age(&store);
            let before = std::fs::metadata(&store.file_path).unwrap().modified().unwrap();
            assert!(!store.save_check_moderation(7, warned.clone()).unwrap(), "launch {launch}: same result, no write");
            assert_eq!(std::fs::metadata(&store.file_path).unwrap().modified().unwrap(), before, "launch {launch}: no write");
            assert!(store.mark_used(7).unwrap());
            assert!(store.get_all().unwrap()[0].last_check.is_some(), "launch {launch}: the check read now stays");
        }
    }

    #[test]
    fn the_same_result_again_writes_nothing() {
        let store = store("last-check-same");
        store.add(account(7, "ann")).unwrap();
        let warned = serde_json::json!({ "state": "warned", "until": null, "note": "x", "punishment": "Warn" });
        assert!(store.save_check_moderation(7, warned.clone()).unwrap());
        let before = std::fs::metadata(&store.file_path).unwrap().modified().unwrap();
        assert!(!store.save_check_moderation(7, warned.clone()).unwrap());
        assert_eq!(std::fs::metadata(&store.file_path).unwrap().modified().unwrap(), before, "no write");
        let standing = serde_json::json!({ "status": "critical", "description": null });
        assert!(store.save_check_standing(7, standing.clone()).unwrap());
        assert!(!store.save_check_standing(7, standing).unwrap());
        // A hora renovada fica só em memória (vai para o disco na próxima gravação, a do launch).
        let reloaded = AccountStore::new(store.file_path.clone());
        reloaded.load().unwrap();
        assert_eq!(reloaded.get_all().unwrap()[0].last_check.as_ref().and_then(|c| c.moderation.clone()), Some(warned));
    }

    /// Relato do dono (03/12/2026): "Account locked" e "human check" voltavam como
    /// "Offline" depois de fechar e abrir o app; só a sessão inválida (`Valid`)
    /// era gravada. O último resultado da conferência fica na conta, no disco,
    /// com a hora; a edição pela tela não mexe nele; o launch (`mark_used`) limpa.
    #[test]
    fn the_last_check_result_survives_a_restart_and_a_launch_clears_it() {
        let store = store("last-check");
        store.add(account(7, "ann")).unwrap();
        store.add(account(8, "bob")).unwrap();
        let locked = serde_json::json!({ "state": "locked", "until": null, "note": null, "punishment": null });
        let standing = serde_json::json!({ "status": "critical", "description": "Locked" });
        assert!(store.save_check_moderation(7, locked.clone()).unwrap());
        assert!(store.save_check_standing(7, standing.clone()).unwrap());
        assert!(!store.save_check_moderation(999, serde_json::json!({})).unwrap(), "unknown account");

        // A tela manda a conta sem o resultado (ou com um velho): o guardado fica.
        let mut edited = store.get_all().unwrap()[0].clone();
        edited.alias = "Main".into();
        edited.last_check = None;
        assert!(store.update_keeping_credentials(edited).unwrap());

        // Para a tela: vai junto da conta, como `LastCheck`.
        let screen = serde_json::to_value(ScreenAccount::from(&store.get_all().unwrap()[0])).unwrap();
        assert_eq!(screen["LastCheck"]["Moderation"]["state"], "locked");
        assert!(screen["LastCheck"]["At"].is_string());

        // Fechar e abrir o app: o resultado está no disco, com a hora.
        let reloaded = AccountStore::new(store.file_path.clone());
        reloaded.load().unwrap();
        let saved = reloaded.get_all().unwrap()[0].last_check.clone().expect("the check is on disk");
        assert_eq!(saved.moderation, Some(locked));
        assert_eq!(saved.standing, Some(standing));
        let at = chrono::DateTime::parse_from_rfc3339(&saved.at).expect("the time of the check");
        assert!(chrono::Utc::now().signed_duration_since(at) < chrono::Duration::seconds(30));
        assert!(reloaded.get_all().unwrap()[1].last_check.is_none(), "only the checked account");

        // Uma conferência nova troca o resultado; o launch limpa.
        reloaded.save_check_moderation(7, serde_json::json!({ "state": "clean", "until": null, "note": null, "punishment": null })).unwrap();
        assert_eq!(reloaded.get_all().unwrap()[0].last_check.as_ref().and_then(|c| c.moderation.clone()).unwrap()["state"], "clean");
        // O resultado de antes deste launch (velho) some no launch.
        reloaded.lock_accounts().unwrap()[0].last_check.as_mut().unwrap().at = (chrono::Utc::now() - chrono::Duration::minutes(30)).to_rfc3339();
        assert!(reloaded.mark_used(7).unwrap());
        assert!(reloaded.get_all().unwrap()[0].last_check.is_none(), "a launch clears the saved check");
    }

    /// "Fazer login de novo" (25/10/2026): o cookie morto e trocado pelo do login
    /// novo **na mesma conta** — grupo, campos e senha ficam — e a sessao volta a
    /// valida (o ponto vermelho some).
    #[test]
    fn relogin_swaps_the_cookie_keeps_the_rest_and_marks_the_session_valid() {
        let store = store("relogin");
        let mut old = account(7, "ann");
        old.security_token = "DEAD-COOKIE".to_string();
        old.valid = false;
        old.group = "Farm".to_string();
        old.password = "secret".to_string();
        store.add(old).unwrap();

        assert!(store.relogin(7, "NEW-COOKIE", None).unwrap());

        let after = store.get_all().unwrap().remove(0);
        assert_eq!(after.security_token, "NEW-COOKIE");
        assert!(after.valid);
        assert_eq!(after.group, "Farm");
        assert_eq!(after.password, "secret");
        let reloaded = AccountStore::new(store.file_path.clone());
        reloaded.load().unwrap();
        assert_eq!(reloaded.get_all().unwrap()[0].security_token, "NEW-COOKIE");
    }

    /// O login que deu certo ensina a senha: quem trocou a senha pelo app antes
    /// da v2.2.0 (a nova não era gravada) digita a certa no "Fazer login de
    /// novo", e ela passa a ser a guardada — com a antiga no histórico.
    #[test]
    fn a_successful_relogin_saves_the_password_that_worked() {
        let store = store("relogin-typed");
        let mut old = account(7, "ann");
        old.password = "old-and-wrong".to_string();
        store.add(old).unwrap();

        assert!(store.relogin(7, "NEW-COOKIE", Some("the-right-one")).unwrap());

        let after = store.get_all().unwrap().remove(0);
        assert_eq!(after.password, "the-right-one");
        assert_eq!(after.password_history, vec!["old-and-wrong".to_string()]);
    }

    /// Re-adicionar uma conta que já existe com outra senha não perde a antiga.
    #[test]
    fn adding_an_existing_account_with_another_password_keeps_the_old_one() {
        let store = store("add-keeps-old-password");
        let mut first = account(7, "ann");
        first.password = "original".to_string();
        store.add(first).unwrap();
        let mut again = account(7, "ann");
        again.password = "other".to_string();
        store.add(again).unwrap();

        let after = store.get_all().unwrap().remove(0);
        assert_eq!(after.password, "other");
        assert_eq!(after.password_history, vec!["original".to_string()]);
    }

    #[test]
    fn relogin_of_a_missing_account_changes_nothing() {
        let store = store("relogin-missing");
        store.add(account(7, "ann")).unwrap();
        assert!(!store.relogin(999, "NEW-COOKIE", None).unwrap());
        assert_ne!(store.get_all().unwrap()[0].security_token, "NEW-COOKIE");
    }

    /// Conta jogada fora do app (pelo site, ou em outro aparelho) também está em
    /// uso (pedido do dono, 25/10/2026: a principal aparecia "sem uso há 20+
    /// dias" jogando todo dia pelo site). A varredura e a presença passam aqui a
    /// toda hora: só grava quando a última marca é mais velha que `min_age`.
    #[test]
    fn the_human_check_mark_is_saved_and_cleared() {
        let store = store("human-check");
        store.add(account(7, "ann")).unwrap();
        assert!(store.set_human_check(7, true).unwrap());
        let saved = store.get_all().unwrap()[0].human_check_at.clone();
        assert!(saved.is_some(), "the mark is stored with its time");
        // Marcar de novo não regrava.
        assert!(!store.set_human_check(7, true).unwrap());
        assert!(store.set_human_check(7, false).unwrap());
        assert!(store.get_all().unwrap()[0].human_check_at.is_none());
        assert!(!store.set_human_check(99, true).unwrap());
    }

    /// Relato do Discord (13/11/2026): a conta pegou a verificação numa semana,
    /// nas seguintes entrava direto no jogo e a marca nunca saía. A limpeza em
    /// lote apaga só quem tinha marca, e grava uma vez.
    #[test]
    fn clearing_human_checks_only_touches_marked_accounts() {
        let store = store("human-check-clear");
        store.add(account(7, "ann")).unwrap();
        store.add(account(8, "bob")).unwrap();
        store.set_human_check(7, true).unwrap();
        assert_eq!(store.clear_human_checks(&[7, 8, 99]).unwrap(), vec![7]);
        assert!(store.get_all().unwrap().iter().all(|a| a.human_check_at.is_none()));
        assert!(store.clear_human_checks(&[7, 8]).unwrap().is_empty());
        assert!(store.clear_human_checks(&[]).unwrap().is_empty());
    }

    #[test]
    fn mark_used_if_stale_only_writes_when_the_last_mark_is_old() {
        let store = store("mark-used-stale");
        let mut old = account(7, "ann");
        old.last_use = chrono::Utc::now() - chrono::Duration::days(20);
        store.add(old).unwrap();

        let ten_minutes = chrono::Duration::minutes(10);
        assert!(store.mark_used_if_stale(7, ten_minutes).unwrap(), "20 dias: marca");
        let marked = store.get_all().unwrap()[0].last_use;
        assert!(chrono::Utc::now() - marked < chrono::Duration::seconds(5));

        assert!(!store.mark_used_if_stale(7, ten_minutes).unwrap(), "acabou de marcar: não regrava");
        assert_eq!(store.get_all().unwrap()[0].last_use, marked);
        assert!(!store.mark_used_if_stale(999, ten_minutes).unwrap(), "conta inexistente");
    }

    #[test]
    fn mark_used_says_when_the_account_is_not_there() {
        let store = store("mark-used-missing");
        store.add(account(7, "ann")).unwrap();
        assert!(!store.mark_used(999).unwrap(), "conta inexistente nao marca nada");
    }

    fn account(user_id: i64, username: &str) -> Account {
        Account::new(format!("cookie-{user_id}"), username.to_string(), user_id)
    }

    /// Deriving an argon2i key is deliberately slow, so the tests that only
    /// need "some encrypted file" share one blob.
    fn encrypted_sample() -> &'static Vec<u8> {
        static SAMPLE: OnceLock<Vec<u8>> = OnceLock::new();
        SAMPLE.get_or_init(|| {
            crypto::init();
            let json = serde_json::to_string(&vec![account(111, "Sample")]).unwrap();
            crypto::encrypt(&json, &crypto::hash_password(SAMPLE_PASSWORD)).unwrap()
        })
    }

    fn ids(store: &AccountStore) -> Vec<i64> {
        store.get_all().unwrap().iter().map(|a| a.user_id).collect()
    }

    // ---- is_encrypted / needs_password ---------------------------------------

    #[test]
    fn is_encrypted_and_needs_password_follow_the_file_on_disk() {
        let s = store("encstate");

        // No file yet: nothing is encrypted and nothing is locked.
        assert!(!s.is_encrypted().unwrap());
        assert!(!s.needs_password().unwrap());

        // Plain file: still unlocked.
        fs::write(&s.file_path, b"[]").unwrap();
        assert!(!s.is_encrypted().unwrap());
        assert!(!s.needs_password().unwrap());

        // Empty file: `is_encrypted` looks at the bytes, so it is not encrypted.
        fs::write(&s.file_path, b"").unwrap();
        assert!(!s.is_encrypted().unwrap());
        assert!(!s.needs_password().unwrap());

        // Encrypted file with no password in memory: locked.
        fs::write(&s.file_path, encrypted_sample()).unwrap();
        assert!(s.is_encrypted().unwrap());
        assert!(s.needs_password().unwrap());

        // Once a password is held, it is no longer "needs password" even
        // though the file is still encrypted.
        *s.session.lock().unwrap() = Some(SessionKey::derive(SAMPLE_PASSWORD).unwrap());
        assert!(s.is_encrypted().unwrap());
        assert!(!s.needs_password().unwrap());
    }

    // ---- load ----------------------------------------------------------------

    #[test]
    fn load_is_a_no_op_for_a_missing_or_empty_file() {
        let s = store("load-empty");
        s.load().expect("missing file must not be an error");
        assert!(ids(&s).is_empty());
        assert!(!s.file_path.exists(), "load must not create the file");

        fs::write(&s.file_path, b"").unwrap();
        s.load().expect("empty file must not be an error");
        assert!(ids(&s).is_empty());
        // An empty file is not a failed load, so saving stays allowed.
        s.add(account(1, "A")).expect("save after empty load");
        assert_eq!(ids(&s), vec![1]);
    }

    #[test]
    fn load_reads_plain_json_and_replaces_the_in_memory_list() {
        let s = store("load-plain");
        s.add(account(9, "Stale")).unwrap();

        let json = serde_json::to_vec(&vec![account(1, "One"), account(2, "Two")]).unwrap();
        fs::write(&s.file_path, json).unwrap();
        s.load().unwrap();

        assert_eq!(ids(&s), vec![1, 2], "load replaces, it does not merge");
    }

    #[test]
    fn load_of_an_encrypted_file_without_a_password_fails_and_latches_load_failed() {
        let s = store("load-locked");
        fs::write(&s.file_path, encrypted_sample()).unwrap();

        let err = s.load().expect_err("locked file must not load");
        assert!(err.contains("Password required"), "{err}");
        assert!(s.load_failed.load(std::sync::atomic::Ordering::SeqCst));

        // The latch must keep save() from clobbering the file.
        let err = s.save().expect_err("save must refuse after a failed load");
        assert!(err.contains("refusing to overwrite"), "{err}");
        assert_eq!(&fs::read(&s.file_path).unwrap(), encrypted_sample());
    }

    #[test]
    fn load_of_unreadable_bytes_fails_and_keeps_the_file_intact() {
        let s = store("load-garbage");
        fs::write(&s.file_path, b"\x00\x01\x02 definitely not json").unwrap();

        let err = s.load().expect_err("garbage must not load");
        assert!(
            err.contains("failed plaintext and legacy DPAPI decode"),
            "{err}"
        );
        assert!(
            s.add(account(1, "New")).is_err(),
            "writes must go through the save latch"
        );
        assert_eq!(
            fs::read(&s.file_path).unwrap(),
            b"\x00\x01\x02 definitely not json"
        );
    }

    #[test]
    fn a_successful_load_clears_a_previous_load_failure() {
        let s = store("load-recover");
        fs::write(&s.file_path, b"broken").unwrap();
        assert!(s.load().is_err());
        assert!(s.load_failed.load(std::sync::atomic::Ordering::SeqCst));

        fs::write(&s.file_path, b"[]").unwrap();
        s.load().expect("a good file must clear the latch");
        assert!(!s.load_failed.load(std::sync::atomic::Ordering::SeqCst));
        s.add(account(5, "Ok")).expect("saving is allowed again");
    }

    // ---- load_with_password ---------------------------------------------------

    #[test]
    fn load_with_password_on_a_missing_file_only_arms_the_password() {
        let s = store("pw-missing");
        s.load_with_password("  some-password  ").unwrap();

        assert!(!s.file_path.exists(), "no file must be created");
        assert!(ids(&s).is_empty());
        // The password is trimmed before hashing.
        assert_eq!(
            s.session
                .lock()
                .unwrap()
                .as_ref()
                .map(|k| k.password_hash.clone()),
            Some(crypto::hash_password("some-password"))
        );
    }

    #[test]
    fn load_with_password_on_an_empty_file_clears_accounts_and_arms_the_password() {
        let s = store("pw-empty");
        s.add(account(7, "Stale")).unwrap();
        fs::write(&s.file_path, b"").unwrap();

        s.load_with_password("another-password").unwrap();

        assert!(ids(&s).is_empty());
        assert!(s.session.lock().unwrap().is_some());
    }

    #[test]
    fn load_with_password_reads_a_plain_file_and_upgrades_it_on_the_next_save() {
        let s = store("pw-plain");
        let json = serde_json::to_vec(&vec![account(3, "Plain")]).unwrap();
        fs::write(&s.file_path, json).unwrap();

        s.load_with_password("upgrade-password").unwrap();
        assert_eq!(ids(&s), vec![3]);

        // Holding a password makes every later save encrypt.
        s.add(account(4, "New")).unwrap();
        assert!(s.is_encrypted().unwrap());
    }

    #[test]
    fn load_with_password_round_trips_an_encrypted_file_and_rejects_the_wrong_password() {
        let s = store("pw-roundtrip");
        fs::write(&s.file_path, encrypted_sample()).unwrap();

        let err = s
            .load_with_password("not-the-password")
            .expect_err("wrong password must fail");
        assert!(err.contains("Failed to decrypt"), "{err}");
        assert!(ids(&s).is_empty(), "a failed unlock must not load anything");
        assert!(
            s.session.lock().unwrap().is_none(),
            "a failed unlock must not arm the wrong password"
        );

        s.load_with_password(SAMPLE_PASSWORD).unwrap();
        assert_eq!(ids(&s), vec![111]);
        assert_eq!(s.get_all().unwrap()[0].username, "Sample");
    }

    // ---- save -----------------------------------------------------------------

    #[test]
    fn save_leaves_no_temp_file_and_round_trips_through_a_fresh_store() {
        let s = store("save-roundtrip");
        let mut a = account(21, "Persisted");
        a.alias = "Alt 21".to_string();
        a.group = "Farm".to_string();
        a.set_field("Note".into(), "keep me".into());
        s.add(a).unwrap();

        assert!(!s.file_path.with_extension("json.tmp").exists());

        let reloaded = AccountStore::new(s.file_path.clone());
        reloaded.load().unwrap();
        let loaded = reloaded.get_all().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].alias, "Alt 21");
        assert_eq!(loaded[0].group, "Farm");
        assert_eq!(loaded[0].get_field("Note").map(String::as_str), Some("keep me"));
    }

    /// A pré-condição real é **"nenhuma sessão foi estabelecida"** — o helper
    /// `store()` não chama `load()`, então não há segredo em memória e o arquivo
    /// não está cifrado. No app entregue, "sem senha" é justamente o caso
    /// **cifrado** (chave do aparelho), então o nome antigo
    /// (`save_writes_plain_json_when_no_password_is_set`) afirmava o contrário do
    /// comportamento que a Task 8 criou. Este é o caminho degradado, e só ele.
    #[test]
    fn save_writes_plain_json_only_in_the_degraded_no_key_path() {
        let s = store("save-plain");
        s.add(account(31, "Plain")).unwrap();

        let raw = fs::read_to_string(&s.file_path).unwrap();
        assert!(raw.trim_start().starts_with('['), "{raw}");
        assert!(raw.contains("\"UserID\": 31"), "{raw}");
        assert!(!s.is_encrypted().unwrap());
    }

    // ---- set_password ---------------------------------------------------------

    #[test]
    fn set_password_validates_the_new_password_before_touching_anything() {
        let s = store("pw-validate");
        s.add(account(41, "A")).unwrap();
        let before = fs::read(&s.file_path).unwrap();

        assert_eq!(
            s.set_password(Some("")).unwrap_err(),
            "Password cannot be empty"
        );
        assert_eq!(
            s.set_password(Some("    ")).unwrap_err(),
            "Password cannot be empty"
        );
        assert_eq!(
            s.set_password(Some("1234567")).unwrap_err(),
            "The password needs 8 characters or more"
        );
        // The length rule counts characters, not bytes, and applies after trim.
        assert_eq!(
            s.set_password(Some("  1234567  ")).unwrap_err(),
            "The password needs 8 characters or more"
        );
        assert!(
            s.set_password(Some("aaaaaaa\u{00e7}")).is_ok(),
            "8 characters must be accepted even when they are 9 bytes"
        );

        assert_ne!(fs::read(&s.file_path).unwrap(), before, "the file is re-keyed");
        assert!(s.is_encrypted().unwrap());
    }

    #[test]
    fn set_password_refuses_to_rekey_a_file_that_was_never_unlocked() {
        let s = store("pw-rekey-locked");
        fs::write(&s.file_path, encrypted_sample()).unwrap();

        let err = s
            .set_password(Some("brand-new-password"))
            .expect_err("re-keying a locked file must fail");
        assert!(err.contains("unlock them before changing the password"), "{err}");
        assert_eq!(&fs::read(&s.file_path).unwrap(), encrypted_sample());

        // Clearing the password on a locked store is refused for the same reason.
        let err = s.set_password(None).expect_err("clearing must fail too");
        assert!(err.contains("unlock them before changing the password"), "{err}");
        assert_eq!(&fs::read(&s.file_path).unwrap(), encrypted_sample());
    }

    /// "Sem senha" virou "com a chave do aparelho": pedir para tirar a senha de
    /// um store que não tem senha ainda tem que deixar o arquivo **cifrado**.
    #[test]
    fn set_password_none_on_a_store_without_a_password_encrypts_with_the_device_key() {
        let s = store("pw-none-plain");
        s.load().unwrap();
        s.add(account(51, "A")).unwrap();
        s.set_password(None).unwrap();
        assert!(s.is_encrypted().unwrap());
        assert!(!s.has_user_password().unwrap());
        assert_eq!(ids(&s), vec![51]);
    }

    // ---- add ------------------------------------------------------------------

    #[test]
    fn add_appends_new_accounts_in_order() {
        let s = store("add-order");
        s.add(account(1, "One")).unwrap();
        s.add(account(2, "Two")).unwrap();
        s.add(account(3, "Three")).unwrap();
        assert_eq!(ids(&s), vec![1, 2, 3]);
    }

    #[test]
    fn add_of_an_existing_user_id_refreshes_credentials_but_keeps_user_metadata() {
        let s = store("add-merge");
        let mut original = account(60, "OldName");
        original.alias = "My Alt".to_string();
        original.group = "Farm".to_string();
        original.description = "notes".to_string();
        original.password = "old-password".to_string();
        original.set_field("Note".into(), "kept".into());
        original.valid = false;
        s.add(original).unwrap();

        let mut incoming = account(60, "NewName");
        incoming.security_token = "fresh-cookie".to_string();
        incoming.valid = true;
        incoming.password = String::new(); // empty => must not clear the stored one
        s.add(incoming).unwrap();

        let stored = s.get_all().unwrap();
        assert_eq!(stored.len(), 1, "add must not duplicate a user id");
        assert_eq!(stored[0].username, "NewName");
        assert_eq!(stored[0].security_token, "fresh-cookie");
        assert!(stored[0].valid);
        assert_eq!(stored[0].password, "old-password", "an empty password must not wipe");
        assert_eq!(stored[0].alias, "My Alt");
        assert_eq!(stored[0].group, "Farm");
        assert_eq!(stored[0].description, "notes");
        assert_eq!(stored[0].get_field("Note").map(String::as_str), Some("kept"));

        // A non-empty password does replace it.
        let mut with_password = account(60, "NewName");
        with_password.password = "new-password".to_string();
        s.add(with_password).unwrap();
        assert_eq!(s.get_all().unwrap()[0].password, "new-password");
    }

    #[test]
    fn add_accepts_the_zero_user_id_as_a_normal_slot() {
        // `add` has no user-id validation: the guard only exists on import.
        let s = store("add-zero");
        s.add(account(0, "Zero")).unwrap();
        s.add(account(0, "ZeroAgain")).unwrap();
        assert_eq!(ids(&s), vec![0]);
        assert_eq!(s.get_all().unwrap()[0].username, "ZeroAgain");
    }

    // ---- remove ---------------------------------------------------------------

    #[test]
    fn remove_reports_whether_anything_was_removed_and_only_saves_when_it_was() {
        let s = store("remove");
        assert!(!s.remove(1).unwrap(), "removing from an empty store is false");
        assert!(!s.file_path.exists(), "a no-op remove must not write the file");

        s.add(account(1, "One")).unwrap();
        s.add(account(2, "Two")).unwrap();

        assert!(!s.remove(999).unwrap());
        assert_eq!(ids(&s), vec![1, 2]);

        assert!(s.remove(1).unwrap());
        assert_eq!(ids(&s), vec![2]);

        let reloaded = AccountStore::new(s.file_path.clone());
        reloaded.load().unwrap();
        assert_eq!(ids(&reloaded), vec![2]);

        assert!(!s.remove(1).unwrap(), "removing twice is false the second time");
    }

    // ---- update ---------------------------------------------------------------

    #[test]
    fn update_replaces_the_whole_account_and_reports_a_miss_without_saving() {
        let s = store("update");
        assert!(
            !s.update(account(1, "Ghost")).unwrap(),
            "updating an unknown id must be false"
        );
        assert!(!s.file_path.exists(), "a missed update must not write the file");

        s.add(account(1, "One")).unwrap();
        s.add(account(2, "Two")).unwrap();

        let mut edited = account(1, "Renamed");
        edited.alias = "alias".to_string();
        edited.group = "Group".to_string();
        assert!(s.update(edited).unwrap());

        let stored = s.get_all().unwrap();
        assert_eq!(ids(&s), vec![1, 2], "update must keep the position");
        assert_eq!(stored[0].username, "Renamed");
        assert_eq!(stored[0].alias, "alias");
        assert_eq!(stored[0].group, "Group");

        let reloaded = AccountStore::new(s.file_path.clone());
        reloaded.load().unwrap();
        assert_eq!(reloaded.get_all().unwrap()[0].group, "Group");
    }

    #[test]
    fn group_round_trips_through_the_file_including_the_implicit_default() {
        let s = store("groups");
        s.add(account(1, "Default")).unwrap();
        let mut grouped = account(2, "Grouped");
        grouped.group = "Bots".to_string();
        s.add(grouped).unwrap();

        // The default group is omitted from the JSON but restored on read.
        let raw = fs::read_to_string(&s.file_path).unwrap();
        assert_eq!(raw.matches("\"Group\"").count(), 1, "{raw}");
        assert!(raw.contains("\"Bots\""), "{raw}");

        let reloaded = AccountStore::new(s.file_path.clone());
        reloaded.load().unwrap();
        let loaded = reloaded.get_all().unwrap();
        assert_eq!(loaded[0].group, "Default");
        assert_eq!(loaded[1].group, "Bots");
    }

    // ---- reorder --------------------------------------------------------------

    #[test]
    fn reorder_is_a_no_op_for_an_empty_store_or_an_empty_id_list() {
        let s = store("reorder-noop");
        s.reorder(&[1, 2, 3]).expect("empty store");
        assert!(!s.file_path.exists(), "a no-op reorder must not write the file");

        s.add(account(1, "One")).unwrap();
        s.add(account(2, "Two")).unwrap();
        s.reorder(&[]).expect("empty id list");
        assert_eq!(ids(&s), vec![1, 2]);
    }

    #[test]
    fn reorder_moves_the_listed_ids_to_the_front_and_keeps_the_rest_in_order() {
        let s = store("reorder-partial");
        for id in 1..=5 {
            s.add(account(id, &format!("User{id}"))).unwrap();
        }

        // Only a subset is listed: the rest keeps its relative order behind it.
        s.reorder(&[4, 2]).unwrap();
        assert_eq!(ids(&s), vec![4, 2, 1, 3, 5]);

        // A full list is an exact permutation.
        s.reorder(&[5, 4, 3, 2, 1]).unwrap();
        assert_eq!(ids(&s), vec![5, 4, 3, 2, 1]);

        let reloaded = AccountStore::new(s.file_path.clone());
        reloaded.load().unwrap();
        assert_eq!(ids(&reloaded), vec![5, 4, 3, 2, 1]);
    }

    #[test]
    fn reorder_ignores_unknown_ids_and_repeated_ids_without_losing_accounts() {
        let s = store("reorder-weird");
        for id in 1..=3 {
            s.add(account(id, &format!("User{id}"))).unwrap();
        }

        // Unknown ids are skipped, a repeated id only moves once.
        s.reorder(&[999, 3, 3, -1, 0, 1]).unwrap();
        assert_eq!(ids(&s), vec![3, 1, 2]);

        // Nothing known at all: the list is untouched.
        s.reorder(&[777, 888]).unwrap();
        assert_eq!(ids(&s), vec![3, 1, 2]);
    }

    // ---- import ---------------------------------------------------------------

    #[test]
    fn import_of_empty_data_is_an_empty_summary_and_writes_nothing() {
        let s = store("import-empty");
        let summary = s.import_old_account_data(b"", None).unwrap();
        assert_eq!(
            (summary.total, summary.added, summary.replaced, summary.skipped),
            (0, 0, 0, 0)
        );
        assert!(!s.file_path.exists(), "an empty import must not write the file");

        // An empty JSON array behaves the same way.
        let summary = s.import_old_account_data(b"[]", None).unwrap();
        assert_eq!(summary.total, 0);
        assert!(!s.file_path.exists());
    }

    #[test]
    fn import_counts_added_replaced_and_skipped_entries() {
        let s = store("import-counts");
        s.add(account(1, "Existing")).unwrap();

        let mut duplicate_a = account(2, "DupFirst");
        duplicate_a.alias = "first".to_string();
        let mut duplicate_b = account(2, "DupLast");
        duplicate_b.alias = "last".to_string();

        let payload = serde_json::to_vec(&vec![
            account(1, "Replaced"),
            account(3, "Added"),
            duplicate_a,
            duplicate_b,
            account(0, "InvalidZero"),
            account(-5, "InvalidNegative"),
        ])
        .unwrap();

        let summary = s.import_old_account_data(&payload, None).unwrap();

        assert_eq!(summary.total, 6, "total counts every decoded entry");
        assert_eq!(summary.added, 2, "user 3 and user 2");
        assert_eq!(summary.replaced, 1, "user 1");
        assert_eq!(
            summary.skipped, 3,
            "two non-positive ids plus the duplicated user 2"
        );

        assert_eq!(ids(&s), vec![1, 3, 2], "replacements keep their slot");
        let stored = s.get_all().unwrap();
        assert_eq!(stored[0].username, "Replaced");
        assert_eq!(
            stored[2].alias, "last",
            "the last duplicate wins, the earlier one is the skipped copy"
        );
    }

    #[test]
    fn import_drops_pre_existing_duplicate_user_ids_keeping_the_first() {
        let s = store("import-dedup");
        {
            let mut accounts = s.accounts.lock().unwrap();
            let mut first = account(8, "First");
            first.alias = "first".to_string();
            let mut second = account(8, "Second");
            second.alias = "second".to_string();
            accounts.push(first);
            accounts.push(second);
        }

        let payload = serde_json::to_vec(&vec![account(9, "New")]).unwrap();
        let summary = s.import_old_account_data(&payload, None).unwrap();

        assert_eq!(summary.added, 1);
        assert_eq!(ids(&s), vec![8, 9]);
        assert_eq!(
            s.get_all().unwrap()[0].alias,
            "first",
            "retain() keeps the first occurrence"
        );
    }

    /// A duplicata que sai levava a senha junto (13/11/2026): agora a senha dela
    /// fica no histórico da que fica — ou vira a guardada, se a que fica não tem.
    /// E o que o arquivo traz para essa conta cai na cópia que **fica**.
    #[test]
    fn import_keeps_the_passwords_of_a_dropped_pre_existing_duplicate() {
        let s = store("import-dedup-pw");
        {
            let mut accounts = s.accounts.lock().unwrap();
            let mut first = account(8, "First");
            first.replace_password("first-pw");
            let mut second = account(8, "Second");
            second.replace_password("second-old");
            second.replace_password("second-pw");
            let without = account(7, "NoPassword");
            let mut with = account(7, "WithPassword");
            with.replace_password("seven-pw");
            accounts.extend([first, second, without, with]);
        }
        let mut from_file = account(8, "FromFile");
        from_file.alias = "from file".to_string();
        let payload = serde_json::to_vec(&vec![from_file]).unwrap();

        s.import_old_account_data(&payload, None).unwrap();

        let after = s.get_all().unwrap();
        assert_eq!(ids(&s), vec![8, 7]);
        assert_eq!(after[0].alias, "from file", "o import cai na cópia que fica");
        assert_eq!(after[0].password, "first-pw");
        assert_eq!(
            after[0].password_history,
            vec!["second-pw".to_string(), "second-old".to_string()]
        );
        assert_eq!(after[1].password, "seven-pw");
    }

    #[test]
    fn import_rejects_data_that_is_neither_json_nor_a_legacy_blob() {
        let s = store("import-garbage");
        let err = s
            .import_old_account_data(b"\x01\x02\x03 not json", None)
            .unwrap_err();
        assert!(
            err.contains("failed plaintext and legacy DPAPI decode"),
            "{err}"
        );
        assert!(!s.file_path.exists());

        // Valid JSON of the wrong shape reports a parse error instead.
        let err = s
            .import_old_account_data(br#"{"accounts": []}"#, None)
            .unwrap_err();
        assert!(err.contains("failed plaintext and legacy DPAPI decode"), "{err}");
    }

    #[test]
    fn import_of_an_encrypted_export_requires_and_validates_the_password() {
        let s = store("import-encrypted");

        let err = s
            .import_old_account_data(encrypted_sample(), None)
            .unwrap_err();
        assert_eq!(err, "IMPORT_PASSWORD_REQUIRED");
        assert!(!s.file_path.exists());

        let err = s
            .import_old_account_data(encrypted_sample(), Some("wrong-password"))
            .unwrap_err();
        assert_eq!(err, "Import password is incorrect");
        assert!(!s.file_path.exists());

        let summary = s
            .import_old_account_data(encrypted_sample(), Some(SAMPLE_PASSWORD))
            .unwrap();
        assert_eq!((summary.total, summary.added, summary.replaced), (1, 1, 0));
        assert_eq!(ids(&s), vec![111]);
        // The import password is not adopted as the store password.
        assert!(!s.is_encrypted().unwrap(), "the store stays plain");
    }

    #[test]
    fn import_trims_the_import_password_just_like_unlocking() {
        // Este teste fixava o comportamento antigo: `load_with_password` fazia
        // trim e `decode_accounts_for_import` não, então a mesma senha colada
        // com espaço no fim desbloqueava o app mas era recusada no import.
        // Agora as duas normalizam igual.
        let s = store("import-trim");
        let summary = s
            .import_old_account_data(encrypted_sample(), Some(&format!("  {SAMPLE_PASSWORD}\t\n")))
            .expect("a senha com espaços em volta deve ser aceita");
        assert_eq!(summary.added, 1);
        assert_eq!(ids(&s), vec![111]);

        // Uma senha realmente diferente continua sendo recusada.
        let other = store("import-trim-wrong");
        assert_eq!(
            other
                .import_old_account_data(encrypted_sample(), Some(" not-the-password "))
                .unwrap_err(),
            "Import password is incorrect"
        );
    }

    #[test]
    fn import_refuses_to_run_after_a_failed_load() {
        let s = store("import-latched");
        fs::write(&s.file_path, b"corrupt").unwrap();
        assert!(s.load().is_err());

        let payload = serde_json::to_vec(&vec![account(1, "New")]).unwrap();
        let err = s.import_old_account_data(&payload, None).unwrap_err();
        assert!(err.contains("refusing to overwrite"), "{err}");
        assert_eq!(fs::read(&s.file_path).unwrap(), b"corrupt");
    }

    #[test]
    fn import_summary_serializes_in_camel_case_for_the_frontend() {
        let summary = OldAccountImportSummary {
            total: 4,
            added: 2,
            replaced: 1,
            skipped: 1,
        };
        let json = serde_json::to_value(&summary).unwrap();
        assert_eq!(json["total"], 4);
        assert_eq!(json["added"], 2);
        assert_eq!(json["replaced"], 1);
        assert_eq!(json["skipped"], 1);
    }

    // ---- decoding helpers -----------------------------------------------------

    #[test]
    fn parse_accounts_json_reports_the_parse_error() {
        let err = AccountStore::parse_accounts_json(b"[{").unwrap_err();
        assert!(err.starts_with("Failed to parse account JSON:"), "{err}");
        assert!(AccountStore::parse_accounts_json(b"[]").unwrap().is_empty());
    }

    /// Substitui o antigo teste de `decode_accounts_for_load`: a decodificação
    /// virou parte de `load_encrypted`, que também decide se o caso é "precisa de
    /// senha" ou "a chave deste aparelho se perdeu".
    #[test]
    fn load_encrypted_asks_for_the_password_without_a_key_file_and_reports_a_bad_secret() {
        let s = store("decode-load");

        // Sem `.key` e sem sessão: é vault de senha.
        let err = s.load_encrypted(encrypted_sample()).unwrap_err();
        assert!(err.contains("Password required"), "{err}");
        assert!(!err.contains(".json.bak"), "não é caso de chave perdida: {err}");

        // Com um segredo em memória que não é o do arquivo, o arquivo em disco não
        // foi escrito por esta sessão (restauração de backup, troca por fora).
        // Além de falhar, isso **tranca** a gravação: sem o latch, o save seguinte
        // cifraria o arquivo novo com o segredo velho e o próximo boot não abriria.
        *s.session.lock().unwrap() = Some(SessionKey::derive("nope-not-it").unwrap());
        let err = s.load_encrypted(encrypted_sample()).unwrap_err();
        assert!(err.to_lowercase().contains("restart"), "{err}");
        assert!(
            s.load_failed.load(std::sync::atomic::Ordering::SeqCst),
            "o latch não foi ligado: uma gravação depois disso perderia o arquivo"
        );
        assert!(s.save().is_err());

        // Texto puro continua sendo lido pelo caminho de sempre.
        let plain = serde_json::to_vec(&vec![account(1, "A")]).unwrap();
        assert_eq!(
            AccountStore::decode_plain_or_legacy_accounts(&plain)
                .unwrap()
                .len(),
            1
        );
    }

    // ---- concurrency ----------------------------------------------------------

    #[test]
    fn concurrent_adds_all_land_in_memory_and_leave_a_readable_file() {
        let s = store("concurrent");
        let store_ref = &s.store;

        std::thread::scope(|scope| {
            for thread in 0..4i64 {
                scope.spawn(move || {
                    for i in 0..5i64 {
                        let id = thread * 100 + i + 1;
                        store_ref.add(account(id, &format!("U{id}"))).unwrap();
                    }
                });
            }
        });

        let mut got = ids(&s);
        got.sort();
        assert_eq!(got.len(), 20, "every add must survive: {got:?}");

        // Este teste aceitava que o arquivo ficasse atrás da memória ("only
        // check it is a subset") porque `save()` reobtinha o lock depois da
        // mutação. Agora a serialização acontece sob o mesmo guard, então o
        // arquivo tem exatamente o que está em memória.
        let mut on_disk: Vec<i64> = serde_json::from_slice::<Vec<Account>>(
            &fs::read(&s.file_path).unwrap(),
        )
        .expect("file stays valid")
        .iter()
        .map(|a| a.user_id)
        .collect();
        on_disk.sort();
        assert_eq!(on_disk, got, "o arquivo não pode ficar atrás da memória");
        assert!(!s.file_path.with_extension("json.tmp").exists());
    }

    #[test]
    fn every_mutation_leaves_the_file_equal_to_the_in_memory_list() {
        // Invariante nova: quando `add`/`update`/`remove`/`reorder` retornam,
        // o arquivo já contém exatamente o snapshot que a mutação produziu —
        // não existe mais janela entre soltar o lock e gravar.
        let s = store("snapshot-invariant");

        let on_disk = |s: &AccountStore| -> Vec<i64> {
            serde_json::from_slice::<Vec<Account>>(&fs::read(&s.file_path).unwrap())
                .expect("arquivo válido")
                .iter()
                .map(|a| a.user_id)
                .collect()
        };

        for id in 1..=4 {
            s.add(account(id, &format!("U{id}"))).unwrap();
            assert_eq!(on_disk(&s), ids(&s));
        }

        assert!(s.update(account(2, "Renamed")).unwrap());
        assert_eq!(on_disk(&s), ids(&s));

        s.reorder(&[4, 1]).unwrap();
        assert_eq!(on_disk(&s), ids(&s));

        assert!(s.remove(1).unwrap());
        assert_eq!(on_disk(&s), ids(&s));
    }

    // ---- derivação de chave ---------------------------------------------------

    #[test]
    fn unlocking_derives_the_key_once_and_every_save_reuses_it() {
        // `save()` chamava `crypto::encrypt`, que sorteia salt e roda argon2i
        // MODERATE (256 MiB) a cada gravação, segurando o lock — mover N contas
        // de grupo congelava a UI N vezes. Agora o argon2 roda só no unlock.
        //
        // O observável direto disso é o salt no arquivo: se a chave fosse
        // re-derivada, cada gravação traria um salt novo.
        let salt_of = |bytes: &[u8]| bytes[crypto::RAM_HEADER.len()..crypto::RAM_HEADER.len() + 16].to_vec();

        let s = store("key-reuse");
        s.load_with_password(SAMPLE_PASSWORD).unwrap();

        s.add(account(1, "One")).unwrap();
        let first = fs::read(&s.file_path).unwrap();
        s.add(account(2, "Two")).unwrap();
        let second = fs::read(&s.file_path).unwrap();
        s.update(account(2, "Two Renamed")).unwrap();
        let third = fs::read(&s.file_path).unwrap();

        assert!(crypto::is_encrypted(&first));
        assert_eq!(salt_of(&first), salt_of(&second), "o salt da sessão é estável");
        assert_eq!(salt_of(&second), salt_of(&third));
        // O nonce, esse sim, continua sorteado a cada gravação.
        let nonce_of = |b: &[u8]| b[crypto::RAM_HEADER.len() + 16..crypto::RAM_HEADER.len() + 40].to_vec();
        assert_ne!(nonce_of(&second), nonce_of(&third), "nonce nunca se repete");

        // O formato do arquivo não mudou: `crypto::decrypt` com o hash da senha
        // continua abrindo, e um store novo relê tudo.
        let decrypted =
            crypto::decrypt(&third, &crypto::hash_password(SAMPLE_PASSWORD)).unwrap();
        let parsed: Vec<Account> = serde_json::from_slice(&decrypted).unwrap();
        assert_eq!(parsed.len(), 2);

        let reloaded = AccountStore::new(s.file_path.clone());
        reloaded.load_with_password(SAMPLE_PASSWORD).unwrap();
        assert_eq!(ids(&reloaded), vec![1, 2]);
        assert_eq!(reloaded.get_all().unwrap()[1].username, "Two Renamed");

        // Cada unlock sorteia um salt novo, então ele não vira uma constante.
        reloaded.add(account(3, "Three")).unwrap();
        assert_ne!(
            salt_of(&fs::read(&s.file_path).unwrap()),
            salt_of(&third),
            "um unlock novo rotaciona o salt"
        );
    }

    #[test]
    fn saving_many_times_never_derives_the_key_again() {
        // Guarda de regressão para a UI travada: a invariante é que **uma
        // gravação não paga argon2** — a chave derivada no unlock é reaproveitada.
        //
        // Até 30/09/2026 isto era medido em tempo ("10 gravações custam menos que
        // 3 derivações") e piscava na CI: cada gravação faz `sync_all()`, e o
        // disco lento do runner contra um argon2 otimizado (dependências em
        // opt-level 3 no perfil de teste) estourava o teto sem regressão nenhuma.
        // Contar derivações prova a invariante sem depender de disco nem de CPU.
        let s = store("save-cost");
        s.load_with_password(SAMPLE_PASSWORD).unwrap();
        s.add(account(1, "One")).unwrap();

        let before = crate::data::crypto::DERIVE_KEY_CALLS.with(|calls| calls.get());
        for id in 2..=11 {
            s.add(account(id, &format!("U{id}"))).unwrap();
        }
        let derivations = crate::data::crypto::DERIVE_KEY_CALLS.with(|calls| calls.get()) - before;

        assert_eq!(ids(&s).len(), 11);
        assert_eq!(
            derivations, 0,
            "10 gravações fizeram {derivations} derivações argon2: cada gravação voltou a pagar o unlock"
        );
    }
}

#[cfg(test)]
mod vault_migration_tests {
    use super::*;

    /// Abre de novo o mesmo arquivo, como o app faria depois de reiniciar.
    fn reopen(store: &AccountStore) -> AccountStore {
        AccountStore::new(store.file_path.clone())
    }

    /// Store num arquivo temporário, com limpeza de **todos** os arquivos que o
    /// vault pode deixar: o `.key`, o `.json.bak` e os `.tmp`.
    struct TempVault {
        store: AccountStore,
    }

    impl Drop for TempVault {
        fn drop(&mut self) {
            let path = self.store.file_path.clone();
            for extra in [
                "json.tmp",
                "json.bak",
                "json.rekey.bak",
                "json.copy.tmp",
                "json.1",
                "json.2",
                "json.3",
                "json.4",
                "json.5",
                "key",
                "key.tmp",
                "key.probe",
            ] {
                let _ = fs::remove_file(path.with_extension(extra));
            }
            let _ = fs::remove_file(&path);
        }
    }

    impl std::ops::Deref for TempVault {
        type Target = AccountStore;
        fn deref(&self) -> &AccountStore {
            &self.store
        }
    }

    fn vault(name: &str) -> TempVault {
        crypto::init();
        let nanos = {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            format!("{clock}-{}", SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        };
        TempVault {
            store: AccountStore::new(
                std::env::temp_dir().join(format!("ram-vault-{name}-{nanos}.json")),
            ),
        }
    }

    fn sample_accounts() -> Vec<Account> {
        vec![
            Account::new(
                "_|WARNING:-DO-NOT-SHARE-COOKIE-1".to_string(),
                "Main".to_string(),
                111,
            ),
            Account::new(
                "_|WARNING:-DO-NOT-SHARE-COOKIE-2".to_string(),
                "Alt".to_string(),
                222,
            ),
        ]
    }

    fn bak_path(store: &AccountStore) -> PathBuf {
        store.file_path.with_extension("json.bak")
    }

    fn key_path(store: &AccountStore) -> PathBuf {
        store.file_path.with_extension("key")
    }

    /// Hex só para montar arquivos `.key` no teste.
    fn hex_for_test(bytes: &[u8]) -> String {
        use std::fmt::Write;
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            let _ = write!(out, "{:02x}", byte);
        }
        out
    }

    /// A chave mestra que o `.key` entrega **sem** contar com o DPAPI.
    ///
    /// É assim que se pergunta "o embrulho do aparelho ainda está vivo?": copia o
    /// arquivo sem o campo `dpapi` e tenta abrir a cópia. Não mexe no original.
    fn master_key_without_dpapi_blob(key_path: &std::path::Path) -> Option<Vec<u8>> {
        let raw = fs::read(key_path).ok()?;
        let mut file: serde_json::Value = serde_json::from_slice(&raw).ok()?;
        file.as_object_mut()?.remove("dpapi");
        let probe = key_path.with_extension("key.probe");
        fs::write(&probe, serde_json::to_vec(&file).ok()?).ok()?;
        let recovered = crate::data::vault_key::load_master_key(&probe).map(|r| r.master);
        let _ = fs::remove_file(&probe);
        recovered
    }

    /// Um `AccountData.json` em JSON puro (o formato que deixava o cookie de
    /// todas as contas legível para qualquer programa) tem que virar vault
    /// cifrado na primeira abertura, sem perder uma conta.
    #[test]
    fn a_plain_json_vault_is_migrated_to_encrypted_and_keeps_every_account() {
        let store = vault("migrate-plain");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();

        store.load().expect("abrir um vault em texto puro");

        // 1. O arquivo no disco não é mais texto puro.
        let on_disk = fs::read(&store.file_path).unwrap();
        assert!(
            crypto::is_encrypted(&on_disk),
            "o vault continuou em texto puro"
        );
        assert!(
            !on_disk
                .windows(30)
                .any(|w| w == b"_|WARNING:-DO-NOT-SHARE-COOKIE"),
            "o cookie vazou em texto no vault cifrado"
        );

        // 2. Nenhuma conta se perdeu.
        let loaded = store.get_all().unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].user_id, 111);
        assert_eq!(loaded[1].user_id, 222);
        assert_eq!(loaded[0].security_token, "_|WARNING:-DO-NOT-SHARE-COOKIE-1");

        // 3. Um store novo abre o arquivo migrado **sem senha**.
        let reopened = reopen(&store);
        reopened.load().expect("reabrir o vault migrado");
        assert!(!reopened.needs_password().unwrap());
        assert_eq!(reopened.get_all().unwrap()[1].username, "Alt");
    }

    /// A migração troca o formato do arquivo: é o único momento em que o usuário
    /// pode perder as contas. O `.json.bak` tem que existir **antes** disso.
    #[test]
    fn the_migration_leaves_a_json_bak_copy_of_the_plain_vault() {
        let store = vault("migrate-backup");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();

        store.load().expect("abrir");

        let backup = bak_path(&store);
        assert!(backup.exists(), "a migração não deixou .json.bak");
        assert_eq!(
            fs::read(&backup).unwrap(),
            plain,
            "o .json.bak tem que ser o arquivo de antes, byte a byte"
        );
    }

    /// Quando a chave do aparelho **não** pode ser recuperada, o vault fica como
    /// está e o app reporta onde está o backup. Apagar ou regravar aqui é perder
    /// as contas do usuário — pior que ficar sem criptografia.
    #[test]
    fn an_unrecoverable_device_key_never_touches_the_vault_and_reports_the_backup() {
        let store = vault("unrecoverable");
        let foreign = crypto::device_hash_for_identifier("aparelho-que-nao-existe-mais");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        let encrypted = crypto::encrypt(&json, &foreign).unwrap();
        fs::write(&store.file_path, &encrypted).unwrap();
        // Um `.key` que só abre com o hash daquele outro aparelho: é o caso
        // "reinstalei o Windows" / "o antivírus trocou o arquivo".
        let device_blob = crypto::encrypt(&"00".repeat(32), &foreign).unwrap();
        fs::write(
            key_path(&store),
            serde_json::json!({ "v": 1, "device": hex_for_test(&device_blob) }).to_string(),
        )
        .unwrap();

        let err = store
            .load()
            .expect_err("não pode abrir com chave irrecuperável");

        // 1. A mensagem diz o que aconteceu e onde procurar a cópia. Qual cópia
        //    ela cita depende de o `.json.bak` existir — isso é o M5, coberto por
        //    `the_locked_vault_message_only_points_at_a_backup_that_exists`.
        assert!(
            err.contains("backup"),
            "a mensagem não diz onde está o backup: {err}"
        );
        assert!(
            err.contains("Nothing was deleted or overwritten"),
            "a mensagem não deixa claro que o arquivo está intacto: {err}"
        );
        // 2. Nada de segredo na mensagem de erro.
        assert!(
            !err.contains("_|WARNING"),
            "cookie na mensagem de erro: {err}"
        );
        // 3. O arquivo está exatamente como estava.
        assert_eq!(fs::read(&store.file_path).unwrap(), encrypted);
        // 4. E nenhuma gravação passa por cima dele.
        assert!(store
            .add(Account::new("c".to_string(), "Nova".to_string(), 999))
            .is_err());
        assert_eq!(fs::read(&store.file_path).unwrap(), encrypted);
    }

    /// Quem já tem senha continua como está: a senha manda, e o arquivo de chave
    /// do aparelho sai de cena (senão o vault abriria sem a senha).
    #[test]
    fn setting_a_password_removes_the_key_file_and_makes_the_vault_need_it() {
        let store = vault("set-password");
        fs::write(
            &store.file_path,
            serde_json::to_vec(&sample_accounts()).unwrap(),
        )
        .unwrap();
        store.load().expect("migrar");
        assert!(
            key_path(&store).exists(),
            "a migração tinha que criar o .key"
        );

        store
            .set_password(Some("senha-bem-comprida"))
            .expect("definir senha");

        assert!(!key_path(&store).exists(), "o .key sobrou depois da senha");
        assert!(crypto::is_encrypted(&fs::read(&store.file_path).unwrap()));

        let reopened = reopen(&store);
        assert!(
            reopened.load().is_err(),
            "abriu um vault de senha sem a senha"
        );
        assert!(reopened.needs_password().unwrap());
        reopened
            .load_with_password("senha-bem-comprida")
            .expect("destrancar");
        assert_eq!(reopened.get_all().unwrap().len(), 2);
    }

    /// Tirar a senha volta para a chave do aparelho — **não** para texto puro.
    #[test]
    fn clearing_the_password_goes_back_to_the_device_key_not_to_plain_text() {
        let store = vault("clear-password");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        let encrypted =
            crypto::encrypt(&json, &crypto::hash_password("senha-bem-comprida")).unwrap();
        fs::write(&store.file_path, &encrypted).unwrap();
        store
            .load_with_password("senha-bem-comprida")
            .expect("destrancar");

        store.set_password(None).expect("tirar a senha");

        let on_disk = fs::read(&store.file_path).unwrap();
        assert!(
            crypto::is_encrypted(&on_disk),
            "tirar a senha gravou o vault em texto puro"
        );
        assert!(key_path(&store).exists(), "não criou o .key");

        let reopened = reopen(&store);
        reopened.load().expect("abrir com a chave do aparelho");
        assert!(!reopened.needs_password().unwrap());
        assert_eq!(reopened.get_all().unwrap().len(), 2);
    }

    /// Instalação nova: a primeira conta já entra num vault cifrado. Sem isto, o
    /// arquivo nasceria em texto puro e a migração nunca aconteceria.
    #[test]
    fn a_brand_new_vault_is_encrypted_from_the_first_account() {
        let store = vault("brand-new");
        store.load().expect("abrir um vault que não existe");

        store
            .add(Account::new(
                "_|WARNING:-DO-NOT-SHARE-NEW".to_string(),
                "Nova".to_string(),
                7,
            ))
            .expect("adicionar");

        let on_disk = fs::read(&store.file_path).unwrap();
        assert!(
            crypto::is_encrypted(&on_disk),
            "vault novo nasceu em texto puro"
        );
        assert!(key_path(&store).exists());
    }

    /// Vault cifrado **sem** `.key` é vault de senha: a ausência do arquivo é o
    /// sinal que evita gastar um argon2 por candidato de aparelho a cada boot.
    #[test]
    fn an_encrypted_vault_without_a_key_file_asks_for_the_password() {
        let store = vault("password-only");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        let encrypted =
            crypto::encrypt(&json, &crypto::hash_password("senha-bem-comprida")).unwrap();
        fs::write(&store.file_path, &encrypted).unwrap();

        assert!(store.load().is_err());
        assert!(store.needs_password().unwrap());
        assert!(
            !bak_path(&store).exists(),
            "não migrou nada, não podia ter backup"
        );
        assert_eq!(fs::read(&store.file_path).unwrap(), encrypted);
    }

    /// **Critical 1.** O segundo embrulho não pode morrer em silêncio.
    ///
    /// Se o nome do PC muda, o blob `device` fica preso ao nome antigo, mas o
    /// DPAPI continua abrindo — e ninguém percebe. Meses depois o perfil é
    /// recriado (**o caso exato para o qual os dois embrulhos existem**) e não
    /// sobra nenhum caminho. Todo open bem-sucedido tem que deixar os **dois**
    /// embrulhos válidos para os identificadores de agora.
    #[cfg(target_os = "windows")]
    #[test]
    fn opening_the_vault_rewraps_a_device_blob_left_behind_by_an_identifier_change() {
        let store = vault("stale-device-wrapper");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Presa".to_string(), 77))
            .expect("adicionar");

        // Estado de "o PC foi renomeado depois de o .key ser criado": o DPAPI
        // abre, o blob do aparelho está preso a um identificador que não existe.
        let master = crate::data::vault_key::load_master_key(&key_path(&store))
            .expect("recuperar a chave")
            .master;
        let foreign = crypto::device_hash_for_identifier("NOME-ANTIGO-DO-PC");
        crate::data::vault_key::store_master_key(&key_path(&store), &master, &foreign)
            .expect("gravar .key com identificador velho");

        // Pré-condição: sem o DPAPI, esse .key já não abre.
        assert!(
            master_key_without_dpapi_blob(&key_path(&store)).is_none(),
            "o teste não montou o estado que queria"
        );

        // Um boot normal: o DPAPI abre e nada parece errado.
        let reopened = reopen(&store);
        reopened.load().expect("abrir pelo DPAPI");
        assert_eq!(reopened.get_all().unwrap()[0].user_id, 77);

        // O que este teste protege: o blob do aparelho tem que ter sido
        // regravado com o identificador de agora.
        assert_eq!(
            master_key_without_dpapi_blob(&key_path(&store)).as_deref(),
            Some(master.as_slice()),
            "o embrulho do aparelho continuou preso ao identificador velho"
        );
    }

    /// **Quebra 1, a filha da correção do Critical 1.** O `.key` que **existe mas
    /// não abre** é pior que o que falta: só `!exists` era conferido, então um
    /// `.key` vazio/truncado (queda de energia, `ENOSPC`, antivírus prendendo
    /// handle entre o write e o rename) passava o dia inteiro sem ninguém notar —
    /// o master está na memória — e só aparecia no boot seguinte, como lockout.
    ///
    /// E a janela para isso ficou **por boot** em vez de uma vez na vida do
    /// arquivo, justamente porque a correção do Critical 1 regrava sempre. Esta é
    /// a rede que faltava embaixo dela.
    #[test]
    fn a_save_repairs_a_key_file_that_exists_but_no_longer_opens() {
        let store = vault("key-corrupt");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Antes".to_string(), 1))
            .expect("primeira conta");

        // Queda de energia no meio da regravação: o arquivo ficou, o conteúdo não.
        fs::write(key_path(&store), b"").unwrap();
        assert!(key_path(&store).exists(), "o arquivo continua existindo");
        assert!(
            crate::data::vault_key::load_master_key(&key_path(&store)).is_none(),
            "o teste não montou um .key ilegível"
        );

        store
            .add(Account::new("cookie".to_string(), "Depois".to_string(), 2))
            .expect("gravar com o .key ilegível");

        assert!(
            crate::data::vault_key::load_master_key(&key_path(&store)).is_some(),
            "a gravação não reparou o .key ilegível"
        );
        let reopened = reopen(&store);
        reopened.load().expect("reabrir depois do reparo");
        assert_eq!(reopened.get_all().unwrap().len(), 2);
    }

    /// **Quebra 1, segunda metade.** `eprintln!` numa build GUI não vai a lugar
    /// nenhum. Quando o reparo do `.key` não é possível, o usuário tem que ficar
    /// sabendo **no dia em que o arquivo fica ruim**, não no boot seguinte.
    #[test]
    fn a_key_file_that_cannot_be_repaired_raises_a_warning_for_the_ui() {
        let store = vault("key-warning");
        store.load().expect("abrir vault novo");
        assert!(store.vault_key_warning().is_none(), "nasceu avisando");

        // Um diretório no lugar do `.key`: ilegível **e** impossível de regravar.
        fs::remove_file(key_path(&store)).unwrap();
        fs::create_dir(key_path(&store)).unwrap();

        // A gravação continua funcionando — travá-la deixaria o usuário sem poder
        // cadastrar conta, e isso não devolve a chave.
        store
            .add(Account::new("cookie".to_string(), "Mesmo assim".to_string(), 9))
            .expect("a gravação não pode parar por causa do .key");

        let warning = store
            .vault_key_warning()
            .expect("a falha não chegou a lugar que a UI possa ler");
        // Estruturado, não frase pronta: é o que permite a UI traduzir.
        // Qual das duas variantes de "writeFailed" depende de como o SO reporta
        // um diretório no lugar do arquivo (no Windows vem como acesso negado, que
        // e indistinguivel de antivirus segurando o handle). O que este teste
        // garante e que a falha **chega** a UI.
        assert!(
            warning.code.starts_with("writeFailed"),
            "codigo inesperado: {}", warning.code
        );
        assert_eq!(warning.path, key_path(&store).display().to_string());
        let dump = format!("{:?}", warning);
        assert!(!dump.contains("cookie"), "segredo no aviso: {dump}");

        let _ = fs::remove_dir(key_path(&store));
    }

    /// **Quebra 2 da 3a rodada.** O reparo perguntava "abre?", não "abre para a
    /// chave **desta sessão**?". Pasta de dados em OneDrive/Dropbox (ou portátil
    /// sincronizado): o `.key` volta a uma versão anterior e o vault fica novo →
    /// `load_master_key` devolve `Some(master antigo)`, nenhum reparo acontece, o
    /// vault segue sendo gravado com o master da sessão, e o boot seguinte pede
    /// uma senha que nunca existiu.
    #[test]
    fn a_save_repairs_a_key_file_that_holds_a_different_master_key() {
        let store = vault("key-wrong-master");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Antes".to_string(), 1))
            .expect("primeira conta");

        // A sincronização de nuvem trouxe de volta um `.key` mais antigo: ele
        // **abre**, mas entrega outra chave mestra.
        let stale_master = crate::data::vault_key::generate_master_key();
        crate::data::vault_key::store_master_key(
            &key_path(&store),
            &stale_master,
            &crypto::primary_device_hash(),
        )
        .expect("plantar .key de outra chave");
        assert!(
            crate::data::vault_key::load_master_key(&key_path(&store)).is_some(),
            "o teste precisa de um .key que ABRE, só com a chave errada"
        );

        store
            .add(Account::new("cookie".to_string(), "Depois".to_string(), 2))
            .expect("gravar");

        // O `.key` tem que ter voltado a ser o desta sessão.
        let now = crate::data::vault_key::load_master_key(&key_path(&store))
            .expect("o .key tem que abrir")
            .master;
        assert_ne!(
            now, stale_master,
            "o .key continuou com a chave errada: o próximo boot pediria uma senha inexistente"
        );

        let reopened = reopen(&store);
        reopened.load().expect("reabrir");
        assert_eq!(reopened.get_all().unwrap().len(), 2);
    }

    /// **Quebra 4 da 3a rodada.** "Ilegível agora" não é "corrompido". Antivírus
    /// segurando o handle por um instante não pode disparar o aviso mais
    /// assustador que existe sobre um arquivo perfeito — alarme falso treina o
    /// dono a ignorar alarme, e aí a rede da Quebra 1 não vale nada.
    /// **N1: a rede não pode se desligar sozinha.** O braço "o `.key` está
    /// saudável" limpava o slot **inteiro**, inclusive avisos que falam do
    /// `AccountData.json` — e limpava **antes** de a gravação acontecer.
    ///
    /// Sequência que apagava a única rede: a migração falha → faixa vermelha
    /// "continua em texto puro" → qualquer gravação seguinte entra em
    /// `save_locked`, o `.key` está perfeito → aviso apagado → a gravação falha de
    /// novo. E essa "gravação seguinte" pode ser um ciclo de Auto Rejoin, sem o
    /// dono clicar em nada.
    #[test]
    fn a_healthy_key_file_does_not_erase_a_warning_about_the_account_file() {
        let store = vault("scoped-clear");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Antes".to_string(), 1))
            .unwrap();

        // Aviso sobre o **vault**, não sobre a chave.
        store.set_key_warning(VaultKeyWarning::migration_failed(
            &store.file_path,
            "tmp bloqueado",
        ));

        // O `.key` está perfeito, então o braço saudável roda — e não pode levar
        // embora um aviso que não é dele.
        store.clear_key_warning_for(&key_path(&store));

        let warning = store
            .vault_key_warning()
            .expect("o aviso do vault foi apagado pelo braço do .key");
        assert_eq!(warning.code, "migrationFailed");

        // Só o escopo do próprio arquivo limpa.
        store.clear_key_warning_for(&store.file_path);
        assert!(store.vault_key_warning().is_none());
    }

    /// **O mesmo defeito do N1, num segundo sítio.** `refresh_key_file` também
    /// limpava sem escopo, e também **antes** de a gravação do vault acontecer:
    /// com `migrationFailed` no slot, bastava um save cujo `.key` não guardasse o
    /// master atual para a faixa vermelha sumir — e se a gravação falhasse em
    /// seguida, o dono ficava com o arquivo legível e **sem faixa**.
    ///
    /// A invariante é: **nenhum caminho limpa aviso de escopo alheio.**
    #[test]
    fn repairing_the_key_file_does_not_erase_a_warning_about_the_account_file() {
        let store = vault("refresh-scoped-clear");
        store.load().expect("abrir vault novo");

        store.set_key_warning(VaultKeyWarning::migration_failed(
            &store.file_path,
            "a migração falhou antes",
        ));

        // O reparo do `.key` dá certo — e não pode levar junto o aviso do vault.
        let master = crate::data::vault_key::load_master_key(&key_path(&store))
            .expect("recuperar a chave")
            .master;
        assert!(store.refresh_key_file(&master), "o reparo tinha que dar certo");

        let warning = store
            .vault_key_warning()
            .expect("o reparo do .key apagou o aviso do AccountData.json");
        assert_eq!(warning.code, "migrationFailed");
    }

    /// **N2: nunca rebaixar gravidade.** O slot é único e last-write-wins, e os
    /// dois avisos co-ocorrem no mesmo tipo de volume (share de rede, FS de
    /// nuvem): `writeFailed` (vermelho, "faça backup agora") virava
    /// `syncUnconfirmed` (âmbar) 26 linhas depois, no mesmo save.
    #[test]
    fn a_mild_warning_never_replaces_a_severe_one() {
        let store = vault("severity");
        let key = key_path(&store);

        store.set_key_warning(VaultKeyWarning::write_failed(&key, "disco cheio", false));
        store.set_key_warning(VaultKeyWarning::sync_unconfirmed(&store.file_path));
        assert_eq!(
            store.vault_key_warning().unwrap().code,
            "writeFailed",
            "aviso grave foi rebaixado para âmbar"
        );

        // `migrationFailed` também é grave, e um âmbar não o encobre.
        store.clear_key_warning();
        store.set_key_warning(VaultKeyWarning::migration_failed(&store.file_path, "x"));
        store.set_key_warning(VaultKeyWarning::weak_wrapper(&key));
        assert_eq!(store.vault_key_warning().unwrap().code, "migrationFailed");

        // Grave **sobre** grave troca (a informação mais recente vale).
        store.set_key_warning(VaultKeyWarning::write_failed(&key, "outro", false));
        assert_eq!(store.vault_key_warning().unwrap().code, "writeFailed");

        // E âmbar sobre âmbar também troca: nada fica preso.
        store.clear_key_warning();
        store.set_key_warning(VaultKeyWarning::weak_wrapper(&key));
        store.set_key_warning(VaultKeyWarning::sync_unconfirmed(&store.file_path));
        assert_eq!(store.vault_key_warning().unwrap().code, "syncUnconfirmed");
    }

    /// Uma gravação bem-sucedida e cifrada resolve o `migrationFailed`: o arquivo
    /// deixou de estar em texto puro. Mas só **depois** de dar certo.
    #[test]
    fn a_successful_encrypted_save_resolves_the_plain_text_warning() {
        let store = vault("resolve-migration");
        store.load().expect("abrir vault novo");
        store.set_key_warning(VaultKeyWarning::migration_failed(
            &store.file_path,
            "falhou antes",
        ));

        store
            .add(Account::new("cookie".to_string(), "Depois".to_string(), 2))
            .expect("gravar");

        assert!(
            crypto::is_encrypted(&fs::read(&store.file_path).unwrap()),
            "o teste precisa de uma gravação cifrada de verdade"
        );
        assert!(
            store.vault_key_warning().is_none(),
            "o arquivo está cifrado agora; o aviso de texto puro tinha que sair"
        );
    }

    #[test]
    fn a_healthy_save_clears_a_warning_that_was_left_over() {
        let store = vault("key-transient");
        store.load().expect("abrir vault novo");

        store.set_key_warning(VaultKeyWarning::weak_wrapper(&key_path(&store)));
        assert!(store.vault_key_warning().is_some());

        store
            .add(Account::new("cookie".to_string(), "Limpa".to_string(), 8))
            .expect("gravar");

        assert!(
            store.vault_key_warning().is_none(),
            "gravação saudável não limpou o aviso antigo"
        );
    }

    /// **A2 do checkup.** A faixa só era lida no boot, em `loadAccounts` e no erro
    /// de trocar a criptografia. Gravador de fundo — Auto Rejoin a cada ciclo,
    /// Watcher, servidor HTTP — não dispara nenhuma dessas leituras: com o Auto
    /// Rejoin rodando a noite inteira, o `.key` que ficava ruim às 3h gerava o
    /// aviso só no backend, o dono fechava o app de manhã sem ver nada, e o boot
    /// seguinte caía em lockout. Toda mudança do aviso tem que sair do store na
    /// hora, pelo canal que a janela escuta.
    #[test]
    fn a_warning_raised_by_a_background_write_reaches_the_ui_right_away() {
        let store = vault("warning-reaches-ui");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Main".to_string(), 1))
            .expect("adicionar");
        let changes = store.watch_key_warning();

        // Às 3h o `.key` vira algo que não abre nem aceita ser regravado.
        fs::remove_file(key_path(&store)).unwrap();
        fs::create_dir(key_path(&store)).unwrap();

        // Um ciclo do Auto Rejoin grava, sem ninguém na frente da tela.
        store
            .mark_used(1)
            .expect("a gravação não para por causa do .key");

        let raised = changes
            .try_recv()
            .expect("o aviso ficou só no backend: a faixa nunca apareceria")
            .expect("chegou 'sem aviso' no lugar do aviso");
        assert!(raised.code.starts_with("writeFailed"), "{}", raised.code);
        assert_eq!(raised.path, key_path(&store).display().to_string());

        // O ciclo seguinte bate no mesmo problema: a mesma faixa não se repete.
        store.mark_used(1).expect("gravar de novo");
        assert!(
            changes.try_recv().is_err(),
            "o mesmo aviso foi publicado de novo"
        );

        // Resolvido por outra gravação de fundo: a faixa tem que sair sozinha.
        fs::remove_dir(key_path(&store)).unwrap();
        store.mark_used(1).expect("gravar com o .key de volta");
        assert_eq!(
            changes.try_recv().expect("a resolução não chegou à UI"),
            None,
            "a faixa ficaria na tela depois de o problema sumir"
        );
    }

    /// **O fail-open mais grave que sobrou.** Quando a migração falha fora do
    /// `.key` — a cópia de segurança ou a regravação —, o app subia normal, a tela
    /// dizia "Device Key", e o `AccountData.json` continuava em **texto puro** com
    /// o cookie de todas as contas, sem um sinal em lugar nenhum: o `Err` do
    /// `load()` morria num `eprintln!`, o `load_failed` já tinha sido limpo e
    /// `needs_password()` era `false`.
    #[test]
    fn a_failed_migration_warns_that_the_account_file_is_still_plain_text() {
        let store = vault("migration-fails");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();
        // Diretório no lugar do `.json.bak`: a cópia de segurança vai falhar, e sem
        // cópia a migração **aborta** (regra da tarefa).
        fs::create_dir(bak_path(&store)).unwrap();

        let err = store.load().expect_err("a migração tem que falhar");

        // 1. O arquivo ficou **inteiro**, em texto puro.
        assert_eq!(fs::read(&store.file_path).unwrap(), plain);
        // 2. E as contas foram carregadas (o usuário continua usando o app).
        assert_eq!(store.get_all().unwrap().len(), 2);
        // 3. O que este teste protege: existe aviso para a UI mostrar.
        let warning = store
            .vault_key_warning()
            .expect("a migração falhou calada: o arquivo ficou em texto puro sem sinal nenhum");
        assert_eq!(warning.code, "migrationFailed");
        assert_eq!(warning.path, store.file_path.display().to_string());
        assert!(!err.is_empty());
        assert!(
            !format!("{:?}", warning).contains("_|WARNING"),
            "segredo no aviso"
        );

        let _ = fs::remove_dir(bak_path(&store));
    }

    /// **A6 do checkup.** A migração que não consegue criar o `.key` deixava na
    /// faixa o aviso **do `.key`**: `migrationFailed` só entrava com o slot vazio,
    /// e `refresh_key_file` já tinha gravado `writeFailed` (ou o transitório). A
    /// faixa dizia "tento de novo na próxima alteração" — falso: sem sessão, o
    /// `save_locked` nem toca no `.key` — ou "pode não abrir depois de fechar" —
    /// falso: o arquivo está em texto puro e abre. O que importa é o cookie de
    /// todas as contas legível, que é o `migrationFailed`. Ele tem que vencer.
    #[test]
    fn a_migration_that_cannot_create_the_key_file_says_the_file_is_still_plain_text() {
        let store = vault("migration-no-key");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();
        // Diretório no lugar do `.key`: a chave não pode ser criada.
        fs::create_dir(key_path(&store)).unwrap();

        store.load().expect_err("a migração tem que falhar");

        assert_eq!(
            fs::read(&store.file_path).unwrap(),
            plain,
            "o arquivo tinha que ficar inteiro, em texto puro"
        );
        let warning = store
            .vault_key_warning()
            .expect("a migração falhou calada");
        assert_eq!(
            warning.code, "migrationFailed",
            "a faixa fala do .key quando o que importa é o arquivo em texto puro"
        );
        assert_eq!(warning.path, store.file_path.display().to_string());

        let _ = fs::remove_dir(key_path(&store));
    }

    /// **A6, pelo caminho que a própria faixa manda seguir.** O `migrationFailed`
    /// diz "abra Change Encryption Method para tentar de novo". Se a nova
    /// tentativa (`set_password(None)`) bate no mesmo `.key` impossível, o
    /// `writeFailed` dela trocava a faixa (mesma gravidade, o mais novo vence) e
    /// voltava a falar do `.key` — com o arquivo ainda em texto puro.
    #[test]
    fn retrying_the_device_key_while_still_plain_text_keeps_saying_plain_text() {
        let store = vault("retry-still-plain");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();
        fs::create_dir(key_path(&store)).unwrap();
        store.load().expect_err("a migração tem que falhar");

        store
            .set_password(None)
            .expect_err("a chave continua sem poder ser criada");

        assert_eq!(fs::read(&store.file_path).unwrap(), plain);
        assert_eq!(
            store.vault_key_warning().expect("sem aviso").code,
            "migrationFailed",
            "a nova tentativa trocou 'texto puro' por um aviso sobre o .key"
        );

        let _ = fs::remove_dir(key_path(&store));
    }

    /// **Fail-open na guarda que protege a única cópia da chave.**
    /// `is_encrypted().unwrap_or(false)` fazia "não consegui saber" virar "não
    /// existe vault", e é essa guarda que decide se uma chave mestra nova pode ser
    /// sorteada por cima da antiga.
    #[test]
    fn not_knowing_whether_a_vault_exists_counts_as_it_existing() {
        let store = vault("fail-safe-guard");
        // Um diretório no lugar do vault: `is_encrypted()` devolve `Err`.
        fs::create_dir(&store.file_path).unwrap();

        assert!(
            store.is_encrypted().is_err(),
            "o teste precisa de um vault ilegível"
        );
        assert!(
            store.vault_may_hold_data(),
            "não saber se existe vault cifrado tem que contar como 'existe'"
        );

        let _ = fs::remove_dir(&store.file_path);
        // E o caminho normal continua respondendo a verdade.
        assert!(!store.vault_may_hold_data(), "sem arquivo, não há o que perder");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "X".to_string(), 1))
            .unwrap();
        assert!(store.vault_may_hold_data(), "agora há vault cifrado");
    }

    /// **Aviso grudado.** Depois de definir senha o `.key` é apagado, então um
    /// aviso sobre ele é falso alarme — e nenhum caminho de sessão-com-senha
    /// alcançava o `clear_key_warning`, então a faixa vermelha ficava na tela o
    /// resto da sessão apontando para um arquivo que não existe mais.
    #[test]
    fn setting_a_password_clears_a_warning_about_a_key_that_no_longer_matters() {
        let store = vault("warning-sticks");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Antes".to_string(), 1))
            .unwrap();
        store.set_key_warning(VaultKeyWarning::write_failed(
            &key_path(&store),
            "acesso negado",
            false,
        ));
        assert!(store.vault_key_warning().is_some());

        store
            .set_password(Some("senha-bem-comprida"))
            .expect("definir senha");

        assert!(!key_path(&store).exists(), "o .key tinha que ter saído");
        assert!(
            store.vault_key_warning().is_none(),
            "faixa vermelha ficou apontando para um .key que acabou de ser apagado"
        );
    }

    /// O canal que existe para observar falhas não pode falhar sem ser observado:
    /// com o mutex envenenado, `if let Ok(..)` descartava a escrita e
    /// `.lock().ok()` respondia "tudo em ordem".
    #[test]
    fn a_poisoned_warning_mutex_still_reports_the_warning() {
        let store = vault("poisoned-warning");
        let path = key_path(&store);

        let _ = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    let _guard = store.key_warning.lock().unwrap();
                    panic!("envenena o mutex de propósito");
                })
                .join()
        });
        assert!(
            store.key_warning.lock().is_err(),
            "o teste precisa do mutex envenenado"
        );

        store.set_key_warning(VaultKeyWarning::weak_wrapper(&path));
        let warning = store
            .vault_key_warning()
            .expect("mutex envenenado não pode virar 'tudo em ordem'");
        assert_eq!(warning.code, "weakWrapper");

        store.clear_key_warning();
        assert!(store.vault_key_warning().is_none());
    }

    /// **Quebra 3 da 3a rodada.** A inversão do latch trancou o único caminho que
    /// devia recarregar: um `AccountData.json` em texto puro restaurado de backup
    /// passa por `migrate_plain_vault` → `save_locked`, e o próprio latch recusava.
    /// O dono recebia "não foi possível reler" **depois** de a leitura funcionar.
    ///
    /// A regra: o latch existe para impedir que memória **velha** sobrescreva o
    /// arquivo; depois de um `load()` bem-sucedido a memória **é** o arquivo.
    #[test]
    fn a_locked_store_can_still_reload_and_migrate_a_restored_plain_vault() {
        let store = vault("restore-plain-migrates");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();

        // Foi o que a restauração fez: trancou antes de qualquer releitura.
        store.lock_writes_until_restart("o arquivo de contas foi restaurado");

        store
            .load()
            .expect("reler um vault restaurado em texto puro tem que funcionar");

        // Migrou de verdade, não só leu.
        assert!(
            crypto::is_encrypted(&fs::read(&store.file_path).unwrap()),
            "leu mas não migrou"
        );
        assert_eq!(store.get_all().unwrap().len(), 2);
        // E a gravação está liberada, porque a memória é o arquivo.
        store
            .add(Account::new("cookie".to_string(), "Nova".to_string(), 3))
            .expect("depois de reler, pode gravar");
    }

    /// **Quebra 5 da 3a rodada.** A criação do `.key` no **primeiro boot** (e em
    /// `set_password(None)`) descartava o `StoredKeyHealth` e, quando falhava,
    /// morria num `eprintln!` do `lib.rs` — o padrão que a Quebra 1 mandou matar.
    #[test]
    fn a_first_boot_that_cannot_create_the_key_file_warns_instead_of_going_silent() {
        let store = vault("first-boot-no-key");
        // Diretório no lugar do `.key`: a criação vai falhar.
        fs::create_dir(key_path(&store)).unwrap();

        let err = store.load().expect_err("não deve dizer que deu tudo certo");

        assert!(
            err.to_lowercase().contains("key file"),
            "o erro não explica o que falhou: {err}"
        );
        assert!(
            store.vault_key_warning().is_some(),
            "o primeiro boot falhou calado: nada para a UI mostrar"
        );
        // **A6.** Sem chave, o store segue sem segredo e grava as contas em texto
        // puro — é isso que a faixa tem que dizer, como o próprio erro acima diz
        // ("left unencrypted"). O `writeFailed` que ficava aqui falava de um
        // `.key` do qual nada depende ("pode não abrir depois de fechar"), sobre
        // um arquivo que vai abrir porque está legível.
        let warning = store.vault_key_warning().unwrap();
        assert_eq!(warning.code, "migrationFailed", "{}", warning.code);
        assert_eq!(warning.path, store.file_path.display().to_string());

        let _ = fs::remove_dir(key_path(&store));
    }

    /// **Quebra 5.** `.key` que abre mas não é o deste vault não é só órfão de
    /// `set_password`: quem copia um `AccountData.json` antigo por cima, ou
    /// restaura um vault de um zip com a chave de outro, cai aqui **sem nunca ter
    /// tido senha**. Pedir senha e parar é um beco sem saída.
    #[test]
    fn a_vault_locked_by_another_device_key_says_how_to_get_out() {
        let store = vault("foreign-master");
        // Vault cifrado por **outra** chave mestra, com um `.key` local válido.
        let other_master = crate::data::vault_key::generate_master_key();
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        fs::write(
            &store.file_path,
            crypto::encrypt(
                &json,
                &crate::data::vault_key::master_password_hash(&other_master),
            )
            .unwrap(),
        )
        .unwrap();
        crate::data::vault_key::store_master_key(
            &key_path(&store),
            &crate::data::vault_key::generate_master_key(),
            &crypto::primary_device_hash(),
        )
        .unwrap();

        let err = store.load().expect_err("não abre");

        assert!(err.contains("Password required"), "{err}");
        assert!(
            err.contains(&key_path(&store).display().to_string()),
            "não diz qual arquivo de chave restaurar: {err}"
        );
        assert!(
            err.to_lowercase().contains("never set a password"),
            "não cobre quem nunca definiu senha: {err}"
        );
        assert!(
            err.contains("Nothing was deleted or overwritten"),
            "não tranquiliza sobre o arquivo: {err}"
        );
    }

    /// **A4 do checkup.** `set_password(Some)` trocava a sessão pela da senha
    /// **antes** de gravar. Com a gravação falhando (antivírus segurando o
    /// `AccountData.json` na troca), a UI dizia que não tinha aplicado — o
    /// `EncryptionMethod` não mudava e o `.key` continuava no disco —, mas a
    /// próxima gravação de fundo que desse certo cifrava o vault com a senha. No
    /// boot seguinte, `.key` presente com vault de senha dava "if you never set a
    /// password... restore the matching AccountData.key": o conselho errado para
    /// quem só precisava digitar a senha que a tela disse não ter valido.
    #[test]
    fn a_password_that_could_not_be_saved_does_not_take_effect() {
        let store = vault("password-not-saved");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Main".to_string(), 1))
            .expect("adicionar");
        let on_disk = fs::read(&store.file_path).unwrap();

        // Um diretório no lugar do `.json.tmp` faz a gravação falhar antes da
        // troca atômica — como o antivírus segurando o arquivo.
        let tmp = store.file_path.with_extension("json.tmp");
        fs::create_dir(&tmp).unwrap();
        store
            .set_password(Some("senha-bem-comprida"))
            .expect_err("a gravação tinha que falhar");
        fs::remove_dir(&tmp).unwrap();

        assert_eq!(
            fs::read(&store.file_path).unwrap(),
            on_disk,
            "o vault mudou apesar do erro"
        );
        assert!(key_path(&store).exists(), "a senha não valeu: o .key fica");
        assert!(
            !store.has_user_password().unwrap(),
            "a UI disse que não aplicou, mas a sessão já era a da senha"
        );

        // A próxima gravação de fundo (um ciclo do Auto Rejoin)...
        store.mark_used(1).expect("gravar depois");
        // ...continua com a chave do aparelho, como a UI disse. A troca de
        // proteção **não** fica pendente (auditoria de 05/12/2026), ao contrário
        // das mudanças de conta.
        let reopened = reopen(&store);
        reopened
            .load()
            .expect("o boot seguinte tem que abrir sem senha: a senha não foi aplicada");
        assert!(!reopened.has_user_password().unwrap());
    }

    /// O espelho do teste acima: **tirar** a senha que não foi gravada também
    /// não passa a valer. A sessão já era a da chave do aparelho antes da
    /// gravação; com ela falhando, a UI dizia que a senha ficou, e a próxima
    /// gravação de fundo tirava a senha mesmo assim.
    #[test]
    fn removing_the_password_that_could_not_be_saved_does_not_take_effect() {
        let store = vault("password-removal-not-saved");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Main".to_string(), 1))
            .expect("adicionar");
        store.set_password(Some("senha-bem-comprida")).expect("pôr a senha");

        let tmp = store.file_path.with_extension("json.tmp");
        fs::create_dir(&tmp).unwrap();
        store
            .set_password(None)
            .expect_err("a gravação tinha que falhar");
        fs::remove_dir(&tmp).unwrap();

        assert!(
            store.has_user_password().unwrap(),
            "a UI disse que não aplicou, mas a sessão já era a da chave do aparelho"
        );
        assert!(
            !key_path(&store).exists(),
            "o .key da tentativa que falhou ficou ao lado de um vault de senha"
        );

        // A próxima gravação de fundo (um ciclo do Auto Rejoin)...
        store.mark_used(1).expect("gravar depois");
        // ...continua com a senha, como a UI disse.
        let reopened = reopen(&store);
        let _ = reopened.load();
        assert!(
            reopened.needs_password().unwrap(),
            "o boot seguinte abriu sem senha: a remoção que falhou passou a valer"
        );

        let _ = fs::remove_file(key_path(&store));
    }

    /// Tirar a senha quando o `.key` não pode ser criado não muda nada: o vault
    /// continua cifrado com a senha, e é ela que abre. Um aviso sobre o `.key`
    /// ("pode não abrir depois de fechar — ponha uma senha") para quem já tem
    /// senha é falso, e o erro não pode dizer que o arquivo ficou sem cifra.
    #[test]
    fn removing_the_password_without_a_key_file_keeps_the_password_and_warns_nothing() {
        let store = vault("password-removal-no-key");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Main".to_string(), 1))
            .expect("adicionar");
        store.set_password(Some("senha-bem-comprida")).expect("pôr a senha");
        let with_password = fs::read(&store.file_path).unwrap();
        // Não há `.key` (a senha o apagou), e um diretório no lugar do
        // `.key.tmp` faz a criação falhar — como disco cheio ou antivírus.
        let key_tmp = key_path(&store).with_extension("key.tmp");
        fs::create_dir(&key_tmp).unwrap();

        let err = store
            .set_password(None)
            .expect_err("sem .key não há chave do aparelho para trocar pela senha");

        assert!(
            store.vault_key_warning().is_none(),
            "aviso sobre o .key para quem continua com senha: {:?}",
            store.vault_key_warning()
        );
        assert!(
            !err.contains("unencrypted"),
            "o erro diz que o arquivo ficou sem cifra: {err}"
        );
        assert_eq!(fs::read(&store.file_path).unwrap(), with_password);
        assert!(store.has_user_password().unwrap());

        let _ = fs::remove_dir(&key_tmp);
    }

    /// **Quebra 4.** O `.json.rekey.bak` era cópia cifrada pela chave do aparelho
    /// com o `.key` apagado em seguida: nunca mais abria, ninguém limpava, nada
    /// avisava — o "arquivo com cara de backup que não abre com nada" que o
    /// próprio M7 usou como argumento. Não se cria mais, e sobra antiga é limpa.
    #[test]
    fn setting_a_password_leaves_no_dead_rekey_backup_behind() {
        let store = vault("no-dead-backup");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();
        store.load().expect("migrar");

        // Sobra de uma versão anterior do app: tem que sair de cena.
        let stale = store.file_path.with_extension("json.rekey.bak");
        fs::write(&stale, b"copia-cifrada-que-nao-abre-mais").unwrap();

        store
            .set_password(Some("senha-bem-comprida"))
            .expect("definir senha");

        assert!(
            !stale.exists(),
            "deixou um backup que não abre com nada: {}",
            stale.display()
        );
        // E a cópia que **abre** (texto puro, da migração) continua lá.
        assert_eq!(fs::read(bak_path(&store)).unwrap(), plain);
    }

    /// **Important 2.** O `.key` apagado com o app rodando (antivírus, limpeza de
    /// disco) não pode virar um dia inteiro de gravações que ninguém mais abre —
    /// contaminando também todo backup automático criado depois.
    #[test]
    fn a_save_puts_back_a_key_file_that_vanished_while_the_app_was_running() {
        let store = vault("key-vanished");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Antes".to_string(), 1))
            .expect("primeira conta");

        // O antivírus passa.
        fs::remove_file(key_path(&store)).unwrap();
        assert!(!key_path(&store).exists());

        store
            .add(Account::new("cookie".to_string(), "Depois".to_string(), 2))
            .expect("gravar depois de perder o .key");

        assert!(
            key_path(&store).exists(),
            "a gravação não recolocou o arquivo de chave"
        );

        // E o que ficou no disco abre de verdade num processo novo.
        let reopened = reopen(&store);
        reopened.load().expect("reabrir depois do sumiço");
        assert_eq!(reopened.get_all().unwrap().len(), 2);
    }

    /// **Important 1 / M6.** Restaurar backup deixa a memória velha: o segredo da
    /// sessão não é mais o do arquivo em disco. Gravar aí (um launch já chama
    /// `mark_used`) cifra o vault restaurado com o segredo antigo e o próximo
    /// boot não abre. Toda gravação tem que ser recusada até reiniciar.
    #[test]
    fn a_restore_latch_refuses_every_write_until_the_app_restarts() {
        let store = vault("restore-latch");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Original".to_string(), 5))
            .expect("adicionar");
        let on_disk = fs::read(&store.file_path).unwrap();

        store.lock_writes_until_restart("AccountData.json foi restaurado de um backup");

        let err = store
            .add(Account::new("cookie".to_string(), "Nova".to_string(), 6))
            .expect_err("gravação depois de restaurar tem que ser recusada");
        assert!(err.to_lowercase().contains("restart"), "{err}");
        assert_eq!(
            fs::read(&store.file_path).unwrap(),
            on_disk,
            "o arquivo restaurado foi sobrescrito"
        );
        // mark_used é o caminho do launch, e é por ele que o bug apareceria.
        assert!(store.mark_used(5).is_err());
        assert!(store.save().is_err());

        // **Quebra 3.** "Somente leitura" tem que ser literal: o latch é lido na
        // **entrada** de `set_password`, não só lá no fundo do `save_locked`.
        // Antes, ele já mexia em arquivo (cópia, e a regravação do `.key` no caso
        // `None`) antes de descobrir que não podia gravar.
        let key_before = fs::read(key_path(&store)).unwrap();
        assert!(store.set_password(Some("senha-bem-comprida")).is_err());
        assert!(store.set_password(None).is_err());
        assert_eq!(fs::read(&store.file_path).unwrap(), on_disk);
        assert_eq!(
            fs::read(key_path(&store)).unwrap(),
            key_before,
            "set_password regravou o .key mesmo com a gravação trancada"
        );
        assert!(
            !store.file_path.with_extension("json.rekey.bak").exists(),
            "set_password deixou cópia mesmo com a gravação trancada"
        );
    }

    /// **Quebra 2.** Restaurar um backup e **não** trancar a gravação desfaz a
    /// restauração em silêncio: um launch grava a lista de antes com o segredo da
    /// sessão, e o arquivo continua abrindo, então o usuário só descobre pelas
    /// contas velhas. O default passou a ser **trancado**, e só o caminho que
    /// realmente releu o arquivo destranca — assim um ramo novo nasce seguro.
    #[test]
    fn a_restore_that_touches_the_accounts_files_locks_writes_by_default() {
        // A decisão de **quais** arquivos trancam mora em `commands/backups.rs`
        // (`restore_touches_accounts`), com teste lá. Aqui se garante o par
        // lock/unlock do store, que é o que dá dente à decisão.
        let store = vault("restore-default-locked");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Antes".to_string(), 3))
            .expect("adicionar");

        store.lock_writes_until_restart("restaurado de um backup");
        assert!(store.save().is_err(), "o default tem que ser trancado");

        store.allow_writes_after_reload();
        store
            .add(Account::new("cookie".to_string(), "Depois".to_string(), 4))
            .expect("depois de reler de verdade, pode gravar");
        assert_eq!(store.get_all().unwrap().len(), 2);
    }

    /// **A1 do checkup.** A trava da restauração só pegava o mutex `write_block`.
    /// Uma gravação que já tinha passado pela checagem — um ciclo do Auto Rejoin
    /// no meio do fsync de `mark_used` — terminava **depois** de a trava ligar, e
    /// o `MoveFileExW` dela caía por cima do vault que a extração acabara de pôr
    /// no disco: a restauração era desfeita em silêncio, ou o `.key` do zip
    /// ficava com um vault de outro master.
    ///
    /// Toda gravação segura `accounts` da checagem da trava até a troca do arquivo
    /// (é o contrato de `save_locked`). "Esperar quem já está gravando" é esperar
    /// esse mutex.
    #[test]
    fn the_restore_latch_waits_for_a_write_already_in_flight() {
        use std::sync::mpsc;
        use std::time::Duration;

        let store = vault("latch-waits-writer");
        store.load().expect("abrir vault novo");
        store
            .add(Account::new("cookie".to_string(), "Main".to_string(), 1))
            .expect("adicionar");

        std::thread::scope(|scope| {
            // A gravação em andamento: já passou pela trava (aberta) e ainda não
            // publicou o arquivo.
            let in_flight = store.accounts.lock().unwrap();

            let (latched_tx, latched_rx) = mpsc::channel();
            let restoring: &AccountStore = &store;
            scope.spawn(move || {
                restoring.lock_writes_until_restart("a backup is being restored");
                latched_tx.send(()).unwrap();
            });

            assert!(
                latched_rx.recv_timeout(Duration::from_millis(300)).is_err(),
                "a trava voltou com uma gravação em andamento: a extração começaria \
                 e a gravação cairia por cima do vault restaurado"
            );

            // A gravação que já estava passando termina — antes da extração.
            store
                .save_locked(&in_flight)
                .expect("a gravação que já tinha passado pela trava termina");
            drop(in_flight);

            latched_rx
                .recv_timeout(Duration::from_secs(10))
                .expect("a trava tem que ligar assim que a gravação em andamento termina");
        });

        // Daqui em diante nada grava: o que a extração puser no disco fica.
        assert!(store.mark_used(1).is_err());
    }

    /// **M5.** A mensagem de pânico não pode mandar restaurar um arquivo que
    /// nunca existiu: numa instalação que nasceu cifrada não há `.json.bak`.
    #[test]
    fn the_locked_vault_message_only_points_at_a_backup_that_exists() {
        let store = vault("message-no-bak");
        let foreign = crypto::device_hash_for_identifier("aparelho-que-nao-existe-mais");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        fs::write(
            &store.file_path,
            crypto::encrypt(&json, &foreign).unwrap(),
        )
        .unwrap();
        let device_blob = crypto::encrypt(&"00".repeat(32), &foreign).unwrap();
        fs::write(
            key_path(&store),
            serde_json::json!({ "v": 1, "device": hex_for_test(&device_blob) }).to_string(),
        )
        .unwrap();

        // Sem `.json.bak` no disco, a mensagem não pode citá-lo.
        assert!(!bak_path(&store).exists());
        let err = store.load().expect_err("não abre");
        assert!(
            !err.contains(".json.bak"),
            "mandou restaurar um arquivo que não existe: {err}"
        );
        assert!(err.contains("backup"), "ainda tem que falar de backup: {err}");

        // Com o `.json.bak` presente, o caminho dele é a informação mais útil.
        fs::write(bak_path(&store), b"[]").unwrap();
        let err = store.load().expect_err("não abre");
        assert!(err.contains(".json.bak"), "{err}");
    }

    /// **A5 do checkup.** Todo lockout termina na tela de senha, que só tem senha
    /// e Continue — Settings não abre com as contas trancadas. A mensagem mandava
    /// restaurar "from Settings > Misc > Data": uma tela que não abre. O caminho
    /// real é à mão e tem ordem: fechar o app, tirar os dois arquivos do lugar
    /// (guardando), pôr de volta os do backup, abrir de novo. O Settings só serve
    /// **depois** de os arquivos saírem do lugar, com o app reaberto vazio.
    #[test]
    fn the_lockout_message_gives_a_way_out_that_works_from_the_password_screen() {
        let store = vault("lockout-way-out");
        let foreign = crypto::device_hash_for_identifier("aparelho-que-nao-existe-mais");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        fs::write(&store.file_path, crypto::encrypt(&json, &foreign).unwrap()).unwrap();
        let device_blob = crypto::encrypt(&"00".repeat(32), &foreign).unwrap();
        fs::write(
            key_path(&store),
            serde_json::json!({ "v": 1, "device": hex_for_test(&device_blob) }).to_string(),
        )
        .unwrap();
        let data_dir = store.file_path.parent().unwrap().to_path_buf();
        let backups_dir = data_dir.join(crate::BACKUPS_DIR_NAME);

        for with_plain_copy in [false, true] {
            if with_plain_copy {
                fs::write(bak_path(&store), b"[]").unwrap();
            }
            let err = store.load().expect_err("não abre");
            let at = |needle: &str| {
                err.find(needle)
                    .unwrap_or_else(|| panic!("a mensagem não diz {needle:?}: {err}"))
            };

            let close = at("Close the app");
            let move_out = at(&format!(
                "Move AccountData.json and AccountData.key out of {}",
                data_dir.display()
            ));
            let from_zip = at(&format!("from a backup zip in {}", backups_dir.display()));
            let reopen = at("Open the app again");
            assert!(
                close < move_out && move_out < from_zip && from_zip < reopen,
                "fora de ordem: {err}"
            );
            assert!(
                at("Settings > ") > move_out,
                "manda usar o Settings antes de tirar os arquivos do lugar: {err}"
            );
            assert!(err.contains("Nothing was deleted or overwritten"), "{err}");
            if with_plain_copy {
                assert!(
                    at(&bak_path(&store).display().to_string()) > move_out,
                    "manda pôr a cópia por cima antes de tirar o vault do lugar: {err}"
                );
            }
        }
    }

    /// **M7.** O `.json.bak` da migração é a única cópia realmente recuperável
    /// (texto puro). Definir senha não pode trocá-la por uma cópia cifrada cuja
    /// chave é apagada em seguida.
    #[test]
    fn setting_a_password_keeps_the_plain_text_migration_backup_intact() {
        let store = vault("bak-not-clobbered");
        let plain = serde_json::to_vec(&sample_accounts()).unwrap();
        fs::write(&store.file_path, &plain).unwrap();
        store.load().expect("migrar");
        assert_eq!(fs::read(bak_path(&store)).unwrap(), plain);

        store
            .set_password(Some("senha-bem-comprida"))
            .expect("definir senha");

        assert_eq!(
            fs::read(bak_path(&store)).unwrap(),
            plain,
            "o .json.bak em texto puro foi trocado por uma cópia cifrada sem chave"
        );
    }

    /// **M9.** Morrer entre gravar o vault com a senha e apagar o `.key` deixa um
    /// `.key` órfão. Quem só precisa digitar a senha não pode ver "a chave deste
    /// aparelho não pôde ser recuperada" — e o órfão tem que sair de cena quando
    /// a senha provar que o vault é de senha.
    #[test]
    fn an_orphan_key_file_does_not_disguise_a_password_vault() {
        let store = vault("orphan-key");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        let encrypted =
            crypto::encrypt(&json, &crypto::hash_password("senha-bem-comprida")).unwrap();
        fs::write(&store.file_path, &encrypted).unwrap();
        // `.key` válido para este aparelho, mas que não abre este vault.
        crate::data::vault_key::store_master_key(
            &key_path(&store),
            &crate::data::vault_key::generate_master_key(),
            &crypto::primary_device_hash(),
        )
        .unwrap();

        let err = store.load().expect_err("não abre sem a senha");
        assert!(
            err.contains("Password required"),
            "com um .key órfão a mensagem culpou a chave em vez de pedir a senha: {err}"
        );

        store
            .load_with_password("senha-bem-comprida")
            .expect("a senha tem que abrir");
        assert!(
            !key_path(&store).exists(),
            "o .key órfão continuou em disco depois de a senha provar que é vault de senha"
        );
    }

    /// Senha errada e "`.key` apagado pelo antivírus" são o mesmo estado em
    /// disco. A mensagem do unlock tem que citar o arquivo de chave, senão quem
    /// nunca teve senha fica tentando senhas para sempre.
    #[test]
    fn a_failed_unlock_without_a_key_file_points_at_the_missing_key() {
        let store = vault("missing-key-hint");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        let encrypted =
            crypto::encrypt(&json, &crypto::hash_password("senha-bem-comprida")).unwrap();
        fs::write(&store.file_path, &encrypted).unwrap();

        let err = store
            .load_with_password("senha-errada-mesmo")
            .expect_err("senha errada tem que falhar");

        assert!(err.contains("Failed to decrypt"), "{err}");
        assert!(
            err.contains(&key_path(&store).display().to_string()),
            "a mensagem não cita o caminho do arquivo de chave: {err}"
        );
        assert!(
            err.contains("device key file is missing"),
            "a mensagem não explica o segundo motivo: {err}"
        );
        assert!(
            !err.contains("_|WARNING") && !err.contains("senha-errada-mesmo"),
            "segredo na mensagem de erro: {err}"
        );
        assert_eq!(fs::read(&store.file_path).unwrap(), encrypted);
    }

    /// Checa que `err` traz os passos à mão **nesta ordem** — a mesma exigência
    /// do A5: as duas mensagens abaixo também terminam na tela de senha, onde o
    /// Settings não abre, e "restaure de um backup" sem dizer como é beco sem
    /// saída.
    fn assert_manual_restore_in_order(err: &str, move_out: &str, backups_dir: &std::path::Path) {
        let at = |needle: &str| {
            err.find(needle)
                .unwrap_or_else(|| panic!("a mensagem não diz {needle:?}: {err}"))
        };
        let close = at("close the app");
        let out = at(move_out);
        let from_zip = at(&format!("from a backup zip in {}", backups_dir.display()));
        let reopen = at("open the app again");
        assert!(
            close < out && out < from_zip && from_zip < reopen,
            "fora de ordem: {err}"
        );
        assert!(!err.contains("Settings"), "manda para uma tela que não abre: {err}");
    }

    #[test]
    fn a_failed_unlock_without_a_key_file_says_how_to_restore_by_hand() {
        let store = vault("missing-key-by-hand");
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        let encrypted =
            crypto::encrypt(&json, &crypto::hash_password("senha-bem-comprida")).unwrap();
        fs::write(&store.file_path, &encrypted).unwrap();
        let data_dir = store.file_path.parent().unwrap().to_path_buf();

        let err = store
            .load_with_password("senha-errada-mesmo")
            .expect_err("senha errada tem que falhar");

        // O caso comum (senha errada) continua sendo a primeira coisa lida.
        assert!(err.starts_with("Failed to decrypt: wrong password."), "{err}");
        assert_manual_restore_in_order(
            &err,
            &format!("move AccountData.json out of {}", data_dir.display()),
            &data_dir.join(crate::BACKUPS_DIR_NAME),
        );
    }

    #[test]
    fn a_vault_of_another_device_key_says_how_to_restore_by_hand() {
        let store = vault("foreign-master-by-hand");
        let other_master = crate::data::vault_key::generate_master_key();
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        fs::write(
            &store.file_path,
            crypto::encrypt(
                &json,
                &crate::data::vault_key::master_password_hash(&other_master),
            )
            .unwrap(),
        )
        .unwrap();
        crate::data::vault_key::store_master_key(
            &key_path(&store),
            &crate::data::vault_key::generate_master_key(),
            &crypto::primary_device_hash(),
        )
        .unwrap();
        let data_dir = store.file_path.parent().unwrap().to_path_buf();

        let err = store.load().expect_err("não abre");

        assert_manual_restore_in_order(
            &err,
            &format!(
                "move AccountData.json and AccountData.key out of {}",
                data_dir.display()
            ),
            &data_dir.join(crate::BACKUPS_DIR_NAME),
        );
        let _ = fs::remove_file(key_path(&store));
    }

    /// "Importar backup encriptado por padrão (sem senha) tem que funcionar."
    ///
    /// O backup do app leva o `AccountData.key` junto com o `AccountData.json`
    /// (`DATA_FILES`), e é justamente por isso que isto funciona: o vault é
    /// cifrado por uma chave mestra aleatória, então sem a chave do backup
    /// nenhuma senha do mundo abre o arquivo. O teste reproduz o par restaurado.
    #[test]
    fn a_default_encrypted_export_imports_back_without_a_password() {
        let source = vault("import-device-encrypted");
        source.load().expect("abrir vault novo");
        source
            .add(Account::new(
                "cookie".to_string(),
                "Exportada".to_string(),
                42,
            ))
            .expect("adicionar");
        let exported = fs::read(&source.file_path).unwrap();
        let exported_key = fs::read(key_path(&source)).unwrap();
        assert!(crypto::is_encrypted(&exported));

        let target = vault("import-device-target");
        // Restaurar é colocar os **dois** arquivos de volta.
        fs::write(key_path(&target), &exported_key).unwrap();
        target.load().expect("abrir vault novo");

        let summary = target
            .import_old_account_data(&exported, None)
            .expect("importar sem senha");

        assert_eq!(summary.added, 1);
        assert_eq!(target.get_all().unwrap()[0].user_id, 42);
    }

    /// E o contrário: um vault cifrado por outra chave mestra **não** abre. A
    /// mensagem é `IMPORT_PASSWORD_REQUIRED` (a UI pede a senha), não um import
    /// silencioso de zero contas.
    #[test]
    fn an_export_from_another_install_is_not_imported_silently() {
        let foreign_master = crate::data::vault_key::generate_master_key();
        let json = serde_json::to_string(&sample_accounts()).unwrap();
        let foreign_vault = crypto::encrypt(
            &json,
            &crate::data::vault_key::master_password_hash(&foreign_master),
        )
        .unwrap();

        let target = vault("import-foreign");
        target.load().expect("abrir vault novo");

        let err = target
            .import_old_account_data(&foreign_vault, None)
            .expect_err("não pode importar vault de outra instalação");
        assert_eq!(err, IMPORT_PASSWORD_REQUIRED);
        assert!(target.get_all().unwrap().is_empty());
    }
}

/// `replace_token_if`: o cookie novo que o Roblox devolve só entra se a conta
/// ainda tiver o cookie que foi enviado (ver `api::cookie_rotation`).
#[cfg(test)]
mod account_token_swap_tests {
    use super::*;

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .unwrap_or(std::time::Duration::ZERO)
            .as_nanos();
        AccountStore::new(std::env::temp_dir().join(format!("ram-token-swap-{tag}-{nanos}.json")))
    }

    fn token_of(store: &AccountStore, user_id: i64) -> String {
        store
            .get_all()
            .unwrap()
            .into_iter()
            .find(|a| a.user_id == user_id)
            .unwrap()
            .security_token
    }

    #[test]
    fn the_token_is_replaced_when_the_old_one_matches() {
        let store = temp_store("match");
        let mut account = Account::new("OLD".into(), "one".into(), 1);
        account.valid = false;
        store.add(account).unwrap();

        assert!(store.replace_token_if(1, "OLD", "NEW").unwrap());
        let saved = store.get_all().unwrap().remove(0);
        assert_eq!(saved.security_token, "NEW");
        assert!(saved.valid, "a fresh cookie from Roblox means a live session");
    }

    /// A conta ganhou outro cookie entre o pedido e a resposta (novo login):
    /// o da resposta velha não pode passar por cima.
    #[test]
    fn a_newer_token_is_not_overwritten() {
        let store = temp_store("newer");
        store.add(Account::new("NEWER".into(), "one".into(), 1)).unwrap();

        assert!(!store.replace_token_if(1, "OLD", "ROTATED").unwrap());
        assert_eq!(token_of(&store, 1), "NEWER");
    }

    #[test]
    fn an_unknown_account_is_left_alone() {
        let store = temp_store("unknown");
        store.add(Account::new("OLD".into(), "one".into(), 1)).unwrap();
        assert!(!store.replace_token_if(2, "OLD", "NEW").unwrap());
        assert_eq!(token_of(&store, 1), "OLD");
    }

    /// `set_valid` (ideia 9, "Check accounts"): só muda — e só grava — quando
    /// o valor é outro.
    #[test]
    fn set_valid_only_reports_a_real_change() {
        let store = temp_store("valid");
        store.add(Account::new("TOKEN".into(), "one".into(), 1)).unwrap();

        assert!(store.set_valid(1, false).unwrap());
        assert!(!store.get_all().unwrap()[0].valid);
        assert!(!store.set_valid(1, false).unwrap(), "same value is not a change");
        assert!(store.set_valid(1, true).unwrap());
        assert!(!store.set_valid(99, false).unwrap(), "unknown account");
        assert_eq!(token_of(&store, 1), "TOKEN", "the cookie is never touched");
    }
}

#[cfg(test)]
mod app_lock_verify_tests {
    use super::*;
    struct Temp(AccountStore);

    impl Drop for Temp {
        fn drop(&mut self) {
            let path = self.0.file_path.clone();
            let _ = fs::remove_file(&path);
            let _ = fs::remove_file(path.with_extension("key"));
            let _ = fs::remove_file(path.with_extension("json.bak"));
        }
    }

    fn temp(tag: &str) -> Temp {
        crypto::init();
        let nanos = {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            format!("{clock}-{}", SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        };
        let store = AccountStore::new(std::env::temp_dir().join(format!("ram-lock-{tag}-{nanos}.json")));
        store.load().expect("new vault");
        store
            .add(Account::new("COOKIE".to_string(), "Main".to_string(), 1))
            .expect("add");
        Temp(store)
    }

    #[test]
    fn the_right_password_unlocks_and_a_wrong_one_does_not() {
        let t = temp("verify");
        t.0.set_password(Some("senha-bem-comprida")).expect("set password");
        assert_eq!(t.0.verify_password("senha-bem-comprida"), Ok(true));
        assert_eq!(t.0.verify_password("  senha-bem-comprida  "), Ok(true), "trimmed like the unlock");
        assert_eq!(t.0.verify_password("outra-senha"), Ok(false));
        assert_eq!(t.0.verify_password(""), Ok(false));
    }

    #[test]
    fn checking_never_touches_the_accounts_in_memory_or_on_disk() {
        let t = temp("untouched");
        t.0.set_password(Some("senha-bem-comprida")).expect("set password");
        let before = fs::read(&t.0.file_path).unwrap();
        // Uma mudança que só existe em memória (gravação de fundo em andamento)
        // não pode ser trocada pelo que está no disco.
        t.0.accounts.lock().unwrap()[0].alias = "in memory only".to_string();

        assert_eq!(t.0.verify_password("errada"), Ok(false));
        assert_eq!(t.0.verify_password("senha-bem-comprida"), Ok(true));

        assert_eq!(t.0.get_all().unwrap()[0].alias, "in memory only");
        assert_eq!(fs::read(&t.0.file_path).unwrap(), before, "verifying wrote to the file");
        assert!(t.0.has_user_password().unwrap(), "the session is still the password one");
    }

    #[test]
    fn without_an_app_password_there_is_nothing_to_verify() {
        let t = temp("no-password");
        assert!(t.0.verify_password("anything").is_err());
    }
}

/// Renomear grupo: só as contas daquele grupo mudam, e o `Default` não se
/// renomeia.
#[cfg(test)]
mod group_rename_tests {
    use super::*;

    /// Auditoria G2: com o cofre de senha ainda trancado (memória vazia), não há
    /// grupos para podar; depois de destrancar, há.
    #[test]
    fn loaded_groups_is_none_until_the_password_vault_opens() {
        let store = store_with("g2", &[(1, "Farm"), (2, "Mains")]);
        assert_eq!(store.loaded_groups().map(|g| g.len()), Some(2));
        store.set_password(Some("a long password")).unwrap();
        let reopened = Temp(AccountStore::new(store.file_path.clone()));
        assert!(reopened.load().is_err(), "the vault asks for the password");
        assert_eq!(reopened.loaded_groups(), None, "a locked vault has no groups to prune with");
        reopened.load_with_password("a long password").unwrap();
        let groups = reopened.loaded_groups().expect("groups after unlock");
        assert!(groups.contains("Farm") && groups.contains("Mains"));
        let empty = store_with("g2-empty", &[]);
        assert_eq!(empty.loaded_groups(), None, "an empty list never prunes");
    }
    struct Temp(AccountStore);

    impl Drop for Temp {
        fn drop(&mut self) {
            let path = self.0.file_path.clone();
            let _ = fs::remove_file(path.with_extension("json.tmp"));
            let _ = fs::remove_file(&path);
        }
    }

    impl std::ops::Deref for Temp {
        type Target = AccountStore;
        fn deref(&self) -> &AccountStore {
            &self.0
        }
    }

    fn store_with(tag: &str, groups: &[(i64, &str)]) -> Temp {
        crypto::init();
        let nanos = {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            format!("{clock}-{}", SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        };
        let store = AccountStore::new(std::env::temp_dir().join(format!("ram-group-{tag}-{nanos}.json")));
        for (id, group) in groups {
            let mut account = Account::new(format!("COOKIE-{id}"), format!("user{id}"), *id);
            account.group = group.to_string();
            store.add(account).unwrap();
        }
        Temp(store)
    }

    fn groups(store: &AccountStore) -> Vec<(i64, String)> {
        store
            .get_all()
            .unwrap()
            .into_iter()
            .map(|a| (a.user_id, a.group))
            .collect()
    }

    fn groups_on_disk(store: &AccountStore) -> Vec<(i64, String)> {
        AccountStore::parse_accounts_json(&fs::read(&store.file_path).unwrap())
            .unwrap()
            .into_iter()
            .map(|a| (a.user_id, a.group))
            .collect()
    }

    #[test]
    fn renaming_moves_only_that_group_and_keeps_the_order() {
        let s = store_with("rename", &[(1, "Alts"), (2, "Default"), (3, "Alts"), (4, "Farm")]);
        assert_eq!(s.rename_group("Alts", "  02 Bots  ").unwrap(), 2);
        let expected = vec![
            (1, "02 Bots".to_string()),
            (2, "Default".to_string()),
            (3, "02 Bots".to_string()),
            (4, "Farm".to_string()),
        ];
        assert_eq!(groups(&s), expected);
        assert_eq!(groups_on_disk(&s), expected, "gravado");
    }

    #[test]
    fn renaming_into_an_existing_group_merges_them() {
        let s = store_with("merge", &[(1, "Alts"), (2, "Farm")]);
        assert_eq!(s.rename_group("Alts", "Farm").unwrap(), 1);
        assert_eq!(groups(&s), vec![(1, "Farm".to_string()), (2, "Farm".to_string())]);
    }

    #[test]
    fn the_default_group_and_an_empty_name_are_refused() {
        let s = store_with("refuse", &[(1, "Default"), (2, "Alts")]);
        let before = fs::read(&s.file_path).unwrap();
        assert!(s.rename_group("Default", "Main").unwrap_err().contains("Default"));
        assert!(s.rename_group("", "Main").unwrap_err().contains("Default"));
        assert!(s.rename_group("Alts", "   ").unwrap_err().contains("empty"));
        assert_eq!(fs::read(&s.file_path).unwrap(), before, "nada foi gravado");
    }

    #[test]
    fn an_unknown_group_or_the_same_name_changes_nothing() {
        let s = store_with("noop", &[(1, "Alts")]);
        let before = fs::read(&s.file_path).unwrap();
        assert_eq!(s.rename_group("Nope", "Other").unwrap(), 0);
        assert_eq!(s.rename_group("Alts", "Alts").unwrap(), 0);
        assert_eq!(fs::read(&s.file_path).unwrap(), before);
    }

    #[test]
    fn a_refused_save_renames_nothing() {
        let s = store_with("locked", &[(1, "Alts")]);
        s.lock_writes_until_restart("test");
        assert!(s.rename_group("Alts", "Bots").is_err());
        assert_eq!(groups(&s), vec![(1, "Alts".to_string())]);
    }
}

/// Desfazer a remoção: o último lote removido fica **só em memória** e volta
/// para as posições de antes.
#[cfg(test)]
mod account_undo_remove_tests {
    use super::*;
    struct Temp(AccountStore);

    impl Drop for Temp {
        fn drop(&mut self) {
            let path = self.0.file_path.clone();
            for extra in ["json.tmp", "json.bak", "key", "key.tmp", "key.probe"] {
                let _ = fs::remove_file(path.with_extension(extra));
            }
            let _ = fs::remove_file(&path);
        }
    }

    impl std::ops::Deref for Temp {
        type Target = AccountStore;
        fn deref(&self) -> &AccountStore {
            &self.0
        }
    }

    /// Sem `load()`: grava JSON puro (o caminho degradado), o que basta aqui e
    /// poupa um Argon2 por teste.
    fn store_with(tag: &str, ids: &[i64]) -> Temp {
        crypto::init();
        let nanos = {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            format!("{clock}-{}", SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        };
        let store = AccountStore::new(std::env::temp_dir().join(format!("ram-undo-{tag}-{nanos}.json")));
        for id in ids {
            let mut account = Account::new(format!("COOKIE-{id}"), format!("user{id}"), *id);
            account.group = format!("G{}", id % 2);
            account.alias = format!("alias {id}");
            store.add(account).unwrap();
        }
        Temp(store)
    }

    fn ids(store: &AccountStore) -> Vec<i64> {
        store.get_all().unwrap().iter().map(|a| a.user_id).collect()
    }

    /// Lê o JSON direto (sem `load()`, que migraria o arquivo para cifrado).
    fn ids_on_disk(store: &AccountStore) -> Vec<i64> {
        let data = fs::read(&store.file_path).unwrap();
        AccountStore::parse_accounts_json(&data)
            .unwrap()
            .iter()
            .map(|a| a.user_id)
            .collect()
    }

    #[test]
    fn a_batch_removal_saves_once_and_reports_how_many_went() {
        let s = store_with("batch", &[1, 2, 3, 4, 5]);
        let (id, count) = s.remove_many(&[2, 4, 99]).unwrap();
        assert_eq!(count, 2, "id desconhecido não conta");
        assert!(id > 0, "um lote de verdade recebe id");
        assert_eq!(ids(&s), vec![1, 3, 5]);
        assert_eq!(ids_on_disk(&s), vec![1, 3, 5]);
    }

    #[test]
    fn undo_puts_every_account_back_at_its_old_position_with_all_its_fields() {
        let s = store_with("restore", &[1, 2, 3, 4, 5]);
        let before = serde_json::to_string(&s.get_all().unwrap()).unwrap();

        let (id, _) = s.remove_many(&[1, 3, 5]).unwrap();
        assert_eq!(ids(&s), vec![2, 4]);

        assert_eq!(s.undo_remove(id).unwrap(), 3);
        assert_eq!(
            serde_json::to_string(&s.get_all().unwrap()).unwrap(),
            before,
            "mesma ordem, cookie, grupo e alias"
        );
        assert_eq!(ids_on_disk(&s), vec![1, 2, 3, 4, 5], "e foi para o disco");
    }

    #[test]
    fn undo_skips_an_account_that_was_added_again_meanwhile() {
        let s = store_with("readded", &[1, 2, 3]);
        let (id, _) = s.remove_many(&[1, 2]).unwrap();
        // A conta 2 voltou por outro caminho (cookie novo) antes do Undo.
        s.add(Account::new("NEW-COOKIE".to_string(), "user2".to_string(), 2))
            .unwrap();

        assert_eq!(s.undo_remove(id).unwrap(), 1, "só a conta 1 volta");
        assert_eq!(ids(&s), vec![1, 3, 2]);
        let two = s.get_all().unwrap().into_iter().find(|a| a.user_id == 2).unwrap();
        assert_eq!(two.security_token, "NEW-COOKIE", "a re-adicionada não é trocada pela velha");
    }

    #[test]
    fn undo_works_once_and_a_new_removal_replaces_the_batch() {
        let s = store_with("replace", &[1, 2, 3]);
        s.remove_many(&[1]).unwrap();
        let (id2, _) = s.remove_many(&[2]).unwrap();

        assert_eq!(s.undo_remove(id2).unwrap(), 1, "só o último lote volta");
        assert_eq!(ids(&s), vec![2, 3]);
        assert_eq!(s.undo_remove(id2).unwrap(), 0, "depois de desfeito não há o que desfazer");
        assert_eq!(ids(&s), vec![2, 3]);
    }

    /// **Fix 1:** o Undo de um toast tem que desfazer o lote **dele**, não o
    /// mais novo. Remover [1] e depois [2] em 10 s e clicar no Undo do primeiro
    /// toast (id antigo) é recusado — não devolve a conta 2, que o usuário não
    /// mandou voltar; o toast do segundo lote continua valendo.
    #[test]
    fn an_old_toast_undo_is_refused_and_leaves_the_newer_batch_intact() {
        let s = store_with("stale", &[1, 2, 3]);
        let (id1, _) = s.remove_many(&[1]).unwrap();
        let (id2, _) = s.remove_many(&[2]).unwrap();
        assert_eq!(ids(&s), vec![3]);

        assert!(s.undo_remove(id1).is_err(), "o lote antigo expirou");
        assert_eq!(ids(&s), vec![3], "o lote novo não foi tocado");

        assert_eq!(s.undo_remove(id2).unwrap(), 1, "o Undo do toast novo ainda desfaz o dele");
        assert_eq!(ids(&s), vec![2, 3]);
    }

    #[test]
    fn nothing_removed_means_nothing_to_undo() {
        let s = store_with("empty", &[1]);
        assert_eq!(s.undo_remove(0).unwrap(), 0);
        assert_eq!(s.remove_many(&[42]).unwrap(), (0, 0));
        assert_eq!(ids(&s), vec![1]);
    }

    /// Reler o arquivo (desbloquear, restaurar backup) troca a lista em memória;
    /// um lote de antes disso não pode ser enxertado na lista nova.
    #[test]
    fn reloading_the_file_forgets_the_removed_batch() {
        let s = store_with("reload", &[1, 2]);
        let (id, _) = s.remove_many(&[1]).unwrap();
        s.load().unwrap();
        assert_eq!(s.undo_remove(id).unwrap(), 0);
        assert_eq!(ids(&s), vec![2]);
    }

    /// **Fix 5:** desbloquear por senha relê o disco, então um lote removido de
    /// antes do unlock não pode voltar por um "Undo" velho (ressuscitaria contas
    /// de antes da restauração).
    #[test]
    fn unlocking_by_password_forgets_the_removed_batch() {
        let s = store_with("pw-undo", &[1, 2, 3]);
        s.set_password(Some("secret-pw")).unwrap();
        let (id, _) = s.remove_many(&[1]).unwrap();
        assert_eq!(ids(&s), vec![2, 3]);

        s.load_with_password("secret-pw").unwrap();
        assert_eq!(s.undo_remove(id).unwrap(), 0, "o lote de antes do unlock sumiu");
        assert_eq!(ids(&s), vec![2, 3], "as contas de antes da remoção não voltam");
    }

    /// Se a gravação falhar, a lista em memória fica como estava (memória =
    /// arquivo) e o lote continua lá para tentar de novo.
    #[test]
    fn a_failed_save_changes_nothing_and_keeps_the_batch() {
        let s = store_with("locked", &[1, 2, 3]);
        let (id, _) = s.remove_many(&[2]).unwrap();
        s.lock_writes_until_restart("test");

        assert!(s.undo_remove(id).is_err());
        assert_eq!(ids(&s), vec![1, 3]);
        assert!(s.remove_many(&[1]).is_err());
        assert_eq!(ids(&s), vec![1, 3], "remoção recusada não tira da memória");

        s.allow_writes_after_reload();
        assert_eq!(s.undo_remove(id).unwrap(), 1, "o lote de antes continua desfazível");
        assert_eq!(ids(&s), vec![1, 2, 3]);
    }
}

/// Export protegido por senha (ideia 38): o arquivo tem que abrir pelo import
/// que já existe, em **outra** instalação, só com a senha.
#[cfg(test)]
mod account_export_tests {
    use super::*;
    /// Uma pasta por instalação simulada: o vault, o `.key` e o `.json.bak`
    /// ficam lado a lado e somem juntos.
    struct Install {
        dir: PathBuf,
        store: AccountStore,
    }

    impl Drop for Install {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    impl std::ops::Deref for Install {
        type Target = AccountStore;
        fn deref(&self) -> &AccountStore {
            &self.store
        }
    }

    /// Instalação nova, aberta como no boot: sem senha, cifrada pela chave
    /// **deste** aparelho (um `.key` próprio, sorteado aqui).
    fn install(tag: &str) -> Install {
        crypto::init();
        let nanos = {
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            format!("{clock}-{}", SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        };
        let dir = std::env::temp_dir().join(format!("ram-export-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let store = AccountStore::new(dir.join("AccountData.json"));
        store.load().expect("abrir vault novo");
        Install { dir, store }
    }

    fn sample(store: &AccountStore) {
        let mut main = Account::new("COOKIE-1".to_string(), "Main".to_string(), 1);
        main.alias = "Principal".to_string();
        main.group = "01 Mains".to_string();
        main.password = "pw-1".to_string();
        main.fields.insert("RobloxVersion".to_string(), "version-abc".to_string());
        store.add(main).unwrap();
        store
            .add(Account::new("COOKIE-2".to_string(), "Alt".to_string(), 2))
            .unwrap();
    }

    fn as_json(accounts: &[Account]) -> String {
        serde_json::to_string(accounts).unwrap()
    }

    #[test]
    fn an_export_opens_on_another_install_with_its_password_only() {
        let source = install("source");
        sample(&source);

        let exported = source.export_with_password("  viaja-comigo  ").expect("exportar");
        assert!(crypto::is_encrypted(&exported), "o arquivo sai cifrado");
        assert!(
            !String::from_utf8_lossy(&exported).contains("COOKIE-1"),
            "nenhum cookie em texto no arquivo"
        );

        // Outra instalação: chave de aparelho diferente, sem o `.key` da origem.
        let target = install("target");
        assert_eq!(
            target.import_old_account_data(&exported, None).unwrap_err(),
            IMPORT_PASSWORD_REQUIRED,
            "sem senha a UI tem que pedir a senha"
        );
        assert_eq!(
            target
                .import_old_account_data(&exported, Some("senha-errada"))
                .unwrap_err(),
            "Import password is incorrect"
        );
        assert!(target.get_all().unwrap().is_empty(), "senha errada não importa nada");

        // Mesmo trim do unlock/import.
        let summary = target
            .import_old_account_data(&exported, Some("viaja-comigo"))
            .expect("importar com a senha");
        assert_eq!(summary.added, 2);
        assert_eq!(
            as_json(&target.get_all().unwrap()),
            as_json(&source.get_all().unwrap()),
            "as contas chegam inteiras: cookie, senha, alias, grupo, campos e ordem"
        );
    }

    #[test]
    fn the_export_never_touches_the_vault_or_its_session() {
        let source = install("untouched");
        sample(&source);
        let vault_before = fs::read(&source.file_path).unwrap();

        source.export_with_password("viaja-comigo").expect("exportar");

        assert_eq!(fs::read(&source.file_path).unwrap(), vault_before, "o vault não foi regravado");
        assert!(!source.has_user_password().unwrap(), "a senha do export não vira senha do app");
    }

    #[test]
    fn a_short_password_or_nothing_to_export_is_refused() {
        let empty = install("empty");
        assert!(empty
            .export_with_password("1234567")
            .unwrap_err()
            .contains("at least 8"));
        // Espaço em volta não conta para o mínimo (mesmo trim do Pass Lock).
        assert!(empty
            .export_with_password("   1234567   ")
            .unwrap_err()
            .contains("at least 8"));
        assert_eq!(
            empty.export_with_password("12345678").unwrap_err(),
            "There are no accounts to export."
        );
    }

    #[test]
    fn an_unreadable_vault_is_not_exported() {
        let broken = install("broken");
        sample(&broken);
        fs::write(&broken.file_path, b"corrupt").unwrap();
        assert!(broken.load().is_err());
        assert!(broken.export_with_password("12345678").is_err());
    }

    // ── Export sem senha (pedido do dono, 13/11/2026) ───────────────────────
    //
    // A pessoa escolhe na hora: arquivo protegido por senha (o padrão) ou sem
    // senha. Sem senha o arquivo é o `AccountData.json` em texto puro, o mesmo
    // JSON do vault, que o "Import Old Account Data" já lê sem pedir nada.

    fn plain_file(accounts: &[Account]) -> Vec<u8> {
        serde_json::to_vec_pretty(accounts).unwrap()
    }

    /// Legível por qualquer um e com **exatamente** as contas do store.
    #[test]
    fn an_unprotected_export_is_the_readable_account_list_and_nothing_else() {
        let source = install("plain");
        sample(&source);

        let exported = source.export_without_password().expect("exportar sem senha");

        assert!(!crypto::is_encrypted(&exported), "sem senha o arquivo não sai cifrado");
        let text = String::from_utf8(exported.clone()).expect("texto UTF-8");
        assert!(text.contains("COOKIE-1"), "o cookie fica legível");
        assert!(text.contains("pw-1"), "a senha guardada fica legível");
        let accounts: Vec<Account> =
            serde_json::from_slice(&exported).expect("o JSON de contas de sempre");
        assert_eq!(as_json(&accounts), as_json(&source.get_all().unwrap()));
    }

    #[test]
    fn an_unprotected_export_comes_back_through_the_import_with_its_passwords() {
        let source = install("plain-source");
        sample(&source);
        let exported = source.export_without_password().unwrap();

        // Outra instalação: o import de sempre, sem pedir senha nenhuma.
        let target = install("plain-target");
        let summary = target
            .import_old_account_data(&exported, None)
            .expect("importar sem senha");
        assert_eq!(
            (summary.total, summary.added, summary.replaced, summary.skipped),
            (2, 2, 0, 0)
        );
        assert_eq!(
            as_json(&target.get_all().unwrap()),
            as_json(&source.get_all().unwrap()),
            "as contas chegam inteiras: cookie, senha, alias, grupo, campos e ordem"
        );

        // De volta na mesma instalação (as contas já existem): nada muda.
        let before = as_json(&source.get_all().unwrap());
        let summary = source.import_old_account_data(&exported, None).unwrap();
        assert_eq!(summary.replaced, 2);
        assert_eq!(as_json(&source.get_all().unwrap()), before);
    }

    /// O export protegido não mudou: o mesmo conteúdo do arquivo sem senha,
    /// só que cifrado — e só a senha o abre.
    #[test]
    fn the_protected_export_is_the_same_payload_sealed_with_the_password() {
        let source = install("same-payload");
        sample(&source);
        let plain = source.export_without_password().unwrap();
        let sealed = source.export_with_password("viaja-comigo").unwrap();

        assert!(crypto::is_encrypted(&sealed));
        assert!(!String::from_utf8_lossy(&sealed).contains("COOKIE-1"));
        assert!(!String::from_utf8_lossy(&sealed).contains("pw-1"));
        let opened = crypto::decrypt(&sealed, &crypto::hash_password("viaja-comigo")).unwrap();
        assert_eq!(opened, plain);
        let target = install("same-payload-target");
        assert_eq!(
            target.import_old_account_data(&sealed, None).unwrap_err(),
            IMPORT_PASSWORD_REQUIRED
        );
    }

    #[test]
    fn an_unprotected_export_never_touches_the_vault_or_the_device_key() {
        let source = install("plain-untouched");
        sample(&source);
        let vault_before = fs::read(&source.file_path).unwrap();
        let key_before = fs::read(source.vault_key_path()).ok();

        source.export_without_password().unwrap();

        assert_eq!(fs::read(&source.file_path).unwrap(), vault_before, "o vault não foi regravado");
        assert_eq!(fs::read(source.vault_key_path()).ok(), key_before, "a chave do aparelho não mudou");
        assert!(source.is_encrypted().unwrap(), "o vault continua cifrado");
        assert!(!source.has_user_password().unwrap());
    }

    #[test]
    fn nothing_to_export_or_an_unreadable_vault_is_refused_without_a_password_too() {
        let empty = install("plain-empty");
        assert_eq!(
            empty.export_without_password().unwrap_err(),
            "There are no accounts to export."
        );
        let broken = install("plain-broken");
        sample(&broken);
        fs::write(&broken.file_path, b"corrupt").unwrap();
        assert!(broken.load().is_err());
        assert!(broken.export_without_password().is_err());
    }

    /// Importar um arquivo em texto puro grava no vault **cifrado** pela chave
    /// que já existe: nem a chave do aparelho muda, nem o cookie vai para o disco.
    #[test]
    fn importing_a_plain_file_keeps_the_device_key_and_the_vault_encrypted() {
        let target = install("plain-key");
        sample(&target);
        let key_before = fs::read(target.vault_key_path()).unwrap();

        let incoming = vec![Account::new("COOKIE-9".to_string(), "Nine".to_string(), 9)];
        target.import_old_account_data(&plain_file(&incoming), None).unwrap();

        assert_eq!(fs::read(target.vault_key_path()).unwrap(), key_before);
        assert!(target.is_encrypted().unwrap());
        assert!(!String::from_utf8_lossy(&fs::read(&target.file_path).unwrap()).contains("COOKIE-9"));
    }

    // ── Import: senha guardada nunca se perde (CLAUDE.md, regras 1 e 3) ─────

    fn saved_account(store: &AccountStore) {
        let mut saved = Account::new("COOKIE-SAVED".to_string(), "Main".to_string(), 1);
        saved.replace_password("older");
        saved.replace_password("saved-pw");
        store.add(saved).unwrap();
    }

    fn reloaded(store: &AccountStore) -> Vec<Account> {
        let again = AccountStore::new(store.file_path.clone());
        again.load().expect("reabrir o vault");
        again.get_all().unwrap()
    }

    /// Arquivo sem a senha da conta (cadastro por cookie no outro PC, campo
    /// apagado à mão): a senha guardada aqui **fica**. Até 13/11/2026 o import
    /// trocava a conta inteira pela do arquivo, e a senha sumia.
    #[test]
    fn a_file_without_the_password_never_erases_the_saved_one() {
        let target = install("keep-pw");
        saved_account(&target);
        let mut from_file = Account::new("COOKIE-FILE".to_string(), "Main".to_string(), 1);
        from_file.alias = "From the file".to_string();

        let summary = target
            .import_old_account_data(&plain_file(&[from_file]), None)
            .unwrap();

        assert_eq!(summary.replaced, 1);
        for after in [target.get_all().unwrap(), reloaded(&target)] {
            assert_eq!(after.len(), 1);
            assert_eq!(after[0].password, "saved-pw");
            assert_eq!(after[0].password_history, vec!["older".to_string()]);
            assert_eq!(after[0].security_token, "COOKIE-FILE", "o resto vem do arquivo");
            assert_eq!(after[0].alias, "From the file");
        }
    }

    /// `Password` nulo ou ausente (arquivo antigo, editado à mão) é o mesmo que
    /// vazio; cookie ausente também não apaga a sessão guardada.
    #[test]
    fn a_null_or_missing_password_or_cookie_never_erases_the_saved_one() {
        let target = install("keep-pw-null");
        saved_account(&target);
        let file = br#"[
            {"Username":"Main","UserID":1,"Password":null,"Alias":"null"},
            {"Username":"Main","UserID":1,"Alias":"missing"}
        ]"#;

        target.import_old_account_data(file, None).unwrap();

        let after = &target.get_all().unwrap()[0];
        assert_eq!(after.alias, "missing", "o último do arquivo vence");
        assert_eq!(after.password, "saved-pw");
        assert_eq!(after.password_history, vec!["older".to_string()]);
        assert_eq!(after.security_token, "COOKIE-SAVED");
    }

    /// Senha diferente no arquivo: ela vale (é o que a pessoa trouxe), pelo
    /// `replace_password` — a daqui vai para o histórico, e as antigas do
    /// arquivo entram atrás das daqui, sem empurrá-las para fora.
    #[test]
    fn a_different_password_in_the_file_keeps_the_saved_one_in_the_history() {
        let target = install("swap-pw");
        saved_account(&target);
        let mut from_file = Account::new("COOKIE-FILE".to_string(), "Main".to_string(), 1);
        from_file.replace_password("file-old");
        from_file.replace_password("file-pw");

        target
            .import_old_account_data(&plain_file(&[from_file]), None)
            .unwrap();

        for after in [target.get_all().unwrap(), reloaded(&target)] {
            assert_eq!(after[0].password, "file-pw");
            assert_eq!(
                after[0].password_history,
                vec!["saved-pw".to_string(), "older".to_string(), "file-old".to_string()]
            );
        }
    }

    /// A mesma conta duas vezes no arquivo: a última vence, mas a cópia sem
    /// senha não apaga a senha da primeira.
    #[test]
    fn a_repeated_account_in_the_file_does_not_drop_its_password() {
        let target = install("dup-in-file");
        let mut first = Account::new("COOKIE-A".to_string(), "Dup".to_string(), 5);
        first.replace_password("first-pw");
        let mut second = Account::new("COOKIE-B".to_string(), "Dup".to_string(), 5);
        second.alias = "second".to_string();

        let summary = target
            .import_old_account_data(&plain_file(&[first, second]), None)
            .unwrap();

        assert_eq!((summary.added, summary.skipped), (1, 1));
        let after = &target.get_all().unwrap()[0];
        assert_eq!(after.alias, "second");
        assert_eq!(after.security_token, "COOKIE-B");
        assert_eq!(after.password, "first-pw");
    }

    /// A identidade é o `UserID`: a senha de outra conta do arquivo nunca cai
    /// numa conta daqui, nem com o mesmo nome de usuário.
    #[test]
    fn a_password_only_lands_on_the_account_with_the_same_user_id() {
        let target = install("identity");
        saved_account(&target);
        let mut other = Account::new("COOKIE-OTHER".to_string(), "Main".to_string(), 2);
        other.replace_password("other-pw");

        let summary = target
            .import_old_account_data(&plain_file(&[other]), None)
            .unwrap();

        assert_eq!((summary.added, summary.replaced), (1, 0));
        let after = target.get_all().unwrap();
        assert_eq!(after[0].user_id, 1);
        assert_eq!(after[0].password, "saved-pw");
        assert_eq!(after[0].password_history, vec!["older".to_string()]);
        assert_eq!(after[1].user_id, 2);
        assert_eq!(after[1].password, "other-pw");
    }
}
/// F-09 (fiscalização v3, 21/11/2026): a edição de uma conta (tela, Web Server)
/// lia a conta, soltava o lock e gravava o registro inteiro depois. Uma troca
/// de senha que caísse no meio sumia — nem como senha atual, nem no histórico.
#[cfg(test)]
mod account_edit_race_tests {
    use super::*;

    fn temp_store(tag: &str) -> AccountStore {
        crypto::init();
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
        AccountStore::new(std::env::temp_dir().join(format!("ram-edit-race-{tag}-{nanos}.json")))
    }

    fn saved(store: &AccountStore, user_id: i64) -> Account {
        store.get_all().unwrap().into_iter().find(|a| a.user_id == user_id).unwrap()
    }

    /// Os passos da prova A.9 do relatório, na ordem ruim: a cópia da edição foi
    /// lida **antes** da troca de senha e só é gravada depois dela.
    #[test]
    fn an_edit_read_before_a_password_change_does_not_undo_it() {
        let store = temp_store("stale-copy");
        let mut account = Account::new("cookie-old".to_string(), "Conta".to_string(), 55);
        account.password = "senha-antiga".to_string();
        store.add(account).unwrap();

        // 1. A edição começa com a conta como estava.
        let mut edited = saved(&store, 55);
        edited.alias = "Novo apelido".to_string();
        // 2. No meio, o Roblox confirma uma troca de senha (e gira o cookie).
        store.update_with(55, |a| a.replace_password("senha-nova")).unwrap();
        store.replace_token_if(55, "cookie-old", "cookie-new").unwrap();
        // 3. A edição termina.
        assert!(store.update_keeping_credentials(edited).unwrap());

        let now = saved(&store, 55);
        assert_eq!(now.alias, "Novo apelido");
        assert_eq!(now.password, "senha-nova");
        assert_eq!(now.password_history, vec!["senha-antiga".to_string()]);
        assert_eq!(now.security_token, "cookie-new");
    }

    /// A edição nunca traz credencial: o que vier no lugar delas é descartado.
    #[test]
    fn an_edit_never_writes_credentials() {
        let store = temp_store("forged");
        let mut account = Account::new("cookie".to_string(), "Conta".to_string(), 56);
        account.password = "guardada".to_string();
        store.add(account).unwrap();

        let mut edited = Account::new("forged-cookie".to_string(), "Conta".to_string(), 56);
        edited.password = "forged".to_string();
        edited.password_history = vec!["forged-old".to_string()];
        edited.group = "Mains".to_string();
        assert!(store.update_keeping_credentials(edited).unwrap());

        let now = saved(&store, 56);
        assert_eq!(now.group, "Mains");
        assert_eq!(now.security_token, "cookie");
        assert_eq!(now.password, "guardada");
        assert!(now.password_history.is_empty());
    }

    #[test]
    fn an_edit_of_an_account_that_is_not_saved_writes_nothing() {
        let store = temp_store("ghost");
        store.add(Account::new("c".to_string(), "one".to_string(), 1)).unwrap();
        assert!(!store.update_keeping_credentials(Account::new("x".to_string(), "ghost".to_string(), 99)).unwrap());
        assert_eq!(store.get_all().unwrap().len(), 1);
    }

    /// As duas entradas de edição (a tela e o Web Server) mudam a conta dentro
    /// do lock: nenhuma lê a conta para gravá-la inteira depois.
    #[test]
    fn the_screen_and_the_web_server_edit_inside_the_lock() {
        fn body<'a>(source: &'a str, signature: &str) -> &'a str {
            let start = source.find(signature).unwrap_or_else(|| panic!("{signature}"));
            let rest = &source[start..];
            &rest[..rest.find("\n}").or_else(|| rest.find("\n    }")).unwrap()]
        }
        for (name, source, signature) in [
            ("apply_screen_edit", include_str!("commands.rs"), "fn apply_screen_edit("),
            ("save_account", include_str!("../../api/server/request.rs"), "pub fn save_account("),
        ] {
            let body = body(source, signature);
            assert!(body.contains("update_keeping_credentials("), "{name}: {body}");
            assert!(!body.contains(".update(") && !body.contains("get_all()"), "{name} reads and writes apart: {body}");
        }
    }
}

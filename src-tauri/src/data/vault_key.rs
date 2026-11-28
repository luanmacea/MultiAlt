//! `AccountData.key`: a chave do aparelho que abre o cofre quando a pessoa não
//! usa senha (docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md, §3).
//!
//! A chave mestra são 32 bytes sorteados. Ela nunca vai para o disco em claro:
//! o arquivo guarda dois embrulhos independentes, e qualquer um deles basta
//! para recuperá-la.
//!
//! - `dpapi`: o DPAPI do Windows, preso ao usuário do Windows;
//! - `device`: a cifra do cofre (`crypto::encrypt`) sobre o hex da chave, com o
//!   hash do aparelho (nome do PC + usuário) como senha.
//!
//! ```json
//! {"v":1,"dpapi":"<hex>","device":"<hex>"}
//! ```
//!
//! **Tocar com cuidado:** uma chave que deixa de abrir tranca o usuário fora
//! das contas. Por isso nada aqui grava um `.key` que não abriria de volta.

use crate::data::crypto;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Tamanho da chave mestra, em bytes.
pub const MASTER_KEY_LEN: usize = 256 / 8; // 256 bits

/// Entropia do embrulho DPAPI. Separa este uso do "lembrar de mim" e de
/// qualquer outro blob DPAPI do mesmo usuário.
const DPAPI_KEY_ENTROPY: &[u8] = b"RAM4 vault master key v1";

/// Prefixo da senha-hash que a chave mestra vira para cifrar o cofre. Nenhuma
/// senha digitada cai nesse hash, porque nenhuma é aplicada com este prefixo.
const MASTER_HASH_TAG: &str = "ram-master-v1|";

/// A chave recuperada e por qual embrulho ela saiu.
pub struct RecoveredKey {
    pub master: Vec<u8>,
    /// `true` quando abriu pelo DPAPI; `false` pelo hash do aparelho.
    pub via_dpapi: bool,
}

/// Como o `.key` ficou depois de gravado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredKeyHealth {
    pub dpapi_present: bool,
    pub device_present: bool,
    /// `false` quando o disco não confirmou o `fsync`: a gravação vale, mas um
    /// corte de energia agora ainda pode perdê-la.
    pub synced: bool,
}

/// Falha ao gravar o `.key`. `transient` separa o que tende a passar sozinho
/// (antivírus segurando o arquivo) do que precisa de ação.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyWriteError {
    pub message: String,
    pub transient: bool,
}

impl KeyWriteError {
    fn permanent(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            transient: false,
        }
    }

    fn from_io(action: &str, path: &Path, err: &std::io::Error) -> Self {
        Self {
            message: format!("{action} {}: {err}", path.display()),
            transient: is_transient_io(err),
        }
    }
}

/// O conteúdo do `.key`. Os dois embrulhos são opcionais no formato e somem do
/// JSON quando ausentes.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct KeyFile {
    v: u32,
    #[serde(skip_serializing_if = "wrapper_absent")]
    dpapi: Option<String>,
    #[serde(skip_serializing_if = "wrapper_absent")]
    device: Option<String>,
}

/// Embrulho ausente não vai para o JSON.
fn wrapper_absent(wrapper: &Option<String>) -> bool {
    wrapper.is_none()
}

const HEX_DIGITS: &[u8; 16] = b"0123456789abcdef";

/// Hex minúsculo.
fn hex_encode(raw: &[u8]) -> String {
    // dois dígitos por byte: o nibble alto primeiro
    raw.iter()
        .flat_map(|b| [HEX_DIGITS[usize::from(b >> 4)], HEX_DIGITS[usize::from(b & 0x0f)]])
        .map(char::from)
        .collect()
}

/// Lê hex (qualquer caixa, espaços nas pontas ignorados). Vazio, tamanho ímpar
/// ou caractere fora do hex: `None`.
fn hex_decode(text: &str) -> Option<Vec<u8>> {
    let digits = text.trim().as_bytes();
    if digits.is_empty() || digits.len() % 2 != 0 {
        return None;
    }
    let nibble = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    digits
        .chunks(2)
        .map(|pair| Some(nibble(pair[0])? << 4 | nibble(pair[1])?))
        .collect()
}

/// O `.key` mora ao lado do cofre, com o mesmo nome e extensão `key`: no modo
/// portátil os dois viajam juntos.
pub fn key_file_path_for(vault: &Path) -> PathBuf {
    const KEY_EXTENSION: &str = "key";
    vault.with_extension(KEY_EXTENSION)
}

/// A senha-hash com que a chave mestra cifra o cofre.
pub fn master_password_hash(key: &[u8]) -> Vec<u8> {
    crypto::hash_password(&format!("{MASTER_HASH_TAG}{}", hex_encode(key)))
}

/// Uma chave mestra nova, do gerador do sistema.
pub(crate) fn generate_master_key() -> Vec<u8> {
    crypto::random_bytes(MASTER_KEY_LEN)
}

/// Abre o embrulho DPAPI (hex) e confere o tamanho da chave.
fn open_dpapi_wrapper(hex: &str) -> Option<Vec<u8>> {
    let blob = hex_decode(hex)?;
    let master = crypto::dpapi_unprotect(&blob, DPAPI_KEY_ENTROPY)?;
    (master.len() == MASTER_KEY_LEN).then_some(master)
}

/// Abre o embrulho `device` (hex) com cada hash candidato do aparelho.
fn open_device_wrapper(hex: &str) -> Option<Vec<u8>> {
    let blob = hex_decode(hex)?;
    crypto::device_hash_candidates().iter().find_map(|hash| {
        let inner = crypto::decrypt(&blob, hash).ok()?;
        let master = hex_decode(std::str::from_utf8(&inner).ok()?)?;
        (master.len() == MASTER_KEY_LEN).then_some(master)
    })
}

/// Tenta os dois embrulhos de um `.key` já lido, DPAPI primeiro.
fn recover_from_key_file(file: &KeyFile) -> Option<RecoveredKey> {
    if let Some(master) = file.dpapi.as_deref().and_then(open_dpapi_wrapper) {
        return Some(RecoveredKey {
            master,
            via_dpapi: true,
        });
    }
    file.device
        .as_deref()
        .and_then(open_device_wrapper)
        .map(|master| RecoveredKey {
            master,
            via_dpapi: false,
        })
}

fn read_key_file(path: &Path) -> Option<KeyFile> {
    let raw = fs::read(path).ok()?;
    serde_json::from_slice(&raw).ok()
}

/// Recupera a chave mestra do `.key`. `None` quando o arquivo falta, é lixo ou
/// nenhum embrulho abre neste PC/usuário — e `None` **nunca** autoriza
/// regravar o cofre.
pub fn load_master_key(path: &Path) -> Option<RecoveredKey> {
    recover_from_key_file(&read_key_file(path)?)
}

/// O mesmo que [`load_master_key`], para um `.key` que ainda não está em disco
/// (o que vem dentro de um zip de backup). Só lê: não grava nada.
pub fn load_master_key_from_bytes(raw: &[u8]) -> Option<RecoveredKey> {
    recover_from_key_file(&serde_json::from_slice(raw).ok()?)
}

/// O `.key` abre e guarda exatamente esta chave.
pub fn key_file_holds_master(path: &Path, master: &[u8]) -> bool {
    load_master_key(path).is_some_and(|found| found.master == master)
}

/// Qual embrulho DPAPI gravar. O novo, quando o DPAPI funcionou agora; senão o
/// do arquivo que já existe, **desde que ele abra para esta mesma chave** —
/// assim uma falha momentânea do DPAPI não derruba um embrulho bom, e um blob
/// de outra chave nunca é mantido (abriria a chave errada).
fn resolve_dpapi_blob(fresh: Option<String>, path: &Path, master: &[u8]) -> Option<String> {
    if fresh.is_some() {
        return fresh;
    }
    let previous = read_key_file(path)?.dpapi?;
    let opened = open_dpapi_wrapper(&previous)?;
    (opened == master).then_some(previous)
}

/// Erro de E/S que tende a passar sozinho. Os códigos 32 e 33 do Windows
/// (arquivo preso por outro processo) só aparecem no `raw_os_error`;
/// `PermissionDenied` é ambíguo e conta como permanente.
fn is_transient_io(err: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    if cfg!(windows) && matches!(err.raw_os_error(), Some(32) | Some(33)) {
        return true;
    }
    matches!(
        err.kind(),
        ErrorKind::Interrupted | ErrorKind::WouldBlock | ErrorKind::TimedOut
    )
}

/// Grava o `.key` com os embrulhos de agora: `.key.tmp` com `fsync` e troca
/// atômica. Uma chave de tamanho errado não é gravada.
pub fn store_master_key(
    path: &Path,
    master: &[u8],
    device_hash: &[u8],
) -> Result<StoredKeyHealth, KeyWriteError> {
    if master.len() != MASTER_KEY_LEN {
        return Err(KeyWriteError::permanent(format!(
            "The account key must be {MASTER_KEY_LEN} bytes, got {}",
            master.len()
        )));
    }

    let device = crypto::encrypt(&hex_encode(master), device_hash)
        .map(|blob| hex_encode(&blob))
        .map_err(|e| KeyWriteError::permanent(format!("Could not wrap the account key: {e}")))?;
    let fresh_dpapi = crypto::dpapi_protect(master, DPAPI_KEY_ENTROPY).map(|blob| hex_encode(&blob));
    let dpapi = resolve_dpapi_blob(fresh_dpapi, path, master);

    let file = KeyFile {
        v: 1,
        dpapi,
        device: Some(device),
    };
    let health = StoredKeyHealth {
        dpapi_present: file.dpapi.is_some(),
        device_present: file.device.is_some(),
        synced: false,
    };
    let body = serde_json::to_vec(&file)
        .map_err(|e| KeyWriteError::permanent(format!("Could not serialize the account key: {e}")))?;

    let temp = path.with_extension("key.tmp");
    let synced = crate::data::versions::write_all_synced(&temp, &body)
        .map_err(|e| KeyWriteError::from_io("Could not write", &temp, &e))?;
    if let Err(e) = crate::data::versions::atomic_replace_io(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(KeyWriteError::from_io("Could not replace", path, &e));
    }
    Ok(StoredKeyHealth { synced, ..health })
}

/// Apaga o `.key` e um `.key.tmp` que tenha sobrado. Ausentes não são erro.
pub fn remove_key_file(path: &Path) {
    let _ = fs::remove_file(path);
    let _ = fs::remove_file(path.with_extension("key.tmp"));
}
#[cfg(test)]
mod vault_key_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_key_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_nanos());
        crypto::init();
        std::env::temp_dir().join(format!("ram-vaultkey-{name}-{nanos}.key"))
    }

    struct TempKey(PathBuf);

    impl Drop for TempKey {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
            let _ = fs::remove_file(self.0.with_extension("key.tmp"));
        }
    }

    #[test]
    fn the_key_file_sits_next_to_the_vault_so_portable_mode_carries_both() {
        let vault = PathBuf::from("D:\\pendrive\\RAM\\AccountData.json");
        let key = key_file_path_for(&vault);
        assert_eq!(key.parent(), vault.parent(), "a chave segue o vault");
        assert_eq!(
            key.file_name().and_then(|n| n.to_str()),
            Some("AccountData.key")
        );
        // Sem extensão fixa no meio: trocar a pasta de dados leva os dois.
        assert_ne!(key, vault);
    }

    #[test]
    fn a_generated_master_key_is_32_random_bytes() {
        crypto::init();
        let a = generate_master_key();
        let b = generate_master_key();
        assert_eq!(a.len(), MASTER_KEY_LEN);
        assert_eq!(b.len(), MASTER_KEY_LEN);
        assert_ne!(a, b, "a chave tem que ser sorteada, não derivada");
        assert!(a.iter().any(|byte| *byte != 0), "chave toda zero");
    }

    #[test]
    fn the_master_hash_is_stable_per_key_and_separate_from_user_passwords() {
        crypto::init();
        let master = vec![7u8; MASTER_KEY_LEN];
        let other = vec![8u8; MASTER_KEY_LEN];
        assert_eq!(master_password_hash(&master), master_password_hash(&master));
        assert_ne!(master_password_hash(&master), master_password_hash(&other));
        // Uma senha de usuário nunca pode cair no mesmo hash de uma chave mestra.
        assert_ne!(
            master_password_hash(&master),
            crypto::hash_password(&hex_encode(&master))
        );
    }

    /// O teste que a Task 8 pede: a chave mestra volta inteira pelos **dois**
    /// embrulhos. No Windows os dois existem; fora dele só o do aparelho.
    #[test]
    fn the_master_key_round_trips_through_both_wrappers() {
        let path = temp_key_path("round-trip");
        let _guard = TempKey(path.clone());
        let master = generate_master_key();
        let device_hash = crypto::primary_device_hash();

        store_master_key(&path, &master, &device_hash).expect("gravar o .key");

        // 1. O caminho normal recupera a chave.
        let recovered = load_master_key(&path).expect("recuperar a chave");
        assert_eq!(recovered.master, master);
        #[cfg(target_os = "windows")]
        assert!(
            recovered.via_dpapi,
            "no Windows o DPAPI é o embrulho principal"
        );

        // 2. Com o embrulho do DPAPI arrancado, o do aparelho ainda abre.
        let raw = fs::read(&path).expect("ler o .key");
        let mut file: KeyFile = serde_json::from_slice(&raw).expect("parse");
        file.dpapi = None;
        fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
        let only_device = load_master_key(&path).expect("o embrulho do aparelho tem que abrir");
        assert_eq!(only_device.master, master);
        assert!(!only_device.via_dpapi);

        // 3. Com o embrulho do aparelho arrancado, o DPAPI ainda abre (Windows).
        #[cfg(target_os = "windows")]
        {
            let mut file: KeyFile = serde_json::from_slice(&raw).expect("parse");
            file.device = None;
            fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
            let only_dpapi = load_master_key(&path).expect("o DPAPI tem que abrir");
            assert_eq!(only_dpapi.master, master);
            assert!(only_dpapi.via_dpapi);
        }
    }

    /// A chave em claro não pode aparecer no arquivo — nem em hex, nem crua.
    #[test]
    fn the_key_file_never_contains_the_master_key_in_the_clear() {
        let path = temp_key_path("no-plaintext");
        let _guard = TempKey(path.clone());
        let master = generate_master_key();

        store_master_key(&path, &master, &crypto::primary_device_hash()).expect("gravar");

        let raw = fs::read(&path).expect("ler");
        let hex = hex_encode(&master);
        assert!(
            !String::from_utf8_lossy(&raw).contains(&hex),
            "a chave vazou em hex no .key"
        );
        assert!(
            !raw.windows(master.len()).any(|w| w == master.as_slice()),
            "a chave vazou crua no .key"
        );
    }

    /// Arquivo de outro aparelho / de outro usuário do Windows: não abre, e
    /// devolver `None` é a única resposta aceitável — quem chama não pode achar
    /// que pode regravar o vault.
    #[test]
    fn a_key_file_from_another_device_does_not_open() {
        let path = temp_key_path("foreign");
        let _guard = TempKey(path.clone());
        let master = generate_master_key();
        let foreign_hash = crypto::device_hash_for_identifier("outro-computador-que-nao-existe");

        // Grava só o embrulho do aparelho, com um identificador que este PC não tem.
        let device_blob = crypto::encrypt(&hex_encode(&master), &foreign_hash).unwrap();
        let device = Some(hex_encode(&device_blob));
        let file = KeyFile { v: 1, dpapi: None, device };
        fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();

        assert!(load_master_key(&path).is_none());
    }

    /// Nem arquivo ausente, nem lixo, nem hex torto podem derrubar o app: tudo
    /// vira `None`.
    #[test]
    fn garbage_and_missing_files_return_none_instead_of_panicking() {
        crypto::init();
        let missing = temp_key_path("missing");
        assert!(load_master_key(&missing).is_none());

        let path = temp_key_path("garbage");
        let _guard = TempKey(path.clone());
        for content in [
            b"".to_vec(),
            b"not json".to_vec(),
            br#"{"v":1}"#.to_vec(),
            br#"{"v":1,"device":"zz"}"#.to_vec(),
            br#"{"v":1,"device":"abc"}"#.to_vec(),
            br#"{"v":1,"dpapi":"00","device":"0011"}"#.to_vec(),
        ] {
            fs::write(&path, &content).unwrap();
            assert!(
                load_master_key(&path).is_none(),
                "abriu conteúdo inválido: {:?}",
                String::from_utf8_lossy(&content)
            );
        }
    }

    /// **Quebra 6.** A regravação incondicional (correção do Critical 1) trouxe um
    /// risco novo: se o `CryptProtectData` falhar **naquele instante**, o `.key`
    /// que acabou de abrir pelo DPAPI seria substituído por um sem DPAPI, sem
    /// aviso — uma janela com só a proteção fraca. Quando o embrulho novo não pode
    /// ser produzido, o anterior é **preservado**.
    ///
    /// Mas só se ele for da **mesma** chave mestra: preservar o blob de outra
    /// chave faria `load_master_key` devolver a chave errada, o que é pior que não
    /// ter DPAPI nenhum.
    #[test]
    fn a_healthy_dpapi_wrapper_is_preserved_when_a_new_one_cannot_be_made() {
        let path = temp_key_path("preserve-dpapi");
        let _guard = TempKey(path.clone());
        let master = generate_master_key();
        store_master_key(&path, &master, &crypto::primary_device_hash()).expect("gravar");

        let existing = fs::read(&path).expect("ler");
        let existing_dpapi = serde_json::from_slice::<KeyFile>(&existing)
            .expect("parse")
            .dpapi;

        #[cfg(target_os = "windows")]
        {
            let existing_dpapi = existing_dpapi.clone().expect("no Windows tem DPAPI");
            // Embrulho novo indisponível + blob anterior da **mesma** chave: preserva.
            assert_eq!(
                resolve_dpapi_blob(None, &path, &master),
                Some(existing_dpapi),
                "deixou cair um embrulho DPAPI saudável"
            );
            // Blob anterior de **outra** chave: não serve, e preservá-lo faria
            // `load_master_key` devolver a chave errada.
            let other = generate_master_key();
            assert_eq!(
                resolve_dpapi_blob(None, &path, &other),
                None,
                "preservou um embrulho de outra chave mestra"
            );
        }

        // O embrulho novo, quando existe, é o que vale.
        assert_eq!(
            resolve_dpapi_blob(Some("aa".to_string()), &path, &master),
            Some("aa".to_string())
        );
        // Arquivo inexistente não inventa embrulho.
        let missing = temp_key_path("preserve-dpapi-missing");
        assert_eq!(resolve_dpapi_blob(None, &missing, &master), None);
        let _ = existing_dpapi;
    }

    /// Quem grava precisa saber se o `.key` ficou com os dois embrulhos ou só com
    /// um — é o que permite avisar em vez de degradar em silêncio (Quebra 6).
    #[test]
    fn storing_the_key_reports_whether_the_dpapi_wrapper_made_it() {
        let path = temp_key_path("health");
        let _guard = TempKey(path.clone());
        let health = store_master_key(&path, &generate_master_key(), &crypto::primary_device_hash())
            .expect("gravar");
        assert!(health.device_present, "o embrulho do aparelho é obrigatório");
        #[cfg(target_os = "windows")]
        assert!(
            health.dpapi_present,
            "no Windows o DPAPI tem que estar presente num caminho saudável"
        );
        #[cfg(not(target_os = "windows"))]
        assert!(!health.dpapi_present, "fora do Windows não existe DPAPI");
    }

    /// **Quebra 4.** O que decide o tom do aviso — e a primeira versão estava
    /// **invertida nos dois casos que motivaram a correção**. Medido no Windows
    /// (`rustc 1.96`, sonda em `fs::read`/`File::create`/`fs::rename`):
    ///
    /// | Situação | `raw_os_error` | `ErrorKind` |
    /// |---|---|---|
    /// | diretório no lugar do `.key` (**permanente**) | `5` | `PermissionDenied` |
    /// | ACL negada, portátil em `Program Files` (**permanente**) | `5` | `PermissionDenied` |
    /// | antivírus/indexador com handle exclusivo (**transitório**) | **`32`** | `Uncategorized` |
    /// | `rename` sobre arquivo preso (**transitório**) | `5` | `PermissionDenied` |
    ///
    /// Ou seja: `ErrorKind` sozinho **não** resolve. O código 32
    /// (`ERROR_SHARING_VIOLATION`) e o 33 (`ERROR_LOCK_VIOLATION`) não têm
    /// `ErrorKind` estável, então só o `raw_os_error` os identifica; e
    /// `PermissionDenied` aparece nos dois lados, ou seja, é ambíguo.
    ///
    /// **Ambíguo conta como permanente**, de propósito: sub-avisar é o que custa
    /// contas, e um vermelho falso se limpa na gravação seguinte, enquanto um
    /// âmbar falso ("tento de novo") pode esconder uma falha permanente para
    /// sempre — que foi exatamente o bug medido.
    #[test]
    fn the_transient_classifier_matches_the_codes_windows_actually_reports() {
        use std::io::{Error, ErrorKind};

        // O antivírus segurando o handle: o caso que a Quebra 4 existe para acalmar.
        assert!(
            is_transient_io(&Error::from_raw_os_error(32)),
            "ERROR_SHARING_VIOLATION (32) é o antivírus segurando o handle"
        );
        assert!(
            is_transient_io(&Error::from_raw_os_error(33)),
            "ERROR_LOCK_VIOLATION (33) é da mesma família"
        );

        // Diretório no lugar do arquivo / ACL negada: permanente, e tem que
        // receber o aviso grave em vez de "tento de novo" para sempre.
        assert!(
            !is_transient_io(&Error::from_raw_os_error(5)),
            "ACCESS_DENIED é ambíguo, e ambíguo conta como permanente"
        );
        assert!(
            !is_transient_io(&Error::from(ErrorKind::PermissionDenied)),
            "PermissionDenied sem código também é ambíguo"
        );

        // Os que o `ErrorKind` já resolve sozinho.
        for kind in [
            ErrorKind::Interrupted,
            ErrorKind::WouldBlock,
            ErrorKind::TimedOut,
        ] {
            assert!(
                is_transient_io(&Error::from(kind)),
                "{kind:?} devia ser transitório"
            );
        }
        for kind in [
            ErrorKind::NotFound,
            ErrorKind::InvalidInput,
            ErrorKind::InvalidData,
            ErrorKind::Unsupported,
            ErrorKind::OutOfMemory,
        ] {
            assert!(
                !is_transient_io(&Error::from(kind)),
                "{kind:?} não é transitório"
            );
        }
    }

    /// A pergunta que o reparo faz: **este arquivo guarda a chave desta sessão?**
    ///
    /// Substituiu o `KeyFileState`, que separava `Unreadable` de `Unusable` sem
    /// nenhum consumidor olhar a diferença — separação decorativa, e com um
    /// comentário que contradizia o código.
    #[test]
    fn key_file_holds_master_answers_only_the_question_the_repair_asks() {
        let path = temp_key_path("holds");
        let _guard = TempKey(path.clone());
        let master = generate_master_key();
        let other = generate_master_key();

        // Ausente, lixo, vazio e JSON sem embrulho que abra: não guarda.
        assert!(!key_file_holds_master(&path, &master), "arquivo ausente");
        for content in [
            b"nao e json".to_vec(),
            b"".to_vec(),
            br#"{"v":1,"device":"00ff"}"#.to_vec(),
        ] {
            fs::write(&path, &content).unwrap();
            assert!(!key_file_holds_master(&path, &master));
        }

        store_master_key(&path, &master, &crypto::primary_device_hash()).unwrap();
        assert!(key_file_holds_master(&path, &master), "o .key desta sessão");
        assert!(
            !key_file_holds_master(&path, &other),
            "abre, mas guarda outra chave — é o caso do OneDrive revertendo o .key"
        );
    }

    #[test]
    fn hex_round_trips_and_rejects_malformed_input() {
        assert_eq!(hex_encode(&[0x00, 0x0f, 0xff]), "000fff");
        assert_eq!(hex_decode("000fff"), Some(vec![0x00, 0x0f, 0xff]));
        assert_eq!(hex_decode(" 000fff \n"), Some(vec![0x00, 0x0f, 0xff]));
        assert_eq!(hex_decode(""), None);
        assert_eq!(hex_decode("abc"), None, "tamanho ímpar");
        assert_eq!(hex_decode("zz"), None);
        assert_eq!(hex_decode("00gg"), None);
    }

    #[test]
    fn a_master_key_with_the_wrong_length_is_refused_instead_of_stored() {
        let path = temp_key_path("bad-length");
        let _guard = TempKey(path.clone());
        crypto::init();
        assert!(store_master_key(&path, &[1u8; 16], &crypto::primary_device_hash()).is_err());
        assert!(!path.exists(), "não pode deixar .key pela metade");
    }

    #[test]
    fn removing_the_key_file_also_clears_a_leftover_temp_file() {
        let path = temp_key_path("remove");
        let _guard = TempKey(path.clone());
        crypto::init();
        store_master_key(&path, &generate_master_key(), &crypto::primary_device_hash()).unwrap();
        fs::write(path.with_extension("key.tmp"), b"lixo").unwrap();

        remove_key_file(&path);

        assert!(!path.exists());
        assert!(!path.with_extension("key.tmp").exists());
        // Remover duas vezes não pode explodir.
        remove_key_file(&path);
    }

    /// O `[0]` dos candidatos é o que embrulha a chave. Se ele fosse o
    /// `MachineGuid`, o isolamento pré-launch (que reescreve esse valor)
    /// trancaria o usuário fora das contas.
    #[test]
    fn the_primary_device_hash_is_the_first_candidate_and_is_stable() {
        crypto::init();
        let candidates = crypto::device_hash_candidates();
        assert!(!candidates.is_empty());
        assert_eq!(crypto::primary_device_hash(), candidates[0]);
        assert_eq!(crypto::primary_device_hash(), crypto::primary_device_hash());
        assert_eq!(candidates[0].len(), 64, "sha512");

        // O último candidato é a constante de último recurso: existe para nunca
        // faltar um hash, e por isso não pode ser o primeiro num PC normal.
        let last_resort = crypto::device_hash_for_identifier("ram-device");
        assert_eq!(
            candidates.last(),
            Some(&last_resort),
            "a constante é o último recurso"
        );
    }
}

// Contrato do lote B01 (docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md).
#[cfg(test)]
#[path = "__contract__/b01_vault_key_contract_tests.rs"]
mod b01_vault_key_contract_tests;

//! Onde o passe fica guardado: `license.dat` na pasta de dados em uso (a do
//! perfil, a do `RAM_DATA_DIR` ou a do modo portátil; `license_dir` em mod.rs)
//! — normalmente `%LOCALAPPDATA%\Roblox Account Manager` —, protegido com DPAPI do usuário.
//!
//! A key em texto nunca é guardada — depois de ativada, só o passe. Arquivo
//! ilegível (outro usuário, outro PC, corrompido) vira "sem licença": a pessoa
//! ativa de novo, nada mais quebra.

use serde::{Serialize, Deserialize};
use std::path::{PathBuf, Path};

pub const FILE_NAME: &str = "license.dat";
const ENTROPY: &[u8] = b"multialt-license-store-v1";
const TAG_DPAPI: &[u8; 4] = b"MLD1";
const TAG_PLAIN: &[u8; 4] = b"MLP1";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseFile {
    /// O último passe recebido do servidor.
    #[serde(default)]
    pub pass: Option<String>,
    /// Maior horário (segundos Unix) já visto por este app.
    #[serde(default)]
    pub last_seen: i64,
    /// Id aleatório para PCs sem sinal de hardware (ver `machine`).
    #[serde(default)]
    pub install_id: Option<String>,
    /// O servidor recusou a renovação com `license_expired`: a licença deste
    /// passe acabou, mesmo que o `lexp` dele (relógio do PC atrasado, prazo
    /// mudado no painel) diga outra coisa. O passe fica guardado para a tela
    /// mostrar até quando valia; um passe novo (renovou, key nova) apaga a marca.
    #[serde(default)]
    pub ended: bool,
    /// Os dados assinados das funções PRO que vieram com o passe (`data.rs`).
    /// Ficam guardados com ele: valem offline enquanto o passe valer.
    #[serde(default)]
    pub data: Option<String>,
    /// O servidor recusou a renovação com `update_required` quando o app
    /// estava nesta versão: o PRO fica em "atualização necessária" até o app
    /// mudar de versão (a atualização) ou uma renovação dar certo.
    #[serde(default)]
    pub update_required_for: Option<String>,
    /// O servidor recusou a renovação com `key_blocked`: o passe saiu, e a
    /// tela da key da build PRO diz "bloqueada" em vez de "nenhuma key". Uma
    /// key nova ativada apaga a marca.
    #[serde(default)]
    pub blocked: bool,
    /// Este PC já guardou um passe alguma vez (desenho de 25/11/2026, "Como
    /// saber que o PC nunca teve chave"). Ligada toda vez que um passe é
    /// guardado e nunca desligada — nem quando o servidor recusa o passe e ele
    /// sai. Arquivo de antes desta marca que tem passe conta como ligada
    /// ([`LicenseFile::ever_had_key`]). Só ela separa "nunca teve chave" de
    /// "teve e hoje está sem", e só o primeiro troca de edição sozinho.
    #[serde(default)]
    pub had_pass: bool,
    /// O servidor recusou a renovação com `refund_requested` (assinada): a key
    /// está suspensa por um pedido de reembolso. O PRO trava (modo grátis), o
    /// passe e os dados ficam, e uma renovação aceita apaga a marca.
    #[serde(default)]
    pub refund_hold: bool,
}

impl LicenseFile {
    /// Alguma vez houve chave neste arquivo: passe guardado agora ou antes, ou
    /// uma marca do servidor (acabada, bloqueada). Falso só para o arquivo que
    /// nunca teve passe (o de quem recebeu o exe de outra pessoa, ou o que só
    /// guarda `installId`/`lastSeen`).
    pub fn ever_had_key(&self) -> bool {
        self.had_pass || self.pass.is_some() || self.ended || self.blocked
    }
}

/// Como a leitura do arquivo terminou. Só a decisão de trocar de edição
/// sozinho olha isto: para o resto do app, arquivo ilegível é arquivo vazio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileRead {
    /// Não existe `license.dat` nesta pasta.
    Missing,
    /// Lido e entendido.
    Read,
    /// Existe, mas não se lê (outro usuário, outro PC, corrompido, texto puro
    /// no Windows). Pode ter tido um passe: nunca conta como "nunca teve chave".
    Unreadable,
}

pub fn path_in(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

/// O formato em texto puro (`MLP1`) só existe onde não há DPAPI (macOS/Linux).
/// No Windows ele não é lido nem gravado (auditoria de 19/11/2026, L-01): dava
/// para escrever um `license.dat` à mão, com `lastSeen: 0` e sem as marcas
/// `ended`/`blocked`, sem nem abrir o DPAPI. Toda build Windows sempre gravou
/// `MLD1`, então nenhum arquivo de verdade deixa de abrir.
const PLAIN_ALLOWED: bool = !cfg!(target_os = "windows");

fn encode(file: &LicenseFile) -> Option<Vec<u8>> {
    let json = serde_json::to_vec(file).ok()?;
    match crate::data::crypto::dpapi_protect(&json, ENTROPY) {
        Some(sealed) => Some([TAG_DPAPI.as_slice(), &sealed].concat()),
        // Sem DPAPI (macOS/Linux): texto puro, como o resto dos dados nesses SOs.
        None if PLAIN_ALLOWED => Some([TAG_PLAIN.as_slice(), &json].concat()),
        // Windows com o DPAPI falhando: nada é gravado (o passe vale até o app fechar).
        None => None,
    }
}

fn decode(bytes: &[u8]) -> Option<LicenseFile> {
    if bytes.len() < 4 {
        return None;
    }
    let (tag, body) = bytes.split_at(4);
    let json = if tag == TAG_DPAPI {
        crate::data::crypto::dpapi_unprotect(body, ENTROPY)?
    } else if tag == TAG_PLAIN && PLAIN_ALLOWED {
        body.to_vec()
    } else {
        return None;
    };
    serde_json::from_slice(&json).ok()
}

/// Lê o arquivo; qualquer problema vira o arquivo vazio. (O app usa o
/// [`load_checked`]; este fica para os testes.)
#[cfg(test)]
pub fn load(dir: &Path) -> LicenseFile {
    load_checked(dir).0
}

/// Lê o arquivo e diz como a leitura terminou ([`FileRead`]). O arquivo que
/// volta é o mesmo do [`load`] (vazio quando não se lê).
pub fn load_checked(dir: &Path) -> (LicenseFile, FileRead) {
    match std::fs::read(path_in(dir)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (LicenseFile::default(), FileRead::Missing),
        Err(_) => (LicenseFile::default(), FileRead::Unreadable),
        Ok(bytes) => match decode(&bytes) {
            Some(file) => (file, FileRead::Read),
            None => (LicenseFile::default(), FileRead::Unreadable),
        },
    }
}

/// Tentativas do [`save_retrying`] e a pausa entre elas (~1 s no total).
const SAVE_ATTEMPTS: u32 = 6;
const SAVE_PAUSE: std::time::Duration = std::time::Duration::from_millis(200);

/// [`save`] tentando de novo: um antivírus ou indexador segurando o arquivo
/// por um instante não pode deixar o passe novo só na memória.
pub fn save_retrying(dir: &Path, file: &LicenseFile) -> Result<(), String> {
    let mut last = String::new();
    for attempt in 0..SAVE_ATTEMPTS {
        match save(dir, file) {
            Ok(()) => return Ok(()),
            Err(e) => last = e,
        }
        if attempt + 1 < SAVE_ATTEMPTS {
            std::thread::sleep(SAVE_PAUSE);
        }
    }
    Err(last)
}

/// Grava com troca atômica (temporário + rename), para um desligamento no
/// meio não deixar meio arquivo.
pub fn save(dir: &Path, file: &LicenseFile) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let target = path_in(dir);
    let tmp = dir.join(format!("{FILE_NAME}.tmp"));
    let bytes = encode(file).ok_or_else(|| "could not protect the license file".to_string())?;
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

#[cfg(test)]
mod license_store_tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("multialt-license-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_saved_file_reads_back_the_same() {
        let dir = temp_dir("roundtrip");
        let file = LicenseFile {
            pass: Some("p.s".into()),
            last_seen: 42,
            install_id: Some("id".into()),
            ended: true,
            data: Some("d.s".into()),
            update_required_for: Some("2.0.0".into()),
            blocked: true,
            had_pass: true,
            refund_hold: true,
        };
        save(&dir, &file).unwrap();
        assert_eq!(load(&dir), file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_pass_is_not_stored_in_plain_text_on_windows() {
        let dir = temp_dir("sealed");
        save(&dir, &LicenseFile { pass: Some("VERY-RECOGNIZABLE-PASS".into()), ..Default::default() }).unwrap();
        let raw = std::fs::read(path_in(&dir)).unwrap();
        if cfg!(target_os = "windows") {
            assert_eq!(&raw[..4], TAG_DPAPI);
            assert!(!String::from_utf8_lossy(&raw).contains("VERY-RECOGNIZABLE-PASS"));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// O JSON de um arquivo no formato deste sistema: selado pelo DPAPI no
    /// Windows, texto puro onde não há DPAPI.
    fn stored(json: &[u8]) -> Vec<u8> {
        match crate::data::crypto::dpapi_protect(json, ENTROPY) {
            Some(sealed) => [TAG_DPAPI.as_slice(), &sealed].concat(),
            None => [TAG_PLAIN.as_slice(), json].concat(),
        }
    }

    /// O arquivo de uma versão anterior (sem `ended`, sem `blocked`: o das
    /// builds de teste) continua legível.
    #[test]
    fn a_file_from_before_the_ended_mark_still_loads() {
        let json = br#"{"pass":"p.s","lastSeen":7,"installId":null}"#;
        let file = decode(&stored(json)).unwrap();
        assert_eq!(file, LicenseFile { pass: Some("p.s".into()), last_seen: 7, ..Default::default() });
    }

    /// Auditoria de 19/11/2026, L-01: no Windows, um `license.dat` escrito à mão
    /// em texto puro (`MLP1`) não vale — nem com um passe de verdade dentro.
    #[test]
    fn a_hand_written_plain_file_is_not_a_license_on_windows() {
        let dir = temp_dir("plain");
        std::fs::create_dir_all(&dir).unwrap();
        let json = br#"{"pass":"p.s","lastSeen":0,"installId":null}"#;
        std::fs::write(path_in(&dir), [TAG_PLAIN.as_slice(), json].concat()).unwrap();
        if cfg!(target_os = "windows") {
            assert_eq!(load(&dir), LicenseFile::default(), "MLP1 must not be read on Windows");
        } else {
            assert_eq!(load(&dir).pass.as_deref(), Some("p.s"), "no DPAPI here: plain is the format");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Nenhuma build Windows grava texto puro: o que sai do `save` é sempre `MLD1`.
    #[test]
    fn windows_never_writes_the_plain_format() {
        let source = include_str!("store.rs");
        assert!(source.contains(&["const PLAIN_ALLOWED: bool = !cfg!(target_os = ", "\"windows\");"].concat()));
        let dir = temp_dir("never-plain");
        save(&dir, &LicenseFile { pass: Some("p.s".into()), last_seen: 9, ..Default::default() }).unwrap();
        let raw = std::fs::read(path_in(&dir)).unwrap();
        assert_eq!(&raw[..4], if cfg!(target_os = "windows") { TAG_DPAPI } else { TAG_PLAIN });
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_or_corrupt_files_mean_no_license() {
        let dir = temp_dir("corrupt");
        assert_eq!(load(&dir), LicenseFile::default());
        std::fs::create_dir_all(&dir).unwrap();
        for junk in [&b""[..], b"xx", b"MLD1garbage", b"MLP1{not json", b"ZZZZ{}"] {
            std::fs::write(path_in(&dir), junk).unwrap();
            assert_eq!(load(&dir), LicenseFile::default(), "{junk:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Desenho de 25/11/2026: a leitura diz quando o arquivo não existe, quando
    /// existe e não se lê, e quando foi lido — e o arquivo que volta é o mesmo
    /// do `load` (ilegível = vazio para o resto do app).
    #[test]
    fn the_read_tells_a_missing_file_from_an_unreadable_one() {
        let dir = temp_dir("checked");
        assert_eq!(load_checked(&dir), (LicenseFile::default(), FileRead::Missing));
        std::fs::create_dir_all(&dir).unwrap();
        for junk in [&b""[..], b"xx", b"MLD1garbage", b"ZZZZ{}"] {
            std::fs::write(path_in(&dir), junk).unwrap();
            assert_eq!(load_checked(&dir), (LicenseFile::default(), FileRead::Unreadable), "{junk:?}");
        }
        let file = LicenseFile { last_seen: 5, install_id: Some("id".into()), ..Default::default() };
        save(&dir, &file).unwrap();
        assert_eq!(load_checked(&dir), (file.clone(), FileRead::Read));
        assert_eq!(load(&dir), file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// "Nunca teve chave" = sem passe e sem as marcas `hadPass`, `ended` e
    /// `blocked`. Um arquivo de antes da marca que tem passe conta como ligada.
    #[test]
    fn a_file_without_a_pass_or_marks_never_had_a_key() {
        assert!(!LicenseFile::default().ever_had_key());
        assert!(!LicenseFile { last_seen: 9, install_id: Some("id".into()), ..Default::default() }.ever_had_key());
        assert!(LicenseFile { had_pass: true, ..Default::default() }.ever_had_key());
        assert!(LicenseFile { ended: true, ..Default::default() }.ever_had_key());
        assert!(LicenseFile { blocked: true, ..Default::default() }.ever_had_key());
        let old = decode(&stored(br#"{"pass":"p.s","lastSeen":7,"installId":null}"#)).unwrap();
        assert!(!old.had_pass);
        assert!(old.ever_had_key(), "a file from before the mark with a pass counts as having had one");
    }
}

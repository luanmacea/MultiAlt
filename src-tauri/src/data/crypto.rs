//! Cifra dos arquivos de contas: o `AccountData.json`, os exports protegidos
//! por senha e o embrulho `device` do `AccountData.key`.
//!
//! Tudo aqui é **formato de dado** que já existe no disco das pessoas
//! (docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md, §2 e §3):
//!
//! ```text
//! cabeçalho (64 ou 89 bytes) | salt (16) | nonce (24) | tag (16) | texto cifrado
//! ```
//!
//! - chave = Argon2i v1.3, 6 passadas, 128 MiB, 1 faixa, 32 bytes, aplicado
//!   sobre o SHA-512 da senha (o `crypto_pwhash` "moderate" do libsodium, que
//!   gravou os cofres até 28/09/2026);
//! - caixa = XSalsa20-Poly1305 com a tag **na frente** (layout do
//!   `crypto_secretbox_easy`).
//!
//! Mudar qualquer número daqui tranca o usuário fora das contas. Os cofres de
//! referência em `__contract__/b01_fixtures.rs` foram gravados pelo código de
//! antes e têm de abrir sem mudança.

use crypto_secretbox::aead::{Aead, KeyInit};
use crypto_secretbox::XSalsa20Poly1305;
use sha2::{Digest, Sha512};
use std::fmt;
use std::sync::OnceLock;

/// Chave simétrica da caixa (saída do Argon2).
pub type Key = [u8; KEY_LEN];
/// Salt do Argon2, gravado em claro logo depois do cabeçalho.
pub type Salt = [u8; SALT_LEN];
/// Nonce da caixa, gravado em claro logo depois do salt.
pub type Nonce = [u8; NONCE_LEN];

const KEY_LEN: usize = 32;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const TAG_LEN: usize = 16;

/// Cabeçalho que todo arquivo cifrado começa a ter ao ser gravado. O texto é
/// fato do formato (o nome do autor do v3 fica: ver rebrand-multialt.md).
pub const RAM_HEADER: &[u8] = concat!(
    "Roblox Account Manager created by ",
    "ic3w0lf22 @ github.com ",
    "......."
)
.as_bytes();

/// Cabeçalho de uma versão intermediária: só se lê, nunca se grava.
const TRANSITION_RAM_HEADER: &[u8] = concat!(
    "Roblox Account Manager created by ic3w0lf2",
    " and continued by niccdevs",
    " @ github.com ",
    "......."
)
.as_bytes();

/// Os cabeçalhos aceitos na leitura. Nenhum é prefixo do outro (há teste).
const READABLE_HEADERS: [&[u8]; 2] = [RAM_HEADER, TRANSITION_RAM_HEADER];

// Custo do Argon2i: OPSLIMIT_MODERATE / MEMLIMIT_MODERATE do libsodium.
const ARGON2_PASSES: u32 = 6;
const ARGON2_MEMORY_KIB: u32 = 128 * 1024;
const ARGON2_LANES: u32 = 1;

/// Entropia com que o app C# (v3) embrulhava o arquivo inteiro no DPAPI. O
/// "BUY" com erro de digitação é dado: corrigir tranca esses arquivos.
#[cfg(target_os = "windows")]
const LEGACY_V3_DPAPI_ENTROPY: &[u8] = concat!(
    "ROBLOX ACCOUNT MANAGER | :) | ",
    "BROUGHT TO YOU BUY ic3w0lf"
)
.as_bytes();

#[cfg(test)]
thread_local! {
    /// Quantas derivações de chave esta thread fez. Os testes do store usam
    /// para provar que gravar várias vezes não roda o Argon2 de novo.
    pub(crate) static DERIVE_KEY_CALLS: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

/// Por que um arquivo não abriu (ou não pôde ser cifrado). Os textos aparecem
/// em mensagens de erro do store e são presos por teste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CryptoError {
    /// Não começa com nenhum dos cabeçalhos conhecidos.
    MissingHeader,
    /// Curto demais, salt de tamanho errado ou conteúdo vazio.
    InvalidData,
    /// A tag não confere: senha/chave errada ou arquivo adulterado.
    DecryptionFailed,
    /// O Argon2 recusou a entrada.
    InvalidPassword,
}

impl CryptoError {
    fn text(self) -> &'static str {
        match self {
            CryptoError::MissingHeader => "Missing RAM header",
            CryptoError::InvalidData => "Invalid encrypted data",
            CryptoError::DecryptionFailed => "Decryption failed",
            CryptoError::InvalidPassword => "Invalid password",
        }
    }
}

impl fmt::Display for CryptoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.text())
    }
}

impl std::error::Error for CryptoError {}

// ---- material aleatório ------------------------------------------------------

/// Enche `buf` com o gerador do sistema. Sem gerador não existe cifra segura:
/// parar é melhor que gravar um cofre com salt/nonce previsível.
fn fill_from_os(buf: &mut [u8]) {
    getrandom::fill(buf).expect("the OS random generator is unavailable");
}

/// `len` bytes do gerador do sistema.
pub fn random_bytes(len: usize) -> Vec<u8> {
    let mut out = vec![0u8; len];
    fill_from_os(&mut out);
    out
}

/// Salt novo para uma derivação.
pub fn gen_salt() -> Salt {
    let mut salt = [0u8; SALT_LEN];
    fill_from_os(&mut salt);
    salt
}

/// Nonce novo para uma caixa.
pub fn gen_nonce() -> Nonce {
    let mut nonce = [0u8; NONCE_LEN];
    fill_from_os(&mut nonce);
    nonce
}

// ---- senha e chave --------------------------------------------------------------

/// SHA-512 dos bytes UTF-8, **sem** aparar: quem chama decide o que é a senha
/// (o store apara a senha do usuário antes de chegar aqui).
pub fn hash_password(password: &str) -> Vec<u8> {
    Sha512::digest(password.as_bytes()).to_vec()
}

/// Deriva a chave da caixa a partir da senha-hash e do salt do arquivo.
pub fn derive_key(password_hash: &[u8], salt: &[u8]) -> Result<Key, CryptoError> {
    if salt.len() != SALT_LEN {
        return Err(CryptoError::InvalidData);
    }
    #[cfg(test)]
    DERIVE_KEY_CALLS.with(|calls| calls.set(calls.get() + 1));

    let params = argon2::Params::new(ARGON2_MEMORY_KIB, ARGON2_PASSES, ARGON2_LANES, Some(KEY_LEN))
        .map_err(|_| CryptoError::InvalidData)?;
    let hasher = argon2::Argon2::new(argon2::Algorithm::Argon2i, argon2::Version::V0x13, params);
    let mut key = [0u8; KEY_LEN];
    hasher
        .hash_password_into(password_hash, salt, &mut key)
        .map_err(|_| CryptoError::InvalidPassword)?;
    Ok(key)
}

// ---- caixa --------------------------------------------------------------------

/// Cifra `plain` e devolve `tag (16) | texto cifrado`.
pub fn seal(plain: &[u8], nonce: &Nonce, key: &Key) -> Vec<u8> {
    XSalsa20Poly1305::new(key.into())
        .encrypt(nonce.into(), plain)
        .expect("secretbox only refuses inputs larger than memory")
}

/// Abre `tag | texto cifrado`. Qualquer falha (tag, tamanho) é
/// [`CryptoError::DecryptionFailed`].
pub fn open(boxed: &[u8], nonce: &Nonce, key: &Key) -> Result<Vec<u8>, CryptoError> {
    XSalsa20Poly1305::new(key.into())
        .decrypt(nonce.into(), boxed)
        .map_err(|_| CryptoError::DecryptionFailed)
}

// ---- arquivo ------------------------------------------------------------------

/// Tamanho do cabeçalho com que `data` começa, se começa com um conhecido.
fn header_length(data: &[u8]) -> Option<usize> {
    READABLE_HEADERS
        .iter()
        .find(|header| data.starts_with(header))
        .map(|header| header.len())
}

/// O arquivo começa com um cabeçalho inteiro de cofre cifrado.
pub fn is_encrypted(data: &[u8]) -> bool {
    header_length(data).is_some()
}

/// Abre um arquivo inteiro (cabeçalho + salt + nonce + caixa).
pub fn decrypt(data: &[u8], password_hash: &[u8]) -> Result<Vec<u8>, CryptoError> {
    let skip = header_length(data).ok_or(CryptoError::MissingHeader)?;
    let body = &data[skip..];
    if body.len() < SALT_LEN + NONCE_LEN + TAG_LEN {
        return Err(CryptoError::InvalidData);
    }
    let (salt, after_salt) = body.split_at(SALT_LEN);
    let (nonce, boxed) = after_salt.split_at(NONCE_LEN);
    let nonce: Nonce = nonce.try_into().map_err(|_| CryptoError::InvalidData)?;
    let key = derive_key(password_hash, salt)?;
    open(boxed, &nonce, &key)
}

/// Cifra `content` num arquivo inteiro, sempre com o cabeçalho atual, salt e
/// nonce novos. Conteúdo vazio é recusado (um cofre nunca é vazio: a lista
/// vazia é `[]`).
pub fn encrypt(content: &str, password_hash: &[u8]) -> Result<Vec<u8>, CryptoError> {
    if content.is_empty() {
        return Err(CryptoError::InvalidData);
    }
    let salt = gen_salt();
    let key = derive_key(password_hash, &salt)?;
    let nonce = gen_nonce();
    let boxed = seal(content.as_bytes(), &nonce, &key);

    let mut file = Vec::with_capacity(RAM_HEADER.len() + SALT_LEN + NONCE_LEN + boxed.len());
    file.extend_from_slice(RAM_HEADER);
    file.extend_from_slice(&salt);
    file.extend_from_slice(&nonce);
    file.extend_from_slice(&boxed);
    Ok(file)
}

/// Nada a preparar desde que o libsodium saiu: fica para quem chamava antes
/// (testes e o boot) e sempre responde `true`.
pub fn init() -> bool {
    true
}

// ---- DPAPI (Windows) ------------------------------------------------------------

/// Protege `data` para o usuário atual do Windows, sem nunca abrir janela.
/// Fora do Windows não existe: `None`.
pub fn dpapi_protect(data: &[u8], entropy: &[u8]) -> Option<Vec<u8>> {
    #[cfg(target_os = "windows")]
    {
        dpapi::run(dpapi::Direction::Protect, data, entropy)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (data, entropy);
        None
    }
}

/// Desfaz [`dpapi_protect`]. Entropia diferente, outro usuário ou lixo: `None`.
pub fn dpapi_unprotect(data: &[u8], entropy: &[u8]) -> Option<Vec<u8>> {
    #[cfg(target_os = "windows")]
    {
        dpapi::run(dpapi::Direction::Unprotect, data, entropy)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (data, entropy);
        None
    }
}

/// Lê um `AccountData.json` do app C# (v3), que era o arquivo inteiro
/// embrulhado no DPAPI. Também sem janela (decisão D5 da spec).
pub fn try_decrypt_legacy_dpapi(data: &[u8]) -> Option<Vec<u8>> {
    #[cfg(target_os = "windows")]
    {
        if data.is_empty() {
            return None;
        }
        dpapi_unprotect(data, LEGACY_V3_DPAPI_ENTROPY)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = data;
        None
    }
}

#[cfg(target_os = "windows")]
mod dpapi {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    pub(super) enum Direction {
        Protect,
        Unprotect,
    }

    fn blob_of(bytes: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB {
            cbData: bytes.len() as u32,
            pbData: bytes.as_ptr() as *mut u8,
        }
    }

    pub(super) fn run(direction: Direction, data: &[u8], entropy: &[u8]) -> Option<Vec<u8>> {
        let input = blob_of(data);
        let extra = blob_of(entropy);
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        // SAFETY: os blobs de entrada apontam para fatias vivas durante a
        // chamada e só são lidos; o de saída é alocado pelo sistema e liberado
        // com LocalFree logo depois da cópia.
        let ok = unsafe {
            match direction {
                Direction::Protect => CryptProtectData(
                    &input,
                    std::ptr::null(),
                    &extra,
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN, // nunca abre diálogo ao cifrar
                    &mut output,
                ),
                Direction::Unprotect => CryptUnprotectData(
                    &input,
                    std::ptr::null_mut(),
                    &extra,
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN, // nem ao decifrar
                    &mut output,
                ),
            }
        };
        if ok == 0 || output.pbData.is_null() {
            return None;
        }
        // SAFETY: o sistema devolveu `cbData` bytes válidos em `pbData`.
        let copied =
            unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
        unsafe {
            LocalFree(output.pbData as _);
        }
        Some(copied)
    }
}

// ---- identificador do aparelho ------------------------------------------------------

/// Nome do usuário que entra no hash do aparelho (`user` quando falta).
fn device_user_name() -> String {
    #[cfg(target_os = "windows")]
    let raw = std::env::var("USERNAME");
    #[cfg(not(target_os = "windows"))]
    let raw = std::env::var("USER");
    match raw {
        Ok(name) if !name.trim().is_empty() => name.trim().to_string(),
        _ => "user".to_string(),
    }
}

/// `sha512("<identificador>|<usuário>|ram-device-v1")`: a senha-hash do
/// embrulho `device` do `.key`.
pub fn device_hash_for_identifier(machine: &str) -> Vec<u8> {
    let user = device_user_name();
    hash_password(&format!("{machine}|{user}|ram-device-v1"))
}

/// O nome do computador, aparado (vazio = ausente).
fn computer_name() -> Option<String> {
    #[cfg(target_os = "windows")]
    let raw = std::env::var("COMPUTERNAME");
    #[cfg(not(target_os = "windows"))]
    let raw = std::env::var("HOSTNAME");
    raw.ok()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
}

/// O `MachineGuid` do Windows (só `REG_SZ`, não vazio, aparado). Tenta a visão
/// padrão do registro e depois a de 64 bits.
#[cfg(target_os = "windows")]
fn machine_guid() -> Option<String> {
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6464KEY,
    };
    let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let subkey = wide("SOFTWARE\\Microsoft\\Cryptography");
    let value = wide("MachineGuid");

    for flags in [RRF_RT_REG_SZ, RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY] {
        let mut buffer = [0u16; 128];
        let mut size = std::mem::size_of_val(&buffer) as u32;
        // SAFETY: buffer e tamanho são válidos e o sistema escreve no máximo
        // `size` bytes; nomes terminados em zero.
        let status = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                subkey.as_ptr(),
                value.as_ptr(),
                flags,
                std::ptr::null_mut(),
                buffer.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != 0 {
            continue;
        }
        let units = (size as usize / 2).min(buffer.len());
        let text = String::from_utf16_lossy(&buffer[..units]);
        let text = text.trim_end_matches('\0').trim().to_string();
        if !text.is_empty() {
            return Some(text);
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn machine_guid() -> Option<String> {
    None
}

/// Hashes do aparelho que podem ter embrulhado um `.key`, do preferido ao de
/// último recurso: nome do computador, `MachineGuid` e a constante
/// `ram-device`. Calculados uma vez por processo.
///
/// O `MachineGuid` não vem primeiro de propósito: o isolamento pré-launch o
/// troca, e o primeiro é o que grava.
pub fn device_hash_candidates() -> &'static [Vec<u8>] {
    static CANDIDATES: OnceLock<Vec<Vec<u8>>> = OnceLock::new();
    CANDIDATES.get_or_init(|| {
        let identifiers = [computer_name(), machine_guid(), Some("ram-device".to_string())];
        // mesma ordem dos identificadores, sem repetir hash
        let mut unique = Vec::<Vec<u8>>::with_capacity(identifiers.len());
        for hash in identifiers.into_iter().flatten().map(|id| device_hash_for_identifier(&id)) {
            if unique.iter().all(|seen| *seen != hash) {
                unique.push(hash);
            }
        }
        unique
    })
}

/// O hash com que se **grava** o embrulho `device`.
pub fn primary_device_hash() -> Vec<u8> {
    device_hash_candidates()[0].clone()
}

/// Decisões da reescrita do B01 em `crypto.rs`.
#[cfg(test)]
mod b01_decision_tests {
    /// D5: o DPAPI nunca pode abrir janela, também ao ler o arquivo do v3 (antes
    /// a leitura do v3 passava as flags 0).
    #[test]
    fn d5_every_dpapi_call_forbids_a_prompt() {
        let src = include_str!("crypto.rs").replace("\r\n", "\n");
        let production = src.split("\n#[cfg(test)]\nmod ").next().unwrap();
        for call in ["CryptProtectData(", "CryptUnprotectData("] {
            let at = production.rfind(call).unwrap_or_else(|| panic!("{call}"));
            let end = production[at..].find("&mut output").map(|e| at + e).expect("call arguments");
            assert!(production[at..end].contains("CRYPTPROTECT_UI_FORBIDDEN"), "{call}");
        }
        assert!(production.contains("dpapi_unprotect(data, LEGACY_V3_DPAPI_ENTROPY)"));
    }
}

#[cfg(test)]
mod crypto_tests {
    use super::*;

    fn init_crypto() {
        assert!(init(), "crypto init");
    }

    fn hex_decode(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn decrypts_a_libsodium_fixture() {
        // Bytes gerados pela implementacao ANTIGA (libsodium/sodiumoxide) em
        // 28/09/2026: senha "senha-de-teste-123" -> {"conta":"exemplo"}. Se
        // este teste falha, a nova implementacao em Rust puro nao le o formato
        // antigo e as contas ja gravadas ficariam trancadas. Nao relaxar.
        let fixture = hex_decode(concat!(
            "526f626c6f78204163636f756e74204d616e6167657220637265617465",
            "642062792069633377306c6632322040206769746875622e636f6d202e",
            "2e2e2e2e2e2e3318a1cea96e639b8aba7f5097146d81b000561f5399cc5",
            "1a6a5f4454002a0b2a24e0c214eae6f03c1e11e381770ac2f23c272e9c79",
            "41fdcae4c9c43b0bd1e1ea56bb6a0993582b64fee13"
        ));
        let hash = hash_password("senha-de-teste-123");
        let plain = decrypt(&fixture, &hash).expect("fixture must decrypt");
        assert_eq!(plain, b"{\"conta\":\"exemplo\"}");
    }

    // ---- hash_password -------------------------------------------------------

    #[test]
    fn hash_password_is_deterministic_and_is_a_sha512_digest() {
        init_crypto();
        let a = hash_password("hunter2");
        let b = hash_password("hunter2");
        assert_eq!(a, b);
        assert_eq!(a.len(), 64, "sha512 digests are 64 bytes");
    }

    #[test]
    fn hash_password_separates_different_passwords_and_does_not_trim() {
        init_crypto();
        assert_ne!(hash_password("hunter2"), hash_password("hunter3"));
        // The store trims before hashing; the primitive itself must not.
        assert_ne!(hash_password(" hunter2 "), hash_password("hunter2"));
        // The empty password still hashes (the length rule lives in the store).
        assert_eq!(hash_password("").len(), 64);
    }

    #[test]
    fn hash_password_handles_non_ascii_passwords() {
        init_crypto();
        let a = hash_password("senha-cao-\u{1F512}");
        assert_eq!(a.len(), 64);
        assert_eq!(a, hash_password("senha-cao-\u{1F512}"));
        assert_ne!(a, hash_password("senha-cao-"));
    }

    // ---- is_encrypted --------------------------------------------------------

    #[test]
    fn is_encrypted_detects_both_headers_and_rejects_everything_else() {
        assert!(is_encrypted(RAM_HEADER));
        assert!(is_encrypted(TRANSITION_RAM_HEADER));

        let mut with_payload = RAM_HEADER.to_vec();
        with_payload.extend_from_slice(&[0u8; 64]);
        assert!(is_encrypted(&with_payload));

        let mut transition_with_payload = TRANSITION_RAM_HEADER.to_vec();
        transition_with_payload.extend_from_slice(&[0u8; 64]);
        assert!(is_encrypted(&transition_with_payload));

        // Plain JSON, empty and short buffers are never "encrypted".
        assert!(!is_encrypted(b""));
        assert!(!is_encrypted(b"["));
        assert!(!is_encrypted(b"[]"));
        assert!(!is_encrypted(br#"[{"UserID":1}]"#));
        assert!(!is_encrypted(&[0u8; 8]));

        // A truncated header must not be mistaken for a full one.
        assert!(!is_encrypted(&RAM_HEADER[..RAM_HEADER.len() - 1]));
        assert!(!is_encrypted(
            &TRANSITION_RAM_HEADER[..TRANSITION_RAM_HEADER.len() - 1]
        ));

        // Leading whitespace/garbage before the header defeats detection.
        let mut prefixed = vec![b' '];
        prefixed.extend_from_slice(RAM_HEADER);
        assert!(!is_encrypted(&prefixed));
    }

    #[test]
    fn the_transition_header_is_not_a_prefix_of_the_current_one() {
        // decrypt() picks the header by prefix match; if one were a prefix of
        // the other the offsets would silently be wrong.
        assert!(!TRANSITION_RAM_HEADER.starts_with(RAM_HEADER));
        assert!(!RAM_HEADER.starts_with(TRANSITION_RAM_HEADER));
        assert_eq!(RAM_HEADER.len(), 64);
        assert_eq!(TRANSITION_RAM_HEADER.len(), 89);
    }

    // ---- derive_key ----------------------------------------------------------

    #[test]
    fn derive_key_rejects_salts_that_are_not_16_bytes() {
        init_crypto();
        let hash = hash_password("some-password");
        for bad_len in [0usize, 1, 15, 17, 32] {
            let salt = vec![7u8; bad_len];
            let err = derive_key(&hash, &salt).expect_err("short/long salt must fail");
            assert!(
                matches!(err, CryptoError::InvalidData),
                "unexpected error for salt len {}: {:?}",
                bad_len,
                err
            );
        }
    }

    #[test]
    fn derive_key_is_deterministic_per_salt_and_changes_with_the_salt() {
        init_crypto();
        let hash = hash_password("derive-key-password");
        let salt_a = [1u8; 16];
        let salt_b = [2u8; 16];

        let key_a1 = derive_key(&hash, &salt_a).expect("derive a1");
        let key_a2 = derive_key(&hash, &salt_a).expect("derive a2");
        let key_b = derive_key(&hash, &salt_b).expect("derive b");

        assert_eq!(key_a1.as_ref(), key_a2.as_ref(), "same salt => same key");
        assert_ne!(key_a1.as_ref(), key_b.as_ref(), "salt must change the key");
        assert_eq!(key_a1.len(), 32);
    }

    // ---- encrypt / decrypt ---------------------------------------------------

    #[test]
    fn encrypt_refuses_empty_content() {
        init_crypto();
        let err = encrypt("", &hash_password("pw")).expect_err("empty content must fail");
        assert!(matches!(err, CryptoError::InvalidData));
    }

    #[test]
    fn encrypt_output_has_the_header_salt_and_nonce_layout_and_is_randomized() {
        init_crypto();
        let hash = hash_password("layout-password");
        let payload = r#"[{"UserID":1}]"#;

        let a = encrypt(payload, &hash).expect("encrypt a");
        let b = encrypt(payload, &hash).expect("encrypt b");

        assert!(a.starts_with(RAM_HEADER));
        assert!(is_encrypted(&a));
        // header + salt(16) + nonce(24) + MAC(16) + payload
        assert_eq!(a.len(), RAM_HEADER.len() + 16 + 24 + 16 + payload.len());
        // Fresh salt and nonce per call, so the same plaintext never repeats.
        assert_ne!(a, b, "encryption must not be deterministic");
        assert_ne!(
            a[RAM_HEADER.len()..RAM_HEADER.len() + 16],
            b[RAM_HEADER.len()..RAM_HEADER.len() + 16],
            "salt must be random per call"
        );
        // The plaintext must not be recoverable from the blob.
        assert!(
            !a.windows(payload.len()).any(|w| w == payload.as_bytes()),
            "plaintext leaked into the ciphertext"
        );
    }

    #[test]
    fn decrypt_rejects_data_without_a_known_header() {
        init_crypto();
        let hash = hash_password("pw");
        let samples: [&[u8]; 4] = [b"", b"[]", br#"[{"UserID":1}]"#, &[0u8; 200]];
        for data in samples {
            let err = decrypt(data, &hash).expect_err("must not decrypt headerless data");
            assert!(matches!(err, CryptoError::MissingHeader), "{:?}", err);
        }
    }

    #[test]
    fn decrypt_rejects_blobs_that_are_too_short_for_salt_nonce_and_mac() {
        init_crypto();
        let hash = hash_password("pw");
        let min_len = RAM_HEADER.len() + 16 + 24 + 16;

        for extra in [0usize, 1, 16, 39, 55] {
            let mut data = RAM_HEADER.to_vec();
            data.extend(std::iter::repeat(0u8).take(extra));
            assert!(data.len() < min_len);
            let err = decrypt(&data, &hash).expect_err("truncated blob must fail");
            assert!(matches!(err, CryptoError::InvalidData), "{:?}", err);
        }

        // The same rule applies to the transition header, with its own offset.
        let mut transition = TRANSITION_RAM_HEADER.to_vec();
        transition.extend(std::iter::repeat(0u8).take(55));
        let err = decrypt(&transition, &hash).expect_err("truncated transition blob must fail");
        assert!(matches!(err, CryptoError::InvalidData), "{:?}", err);
    }

    #[test]
    fn encrypt_decrypt_round_trips_and_rejects_wrong_passwords_and_tampering() {
        init_crypto();
        let payload = r#"[{"UserID":42,"Username":"Round Trip","SecurityToken":"_|WARNING"}]"#;
        let hash = hash_password("correct horse battery staple");
        let encrypted = encrypt(payload, &hash).expect("encrypt");

        // 1. Correct password round trips byte for byte.
        let decrypted = decrypt(&encrypted, &hash).expect("decrypt");
        assert_eq!(String::from_utf8(decrypted).unwrap(), payload);

        // 2. A wrong password fails and never returns plaintext.
        let wrong = hash_password("correct horse battery stapl");
        let err = decrypt(&encrypted, &wrong).expect_err("wrong password must fail");
        assert!(matches!(err, CryptoError::DecryptionFailed), "{:?}", err);

        // 3. A flipped ciphertext byte is rejected by the MAC.
        let mut tampered = encrypted.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xFF;
        let err = decrypt(&tampered, &hash).expect_err("tampered ciphertext must fail");
        assert!(matches!(err, CryptoError::DecryptionFailed), "{:?}", err);

        // 4. A flipped nonce byte is rejected too.
        let mut bad_nonce = encrypted.clone();
        bad_nonce[RAM_HEADER.len() + 16] ^= 0x01;
        let err = decrypt(&bad_nonce, &hash).expect_err("tampered nonce must fail");
        assert!(matches!(err, CryptoError::DecryptionFailed), "{:?}", err);

        // 5. The legacy "transition" header is still accepted for reading.
        let mut transition = TRANSITION_RAM_HEADER.to_vec();
        transition.extend_from_slice(&encrypted[RAM_HEADER.len()..]);
        assert!(is_encrypted(&transition));
        let decrypted = decrypt(&transition, &hash).expect("transition header decrypt");
        assert_eq!(String::from_utf8(decrypted).unwrap(), payload);
    }

    // ---- legacy DPAPI --------------------------------------------------------

    #[test]
    fn try_decrypt_legacy_dpapi_returns_none_for_garbage_instead_of_panicking() {
        init_crypto();
        assert!(try_decrypt_legacy_dpapi(&[]).is_none());
        assert!(try_decrypt_legacy_dpapi(b"[]").is_none());
        assert!(try_decrypt_legacy_dpapi(b"not a DPAPI blob at all").is_none());
        assert!(try_decrypt_legacy_dpapi(&[0xFFu8; 1024]).is_none());
        assert!(try_decrypt_legacy_dpapi(RAM_HEADER).is_none());

        let mut blob = RAM_HEADER.to_vec();
        blob.extend_from_slice(&[0u8; 128]);
        assert!(try_decrypt_legacy_dpapi(&blob).is_none());
    }

    // ---- error type ----------------------------------------------------------

    #[test]
    fn crypto_error_renders_a_distinct_message_for_each_variant() {
        let messages: Vec<String> = [
            CryptoError::MissingHeader,
            CryptoError::InvalidData,
            CryptoError::DecryptionFailed,
            CryptoError::InvalidPassword,
        ]
        .iter()
        .map(|e| e.to_string())
        .collect();

        assert_eq!(messages[0], "Missing RAM header");
        assert_eq!(messages[1], "Invalid encrypted data");
        assert_eq!(messages[2], "Decryption failed");
        assert_eq!(messages[3], "Invalid password");

        let mut unique = messages.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), messages.len(), "messages must be distinct");

        // It must be usable as a std::error::Error (the `?` paths rely on it).
        let boxed: Box<dyn std::error::Error> = Box::new(CryptoError::InvalidData);
        assert_eq!(boxed.to_string(), "Invalid encrypted data");
        assert!(format!("{:?}", CryptoError::MissingHeader).contains("MissingHeader"));
    }

    #[test]
    fn init_is_idempotent() {
        assert!(init());
        assert!(init());
    }
}

// Contrato do lote B01 (docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md).
#[cfg(test)]
#[path = "__contract__/b01_crypto_contract_tests.rs"]
mod b01_crypto_contract_tests;

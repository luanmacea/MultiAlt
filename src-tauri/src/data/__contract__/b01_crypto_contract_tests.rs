//! B01 contract: the account-file cipher (`data/crypto.rs`). File header,
//! password hash, key derivation, secretbox layout, the per-user DPAPI wrapper,
//! the legacy DPAPI entropy and the device hash. Every fixture was written by
//! the code from before the GPL rewrite: the new code has to open it as is.
//! See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md, sections 2
//! and 3. Declared at the end of `data/crypto.rs`, so `super` is
//! `crate::data::crypto`. Nothing here reads the real data folder.

#![allow(dead_code)]

use super::*;

include!("b01_fixtures.rs");

const CURRENT_HEADER: &[u8] = b"Roblox Account Manager created by ic3w0lf22 @ github.com .......";
// cabeçalho da fase de transição do formato antigo (mesmos bytes, montado em duas partes)
const TRANSITION_HEADER: &[u8] =
    concat!("Roblox Account Manager created by ic3w0lf2", " and continued by niccdevs @ github.com .......").as_bytes();

// ---- header ---------------------------------------------------------------

#[test]
fn the_file_header_is_the_exact_text_every_vault_starts_with() {
    assert_eq!(RAM_HEADER, CURRENT_HEADER);
    assert_eq!(RAM_HEADER.len(), 64);
    let fixture = b01_unhex(B01_VAULT_PASSWORD_HEX);
    assert!(fixture.starts_with(CURRENT_HEADER));
}

#[test]
fn both_headers_mark_a_file_as_encrypted_and_nothing_else_does() {
    assert!(is_encrypted(CURRENT_HEADER));
    assert!(is_encrypted(TRANSITION_HEADER));
    assert!(is_encrypted(&b01_unhex(B01_TRANSITION_HEX)));
    assert!(!is_encrypted(b"[]"));
    assert!(!is_encrypted(B01_PLAIN_V4.as_bytes()));
    assert!(!is_encrypted(b""));
    assert!(!is_encrypted(&CURRENT_HEADER[..63]));
}

// ---- password hash and key derivation -------------------------------------

#[test]
fn the_password_hash_is_plain_sha512_of_the_utf8_bytes_without_trimming() {
    // FIPS 180-2 test vector.
    assert_eq!(
        b01_hex(&hash_password("abc")),
        "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
    );
    assert_eq!(hash_password("senha ç"), b01_sha512("senha ç"));
    assert_ne!(hash_password(" abc "), hash_password("abc"), "trimming is the caller's job");
}

#[test]
fn key_derivation_is_argon2i_v13_t6_m128mib_p1_with_a_32_byte_output() {
    let key = derive_key(&hash_password("b01-contract"), &[0x5a; 16]).expect("derive");
    assert_eq!(b01_hex(&key), B01_DERIVED_KEY_HEX);
}

#[test]
fn key_derivation_refuses_a_salt_that_is_not_16_bytes() {
    let hash = hash_password("x");
    assert!(matches!(derive_key(&hash, &[0u8; 15]), Err(CryptoError::InvalidData)));
    assert!(matches!(derive_key(&hash, &[0u8; 17]), Err(CryptoError::InvalidData)));
}

// ---- secretbox --------------------------------------------------------------

#[test]
fn seal_is_xsalsa20_poly1305_with_the_16_byte_tag_in_front() {
    let sealed = seal(b"b01 contract plaintext", &[0x24; 24], &[0x07; 32]);
    assert_eq!(b01_hex(&sealed), B01_SEALED_HEX);
    assert_eq!(sealed.len(), 16 + b"b01 contract plaintext".len());
    let opened = open(&b01_unhex(B01_SEALED_HEX), &[0x24; 24], &[0x07; 32]).expect("open");
    assert_eq!(opened, b"b01 contract plaintext");
}

#[test]
fn open_refuses_a_tampered_box_or_the_wrong_key() {
    let mut sealed = b01_unhex(B01_SEALED_HEX);
    sealed[20] ^= 1;
    assert!(matches!(open(&sealed, &[0x24; 24], &[0x07; 32]), Err(CryptoError::DecryptionFailed)));
    let sealed = b01_unhex(B01_SEALED_HEX);
    assert!(matches!(open(&sealed, &[0x24; 24], &[0x08; 32]), Err(CryptoError::DecryptionFailed)));
}

// ---- whole files ------------------------------------------------------------

#[test]
fn a_password_vault_written_before_the_rewrite_opens_with_its_password() {
    let file = b01_unhex(B01_VAULT_PASSWORD_HEX);
    let plain = decrypt(&file, &hash_password(B01_VAULT_PASSWORD)).expect("fixture must open");
    assert_eq!(plain, B01_PLAIN_V4.as_bytes());
}

#[test]
fn a_wrong_password_is_a_decryption_failure() {
    let file = b01_unhex(B01_VAULT_PASSWORD_HEX);
    let err = decrypt(&file, &hash_password("Contract Pass 02")).unwrap_err();
    assert!(matches!(err, CryptoError::DecryptionFailed));
    assert_eq!(err.to_string(), "Decryption failed");
}

#[test]
fn a_device_key_vault_written_before_the_rewrite_opens_with_the_master_hash() {
    let file = b01_unhex(B01_VAULT_DEVICE_HEX);
    let hash = crate::data::vault_key::master_password_hash(&b01_fixture_master());
    assert_eq!(decrypt(&file, &hash).expect("fixture must open"), B01_PLAIN_V4.as_bytes());
}

#[test]
fn a_file_with_the_transition_header_still_opens() {
    let file = b01_unhex(B01_TRANSITION_HEX);
    assert!(file.starts_with(TRANSITION_HEADER));
    assert_eq!(decrypt(&file, &hash_password(B01_TRANSITION_PASSWORD)).expect("open"), b"[]");
}

#[test]
fn the_file_the_libsodium_build_wrote_still_opens() {
    let file = b01_unhex(B01_LIBSODIUM_HEX);
    let plain = decrypt(&file, &hash_password("senha-de-teste-123")).expect("libsodium fixture");
    assert_eq!(plain, b"{\"conta\":\"exemplo\"}");
}

#[test]
fn encrypt_writes_the_current_header_a_fresh_salt_and_nonce_and_the_box() {
    let hash = hash_password("layout");
    let a = encrypt(B01_PLAIN_V4, &hash).expect("encrypt");
    let b = encrypt(B01_PLAIN_V4, &hash).expect("encrypt");
    for out in [&a, &b] {
        assert!(out.starts_with(CURRENT_HEADER), "never the transition header");
        assert_eq!(out.len(), 64 + 16 + 24 + B01_PLAIN_V4.len() + 16);
    }
    assert_ne!(a[64..80], b[64..80], "salt is random per call");
    assert_ne!(a[80..104], b[80..104], "nonce is random per call");
    assert_eq!(decrypt(&a, &hash).expect("round trip"), B01_PLAIN_V4.as_bytes());
}

#[test]
fn encrypt_refuses_empty_content() {
    assert!(matches!(encrypt("", &hash_password("x")), Err(CryptoError::InvalidData)));
}

#[test]
fn decrypt_names_a_missing_header_and_a_truncated_file() {
    let err = decrypt(b"[{\"UserID\":1}]", &hash_password("x")).unwrap_err();
    assert!(matches!(err, CryptoError::MissingHeader));
    assert_eq!(err.to_string(), "Missing RAM header");
    // Header + salt + nonce + 15 bytes: one byte short of the tag.
    let mut short = CURRENT_HEADER.to_vec();
    short.extend_from_slice(&[0u8; 16 + 24 + 15]);
    let err = decrypt(&short, &hash_password("x")).unwrap_err();
    assert!(matches!(err, CryptoError::InvalidData));
    assert_eq!(err.to_string(), "Invalid encrypted data");
    assert_eq!(CryptoError::InvalidPassword.to_string(), "Invalid password");
}

// ---- random material ---------------------------------------------------------

#[test]
fn salts_nonces_and_random_bytes_have_the_right_sizes_and_differ() {
    assert_eq!(gen_salt().len(), 16);
    assert_eq!(gen_nonce().len(), 24);
    assert_ne!(gen_salt(), gen_salt());
    assert_ne!(gen_nonce(), gen_nonce());
    assert_eq!(random_bytes(32).len(), 32);
    assert_ne!(random_bytes(32), random_bytes(32));
    assert!(init());
}

// ---- device hash ---------------------------------------------------------------

fn expected_device_user() -> String {
    // a variável do nome de usuário muda com o sistema
    let var = if cfg!(target_os = "windows") { "USERNAME" } else { "USER" };
    match std::env::var(var) {
        Ok(name) if !name.trim().is_empty() => name.trim().to_owned(),
        _ => String::from("user"),
    }
}

#[test]
fn the_device_hash_is_sha512_of_identifier_user_and_the_version_tag() {
    let user = expected_device_user();
    assert_eq!(
        device_hash_for_identifier("PC-B01"),
        b01_sha512(&format!("PC-B01|{user}|ram-device-v1"))
    );
}

#[test]
fn the_computer_name_comes_first_and_the_constant_last() {
    let candidates = device_hash_candidates();
    assert!(!candidates.is_empty());
    assert_eq!(primary_device_hash(), candidates[0]);
    assert_eq!(candidates.last().unwrap(), &device_hash_for_identifier("ram-device"));
    for (i, a) in candidates.iter().enumerate() {
        assert!(!candidates[i + 1..].contains(a), "no repeated candidate");
    }
    #[cfg(target_os = "windows")]
    if let Some(name) = std::env::var("COMPUTERNAME").ok().filter(|n| !n.trim().is_empty()) {
        assert_eq!(candidates[0], device_hash_for_identifier(name.trim()));
    }
}

// ---- DPAPI ---------------------------------------------------------------------

#[cfg(target_os = "windows")]
#[test]
fn dpapi_round_trips_for_this_windows_user_and_the_entropy_separates_uses() {
    let blob = dpapi_protect(b"b01-secret", b"entropy-a").expect("protect");
    assert!(!blob.windows(10).any(|w| w == b"b01-secret"));
    assert_eq!(dpapi_unprotect(&blob, b"entropy-a").as_deref(), Some(&b"b01-secret"[..]));
    assert_eq!(dpapi_unprotect(&blob, b"entropy-b"), None);
    assert_eq!(dpapi_unprotect(b"garbage", b"entropy-a"), None);
}

#[cfg(not(target_os = "windows"))]
#[test]
fn without_windows_there_is_no_dpapi() {
    assert_eq!(dpapi_protect(b"x", b"y"), None);
    assert_eq!(dpapi_unprotect(b"x", b"y"), None);
    assert_eq!(try_decrypt_legacy_dpapi(b"x"), None);
}

/// The v3 app (C#) wrapped AccountData.json with DPAPI and this entropy. The
/// bytes are a data format: changing one makes those files unreadable.
#[cfg(target_os = "windows")]
#[test]
fn the_legacy_dpapi_file_opens_with_the_original_entropy() {
    let entropy = b"ROBLOX ACCOUNT MANAGER | :) | BROUGHT TO YOU BUY ic3w0lf";
    assert_eq!(entropy.len(), 56);
    let blob = dpapi_protect(B01_PLAIN_V4.as_bytes(), entropy).expect("protect");
    assert_eq!(try_decrypt_legacy_dpapi(&blob).as_deref(), Some(B01_PLAIN_V4.as_bytes()));
    let other = dpapi_protect(B01_PLAIN_V4.as_bytes(), b"other entropy").expect("protect");
    assert_eq!(try_decrypt_legacy_dpapi(&other), None);
    assert_eq!(try_decrypt_legacy_dpapi(b"not a dpapi blob"), None);
}

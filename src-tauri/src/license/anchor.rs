//! Segunda âncora do "maior horário visto" da licença, fora do `license.dat`
//! (auditoria de 19/11/2026, L-01).
//!
//! O `last_seen` morava só dentro do `license.dat`: bastava guardar uma cópia
//! do arquivo e pô-la de volta para o app esquecer que o tempo passou. A âncora
//! guarda o mesmo número no registro do usuário (`HKCU`), e ao abrir vale o
//! maior dos dois. É uma camada, não um cofre: quem apaga as duas coisas
//! juntas passa por ela (aí quem segura é o piso de `trusted_time.rs`).
//!
//! Âncora que falta ou não abre vale `0`: quem ativou numa build de antes, ou
//! num PC sem registro, continua entrando.

#[cfg(test)]
use std::path::PathBuf;

/// Onde a âncora mora.
#[derive(Debug, Clone)]
pub enum Anchor {
    /// `HKCU\<chave>` no Windows, protegida com o DPAPI do usuário.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Registry(&'static str),
    /// Nos testes: um arquivo ao lado do `license.dat` de mentira, para um
    /// teste não enxergar a âncora do outro (nem a do app instalado no PC).
    #[cfg(test)]
    File(PathBuf),
    /// Sem âncora (macOS/Linux: não há registro).
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    None,
}

/// A chave do app de verdade.
pub const REGISTRY_KEY: &str = r"Software\MultiAlt\License";
#[cfg(target_os = "windows")]
const REGISTRY_VALUE: &str = "Seen";
#[cfg(target_os = "windows")]
const ENTROPY: &[u8] = b"multialt-license-anchor-v1";

impl Anchor {
    /// A âncora do app instalado neste sistema.
    pub fn system() -> Self {
        #[cfg(target_os = "windows")]
        {
            Anchor::Registry(REGISTRY_KEY)
        }
        #[cfg(not(target_os = "windows"))]
        {
            Anchor::None
        }
    }

    /// O horário guardado; `0` quando não há ou não dá para ler.
    pub fn load(&self) -> i64 {
        match self {
            #[cfg(target_os = "windows")]
            Anchor::Registry(key) => registry::read(key).unwrap_or(0),
            #[cfg(not(target_os = "windows"))]
            Anchor::Registry(_) => 0,
            #[cfg(test)]
            Anchor::File(path) => std::fs::read_to_string(path).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0),
            Anchor::None => 0,
        }
    }

    /// Grava o horário. Falha não é erro de ninguém: a âncora é uma camada a mais.
    pub fn save(&self, unix: i64) {
        match self {
            #[cfg(target_os = "windows")]
            Anchor::Registry(key) => registry::write(key, unix),
            #[cfg(not(target_os = "windows"))]
            Anchor::Registry(_) => {}
            #[cfg(test)]
            Anchor::File(path) => {
                if let Some(parent) = path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let _ = std::fs::write(path, unix.to_string());
            }
            Anchor::None => {}
        }
    }
}

#[cfg(target_os = "windows")]
mod registry {
    use super::{ENTROPY, REGISTRY_VALUE};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_BINARY,
        REG_OPTION_NON_VOLATILE, RRF_RT_REG_BINARY,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn read(key: &str) -> Option<i64> {
        let key = wide(key);
        let value = wide(REGISTRY_VALUE);
        // Um i64 selado pelo DPAPI tem umas centenas de bytes; 4 KB sobra.
        let mut buf = vec![0u8; 4096];
        let mut len = buf.len() as u32;
        // SAFETY: nomes terminados em zero; `len` diz o tamanho de `buf` e volta com o que foi escrito.
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_BINARY,
                std::ptr::null_mut(),
                buf.as_mut_ptr() as *mut core::ffi::c_void,
                &mut len,
            )
        };
        if status != 0 {
            return None;
        }
        buf.truncate(len as usize);
        let plain = crate::data::crypto::dpapi_unprotect(&buf, ENTROPY)?;
        Some(i64::from_le_bytes(plain.as_slice().try_into().ok()?))
    }

    pub fn write(key: &str, unix: i64) {
        let Some(sealed) = crate::data::crypto::dpapi_protect(&unix.to_le_bytes(), ENTROPY) else {
            return;
        };
        let key = wide(key);
        let value = wide(REGISTRY_VALUE);
        let mut hkey: HKEY = std::ptr::null_mut();
        // SAFETY: nomes terminados em zero; a chave aberta é fechada no fim.
        unsafe {
            let created = RegCreateKeyExW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                std::ptr::null(),
                &mut hkey,
                std::ptr::null_mut(),
            );
            if created != 0 {
                return;
            }
            RegSetValueExW(hkey, value.as_ptr(), 0, REG_BINARY, sealed.as_ptr(), sealed.len() as u32);
            RegCloseKey(hkey);
        }
    }

    /// Nos testes: apaga a chave de mentira.
    #[cfg(test)]
    pub fn delete(key: &str) {
        use windows_sys::Win32::System::Registry::RegDeleteKeyW;
        let key = wide(key);
        // SAFETY: nome terminado em zero.
        unsafe {
            RegDeleteKeyW(HKEY_CURRENT_USER, key.as_ptr());
        }
    }
}

#[cfg(test)]
mod license_anchor_tests {
    use super::*;

    #[test]
    fn a_missing_anchor_reads_as_zero() {
        let dir = std::env::temp_dir().join(format!("multialt-anchor-missing-{}", std::process::id()));
        assert_eq!(Anchor::File(dir.join("nope")).load(), 0);
        assert_eq!(Anchor::None.load(), 0);
        Anchor::None.save(42);
        assert_eq!(Anchor::None.load(), 0);
    }

    #[test]
    fn the_test_anchor_reads_back_what_was_saved() {
        let dir = std::env::temp_dir().join(format!("multialt-anchor-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let anchor = Anchor::File(dir.join("anchor"));
        anchor.save(1_800_000_000);
        assert_eq!(anchor.load(), 1_800_000_000);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A âncora de verdade: outra chave do registro (a do app instalado neste
    /// PC não é tocada), gravada selada e lida de volta.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_registry_anchor_survives_outside_the_license_file() {
        let key: &'static str = Box::leak(format!(r"Software\MultiAlt\License-test-{}", std::process::id()).into_boxed_str());
        let anchor = Anchor::Registry(key);
        registry::delete(key);
        assert_eq!(anchor.load(), 0, "no anchor yet");
        anchor.save(1_800_000_123);
        assert_eq!(anchor.load(), 1_800_000_123);
        anchor.save(1_800_000_456);
        assert_eq!(anchor.load(), 1_800_000_456);
        registry::delete(key);
        assert_eq!(anchor.load(), 0);
    }

    #[test]
    fn the_installed_app_uses_its_own_registry_key() {
        assert_eq!(REGISTRY_KEY, r"Software\MultiAlt\License");
        #[cfg(target_os = "windows")]
        assert!(matches!(Anchor::system(), Anchor::Registry(REGISTRY_KEY)));
    }
}

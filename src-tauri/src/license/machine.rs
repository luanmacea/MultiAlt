//! O id do PC para a licença PRO.
//!
//! **Nunca** usa o `MachineGuid` nem o MAC: o isolamento do próprio app troca
//! os dois (`commands/isolation.rs`), e a licença cairia a cada launch
//! isolado. Usa o UUID do SMBIOS (gravado pelo fabricante na placa-mãe) e o
//! serial do volume do sistema; formatar o PC muda o serial e pede reativação,
//! o que é aceito. O id é um hash com prefixo próprio: o servidor nunca vê o
//! UUID nem o serial.

use sha2::{Digest, Sha256};

const MACHINE_DOMAIN: &str = "multialt-machine-v1";

/// UUID do SMBIOS que os fabricantes deixam "sem preencher".
fn is_placeholder_uuid(uuid: &[u8; 16]) -> bool {
    uuid.iter().all(|b| *b == 0x00) || uuid.iter().all(|b| *b == 0xFF)
}

/// Acha o UUID da estrutura tipo 1 (System Information) no retorno de
/// `GetSystemFirmwareTable('RSMB')`: 8 bytes de cabeçalho (`RawSMBIOSData`),
/// depois as estruturas SMBIOS — tipo, tamanho da parte formatada, handle, a
/// parte formatada e as strings, terminadas por dois zeros.
pub fn smbios_system_uuid(raw: &[u8]) -> Option<[u8; 16]> {
    if raw.len() < 8 {
        return None;
    }
    let declared = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]) as usize;
    let table = &raw[8..raw.len().min(8 + declared)];
    let mut pos = 0usize;
    while pos + 4 <= table.len() {
        let kind = table[pos];
        let len = table[pos + 1] as usize;
        if len < 4 || pos + len > table.len() {
            return None;
        }
        if kind == 1 && len >= 0x19 {
            let mut uuid = [0u8; 16];
            uuid.copy_from_slice(&table[pos + 8..pos + 24]);
            return (!is_placeholder_uuid(&uuid)).then_some(uuid);
        }
        if kind == 127 {
            return None; // fim da tabela
        }
        // Pula a parte formatada e as strings (até o duplo zero).
        let mut next = pos + len;
        while next + 1 < table.len() && !(table[next] == 0 && table[next + 1] == 0) {
            next += 1;
        }
        pos = next + 2;
    }
    None
}

/// Junta os sinais num id. Sem nenhum sinal, `None` (quem chama decide o
/// que fazer — hoje, usar um id aleatório guardado pelo `store`).
pub fn machine_id_from(uuid: Option<[u8; 16]>, volume_serial: Option<u32>) -> Option<String> {
    if uuid.is_none() && volume_serial.is_none() {
        return None;
    }
    let mut h = Sha256::new();
    h.update(MACHINE_DOMAIN.as_bytes());
    h.update(b"|uuid:");
    if let Some(u) = uuid {
        h.update(u);
    }
    h.update(b"|vol:");
    if let Some(s) = volume_serial {
        h.update(s.to_le_bytes());
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(target_os = "windows")]
fn read_smbios_uuid() -> Option<[u8; 16]> {
    use windows_sys::Win32::System::SystemInformation::GetSystemFirmwareTable;
    const RSMB: u32 = u32::from_be_bytes(*b"RSMB");
    unsafe {
        let size = GetSystemFirmwareTable(RSMB, 0, std::ptr::null_mut(), 0);
        if size == 0 || size > 1 << 20 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let got = GetSystemFirmwareTable(RSMB, 0, buf.as_mut_ptr().cast(), size);
        if got == 0 || got > size {
            return None;
        }
        buf.truncate(got as usize);
        smbios_system_uuid(&buf)
    }
}

#[cfg(target_os = "windows")]
fn read_system_volume_serial() -> Option<u32> {
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW;
    use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
    unsafe {
        let mut dir = [0u16; 260];
        let n = GetSystemWindowsDirectoryW(dir.as_mut_ptr(), dir.len() as u32) as usize;
        if n < 3 || n >= dir.len() {
            return None;
        }
        // "C:\" + terminador.
        let root = [dir[0], dir[1], dir[2], 0];
        let mut serial = 0u32;
        let ok = GetVolumeInformationW(
            root.as_ptr(),
            std::ptr::null_mut(),
            0,
            &mut serial,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        );
        (ok != 0 && serial != 0).then_some(serial)
    }
}

/// O id deste PC pelos sinais de hardware, ou `None` sem nenhum.
pub fn hardware_machine_id() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        machine_id_from(read_smbios_uuid(), read_system_volume_serial())
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

#[cfg(test)]
mod license_machine_tests {
    use super::*;

    /// Monta um retorno de `GetSystemFirmwareTable` com as estruturas dadas.
    fn raw_table(structs: &[Vec<u8>]) -> Vec<u8> {
        let table: Vec<u8> = structs.concat();
        let mut raw = vec![0, 3, 4, 0];
        raw.extend_from_slice(&(table.len() as u32).to_le_bytes());
        raw.extend_from_slice(&table);
        raw
    }

    fn structure(kind: u8, formatted_len: u8, fill: u8, strings: &[&str]) -> Vec<u8> {
        let mut s = vec![kind, formatted_len, 0x01, 0x00];
        s.resize(formatted_len as usize, fill);
        if strings.is_empty() {
            s.extend_from_slice(&[0, 0]);
        } else {
            for st in strings {
                s.extend_from_slice(st.as_bytes());
                s.push(0);
            }
            s.push(0);
        }
        s
    }

    fn system_info(uuid: [u8; 16]) -> Vec<u8> {
        let mut s = structure(1, 0x1B, 0, &["Maker", "Model"]);
        s[8..24].copy_from_slice(&uuid);
        s
    }

    const UUID: [u8; 16] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

    #[test]
    fn finds_the_system_uuid_after_other_structures() {
        let raw = raw_table(&[structure(0, 0x18, 7, &["BIOS vendor", "1.0"]), system_info(UUID), structure(127, 4, 0, &[])]);
        assert_eq!(smbios_system_uuid(&raw), Some(UUID));
    }

    #[test]
    fn placeholder_uuids_do_not_count() {
        for filler in [[0u8; 16], [0xFF; 16]] {
            let raw = raw_table(&[system_info(filler)]);
            assert_eq!(smbios_system_uuid(&raw), None);
        }
    }

    #[test]
    fn truncated_or_broken_tables_are_ignored() {
        assert_eq!(smbios_system_uuid(&[]), None);
        assert_eq!(smbios_system_uuid(&[0, 3, 4, 0, 50, 0, 0, 0, 1, 2]), None);
        // Estrutura com tamanho declarado maior que a tabela.
        assert_eq!(smbios_system_uuid(&raw_table(&[vec![1, 0x40, 0, 0, 1, 2]])), None);
        // Fim da tabela antes do tipo 1.
        assert_eq!(smbios_system_uuid(&raw_table(&[structure(127, 4, 0, &[]), system_info(UUID)])), None);
    }

    #[test]
    fn the_id_is_a_stable_hash_that_hides_the_signals() {
        let a = machine_id_from(Some(UUID), Some(0xDEADBEEF)).unwrap();
        assert_eq!(a, machine_id_from(Some(UUID), Some(0xDEADBEEF)).unwrap());
        assert_eq!(a.len(), 64);
        assert!(!a.contains("deadbeef"));
        assert_ne!(a, machine_id_from(Some(UUID), Some(0xDEADBEEE)).unwrap());
        assert_ne!(a, machine_id_from(None, Some(0xDEADBEEF)).unwrap());
    }

    #[test]
    fn no_signal_means_no_hardware_id() {
        assert_eq!(machine_id_from(None, None), None);
    }

    /// Lê o hardware de verdade: precisa dar o mesmo id duas vezes seguidas.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_real_machine_id_is_stable() {
        let first = hardware_machine_id();
        assert!(first.is_some(), "nenhum sinal de hardware neste PC");
        assert_eq!(first, hardware_machine_id());
    }
}

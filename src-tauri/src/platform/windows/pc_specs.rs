// Easy setup: leitura do PC pelo registro (commands/pc_specs.rs decide o resto).
// Só leitura (`KEY_READ`), com as mesmas chamadas do isolamento — nenhuma API
// nativa nova no binário.

/// Classe de dispositivo "Display adapters".
const DISPLAY_CLASS_KEY: &str = "SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";
const CPU_KEY: &str = "HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0";

/// Uma placa como está no registro: o nome e os dois valores de memória crus
/// (tipo do valor, bytes) — quem interpreta é `registry_memory_bytes`.
pub struct RawDisplayAdapter {
    pub name: String,
    pub qword_memory: Option<(u32, Vec<u8>)>,
    pub dword_memory: Option<(u32, Vec<u8>)>,
}

/// Lê um valor qualquer de uma chave já aberta: `(tipo, bytes)`.
fn pc_specs_query_value(
    hkey: windows_sys::Win32::System::Registry::HKEY,
    value_name: &str,
) -> Option<(u32, Vec<u8>)> {
    let name = encode_wide(value_name);
    let mut value_type = 0u32;
    let mut size = 0u32;
    // SAFETY: chave aberta pelo chamador; primeira chamada só pede o tamanho.
    let first = unsafe {
        RegQueryValueExW(hkey, name.as_ptr(), std::ptr::null_mut(), &mut value_type, std::ptr::null_mut(), &mut size)
    };
    if first != 0 || size == 0 || size > 4096 {
        return None;
    }
    let mut data = vec![0u8; size as usize];
    // SAFETY: `data` tem `size` bytes, o que o registro acabou de pedir.
    let second = unsafe {
        RegQueryValueExW(hkey, name.as_ptr(), std::ptr::null_mut(), &mut value_type, data.as_mut_ptr(), &mut size)
    };
    if second != 0 {
        return None;
    }
    data.truncate(size as usize);
    Some((value_type, data))
}

/// Texto de um valor REG_SZ (UTF-16, com ou sem o NUL do fim).
fn pc_specs_string(value: Option<(u32, Vec<u8>)>) -> Option<String> {
    let (kind, data) = value?;
    if kind != REG_SZ {
        return None;
    }
    let wide: Vec<u16> = data.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    let end = wide.iter().position(|c| *c == 0).unwrap_or(wide.len());
    Some(String::from_utf16_lossy(&wide[..end]))
}

fn pc_specs_open(path: &str) -> Option<windows_sys::Win32::System::Registry::HKEY> {
    use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    let wide = encode_wide(path);
    let mut opened_key = std::ptr::null_mut();
    // SAFETY: caminho terminado em NUL; a chave volta fechada pelo chamador.
    let opened = unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, wide.as_ptr(), 0, KEY_READ, &mut opened_key) };
    (opened == 0).then_some(opened_key)
}

/// O nome da CPU (`ProcessorNameString`).
pub fn cpu_name() -> Option<String> {
    let hkey = pc_specs_open(CPU_KEY)?;
    let name = pc_specs_string(pc_specs_query_value(hkey, "ProcessorNameString"));
    // SAFETY: aberta acima.
    unsafe { RegCloseKey(hkey) };
    name
}

/// As placas de vídeo da classe de vídeo (subchaves `0000`, `0001`...).
pub fn display_adapters() -> Vec<RawDisplayAdapter> {
    use windows_sys::Win32::System::Registry::RegEnumKeyExW;
    let Some(class_key) = pc_specs_open(DISPLAY_CLASS_KEY) else {
        return Vec::new();
    };
    let mut adapters = Vec::new();
    let mut name_buf = [0u16; 256];
    for index in 0u32..64 {
        let mut name_len = name_buf.len() as u32;
        // SAFETY: buffer e tamanho do buffer; a chave da classe está aberta.
        // só o nome interessa: reservado, classe e data vão nulos
        use std::ptr::null_mut as none;
        let result =
            unsafe { RegEnumKeyExW(class_key, index, name_buf.as_mut_ptr(), &mut name_len, none(), none(), none(), none()) };
        if result != 0 {
            break;
        }
        let name_units = &name_buf[..name_len as usize];
        let subkey = String::from_utf16_lossy(name_units);
        // as placas ficam em subchaves de quatro dígitos (`0000`, `0001`...)
        let is_adapter_slot = subkey.len() == 4 && subkey.bytes().all(|b| b.is_ascii_digit());
        if !is_adapter_slot { continue; }
        let Some(hkey) = pc_specs_open(&format!("{DISPLAY_CLASS_KEY}\\{subkey}")) else {
            continue;
        };
        let name = pc_specs_string(pc_specs_query_value(hkey, "DriverDesc"));
        let qword_memory = pc_specs_query_value(hkey, "HardwareInformation.qwMemorySize");
        let dword_memory = pc_specs_query_value(hkey, "HardwareInformation.MemorySize");
        // SAFETY: aberta acima.
        unsafe { RegCloseKey(hkey) };
        if let Some(name) = name {
            adapters.push(RawDisplayAdapter { name, qword_memory, dword_memory });
        }
    }
    // SAFETY: aberta acima.
    unsafe { RegCloseKey(class_key) };
    adapters
}

/// Onde o Windows guarda a configuração do arquivo de paginação.
const MEMORY_MANAGEMENT_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management";

/// O arquivo de paginação no registro, cru: `PagingFiles` (o que está
/// configurado) e `ExistingPageFiles` (os arquivos em uso), cada um como
/// `(tipo, bytes)`. `None` = a chave não abriu (aí o plano não sabe quem o
/// gerencia e usa o tamanho de agora como teto).
pub fn paging_files() -> Option<(Option<(u32, Vec<u8>)>, Option<(u32, Vec<u8>)>)> {
    let hkey = pc_specs_open(MEMORY_MANAGEMENT_KEY)?;
    let configured = pc_specs_query_value(hkey, "PagingFiles");
    let existing = pc_specs_query_value(hkey, "ExistingPageFiles");
    // SAFETY: aberta acima.
    unsafe { RegCloseKey(hkey) };
    Some((configured, existing))
}

/// Espaço livre e total de uma unidade (MB): `(livre, total)`. O gerenciado
/// pelo Windows só cresce até onde o disco deixa.
pub fn volume_space_mb(drive: char) -> Option<(u64, u64)> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    const MB: u64 = 1024 * 1024;
    let root = encode_wide(&format!("{drive}:\\"));
    let (mut available, mut total, mut free) = (0u64, 0u64, 0u64);
    // SAFETY: caminho terminado em NUL; os três ponteiros são u64 locais.
    let ok = unsafe { GetDiskFreeSpaceExW(root.as_ptr(), &mut available, &mut total, &mut free) };
    (ok != 0 && total > 0).then_some((free / MB, total / MB))
}

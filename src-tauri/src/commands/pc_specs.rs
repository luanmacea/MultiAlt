// Easy setup: o que este PC tem (docs/features/easy-setup.md). Vai nas duas
// builds — o diagnóstico é grátis.
//
// Só leitura, e só com o que o app já usa (nada de API nativa nova, por causa
// do antivírus): o nome da CPU e a placa de vídeo vêm do registro
// (`RegOpenKeyExW`/`RegEnumKeyExW`/`RegQueryValueExW`, os mesmos do isolamento),
// a memória do `GlobalMemoryStatusEx` (o aviso de memória da página Discord) e
// as threads do `available_parallelism` (o controle de CPU). Sem DXGI: a
// memória de vídeo sai do `HardwareInformation.qwMemorySize` da classe de vídeo.
//
// Fora do Windows só as threads são lidas; o resto vai `null` e a tela supõe.

/// Tipos de valor do registro que a memória da placa usa.
const REG_VALUE_BINARY: u32 = 3;
const REG_VALUE_DWORD: u32 = 4;
const REG_VALUE_QWORD: u32 = 11;
const REG_VALUE_MULTI_SZ: u32 = 7;

/// Espelho de `PcSpecs` em `src/utils/easySetup.ts`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PcSpecs {
    cpu_name: Option<String>,
    logical_threads: u32,
    ram_total_mb: Option<u64>,
    ram_free_mb: Option<u64>,
    /// RAM + o tamanho **atual** do arquivo de paginação (o "limite de
    /// confirmação" do Windows agora).
    commit_limit_mb: Option<u64>,
    /// O Windows gerencia o tamanho do arquivo de paginação (cresce sozinho)?
    /// `None` = não deu para ler o registro.
    page_file_managed: Option<bool>,
    /// Tamanho atual do arquivo de paginação (limite de confirmação − RAM).
    page_file_current_mb: Option<u64>,
    /// Até onde ele pode chegar (`page_file_max_mb`). `None` = não lido.
    page_file_max_mb: Option<u64>,
    /// O disco do arquivo gerenciado, para a tela dizer quando o espaço livre
    /// é o que o segura. `None` = fixo, desligado ou disco não lido.
    page_file_disk: Option<PageFileDisk>,
    gpu_name: Option<String>,
    vram_mb: Option<u64>,
}

/// O disco onde o arquivo de paginação gerenciado cresce.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PageFileDisk {
    /// A letra da unidade (`"C"`); `None` = não deu para saber.
    drive: Option<String>,
    free_mb: u64,
    /// O que o cálculo deixa livre no disco (`page_file_keep_free_mb`).
    keep_free_mb: u64,
    /// Até onde o arquivo iria sem o limite do espaço livre (3 × RAM, disco ÷ 8).
    cap_without_disk_mb: u64,
}

/// A folga que fica livre no disco: o menor entre 15 GB e 5% dele.
fn page_file_keep_free_mb(total_mb: u64) -> u64 {
    (total_mb / 20).min(15 * 1024)
}

/// O teto do arquivo gerenciado sem contar o espaço livre: 3 × a RAM (ou 4 GB), até um oitavo do disco.
fn managed_cap_without_disk_mb(ram_mb: u64, total_mb: u64) -> u64 {
    (ram_mb * 3).max(4096).min(total_mb / 8)
}

/// O valor `PagingFiles` do registro, lido: quem gerencia o arquivo de
/// paginação, em que unidade e o máximo dos arquivos de tamanho fixo.
#[derive(Debug, Clone, PartialEq, Eq)]
struct PageFileConfig {
    /// Algum arquivo tem o tamanho gerenciado pelo Windows.
    managed: bool,
    /// A unidade do arquivo gerenciado (`None` = "?:", todas as unidades).
    drive: Option<char>,
    /// A soma dos máximos dos arquivos de tamanho fixo (MB).
    custom_max_mb: u64,
}

/// Um REG_MULTI_SZ (UTF-16, cada texto terminado em NUL, e um NUL a mais no fim).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn decode_multi_sz(value_type: u32, data: &[u8]) -> Option<Vec<String>> {
    if value_type != REG_VALUE_MULTI_SZ {
        return None;
    }
    let wide: Vec<u16> = data.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    Some(
        wide.split(|c| *c == 0)
            .map(String::from_utf16_lossy)
            .filter(|s| !s.trim().is_empty())
            .collect(),
    )
}

/// A letra da unidade no começo de um caminho (`C:\...` ou `\??\C:\...`).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn drive_letter(path: &str) -> Option<char> {
    let path = path.trim().trim_start_matches(r"\??\");
    let mut chars = path.chars();
    let letter = chars.next()?;
    (letter.is_ascii_alphabetic() && chars.next() == Some(':')).then(|| letter.to_ascii_uppercase())
}

/// `PagingFiles` (Session Manager\Memory Management): `?:\pagefile.sys` =
/// "gerenciar automaticamente para todas as unidades"; `C:\pagefile.sys` ou
/// `C:\pagefile.sys 0 0` = tamanho gerenciado pelo sistema; `C:\pagefile.sys
/// 4096 8192` = tamanho fixo (mínimo e máximo, MB); vazio = sem arquivo.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn parse_paging_files(entries: &[String]) -> PageFileConfig {
    let mut config = PageFileConfig { managed: false, drive: None, custom_max_mb: 0 };
    for entry in entries {
        let mut parts = entry.split_whitespace();
        let Some(path) = parts.next() else { continue };
        let sizes: Vec<u64> = parts.filter_map(|p| p.parse().ok()).collect();
        let max = sizes.get(1).copied().unwrap_or(0);
        if max == 0 {
            if !config.managed {
                config.drive = drive_letter(path);
            }
            config.managed = true;
        } else {
            config.custom_max_mb += max;
            if config.drive.is_none() {
                config.drive = drive_letter(path);
            }
        }
    }
    config
}

/// A unidade do arquivo de paginação em uso (`ExistingPageFiles`).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn page_file_drive(existing: &[String]) -> Option<char> {
    existing.iter().find_map(|path| drive_letter(path))
}

/// Até onde o arquivo de paginação pode chegar (MB). Gerenciado pelo Windows:
/// 3 × a RAM (ou 4 GB), limitado a um oitavo do disco (a regra documentada
/// do Windows) e ao que cabe no espaço livre deixando folga: o menor entre
/// 15 GB e 5% do disco. Até 16/11/2026 a folga era o **maior** entre 10% do
/// disco e 20 GB — 95 GB num disco de 1 TB —, e com 60 GB livres o plano
/// contava só o tamanho de agora (4 GB no PC do dono: "21 contas" em qualquer
/// preferência). Sem leitura do disco, não se conta com crescimento.
/// Fixo: o máximo configurado. Nunca abaixo do tamanho de agora.
fn page_file_max_mb(config: &PageFileConfig, ram_mb: u64, current_mb: u64, disk: Option<(u64, u64)>) -> u64 {
    let managed_cap = if config.managed {
        match disk {
            Some((free_mb, total_mb)) => {
                let keep_free = page_file_keep_free_mb(total_mb);
                managed_cap_without_disk_mb(ram_mb, total_mb).min(current_mb + free_mb.saturating_sub(keep_free))
            }
            None => current_mb,
        }
    } else {
        0
    };
    current_mb.max(managed_cap + config.custom_max_mb)
}

/// Uma placa de vídeo como o registro a descreve.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct DisplayAdapter {
    name: String,
    vram_bytes: Option<u64>,
}

/// Nome de hardware legível: sem os espaços de enchimento que alguns
/// fabricantes deixam no `ProcessorNameString`, sem NUL. Vazio = `None`.
fn clean_hardware_name(raw: &str) -> Option<String> {
    let cleaned = raw.replace('\0', " ").split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Adaptador que não é placa de verdade: o vídeo básico do Windows, monitores
/// virtuais de headset/streaming e áreas de trabalho remotas.
fn is_virtual_adapter(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ["basic display", "basic render", "virtual", "remote display", "indirect display", "mirror", "parsec", "spacedesk"]
        .iter()
        .any(|needle| lower.contains(needle))
}

/// A memória de uma placa a partir de um valor do registro: `qwMemorySize`
/// (QWORD) ou o antigo `MemorySize` (DWORD ou 4 bytes binários, que estoura
/// acima de 4 GB — por isso o QWORD vence).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn registry_memory_bytes(value_type: u32, data: &[u8]) -> Option<u64> {
    let bytes = match value_type {
        REG_VALUE_QWORD if data.len() >= 8 => u64::from_le_bytes(data[..8].try_into().ok()?),
        REG_VALUE_DWORD | REG_VALUE_BINARY if data.len() >= 4 => u32::from_le_bytes(data[..4].try_into().ok()?) as u64,
        _ => return None,
    };
    (bytes > 0).then_some(bytes)
}

/// A placa que roda o Roblox: a de verdade com mais memória. Placa virtual só
/// se não houver outra (sem memória própria, ela não pesa no cálculo).
fn pick_main_adapter(adapters: &[DisplayAdapter]) -> Option<&DisplayAdapter> {
    let real = adapters.iter().filter(|a| !is_virtual_adapter(&a.name));
    let best = real.fold(None::<&DisplayAdapter>, |best, a| match best {
        Some(b) if b.vram_bytes.unwrap_or(0) >= a.vram_bytes.unwrap_or(0) => Some(b),
        _ => Some(a),
    });
    best.or_else(|| adapters.first())
}

/// Monta a resposta. Puro: é o que os testes exercitam.
fn build_pc_specs(
    cpu_name: Option<String>,
    logical_threads: u32,
    memory: Option<((u64, u64), (u64, u64))>,
    adapters: &[DisplayAdapter],
    // O `PagingFiles` lido, a unidade do arquivo e o disco dela (livre, total, MB).
    page_file: Option<(PageFileConfig, Option<char>, Option<(u64, u64)>)>,
) -> PcSpecs {
    const MB: u64 = 1024 * 1024;
    let adapter = pick_main_adapter(adapters);
    let real_adapter = adapter.filter(|a| !is_virtual_adapter(&a.name));
    let ram_total_mb = memory.map(|((_, total), _)| total).filter(|mb| *mb > 0);
    let commit_limit_mb = memory.map(|(_, (_, limit))| limit).filter(|mb| *mb > 0);
    let page_file_current_mb = match (commit_limit_mb, ram_total_mb) {
        (Some(limit), Some(ram)) => Some(limit.saturating_sub(ram)),
        _ => None,
    };
    let (page_file_managed, page_file_max_mb) = match (&page_file, ram_total_mb, page_file_current_mb) {
        (Some((config, _, disk)), Some(ram), Some(current)) => (Some(config.managed), Some(page_file_max_mb(config, ram, current, *disk))),
        _ => (None, None),
    };
    let page_file_disk = match (&page_file, ram_total_mb) {
        (Some((config, drive, Some((free_mb, total_mb)))), Some(ram)) if config.managed => Some(PageFileDisk {
            drive: drive.map(|d| d.to_string()),
            free_mb: *free_mb,
            keep_free_mb: page_file_keep_free_mb(*total_mb),
            cap_without_disk_mb: managed_cap_without_disk_mb(ram, *total_mb),
        }),
        _ => None,
    };
    PcSpecs {
        cpu_name: cpu_name.as_deref().and_then(clean_hardware_name),
        logical_threads: logical_threads.max(1),
        ram_total_mb,
        ram_free_mb: memory.map(|((free, _), _)| free),
        commit_limit_mb,
        page_file_managed,
        page_file_current_mb,
        page_file_max_mb,
        page_file_disk,
        gpu_name: adapter.and_then(|a| clean_hardware_name(&a.name)),
        vram_mb: real_adapter.and_then(|a| a.vram_bytes).map(|bytes| bytes / MB).filter(|mb| *mb > 0),
    }
}

#[tauri::command]
fn get_pc_specs() -> PcSpecs {
    let threads = std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(1);
    #[cfg(target_os = "windows")]
    {
        // O QWORD vence; o DWORD antigo só sem ele (estoura acima de 4 GB).
        let adapters: Vec<DisplayAdapter> = platform::windows::display_adapters()
            .into_iter()
            .map(|raw| DisplayAdapter {
                vram_bytes: raw
                    .qword_memory
                    .and_then(|(kind, data)| registry_memory_bytes(kind, &data))
                    .or_else(|| raw.dword_memory.and_then(|(kind, data)| registry_memory_bytes(kind, &data))),
                name: raw.name,
            })
            .collect();
        // O arquivo de paginação: quem o gerencia (registro) e o espaço do
        // disco onde ele fica (o gerenciado só cresce até onde o disco deixa).
        let page_file = platform::windows::paging_files().map(|(configured, existing)| {
            let config = parse_paging_files(
                &configured.and_then(|(kind, data)| decode_multi_sz(kind, &data)).unwrap_or_default(),
            );
            let existing = existing.and_then(|(kind, data)| decode_multi_sz(kind, &data)).unwrap_or_default();
            let drive = config
                .drive
                .or_else(|| page_file_drive(&existing))
                .or_else(|| std::env::var("SystemDrive").ok().and_then(|d| drive_letter(&d)));
            let disk = drive.and_then(platform::windows::volume_space_mb);
            (config, drive, disk)
        });
        build_pc_specs(
            platform::windows::cpu_name(),
            threads,
            platform::windows::system_memory_detail(),
            &adapters,
            page_file,
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        build_pc_specs(None, threads, None, &[], None)
    }
}

#[cfg(test)]
mod pc_specs_tests {
    use super::*;

    const GB: u64 = 1024 * 1024 * 1024;

    fn adapter(name: &str, vram_gb: Option<u64>) -> DisplayAdapter {
        DisplayAdapter { name: name.to_string(), vram_bytes: vram_gb.map(|g| g * GB) }
    }

    #[test]
    fn cpu_names_lose_the_padding_some_vendors_leave() {
        assert_eq!(
            clean_hardware_name("Intel(R) Core(TM) i7-14700K   \0"),
            Some("Intel(R) Core(TM) i7-14700K".to_string())
        );
        assert_eq!(clean_hardware_name("   AMD Ryzen 5 5600X 6-Core Processor  "), Some("AMD Ryzen 5 5600X 6-Core Processor".to_string()));
        assert_eq!(clean_hardware_name("  \0 "), None);
    }

    /// O caso real do PC do dono: QWORD 12 GB, e o DWORD antigo estourado em ~4 GB.
    #[test]
    fn the_qword_memory_size_is_read_and_the_old_dword_is_the_fallback() {
        let qword = 12_878_610_432u64.to_le_bytes();
        assert_eq!(registry_memory_bytes(REG_VALUE_QWORD, &qword), Some(12_878_610_432));
        let dword = 4_293_918_720u32.to_le_bytes();
        assert_eq!(registry_memory_bytes(REG_VALUE_DWORD, &dword), Some(4_293_918_720));
        assert_eq!(registry_memory_bytes(REG_VALUE_BINARY, &(2u32 * 1024 * 1024 * 1024).to_le_bytes()), Some(2 * GB));
        // Tamanho errado, tipo errado, zero: não é leitura.
        assert_eq!(registry_memory_bytes(REG_VALUE_QWORD, &[1, 2, 3]), None);
        assert_eq!(registry_memory_bytes(1, &qword), None);
        assert_eq!(registry_memory_bytes(REG_VALUE_QWORD, &0u64.to_le_bytes()), None);
    }

    #[test]
    fn the_main_card_is_the_real_one_with_the_most_memory() {
        let adapters = [
            adapter("Meta Virtual Monitor", None),
            adapter("Intel(R) UHD Graphics 770", Some(1)),
            adapter("NVIDIA GeForce RTX 4070 SUPER", Some(12)),
            adapter("Microsoft Basic Display Adapter", None),
        ];
        assert_eq!(pick_main_adapter(&adapters).map(|a| a.name.as_str()), Some("NVIDIA GeForce RTX 4070 SUPER"));
    }

    #[test]
    fn a_laptop_with_only_integrated_graphics_has_no_vram_of_its_own_to_count_on() {
        let specs = build_pc_specs(None, 8, None, &[adapter("Intel(R) Iris(R) Xe Graphics", None)], None);
        assert_eq!(specs.gpu_name.as_deref(), Some("Intel(R) Iris(R) Xe Graphics"));
        assert_eq!(specs.vram_mb, None);
    }

    #[test]
    fn a_virtual_adapter_alone_names_the_card_but_never_gives_vram() {
        let specs = build_pc_specs(None, 4, None, &[adapter("Parsec Virtual Display Adapter", Some(8))], None);
        assert_eq!(specs.gpu_name.as_deref(), Some("Parsec Virtual Display Adapter"));
        assert_eq!(specs.vram_mb, None);
        assert!(is_virtual_adapter("Microsoft Basic Render Driver"));
        assert!(!is_virtual_adapter("AMD Radeon RX 6600"));
    }

    #[test]
    fn the_specs_carry_memory_in_mb_and_never_zero_threads() {
        let specs = build_pc_specs(
            Some("AMD Ryzen 7 5800X".into()),
            0,
            Some(((9_000, 16_302), (20_000, 24_494))),
            &[adapter("NVIDIA GeForce GTX 1660", Some(6))],
            None,
        );
        assert_eq!(
            specs,
            PcSpecs {
                cpu_name: Some("AMD Ryzen 7 5800X".into()),
                logical_threads: 1,
                ram_total_mb: Some(16_302),
                ram_free_mb: Some(9_000),
                commit_limit_mb: Some(24_494),
                page_file_managed: None,
                page_file_current_mb: Some(24_494 - 16_302),
                page_file_max_mb: None,
                page_file_disk: None,
                gpu_name: Some("NVIDIA GeForce GTX 1660".into()),
                vram_mb: Some(6 * 1024),
            }
        );
    }

    /// Lê o PC de verdade (registro e memória). Manual:
    /// `cargo test pc_specs_tests::reads_this_pc -- --ignored --nocapture`.
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore]
    fn reads_this_pc() {
        let specs = get_pc_specs();
        println!("{specs:?}");
        assert!(specs.ram_total_mb.unwrap_or(0) > 1024);
        assert!(specs.cpu_name.is_some());
        assert!(specs.gpu_name.is_some());
    }

    const MB_PER_GB: u64 = 1024;

    fn entries(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_paging_files_value_says_who_manages_the_page_file() {
        // "Gerenciar automaticamente para todas as unidades" (o PC do dono).
        assert_eq!(parse_paging_files(&entries(&[r"?:\pagefile.sys"])), PageFileConfig { managed: true, drive: None, custom_max_mb: 0 });
        // "Tamanho gerenciado pelo sistema" numa unidade.
        assert_eq!(parse_paging_files(&entries(&[r"D:\pagefile.sys 0 0"])), PageFileConfig { managed: true, drive: Some('D'), custom_max_mb: 0 });
        assert_eq!(parse_paging_files(&entries(&[r"c:\pagefile.sys"])), PageFileConfig { managed: true, drive: Some('C'), custom_max_mb: 0 });
        // Tamanho fixo que a pessoa escolheu: o máximo é o teto.
        assert_eq!(parse_paging_files(&entries(&[r"C:\pagefile.sys 4096 8192"])), PageFileConfig { managed: false, drive: Some('C'), custom_max_mb: 8192 });
        // Sem arquivo de paginação.
        assert_eq!(parse_paging_files(&entries(&[])), PageFileConfig { managed: false, drive: None, custom_max_mb: 0 });
        assert_eq!(parse_paging_files(&entries(&["", "  "])), PageFileConfig { managed: false, drive: None, custom_max_mb: 0 });
    }

    #[test]
    fn the_page_file_in_use_names_its_drive() {
        assert_eq!(page_file_drive(&entries(&[r"\??\C:\pagefile.sys"])), Some('C'));
        assert_eq!(page_file_drive(&entries(&[r"E:\pagefile.sys"])), Some('E'));
        assert_eq!(page_file_drive(&entries(&[])), None);
    }

    #[test]
    fn a_multi_string_from_the_registry_is_decoded() {
        let wide: Vec<u8> = "?:\\pagefile.sys\0\0".encode_utf16().flat_map(|c| c.to_le_bytes()).collect();
        assert_eq!(decode_multi_sz(REG_VALUE_MULTI_SZ, &wide), Some(entries(&[r"?:\pagefile.sys"])));
        assert_eq!(decode_multi_sz(REG_VALUE_DWORD, &wide), None);
    }

    /// O PC do dono (14/11/2026): 64 GB, arquivo gerenciado com 4 GB agora,
    /// disco de 1 TB com 215 GB livres. O Windows o cresce até 3 × a RAM,
    /// limitado a um oitavo do disco: ~116 GB, não os 4 GB de agora.
    #[test]
    fn a_page_file_windows_manages_can_grow_to_three_times_the_memory_within_the_disk() {
        let managed = PageFileConfig { managed: true, drive: Some('C'), custom_max_mb: 0 };
        let owner_disk = Some((221_682, 952_853));
        assert_eq!(page_file_max_mb(&managed, 65_220, 4_096, owner_disk), 952_853 / 8);
        // Disco grande: o teto é 3 × a RAM.
        assert_eq!(page_file_max_mb(&managed, 16 * MB_PER_GB, 2_048, Some((1_500_000, 4_000_000))), 48 * MB_PER_GB);
        // Disco quase cheio: só o que cabe deixando livre o menor entre 15 GB e
        // 5% do disco (240 GB: 12 GB livres).
        assert_eq!(page_file_max_mb(&managed, 16 * MB_PER_GB, 2_048, Some((25 * MB_PER_GB, 240 * MB_PER_GB))), 2_048 + 25 * MB_PER_GB - 12 * MB_PER_GB);
        assert_eq!(page_file_max_mb(&managed, 16 * MB_PER_GB, 2_048, Some((10 * MB_PER_GB, 240 * MB_PER_GB))), 2_048);
        // Disco grande: os 15 GB valem (5% de 1 TB passaria de 47 GB).
        assert_eq!(page_file_max_mb(&managed, 16 * MB_PER_GB, 2_048, Some((20 * MB_PER_GB, 952_853))), 2_048 + 5 * MB_PER_GB);
        // Disco não lido: não se conta com crescimento.
        assert_eq!(page_file_max_mb(&managed, 16 * MB_PER_GB, 2_048, None), 2_048);
        // Fixo: o máximo configurado; desligado: zero.
        let custom = PageFileConfig { managed: false, drive: Some('C'), custom_max_mb: 8_192 };
        assert_eq!(page_file_max_mb(&custom, 16 * MB_PER_GB, 4_096, owner_disk), 8_192);
        let off = PageFileConfig { managed: false, drive: None, custom_max_mb: 0 };
        assert_eq!(page_file_max_mb(&off, 16 * MB_PER_GB, 0, owner_disk), 0);
    }

    /// O PC do dono em 16/11/2026: 64 GB, arquivo gerenciado com 4 GB agora,
    /// disco de ~952 GB com 60 GB livres. A margem antiga (10% do disco = 95 GB)
    /// passava do espaço livre e o plano contava só os 4 GB de agora ("21
    /// contas" em qualquer preferência). Deixando 15 GB livres, ele cresce até
    /// 4 + 45 GB.
    #[test]
    fn a_managed_page_file_on_a_big_disk_with_60_gb_free_can_still_grow() {
        let managed = PageFileConfig { managed: true, drive: Some('C'), custom_max_mb: 0 };
        let free_60_gb = Some((60 * MB_PER_GB, 952_853));
        assert_eq!(page_file_max_mb(&managed, 65_220, 4_096, free_60_gb), 4_096 + 45 * MB_PER_GB);
        // Nunca abaixo do tamanho de agora, mesmo sem espaço para crescer.
        assert_eq!(page_file_max_mb(&managed, 65_220, 4_096, Some((10 * MB_PER_GB, 952_853))), 4_096);
    }

    /// O dono liberou espaço e o mesmo PC foi de 21 para 54 contas, sem nada na
    /// tela dizer que o disco era o motivo (16/11/2026): o plano recebe a
    /// unidade, o espaço livre, a folga que fica livre e até onde o arquivo
    /// iria sem o limite do disco.
    #[test]
    fn the_specs_say_when_free_disk_space_holds_the_page_file_back() {
        let managed = PageFileConfig { managed: true, drive: None, custom_max_mb: 0 };
        let specs = build_pc_specs(None, 28, Some(((40_644, 65_220), (45_000, 69_316))), &[], Some((managed.clone(), Some('C'), Some((60 * MB_PER_GB, 952_853)))));
        assert_eq!(
            specs.page_file_disk,
            Some(PageFileDisk { drive: Some("C".into()), free_mb: 60 * MB_PER_GB, keep_free_mb: 15 * MB_PER_GB, cap_without_disk_mb: 952_853 / 8 })
        );
        let json = serde_json::to_value(&specs).unwrap();
        assert_eq!(json["pageFileDisk"]["drive"], "C");
        assert_eq!(json["pageFileDisk"]["freeMb"], 60 * MB_PER_GB);
        assert_eq!(json["pageFileDisk"]["capWithoutDiskMb"], 952_853 / 8);
        // Fixo, ou disco não lido: nada a dizer sobre o disco.
        let custom = PageFileConfig { managed: false, drive: Some('C'), custom_max_mb: 4_096 };
        let fixed = build_pc_specs(None, 28, Some(((40_644, 65_220), (45_000, 69_316))), &[], Some((custom, Some('C'), Some((60 * MB_PER_GB, 952_853)))));
        assert_eq!(fixed.page_file_disk, None);
        let unread = build_pc_specs(None, 28, Some(((40_644, 65_220), (45_000, 69_316))), &[], Some((managed, Some('C'), None)));
        assert_eq!(unread.page_file_disk, None);
    }

    #[test]
    fn the_specs_carry_the_page_file_for_the_planner() {
        let managed = PageFileConfig { managed: true, drive: Some('C'), custom_max_mb: 0 };
        let specs = build_pc_specs(None, 28, Some(((49_026, 65_220), (45_000, 69_316))), &[], Some((managed, Some('C'), Some((221_682, 952_853)))));
        assert_eq!(specs.page_file_managed, Some(true));
        assert_eq!(specs.page_file_current_mb, Some(4_096));
        assert_eq!(specs.page_file_max_mb, Some(952_853 / 8));
        let json = serde_json::to_value(&specs).unwrap();
        assert_eq!(json.get("pageFileManaged").unwrap(), true);
        assert_eq!(json.get("pageFileMaxMb").unwrap(), 952_853 / 8);
        // Sem a leitura do registro: nada sobre o arquivo (o plano usa o limite de agora).
        let unknown = build_pc_specs(None, 28, Some(((49_026, 65_220), (45_000, 69_316))), &[], None);
        assert_eq!((unknown.page_file_managed, unknown.page_file_current_mb, unknown.page_file_max_mb), (None, Some(4_096), None));
    }

    #[test]
    fn nothing_read_is_null_not_zero() {
        let specs = build_pc_specs(None, 6, None, &[], None);
        assert_eq!(specs.cpu_name, None);
        assert_eq!(specs.ram_total_mb, None);
        assert_eq!(specs.commit_limit_mb, None);
        assert_eq!(specs.gpu_name, None);
        assert_eq!(specs.vram_mb, None);
        let json = serde_json::to_value(&specs).unwrap();
        assert!(json.get("ramTotalMb").unwrap().is_null(), "camelCase and null: {json}");
        assert_eq!(json.get("logicalThreads").unwrap(), 6);
    }
}

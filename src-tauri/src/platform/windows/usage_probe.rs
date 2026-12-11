// Leituras da medição de uso (commands/usage_report.rs, docs/features/usage-report.md).
// Só leitura: abre cada cliente com o acesso mínimo (o mesmo do Gerenciador de
// Tarefas), lê contadores e fecha. Nada aqui escreve no processo nem o pausa.
// As APIs são as que o app já usa (K32GetProcessMemoryInfo do teto de memória,
// GetProcessTimes da varredura de clientes de fora) mais GetSystemTimes, da
// mesma família `Win32_System_Threading`: nenhuma dependência nativa nova.

/// A memória de um cliente: `(Gerenciador de Tarefas, confirmada)`, em MB. A do
/// Gerenciador é a mesma de `get_process_memory_mb` (working set privado); a
/// confirmada é o `PrivateUsage` (o que o Windows reserva para o processo, em
/// RAM + arquivo de paginação).
pub fn process_memory_detail_mb(pid: u32) -> Option<(u64, u64)> {
    use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        extern "system" {
            fn K32GetProcessMemoryInfo(
                process_handle: HANDLE,
                ppsmemcounters: *mut ProcessMemoryCountersEx2,
                size: u32,
            ) -> i32;
        }
        let full = std::mem::size_of::<ProcessMemoryCountersEx2>() as u32;
        let mut counters = ProcessMemoryCountersEx2 {
            cb: full,
            ..Default::default()
        };
        let ok = K32GetProcessMemoryInfo(handle, &mut counters, full) != 0;
        CloseHandle(handle);
        if !ok {
            return None;
        }
        let ram = memory_reading_mb(Some(counters.private_working_set_size), counters.working_set_size);
        Some((ram, counters.private_usage as u64 / 1024 / 1024))
    }
}

fn filetime_100ns(ft: &windows_sys::Win32::Foundation::FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64
}

/// O tempo de CPU que o processo já gastou (kernel + usuário, em unidades de
/// 100 ns) e quando ele abriu (ms Unix).
pub fn process_cpu_time(pid: u32) -> Option<(u64, i64)> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessTimes, PROCESS_QUERY_LIMITED_INFORMATION};
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut created: FILETIME = std::mem::zeroed();
        let mut exited: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        let ok = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        Some((
            filetime_100ns(&kernel) + filetime_100ns(&user),
            filetime_to_unix_ms(created.dwLowDateTime, created.dwHighDateTime),
        ))
    }
}

/// O tempo do PC inteiro: `(ocioso, ocupado)` somado em todas as threads
/// lógicas, em unidades de 100 ns. (O kernel do `GetSystemTimes` inclui o
/// ocioso: ocupado = kernel + usuário − ocioso.)
pub fn system_cpu_times() -> Option<(u64, u64)> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetSystemTimes;
    unsafe {
        let mut idle: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        if GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0 {
            return None;
        }
        let idle = filetime_100ns(&idle);
        let busy = (filetime_100ns(&kernel) + filetime_100ns(&user)).saturating_sub(idle);
        Some((idle, busy))
    }
}

/// Threads lógicas do PC inteiro, somando todos os grupos de processadores
/// (`GetActiveProcessorCount(ALL_PROCESSOR_GROUPS)`). Diferente de
/// `available_parallelism`, não encolhe quando o MultiAlt está preso a alguns
/// núcleos (afinidade): o CPU % do Gerenciador de Tarefas é do PC inteiro.
/// `None` quando o Windows responde 0. Só leitura.
pub fn logical_processor_count() -> Option<u32> {
    use windows_sys::Win32::System::Threading::{GetActiveProcessorCount, ALL_PROCESSOR_GROUPS};
    let count = unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) };
    (count > 0).then_some(count)
}

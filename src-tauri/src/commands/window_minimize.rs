// "Minimize all but the main account" (ideia 66, docs/features/window-management.md).
//
// Põe na barra de tarefas a janela de cada cliente do Roblox que o app acompanha,
// **menos** as das contas que a pessoa escolheu manter (a principal). Só
// minimiza: nenhum cliente é fechado, movido ou redimensionado, e janela de
// cliente que o app não acompanha (aberto pelo site) não é tocada.

/// Quantas janelas a ação minimizou e quantas manteve de pé.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MinimizeExceptResult {
    minimized: u32,
    kept: u32,
}

/// Dos clientes acompanhados `(user_id, pid)`, os PIDs a minimizar (todos menos
/// os das contas mantidas) e quantos ficam. Ordem estável por PID.
fn pids_to_minimize(tracked: &[(i64, u32)], keep: &HashSet<i64>) -> (Vec<u32>, u32) {
    let mut pids: Vec<u32> = tracked
        .iter()
        .filter(|(user_id, _)| !keep.contains(user_id))
        .map(|(_, pid)| *pid)
        .collect();
    pids.sort_unstable();
    pids.dedup();
    let kept = tracked.iter().filter(|(user_id, _)| keep.contains(user_id)).count() as u32;
    (pids, kept)
}

#[tauri::command]
fn minimize_all_except(keep_user_ids: Vec<i64>) -> Result<MinimizeExceptResult, String> {
    #[cfg(target_os = "windows")]
    {
        let keep: HashSet<i64> = keep_user_ids.into_iter().collect();
        let tracked: Vec<(i64, u32)> = platform::windows::tracker()
            .get_all()
            .into_iter()
            .map(|p| (p.user_id, p.pid))
            .collect();
        let (pids, kept) = pids_to_minimize(&tracked, &keep);
        let mut minimized = 0u32;
        for pid in pids {
            // Sem janela ainda (cliente abrindo) ou já minimizada: nada a fazer.
            if let Some(hwnd) = platform::windows::find_main_window(pid) {
                if platform::windows::window_is_minimized(hwnd) || platform::windows::minimize_window_quietly(hwnd) {
                    minimized += 1;
                }
            }
        }
        Ok(MinimizeExceptResult { minimized, kept })
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = keep_user_ids;
        Err("Minimizing windows is only supported on Windows.".to_string())
    }
}

#[cfg(test)]
mod window_minimize_tests {
    use super::*;

    fn keep(ids: &[i64]) -> HashSet<i64> {
        ids.iter().copied().collect()
    }

    #[test]
    fn everything_but_the_kept_accounts_is_minimized() {
        let tracked = [(1, 100), (2, 200), (3, 300)];
        assert_eq!(pids_to_minimize(&tracked, &keep(&[2])), (vec![100, 300], 1));
    }

    #[test]
    fn several_main_accounts_can_be_kept() {
        let tracked = [(1, 100), (2, 200), (3, 300)];
        assert_eq!(pids_to_minimize(&tracked, &keep(&[1, 3])), (vec![200], 2));
    }

    #[test]
    fn nothing_kept_minimizes_every_tracked_window() {
        let tracked = [(1, 100), (2, 200)];
        assert_eq!(pids_to_minimize(&tracked, &keep(&[])), (vec![100, 200], 0));
    }

    #[test]
    fn a_kept_account_that_is_not_open_is_simply_not_counted() {
        let tracked = [(1, 100)];
        assert_eq!(pids_to_minimize(&tracked, &keep(&[9])), (vec![100], 0));
    }

    #[test]
    fn no_tracked_clients_means_nothing_to_do() {
        assert_eq!(pids_to_minimize(&[], &keep(&[1])), (Vec::<u32>::new(), 0));
    }

    #[test]
    fn a_pid_shared_by_two_entries_is_minimized_once() {
        let tracked = [(1, 100), (2, 100)];
        assert_eq!(pids_to_minimize(&tracked, &keep(&[])), (vec![100], 0));
    }
}

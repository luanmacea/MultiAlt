// Página Window management: prévia da grade e checkup das janelas
// (docs/features/window-management.md). Os dois comandos só leem — monitores,
// janelas do Roblox, INI e contas — e nunca movem janela. A conta e os achados
// moram em `platform/windows/window_checkup.rs`; aqui só se junta o que eles
// precisam.

/// As configurações que mexem nas janelas, como a grade as lê
/// (`grid_layout_settings`, `grid_window_style`, `global_window_size`).
#[cfg(target_os = "windows")]
fn checkup_settings(settings: &SettingsStore, accounts: &AccountStore) -> platform::windows::CheckupSettings {
    let (grid_monitors, gap) = grid_layout_settings(settings);
    let style = grid_window_style(settings);
    let accounts_with_own_window = accounts
        .get_all()
        .unwrap_or_default()
        .iter()
        .filter(|a| account_keeps_own_window(&a.fields) || account_kept_out_of_grid_by_choice(&a.fields))
        .count();
    platform::windows::CheckupSettings {
        grid_monitors,
        gap,
        auto_arrange: auto_arrange_grid_enabled(settings),
        allow_small: style.allow_small,
        borderless: style.borderless,
        grid_align: style.align,
        best_size_active: style.auto_fit,
        window_size: global_window_size(settings, LaunchClientProfile::Normal),
        window_decoration: platform::windows::checkup_window_decoration(),
        start_minimized: settings.get_bool("General", "StartRobloxMinimized"),
        remember_positions: settings.get_bool("Watcher", "SaveWindowPositions"),
        watcher_on: settings.get_bool("Watcher", "Enabled"),
        accounts_with_own_window,
    }
}

/// As janelas do Roblox agora, numeradas, com o nome da conta (só para a tela).
#[cfg(target_os = "windows")]
fn checkup_window_table(
    accounts: &AccountStore,
    monitors: &[platform::windows::CheckupMonitor],
) -> Vec<platform::windows::CheckupWindow> {
    let own = grid_excluded_pids(accounts);
    let user_of: HashMap<u32, i64> = platform::windows::tracker()
        .get_all()
        .into_iter()
        .map(|p| (p.pid, p.user_id))
        .collect();
    let names: HashMap<i64, String> = accounts
        .get_all()
        .unwrap_or_default()
        .into_iter()
        .map(|a| {
            let name = if a.alias.trim().is_empty() { a.username.clone() } else { a.alias.clone() };
            (a.user_id, name)
        })
        .collect();
    let raw = platform::windows::checkup_windows(&own, |pid| {
        user_of.get(&pid).and_then(|id| names.get(id)).cloned()
    });
    platform::windows::number_windows(raw, monitors)
}

/// Prévia da grade para a página: os monitores e as células que o botão
/// "Arrange in grid" usaria com as configurações de agora, para `windows`
/// janelas (sem o número: as janelas da grade abertas agora, ou 1). Não move
/// nada.
#[tauri::command]
fn plan_window_grid(
    accounts: tauri::State<'_, AccountStore>,
    settings: tauri::State<'_, SettingsStore>,
    windows: Option<usize>) -> Result<serde_json::Value, String> {
    #[cfg(windows)]
    {
        let cover = grid_window_style(settings.inner()).cover_taskbar;
        let monitors = platform::windows::checkup_grid_monitors(platform::windows::checkup_monitors(), cover);
        let table = checkup_window_table(accounts.inner(), &monitors);
        let open: Vec<platform::windows::CheckupRect> = table.iter().filter(|w| !w.own_size).map(|w| w.rect).collect();
        let blockers: Vec<platform::windows::CheckupRect> = table.iter().filter(|w| w.own_size).map(|w| w.rect).collect();
        let count = windows.unwrap_or(open.len()).clamp(1, 64);
        let plan = platform::windows::plan_grid(
            &monitors,
            &checkup_settings(settings.inner(), accounts.inner()),
            count,
            &open,
            &blockers,
        );
        return Ok(serde_json::json!({ "monitors": monitors, "plan": plan, "openWindows": open.len() }));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (accounts, settings, windows);
        Err("Window management is only available on Windows.".to_string())
    }
}

/// O checkup: monitores, janelas, configurações, a grade planejada, os achados
/// e o texto para o ticket no Discord (sem nada que identifique a pessoa).
#[tauri::command]
fn run_window_checkup(
    app: tauri::AppHandle,
    accounts: tauri::State<'_, AccountStore>,
    settings: tauri::State<'_, SettingsStore>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        use platform::windows as w;
        let monitors = w::checkup_grid_monitors(w::checkup_monitors(), grid_window_style(settings.inner()).cover_taskbar);
        let windows = checkup_window_table(accounts.inner(), &monitors);
        let snapshot = checkup_settings(settings.inner(), accounts.inner());
        let open: Vec<w::CheckupRect> = windows.iter().filter(|x| !x.own_size).map(|x| x.rect).collect();
        let blockers: Vec<w::CheckupRect> = windows.iter().filter(|x| x.own_size).map(|x| x.rect).collect();
        let plan = w::plan_grid(&monitors, &snapshot, open.len(), &open, &blockers);
        let findings = w::diagnose(&monitors, &windows, &snapshot, &plan);
        let app_info = w::CheckupApp {
            version: app.package_info().version.to_string(),
            edition: if false { "PRO build".to_string() } else { "free build".to_string() },
            pro_active: crate::license::is_pro_active(),
            os: w::os_version_label(),
        };
        let report = w::checkup_report(&app_info, &monitors, &windows, &snapshot, &plan, &findings);
        return Ok(serde_json::json!({
            "app": app_info,
            "monitors": monitors,
            "windows": windows,
            "settings": snapshot,
            "plan": plan,
            "findings": findings,
            "report": report,
        }));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, accounts, settings);
        Err("Window management is only available on Windows.".to_string())
    }
}

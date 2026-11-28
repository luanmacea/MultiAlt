// Presets de launch: configurar (listar, salvar, apagar) — nas duas builds.
// Ver docs/features/presets.md.
//
// **Rodar é PRO** (`ProFeature::LaunchPresets`, 13/11/2026): abrir, fechar as
// janelas que o preset abriu e o agendador moram em launch_preset_runs.rs, que
// só compila com a feature `pro`. A build grátis não tem o código de rodar, não
// mostra próxima abertura e **nunca apaga um horário salvo** pela PRO.

use data::launch_presets::{LaunchPreset, PresetSchedule};

/// O que só a parte de rodar sabe de cada preset (vazio na build grátis e sem
/// a licença valendo).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct PresetRunInfo {
    next_open_at: Option<i64>,
    next_close_at: Option<i64>,
    /// As contas das janelas que a última execução abriu e que ainda estão abertas.
    open_user_ids: Vec<i64>,
}

/// Build grátis: sem execução nem agendador, nada a contar.
fn preset_run_infos(presets: &[LaunchPreset]) -> Vec<PresetRunInfo> {
    presets.iter().map(|_| PresetRunInfo::default()).collect()
}

/// Build grátis: não há execução para esquecer.
fn forget_preset_run(_preset_id: &str) {}

/// O que a tela mostra de cada preset: ele, a próxima abertura/fechamento e
/// quantos clientes da última execução ainda estão abertos.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct LaunchPresetView {
    #[serde(flatten)]
    preset: LaunchPreset,
    next_open_at: Option<i64>,
    next_close_at: Option<i64>,
    open_clients: usize,
    /// As contas desses clientes: a tela pergunta antes de fechar, nomeando-as.
    open_user_ids: Vec<i64>,
}

#[tauri::command]
fn get_launch_presets(store: tauri::State<'_, LaunchPresetStore>) -> Result<Vec<LaunchPresetView>, String> {
    let presets = store.list()?;
    let infos = preset_run_infos(&presets);
    Ok(presets
        .into_iter()
        .zip(infos)
        .map(|(preset, info)| LaunchPresetView {
            next_open_at: info.next_open_at,
            next_close_at: info.next_close_at,
            open_clients: info.open_user_ids.len(),
            open_user_ids: info.open_user_ids,
            preset,
        })
        .collect())
}

/// O horário que vai ser gravado. Agendar é PRO (`launch_presets`): a build
/// PRO grava o que veio da tela; a grátis grava o que **já estava salvo** — nem
/// horário novo, nem apaga o antigo (quem agendou na PRO e abriu a grátis volta
/// para a PRO com o horário igual).
fn preset_schedule_to_save(
    incoming: Option<PresetSchedule>,
    stored: Option<PresetSchedule>,
    can_schedule: bool,
) -> Option<PresetSchedule> {
    if can_schedule {
        incoming
    } else {
        stored
    }
}

/// Salvar um preset (o corpo do comando, testável sem janela).
fn save_preset_in(
    store: &LaunchPresetStore,
    mut preset: LaunchPreset,
    can_schedule: bool,
    now_ms: i64,
) -> Result<LaunchPreset, String> {
    if !can_schedule {
        let stored = if preset.id.is_empty() { None } else { store.get(&preset.id)? };
        preset.schedule = preset_schedule_to_save(preset.schedule.take(), stored.and_then(|p| p.schedule), false);
    }
    store.upsert(preset, now_ms)
}

#[tauri::command]
fn save_launch_preset(
    app: tauri::AppHandle,
    store: tauri::State<'_, LaunchPresetStore>,
    preset: LaunchPreset,
) -> Result<LaunchPreset, String> {
    // Agendar é PRO: segue a licença, não a build (no modo grátis da build PRO
    // o agendamento guardado fica como está e não é trocado).
    let saved = save_preset_in(store.inner(), preset, crate::license::is_pro_active(), chrono::Utc::now().timestamp_millis())?;
    // O submenu "Launch preset" da bandeja (PRO) segue a lista.
    refresh_tray_menu(&app);
    Ok(saved)
}

#[tauri::command]
fn delete_launch_preset(
    app: tauri::AppHandle,
    store: tauri::State<'_, LaunchPresetStore>,
    id: String,
) -> Result<bool, String> {
    let deleted = store.delete(&id)?;
    // Esquece a execução: um preset apagado não fecha mais nada.
    forget_preset_run(&id);
    refresh_tray_menu(&app);
    Ok(deleted)
}

#[cfg(test)]
mod launch_preset_command_tests {
    use super::*;

    struct TempFile(std::path::PathBuf);
    impl TempFile {
        fn new(tag: &str) -> Self {
            let nanos = crate::unix_nanos();
            TempFile(std::env::temp_dir().join(format!("ram-presetcmd-{tag}-{}-{nanos}.json", std::process::id())))
        }
    }
    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
            let _ = std::fs::remove_file(self.0.with_extension("json.bak"));
        }
    }

    fn schedule(open_at: &str) -> PresetSchedule {
        PresetSchedule {
            open_enabled: true,
            open_at: open_at.into(),
            days: vec![0, 1, 2, 3, 4],
            close_enabled: true,
            close_at: "18:00".into(),
        }
    }

    fn preset(name: &str) -> LaunchPreset {
        LaunchPreset { name: name.into(), user_ids: vec![1, 2], place_id: 920587237, ..Default::default() }
    }

    #[test]
    fn the_view_names_the_accounts_whose_windows_are_still_open() {
        // A tela pergunta antes de fechar e lista essas contas (`openUserIds`).
        let view = LaunchPresetView {
            preset: LaunchPreset { id: "p".into(), name: "Farm".into(), ..Default::default() },
            next_open_at: None,
            next_close_at: None,
            open_clients: 2,
            open_user_ids: vec![1, 2],
        };
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["openClients"], 2);
        assert_eq!(json["openUserIds"], serde_json::json!([1, 2]));
        assert_eq!(json["name"], "Farm");
    }

    #[test]
    fn the_free_build_saves_the_schedule_that_was_already_saved() {
        // PRO: o que veio da tela.
        assert_eq!(preset_schedule_to_save(None, Some(schedule("08:00")), true), None);
        assert_eq!(preset_schedule_to_save(Some(schedule("09:00")), None, true), Some(schedule("09:00")));
        // Grátis: o do arquivo, venha o que vier.
        assert_eq!(preset_schedule_to_save(None, Some(schedule("08:00")), false), Some(schedule("08:00")));
        assert_eq!(preset_schedule_to_save(Some(schedule("09:00")), None, false), None);
    }

    /// Agendado pela PRO, editado e salvo pela grátis (nome mudou, a tela mandou
    /// o horário vazio): o horário continua no arquivo, igual.
    #[test]
    fn saving_from_the_free_build_never_drops_a_saved_schedule() {
        let file = TempFile::new("keep");
        let store = LaunchPresetStore::new(file.0.clone());
        let saved = save_preset_in(&store, LaunchPreset { schedule: Some(schedule("08:00")), ..preset("Farm") }, true, 1).unwrap();
        assert_eq!(saved.schedule, Some(schedule("08:00")));

        let edited = LaunchPreset { name: "Evening farm".into(), schedule: None, ..saved.clone() };
        let again = save_preset_in(&store, edited, false, 2).unwrap();
        assert_eq!(again.name, "Evening farm");
        assert_eq!(again.schedule, Some(schedule("08:00")));
        assert_eq!(store.get(&saved.id).unwrap().unwrap().schedule, Some(schedule("08:00")));

        // Nem um horário novo vindo da tela entra pela grátis.
        let sneaky = LaunchPreset { schedule: Some(schedule("23:00")), ..again.clone() };
        assert_eq!(save_preset_in(&store, sneaky, false, 3).unwrap().schedule, Some(schedule("08:00")));
        // Preset novo pela grátis: sem horário.
        let fresh = save_preset_in(&store, LaunchPreset { schedule: Some(schedule("07:00")), ..preset("Night") }, false, 4).unwrap();
        assert_eq!(fresh.schedule, None);
        // A PRO de novo: grava o que a tela mandar.
        let pro = LaunchPreset { schedule: Some(schedule("10:00")), ..again };
        assert_eq!(save_preset_in(&store, pro, true, 5).unwrap().schedule, Some(schedule("10:00")));
    }

    /// Build grátis: sem próxima abertura/fechamento nem janelas abertas, mesmo
    /// com horário salvo.
    #[test]
    fn the_free_build_reports_no_next_run_and_no_open_windows() {
        let presets = [LaunchPreset { id: "p".into(), schedule: Some(schedule("08:00")), ..preset("Farm") }];
        assert_eq!(preset_run_infos(&presets), vec![PresetRunInfo::default()]);
    }

    /// O comando de salvar só deixa agendar com a licença PRO valendo (na
    /// grátis, nunca): no modo grátis da build PRO (servidor de licenças fora do
    /// ar; fiscalização v3, 10.2) a build é PRO, mas agendar não.
    #[test]
    fn the_save_command_lets_only_a_valid_pro_license_schedule() {
        let source = include_str!("launch_presets.rs");
        let body = source.split("fn save_launch_preset(").nth(1).unwrap_or_default();
        assert!(body.contains("save_preset_in(store.inner(), preset, crate::license::is_pro_active(),"));
    }
}

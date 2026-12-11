// A lista de FastFlags que o Roblox aceita, em uso agora (a lida do Roblox, a
// do cache ou a fixa do app) — para a tela mostrar e avisar o que fica de fora.
// A consulta mora em `api/fastflag_allowlist.rs`; as duas builds.

#[tauri::command]
fn get_fastflag_allowlist() -> api::fastflag_allowlist::AllowlistSnapshot {
    #[cfg(windows)]
    let builtin: &[&str] = platform::windows::WINDOWS_FASTFLAG_ALLOWLIST;
    #[cfg(not(windows))]
    let builtin: &[&str] = &[];
    api::fastflag_allowlist::snapshot(builtin)
}

/// Uma entrada que o launch deixaria de fora (`reason`: `notAllowlisted`,
/// `invalidValue` ou `unreadable`).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewDroppedFlag {
    pub name: String,
    pub reason: String,
}

/// O que o launch faria com um texto de FastFlags, entrada por entrada.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FastFlagsPreview {
    pub accepted: Vec<String>,
    pub dropped: Vec<PreviewDroppedFlag>,
    pub duplicates: Vec<String>,
    pub fatal: Option<String>,
}

/// A leitura tolerante do launch (`read_allowlisted_fast_flags`) para os editores
/// de FastFlags avisarem, ao digitar, o que fica e o que cai: a mesma leitura e
/// a mesma lista do Roblox do launch, nunca uma cópia na tela.
#[tauri::command]
fn preview_fast_flags(raw: String) -> FastFlagsPreview {
    fast_flags_preview(&raw)
}

#[cfg(windows)]
pub(crate) fn fast_flags_preview(raw: &str) -> FastFlagsPreview {
    let read = platform::windows::read_allowlisted_fast_flags(raw);
    FastFlagsPreview {
        accepted: read.accepted.keys().cloned().collect(),
        dropped: read
            .dropped
            .into_iter()
            .map(|d| PreviewDroppedFlag { name: d.name, reason: d.reason.code().to_string() })
            .collect(),
        duplicates: read.duplicates,
        fatal: read.fatal,
    }
}

/// Sem Windows não há FastFlags do Roblox para ler.
#[cfg(not(windows))]
pub(crate) fn fast_flags_preview(_raw: &str) -> FastFlagsPreview {
    FastFlagsPreview::default()
}

#[cfg(all(test, windows))]
mod fast_flags_preview_tests {
    use super::*;

    #[test]
    fn the_preview_lists_what_the_launch_keeps_and_drops() {
        let preview = fast_flags_preview(
            r#"{"FFlagDebugSkyGray": "True", "DFIntTaskSchedulerTargetFps": 30, "DFFlagDisableDPIScale": tru}"#,
        );
        assert_eq!(preview.accepted, vec!["FFlagDebugSkyGray".to_string()]);
        let mut dropped: Vec<(&str, &str)> =
            preview.dropped.iter().map(|d| (d.name.as_str(), d.reason.as_str())).collect();
        dropped.sort();
        assert_eq!(
            dropped,
            vec![("DFFlagDisableDPIScale", "invalidValue"), ("DFIntTaskSchedulerTargetFps", "notAllowlisted")]
        );
        assert_eq!(preview.fatal, None);
    }
}

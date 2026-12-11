// Settings › Checks and cleanup, cartão "Roblox client" (RAM+, onda 5): a
// build de produção que o launch abriria, se há atualização, e baixá-la antes
// do launch precisar. Usa o mesmo download do launch (`install_player_build`):
// os pacotes vão para uma pasta **nova** `Versions\<hash novo>`, sob a mesma
// trava (`BUILD_INSTALL_LOCK`). Nunca grava o canal, nunca roda o instalador do
// Roblox. Com a build atual pronta não baixa nada; a única pasta existente que
// muda é uma incompleta da mesma build (sem o exe), trocada pelo
// `swap_into_place` de versions.rs exatamente como o launch faz.
//
// "Reinstalar" ficou de fora de propósito: reinstalar a build atual troca a
// pasta dela por rename, e um launch que começasse no meio (o caminho `Use` do
// launch não pega a trava) acharia a pasta fora do lugar — contra a regra nº 1.
// Uma pasta quebrada (`build_folder_ready` falso) já é baixada de novo pelo
// próprio launch.

/// O estado do cartão.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RobloxClientCard {
    /// A build de produção atual (`None` = não deu para perguntar ao Roblox).
    pub current: Option<String>,
    /// A build mais nova pronta na pasta do app (`%LOCALAPPDATA%\Roblox\Versions`).
    pub installed: Option<String>,
    /// `upToDate`, `updateAvailable`, `missing` (nada instalado) ou `unknown`.
    pub state: &'static str,
}

/// A decisão pura do cartão. `installed` vem da mais nova para a mais antiga.
pub fn client_card_state(current: Option<&str>, installed: &[String]) -> RobloxClientCard {
    let newest = installed.first().cloned();
    let state = match current {
        Some(version) if installed.iter().any(|i| i == version) => "upToDate",
        Some(_) if installed.is_empty() => "missing",
        Some(_) => "updateAvailable",
        None if installed.is_empty() => "missing",
        None => "unknown",
    };
    // Com a atual instalada, é ela que aparece (não a mais nova por data).
    let installed_shown = match (current, state) {
        (Some(version), "upToDate") => Some(version.to_string()),
        _ => newest,
    };
    RobloxClientCard { current: current.map(str::to_string), installed: installed_shown, state }
}

/// O cartão agora (pergunta a build atual ao Roblox, com o cache do launch).
pub async fn roblox_client_card() -> RobloxClientCard {
    let current = build_version_for_channel(PRODUCTION_CHANNEL).await;
    let installed = roblox_versions_dir()
        .map(|dir| installed_builds_newest_first(&dir))
        .unwrap_or_default();
    client_card_state(current.as_deref(), &installed)
}

/// Baixa a build de produção atual para a pasta nova dela, se ainda não está
/// lá. `Ok(false)` = já estava instalada (nada baixado).
pub async fn download_current_roblox_build() -> Result<bool, String> {
    let Some(current) = build_version_for_channel(PRODUCTION_CHANNEL).await else {
        return Err("Couldn't ask Roblox which build is current. Try again in a moment.".to_string());
    };
    if installed_player_exe(&current).is_some() {
        return Ok(false);
    }
    match install_player_build(PRODUCTION_CHANNEL, &current).await {
        Some(_) => Ok(true),
        None => Err("The Roblox download failed. Launches still download it on their own when needed.".to_string()),
    }
}

#[cfg(test)]
mod roblox_client_card_tests {
    use super::*;

    fn builds(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    #[test]
    fn the_current_build_installed_is_up_to_date() {
        let card = client_card_state(Some("version-b"), &builds(&["version-c", "version-b"]));
        assert_eq!(card.state, "upToDate");
        assert_eq!(card.installed.as_deref(), Some("version-b"));
    }

    #[test]
    fn a_newer_current_build_is_an_update() {
        let card = client_card_state(Some("version-new"), &builds(&["version-old"]));
        assert_eq!(card.state, "updateAvailable");
        assert_eq!(card.installed.as_deref(), Some("version-old"));
        assert_eq!(card.current.as_deref(), Some("version-new"));
    }

    #[test]
    fn nothing_installed_is_missing_and_no_answer_is_unknown() {
        assert_eq!(client_card_state(Some("version-a"), &[]).state, "missing");
        assert_eq!(client_card_state(None, &[]).state, "missing");
        assert_eq!(client_card_state(None, &builds(&["version-a"])).state, "unknown");
    }

    #[test]
    fn the_card_code_never_touches_the_channel_the_installer_or_an_existing_folder() {
        let source = include_str!("roblox_client_card.rs");
        let code: String = source
            .lines()
            .take_while(|l| !l.starts_with("#[cfg(test)]"))
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for forbidden in [
            "set_player_channel",
            "RegSetValue",
            "RobloxPlayerInstaller",
            "roblox-player:",
            "install_build_to_dir",
            "remove_dir",
            "rename(",
        ] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}

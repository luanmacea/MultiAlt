// O "quem entrou por último" do Roblox em `%LOCALAPPDATA%\Roblox\LocalStorage\
// appStorage.json` (ideia 63). Todo cliente do PC lê e grava esse arquivo; um
// cliente novo começa com o que o anterior deixou lá (o nome e a lista de
// contas do seletor), e é isso que aparece no captcha com o nome de outra
// conta. Antes do launch, sem nenhum cliente aberto, o app tira só as chaves
// de conta — o resto do arquivo (configurações do app do Roblox) fica.
// Ver docs/features/isolation.md ("Login do Roblox no appStorage.json").

/// As chaves de conta do `appStorage.json`. Conferidas no arquivo real deste
/// PC (14/11/2026): `UserId`, `Username`, `DisplayName`, `CredentialValue` (o
/// nome digitado no login, igual ao `Username`), `PreviousAccountsList` (o
/// seletor de contas, por user id) e `AccountBlob` (vazio aqui). A
/// `AccountSwitcherMetadataMap` não existe neste arquivo; vem da lista do
/// AltDeck (`SignInIsolation.cs`), que tira as mesmas.
pub const APP_STORAGE_SIGN_IN_KEYS: &[&str] = &[
    "UserId",
    "Username",
    "DisplayName",
    "CredentialValue",
    "PreviousAccountsList",
    "AccountBlob",
    "AccountSwitcherMetadataMap",
];

/// O arquivo sem as chaves de conta, e quantas saíram. `None` quando não é um
/// objeto JSON (arquivo pego no meio da gravação por um cliente): não mexe.
pub fn strip_app_storage_sign_in(text: &str) -> Option<(String, usize)> {
    let mut value: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let object = value.as_object_mut()?;
    let removed = APP_STORAGE_SIGN_IN_KEYS
        .iter()
        .filter(|key| object.remove(**key).is_some())
        .count();
    if removed == 0 {
        return Some((text.to_string(), 0));
    }
    let out = serde_json::to_string(&value).ok()?;
    Some((out, removed))
}

pub fn app_storage_path() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(local).join("Roblox").join("LocalStorage").join("appStorage.json"))
}

/// Tira as chaves de conta do arquivo em `path`. Grava num temporário ao lado
/// e troca (nunca deixa o arquivo pela metade). Devolve quantas chaves saíram;
/// arquivo ausente ou ilegível = 0, sem erro.
pub fn clear_app_storage_sign_in_at(path: &std::path::Path) -> Result<usize, String> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Ok(0);
    };
    let Some((out, removed)) = strip_app_storage_sign_in(&text) else {
        return Ok(0);
    };
    if removed == 0 {
        return Ok(0);
    }
    let tmp = path.with_extension("json.multialt.tmp");
    std::fs::write(&tmp, out).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Could not replace {}: {e}", path.display())
    })?;
    Ok(removed)
}

/// Algum processo do Roblox que lê ou grava o `appStorage.json` está aberto?
/// Cliente (`RobloxPlayerBeta.exe`) ou o instalador/launcher. O crash handler
/// sozinho é sobra (a mesma regra do isolamento) e não conta.
pub fn roblox_sign_in_state_in_use() -> bool {
    !get_roblox_pids().is_empty() || !find_roblox_installers().is_empty()
}

#[cfg(test)]
mod win_app_storage_tests {
    use super::*;

    #[test]
    fn only_the_account_keys_leave_the_file() {
        let text = r#"{"UserId":"75444209","Username":"alt1","DisplayName":"Alt","CredentialValue":"alt1","PreviousAccountsList":"{\"1\":{}}","AccountBlob":"","RobloxLocaleId":"en_us","AppConfiguration":"{}","BrowserTrackerId":"123"}"#;
        let (out, removed) = strip_app_storage_sign_in(text).unwrap();
        assert_eq!(removed, 6);
        let value: serde_json::Value = serde_json::from_str(&out).unwrap();
        let object = value.as_object().unwrap();
        for key in APP_STORAGE_SIGN_IN_KEYS {
            assert!(!object.contains_key(*key), "{key} should be gone");
        }
        assert_eq!(object["RobloxLocaleId"], "en_us");
        assert_eq!(object["AppConfiguration"], "{}");
        assert_eq!(object["BrowserTrackerId"], "123");
    }

    #[test]
    fn a_file_without_account_keys_is_left_as_it_is() {
        let text = r#"{"RobloxLocaleId":"en_us"}"#;
        assert_eq!(strip_app_storage_sign_in(text), Some((text.to_string(), 0)));
    }

    #[test]
    fn a_half_written_file_is_never_touched() {
        assert_eq!(strip_app_storage_sign_in(r#"{"UserId":"1","Us"#), None);
        assert_eq!(strip_app_storage_sign_in("[1,2]"), None);
        assert_eq!(strip_app_storage_sign_in(""), None);
    }

    #[test]
    fn the_file_on_disk_is_rewritten_whole_and_a_missing_one_is_fine() {
        let dir = std::env::temp_dir().join(format!("multialt-appstorage-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("appStorage.json");
        assert_eq!(clear_app_storage_sign_in_at(&path), Ok(0), "missing file");
        std::fs::write(&path, r#"{"UserId":"1","Username":"a","MinimizeToTray":"false"}"#).unwrap();
        assert_eq!(clear_app_storage_sign_in_at(&path), Ok(2));
        let after: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(after, serde_json::json!({ "MinimizeToTray": "false" }));
        assert!(!path.with_extension("json.multialt.tmp").exists());
        assert_eq!(clear_app_storage_sign_in_at(&path), Ok(0), "second pass has nothing to do");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

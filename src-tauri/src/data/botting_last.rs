//! A última configuração com que o Auto Rejoin foi ligado no PC (`RAMAutoRejoin.json`).
//!
//! Existe para o celular (decisão Q10, 09/12/2026): o celular liga o Auto Rejoin
//! **só** com o que ficou salvo aqui, e nada de lugar, intervalo ou papel vem
//! dele. Quem grava é o próprio `start_botting_mode` quando o início deu certo,
//! no PC ou pelo celular (o mesmo comando; o celular só reaproveita o que já
//! estava). Não entra no backup (é estado de uso, como o `RAMReconnect.json`);
//! sai na desinstalação (`OTHER_DATA_NAMES`).
//!
//! O arquivo guarda o Job ID cru (pode ser `vip:<código>`): fica só no PC e
//! **nunca** sai para o celular.

use serde::{Deserialize, Serialize};
use std::path::Path;

pub const FILE_NAME: &str = "RAMAutoRejoin.json";
const MAX_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedRejoin {
    pub user_ids: Vec<i64>,
    /// As principais (não são reiniciadas pelo ciclo).
    pub player_user_ids: Vec<i64>,
    pub place_id: i64,
    pub job_id: String,
    pub launch_data: String,
    pub interval_minutes: i64,
    pub interval_max_minutes: i64,
    pub launch_delay_seconds: i64,
    pub launch_delay_max_seconds: i64,
    pub player_grace_minutes: i64,
    pub adopt_running: bool,
}

impl SavedRejoin {
    /// Uma configuração só serve se der para ligar: contas, sem repetição, e as principais dentro delas.
    pub fn is_usable(&self) -> bool {
        let mut seen = std::collections::HashSet::new();
        !self.user_ids.is_empty()
            && self.user_ids.iter().all(|id| *id > 0 && seen.insert(*id))
            && self.player_user_ids.iter().all(|id| self.user_ids.contains(id))
            && self.place_id > 0
    }
}

/// Lê a configuração salva. Arquivo ausente, grande demais, ilegível ou que não
/// serve = `None` (o celular fica com o botão desligado; nada é inventado).
pub fn load(dir: &Path) -> Option<SavedRejoin> {
    let path = dir.join(FILE_NAME);
    if std::fs::metadata(&path).ok()?.len() > MAX_BYTES {
        return None;
    }
    let saved: SavedRejoin = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    saved.is_usable().then_some(saved)
}

/// Grava (temporário + troca). Falhar não atrapalha o início: é só o atalho do celular.
pub fn save(dir: &Path, saved: &SavedRejoin) {
    if !saved.is_usable() {
        return;
    }
    let path = dir.join(FILE_NAME);
    if let Ok(text) = serde_json::to_string(saved) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = crate::data::versions::atomic_replace(&tmp, &path);
        }
    }
}

#[cfg(test)]
mod botting_last_tests {
    use super::*;

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("mpr-rejoin-last-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn sample() -> SavedRejoin {
        SavedRejoin {
            user_ids: vec![1, 2, 3],
            player_user_ids: vec![1],
            place_id: 920587237,
            job_id: "vip:abc".into(),
            launch_data: String::new(),
            interval_minutes: 30,
            interval_max_minutes: 0,
            launch_delay_seconds: 15,
            launch_delay_max_seconds: 0,
            player_grace_minutes: 5,
            adopt_running: false,
        }
    }

    #[test]
    fn with_nothing_saved_there_is_no_configuration() {
        assert_eq!(load(&dir("empty")), None);
    }

    #[test]
    fn the_configuration_survives_a_restart() {
        let d = dir("restart");
        save(&d, &sample());
        // "Reiniciar" = ler de novo do disco, sem nada em memória.
        assert_eq!(load(&d), Some(sample()));
        let mut newer = sample();
        newer.user_ids.push(9);
        save(&d, &newer);
        assert_eq!(load(&d), Some(newer), "the last start wins");
    }

    #[test]
    fn a_broken_or_unusable_file_is_no_configuration() {
        let d = dir("broken");
        std::fs::write(d.join(FILE_NAME), "{ not json").unwrap();
        assert_eq!(load(&d), None);
        let mut bad = sample();
        bad.player_user_ids = vec![99];
        std::fs::write(d.join(FILE_NAME), serde_json::to_string(&bad).unwrap()).unwrap();
        assert_eq!(load(&d), None, "a main that is not in the session");
        let mut empty = sample();
        empty.user_ids.clear();
        save(&d, &empty);
        assert_eq!(load(&d), None, "an unusable configuration is never written");
    }
}

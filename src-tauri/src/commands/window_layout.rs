// Posição por conta na grade (lote RAM+, onda 0; docs/features/window-management.md,
// "Posição por conta na grade") e o "desfazer arrumação". Grátis nas duas builds.
//
// As três escolhas moram nos `Fields` da conta (como as outras opções por
// conta). Quem grava é `set_account_window_placement`, que só mexe nessas três
// chaves, dentro do lock da lista (`update_with`): cookie, senha e histórico
// nem passam por aqui. Quem lê é a grade (`grid_excluded_pids` e
// `grid_account_rules`), na hora de arrumar — a fila pode levar minutos.
// A conta e a colocação das janelas moram em `platform/windows/grid_rules.rs`.

/// Vaga fixa na grade, de 1 em diante (vazio = sem vaga).
const GRID_SLOT_FIELD: &str = "GridSlot";
/// `true`: a grade não mexe nesta janela.
const GRID_OUTSIDE_FIELD: &str = "GridOutside";
/// `true`: a janela preenche o monitor dela (sem F11).
const GRID_FILL_FIELD: &str = "GridFill";

/// Maior vaga aceita (a grade nunca passa disso na prática; o resto é lixo).
const MAX_GRID_SLOT: u32 = 99;

/// As escolhas de janela de uma conta, como a tela as vê.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountWindowPlacement {
    /// Vaga fixa, de 1 em diante.
    #[serde(default)]
    slot: Option<u32>,
    #[serde(default)]
    outside_grid: bool,
    #[serde(default)]
    fill: bool,
}

fn field_is_true(fields: &HashMap<String, String>, key: &str) -> bool {
    fields.get(key).is_some_and(|v| v.trim().eq_ignore_ascii_case("true"))
}

/// Lê as escolhas dos campos da conta. Vaga vazia, 0, negativa ou que não é
/// número conta como sem vaga.
fn account_window_placement(fields: &HashMap<String, String>) -> AccountWindowPlacement {
    let slot = fields
        .get(GRID_SLOT_FIELD)
        .and_then(|v| v.trim().parse::<u32>().ok())
        .filter(|n| (1..=MAX_GRID_SLOT).contains(n));
    AccountWindowPlacement {
        slot,
        outside_grid: field_is_true(fields, GRID_OUTSIDE_FIELD),
        fill: field_is_true(fields, GRID_FILL_FIELD),
    }
}

/// Grava as escolhas nos campos. O padrão (sem vaga, desligado) apaga a chave,
/// para a conta sem escolha nenhuma ficar como era. Só estas três chaves.
fn write_window_placement(fields: &mut HashMap<String, String>, placement: AccountWindowPlacement) {
    match placement.slot.filter(|n| (1..=MAX_GRID_SLOT).contains(n)) {
        Some(n) => {
            fields.insert(GRID_SLOT_FIELD.to_string(), n.to_string());
        }
        None => {
            fields.remove(GRID_SLOT_FIELD);
        }
    }
    for (key, on) in [(GRID_OUTSIDE_FIELD, placement.outside_grid), (GRID_FILL_FIELD, placement.fill)] {
        if on {
            fields.insert(key.to_string(), "true".to_string());
        } else {
            fields.remove(key);
        }
    }
}

/// As escolhas dos clientes abertos, por PID. "Fora da grade" vence
/// "preencher" (fora é "não mexa"), e as duas deixam a vaga fixa sem efeito.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct GridPrefsByPid {
    /// Fora da grade (a grade nem as conta).
    outside: HashSet<u32>,
    /// Preenchem o monitor (e, para a grade, também ficam de fora).
    fill: HashSet<u32>,
    /// PID → vaga fixa.
    fixed: HashMap<u32, usize>,
}

/// `tracked`: pares `(user_id, pid)` do tracker. Conta que não está mais na
/// lista não tem escolha nenhuma (entra na grade como qualquer janela).
fn grid_prefs_by_pid(tracked: &[(i64, u32)], fields_by_user: &HashMap<i64, HashMap<String, String>>) -> GridPrefsByPid {
    let mut out = GridPrefsByPid::default();
    for (user_id, pid) in tracked {
        let Some(fields) = fields_by_user.get(user_id) else {
            continue;
        };
        let p = account_window_placement(fields);
        if p.outside_grid {
            out.outside.insert(*pid);
        } else if p.fill {
            out.fill.insert(*pid);
        } else if let Some(n) = p.slot {
            out.fixed.insert(*pid, n as usize);
        }
    }
    out
}

/// As escolhas dos clientes abertos agora.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn current_grid_prefs(accounts: &AccountStore) -> GridPrefsByPid {
    #[cfg(target_os = "windows")]
    let tracked: Vec<(i64, u32)> = platform::windows::tracker()
        .get_all()
        .into_iter()
        .map(|p| (p.user_id, p.pid))
        .collect();
    #[cfg(not(target_os = "windows"))]
    let tracked: Vec<(i64, u32)> = Vec::new();
    let fields_by_user: HashMap<i64, HashMap<String, String>> = accounts
        .get_all()
        .unwrap_or_default()
        .into_iter()
        .map(|a| (a.user_id, a.fields))
        .collect();
    grid_prefs_by_pid(&tracked, &fields_by_user)
}

/// Vaga fixa e "preencher" para a grade (os de fora vão em `grid_excluded_pids`).
#[cfg(target_os = "windows")]
pub(crate) fn grid_account_rules(accounts: &AccountStore) -> platform::windows::GridAccountRules {
    let prefs = current_grid_prefs(accounts);
    platform::windows::GridAccountRules { fixed_slots: prefs.fixed, fill: prefs.fill }
}

/// Os PIDs que a grade não arruma por escolha da conta (fora da grade ou
/// preenchendo o monitor).
#[cfg(target_os = "windows")]
pub(crate) fn grid_pids_kept_out_by_choice(accounts: &AccountStore) -> HashSet<u32> {
    let prefs = current_grid_prefs(accounts);
    prefs.outside.union(&prefs.fill).copied().collect()
}

/// O PID é de uma conta que escolheu ficar fora da grade: o launch não a põe
/// na grade nem a tira de maximizada.
#[cfg(target_os = "windows")]
pub(crate) fn pid_is_outside_grid(accounts: &AccountStore, pid: u32) -> bool {
    current_grid_prefs(accounts).outside.contains(&pid)
}

/// A conta escolheu ficar fora da grade ou preencher o monitor (a janela
/// própria da exceção PRO é contada à parte): usado pelo checkup para contar
/// as de fora.
fn account_kept_out_of_grid_by_choice(fields: &HashMap<String, String>) -> bool {
    let p = account_window_placement(fields);
    p.outside_grid || p.fill
}

/// Grava as escolhas de janela de uma conta (seção Janela do painel da conta).
/// Só mexe nas três chaves; devolve como ficou. Conta que não existe: erro.
#[tauri::command]
fn set_account_window_placement(
    state: tauri::State<'_, AccountStore>,
    user_id: i64,
    placement: AccountWindowPlacement,
) -> Result<AccountWindowPlacement, String> {
    let changed = state
        .update_with(user_id, |account| write_window_placement(&mut account.fields, placement))?
        .ok_or_else(|| "Account not found.".to_string())?;
    Ok(account_window_placement(&changed.fields))
}

/// Devolve as janelas da última "Arrange in grid" ao lugar de antes (uma vez).
/// Janela que fechou é pulada. Nunca ativa janela nem fecha cliente.
#[tauri::command]
fn undo_window_arrange() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        let result = platform::windows::undo_last_arrange();
        serde_json::to_value(result).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Window grid is only supported on Windows.".to_string())
    }
}

/// Há uma arrumação para desfazer (o botão Desfazer fica ativo).
#[tauri::command]
fn window_arrange_undo_available() -> bool {
    #[cfg(target_os = "windows")]
    {
        platform::windows::arrange_undo_available()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// "Bring all to front" da página Windows: toda janela do Roblox vai para a
/// frente, sem ativar nenhuma; a minimizada volta. O jogo em primeiro plano
/// continua com o foco. Nada é fechado, movido ou redimensionado.
#[tauri::command]
fn bring_all_windows_to_front() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        serde_json::to_value(platform::windows::bring_all_roblox_to_front()).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Window grid is only supported on Windows.".to_string())
    }
}

/// "Shrink this window" (seção Janela do painel da conta): encolhe a janela
/// da conta abaixo do mínimo do Roblox, ou a devolve ao tamanho de antes.
/// Devolve o que aconteceu (`shrunk`, `restored`, `unchanged`, `noWindow`,
/// `notNormal`). Nunca fecha nem ativa a janela.
#[tauri::command]
fn set_account_window_shrunk(user_id: i64, shrunk: bool) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        let outcome = match platform::windows::tracker().get_pid(user_id) {
            Some(pid) => platform::windows::set_window_shrunk(pid, shrunk),
            None => platform::windows::ShrinkOutcome::NoWindow,
        };
        serde_json::to_value(outcome).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (user_id, shrunk);
        Err("Window grid is only supported on Windows.".to_string())
    }
}

/// A janela da conta está encolhida agora (o botão mostra "Restore size").
#[tauri::command]
fn account_window_shrunk(user_id: i64) -> bool {
    #[cfg(target_os = "windows")]
    {
        platform::windows::tracker()
            .get_pid(user_id)
            .is_some_and(platform::windows::window_is_shrunk)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = user_id;
        false
    }
}

#[cfg(test)]
mod window_layout_tests {
    use super::*;

    fn fields(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn an_account_without_the_fields_has_no_choice() {
        assert_eq!(account_window_placement(&HashMap::new()), AccountWindowPlacement::default());
    }

    #[test]
    fn the_three_fields_are_read() {
        let f = fields(&[("GridSlot", " 3 "), ("GridOutside", "TRUE"), ("GridFill", "true")]);
        assert_eq!(
            account_window_placement(&f),
            AccountWindowPlacement { slot: Some(3), outside_grid: true, fill: true }
        );
    }

    #[test]
    fn a_bad_slot_means_no_slot() {
        for bad in ["", "0", "-2", "abc", "1.5", "100"] {
            assert_eq!(account_window_placement(&fields(&[("GridSlot", bad)])).slot, None, "{bad:?}");
        }
        assert_eq!(account_window_placement(&fields(&[("GridOutside", "yes")])).outside_grid, false);
    }

    #[test]
    fn writing_the_default_removes_the_keys_and_leaves_the_other_fields() {
        let mut f = fields(&[("GridSlot", "2"), ("GridOutside", "true"), ("GridFill", "true"), ("Note", "hi")]);
        write_window_placement(&mut f, AccountWindowPlacement::default());
        assert_eq!(f, fields(&[("Note", "hi")]));
    }

    #[test]
    fn writing_and_reading_back_round_trips() {
        let mut f = HashMap::new();
        let p = AccountWindowPlacement { slot: Some(7), outside_grid: false, fill: true };
        write_window_placement(&mut f, p);
        assert_eq!(account_window_placement(&f), p);
        assert_eq!(f.get("GridSlot").map(String::as_str), Some("7"));
        assert!(!f.contains_key("GridOutside"));
    }

    #[test]
    fn a_slot_out_of_range_is_not_written() {
        let mut f = fields(&[("GridSlot", "4")]);
        write_window_placement(&mut f, AccountWindowPlacement { slot: Some(0), ..Default::default() });
        assert!(!f.contains_key("GridSlot"));
    }

    #[test]
    fn the_choices_are_mapped_to_the_open_clients_and_outside_beats_fill_and_slot() {
        let by_user: HashMap<i64, HashMap<String, String>> = [
            (1, fields(&[("GridSlot", "2")])),
            (2, fields(&[("GridOutside", "true"), ("GridFill", "true"), ("GridSlot", "1")])),
            (3, fields(&[("GridFill", "true"), ("GridSlot", "4")])),
            (4, HashMap::new()),
        ]
        .into_iter()
        .collect();
        let tracked = [(1, 100), (2, 200), (3, 300), (4, 400), (9, 900)];
        let prefs = grid_prefs_by_pid(&tracked, &by_user);
        assert_eq!(prefs.fixed, [(100, 2)].into_iter().collect());
        assert_eq!(prefs.outside, [200].into_iter().collect());
        assert_eq!(prefs.fill, [300].into_iter().collect());
    }

    #[test]
    fn the_checkup_counts_outside_and_fill_as_kept_out() {
        assert!(account_kept_out_of_grid_by_choice(&fields(&[("GridOutside", "true")])));
        assert!(account_kept_out_of_grid_by_choice(&fields(&[("GridFill", "true")])));
        assert!(!account_kept_out_of_grid_by_choice(&fields(&[("GridSlot", "1")])));
    }

    /// O comando grava só os três campos, pelo `update_with` (nunca o registro
    /// inteiro: cookie e senha não passam por aqui).
    #[test]
    fn the_setter_only_touches_the_three_fields() {
        let src = include_str!("window_layout.rs").replace("\r\n", "\n");
        let start = src.find("fn set_account_window_placement(").expect("command");
        let body = &src[start..start + src[start..].find("\n}\n").expect("end")];
        assert!(body.contains(".update_with(user_id, |account| write_window_placement(&mut account.fields, placement))"));
        for banned in ["password", "security_token", ".update(", "keep_credentials_from"] {
            assert!(!body.contains(banned), "`{banned}` no setter");
        }
    }

    #[test]
    fn the_placement_reaches_the_screen_in_camel_case() {
        let json = serde_json::to_value(AccountWindowPlacement { slot: Some(2), outside_grid: true, fill: false }).unwrap();
        assert_eq!(json, serde_json::json!({ "slot": 2, "outsideGrid": true, "fill": false }));
        let back: AccountWindowPlacement = serde_json::from_value(serde_json::json!({ "slot": null })).unwrap();
        assert_eq!(back, AccountWindowPlacement::default());
    }

    /// Os comandos novos da onda 2 nunca fecham cliente.
    #[test]
    fn the_new_window_commands_never_close_a_client() {
        let src = include_str!("window_layout.rs").replace("
", "
");
        let code = &src[..src.find("mod window_layout_tests").expect("tests")];
        for banned in ["kill", "terminate", "close_client", "WM_CLOSE"] {
            assert!(!code.to_lowercase().contains(&banned.to_lowercase()), "`{banned}`");
        }
    }
}

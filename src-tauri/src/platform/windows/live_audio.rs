// Volume ao vivo por cliente (ideia 20 de docs/ideias-de-outros-gerenciadores.md).
//
// Com `Optimization.MuteBackgroundClients` ligado, os clientes que o app abriu
// ficam mudos, menos o cliente em uso (o mesmo de `focus_follow.rs`). É o
// mixer de volume do Windows (sessões de áudio por processo), com o jogo
// aberto — não mexe no arquivo de configurações do Roblox.
//
// **Atrás da feature `live-audio` do Cargo, só na build PRO** (entra pelo
// `pro`; até 13/11/2026 ia nas duas edições pelo `standard`). A sessão de
// áudio só se alcança por COM (`IAudioSessionManager2`), código nativo novo no
// binário, por isso fica isolada atrás da feature: tirá-la de uma build é
// tirá-la da lista. Na build PRO, licença vencida = opção desligada. Sem a feature este arquivo compila só a decisão (função
// pura, testada) e a opção some da tela (`supportsLiveAudio = false`). Ver
// docs/features/performance.md.
//
// Sem crate novo: o `windows-sys` não traz interfaces COM, então as tabelas de
// métodos usadas (enumerador de dispositivos, dispositivo, gerenciador
// de sessões, sessão, volume simples) estão escritas à mão em `live_audio_com`,
// só com os métodos chamados; o resto é preenchido com `usize` para manter a
// ordem. A feature acrescenta ao `windows-sys` apenas `Win32_System_Com`
// (`CoInitializeEx`, `CoCreateInstance`, `CoUninitialize`).
//
// **O mudo do mixer fica gravado no Windows** (06/12/2026). O Windows guarda o
// volume e o mudo de cada app pela identidade da sessão (caminho do exe +
// GUID de agrupamento), não pelo processo: o próximo `RobloxPlayerBeta.exe` da
// mesma pasta — inclusive o aberto pelo site — nasce com o último valor
// gravado. Só quem abre o stream escapa disso (`AUDCLNT_STREAMFLAGS_NOPERSIST`,
// que o Roblox não usa e que não se liga de fora); `SetMasterVolume` grava do
// mesmo jeito e o volume do dispositivo é de todos os apps. Então não existe
// mudo "sem gravar": o app grava o que mutou em `RAMAudioMutes.json` (pasta de
// dados) **antes** de mutar e desfaz — antes de fechar o cliente, ao desligar,
// ao abrir e ao fechar o app. Cliente nosso que fechou mudo vira "sobra" do
// caminho dele, e o próximo cliente daquele caminho que nascer mudo é
// desmutado.
//
// Regras:
// - **Só clientes que o app abriu** são mutados. Cliente aberto pelo site
//   nunca é mutado; só é **desmutado** se nasceu mudo por herança do nosso
//   mudo (caminho com mudo nosso valendo ou sobra).
// - Sem cliente em uso (nenhum cliente nosso esteve em primeiro plano ainda),
//   ninguém é mutado.
// - O app só desmuta o que ele mesmo mutou: sessão que já estava muda antes de
//   o app mexer é do usuário e fica.
// - Desligar a opção, fechar o cliente pelo app ou fechar o app desmuta tudo
//   que o app mutou. A limpeza roda mesmo com a opção desligada ou a licença
//   vencida, enquanto houver registro.

/// A feature `live-audio` entrou neste binário?
pub(crate) const LIVE_AUDIO_COMPILED: bool = false;

/// Intervalo entre tentativas para um cliente que ainda não tem sessão de
/// áudio (o Roblox só abre a sessão quando o jogo começa a tocar).
const LIVE_AUDIO_RETRY: Duration = Duration::from_secs(5);

/// Com registro de mudo (nosso valendo ou sobra), de quanto em quanto tempo o
/// mixer é relido para pegar cliente que nasceu mudo por herança.
const LIVE_AUDIO_SCAN: Duration = Duration::from_secs(2);

/// Arquivo do registro, na pasta de dados.
const LIVE_AUDIO_RECORD_FILE: &str = "RAMAudioMutes.json";

/// O cliente deve estar mudo? Só se existe cliente em uso e não é ele.
fn desired_mute(pid: u32, active: Option<u32>) -> bool {
    active.is_some_and(|active| active != pid)
}

/// O que mudar: `(pid, mutar?)` para cada cliente nosso cujo estado desejado
/// difere do que o app fez. Ordenado por PID.
fn plan_mute_changes(
    ours: &std::collections::HashSet<u32>,
    active: Option<u32>,
    muted_by_us: &std::collections::HashSet<u32>,
) -> Vec<(u32, bool)> {
    let mut out: Vec<(u32, bool)> = ours
        .iter()
        .filter_map(|&pid| {
            let want = desired_mute(pid, active);
            (want != muted_by_us.contains(&pid)).then_some((pid, want))
        })
        .collect();
    // Mudo nosso num cliente que saiu da lista dos nossos (vivo): desfaz.
    out.extend(
        muted_by_us
            .iter()
            .filter(|pid| !ours.contains(pid))
            .map(|&pid| (pid, false)),
    );
    out.sort_by_key(|(pid, _)| *pid);
    out
}

/// Ao desligar: desmutar exatamente o que o app mutou.
fn plan_unmute_all(muted_by_us: &std::collections::HashSet<u32>) -> Vec<(u32, bool)> {
    let mut out: Vec<(u32, bool)> = muted_by_us.iter().map(|&pid| (pid, false)).collect();
    out.sort_by_key(|(pid, _)| *pid);
    out
}

/// `Optimization.MuteBackgroundClients` (desligado por padrão). Sem a feature
/// no binário é sempre falso. **PRO** (`ProFeature::BackgroundWindows`,
/// 13/11/2026): sem a licença valendo também — e a olhada seguinte desmuta
/// tudo que o app mutou (`live_audio_tick` com a opção desligada).
pub(crate) fn mute_background_enabled(settings: &SettingsStore) -> bool {
    LIVE_AUDIO_COMPILED
        && crate::license::is_pro_active()
        && settings.get_bool("Optimization", "MuteBackgroundClients")
}

// ── O registro do que o app mutou ──────────────────────────────────────────

/// Uma sessão de áudio no mixer. `exe` é o caminho do executável em
/// minúsculas (a mesma chave com que o Windows grava o mudo).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MixerSession {
    pub pid: u32,
    pub exe: String,
    pub muted: bool,
}

/// O que as decisões precisam do Windows. A versão de verdade
/// (`WindowsAudio`) fala com o mixer por COM; os testes usam um dublê e nunca
/// tocam no áudio de verdade.
pub(crate) trait AudioPlatform {
    /// As sessões de áudio de todos os dispositivos de saída.
    fn sessions(&mut self) -> Result<Vec<MixerSession>, String>;
    /// Muda o mudo das sessões de `pid`; devolve quantas mudaram.
    fn set_mute(&mut self, pid: u32, mute: bool) -> Result<usize, String>;
    /// PIDs dos clientes do Roblox vivos.
    fn alive_roblox(&mut self) -> std::collections::HashSet<u32>;
    /// Hora de criação do processo (separa um PID reaproveitado).
    fn created(&mut self, pid: u32) -> Option<i64>;
    fn exe_exists(&mut self, exe: &str) -> bool;
    /// Grava o registro (arquivo some quando fica vazio).
    fn save(&mut self, record: &MuteRecord);
}

/// Um cliente que o app mutou.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct HeldMute {
    pub pid: u32,
    #[serde(default)]
    pub created: Option<i64>,
    pub exe: String,
}

/// O que fica em `RAMAudioMutes.json`.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct MuteRecord {
    /// Clientes mutados pelo app (mudo nosso valendo).
    #[serde(default)]
    pub held: Vec<HeldMute>,
    /// Caminhos de exe cujo último mudo gravado no Windows é nosso (o cliente
    /// fechou mudo antes de o app desfazer).
    #[serde(default)]
    pub leftovers: Vec<String>,
}

impl MuteRecord {
    fn is_empty(&self) -> bool {
        self.held.is_empty() && self.leftovers.is_empty()
    }

    fn holds(&self, pid: u32) -> bool {
        self.held.iter().any(|h| h.pid == pid)
    }

    fn held_pids(&self) -> std::collections::HashSet<u32> {
        self.held.iter().map(|h| h.pid).collect()
    }

    /// O mudo gravado no Windows para este caminho pode ser nosso.
    fn path_is_ours(&self, exe: &str) -> bool {
        self.held.iter().any(|h| h.exe == exe) || self.leftovers.iter().any(|l| l == exe)
    }

    fn add_leftover(&mut self, exe: &str) {
        if !self.leftovers.iter().any(|l| l == exe) {
            self.leftovers.push(exe.to_string());
        }
    }
}

#[derive(Default)]
struct LiveAudioState {
    record: MuteRecord,
    loaded: bool,
    /// Clientes nossos que já estavam mudos antes de o app mexer: do usuário.
    user_muted: std::collections::HashSet<u32>,
    /// PIDs cujas sessões já foram vistas (o resto é "recém-nascido").
    seen: std::collections::HashSet<u32>,
    /// O mixer já foi lido desde que o registro foi carregado.
    first_scan_done: bool,
    last_active: Option<u32>,
    last_ours: Vec<u32>,
    next_retry: Option<Instant>,
    next_scan: Option<Instant>,
}

impl LiveAudioState {
    /// Carrega o registro gravado (na primeira olhada desde que o app abriu).
    /// Caminho que não existe mais (o Roblox atualizou e a pasta da versão
    /// sumiu) sai do registro: nenhum cliente nasce dali.
    fn load(&mut self, p: &mut dyn AudioPlatform, mut record: MuteRecord) {
        for h in &mut record.held {
            h.exe = h.exe.to_lowercase();
        }
        for l in &mut record.leftovers {
            *l = l.to_lowercase();
        }
        let before = record.clone();
        record.held.retain(|h| p.exe_exists(&h.exe));
        record.leftovers.retain(|l| p.exe_exists(l));
        record.leftovers.dedup();
        if record != before {
            p.save(&record);
        }
        self.record = record;
        self.seen.clear();
        self.first_scan_done = false;
        self.loaded = true;
    }

    fn reset_tracking(&mut self) {
        self.last_active = None;
        self.last_ours.clear();
        self.next_retry = None;
        self.next_scan = None;
    }

    /// Uma olhada. `enabled` = a opção (com licença); a limpeza do registro
    /// roda com ela desligada também.
    fn step(
        &mut self,
        p: &mut dyn AudioPlatform,
        enabled: bool,
        ours: &std::collections::HashSet<u32>,
        active: Option<u32>,
        now: Instant,
    ) {
        self.user_muted.retain(|pid| ours.contains(pid));
        if !enabled && self.record.is_empty() {
            self.reset_tracking();
            return;
        }

        let alive = p.alive_roblox();
        self.seen.retain(|pid| alive.contains(pid));

        // Cliente mutado por nós que não existe mais (ou PID reaproveitado).
        let mut gone = Vec::new();
        let mut i = 0;
        while i < self.record.held.len() {
            let h = &self.record.held[i];
            let is_gone =
                !alive.contains(&h.pid) || (h.created.is_some() && p.created(h.pid) != h.created);
            if is_gone {
                gone.push(self.record.held.remove(i));
            } else {
                i += 1;
            }
        }

        let held = self.record.held_pids();
        let plan = if enabled {
            let mut candidates = ours.clone();
            candidates.retain(|pid| !self.user_muted.contains(pid));
            plan_mute_changes(&candidates, active, &held)
        } else {
            plan_unmute_all(&held)
        };

        let mut ours_sorted: Vec<u32> = ours.iter().copied().collect();
        ours_sorted.sort_unstable();
        let something_moved = self.last_active != active || self.last_ours != ours_sorted;
        let retry_due = self.next_retry.is_some_and(|at| now >= at);
        let scan_due = self.next_scan.map_or(true, |at| now >= at);
        self.last_active = active;
        self.last_ours = ours_sorted;

        let must_scan = !gone.is_empty()
            || (!plan.is_empty() && (something_moved || retry_due))
            || (!self.record.is_empty() && scan_due);
        if !must_scan {
            if plan.is_empty() {
                self.next_retry = None;
            }
            return;
        }

        let sessions = match p.sessions() {
            Ok(sessions) => sessions,
            Err(err) => {
                eprintln!("[audio] {err}");
                if !gone.is_empty() {
                    for g in &gone {
                        self.record.add_leftover(&g.exe);
                    }
                    p.save(&self.record);
                }
                self.next_retry = Some(now + LIVE_AUDIO_RETRY);
                self.next_scan = Some(now + LIVE_AUDIO_SCAN);
                return;
            }
        };
        let mut dirty = !gone.is_empty();

        // O mudo gravado do caminho de quem fechou mudo é nosso — a não ser
        // que um cliente já visto daquele caminho esteja mudo pelo usuário.
        for g in &gone {
            let user_mute_on_path = sessions.iter().any(|s| {
                s.exe == g.exe && s.muted && self.seen.contains(&s.pid) && !self.record.holds(s.pid)
            });
            if !user_mute_on_path {
                self.record.add_leftover(&g.exe);
            }
        }

        // Recém-nascidos: quem nasceu mudo num caminho com mudo nosso herdou.
        // Na primeira leitura depois de abrir o app, quem já estava aberto não
        // é recém-nascido: só regrava o valor do caminho se o desmutarmos.
        let first_scan = !self.first_scan_done;
        self.first_scan_done = true;
        let mut newborn_paths: Vec<String> = Vec::new();
        let mut newborn_pids: std::collections::HashSet<u32> = std::collections::HashSet::new();
        for s in &sessions {
            if !alive.contains(&s.pid) {
                continue;
            }
            // Um processo pode ter uma sessão por dispositivo de saída.
            let first_time = !self.seen.contains(&s.pid) || newborn_pids.contains(&s.pid);
            if !first_time {
                continue;
            }
            self.seen.insert(s.pid);
            newborn_pids.insert(s.pid);
            if !first_scan && !newborn_paths.contains(&s.exe) {
                newborn_paths.push(s.exe.clone());
            }
            if s.muted && self.record.path_is_ours(&s.exe) && !self.record.holds(s.pid) {
                let wanted = enabled
                    && ours.contains(&s.pid)
                    && !self.user_muted.contains(&s.pid)
                    && desired_mute(s.pid, active);
                if wanted {
                    // Mudo herdado que queremos mesmo: passa a ser nosso.
                    let created = p.created(s.pid);
                    self.record.held.push(HeldMute { pid: s.pid, created, exe: s.exe.clone() });
                    dirty = true;
                } else {
                    match p.set_mute(s.pid, false) {
                        // Desmutar regrava o valor do caminho.
                        Ok(_) if !newborn_paths.contains(&s.exe) => newborn_paths.push(s.exe.clone()),
                        Ok(_) => {}
                        Err(err) => eprintln!("[audio] {err}"),
                    }
                }
            }
        }
        // Um cliente novo daquele caminho regravou o valor: a sobra acabou.
        let before = self.record.leftovers.len();
        self.record.leftovers.retain(|l| !newborn_paths.contains(l));
        dirty |= self.record.leftovers.len() != before;

        let mut pending = false;
        for (pid, mute) in plan {
            let mine: Vec<&MixerSession> = sessions.iter().filter(|s| s.pid == pid).collect();
            if mute {
                if self.record.holds(pid) || !alive.contains(&pid) {
                    continue;
                }
                let Some(first) = mine.first() else {
                    pending = true;
                    continue;
                };
                if mine.iter().any(|s| s.muted) {
                    // Já estava mudo antes de o app mexer: é do usuário.
                    self.user_muted.insert(pid);
                    continue;
                }
                // Grava antes de mutar: se o app morrer no meio, o próximo
                // abrir sabe o que desfazer.
                let created = p.created(pid);
                self.record.held.push(HeldMute { pid, created, exe: first.exe.clone() });
                p.save(&self.record);
                match p.set_mute(pid, true) {
                    Ok(n) if n > 0 => {}
                    other => {
                        if let Err(err) = other {
                            eprintln!("[audio] {err}");
                        }
                        self.record.held.retain(|h| h.pid != pid);
                        dirty = true;
                        pending = true;
                    }
                }
            } else {
                if mine.iter().any(|s| s.muted) {
                    if let Err(err) = p.set_mute(pid, false) {
                        eprintln!("[audio] {err}");
                        pending = true;
                        continue;
                    }
                }
                self.record.held.retain(|h| h.pid != pid);
                dirty = true;
            }
        }

        if dirty {
            p.save(&self.record);
        }
        self.next_retry = pending.then(|| now + LIVE_AUDIO_RETRY);
        self.next_scan = (!self.record.is_empty()).then(|| now + LIVE_AUDIO_SCAN);
    }

    /// Antes de o app fechar um cliente: desfaz o nosso mudo enquanto ele
    /// ainda está vivo, para o Windows não gravar o mudo no caminho dele.
    fn before_close(&mut self, p: &mut dyn AudioPlatform, pid: u32) {
        if !self.record.holds(pid) {
            return;
        }
        match p.set_mute(pid, false) {
            Ok(_) => {
                self.record.held.retain(|h| h.pid != pid);
                p.save(&self.record);
            }
            // Fica no registro: ao sumir, vira sobra.
            Err(err) => eprintln!("[audio] {err}"),
        }
    }

    /// Ao fechar o app: desmuta o que o app mutou; quem já fechou mudo vira
    /// sobra no arquivo, para o próximo abrir resolver.
    fn release(&mut self, p: &mut dyn AudioPlatform) {
        if self.record.held.is_empty() {
            return;
        }
        let alive = p.alive_roblox();
        let held = std::mem::take(&mut self.record.held);
        for h in held {
            let same_process =
                alive.contains(&h.pid) && (h.created.is_none() || p.created(h.pid) == h.created);
            if same_process {
                match p.set_mute(h.pid, false) {
                    Ok(_) => continue,
                    Err(err) => eprintln!("[audio] {err}"),
                }
            }
            self.record.add_leftover(&h.exe);
        }
        p.save(&self.record);
        self.reset_tracking();
    }
}

static LIVE_AUDIO: LazyLock<Mutex<LiveAudioState>> =
    LazyLock::new(|| Mutex::new(LiveAudioState::default()));

fn live_audio_state() -> std::sync::MutexGuard<'static, LiveAudioState> {
    LIVE_AUDIO.lock().unwrap_or_else(|e| e.into_inner())
}

fn live_audio_record_path() -> PathBuf {
    crate::data::settings::get_runtime_data_dir().join(LIVE_AUDIO_RECORD_FILE)
}

fn read_mute_record(path: &std::path::Path) -> MuteRecord {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Grava inteiro ou nada (arquivo temporário + troca de nome); registro vazio
/// apaga o arquivo.
fn write_mute_record(path: &std::path::Path, record: &MuteRecord) -> Result<(), String> {
    if record.is_empty() {
        return match std::fs::remove_file(path) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err.to_string()),
            _ => Ok(()),
        };
    }
    let text = serde_json::to_string_pretty(record).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// O mixer de verdade (só faz algo com a feature `live-audio`).
struct WindowsAudio;

impl AudioPlatform for WindowsAudio {
    fn sessions(&mut self) -> Result<Vec<MixerSession>, String> {
        {
            Err("live-audio is not part of this build".into())
        }
    }

    fn set_mute(&mut self, pid: u32, mute: bool) -> Result<usize, String> {
        {
            let _ = (pid, mute);
            Err("live-audio is not part of this build".into())
        }
    }

    fn alive_roblox(&mut self) -> std::collections::HashSet<u32> {
        get_roblox_pids().into_iter().collect()
    }

    fn created(&mut self, pid: u32) -> Option<i64> {
        process_created_ms(pid)
    }

    fn exe_exists(&mut self, exe: &str) -> bool {
        std::path::Path::new(exe).exists()
    }

    fn save(&mut self, record: &MuteRecord) {
        if let Err(err) = write_mute_record(&live_audio_record_path(), record) {
            eprintln!("[audio] could not save the mute record: {err}");
        }
    }
}

/// Estado travado e já carregado do disco. `None` na build sem a feature:
/// ela não muta nada, então não tem o que desfazer.
/// Nos testes também `None`: nenhum teste lê a pasta de dados nem o mixer de
/// verdade (as decisões são testadas em `LiveAudioState` com um dublê).
fn loaded_live_audio_state(p: &mut dyn AudioPlatform) -> Option<std::sync::MutexGuard<'static, LiveAudioState>> {
    if !LIVE_AUDIO_COMPILED || cfg!(test) {
        return None;
    }
    let mut state = live_audio_state();
    if !state.loaded {
        let record = read_mute_record(&live_audio_record_path());
        state.load(p, record);
    }
    Some(state)
}

/// A parte de áudio da olhada de cada segundo (`focus_follow_tick`). A
/// primeira olhada depois de abrir o app desfaz o que ficou gravado.
fn live_audio_tick(
    enabled: bool,
    ours: &std::collections::HashSet<u32>,
    active: Option<u32>,
) {
    let mut p = WindowsAudio;
    let Some(mut state) = loaded_live_audio_state(&mut p) else { return };
    state.step(&mut p, enabled, ours, active, Instant::now());
}

/// Chamado por `kill_process_created` antes de fechar um processo: se é um
/// cliente que o app mutou, desmuta antes.
pub(crate) fn live_audio_before_close(pid: u32) {
    if !LIVE_AUDIO_COMPILED || cfg!(test) {
        return;
    }
    let mut state = live_audio_state();
    if !state.record.holds(pid) {
        return;
    }
    state.before_close(&mut WindowsAudio, pid);
}

/// Ao fechar o app: desmuta o que o app mutou.
pub fn release_live_audio() {
    let mut p = WindowsAudio;
    let Some(mut state) = loaded_live_audio_state(&mut p) else { return };
    state.release(&mut p);
}

#[cfg(test)]
mod live_audio_tests {
    use super::*;
    use std::collections::HashSet;

    fn set(pids: &[u32]) -> HashSet<u32> {
        pids.iter().copied().collect()
    }

    #[test]
    fn only_the_clients_not_in_use_are_muted() {
        assert!(!desired_mute(10, Some(10)));
        assert!(desired_mute(20, Some(10)));
    }

    #[test]
    fn with_no_client_in_use_nobody_is_muted() {
        assert!(!desired_mute(10, None));
        assert!(plan_mute_changes(&set(&[10, 20]), None, &set(&[])).is_empty());
    }

    #[test]
    fn switching_windows_mutes_the_old_one_and_unmutes_the_new_one() {
        assert_eq!(
            plan_mute_changes(&set(&[10, 20, 30]), Some(20), &set(&[20, 30])),
            vec![(10, true), (20, false)]
        );
    }

    #[test]
    fn nothing_changes_when_the_state_is_already_right() {
        assert!(plan_mute_changes(&set(&[10, 20]), Some(10), &set(&[20])).is_empty());
    }

    #[test]
    fn a_client_opened_from_the_website_is_never_muted() {
        // O adotado não está em `ours`: nenhum plano o cita.
        let plan = plan_mute_changes(&set(&[10, 20]), Some(10), &set(&[]));
        assert_eq!(plan, vec![(20, true)]);
        assert!(plan.iter().all(|(pid, _)| *pid != 77));
    }

    #[test]
    fn a_mute_the_user_set_is_never_undone() {
        // O cliente em uso (10) não foi mutado pelo app: o plano não o
        // desmuta, mesmo que o usuário o tenha mutado no mixer.
        let plan = plan_mute_changes(&set(&[10]), Some(10), &set(&[]));
        assert!(plan.is_empty());
    }

    #[test]
    fn turning_it_off_unmutes_exactly_what_the_app_muted() {
        assert_eq!(plan_unmute_all(&set(&[30, 20])), vec![(20, false), (30, false)]);
        assert!(plan_unmute_all(&set(&[])).is_empty());
    }

    // ── registro do que o app mutou (dublê do mixer; nada de áudio real) ──

    const EXE: &str = "c:\\roblox\\versions\\version-abc\\robloxplayerbeta.exe";
    const OTHER_EXE: &str = "c:\\roblox\\versions\\version-zzz\\robloxplayerbeta.exe";

    #[derive(Default)]
    struct FakeAudio {
        sessions: Vec<MixerSession>,
        alive: HashSet<u32>,
        created: HashMap<u32, i64>,
        saved: Vec<MuteRecord>,
        calls: Vec<(u32, bool)>,
        /// Para cada mudo pedido: o registro gravado já o citava?
        recorded_before_mute: Vec<bool>,
        missing_exes: HashSet<String>,
        fail_sessions: bool,
    }

    impl FakeAudio {
        fn open(&mut self, pid: u32, exe: &str, muted: bool) {
            self.sessions.push(MixerSession { pid, exe: exe.to_string(), muted });
            self.alive.insert(pid);
            self.created.insert(pid, i64::from(pid) * 1000);
        }
        fn close(&mut self, pid: u32) {
            self.sessions.retain(|s| s.pid != pid);
            self.alive.remove(&pid);
            self.created.remove(&pid);
        }
        fn muted(&self, pid: u32) -> bool {
            self.sessions.iter().any(|s| s.pid == pid && s.muted)
        }
        fn last_saved(&self) -> MuteRecord {
            self.saved.last().cloned().unwrap_or_default()
        }
    }

    impl AudioPlatform for FakeAudio {
        fn sessions(&mut self) -> Result<Vec<MixerSession>, String> {
            if self.fail_sessions {
                return Err("no mixer".into());
            }
            Ok(self.sessions.clone())
        }
        fn set_mute(&mut self, pid: u32, mute: bool) -> Result<usize, String> {
            self.calls.push((pid, mute));
            if mute {
                let recorded = self.last_saved().held.iter().any(|h| h.pid == pid);
                self.recorded_before_mute.push(recorded);
            }
            let mut n = 0;
            for s in self.sessions.iter_mut().filter(|s| s.pid == pid) {
                s.muted = mute;
                n += 1;
            }
            Ok(n)
        }
        fn alive_roblox(&mut self) -> HashSet<u32> {
            self.alive.clone()
        }
        fn created(&mut self, pid: u32) -> Option<i64> {
            self.created.get(&pid).copied()
        }
        fn exe_exists(&mut self, exe: &str) -> bool {
            !self.missing_exes.contains(exe)
        }
        fn save(&mut self, record: &MuteRecord) {
            self.saved.push(record.clone());
        }
    }

    fn fresh(p: &mut FakeAudio, record: MuteRecord) -> LiveAudioState {
        let mut state = LiveAudioState::default();
        state.load(p, record);
        state
    }

    /// Olhadas espaçadas o bastante para a releitura do mixer.
    fn later(base: Instant, secs: u64) -> Instant {
        base + Duration::from_secs(secs)
    }

    #[test]
    fn what_we_mute_is_recorded_first_and_undone_when_the_app_closes() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        let mut state = fresh(&mut p, MuteRecord::default());
        state.step(&mut p, true, &set(&[10, 20]), Some(10), Instant::now());
        assert_eq!(p.calls, vec![(20, true)]);
        assert_eq!(p.recorded_before_mute, vec![true], "gravar antes de mutar");
        assert!(p.muted(20) && !p.muted(10));
        assert_eq!(p.last_saved().held.len(), 1);

        state.release(&mut p);
        assert_eq!(p.calls.last(), Some(&(20, false)));
        assert!(!p.muted(20));
        assert!(p.last_saved().is_empty(), "nada fica gravado depois de desfazer");
    }

    #[test]
    fn a_mute_left_by_a_previous_run_is_undone_on_the_next_start() {
        // O app (ou um exe de teste) morreu com o 20 mudo.
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, true);
        let record = MuteRecord {
            held: vec![HeldMute { pid: 20, created: Some(20_000), exe: EXE.into() }],
            leftovers: vec![],
        };
        let mut state = fresh(&mut p, record);
        // Opção desligada (ou licença vencida): a limpeza roda igual.
        state.step(&mut p, false, &set(&[]), None, Instant::now());
        assert_eq!(p.calls, vec![(20, false)]);
        assert!(!p.muted(20));
        assert!(p.last_saved().is_empty());
    }

    #[test]
    fn a_session_the_user_had_muted_is_never_unmuted_by_us() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, true); // mudo do usuário, antes de o app mexer
        let mut state = fresh(&mut p, MuteRecord::default());
        let t = Instant::now();
        state.step(&mut p, true, &set(&[10, 20]), Some(10), t);
        assert!(p.calls.is_empty(), "nem muta de novo nem grava como nosso");
        assert!(state.record.is_empty());
        // Vira o cliente em uso: continua mudo (o mudo não é nosso).
        state.step(&mut p, true, &set(&[10, 20]), Some(20), later(t, 3));
        state.step(&mut p, false, &set(&[10, 20]), None, later(t, 6));
        state.release(&mut p);
        // O 10 (nosso) é mutado e desmutado; no 20 ninguém mexe.
        assert!(p.calls.iter().all(|(pid, _)| *pid != 20), "{:?}", p.calls);
        assert!(p.muted(20) && !p.muted(10));
    }

    #[test]
    fn closing_a_client_through_the_app_unmutes_it_first() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        let mut state = fresh(&mut p, MuteRecord::default());
        state.step(&mut p, true, &set(&[10, 20]), Some(10), Instant::now());
        state.before_close(&mut p, 20);
        assert_eq!(p.calls, vec![(20, true), (20, false)]);
        assert!(state.record.is_empty());
        // Cliente que não é nosso: nada.
        state.before_close(&mut p, 10);
        assert_eq!(p.calls.len(), 2);
    }

    #[test]
    fn a_new_client_born_muted_by_our_leftover_is_unmuted() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        let mut state = fresh(&mut p, MuteRecord::default());
        let t = Instant::now();
        state.step(&mut p, true, &set(&[10, 20]), Some(10), t);
        // O 20 fecha mudo (fechado na janela, sem passar pelo app).
        p.close(20);
        state.step(&mut p, true, &set(&[10]), Some(10), later(t, 1));
        assert_eq!(state.record.leftovers, vec![EXE.to_string()]);
        assert!(state.record.held.is_empty());
        // Abre um cliente pelo site, daquele caminho: o Windows o faz nascer mudo.
        p.open(77, EXE, true);
        state.step(&mut p, true, &set(&[10]), Some(10), later(t, 4));
        assert_eq!(p.calls.last(), Some(&(77, false)));
        assert!(!p.muted(77));
        assert!(state.record.is_empty(), "a sobra acabou");
        assert!(p.last_saved().is_empty());
    }

    #[test]
    fn a_client_born_while_we_hold_a_mute_does_not_inherit_it() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        let mut state = fresh(&mut p, MuteRecord::default());
        let t = Instant::now();
        state.step(&mut p, true, &set(&[10, 20]), Some(10), t);
        p.open(77, EXE, true); // pelo site, enquanto o 20 está mudo por nós
        state.step(&mut p, true, &set(&[10, 20]), Some(10), later(t, 3));
        assert!(!p.muted(77));
        assert!(p.muted(20), "o mudo do 20 continua");
        assert!(!p.calls.contains(&(77, true)));
    }

    #[test]
    fn a_leftover_found_on_start_unmutes_the_client_already_open() {
        // O app estava fechado quando o cliente do site nasceu mudo.
        let mut p = FakeAudio::default();
        p.open(77, EXE, true);
        let record = MuteRecord { held: vec![], leftovers: vec![EXE.into()] };
        let mut state = fresh(&mut p, record);
        state.step(&mut p, false, &set(&[]), None, Instant::now());
        assert_eq!(p.calls, vec![(77, false)]);
        assert!(p.last_saved().is_empty());
    }

    #[test]
    fn a_leftover_survives_a_start_with_an_old_unmuted_client_of_that_path() {
        // O principal (do site) ficou aberto, sem mudo, enquanto a sobra foi
        // gravada; o app reabre com ele ainda aberto.
        let mut p = FakeAudio::default();
        p.open(5, EXE, false);
        let record = MuteRecord { held: vec![], leftovers: vec![EXE.into()] };
        let mut state = fresh(&mut p, record);
        let t = Instant::now();
        state.step(&mut p, false, &set(&[]), None, t);
        assert_eq!(state.record.leftovers, vec![EXE.to_string()], "ele não regravou nada");
        assert!(p.calls.is_empty());
        // Fecha e reabre pelo site: nasce mudo pelo valor gravado.
        p.close(5);
        p.open(6, EXE, true);
        state.step(&mut p, false, &set(&[]), None, later(t, 3));
        assert_eq!(p.calls, vec![(6, false)]);
        assert!(state.record.is_empty());
    }

    #[test]
    fn a_client_opened_outside_the_app_is_never_muted_by_us() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        p.open(77, EXE, false); // pelo site, sem mudo
        p.open(88, OTHER_EXE, true); // pelo site, mudo do usuário, outro caminho
        let mut state = fresh(&mut p, MuteRecord::default());
        let t = Instant::now();
        for (i, active) in [Some(10), Some(20), None, Some(10)].into_iter().enumerate() {
            state.step(&mut p, true, &set(&[10, 20]), active, later(t, 3 * i as u64));
        }
        state.release(&mut p);
        assert!(p.calls.iter().all(|(pid, _)| *pid != 77 && *pid != 88), "{:?}", p.calls);
        assert!(!p.muted(77) && p.muted(88));
    }

    #[test]
    fn a_reused_pid_is_not_taken_for_the_client_we_muted() {
        let mut p = FakeAudio::default();
        p.open(20, OTHER_EXE, true); // outro processo herdou o PID 20, mudo pelo usuário
        let record = MuteRecord {
            held: vec![HeldMute { pid: 20, created: Some(1), exe: EXE.into() }],
            leftovers: vec![],
        };
        let mut state = fresh(&mut p, record);
        state.step(&mut p, false, &set(&[]), None, Instant::now());
        assert!(p.calls.is_empty());
        assert!(p.muted(20));
        assert_eq!(state.record.leftovers, vec![EXE.to_string()]);
    }

    #[test]
    fn no_leftover_when_the_user_muted_a_client_of_that_path() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        p.open(77, EXE, false);
        let mut state = fresh(&mut p, MuteRecord::default());
        let t = Instant::now();
        state.step(&mut p, true, &set(&[10, 20]), Some(10), t);
        // O usuário muta o 77 no mixer; depois o 20 fecha mudo.
        p.sessions.iter_mut().filter(|s| s.pid == 77).for_each(|s| s.muted = true);
        p.close(20);
        state.step(&mut p, true, &set(&[10]), Some(10), later(t, 3));
        assert!(state.record.is_empty());
        assert!(p.muted(77));
    }

    #[test]
    fn a_client_dropped_from_our_list_while_alive_is_unmuted() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        let mut state = fresh(&mut p, MuteRecord::default());
        let t = Instant::now();
        state.step(&mut p, true, &set(&[10, 20]), Some(10), t);
        state.step(&mut p, true, &set(&[10]), Some(10), later(t, 1));
        assert!(!p.muted(20));
        assert!(state.record.is_empty());
    }

    #[test]
    fn a_path_that_no_longer_exists_is_dropped_on_load() {
        let mut p = FakeAudio::default();
        p.missing_exes.insert(EXE.into());
        let record = MuteRecord { held: vec![], leftovers: vec![EXE.into(), OTHER_EXE.into()] };
        let state = fresh(&mut p, record);
        assert_eq!(state.record.leftovers, vec![OTHER_EXE.to_string()]);
    }

    #[test]
    fn without_a_mixer_a_client_that_closed_muted_still_becomes_a_leftover() {
        let mut p = FakeAudio::default();
        p.open(10, EXE, false);
        p.open(20, EXE, false);
        let mut state = fresh(&mut p, MuteRecord::default());
        let t = Instant::now();
        state.step(&mut p, true, &set(&[10, 20]), Some(10), t);
        p.close(20);
        p.fail_sessions = true;
        state.step(&mut p, true, &set(&[10]), Some(10), later(t, 1));
        assert_eq!(p.last_saved().leftovers, vec![EXE.to_string()]);
    }

    #[test]
    fn the_record_file_round_trips_and_disappears_when_empty() {
        let dir = std::env::temp_dir().join(format!(
            "ram4-audio-mutes-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(LIVE_AUDIO_RECORD_FILE);
        assert_eq!(read_mute_record(&path), MuteRecord::default());
        let record = MuteRecord {
            held: vec![HeldMute { pid: 20, created: Some(5), exe: EXE.into() }],
            leftovers: vec![OTHER_EXE.into()],
        };
        write_mute_record(&path, &record).unwrap();
        assert_eq!(read_mute_record(&path), record);
        write_mute_record(&path, &MuteRecord::default()).unwrap();
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_free_build_does_not_touch_the_record() {
        // Sem a feature não há como mutar: nem lê nem grava o arquivo (e
        // nenhum teste chega ao arquivo nem ao mixer de verdade).
        assert!(loaded_live_audio_state(&mut FakeAudio::default()).is_none());
    }

    #[test]
    fn every_kill_of_a_process_unmutes_it_first() {
        let process = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/platform/windows/process.rs"),
        )
        .unwrap();
        let hook = process.find("live_audio_before_close(pid)").expect("hook no kill");
        let terminate = process.find("TerminateProcess(process, 1)").unwrap();
        assert!(hook < terminate, "o mudo é desfeito antes de fechar");
    }

    #[test]
    fn the_option_is_off_by_default_and_needs_the_build_feature() {
        let path = std::env::temp_dir().join(format!(
            "ram4-live-audio-{}-{}.ini",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let settings = SettingsStore::new(path.clone());
        crate::license::set_test_pro(Some(true));
        assert!(!mute_background_enabled(&settings));
        settings
            .set("Optimization", "MuteBackgroundClients", "true")
            .unwrap();
        assert_eq!(
            mute_background_enabled(&settings),
            LIVE_AUDIO_COMPILED && crate::license::PRO_BUILD
        );
        // Licença vencida: desligado (o laço desmuta o que o app mutou).
        crate::license::set_test_pro(Some(false));
        assert!(!mute_background_enabled(&settings));
        crate::license::set_test_pro(None);
        let _ = std::fs::remove_file(&path);
    }

}

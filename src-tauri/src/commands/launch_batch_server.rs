// Servidor do lote durante a fila de launch (relato de 04/12/2026).
//
// Com a preferência de servidor (Best fit é o padrão), a tela escolhe UM
// servidor para o lote inteiro antes da fila. A fila leva minutos; estranhos
// enchem o servidor e, a partir da 6ª conta, o cliente abria num servidor
// lotado e ficava carregando. Aqui a fila confere a vaga antes de cada conta
// depois da primeira e troca de servidor para as contas que faltam quando
// enche (a decisão pura mora em api/roblox/server_pick.rs).
//
// Regras:
// - só vale para o Job ID que a tela escolheu sozinha (`auto_server`). Job ID
//   digitado, link colado, "Join" num servidor da aba Servers, VIP, "seguir"
//   e preset nunca mudam;
// - a conferência é uma leitura da lista pública (sem refresh de sessão) com
//   teto de tempo. Falhou (rede, 403, 429, teto), a conta segue no servidor
//   do lote enquanto a conta das vagas diz que cabe; sem vaga, entra sem Job
//   ID e o Roblox escolhe o servidor. Sempre com um aviso no log. Nunca para nem atrasa a
//   fila além do teto, nunca fecha cliente nenhum (regra nº 1).

/// O que a tela manda quando escolheu o servidor sozinha.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutoServerPick {
    /// A preferência usada na escolha (`bestfit`, `emptiest`...): o servidor
    /// novo das contas que faltam segue a mesma.
    preference: String,
    /// Jogadores e tamanho do servidor na hora da escolha (0 = desconhecido).
    #[serde(default)]
    playing: i32,
    #[serde(default)]
    max_players: i32,
}

/// O Job ID deste pedido é um servidor público que a tela escolheu sozinha?
fn auto_server_applies(request: &LaunchRequest) -> bool {
    let job = request.job_id.trim();
    request.auto_server.is_some()
        && !request.follow_user
        && follow_target(request).is_none()
        && !request.join_vip
        && request.link_code.trim().is_empty()
        && !request.shuffle_job
        && !job.is_empty()
        && !job.to_ascii_lowercase().starts_with("vip:")
        && !job.contains("://")
}

/// O servidor de cada lote da fila (`LaunchRequest::batch`). Vive só durante o
/// laço do dono da sequência.
#[derive(Debug, Default)]
struct BatchServers {
    by_batch: std::collections::HashMap<u64, api::roblox::BatchServer>,
    /// Servidores que cada lote já encheu e deixou: não voltam na troca.
    used: std::collections::HashMap<u64, Vec<String>>,
}

impl BatchServers {
    /// A primeira conta do lote: guarda o servidor escolhido pela tela e manda
    /// a conta para ele, sem rede (a escolha acabou de ser feita). `None`
    /// quando o lote já tem servidor: a conta passa pela conferência.
    fn first_account(&mut self, request: &LaunchRequest) -> Option<String> {
        if self.by_batch.contains_key(&request.batch) {
            return None;
        }
        let pick = request.auto_server.as_ref()?;
        let mut server = api::roblox::BatchServer::from_pick(request.job_id.trim(), pick.playing, pick.max_players);
        server.take_seat();
        let job = server.job_id.clone();
        self.by_batch.insert(request.batch, server);
        Some(job)
    }

    fn current(&self, batch: u64) -> Option<api::roblox::BatchServer> {
        self.by_batch.get(&batch).cloned()
    }

    fn used(&self, batch: u64) -> Vec<String> {
        self.used.get(&batch).cloned().unwrap_or_default()
    }

    /// Aplica a decisão da conferência e devolve o Job ID desta conta
    /// (vazio = sem Job ID, o Roblox escolhe). Sem vaga em lugar nenhum, o
    /// servidor do lote fica como estava: a próxima conta confere de novo.
    fn apply(&mut self, batch: u64, step: api::roblox::BatchServerStep) -> String {
        use api::roblox::BatchServerStep;
        match step {
            BatchServerStep::Keep(mut kept) => {
                kept.take_seat();
                let job = kept.job_id.clone();
                self.by_batch.insert(batch, kept);
                job
            }
            BatchServerStep::Repick(mut next) => {
                next.take_seat();
                let job = next.job_id.clone();
                if let Some(previous) = self.by_batch.insert(batch, next) {
                    self.used.entry(batch).or_default().push(previous.job_id);
                }
                job
            }
            BatchServerStep::NoRoom => String::new(),
        }
    }
}

/// A conferência falhou (403, rede, teto de tempo): a lista não provou que o
/// servidor encheu. O servidor do lote fica enquanto a conta das vagas (a da
/// escolha menos as contas já mandadas) diz que cabe; acabou, a conta entra
/// sem Job ID. Antes (até 05/12/2026) toda falha mandava sem Job ID, e o lote
/// se espalhava por servidores diferentes. Sem tamanho conhecido do servidor
/// não há conta de vagas, e mantê-lo mandaria o lote inteiro para ele sem
/// teto: aí a conta entra sem Job ID, como antes.
fn step_when_recheck_fails(current: api::roblox::BatchServer) -> api::roblox::BatchServerStep {
    if current.seats_left > 0 && !current.size_unknown() {
        api::roblox::BatchServerStep::Keep(current)
    } else {
        api::roblox::BatchServerStep::NoRoom
    }
}

/// O Job ID desta conta quando o servidor do lote foi escolhido pela tela;
/// `None` = usar o Job ID do pedido como veio. `remaining` conta esta conta e
/// as do mesmo lote que ainda esperam a vez.
async fn batch_server_job(
    app: &tauri::AppHandle,
    accounts: &AccountStore,
    servers: &mut BatchServers,
    request: &LaunchRequest,
    user_id: i64,
    remaining: usize,
) -> Option<String> {
    if !auto_server_applies(request) {
        return None;
    }
    if let Some(job) = servers.first_account(request) {
        return Some(job);
    }
    let current = servers.current(request.batch)?;
    let preference = api::roblox::parse_server_preference(&request.auto_server.as_ref()?.preference);
    // Sem `run_with_session_retry`: o refresh derruba as sessões abertas da
    // conta, e isto é leitura opcional.
    let cookie = get_cookie(accounts, user_id).ok();
    let result = api::roblox::recheck_batch_server(
        request.place_id,
        cookie.as_deref(),
        preference,
        &current,
        remaining,
        &servers.used(request.batch),
        api::roblox::BATCH_RECHECK_TIMEOUT,
    )
    .await;
    let step = match result {
        Ok(step) => step,
        Err(error) => {
            let step = step_when_recheck_fails(current.clone());
            let message = match &step {
                api::roblox::BatchServerStep::Keep(_) => log_msg!(
                    "Could not re-check the batch server ({{error}}): keeping server {{job}}, which still has room by MultiAlt's count",
                    error = error,
                    job = current.job_id.clone()
                ),
                _ => log_msg!(
                    "Could not re-check the batch server ({{error}}): joining without a Job ID, Roblox picks the server",
                    error = error
                ),
            };
            emit_launch_log(app, user_id, "warn", "target", message);
            return Some(servers.apply(request.batch, step));
        }
    };
    match &step {
        api::roblox::BatchServerStep::Repick(next) => emit_launch_log(
            app,
            user_id,
            "info",
            "target",
            log_msg!(
                "Server {{from}} has no room left: moving the remaining {{count}} accounts to {{to}}",
                from = current.job_id.clone(),
                count = remaining,
                to = next.job_id.clone()
            ),
        ),
        api::roblox::BatchServerStep::NoRoom => emit_launch_log(
            app,
            user_id,
            "warn",
            "target",
            "No server with a free seat for the remaining accounts: joining without a Job ID, Roblox picks the server",
        ),
        api::roblox::BatchServerStep::Keep(_) => {}
    }
    Some(servers.apply(request.batch, step))
}

#[cfg(test)]
mod launch_batch_server_tests {
    use super::*;

    fn auto(job: &str, batch: u64, playing: i32, max_players: i32) -> LaunchRequest {
        LaunchRequest {
            place_id: 1,
            job_id: job.into(),
            batch,
            auto_server: Some(AutoServerPick { preference: "bestfit".into(), playing, max_players }),
            ..LaunchRequest::default()
        }
    }

    /// Regra 5: o Job ID que a pessoa deu nunca muda. Sem `auto_server` (Job
    /// ID digitado, link, "Join" da aba Servers, preset) nada é conferido.
    #[test]
    fn only_a_job_the_screen_picked_is_rechecked() {
        assert!(auto_server_applies(&auto("abc-123", 1, 5, 20)));
        assert!(!auto_server_applies(&LaunchRequest { job_id: "abc-123".into(), ..LaunchRequest::default() }));
        assert!(!auto_server_applies(&auto("", 1, 5, 20)));
        assert!(!auto_server_applies(&auto("vip:CODE", 1, 5, 20)));
        assert!(!auto_server_applies(&auto("https://www.roblox.com/share?code=x", 1, 5, 20)));
        assert!(!auto_server_applies(&LaunchRequest { follow_user_id: Some(9), ..auto("abc", 1, 5, 20) }));
        assert!(!auto_server_applies(&LaunchRequest { follow_user: true, ..auto("abc", 1, 5, 20) }));
        assert!(!auto_server_applies(&LaunchRequest { join_vip: true, ..auto("abc", 1, 5, 20) }));
        assert!(!auto_server_applies(&LaunchRequest { shuffle_job: true, ..auto("abc", 1, 5, 20) }));
    }

    /// A primeira conta vai para o servidor escolhido sem rede; as outras do
    /// mesmo lote passam pela conferência. Outro lote começa do zero.
    #[test]
    fn the_first_account_of_each_batch_uses_the_pick_without_a_recheck() {
        let mut servers = BatchServers::default();
        assert_eq!(servers.first_account(&auto("a", 1, 10, 15)).as_deref(), Some("a"));
        assert_eq!(servers.current(1).unwrap().seats_left, 3, "4 vagas com a folga, uma usada");
        assert_eq!(servers.first_account(&auto("a", 1, 10, 15)), None);
        assert_eq!(servers.first_account(&auto("b", 2, 0, 0)).as_deref(), Some("b"));
    }

    #[test]
    fn the_recheck_result_moves_the_batch_or_leaves_the_job_empty() {
        use api::roblox::{BatchServer, BatchServerStep};
        let mut servers = BatchServers::default();
        servers.first_account(&auto("a", 7, 10, 15));

        let kept = BatchServer { job_id: "a".into(), seats_left: 2, seen_playing: 11 };
        assert_eq!(servers.apply(7, BatchServerStep::Keep(kept)), "a");
        assert_eq!(servers.current(7).unwrap().seats_left, 1);

        let next = BatchServer { job_id: "b".into(), seats_left: 5, seen_playing: 3 };
        assert_eq!(servers.apply(7, BatchServerStep::Repick(next)), "b");
        assert_eq!(servers.current(7).unwrap(), BatchServer { job_id: "b".into(), seats_left: 4, seen_playing: 3 });
        assert_eq!(servers.used(7), vec!["a".to_string()], "o servidor deixado não volta");

        // Sem vaga em lugar nenhum: esta conta entra sem Job ID e o lote
        // continua no servidor de antes (a próxima confere de novo).
        assert_eq!(servers.apply(7, BatchServerStep::NoRoom), "");
        assert_eq!(servers.current(7).unwrap().job_id, "b");
    }

    /// A tela manda `autoServer` em camelCase; campos de tamanho são opcionais.
    /// Teste ao vivo de 05/12/2026 (8 contas DEFAULT, Best fit): a lista
    /// pública respondeu 403 ou nada em 3 das 6 conferências, e cada uma
    /// mandava a conta sem Job ID, espalhando o lote. Sem resposta da lista, o
    /// servidor do lote fica enquanto a conta das vagas diz que cabe.
    #[test]
    fn a_failed_recheck_keeps_the_batch_server_while_the_seat_count_allows() {
        use api::roblox::{BatchServer, BatchServerStep};
        let roomy = BatchServer::from_pick("job-a", 5, 20);
        assert_eq!(step_when_recheck_fails(roomy.clone()), BatchServerStep::Keep(roomy));
        // Tamanho desconhecido (max_players 0): a conta das vagas não diz
        // nada, e manter o servidor sem teto mandaria o lote inteiro para
        // ele. Volta ao caminho antigo, sem Job ID, inclusive depois de
        // algumas contas mandadas.
        let mut unknown = BatchServer::from_pick("job-b", 0, 0);
        assert_eq!(step_when_recheck_fails(unknown.clone()), BatchServerStep::NoRoom);
        unknown.take_seat();
        unknown.take_seat();
        assert_eq!(step_when_recheck_fails(unknown), BatchServerStep::NoRoom);
        let mut full = BatchServer::from_pick("job-c", 19, 20);
        full.take_seat();
        assert_eq!(step_when_recheck_fails(full), BatchServerStep::NoRoom);

        let mut servers = BatchServers::default();
        let first = auto("job-a", 7, 5, 20);
        assert_eq!(servers.first_account(&first).as_deref(), Some("job-a"));
        let current = servers.current(7).expect("batch server");
        assert_eq!(servers.apply(7, step_when_recheck_fails(current)), "job-a");
    }

    #[test]
    fn the_screen_payload_is_read_in_camel_case() {
        let full: AutoServerPick =
            serde_json::from_value(serde_json::json!({ "preference": "bestfit", "playing": 3, "maxPlayers": 20 }))
                .unwrap();
        assert_eq!(full, AutoServerPick { preference: "bestfit".into(), playing: 3, max_players: 20 });
        let bare: AutoServerPick = serde_json::from_value(serde_json::json!({ "preference": "random" })).unwrap();
        assert_eq!(bare.max_players, 0);
    }
}

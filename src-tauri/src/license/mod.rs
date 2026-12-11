//! Licença PRO: passe assinado pelo servidor, id do PC, gate das funções pagas.
//!
//! Vai nas duas builds. Na grátis serve para ativar a key e pedir o upgrade;
//! na PRO, o `require_pro` é chamado por cada comando pago. Desenho em
//! `docs/superpowers/specs/2026-11-12-pro-licensing-design.md`.
//!
//! **Regra nº 1 do produto:** nada aqui atrasa nem bloqueia launch, Auto Rejoin
//! ou qualquer função grátis. Servidor fora do ar = PRO usa o passe guardado.
//! E a licença nunca toca no `AccountData.json` nem em senha.

pub mod anchor;
pub mod client;
pub mod commands;
pub mod data;
pub mod gate;
pub mod machine;
pub mod pass;
pub mod refusal;
pub mod store;
pub mod trusted_time;

use pass::{PassError, PassPayload, Plan};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

/// Os avisos que o dono mandou só para a chave deste PC (`notices` da última
/// ativação/renovação aceita; dono, 28/11/2026). Só na memória: a próxima
/// renovação (de hora em hora) traz de novo. A faixa lê por `get_key_notices`.
static KEY_NOTICES: Mutex<Option<serde_json::Value>> = Mutex::new(None);

/// Os avisos da chave, crus (lista JSON, ou `Null` sem nenhum).
pub fn key_notices_raw() -> serde_json::Value {
    KEY_NOTICES.lock().unwrap_or_else(|p| p.into_inner()).clone().unwrap_or(serde_json::Value::Null)
}

fn set_key_notices(notices: Option<&serde_json::Value>) {
    *KEY_NOTICES.lock().unwrap_or_else(|p| p.into_inner()) = notices.filter(|v| v.is_array()).cloned();
}

/// Chave pública Ed25519 do servidor de licenças (a mesma do
/// `LICENSE_PUBLIC_KEY` do `server/license/wrangler.toml`). A privada fica fora
/// do repositório (`%USERPROFILE%/.tauri/multialt-license-ed25519.private.pem`)
/// e, em produção, só como secret do Worker.
///
/// Fiscalização v3, F-03: até 21/11/2026 ela era um texto de 64 caracteres
/// dentro do exe, e trocar esse texto pela chave de outra pessoa bastava para
/// o exe aceitar passes assinados por ela. Agora são quatro pedaços de 8 bytes
/// em arquivos diferentes (este, `refusal.rs`, `data.rs`, `client.rs`),
/// montados na hora ([`public_key`]), mais um valor de conferência num quinto
/// lugar (`pass::key_is_intact`). Só sobe o custo de remendar o exe — não
/// fecha (quem depura o exe tira a conferência). Sem cifra, sem ler o próprio
/// exe, sem anti-debug: o antivírus marca essas coisas (development.md).
pub(crate) const KEY_PIECE_0: [u8; 8] = [0x45, 0xdc, 0xc2, 0xb4, 0xfd, 0x64, 0x54, 0x96];

/// Renova o passe depois de **1 hora** online, mesmo que ainda valha (o passe
/// dura 2 dias sem internet, `pass::MAX_OFFLINE_SECS`). Key encerrada ou
/// vencida no servidor perde o PRO na renovação seguinte (14/11/2026; era 1 dia).
pub const REFRESH_AFTER_SECS: i64 = 60 * 60;

/// De quanto em quanto tempo o laço de fundo olha se é hora de renovar.
pub const REFRESH_LOOP_SECS: u64 = 10 * 60;

/// De quanto em quanto o "maior horário visto" é regravado (arquivo e âncora).
/// Curto de propósito: fechar e abrir o app não pode devolver mais que isto.
pub const SEEN_STEP_SECS: i64 = 5 * 60;

/// Esta build tem o código PRO compilado?
pub const PRO_BUILD: bool = false;

/// Funções pagas. O código vai para a mensagem `PRO_REQUIRED:<código>`, que a
/// tela usa para abrir o upgrade já apontando o que a pessoa tentou usar.
///
/// Grátis desde 05/12/2026 (decisão do dono), fora daqui: reconectar as contas
/// que caem, teto de memória, controle de CPU, reiniciar cliente que vaza
/// memória, otimização de um clique do Easy setup, padrões prontos de
/// FastFlags e configurações por conta. Grátis desde 07/12/2026: o "Find my
/// maximum" do Easy setup, com a eficiência extrema e as FastFlags de
/// desempenho (era `EasySetupMax`, só tela).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)] // os codigos so sao construidos pelos comandos PRO
pub enum ProFeature {
    Live,
    PythonScripts,
    AccountCreator,
    Recordings,
    DiscordWebhook,
    Groups,
    /// Settings › Optimization, "While you play": as janelas fora de uso
    /// devolvem memória e ficam mudas (focus_follow.rs, live_audio.rs).
    BackgroundWindows,
    /// Página Scripts, modo JavaScript: editor com sugestões do Ctrl+Space e
    /// biblioteca de blocos. É só tela (nenhum comando exige licença para ele):
    /// o código existe apenas no pacote PRO do frontend.
    JsEditor,
    /// Ações em lote do menu Actions que continuam PRO: seguir um usuário e
    /// trocar senha/e-mail de várias contas. A troca de senha de uma conta só
    /// é grátis, e "Check accounts", "Make Friends" e "Check terms" em lote
    /// são grátis desde 03/12/2026 (decisão do dono).
    BatchActions,
    /// Rodar presets de launch: abrir, fechar as janelas que ele abriu e o
    /// agendador (commands/launch_preset_runs.rs). Configurar é grátis.
    LaunchPresets,
    /// Choose Game › Games, Favoritos: conferir sozinho se os links de
    /// servidor VIP salvos ainda valem (commands/vip_link_check.rs). Só
    /// leitura; o Join de um link marcado como quebrado continua tentando.
    VipLinkCheck,
    /// Página Session › History: todas as sessões de jogo com os detalhes de
    /// cada conta. A grátis vê só a última, em resumo; o corte é feito no
    /// backend (`game_sessions_page`), e apagar vale nas duas.
    SessionHistory,
    /// Backups (commands/backups.rs): criar e restaurar. Listar e apagar os que
    /// existem é grátis (a grátis nunca reescreve um backup), e exportar as
    /// contas na hora também. PRO desde 14/11/2026.
    Backups,
    /// Página Session › Drop report: o relatório de quedas inteiro (números
    /// do período, motivos, linha do tempo, cada queda e o diagnóstico com
    /// evidência). PRO desde 14/11/2026 (absorveu o antigo `drop_diagnosis`):
    /// `get_drop_report` exige licença e a grátis mostra o desenho borrado. A
    /// gravação das quedas continua nas duas builds (o histórico é o mesmo).
    DropReport,
    /// O overlay (Ctrl+Shift+O): janela pequena, sempre por cima, num canto,
    /// com o Modo AFK, as contas em jogo/caídas/reconectando e as quedas
    /// recentes (commands/overlay.rs). PRO por decisão do dono (14/11/2026).
    Overlay,
    /// Settings › Privacy & security, "Hide MultiAlt from recordings and
    /// streams" (`General.HideFromCapture`, commands/capture_privacy.rs): a
    /// janela principal e o overlay saem das capturas. A Live nunca.
    HideFromCapture,
    /// Página Theme: o degradê de fundo com as cores da pessoa (2 a 4 paradas,
    /// direção, intensidade, "Surprise me"). Guardado no RAMTheme.ini
    /// (`ThemeStore::set_custom_gradient`, a única escrita); a grátis e o PRO
    /// vencido mostram o fundo padrão e não tocam no que ficou salvo.
    CustomGradient,
    /// Página Easy setup › Usage report: o consumo medido neste PC por
    /// configuração e por jogo, o antes × depois de uma mudança e o plano
    /// usando essas medianas (commands/usage_report.rs). **Gravar** as medições
    /// é grátis (Settings › Privacy & security); ler o relatório é PRO.
    UsageReport,
    /// Settings › Launch, "Wait for the PC to settle": a fila espera a CPU e
    /// a RAM caírem antes da próxima conta, com teto (commands/launch_settle.rs,
    /// onda 3 do lote RAM+). Desligada por padrão; nunca recusa um launch.
    LaunchSettle,
    /// Settings › App, "Phone remote": controlar o MultiAlt pelo navegador do
    /// celular (WebRTC + Noise, pareamento pelo QR e aprovação no PC;
    /// src-tauri/src/phone_remote/, commands/phone_remote.rs). Desligado por
    /// padrão. Ver docs/features/phone-remote.md.
    PhoneRemote,
    /// Settings › Optimization, "Advanced Roblox settings": as configurações
    /// do `GlobalBasicSettings_13.xml` de uma lista permitida, gravadas antes
    /// de cada launch (commands/advanced_client_settings.rs, onda 5 do lote
    /// RAM+). A lista e a devolução ao fechar vão nas duas builds.
    AdvancedClientSettings,
    /// Aba Avatar da conta, "Wardrobe": vestir e tirar itens do inventário,
    /// com desfazer (commands/avatar_wear.rs, onda 7 do lote RAM+). PRO desde
    /// 05/12/2026 (decisão do dono). Nunca compra nada.
    AvatarWardrobe,
    /// Aba Avatar da conta, "Outfit code": copiar o visual num código, colar
    /// com a conferência antes e vestir (commands/avatar_wear.rs, onda 7 do
    /// lote RAM+). PRO desde 05/12/2026 (decisão do dono).
    OutfitCodes,
    /// Settings › App › Overlay, "Show run progress on the account window": o
    /// painel por conta com os passos da gravação ou do script Python rodando
    /// (commands/execution_overlay.rs). Desligado por padrão (dono, 06/12/2026).
    ExecutionOverlay,
    /// Modo AFK › Auto clicker: várias posições em ciclo e o modo rápido que
    /// reveza contas (commands/auto_clicker.rs, onda 10 do lote RAM+). O
    /// auto clicker de um ponto numa conta é grátis.
    AutoClickerPro,
    /// Gravações › "Record live": ler as teclas e o clique esquerdo enquanto a
    /// janela da conta está na frente, com o atalho armado (commands/
    /// live_recording.rs, onda 10). Atrás da feature `live-record` do Cargo.
    LiveRecording,
}

impl ProFeature {
    pub fn code(self) -> &'static str {
        match self {
            ProFeature::Live => "live",
            ProFeature::PythonScripts => "python_scripts",
            ProFeature::AccountCreator => "account_creator",
            ProFeature::Recordings => "recordings",
            ProFeature::DiscordWebhook => "discord_webhook",
            ProFeature::Groups => "groups",
            ProFeature::BackgroundWindows => "background_windows",
            ProFeature::JsEditor => "js_editor",
            ProFeature::BatchActions => "batch_actions",
            ProFeature::LaunchPresets => "launch_presets",
            ProFeature::VipLinkCheck => "vip_link_check",
            ProFeature::SessionHistory => "session_history",
            ProFeature::Backups => "backups",
            ProFeature::DropReport => "drop_report",
            ProFeature::Overlay => "overlay",
            ProFeature::HideFromCapture => "hide_from_capture",
            ProFeature::CustomGradient => "custom_gradient",
            ProFeature::UsageReport => "usage_report",
            ProFeature::LaunchSettle => "launch_settle",
            ProFeature::PhoneRemote => "phone_remote",
            ProFeature::AdvancedClientSettings => "advanced_client_settings",
            ProFeature::AvatarWardrobe => "avatar_wardrobe",
            ProFeature::OutfitCodes => "outfit_codes",
            ProFeature::ExecutionOverlay => "execution_overlay",
            ProFeature::AutoClickerPro => "auto_clicker_pro",
            ProFeature::LiveRecording => "live_recording",
        }
    }
}

/// Prefixo do erro que os comandos PRO devolvem sem licença.
pub const PRO_REQUIRED: &str = "PRO_REQUIRED";

pub fn pro_required_error(feature: ProFeature) -> String {
    format!("{PRO_REQUIRED}:{}", feature.code())
}

/// O que a tela recebe de `license_status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    /// Esta build tem as funções PRO? (Na grátis, a licença só serve para o upgrade.)
    pub pro_build: bool,
    /// `none` | `active` | `refresh_needed` | `expired` | `update_needed` |
    /// `invalid` | `blocked` (o servidor bloqueou a key; o passe saiu).
    pub state: &'static str,
    /// Código do motivo quando `invalid` (`wrong_machine`, `clock_tampered`...).
    pub reason: Option<&'static str>,
    pub plan: Option<Plan>,
    pub license_expires_at: Option<i64>,
    pub pass_expires_at: Option<i64>,
    /// Quando o servidor confirmou a licença pela última vez (emissão do passe
    /// guardado). Com `refresh_due`, o que a tela mostra é "da última checagem".
    pub checked_at: Option<i64>,
    /// Hora de pedir um passe novo ao servidor.
    pub refresh_due: bool,
    /// O app está aberto (`gate.rs`)? Na build PRO, sem isto a tela mostra só a
    /// tela da key. Na grátis, sempre verdadeiro.
    pub app_unlocked: bool,
    /// A key é beta tester (o passe guardado tem a marca): Settings › Updates
    /// mostra a marca e o interruptor "Receive test versions".
    pub beta_tester: bool,
    /// Build PRO aberta no **modo grátis** (`gate::GateMode::FreeOnly`): não
    /// há passe valendo neste PC (sem key, acabada, bloqueada, recusada, de
    /// outro PC, data errada, sem servidor), então as funções PRO ficam
    /// travadas como na grátis e o resto funciona. Na grátis, sempre falso.
    pub free_mode: bool,
    /// Este PC já teve chave (`store::LicenseFile::ever_had_key`, ou um
    /// `license.dat` que existe e não se lê). Falso = nunca teve: a faixa do
    /// modo grátis não fala de chave nenhuma.
    pub had_key: bool,
    /// A build está se preparando na abertura (a troca de edição sozinha,
    /// `commands/license_expiry.rs`): a tela segura o carregamento com uma frase
    /// neutra. Na grátis, sempre falso.
    pub preparing: bool,
}

/// O que a licença guardada permite agora, para o portão (`gate.rs`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LicenseVerdict {
    /// Passe valendo: PRO.
    Active,
    /// Sem passe valendo: sem key, key acabada ou bloqueada, passe recusado,
    /// de outro PC ou ilegível, data do PC errada, ou mais de 2 dias sem o
    /// servidor. A build PRO abre no **modo grátis** (desenho de 25/11/2026,
    /// camada 1, no lugar da tela da key de 14/11; o "sem servidor" já era
    /// assim desde a fiscalização v3, 10.2).
    FreeMode,
    /// O servidor pediu atualização para esta versão: a tela de atualizar
    /// (como antes).
    UpdateNeeded,
}

/// Os dois estados em que a build PRO se troca **sozinha** pela grátis
/// (desenho de 25/11/2026, camada 2; o interruptor é `gate::AUTO_SWAP_TO_FREE`):
///
/// - este PC **nunca teve key** (`none` sem `had_key`: o exe veio de outra pessoa);
/// - a key **acabou ou foi bloqueada, com a resposta do servidor**: `expired`
///   só com a recusa assinada desta abertura (`ended_by_server_now`; pela data
///   do passe, sem servidor, a pessoa pode ter renovado), e `blocked` (a marca
///   só nasce de uma recusa assinada, e sem passe não há como perguntar de novo).
///
/// Nada mais troca sozinho: passe recusado (`none` com `had_key`), arquivo
/// ilegível, outro PC, data errada, sem servidor, atualização pedida e licença
/// valendo ficam no modo grátis (ou no PRO) e a troca, no clique. Puro.
#[allow(dead_code)]
pub fn switches_to_free_by_itself(state: &str, had_key: bool, ended_by_server_now: bool) -> bool {
    match state {
        "none" => !had_key,
        "expired" => ended_by_server_now,
        "blocked" => true,
        _ => false,
    }
}

/// Traduz a conferência do passe guardado (já com as marcas do servidor:
/// acabada, atualização pedida) para o portão. Puro.
pub fn verdict_from(result: &Option<Result<PassPayload, (PassError, Option<PassPayload>)>>) -> LicenseVerdict {
    match result {
        Some(Ok(_)) => LicenseVerdict::Active,
        Some(Err((PassError::VersionTooOld, _))) => LicenseVerdict::UpdateNeeded,
        _ => LicenseVerdict::FreeMode,
    }
}

/// Traduz o resultado da conferência para o estado da tela. Puro.
pub fn status_from(result: Option<Result<PassPayload, (PassError, Option<PassPayload>)>>, now: i64) -> LicenseStatus {
    let mut s = LicenseStatus {
        pro_build: PRO_BUILD,
        state: "none",
        reason: None,
        plan: None,
        license_expires_at: None,
        pass_expires_at: None,
        checked_at: None,
        refresh_due: false,
        app_unlocked: !PRO_BUILD,
        beta_tester: false,
        free_mode: false,
        had_key: false,
        preparing: false,
    };
    let fill = |s: &mut LicenseStatus, p: &PassPayload| {
        s.beta_tester = p.beta;
        s.plan = Some(p.plan);
        s.license_expires_at = p.lexp;
        s.pass_expires_at = Some(p.pexp);
        s.checked_at = Some(p.iat);
    };
    match result {
        None => {}
        Some(Ok(p)) => {
            fill(&mut s, &p);
            s.state = "active";
            s.refresh_due = now - p.iat >= REFRESH_AFTER_SECS;
        }
        Some(Err((err, payload))) => {
            if let Some(p) = &payload {
                fill(&mut s, p);
            }
            match err {
                // Passe velho (sem internet há mais de 2 dias), não a licença:
                // renovar resolve. Licença acabada é `expired`, abaixo.
                PassError::PassExpired => {
                    s.state = "refresh_needed";
                    s.refresh_due = true;
                }
                PassError::LicenseExpired => s.state = "expired",
                PassError::VersionTooOld => s.state = "update_needed",
                other => {
                    s.state = "invalid";
                    s.reason = Some(other.code());
                }
            }
        }
    }
    s
}

/// O servidor já disse que a licença acabou (`LicenseFile::ended`): isso vale
/// mais que o `lexp` do passe guardado. Outro PC, assinatura ruim e relógio
/// mexido continuam com o próprio motivo. Puro.
fn ended_by_server(
    result: Result<PassPayload, (PassError, Option<PassPayload>)>,
) -> Result<PassPayload, (PassError, Option<PassPayload>)> {
    match result {
        Ok(p) => Err((PassError::LicenseExpired, Some(p))),
        Err((PassError::PassExpired | PassError::VersionTooOld, p)) => Err((PassError::LicenseExpired, p)),
        other => other,
    }
}

/// O servidor pediu atualização para esta versão do app (`update_required`):
/// o passe guardado deixa de liberar o PRO até o app mudar de versão. Licença
/// acabada continua acabada (vale mais). Puro.
fn update_required_by_server(
    result: Result<PassPayload, (PassError, Option<PassPayload>)>,
) -> Result<PassPayload, (PassError, Option<PassPayload>)> {
    match result {
        Ok(p) => Err((PassError::VersionTooOld, Some(p))),
        Err((PassError::PassExpired, p)) => Err((PassError::VersionTooOld, p)),
        other => other,
    }
}

/// O servidor suspendeu a key por um pedido de reembolso (`refund_requested`,
/// recusa assinada na renovação): o passe guardado deixa de liberar o PRO, mas
/// nada é apagado, e uma renovação aceita tira a suspensão. Puro.
fn refund_hold_by_server(
    result: Result<PassPayload, (PassError, Option<PassPayload>)>,
) -> Result<PassPayload, (PassError, Option<PassPayload>)> {
    match result {
        Ok(p) => Err((PassError::RefundRequested, Some(p))),
        Err((PassError::PassExpired | PassError::VersionTooOld, p)) => Err((PassError::RefundRequested, p)),
        other => other,
    }
}

/// Pedir um passe novo agora? Quando o passe tem mais de uma hora, com a
/// atualização pedida pelo servidor, e também com a
/// licença acabada: quem renovou recebe o prazo novo na próxima renovação, sem
/// reiniciar o app. Sem passe guardado não há o que renovar. Puro.
pub fn should_refresh(status: &LicenseStatus, has_pass: bool) -> bool {
    // "Atualize o app" também pergunta: se o dono baixar a versão mínima, o PRO
    // volta sem a pessoa fazer nada.
    // Relógio errado também (auditoria de 19/11/2026, L-02): o passe novo traz a
    // hora do servidor, que é o que conserta um "maior horário visto" errado.
    has_pass
        && (status.refresh_due
            || status.state == "expired"
            || status.state == "update_needed"
            || (status.state == "invalid"
                && (status.reason == Some(PassError::ClockTampered.code()) || status.reason == Some(PassError::RefundRequested.code()))))
}

/// A chave pública da licença, montada dos quatro pedaços na hora. O
/// `black_box` impede o compilador de juntar os pedaços numa constante só de
/// 32 bytes no exe.
pub fn public_key() -> [u8; 32] {
    use std::hint::black_box;
    assemble_key([
        black_box(KEY_PIECE_0),
        black_box(refusal::KEY_PIECE_1),
        black_box(data::KEY_PIECE_2),
        black_box(client::KEY_PIECE_3),
    ])
}

/// Junta os pedaços e confere o resultado com o valor guardado à parte
/// (`pass::key_is_intact`). Não confere (um pedaço foi trocado e a conferência
/// não): devolve uma chave da qual ninguém tem a privada — o SHA-256 do que
/// foi montado —, e nenhum passe confere. Nunca uma chave fixa como zeros,
/// que é um ponto de ordem pequena e facilitaria forjar assinatura. Puro.
fn assemble_key(pieces: [[u8; 8]; 4]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, piece) in pieces.iter().enumerate() {
        out[i * 8..(i + 1) * 8].copy_from_slice(piece);
    }
    if pass::key_is_intact(&out) {
        return out;
    }
    let digest = ring::digest::digest(&ring::digest::SHA256, &out);
    let mut fallback = [0u8; 32];
    fallback.copy_from_slice(digest.as_ref());
    fallback
}

pub fn now_unix() -> i64 {
    chrono::Utc::now().timestamp()
}

pub fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// O estado da licença deste app: onde o arquivo mora, o id do PC e o arquivo
/// carregado. Um só por processo (`init`).
pub struct LicenseService {
    dir: PathBuf,
    machine: String,
    public_key: [u8; 32],
    api_base: String,
    file: Mutex<store::LicenseFile>,
    /// Uma ativação/renovação por vez.
    network: tokio::sync::Mutex<()>,
    /// Piso de hora próprio (só nos testes); sem ele, o do processo
    /// (`trusted_time::global`), que as respostas HTTPS do app alimentam.
    own_clock: Option<trusted_time::TrustedClock>,
    /// A segunda cópia do "maior horário visto", fora do `license.dat`.
    anchor: anchor::Anchor,
    /// O `license.dat` existia e não se lia quando o app abriu: pode ter tido
    /// um passe, então este PC nunca conta como "nunca teve chave".
    unreadable_at_start: bool,
    /// Nesta abertura o servidor respondeu, com recusa assinada, que a licença
    /// acabou (`license_expired`) ou foi bloqueada (`key_blocked`). Só na
    /// memória: a troca de edição sozinha só confia numa resposta desta vez.
    ended_by_server_now: std::sync::atomic::AtomicBool,
    /// O passe da memória ainda não está no `license.dat` (a gravação falhou).
    pending_save: std::sync::atomic::AtomicBool,
}

impl LicenseService {
    /// O serviço do app: piso de hora do processo e a âncora do sistema.
    pub fn for_app(dir: PathBuf, public_key: [u8; 32], api_base: String, hardware_id: Option<String>) -> Self {
        Self::build(dir, public_key, api_base, hardware_id, None, anchor::Anchor::system())
    }

    /// Nos testes: piso de hora e âncora só deste serviço (um teste não mexe
    /// no outro, nem no registro do PC). A âncora fica ao lado do arquivo.
    #[cfg(test)]
    pub fn new(dir: PathBuf, public_key: [u8; 32], api_base: String, hardware_id: Option<String>) -> Self {
        let anchor = anchor::Anchor::File(dir.join("license.anchor"));
        Self::build(dir, public_key, api_base, hardware_id, Some(trusted_time::TrustedClock::new()), anchor)
    }

    fn build(
        dir: PathBuf,
        public_key: [u8; 32],
        api_base: String,
        hardware_id: Option<String>,
        own_clock: Option<trusted_time::TrustedClock>,
        anchor: anchor::Anchor,
    ) -> Self {
        let (mut file, read) = store::load_checked(&dir);
        // Arquivo de antes da marca `hadPass` que tem passe: conta como ligada.
        if file.pass.is_some() {
            file.had_pass = true;
        }
        let machine = match hardware_id {
            Some(id) => id,
            None => {
                // Sem sinal de hardware: id aleatório guardado (DPAPI, então
                // copiar a pasta para outro PC não leva o id junto).
                if file.install_id.is_none() {
                    file.install_id = Some(client::new_nonce());
                    let _ = store::save(&dir, &file);
                }
                format!("install:{}", file.install_id.clone().unwrap_or_default())
            }
        };
        // O maior horário visto: o do arquivo ou o da âncora, o que for maior
        // (pôr de volta uma cópia velha do `license.dat` não rebobina o tempo).
        // Nunca além do que o passe guardado justifica — a hora assinada do
        // servidor mais os 2 dias —, então um horário errado para o futuro
        // gravado por uma build de antes não tranca ninguém.
        let mut seen = file.last_seen.max(anchor.load());
        if let Some(p) = file.pass.as_deref().and_then(|t| pass::decode_signed(t, &public_key).ok()) {
            seen = seen.min(p.iat.saturating_add(pass::MAX_OFFLINE_SECS)).max(p.iat);
        }
        file.last_seen = seen;
        let service = Self {
            dir,
            machine,
            public_key,
            api_base,
            file: Mutex::new(file),
            network: tokio::sync::Mutex::new(()),
            own_clock,
            anchor,
            unreadable_at_start: read == store::FileRead::Unreadable,
            ended_by_server_now: std::sync::atomic::AtomicBool::new(false),
            pending_save: std::sync::atomic::AtomicBool::new(false),
        };
        // O piso parte daqui e anda com o processo: com o relógio do PC parado
        // ou voltado, o tempo de app aberto continua contando.
        service.trusted().observe(seen);
        service
    }

    /// O piso de hora confiável que este serviço usa.
    fn trusted(&self) -> &trusted_time::TrustedClock {
        self.own_clock.as_ref().unwrap_or_else(|| trusted_time::global())
    }

    /// O "agora" dos prazos: o maior entre o relógio do PC, a hora ouvida de
    /// fora e o maior horário já visto (auditoria de 19/11/2026, L-01).
    fn effective_now(&self, file: &store::LicenseFile, clock: i64) -> i64 {
        clock.max(self.trusted().floor()).max(file.last_seen)
    }

    #[cfg(test)]
    pub fn machine(&self) -> &str {
        &self.machine
    }

    /// Confere o passe guardado. `clock` é o relógio do PC; os prazos contam
    /// pelo `effective_now`.
    fn check(&self, file: &store::LicenseFile, clock: i64) -> Option<Result<PassPayload, (PassError, Option<PassPayload>)>> {
        let token = file.pass.as_deref()?;
        let ctx = pass::VerifyContext {
            public_key: &self.public_key,
            machine: &self.machine,
            now: clock,
            last_seen: file.last_seen,
            trusted_floor: self.trusted().floor(),
            app_version: app_version(),
        };
        let mut result = pass::verify(token, &ctx).map_err(|e| (e, pass::decode_signed(token, &self.public_key).ok()));
        if file.update_required_for.as_deref() == Some(app_version()) {
            result = update_required_by_server(result);
        }
        if file.refund_hold {
            result = refund_hold_by_server(result);
        }
        Some(if file.ended { ended_by_server(result) } else { result })
    }

    /// Avança o "maior horário visto" e o grava no arquivo e na âncora (a cada
    /// `SEEN_STEP_SECS`, para não gravar a cada chamada). A hora ouvida de fora
    /// vale sempre; o relógio do PC só com o passe conferindo (`trusted_only`
    /// falso). Nunca além da emissão do passe + 2 dias: é o que basta para o
    /// passe não voltar a valer, e um relógio adiantado não grava o futuro
    /// (auditoria de 19/11/2026, L-02).
    fn note_time_seen(&self, file: &mut store::LicenseFile, payload: &PassPayload, clock: i64, trusted_only: bool) {
        if payload.m != self.machine {
            return;
        }
        let cap = payload.iat.saturating_add(pass::MAX_OFFLINE_SECS);
        let floor = self.trusted().floor();
        let target = if trusted_only { floor } else { floor.max(clock) }.min(cap);
        if target >= file.last_seen + SEEN_STEP_SECS || (target == cap && file.last_seen < cap) {
            file.last_seen = target;
            self.anchor.save(target);
            let _ = store::save(&self.dir, file);
        }
    }

    /// Estado agora (`clock` = o relógio do PC). Também avança o "maior horário
    /// visto".
    pub fn status(&self, clock: i64) -> LicenseStatus {
        let mut file = self.file.lock().unwrap_or_else(|p| p.into_inner());
        let result = self.check(&file, clock);
        match &result {
            Some(Ok(p)) => self.note_time_seen(&mut file, p, clock, false),
            Some(Err((_, Some(p)))) => self.note_time_seen(&mut file, p, clock, true),
            _ => {}
        }
        let now = self.effective_now(&file, clock);
        let mut status = status_from(result, now);
        // Sem passe porque o servidor bloqueou a key: a tela diz isso, em vez
        // de "nenhuma key".
        if status.state == "none" && file.blocked {
            status.state = "blocked";
        }
        status.had_key = file.ever_had_key() || self.unreadable_at_start;
        status
    }

    /// O servidor disse nesta abertura (recusa assinada, para este pedido) que
    /// a licença acabou ou foi bloqueada?
    #[allow(dead_code)]
    pub fn ended_by_server_now(&self) -> bool {
        self.ended_by_server_now.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn is_active(&self, now: i64) -> bool {
        let file = self.file.lock().unwrap_or_else(|p| p.into_inner());
        matches!(self.check(&file, now), Some(Ok(_)))
    }

    /// O que o portão faz com a licença guardada agora ([`LicenseVerdict`]).
    pub fn verdict(&self, now: i64) -> LicenseVerdict {
        let file = self.file.lock().unwrap_or_else(|p| p.into_inner());
        verdict_from(&self.check(&file, now))
    }

    /// Guarda um passe novo do servidor, só se ele conferir para este PC e
    /// trouxer o nonce mandado. Licença vencida também é guardada (a tela
    /// mostra "venceu"); passe de outro PC ou forjado, não. Os dados das
    /// funções PRO entram junto só se conferirem para o mesmo passe; senão
    /// ficam de fora (a função degrada) e o passe vale do mesmo jeito.
    fn accept(&self, grant: &client::Grant, nonce: &str, clock: i64) -> Result<LicenseStatus, String> {
        let token = grant.pass.as_str();
        let payload = pass::decode_signed(token, &self.public_key).map_err(|e| e.code().to_string())?;
        if payload.nonce != nonce {
            return Err("nonce_mismatch".into());
        }
        if payload.m != self.machine {
            return Err(PassError::WrongMachine.code().into());
        }
        // Assinado pelo servidor e com o nonce deste pedido: o `iat` é a hora
        // certa agora, seja qual for o relógio do PC. Os dados são conferidos
        // contra ela.
        let data = grant
            .data
            .as_deref()
            .filter(|d| data::verify_data(d, &self.public_key, &self.machine, &payload.lid, payload.iat).is_ok())
            .map(str::to_string);
        // O passe novo vai para o disco sem segurar a trava do arquivo (o
        // portão do PRO lê por ela; a licença nunca atrasa um launch).
        let mut next = self.file.lock().unwrap_or_else(|p| p.into_inner()).clone();
        next.pass = Some(token.to_string());
        next.had_pass = true;
        next.data = data;
        next.ended = false;
        next.blocked = false;
        // Renovou: o pedido de reembolso acabou (o dono recusou).
        next.refund_hold = false;
        // O servidor aceitou esta versão do app: o "atualize" de antes acabou.
        next.update_required_for = None;
        // O "maior horário visto" recomeça da hora do servidor, nunca do
        // relógio do PC (auditoria de 19/11/2026, L-02): com a data do PC no
        // futuro numa renovação, o futuro ficava gravado e, com o relógio de
        // volta ao certo, a key de quem pagou não abria mais. O piso também.
        next.last_seen = payload.iat;
        let saved = store::save_retrying(&self.dir, &next);
        let mut file = self.file.lock().unwrap_or_else(|p| p.into_inner());
        *file = next;
        self.trusted().reset(payload.iat);
        self.anchor.save(payload.iat);
        // Gravação falhou (antivírus segurando o `license.dat`): o passe novo
        // vale nesta abertura, e a gravação é tentada de novo antes de cada
        // renovação. Com o passe velho na memória, a próxima renovação mandaria
        // um passe mais velho que o último emitido (anotado no servidor).
        match saved {
            Ok(()) => self.pending_save.store(false, std::sync::atomic::Ordering::SeqCst),
            Err(error) => {
                self.pending_save.store(true, std::sync::atomic::Ordering::SeqCst);
                crate::log_msg::record_launch_log(
                    None,
                    "warn",
                    "license",
                    &log_msg!("License: saving the renewed pass failed ({{error}}). The app keeps using it and tries to save it again before the next renewal.", error = error),
                );
            }
        }
        // O passe conferiu (este PC, este pedido): os avisos que vieram com ele são desta chave.
        set_key_notices(grant.notices.as_ref());
        let result = self.check(&file, clock);
        let mut status = status_from(result, self.effective_now(&file, clock));
        status.had_key = true;
        Ok(status)
    }

    /// Os dados das funções PRO para a tela (`{ version, ...valores }`), ou
    /// `None` quando não dá para usá-los: build grátis, licença sem valer
    /// (vencida, encerrada, sem internet há mais de 2 dias, atualização
    /// pendente), ou dados ausentes/inválidos. Conferidos (assinatura, licença
    /// e PC do passe guardado, validade) a cada pedido.
    #[allow(dead_code)]
    pub fn feature_data(&self, now: i64) -> Option<serde_json::Value> {
        if !PRO_BUILD {
            return None;
        }
        let file = self.file.lock().unwrap_or_else(|p| p.into_inner());
        let Some(Ok(pass)) = self.check(&file, now) else {
            return None;
        };
        let token = file.data.as_deref()?;
        let now = self.effective_now(&file, now);
        let payload = data::verify_data(token, &self.public_key, &self.machine, &pass.lid, now).ok()?;
        Some(data::for_screen(&payload))
    }

    pub async fn activate(&self, raw_key: &str) -> Result<LicenseStatus, String> {
        let key = client::normalize_key(raw_key).ok_or_else(|| "invalid_key_format".to_string())?;
        let _guard = self.network.lock().await;
        let nonce = client::new_nonce();
        let grant = client::activate(&self.api_base, &key, &self.machine, app_version(), &nonce)
            .await
            .map_err(|e| e.code())?;
        self.accept(&grant, &nonce, now_unix())
    }

    /// Pede um passe novo. Sem passe guardado, não faz nada.
    pub async fn refresh(&self) -> Result<LicenseStatus, String> {
        self.refresh_with_clock(now_unix).await
    }

    /// [`refresh`](Self::refresh) com o relógio do PC por argumento (os testes
    /// põem o relógio onde querem).
    async fn refresh_with_clock(&self, clock: impl Fn() -> i64) -> Result<LicenseStatus, String> {
        let _guard = self.network.lock().await;
        self.retry_pending_save();
        self.adopt_newer_pass_on_disk();
        let current = self.file.lock().unwrap_or_else(|p| p.into_inner()).pass.clone();
        let Some(current) = current else {
            return Ok(self.status(clock()));
        };
        let nonce = client::new_nonce();
        match client::refresh(&self.api_base, &current, &self.machine, app_version(), &nonce).await {
            Ok(grant) => self.accept(&grant, &nonce, clock()),
            Err(client::ClientError::RefusedWithProof(code, proof)) if self.refusal_is_ours(&proof, &code, &nonce, &current) => {
                // Licença bloqueada ou vencida no servidor (e é ele quem diz:
                // a recusa veio assinada, para este pedido): o passe guardado
                // deixa de valer na hora, sem esperar os 2 dias.
                if code == "license_expired" || code == "key_blocked" {
                    self.ended_by_server_now.store(true, std::sync::atomic::Ordering::SeqCst);
                }
                match code.as_str() {
                    // Versão abaixo da mínima do servidor: o PRO trava com
                    // "atualização necessária" até o app atualizar. O passe e
                    // os dados ficam (nada do PRO é apagado).
                    "update_required" | "version_too_old" => {
                        let mut file = self.file.lock().unwrap_or_else(|p| p.into_inner());
                        file.update_required_for = Some(app_version().to_string());
                        let _ = store::save(&self.dir, &file);
                    }
                    // Vencida: o passe fica, marcado como acabado — a tela
                    // mostra até quando valia e oferece renovar ou voltar ao
                    // grátis (sem ele seria "nenhuma licença").
                    // Pedido de reembolso: o PRO fica suspenso (modo grátis), o
                    // passe e os dados ficam, e a renovação segue tentando.
                    "refund_requested" => {
                        let mut file = self.file.lock().unwrap_or_else(|p| p.into_inner());
                        file.refund_hold = true;
                        let _ = store::save(&self.dir, &file);
                    }
                    "license_expired" => {
                        let mut file = self.file.lock().unwrap_or_else(|p| p.into_inner());
                        file.ended = true;
                        let _ = store::save(&self.dir, &file);
                    }
                    "key_blocked" | "pass_invalid" => {
                        let mut file = self.file.lock().unwrap_or_else(|p| p.into_inner());
                        file.pass = None;
                        file.data = None;
                        // O passe sai, a lembrança de que houve um fica.
                        file.had_pass = true;
                        file.ended = false;
                        file.blocked = code == "key_blocked";
                        let _ = store::save(&self.dir, &file);
                    }
                    _ => {}
                }
                Err(code)
            }
            // Recusa sem assinatura que confira (auditoria de 19/11/2026, S-02):
            // pode ser erro passageiro do servidor, proxy, antivírus com inspeção
            // de TLS. Se ela mudaria o que está guardado, conta como erro de
            // rede — nada é apagado e o passe segue valendo até os 2 dias. As
            // outras (`rate_limited`...) nunca mexem em nada: só a mensagem.
            Err(client::ClientError::Refused(code) | client::ClientError::RefusedWithProof(code, _)) => {
                Err(if refusal::changes_stored_state(&code) { "network".to_string() } else { code })
            }
            Err(e) => Err(e.code()),
        }
    }

    /// A recusa é do servidor e é a resposta **deste** pedido? Assinatura,
    /// código, PC, nonce e (quando o passe mandado pôde ser lido) a licença.
    fn refusal_is_ours(&self, proof: &str, code: &str, nonce: &str, sent_pass: &str) -> bool {
        let sent = pass::decode_signed(sent_pass, &self.public_key).ok();
        let request = refusal::Request {
            public_key: &self.public_key,
            code,
            machine: &self.machine,
            nonce,
            license_id: sent.as_ref().map(|p| p.lid.as_str()),
        };
        match refusal::verify(proof, &request) {
            Some(answer) => {
                // A hora do servidor, assinada: também é piso.
                self.trusted().observe(answer.iat);
                true
            }
            None => false,
        }
    }

    /// O passe atual, para o atualizador mandar no cabeçalho do canal PRO.
    /// O passe da memória que não pôde ser gravado vai para o disco antes da
    /// renovação (sem segurar a trava do arquivo durante as tentativas).
    fn retry_pending_save(&self) {
        if !self.pending_save.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let current = self.file.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if store::save_retrying(&self.dir, &current).is_ok() {
            self.pending_save.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }

    /// Outro processo (o app reaberto, a outra edição) pode ter gravado um
    /// passe mais novo do que o da memória: vale o de maior `iat` que confere
    /// para este PC. Arquivo ilegível, passe de outro PC ou mais velho: nada muda.
    fn adopt_newer_pass_on_disk(&self) {
        let (disk, read) = store::load_checked(&self.dir);
        if read != store::FileRead::Read {
            return;
        }
        let Some(disk_payload) = disk.pass.as_deref().and_then(|p| pass::decode_signed(p, &self.public_key).ok()) else {
            return;
        };
        if disk_payload.m != self.machine {
            return;
        }
        let mut file = self.file.lock().unwrap_or_else(|p| p.into_inner());
        // Só por cima de um passe que existe na memória (auditoria L1): sem passe
        // (chave bloqueada, passe recusado, licença que acabou) o passe velho de
        // um disco que não pôde ser regravado não volta.
        let Some(memory_iat) = file.pass.as_deref().and_then(|p| pass::decode_signed(p, &self.public_key).ok()).map(|p| p.iat) else {
            return;
        };
        if memory_iat >= disk_payload.iat {
            return;
        }
        *file = disk;
        // O `iat` de um passe lido do disco não é hora fresca: só sobe o piso (auditoria L2).
        self.trusted().observe(disk_payload.iat);
    }

    pub fn current_pass(&self) -> Option<String> {
        self.file.lock().unwrap_or_else(|p| p.into_inner()).pass.clone()
    }
}

static SERVICE: OnceLock<LicenseService> = OnceLock::new();

/// Sobe o serviço uma vez, no `setup` do app.
pub fn init() -> &'static LicenseService {
    SERVICE.get_or_init(|| {
        let dir = license_dir();
        LicenseService::for_app(dir, public_key(), client::LICENSE_API_BASE.to_string(), machine::hardware_machine_id())
    })
}

/// Onde mora o `license.dat`: na pasta de dados **em uso**, como o resto dos
/// dados (fiscalização v3, F-22). Até 21/11/2026 ele ficava sempre na pasta
/// do perfil (`%LOCALAPPDATA%\Roblox Account Manager`), mesmo com
/// `RAM_DATA_DIR` ou no modo portátil: um teste numa pasta separada renovava
/// e regravava a licença de verdade.
///
/// Devolve a pasta e, quando for o caso, de onde trazer uma licença que já
/// existia: no modo portátil (ou sem pasta do perfil), quem ativou antes
/// tinha o arquivo na pasta do perfil, e ele é **copiado** uma vez (nunca
/// movido nem sobrescrito). Com `RAM_DATA_DIR` não se copia nada: a pasta de
/// teste começa sem key, e a licença de verdade fica intocada. Puro.
fn license_dir_plan(data_dir: PathBuf, profile_root: Option<PathBuf>, data_dir_forced: bool) -> (PathBuf, Option<PathBuf>) {
    let adopt_from = match profile_root {
        Some(root) if !data_dir_forced && root != data_dir => Some(root),
        _ => None,
    };
    (data_dir, adopt_from)
}

/// Copia o `license.dat` de `from` para `to` se `to` ainda não tem um. Nunca
/// sobrescreve nem apaga. Falha não impede nada: sem o arquivo, a pessoa ativa
/// de novo (mesma key, mesmo PC).
fn adopt_license_file(from: &std::path::Path, to: &std::path::Path) -> bool {
    let (src, dst) = (from.join(store::FILE_NAME), to.join(store::FILE_NAME));
    if !src.is_file() || dst.exists() {
        return false;
    }
    std::fs::create_dir_all(to).is_ok() && std::fs::copy(&src, &dst).is_ok()
}

/// A pasta do `license.dat` deste processo ([`license_dir_plan`]).
fn license_dir() -> PathBuf {
    use crate::data::settings::{app_data_root, get_runtime_data_dir, DATA_DIR_ENV};
    let forced = std::env::var_os(DATA_DIR_ENV).is_some_and(|v| !v.is_empty());
    let (dir, adopt_from) = license_dir_plan(get_runtime_data_dir(), app_data_root(), forced);
    if let Some(from) = adopt_from {
        adopt_license_file(&from, &dir);
    }
    dir
}

pub fn service() -> Option<&'static LicenseService> {
    SERVICE.get()
}

#[cfg(test)]
thread_local! {
    static TEST_PRO: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

/// Nos testes: liga/desliga o PRO desta thread sem passe nem servidor.
#[cfg(test)]
pub fn set_test_pro(active: Option<bool>) {
    TEST_PRO.with(|c| c.set(active));
}

/// A licença PRO vale agora? Na build grátis, sempre não.
pub fn is_pro_active() -> bool {
    #[cfg(test)]
    if let Some(forced) = TEST_PRO.with(|c| c.get()) {
        return forced && PRO_BUILD;
    }
    PRO_BUILD && service().is_some_and(|s| s.is_active(now_unix()))
}

/// Chamado no começo de cada comando PRO (e nas funções centrais deles).
///
/// Na build grátis nenhum código de produção chama isto (auditoria de
/// 19/11/2026, A-06): o que é PRO fica atrás de `#[cfg(feature = "pro")]` e os
/// comandos que continuam registrados são moldes que devolvem
/// `pro_required_error` direto. Se um dia o compilador parar de avisar que ela
/// "nunca é usada" na grátis, algum comando PRO voltou a ser compilado nela.
#[cfg_attr(not(test), expect(dead_code))]
pub fn require_pro(feature: ProFeature) -> Result<(), String> {
    if is_pro_active() {
        Ok(())
    } else {
        Err(pro_required_error(feature))
    }
}

/// Renova o passe em segundo plano: olha ao abrir e a cada 10 min, e renova
/// quando o passe tem mais de 1 hora. Falha de rede não faz nada (o passe
/// guardado vale 2 dias). Licença acabada também pergunta ao servidor
/// (`should_refresh`): quem renovou volta ao PRO sozinho. Depois de cada olhada
/// o portão da build PRO (`gate.rs`) é conferido: a key que acabou tranca o app
/// aqui (depois de um launch em andamento terminar), e a que voltou o abre.
pub fn spawn_refresh_loop() {
    tauri::async_runtime::spawn(async {
        loop {
            if let Some(svc) = service() {
                let st = svc.status(now_unix());
                if should_refresh(&st, svc.current_pass().is_some()) {
                    let _ = svc.refresh().await;
                }
                gate::reevaluate(now_unix(), crate::launch_queue_busy());
            }
            tokio::time::sleep(std::time::Duration::from_secs(REFRESH_LOOP_SECS)).await;
        }
    });
}

#[cfg(test)]
mod license_service_tests {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine as _;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

    /// ring não clona par de chaves: os testes guardam o PKCS#8 e remontam.
    #[derive(Clone)]
    struct TestKey(Vec<u8>);
    impl TestKey {
        fn new() -> Self {
            let rng = ring::rand::SystemRandom::new();
            TestKey(Ed25519KeyPair::generate_pkcs8(&rng).unwrap().as_ref().to_vec())
        }
        fn pair(&self) -> Ed25519KeyPair {
            Ed25519KeyPair::from_pkcs8(&self.0).unwrap()
        }
    }

    fn sign(key: &TestKey, p: &PassPayload) -> String {
        let kp = key.pair();
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(p).unwrap());
        let mut signed = pass::PASS_DOMAIN.to_vec();
        signed.extend_from_slice(body.as_bytes());
        format!("{body}.{}", URL_SAFE_NO_PAD.encode(kp.sign(&signed).as_ref()))
    }

    fn payload(machine: &str, nonce: &str, now: i64) -> PassPayload {
        PassPayload {
            v: 1,
            lid: "lic".into(),
            m: machine.into(),
            plan: Plan::Month,
            lexp: Some(now + 20 * 86_400),
            pexp: now + 7 * 86_400,
            iat: now,
            minv: "0.0.1".into(),
            nonce: nonce.into(),
            beta: false,
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("multialt-licsvc-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn pk(key: &TestKey) -> [u8; 32] {
        key.pair().public_key().as_ref().try_into().unwrap()
    }

    /// Servidor de mentira que assina com a chave do teste e devolve o nonce
    /// recebido — como o Worker de verdade.
    struct Signer {
        kp: TestKey,
        machine: String,
    }
    impl Respond for Signer {
        fn respond(&self, req: &Request) -> ResponseTemplate {
            let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
            let nonce = body["nonce"].as_str().unwrap_or_default();
            let p = payload(&self.machine, nonce, now_unix());
            let token = sign(&self.kp, &p);
            let data = sign_data(&self.kp, &p.lid, &self.machine, p.iat, p.pexp);
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "pass": token, "data": data }))
        }
    }

    /// Servidor que recusa a renovação **com a recusa assinada**, presa ao
    /// nonce do pedido — como o Worker de verdade.
    struct Refuser {
        kp: TestKey,
        machine: String,
        code: &'static str,
        status: u16,
    }
    impl Respond for Refuser {
        fn respond(&self, req: &Request) -> ResponseTemplate {
            let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
            let proof = refusal::license_refusal_tests::sign_refusal(
                &self.kp.pair(),
                refusal::REFUSAL_DOMAIN,
                &serde_json::json!({ "v": 1, "e": self.code, "m": self.machine, "nonce": body["nonce"], "lid": "lic", "iat": now_unix() }),
            );
            ResponseTemplate::new(self.status)
                .set_body_json(serde_json::json!({ "error": self.code, "refusal": proof, "minVersion": "99.0.0" }))
        }
    }

    async fn server_that_refuses(kp: &TestKey, code: &'static str, status: u16) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(Refuser { kp: kp.clone(), machine: "hw-1".into(), code, status })
            .mount(&server)
            .await;
        server
    }

    /// Os dados das funções PRO como o servidor assina (domínio próprio).
    fn sign_data(key: &TestKey, lid: &str, machine: &str, iat: i64, exp: i64) -> String {
        let kp = key.pair();
        let value = serde_json::json!({
            "v": 1, "lid": lid, "m": machine, "iat": iat, "exp": exp, "dv": 7,
            "d": { "fastFlagPresets": { "fps": { "FIntDebugForceMSAASamples": "0" } } }
        });
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&value).unwrap());
        let mut signed = data::DATA_DOMAIN.to_vec();
        signed.extend_from_slice(body.as_bytes());
        format!("{body}.{}", URL_SAFE_NO_PAD.encode(kp.sign(&signed).as_ref()))
    }

    /// Servidor que responde o passe certo com dados de outra origem.
    struct Reply {
        kp: TestKey,
        machine: String,
        data: fn(&TestKey, &PassPayload) -> Option<String>,
    }
    impl Respond for Reply {
        fn respond(&self, req: &Request) -> ResponseTemplate {
            let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
            let nonce = body["nonce"].as_str().unwrap_or_default();
            let p = payload(&self.machine, nonce, now_unix());
            let mut reply = serde_json::json!({ "pass": sign(&self.kp, &p) });
            if let Some(d) = (self.data)(&self.kp, &p) {
                reply["data"] = serde_json::json!(d);
            }
            ResponseTemplate::new(200).set_body_json(reply)
        }
    }

    async fn activated(dir: &std::path::Path, kp: &TestKey) -> LicenseService {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&server)
            .await;
        let svc = LicenseService::new(dir.to_path_buf(), pk(kp), server.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        svc
    }

    /// Fiscalização v3, F-03: a chave montada dos pedaços confere com o valor
    /// guardado à parte; trocar qualquer byte de um pedaço (sem trocar também
    /// a conferência) não dá a chave trocada — dá uma de que ninguém tem a privada.
    #[test]
    fn the_public_key_is_assembled_from_pieces_and_checked_elsewhere() {
        let key = public_key();
        assert!(pass::key_is_intact(&key));
        assert_ne!(key, [0u8; 32]);
        let pieces = [KEY_PIECE_0, refusal::KEY_PIECE_1, data::KEY_PIECE_2, client::KEY_PIECE_3];
        assert_eq!(assemble_key(pieces), key);
        for piece in 0..4 {
            for byte in 0..8 {
                let mut swapped = pieces;
                swapped[piece][byte] ^= 0x5a;
                let mut wanted = key;
                wanted[piece * 8 + byte] ^= 0x5a;
                let got = assemble_key(swapped);
                assert_ne!(got, wanted, "piece {piece} byte {byte}: a swapped key must not be used");
                assert_ne!(got, key);
                assert!(!pass::key_is_intact(&wanted));
            }
        }
        // Uma chave inteira de outra pessoa (sem mexer na conferência) também não.
        let other = TestKey::new();
        let theirs = pk(&other);
        let mut their_pieces = [[0u8; 8]; 4];
        for (i, p) in their_pieces.iter_mut().enumerate() {
            p.copy_from_slice(&theirs[i * 8..(i + 1) * 8]);
        }
        assert_ne!(assemble_key(their_pieces), theirs);
    }

    /// Um passe assinado por outra chave não vale com a chave trocada sem a
    /// conferência: o serviço monta a chave de fallback e recusa.
    #[tokio::test]
    async fn a_pass_signed_with_a_swapped_in_key_is_refused() {
        let other = TestKey::new();
        let theirs = pk(&other);
        let mut pieces = [[0u8; 8]; 4];
        for (i, p) in pieces.iter_mut().enumerate() {
            p.copy_from_slice(&theirs[i * 8..(i + 1) * 8]);
        }
        let dir = temp_dir("swapped-key");
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: other.clone(), machine: "hw-1".into() })
            .mount(&server)
            .await;
        let svc = LicenseService::new(dir.clone(), assemble_key(pieces), server.uri(), Some("hw-1".into()));
        assert!(svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.is_err());
        assert!(!svc.is_active(now_unix()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_maps_each_outcome() {
        let now = 1_800_000_000;
        let p = payload("m", "n", now - 100);
        assert_eq!(status_from(None, now).state, "none");
        let active = status_from(Some(Ok(p.clone())), now);
        assert_eq!((active.state, active.refresh_due, active.plan), ("active", false, Some(Plan::Month)));
        let stale = status_from(Some(Ok(payload("m", "n", now - REFRESH_AFTER_SECS))), now);
        assert!(stale.refresh_due);
        assert_eq!(status_from(Some(Err((PassError::PassExpired, Some(p.clone())))), now).state, "refresh_needed");
        assert_eq!(status_from(Some(Err((PassError::LicenseExpired, Some(p.clone())))), now).state, "expired");
        assert_eq!(status_from(Some(Err((PassError::VersionTooOld, None))), now).state, "update_needed");
        let bad = status_from(Some(Err((PassError::WrongMachine, None))), now);
        assert_eq!((bad.state, bad.reason), ("invalid", Some("wrong_machine")));
    }

    #[test]
    fn license_beta_tester_mark_comes_from_the_pass() {
        let now = 1_800_000_000;
        let mut p = payload("m", "n", now - 100);
        assert!(!status_from(Some(Ok(p.clone())), now).beta_tester);
        p.beta = true;
        assert!(status_from(Some(Ok(p.clone())), now).beta_tester);
        assert!(status_from(Some(Err((PassError::PassExpired, Some(p)))), now).beta_tester);
        assert!(!status_from(None, now).beta_tester);
        let json = serde_json::to_value(status_from(None, now)).unwrap();
        assert_eq!(json["betaTester"], serde_json::json!(false));
    }

    #[tokio::test]
    async fn activating_stores_a_pass_that_survives_a_restart() {
        let kp = TestKey::new();
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&server)
            .await;
        let dir = temp_dir("activate");
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        let st = svc.activate("ma-aaaa-bbbb-cccc-dddp").await.unwrap();
        assert_eq!(st.state, "active");
        // "Reiniciar o app": serviço novo lendo o mesmo arquivo.
        let again = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert!(again.is_active(now_unix()));
        // Outro PC com o mesmo arquivo não herda a licença.
        let other = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-2".into()));
        assert!(!other.is_active(now_unix()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_pass_for_another_machine_or_nonce_is_not_stored() {
        let kp = TestKey::new();
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-other".into() })
            .mount(&server)
            .await;
        let dir = temp_dir("wrongmachine");
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert_eq!(svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await, Err("wrong_machine".into()));
        assert!(svc.current_pass().is_none());

        // Resposta regravada (nonce de outro pedido).
        let replay = MockServer::start().await;
        let old = sign(&kp, &payload("hw-1", "old-nonce", now_unix()));
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "pass": old })))
            .mount(&replay)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), replay.uri(), Some("hw-1".into()));
        assert_eq!(svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await, Err("nonce_mismatch".into()));
        assert!(svc.current_pass().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_pass_signed_by_someone_else_is_refused() {
        let ours = TestKey::new();
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: TestKey::new(), machine: "hw-1".into() })
            .mount(&server)
            .await;
        let dir = temp_dir("forged");
        let svc = LicenseService::new(dir.clone(), pk(&ours), server.uri(), Some("hw-1".into()));
        assert_eq!(svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await, Err("bad_signature".into()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_mistyped_key_never_reaches_the_server() {
        let kp = TestKey::new();
        let dir = temp_dir("typo");
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw".into()));
        assert_eq!(svc.activate("not-a-key").await, Err("invalid_key_format".into()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Recusas da ativação de 25/11/2026: `refund_requested` (a key está
    /// suspensa por um pedido de reembolso) e `key_unused_expired` (venceu sem
    /// ser ativada em 14 dias). O código chega inteiro à tela, que tem a frase
    /// de cada um, e nada do que está guardado muda.
    #[tokio::test]
    async fn activation_refusals_for_refunds_and_unused_keys_reach_the_screen_and_change_nothing() {
        let kp = TestKey::new();
        let dir = temp_dir("refund-unused");
        let ok = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&ok)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), ok.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        let stored = svc.current_pass();
        for code in ["refund_requested", "key_unused_expired"] {
            for signed in [false, true] {
                let server = MockServer::start().await;
                let mock = Mock::given(method("POST")).and(path("/v1/activate"));
                if signed {
                    mock.respond_with(Refuser { kp: kp.clone(), machine: "hw-1".into(), code, status: 403 }).mount(&server).await;
                } else {
                    mock.respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": code })))
                        .mount(&server)
                        .await;
                }
                let other = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
                assert_eq!(other.activate("MA-AAAA-BBBB-CCCC-DDDP").await, Err(code.to_string()), "{code} signed={signed}");
                assert_eq!(other.current_pass(), stored, "{code}: the stored pass stays");
                assert!(other.is_active(now_unix()), "{code}: PRO keeps working on this PC");
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Pedido de reembolso (decisão do dono, 09/12/2026): a recusa ASSINADA na
    /// renovação suspende o PRO (modo grátis, tela com a frase do reembolso),
    /// mas o passe e o `license.dat` ficam, a renovação segue sendo tentada e,
    /// quando o servidor volta a aceitar, o PRO volta sozinho.
    #[tokio::test]
    async fn a_signed_refund_request_on_refresh_suspends_pro_and_lifts_by_itself() {
        let kp = TestKey::new();
        let dir = temp_dir("refund-refresh");
        activated(&dir, &kp).await;
        let stored = store::load(&dir).pass;
        let refused = server_that_refuses(&kp, "refund_requested", 403).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), refused.uri(), Some("hw-1".into()));
        assert!(svc.is_active(now_unix()), "before the answer PRO works");
        assert_eq!(svc.refresh().await, Err("refund_requested".into()));
        let st = svc.status(now_unix());
        assert_eq!((st.state, st.reason), ("invalid", Some("refund_requested")), "shown as the refund hold, not a bad key");
        assert!(!svc.is_active(now_unix()), "PRO is suspended");
        assert_eq!(svc.verdict(now_unix()), LicenseVerdict::FreeMode);
        assert!(should_refresh(&st, true), "keeps asking at the normal pace");
        assert!(svc.current_pass().is_some());
        assert_eq!(store::load(&dir).pass, stored, "the stored pass stays");
        // Reaberto o app, segue suspenso (a marca está no arquivo).
        let reopened = LicenseService::new(dir.clone(), pk(&kp), refused.uri(), Some("hw-1".into()));
        assert!(!reopened.is_active(now_unix()));
        // O dono recusou o reembolso: o servidor volta a aceitar.
        let ok = server_that_activates_and_renews(&kp).await;
        let back = LicenseService::new(dir.clone(), pk(&kp), ok.uri(), Some("hw-1".into()));
        assert!(!back.is_active(now_unix()));
        back.refresh().await.unwrap();
        assert!(back.is_active(now_unix()), "PRO comes back by itself");
        assert!(!store::load(&dir).refund_hold);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Sem assinatura (proxy, antivírus) ou sem internet, o PRO não suspende.
    #[tokio::test]
    async fn an_unsigned_refund_request_or_no_network_never_suspends_pro() {
        let kp = TestKey::new();
        let dir = temp_dir("refund-unsigned");
        activated(&dir, &kp).await;
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "refund_requested" })))
            .mount(&server)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("refund_requested".into()));
        assert!(svc.is_active(now_unix()));
        let offline = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert!(offline.refresh().await.is_err());
        assert!(offline.is_active(now_unix()));
        assert!(!store::load(&dir).refund_hold);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Servidor que assina como o [`Signer`] e guarda o passe que recebeu.
    struct Recorder {
        signer: Signer,
        seen: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    }
    impl Respond for Recorder {
        fn respond(&self, req: &Request) -> ResponseTemplate {
            let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
            if let Some(p) = body["pass"].as_str() {
                self.seen.lock().unwrap().push(p.to_string());
            }
            self.signer.respond(req)
        }
    }

    async fn signing_server(kp: &TestKey) -> MockServer {
        let server = MockServer::start().await;
        for route in ["/v1/activate", "/v1/refresh"] {
            Mock::given(method("POST"))
                .and(path(route))
                .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
                .mount(&server)
                .await;
        }
        server
    }

    /// Prende o `license.dat` como um antivírus: sem partilha, o rename por cima falha.
    #[cfg(windows)]
    fn hold_file(dir: &std::path::Path) -> std::fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(0).open(store::path_in(dir)).unwrap()
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_renewed_pass_that_cannot_be_saved_stays_in_memory_and_is_saved_before_the_next_renewal() {
        let kp = TestKey::new();
        let dir = temp_dir("held-file");
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let server = signing_server(&kp).await;
        let recording = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(Recorder { signer: Signer { kp: kp.clone(), machine: "hw-1".into() }, seen: seen.clone() })
            .mount(&recording)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        let before = svc.current_pass();
        let svc = LicenseService::new(dir.clone(), pk(&kp), recording.uri(), Some("hw-1".into()));
        let held = hold_file(&dir);
        svc.refresh().await.unwrap();
        let renewed = svc.current_pass();
        assert_ne!(renewed, before, "the new pass is used in memory");
        assert!(
            crate::log_msg::launch_log_since(None).iter().any(|l| l.key.as_deref().is_some_and(|k| k.starts_with("License: saving the renewed pass failed"))),
            "the failure is in the Console"
        );
        drop(held);
        assert_eq!(store::load(&dir).pass, before, "the disk still has the previous pass");
        // A renovação seguinte grava o passe da memória antes e renova com ele, não com o velho do disco.
        svc.retry_pending_save();
        assert_eq!(store::load(&dir).pass, renewed, "the pending pass reaches the disk");
        svc.refresh().await.unwrap();
        assert_eq!(seen.lock().unwrap().last().cloned(), renewed, "renewed with the newer pass");
        assert_eq!(store::load(&dir).pass, svc.current_pass());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_file_held_for_a_moment_is_saved_on_a_retry() {
        let kp = TestKey::new();
        let dir = temp_dir("held-moment");
        let server = signing_server(&kp).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        let before = svc.current_pass();
        let held = hold_file(&dir);
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            drop(held);
        });
        svc.refresh().await.unwrap();
        release.join().unwrap();
        assert_ne!(svc.current_pass(), before);
        assert_eq!(store::load(&dir).pass, svc.current_pass());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn refresh_renews_with_the_newest_pass_on_disk() {
        // Dois processos na mesma pasta: o A renova; o B, que leu o arquivo
        // antes, tem que renovar com o passe novo do A, não com o velho.
        let kp = TestKey::new();
        let dir = temp_dir("newest-on-disk");
        let server = signing_server(&kp).await;
        let a = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        a.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        let recorder_seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let recording = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(Recorder { signer: Signer { kp: kp.clone(), machine: "hw-1".into() }, seen: recorder_seen.clone() })
            .mount(&recording)
            .await;
        let b = LicenseService::new(dir.clone(), pk(&kp), recording.uri(), Some("hw-1".into()));
        let old = b.current_pass();
        // `iat` em segundos: o passe do A precisa ser de um segundo depois.
        tokio::time::sleep(std::time::Duration::from_millis(1_100)).await;
        a.refresh().await.unwrap();
        let newer = a.current_pass();
        assert_ne!(newer, old);
        b.refresh().await.unwrap();
        assert_eq!(recorder_seen.lock().unwrap().as_slice(), [newer.unwrap()], "B renewed with A's newer pass");
        // Um passe mais velho no disco não substitui o da memória.
        let newest_b = b.current_pass();
        let mut stale = store::load(&dir);
        stale.pass = old;
        store::save(&dir, &stale).unwrap();
        b.adopt_newer_pass_on_disk();
        assert_eq!(b.current_pass(), newest_b);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Auditoria L1: sem passe na memória (chave bloqueada, passe recusado) o
    /// passe que ficou no disco não volta.
    #[tokio::test]
    async fn a_pass_on_disk_is_never_adopted_when_memory_has_none() {
        let kp = TestKey::new();
        let dir = temp_dir("no-adopt-after-block");
        let server = signing_server(&kp).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        assert!(store::load(&dir).pass.is_some());
        svc.file.lock().unwrap().pass = None;
        svc.adopt_newer_pass_on_disk();
        assert_eq!(svc.current_pass(), None, "the old pass on disk must not come back");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Auditoria L2: adotar um passe do disco nunca baixa o piso de horário.
    #[tokio::test]
    async fn adopting_a_pass_from_disk_never_lowers_the_time_floor() {
        let kp = TestKey::new();
        let dir = temp_dir("adopt-floor");
        let server = signing_server(&kp).await;
        let a = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        a.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        let b = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        let ahead = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64 + 100_000;
        b.trusted().observe(ahead);
        tokio::time::sleep(std::time::Duration::from_millis(1_100)).await;
        a.refresh().await.unwrap();
        b.adopt_newer_pass_on_disk();
        assert_eq!(b.current_pass(), a.current_pass(), "the newer pass was adopted");
        assert!(b.trusted().floor() >= ahead, "the floor did not go down");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_blocked_key_loses_pro_on_the_next_refresh() {
        let kp = TestKey::new();
        let dir = temp_dir("blocked");
        let ok = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&ok)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), ok.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();

        let blocked = server_that_refuses(&kp, "key_blocked", 403).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), blocked.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("key_blocked".into()));
        assert!(!svc.is_active(now_unix()));
        // A tela da key diz "bloqueada", também depois de reiniciar.
        assert_eq!(svc.status(now_unix()).state, "blocked");
        let again = LicenseService::new(dir.clone(), pk(&kp), blocked.uri(), Some("hw-1".into()));
        assert_eq!(again.status(now_unix()).state, "blocked");
        // Outra key ativada apaga a marca.
        let svc = LicenseService::new(dir.clone(), pk(&kp), ok.uri(), Some("hw-1".into()));
        assert_eq!(svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap().state, "active");
        assert!(!store::load(&dir).blocked);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Passe ruim (não a key bloqueada): volta a "nenhuma key", sem dizer que
    /// a key foi bloqueada.
    #[tokio::test]
    async fn an_unreadable_pass_is_not_reported_as_a_blocked_key() {
        let kp = TestKey::new();
        let dir = temp_dir("pass-invalid");
        activated(&dir, &kp).await;
        let server = server_that_refuses(&kp, "pass_invalid", 401).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("pass_invalid".into()));
        assert_eq!(svc.status(now_unix()).state, "none");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn the_server_being_down_keeps_the_stored_pass() {
        let kp = TestKey::new();
        let dir = temp_dir("offline");
        let ok = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&ok)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), ok.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        let offline = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert_eq!(offline.refresh().await, Err("network".into()));
        assert!(offline.is_active(now_unix()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Fiscalização v3 (10.2), regra nº 1: o servidor de licenças fora do ar
    /// por mais de 2 dias não pode trancar quem pagou fora do app inteiro. O
    /// veredito para o portão é "sem servidor" (modo grátis), e o PRO continua
    /// sem valer: nenhum passe velho vira PRO.
    #[tokio::test]
    async fn a_license_server_down_for_more_than_two_days_gives_the_free_mode_never_pro() {
        let kp = TestKey::new();
        let dir = temp_dir("free-mode");
        let svc = activated(&dir, &kp).await;
        let now = now_unix();
        assert_eq!(svc.verdict(now), LicenseVerdict::Active);
        let later = now + pass::MAX_OFFLINE_SECS + 60;
        // O servidor não responde (nem a renovação de fundo).
        let offline = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert_eq!(offline.refresh_with_clock(|| later).await, Err("network".into()));
        assert_eq!(offline.status(later).state, "refresh_needed");
        assert_eq!(offline.verdict(later), LicenseVerdict::FreeMode);
        assert!(!offline.is_active(later), "an old pass never gives PRO");
        assert_eq!(offline.feature_data(later), None);
        // Uma recusa sem assinatura (proxy, antivírus, servidor com erro) também
        // conta como "sem servidor": modo grátis, nada apagado.
        let unsigned = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "license_expired" })))
            .mount(&unsigned)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), unsigned.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh_with_clock(|| later).await, Err("network".into()));
        assert_eq!(svc.verdict(later), LicenseVerdict::FreeMode);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Desenho de 25/11/2026 (camada 1): sem passe valendo, a build PRO abre no
    /// modo grátis em vez da tela da key — key que o servidor disse (assinado)
    /// que acabou ou foi bloqueada, licença que passou do fim, sem key, passe
    /// de outro PC —, inclusive depois dos 2 dias sem servidor. Só a
    /// atualização pedida continua trancando. Nada disso dá PRO.
    #[tokio::test]
    async fn without_a_valid_pass_the_verdict_is_the_free_mode_and_only_update_locks() {
        let kp = TestKey::new();
        let later = now_unix() + pass::MAX_OFFLINE_SECS + 60;
        for (code, name, want) in [
            ("license_expired", "ended", LicenseVerdict::FreeMode),
            ("key_blocked", "blocked", LicenseVerdict::FreeMode),
            ("update_required", "update", LicenseVerdict::UpdateNeeded),
        ] {
            let dir = temp_dir(&format!("free-mode-{name}"));
            let _ = activated(&dir, &kp).await;
            let refusing = server_that_refuses(&kp, code, 403).await;
            let svc = LicenseService::new(dir.clone(), pk(&kp), refusing.uri(), Some("hw-1".into()));
            assert_eq!(svc.refresh().await, Err(code.to_string()));
            assert_eq!(svc.verdict(now_unix()), want, "{code}");
            assert_eq!(svc.verdict(later), want, "{code} after 2 days without the server");
            assert!(!svc.is_active(now_unix()), "{code} never gives PRO");
            let _ = std::fs::remove_dir_all(&dir);
        }
        // Sem key nenhuma.
        let dir = temp_dir("free-mode-none");
        let none = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert_eq!(none.verdict(later), LicenseVerdict::FreeMode);
        let _ = std::fs::remove_dir_all(&dir);
        // Licença que passou do fim enquanto o app estava sem servidor.
        let dir = temp_dir("free-mode-lexp");
        let now = now_unix();
        let mut p = payload("hw-1", "n", now - 3 * 86_400);
        p.lexp = Some(now - 86_400);
        store::save(&dir, &store::LicenseFile { pass: Some(sign(&kp, &p)), ..Default::default() }).unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert_eq!(svc.status(now).state, "expired");
        assert_eq!(svc.verdict(now), LicenseVerdict::FreeMode);
        // Acabou pela data do passe, sem resposta do servidor: não é "acabou, com resposta".
        assert_eq!(svc.refresh().await, Err("network".into()));
        assert!(!svc.ended_by_server_now());
        let _ = std::fs::remove_dir_all(&dir);
        // Passe de outro PC.
        let dir = temp_dir("free-mode-other-pc");
        let p = payload("hw-2", "n", now - 3 * 86_400);
        store::save(&dir, &store::LicenseFile { pass: Some(sign(&kp, &p)), ..Default::default() }).unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert_eq!(svc.verdict(now), LicenseVerdict::FreeMode);
        assert_eq!(svc.status(now).reason, Some("wrong_machine"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Desenho de 25/11/2026, tabela "O que acontece em cada estado": só os dois
    /// primeiros trocam sozinhos.
    #[test]
    fn only_a_pc_that_never_had_a_key_or_a_key_the_server_ended_switches_by_itself() {
        assert!(switches_to_free_by_itself("none", false, false));
        assert!(switches_to_free_by_itself("expired", true, true));
        assert!(switches_to_free_by_itself("blocked", true, false));
        // Acabou pela data do passe, sem servidor agora: não troca.
        assert!(!switches_to_free_by_itself("expired", true, false));
        // Já teve passe e hoje está sem, ou arquivo ilegível: não troca.
        assert!(!switches_to_free_by_itself("none", true, false));
        assert!(!switches_to_free_by_itself("none", true, true));
        for state in ["active", "refresh_needed", "invalid", "update_needed"] {
            for had in [false, true] {
                for ended in [false, true] {
                    assert!(!switches_to_free_by_itself(state, had, ended), "{state} {had} {ended}");
                }
            }
        }
    }

    #[test]
    fn the_verdict_maps_each_outcome() {
        let now = 1_800_000_000;
        let p = payload("m", "n", now);
        assert_eq!(verdict_from(&None), LicenseVerdict::FreeMode);
        assert_eq!(verdict_from(&Some(Ok(p.clone()))), LicenseVerdict::Active);
        assert_eq!(verdict_from(&Some(Err((PassError::VersionTooOld, Some(p.clone()))))), LicenseVerdict::UpdateNeeded);
        for err in [
            PassError::PassExpired,
            PassError::LicenseExpired,
            PassError::WrongMachine,
            PassError::ClockTampered,
            PassError::BadSignature,
            PassError::Malformed,
        ] {
            assert_eq!(verdict_from(&Some(Err((err.clone(), Some(p.clone()))))), LicenseVerdict::FreeMode, "{err:?}");
        }
        // O estado que a tela vê nunca nasce no modo grátis: quem diz é o portão.
        assert!(!status_from(Some(Err((PassError::PassExpired, Some(p)))), now).free_mode);
    }

    /// Desenho de 25/11/2026, "Como saber que o PC nunca teve chave": sem
    /// `license.dat`, ou com um que só guarda `installId`/`lastSeen`, o PC
    /// nunca teve chave. Depois de ativar, teve — e continua tendo quando o
    /// servidor recusa o passe e ele sai (`pass_invalid`), também depois de
    /// reiniciar.
    #[tokio::test]
    async fn the_status_tells_a_pc_that_never_had_a_key_from_one_that_lost_it() {
        let kp = TestKey::new();
        let now = now_unix();
        let dir = temp_dir("never-had");
        let fresh = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), None);
        let st = fresh.status(now);
        assert_eq!((st.state, st.had_key), ("none", false));
        // Sem sinal de hardware o app grava um `license.dat` só com o `installId`:
        // continua "nunca teve".
        assert!(store::load(&dir).install_id.is_some());
        let again = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), None);
        assert!(!again.status(now).had_key);
        let _ = std::fs::remove_dir_all(&dir);

        let dir = temp_dir("had-then-lost");
        let svc = activated(&dir, &kp).await;
        assert!(svc.status(now_unix()).had_key);
        assert!(store::load(&dir).had_pass);
        let server = server_that_refuses(&kp, "pass_invalid", 401).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("pass_invalid".into()));
        let st = svc.status(now_unix());
        assert_eq!((st.state, st.had_key), ("none", true));
        assert!(!svc.ended_by_server_now(), "a refused pass is not an ended key");
        let restarted = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert!(restarted.status(now_unix()).had_key);
        assert_eq!(restarted.verdict(now_unix()), LicenseVerdict::FreeMode);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Um `license.dat` que existe e não se lê pode ter tido um passe: nunca
    /// conta como "nunca teve chave". O resto do app continua tratando como
    /// vazio (estado `none`, modo grátis).
    #[test]
    fn an_unreadable_license_file_never_counts_as_never_having_had_a_key() {
        let kp = TestKey::new();
        let dir = temp_dir("unreadable");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(store::path_in(&dir), b"MLD1not-really-sealed").unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        let st = svc.status(now_unix());
        assert_eq!((st.state, st.had_key), ("none", true));
        assert_eq!(svc.verdict(now_unix()), LicenseVerdict::FreeMode);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// "Acabou, com a resposta do servidor nesta abertura": só a recusa
    /// assinada desta vez (`license_expired`, `key_blocked`) conta. A marca de
    /// uma abertura anterior, uma recusa sem assinatura ou a falta de rede, não.
    #[tokio::test]
    async fn only_a_signed_answer_in_this_run_says_the_key_ended() {
        let kp = TestKey::new();
        for code in ["license_expired", "key_blocked"] {
            let dir = temp_dir(&format!("ended-now-{code}"));
            let _ = activated(&dir, &kp).await;
            let refusing = server_that_refuses(&kp, code, 403).await;
            let svc = LicenseService::new(dir.clone(), pk(&kp), refusing.uri(), Some("hw-1".into()));
            assert!(!svc.ended_by_server_now());
            assert_eq!(svc.refresh().await, Err(code.to_string()));
            assert!(svc.ended_by_server_now(), "{code}");
            // Na abertura seguinte, sem falar com o servidor: só a marca guardada.
            let next_run = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
            assert!(!next_run.ended_by_server_now(), "{code}");
            assert!(next_run.status(now_unix()).had_key);
            let _ = std::fs::remove_dir_all(&dir);
        }
        // Recusa sem assinatura que confira: conta como rede, nada muda.
        let dir = temp_dir("ended-now-unsigned");
        let _ = activated(&dir, &kp).await;
        let unsigned = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "license_expired" })))
            .mount(&unsigned)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), unsigned.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("network".into()));
        assert!(!svc.ended_by_server_now());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Fiscalização v3, F-22: o `license.dat` segue a pasta de dados em uso.
    /// Com `RAM_DATA_DIR` (teste numa pasta separada) a licença de verdade não
    /// é lida nem regravada; no modo portátil, a de antes é copiada uma vez.
    #[test]
    fn the_license_file_follows_the_data_folder_in_use() {
        let profile = PathBuf::from("C:/Users/x/AppData/Local/Roblox Account Manager");
        // Normal: a pasta de dados é a do perfil — nada muda para ninguém.
        assert_eq!(license_dir_plan(profile.clone(), Some(profile.clone()), false), (profile.clone(), None));
        // `RAM_DATA_DIR`: a pasta do teste, sem trazer a licença de verdade.
        let test = PathBuf::from("D:/e2e/data");
        assert_eq!(license_dir_plan(test.clone(), Some(profile.clone()), true), (test.clone(), None));
        // Portátil (pasta do exe): a pasta do exe, trazendo a licença de antes.
        let portable = PathBuf::from("D:/MultiAlt");
        assert_eq!(license_dir_plan(portable.clone(), Some(profile.clone()), false), (portable.clone(), Some(profile)));
        // Sem pasta do perfil: a de dados, sem cópia.
        assert_eq!(license_dir_plan(portable.clone(), None, false), (portable, None));
        // O app usa isto, não mais a pasta do perfil direto.
        let source = include_str!("mod.rs");
        let init = &source[source.find("pub fn init()").expect("init")..];
        let init = &init[..init.find("\n}\n").expect("end of init")];
        assert!(init.contains("license_dir()"), "{init}");
        assert!(!init.contains("app_data_root()"), "{init}");
    }

    /// A cópia da licença de antes nunca sobrescreve a que já está na pasta
    /// em uso, nem apaga a de origem.
    #[test]
    fn adopting_the_old_license_file_copies_once_and_never_overwrites() {
        let from = temp_dir("adopt-from");
        let to = temp_dir("adopt-to");
        std::fs::create_dir_all(&from).unwrap();
        assert!(!adopt_license_file(&from, &to), "nothing to copy");
        std::fs::write(from.join(store::FILE_NAME), b"old").unwrap();
        assert!(adopt_license_file(&from, &to));
        assert_eq!(std::fs::read(to.join(store::FILE_NAME)).unwrap(), b"old");
        assert_eq!(std::fs::read(from.join(store::FILE_NAME)).unwrap(), b"old", "the source stays");
        std::fs::write(to.join(store::FILE_NAME), b"mine").unwrap();
        assert!(!adopt_license_file(&from, &to));
        assert_eq!(std::fs::read(to.join(store::FILE_NAME)).unwrap(), b"mine");
        let _ = std::fs::remove_dir_all(&from);
        let _ = std::fs::remove_dir_all(&to);
    }

    /// A key é presa a um PC (14/11/2026): não existe "desativar neste PC" no
    /// app — nem comando, nem chamada ao servidor. Quem troca é o dono, pelo painel.
    #[test]
    fn there_is_no_self_service_deactivation() {
        let lib = include_str!("../lib.rs");
        let commands = include_str!("commands.rs");
        let client = include_str!("client.rs");
        let needle = ["license", "_deactivate"].concat();
        assert!(!lib.contains(&needle), "lib.rs registra {needle}");
        assert!(!commands.contains(&needle), "commands.rs tem {needle}");
        assert!(!client.contains(&["/v1/", "deactivate"].concat()), "client.rs chama o deactivate");
    }

    #[test]
    fn the_pass_is_renewed_every_hour() {
        let now = 1_800_000_000;
        assert_eq!(REFRESH_AFTER_SECS, 3600);
        assert!(!status_from(Some(Ok(payload("m", "n", now - 3599))), now).refresh_due);
        assert!(status_from(Some(Ok(payload("m", "n", now - 3600))), now).refresh_due);
        assert!(REFRESH_LOOP_SECS as i64 <= REFRESH_AFTER_SECS / 2, "o laço olha mais vezes do que renova");
    }

    /// Sem internet, o PRO segue com o passe guardado por 2 dias da última
    /// renovação — e não mais que isso.
    #[test]
    fn offline_pro_lasts_two_days_from_the_last_renewal() {
        let kp = TestKey::new();
        let dir = temp_dir("two-days");
        let now = now_unix();
        let p = payload("hw-1", "n", now);
        store::save(&dir, &store::LicenseFile { pass: Some(sign(&kp, &p)), last_seen: now, ..Default::default() }).unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert!(svc.is_active(now + 2 * 86_400 - 1));
        assert!(!svc.is_active(now + 2 * 86_400));
        assert_eq!(svc.status(now + 2 * 86_400).state, "refresh_needed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `update_required` na renovação: o PRO trava com "atualize" (sem apagar o
    /// passe nem os dados) e volta quando o app muda de versão.
    #[tokio::test]
    async fn update_required_locks_pro_until_the_app_updates() {
        let kp = TestKey::new();
        let dir = temp_dir("update-required");
        activated(&dir, &kp).await;
        let old = server_that_refuses(&kp, "update_required", 426).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), old.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("update_required".into()));
        let st = svc.status(now_unix());
        assert_eq!(st.state, "update_needed");
        assert!(!svc.is_active(now_unix()));
        assert!(should_refresh(&st, true), "pergunta de novo: o dono pode baixar a versão mínima");
        let file = store::load(&dir);
        assert!(file.pass.is_some() && file.data.is_some(), "nada do PRO é apagado");
        // "Atualizou": outra versão do app não herda o aviso.
        let mut file = store::load(&dir);
        file.update_required_for = Some("0.0.1-older".into());
        store::save(&dir, &file).unwrap();
        let updated = LicenseService::new(dir.clone(), pk(&kp), old.uri(), Some("hw-1".into()));
        assert!(updated.is_active(now_unix()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Renovação que dá certo apaga o "atualize" (o dono baixou a versão mínima).
    #[tokio::test]
    async fn a_successful_renewal_clears_update_required() {
        let kp = TestKey::new();
        let dir = temp_dir("update-cleared");
        let svc = activated(&dir, &kp).await;
        {
            let mut file = svc.file.lock().unwrap();
            file.update_required_for = Some(app_version().into());
        }
        assert_eq!(svc.status(now_unix()).state, "update_needed");
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&server)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        {
            let mut file = svc.file.lock().unwrap();
            file.update_required_for = Some(app_version().into());
        }
        assert_eq!(svc.refresh().await.unwrap().state, "active");
        assert_eq!(store::load(&dir).update_required_for, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Os dados das funções PRO vêm com o passe, ficam guardados com ele e
    /// funcionam sem internet enquanto ele valer. Na grátis, nunca.
    #[tokio::test]
    async fn pro_data_comes_with_the_pass_and_works_offline() {
        let kp = TestKey::new();
        let dir = temp_dir("pro-data");
        let svc = activated(&dir, &kp).await;
        let now = now_unix();
        let expected = serde_json::json!({ "version": 7, "fastFlagPresets": { "fps": { "FIntDebugForceMSAASamples": "0" } } });
        assert_eq!(svc.feature_data(now), PRO_BUILD.then(|| expected.clone()));
        let offline = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert_eq!(offline.refresh().await, Err("network".into()));
        assert_eq!(offline.feature_data(now + 3600), PRO_BUILD.then(|| expected.clone()));
        // Passe velho demais (sem internet há 2 dias): os dados param junto.
        assert_eq!(offline.feature_data(now + 2 * 86_400), None);
        // Outro PC com o mesmo arquivo não leva os dados.
        let other = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-2".into()));
        assert_eq!(other.feature_data(now), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Sem os dados, com dados forjados ou de outra licença: o PRO vale (o passe
    /// é bom), só a função que precisa deles degrada.
    #[tokio::test]
    async fn missing_or_forged_pro_data_degrades_without_touching_the_license() {
        let kp = TestKey::new();
        let cases: [(&str, fn(&TestKey, &PassPayload) -> Option<String>); 3] = [
            ("none", |_, _| None),
            ("forged", |_, p| Some(sign_data(&TestKey::new(), &p.lid, &p.m, p.iat, p.pexp))),
            ("other-license", |k, p| Some(sign_data(k, "lic_other", &p.m, p.iat, p.pexp))),
        ];
        for (name, data) in cases {
            let dir = temp_dir(&format!("bad-data-{name}"));
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/v1/activate"))
                .respond_with(Reply { kp: kp.clone(), machine: "hw-1".into(), data })
                .mount(&server)
                .await;
            let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
            assert_eq!(svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap().state, "active", "{name}");
            assert!(svc.is_active(now_unix()), "{name}");
            assert_eq!(svc.feature_data(now_unix()), None, "{name}");
            assert_eq!(store::load(&dir).data, None, "{name}: dado ruim nem é guardado");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// Key encerrada: o passe e os dados saem juntos.
    #[tokio::test]
    async fn an_ended_key_takes_the_pro_data_with_it() {
        let kp = TestKey::new();
        let dir = temp_dir("blocked-data");
        activated(&dir, &kp).await;
        let blocked = server_that_refuses(&kp, "key_blocked", 403).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), blocked.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("key_blocked".into()));
        assert_eq!(svc.feature_data(now_unix()), None);
        assert_eq!(store::load(&dir).data, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Licença acabada: o PRO trava, e os dados também (a função degrada),
    /// mas nada é apagado — quem renovar volta com tudo.
    #[tokio::test]
    async fn an_expired_license_keeps_its_data_but_does_not_use_it() {
        let kp = TestKey::new();
        let dir = temp_dir("expired-data");
        let svc = activated(&dir, &kp).await;
        {
            let mut file = svc.file.lock().unwrap();
            file.ended = true;
        }
        assert_eq!(svc.feature_data(now_unix()), None);
        assert!(svc.file.lock().unwrap().data.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn without_hardware_signals_a_stored_random_id_is_used() {
        let kp = TestKey::new();
        let dir = temp_dir("installid");
        let a = LicenseService::new(dir.clone(), pk(&kp), "http://x".into(), None);
        assert!(a.machine().starts_with("install:"));
        let b = LicenseService::new(dir.clone(), pk(&kp), "http://x".into(), None);
        assert_eq!(a.machine(), b.machine());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_status_says_when_the_server_last_confirmed_the_key() {
        let now = 1_800_000_000;
        let p = payload("m", "n", now - 3 * 86_400);
        let st = status_from(Some(Ok(p.clone())), now);
        assert_eq!((st.checked_at, st.refresh_due, st.license_expires_at), (Some(now - 3 * 86_400), true, p.lexp));
        // Sem passe, nada a mostrar.
        assert_eq!(status_from(None, now).checked_at, None);
    }

    #[test]
    fn a_lifetime_key_has_no_end_date() {
        let now = 1_800_000_000;
        let mut p = payload("m", "n", now);
        p.plan = Plan::Lifetime;
        p.lexp = None;
        let st = status_from(Some(Ok(p)), now);
        assert_eq!((st.state, st.plan, st.license_expires_at), ("active", Some(Plan::Lifetime), None));
    }

    /// O "acabou" do servidor vence o prazo do passe; os outros motivos ficam.
    #[test]
    fn the_servers_ended_verdict_wins_over_the_pass() {
        let p = payload("m", "n", 1_800_000_000);
        assert_eq!(ended_by_server(Ok(p.clone())), Err((PassError::LicenseExpired, Some(p.clone()))));
        assert_eq!(
            ended_by_server(Err((PassError::PassExpired, Some(p.clone())))),
            Err((PassError::LicenseExpired, Some(p.clone())))
        );
        assert_eq!(
            ended_by_server(Err((PassError::VersionTooOld, Some(p.clone())))),
            Err((PassError::LicenseExpired, Some(p.clone())))
        );
        for other in [PassError::WrongMachine, PassError::ClockTampered, PassError::BadSignature] {
            assert_eq!(ended_by_server(Err((other.clone(), None))), Err((other, None)));
        }
    }

    #[test]
    fn an_ended_license_keeps_asking_the_server_so_a_renewal_comes_back() {
        let now = 1_800_000_000;
        let fresh = status_from(Some(Ok(payload("m", "n", now))), now);
        assert!(!should_refresh(&fresh, true));
        let day_old = status_from(Some(Ok(payload("m", "n", now - REFRESH_AFTER_SECS))), now);
        assert!(should_refresh(&day_old, true));
        let ended = status_from(Some(Err((PassError::LicenseExpired, Some(payload("m", "n", now))))), now);
        assert!(should_refresh(&ended, true));
        // Sem passe guardado (desativado, bloqueado), não há o que perguntar.
        assert!(!should_refresh(&ended, false));
        assert!(!should_refresh(&status_from(None, now), false));
    }

    /// Licença acabada (`lexp` no passado) é `expired` — mesmo com o passe
    /// também velho. Só o passe velho, com a licença no prazo, é falta de
    /// internet (`refresh_needed`), e a data de fim continua à vista.
    #[test]
    fn an_ended_license_is_not_mistaken_for_being_offline() {
        let kp = TestKey::new();
        let now = now_unix();
        let dir = temp_dir("ended-vs-offline");
        let mut p = payload("hw-1", "n", now - 30 * 86_400);
        p.lexp = Some(now - 86_400);
        store::save(&dir, &store::LicenseFile { pass: Some(sign(&kp, &p)), ..Default::default() }).unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        let st = svc.status(now);
        assert_eq!((st.state, st.license_expires_at), ("expired", Some(now - 86_400)));
        assert!(!svc.is_active(now));

        let mut p = payload("hw-1", "n", now - 10 * 86_400);
        p.lexp = Some(now + 5 * 86_400);
        store::save(&dir, &store::LicenseFile { pass: Some(sign(&kp, &p)), ..Default::default() }).unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        let st = svc.status(now);
        assert_eq!((st.state, st.license_expires_at, st.checked_at), ("refresh_needed", Some(now + 5 * 86_400), Some(now - 10 * 86_400)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// O servidor diz que a licença venceu: o passe fica guardado (a tela mostra
    /// até quando valia), mas o PRO trava na hora — também depois de reiniciar.
    #[tokio::test]
    async fn a_license_the_server_says_ended_keeps_its_pass_and_reads_expired() {
        let kp = TestKey::new();
        let dir = temp_dir("server-ended");
        let ok = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&ok)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), ok.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();

        let ended = server_that_refuses(&kp, "license_expired", 403).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), ended.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("license_expired".into()));
        assert!(svc.current_pass().is_some());
        assert!(!svc.is_active(now_unix()));
        let st = svc.status(now_unix());
        assert_eq!(st.state, "expired");
        assert!(st.license_expires_at.is_some(), "a data de fim continua à vista");

        let again = LicenseService::new(dir.clone(), pk(&kp), ended.uri(), Some("hw-1".into()));
        assert_eq!(again.status(now_unix()).state, "expired");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Renovou depois de acabar: a próxima renovação traz o PRO de volta.
    #[tokio::test]
    async fn renewing_after_the_end_brings_pro_back() {
        let kp = TestKey::new();
        let dir = temp_dir("renewed");
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
            .mount(&server)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();
        {
            let mut file = svc.file.lock().unwrap();
            file.ended = true;
        }
        assert_eq!(svc.status(now_unix()).state, "expired");
        assert_eq!(svc.refresh().await.unwrap().state, "active");
        assert!(svc.is_active(now_unix()));
        assert!(!store::load(&dir).ended);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // --- Auditoria de 19/11/2026: S-02 (recusa só vale assinada pelo servidor) ---

    /// Qualquer corpo com `"error":"key_blocked"` ou `"pass_invalid"`, com
    /// qualquer status, apagava o passe e os dados de quem pagou (a key em texto
    /// não é guardada). Sem a assinatura do servidor, a recusa conta como erro
    /// de rede: nada guardado muda e o PRO segue valendo.
    #[tokio::test]
    async fn an_unsigned_refusal_never_touches_what_is_stored() {
        let kp = TestKey::new();
        for (code, status) in [
            ("key_blocked", 403u16),
            ("pass_invalid", 401),
            ("pass_invalid", 500),
            ("key_blocked", 200),
            ("license_expired", 403),
            ("update_required", 426),
            ("version_too_old", 426),
        ] {
            let dir = temp_dir(&format!("unsigned-{code}-{status}"));
            activated(&dir, &kp).await;
            let before = store::load(&dir);
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/v1/refresh"))
                .respond_with(ResponseTemplate::new(status).set_body_json(serde_json::json!({ "error": code, "minVersion": "99.0.0" })))
                .mount(&server)
                .await;
            let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
            assert_eq!(svc.refresh().await, Err("network".into()), "{code} {status}");
            assert!(svc.is_active(now_unix()), "{code} {status}: PRO must keep working");
            assert_eq!(svc.status(now_unix()).state, "active", "{code} {status}");
            let after = store::load(&dir);
            assert_eq!(
                (after.pass, after.data, after.ended, after.blocked, after.update_required_for),
                (before.pass, before.data, false, false, None),
                "{code} {status}: nothing stored may change"
            );
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// Recusa "assinada" que não é a resposta do servidor a este pedido:
    /// outra chave, resposta regravada (outro nonce), outro PC, outro código.
    #[tokio::test]
    async fn a_refusal_that_is_not_the_servers_answer_to_this_request_is_ignored() {
        use refusal::license_refusal_tests::sign_refusal;
        let kp = TestKey::new();
        let forger = TestKey::new();
        let now = now_unix();
        let proofs = [
            ("another key", sign_refusal(&forger.pair(), refusal::REFUSAL_DOMAIN, &serde_json::json!({ "v": 1, "e": "key_blocked", "m": "hw-1", "nonce": "x", "lid": "lic", "iat": now }))),
            ("replayed", sign_refusal(&kp.pair(), refusal::REFUSAL_DOMAIN, &serde_json::json!({ "v": 1, "e": "key_blocked", "m": "hw-1", "nonce": "an-older-request", "lid": "lic", "iat": now }))),
            ("pass domain", sign_refusal(&kp.pair(), pass::PASS_DOMAIN, &serde_json::json!({ "v": 1, "e": "key_blocked", "m": "hw-1", "nonce": "x", "lid": "lic", "iat": now }))),
            ("garbage", "not.a.refusal".to_string()),
        ];
        for (name, proof) in proofs {
            let dir = temp_dir(&format!("bad-refusal-{}", name.replace(' ', "-")));
            activated(&dir, &kp).await;
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/v1/refresh"))
                .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "key_blocked", "refusal": proof })))
                .mount(&server)
                .await;
            let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
            assert_eq!(svc.refresh().await, Err("network".into()), "{name}");
            assert!(svc.is_active(now_unix()), "{name}");
            assert!(store::load(&dir).pass.is_some() && !store::load(&dir).blocked, "{name}");
            let _ = std::fs::remove_dir_all(&dir);
        }
        // Com o nonce certo deste pedido: assinada por outra chave, para outro
        // PC, ou com o código do corpo trocado.
        for (name, signer, machine, signed_code, body_code) in [
            ("right nonce, another key", forger.clone(), "hw-1", "key_blocked", "key_blocked"),
            ("other machine", kp.clone(), "hw-2", "key_blocked", "key_blocked"),
            ("other code", kp.clone(), "hw-1", "license_expired", "key_blocked"),
        ] {
            let dir = temp_dir(&format!("bad-refusal-{}", name.replace(' ', "-")));
            activated(&dir, &kp).await;
            let server = MockServer::start().await;
            struct Swapped(TestKey, &'static str, &'static str, &'static str);
            impl Respond for Swapped {
                fn respond(&self, req: &Request) -> ResponseTemplate {
                    let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
                    let proof = refusal::license_refusal_tests::sign_refusal(
                        &self.0.pair(),
                        refusal::REFUSAL_DOMAIN,
                        &serde_json::json!({ "v": 1, "e": self.2, "m": self.1, "nonce": body["nonce"], "lid": "lic", "iat": now_unix() }),
                    );
                    ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": self.3, "refusal": proof }))
                }
            }
            Mock::given(method("POST"))
                .and(path("/v1/refresh"))
                .respond_with(Swapped(signer, machine, signed_code, body_code))
                .mount(&server)
                .await;
            let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
            assert_eq!(svc.refresh().await, Err("network".into()), "{name}");
            assert!(svc.is_active(now_unix()), "{name}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// `rate_limited` (o servidor segura quem renova demais) nunca vem assinado
    /// e nunca mexe em nada: a tela só mostra a mensagem dele.
    #[tokio::test]
    async fn being_rate_limited_changes_nothing_and_keeps_its_own_message() {
        let kp = TestKey::new();
        let dir = temp_dir("rate-limited");
        activated(&dir, &kp).await;
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/refresh"))
            .respond_with(ResponseTemplate::new(429).insert_header("retry-after", "600").set_body_json(serde_json::json!({ "error": "rate_limited" })))
            .mount(&server)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert_eq!(svc.refresh().await, Err("rate_limited".into()));
        assert!(svc.is_active(now_unix()));
        assert!(store::load(&dir).pass.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A ativação nunca destrói o que está guardado: key recusada (com ou sem
    /// "prova") deixa o passe anterior como estava.
    #[tokio::test]
    async fn a_refused_activation_keeps_the_stored_pass() {
        let kp = TestKey::new();
        let dir = temp_dir("refused-activation");
        activated(&dir, &kp).await;
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/activate"))
            .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({ "error": "key_blocked", "refusal": "p.s" })))
            .mount(&server)
            .await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert_eq!(svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await, Err("key_blocked".into()));
        assert!(svc.is_active(now_unix()));
        assert!(store::load(&dir).pass.is_some() && !store::load(&dir).blocked);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // --- Auditoria de 19/11/2026: L-01 (hora que não depende só do relógio do PC) e L-02 ---

    async fn server_that_activates_and_renews(kp: &TestKey) -> MockServer {
        let server = MockServer::start().await;
        for route in ["/v1/activate", "/v1/refresh"] {
            Mock::given(method("POST"))
                .and(path(route))
                .respond_with(Signer { kp: kp.clone(), machine: "hw-1".into() })
                .mount(&server)
                .await;
        }
        server
    }

    /// L-02: a data do PC 3 anos adiantada numa renovação gravava o futuro em
    /// `last_seen`; com o relógio de volta ao certo, toda checagem dava
    /// `clock_tampered` e só apagar o `license.dat` resolvia. O "maior horário
    /// visto" é a hora do servidor (assinada), nunca o relógio do PC.
    #[tokio::test]
    async fn a_clock_set_years_ahead_during_a_renewal_does_not_lock_the_key_out() {
        let kp = TestKey::new();
        let dir = temp_dir("clock-ahead");
        let server = server_that_activates_and_renews(&kp).await;
        let svc = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        svc.activate("MA-AAAA-BBBB-CCCC-DDDP").await.unwrap();

        let real = now_unix();
        let future = real + 3 * 365 * 86_400;
        // O servidor aceita a renovação (a hora dele está certa) com o PC no futuro.
        assert!(svc.refresh_with_clock(|| future).await.is_ok());
        // A tela relê o estado com o relógio ainda errado.
        let _ = svc.status(future);
        let saved = store::load(&dir).last_seen;
        assert!(saved <= real + 60, "the future was written into the license file: {saved} (now {real})");

        // O relógio volta ao certo: a key de quem pagou vale, sem apagar nada...
        let st = svc.status(now_unix());
        assert_eq!((st.state, st.reason), ("active", None));
        // ...também depois de fechar e abrir o app, e na renovação seguinte.
        let again = LicenseService::new(dir.clone(), pk(&kp), server.uri(), Some("hw-1".into()));
        assert_eq!(again.status(now_unix()).state, "active");
        assert_eq!(again.refresh().await.unwrap().state, "active");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Um `license.dat` de uma build de antes, com o futuro já gravado em
    /// `last_seen`, abre: o horário guardado nunca vale mais que a emissão do
    /// passe + 2 dias.
    #[test]
    fn a_future_time_written_by_an_older_build_does_not_lock_the_key_out() {
        let kp = TestKey::new();
        let dir = temp_dir("old-future");
        let now = now_unix();
        let p = payload("hw-1", "n", now - 600);
        let file = store::LicenseFile { pass: Some(sign(&kp, &p)), last_seen: now + 3 * 365 * 86_400, ..Default::default() };
        store::save(&dir, &file).unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        // No máximo 2 dias à frente da emissão: a próxima renovação conserta
        // (`should_refresh` pergunta ao servidor com o relógio "mexido").
        let st = svc.status(now);
        assert_eq!((st.state, st.reason), ("invalid", Some("clock_tampered")));
        assert!(should_refresh(&st, true));
        assert!(svc.file.lock().unwrap().last_seen <= p.iat + pass::MAX_OFFLINE_SECS);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_wrong_clock_keeps_asking_the_server_for_a_fresh_pass() {
        let now = 1_800_000_000;
        let p = payload("m", "n", now);
        let tampered = status_from(Some(Err((PassError::ClockTampered, Some(p)))), now);
        assert_eq!((tampered.state, tampered.reason), ("invalid", Some("clock_tampered")));
        assert!(should_refresh(&tampered, true));
        assert!(!should_refresh(&tampered, false));
        // Passe de outro PC ou com assinatura ruim: renovar não adianta.
        for other in [PassError::WrongMachine, PassError::BadSignature, PassError::Malformed] {
            assert!(!should_refresh(&status_from(Some(Err((other, None))), now), true));
        }
    }

    /// L-01 (o ataque do relatório): servidor de licenças bloqueado no `hosts`,
    /// relógio do Windows voltado todo dia. A hora que as respostas do Roblox
    /// trazem não volta: o passe de 2 dias acaba em 2 dias, e fechar e abrir o
    /// app não o traz de volta.
    #[tokio::test]
    async fn a_blocked_license_server_and_a_rolled_back_clock_do_not_keep_pro_forever() {
        let kp = TestKey::new();
        let dir = temp_dir("rollback");
        let svc = activated(&dir, &kp).await;
        let t0 = now_unix();
        // Um dia depois (hora de fora), relógio voltado para a hora da compra: ainda vale.
        svc.trusted().observe(t0 + 86_400);
        assert!(svc.is_active(t0 + 60));
        // Três dias depois, relógio voltado para 30 h depois da compra.
        svc.trusted().observe(t0 + 3 * 86_400);
        assert!(!svc.is_active(t0 + 30 * 3600));
        assert_eq!(svc.status(t0 + 30 * 3600).state, "refresh_needed");
        assert_eq!(svc.feature_data(t0 + 30 * 3600), None);
        // Fecha e abre o app com a rede cortada (nenhuma hora de fora): o que
        // ficou gravado segura, com o relógio em qualquer ponto dos 2 dias.
        let again = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        for clock in [t0 + 60, t0 + 20 * 3600, t0 + 30 * 3600, t0 + 47 * 3600] {
            assert!(!again.is_active(clock), "clock at +{} h", (clock - t0) / 3600);
            assert_ne!(again.status(clock).state, "active");
        }
        assert_eq!(again.status(t0 + 30 * 3600).state, "refresh_needed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Relógio do PC parado (ou voltado de hora em hora) e nada de fora: o tempo
    /// de app aberto conta pelo relógio monotônico do processo.
    #[tokio::test]
    async fn time_keeps_running_while_the_app_is_open_even_with_the_pc_clock_stopped() {
        let kp = TestKey::new();
        let dir = temp_dir("clock-stopped");
        let svc = activated(&dir, &kp).await;
        let t0 = now_unix();
        svc.trusted().walk(47 * 3600);
        assert!(svc.is_active(t0 + 60), "47 h open: the 2 days are not over");
        svc.trusted().walk(3600);
        assert!(!svc.is_active(t0 + 60));
        assert_eq!(svc.status(t0 + 60).state, "refresh_needed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// L-01: pôr de volta uma cópia velha do `license.dat` trazia o `last_seen`
    /// velho junto. A âncora fora do arquivo guarda o maior horário visto.
    #[tokio::test]
    async fn restoring_an_old_license_file_does_not_rewind_time() {
        let kp = TestKey::new();
        let dir = temp_dir("restored-file");
        let svc = activated(&dir, &kp).await;
        let t0 = now_unix();
        let copy = std::fs::read(store::path_in(&dir)).unwrap();
        // 40 h depois, com o passe valendo: o app anota o horário nos dois lugares.
        assert_eq!(svc.status(t0 + 40 * 3600).state, "active");
        assert!(store::load(&dir).last_seen >= t0 + 40 * 3600 - 60);
        // Cópia de volta, relógio voltado para 1 h depois da compra.
        std::fs::write(store::path_in(&dir), &copy).unwrap();
        assert!(store::load(&dir).last_seen < t0 + 3600, "the copy carries the old time");
        let restored = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        let st = restored.status(t0 + 3600);
        assert_eq!((st.state, st.reason), ("invalid", Some("clock_tampered")));
        assert!(!restored.is_active(t0 + 3600));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// O horário visto vai para o arquivo e para a âncora conforme o tempo
    /// passa, nunca além da emissão do passe + 2 dias, e um relógio adiantado
    /// com o passe já sem valer não grava nada.
    #[tokio::test]
    async fn the_time_seen_is_saved_in_both_places_and_never_past_the_pass() {
        let kp = TestKey::new();
        let dir = temp_dir("time-seen");
        let svc = activated(&dir, &kp).await;
        let t0 = now_unix();
        let iat = svc.file.lock().unwrap().last_seen;
        assert!((t0 - 5..=t0).contains(&iat), "a fresh pass starts the count at the server's time");
        assert_eq!(svc.anchor.load(), iat);

        let _ = svc.status(t0 + SEEN_STEP_SECS + 10);
        let seen = store::load(&dir).last_seen;
        assert!(seen >= t0 + SEEN_STEP_SECS, "{seen}");
        assert_eq!(svc.anchor.load(), seen);

        // Relógio 5 dias à frente: o passe não confere, o relógio não é gravado.
        let _ = svc.status(t0 + 5 * 86_400);
        assert_eq!(store::load(&dir).last_seen, seen);
        // A hora de fora é: grava, mas só até emissão + 2 dias.
        svc.trusted().observe(t0 + 5 * 86_400);
        let _ = svc.status(t0 + 60);
        assert_eq!(store::load(&dir).last_seen, iat + pass::MAX_OFFLINE_SECS);
        assert_eq!(svc.anchor.load(), iat + pass::MAX_OFFLINE_SECS);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// O `license.dat` de quem ativou numa build de antes (sem âncora, sem os
    /// campos novos) continua abrindo.
    #[test]
    fn a_license_file_from_an_earlier_build_still_opens() {
        let kp = TestKey::new();
        let dir = temp_dir("earlier-build");
        let now = now_unix();
        let p = payload("hw-1", "n", now - 1800);
        let file = store::LicenseFile { pass: Some(sign(&kp, &p)), last_seen: now - 900, ..Default::default() };
        store::save(&dir, &file).unwrap();
        let svc = LicenseService::new(dir.clone(), pk(&kp), "http://127.0.0.1:9".into(), Some("hw-1".into()));
        assert_eq!(svc.anchor.load(), 0, "no anchor was ever written");
        assert_eq!(svc.status(now).state, "active");
        assert!(svc.is_active(now));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// O serviço do app usa o piso do processo (o que as respostas HTTPS
    /// alimentam) e a âncora do sistema; e nada disso está no caminho do launch.
    #[test]
    fn the_app_service_uses_the_process_clock_and_the_system_anchor() {
        let source = include_str!("mod.rs");
        let init = &source[source.find("pub fn init()").expect("init")..];
        assert!(init[..400].contains("LicenseService::for_app("), "init must build the app service");
        let send = include_str!("../api/cookie_rotation.rs");
        assert!(send.contains("crate::license::trusted_time::observe_response(&response);"), "Roblox answers feed the floor");
        let client = include_str!("client.rs");
        assert!(client.contains("super::trusted_time::observe_response(&response);"), "license server answers feed the floor");
        // Olhar o cabeçalho não grava nem espera: nada de arquivo, registro ou rede.
        let trusted = include_str!("trusted_time.rs");
        let code = &trusted[..trusted.find("#[cfg(test)]\nmod license_trusted_time_tests").expect("tests")];
        for forbidden in ["std::fs", "store::save", "anchor", ".await", "reqwest::Client"] {
            assert!(!code.contains(forbidden), "trusted_time.rs must stay memory-only: {forbidden}");
        }
    }

    #[test]
    fn the_gate_reports_which_feature_was_refused() {
        set_test_pro(Some(false));
        assert_eq!(require_pro(ProFeature::Live), Err("PRO_REQUIRED:live".into()));
        set_test_pro(Some(true));
        assert_eq!(require_pro(ProFeature::Live).is_ok(), PRO_BUILD);
        set_test_pro(None);
    }

    /// Fiscalização rodada 6, G4: os outros testes ligam o PRO pelo atalho
    /// (`set_test_pro`) e nunca passam pela linha de verdade do
    /// `is_pro_active`. Aqui, sem o atalho: sem serviço de licença (ou sem
    /// passe valendo), a resposta é não, e as conferências `require_pro`
    /// recusam. Um `is_pro_active` que responde sempre sim reprova aqui.
    #[test]
    fn without_the_test_shortcut_no_valid_pass_means_pro_is_off() {
        set_test_pro(None);
        let expected = PRO_BUILD && service().is_some_and(|s| s.is_active(now_unix()));
        if service().is_none() {
            assert!(!expected);
        }
        assert_eq!(is_pro_active(), expected, "is_pro_active must follow the license service");
        assert_eq!(require_pro(ProFeature::Live).is_ok(), expected);
        if !expected {
            assert_eq!(require_pro(ProFeature::Live), Err("PRO_REQUIRED:live".into()));
        }
    }

    /// A linha de produção do `is_pro_active` é a da build + serviço + passe
    /// valendo (o atalho dos testes fica atrás de `#[cfg(test)]`).
    #[test]
    fn is_pro_active_reads_the_build_and_the_service() {
        let source = include_str!("mod.rs");
        let body = &source[source.find("pub fn is_pro_active()").expect("is_pro_active")..];
        let body = &body[..body.find("\n}\n").expect("end of is_pro_active")];
        let production: String = body
            .lines()
            .skip_while(|l| !l.trim_start().starts_with('}'))
            .skip(1)
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(production.trim(), "PRO_BUILD && service().is_some_and(|s| s.is_active(now_unix()))", "{body}");
    }
}

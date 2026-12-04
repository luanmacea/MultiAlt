// Situação de moderação da conta (banida, advertida, encerrada), antes do launch.
//
// Leitura principal: `GET usermoderation.roblox.com/v1/not-approved` com o cookie
// da conta. Conta sem punição responde `{}`; punida responde o "aviso" que o
// site mostra, com:
// - `punishmentTypeDescription`: "Warn", "Ban 1 Day", "Ban 3 Days", "Ban 7
//   Days", "Ban 14 Days", "Delete" (encerrada)…;
// - `endDate`: fim do ban (ISO 8601), `null` quando não há;
// - `messageToUser`: a nota do moderador;
// - `verificationCategory`: a verificação que o site pede para destravar a conta
//   (vazio quando não pede nada).
// A trava "Account locked — We've detected suspicious activity… confirm that
// you're human" (relato de 13/11/2026) também cai em `/not-approved` no site e
// não é ban: vira `Locked`. Medido em 13/11/2026: nessa trava o v1 responde
// `{}` e só o `v2/not-approved` mostra a restrição — por isso, quando o v1 diz
// "limpa", o v2 é lido também ([`restriction_from_v2`]). Nenhum outro campo é lido. Quem chama usa o caminho sem refresh
// (`read_without_refresh`): consultar moderação nunca pode deslogar a conta.

/// Estado de moderação resumido para a tela e para o launch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModerationState {
    Clean,
    Warned,
    Banned,
    Terminated,
    /// "Account locked — confirm that you're human": o Roblox travou a conta por
    /// atividade suspeita até a pessoa passar a verificação no site. Não é ban e
    /// nunca pula o launch (regra nº 1: o Roblox decide).
    Locked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModerationStatus {
    pub state: ModerationState,
    /// Fim do ban (RFC 3339), quando o Roblox informa.
    pub until: Option<String>,
    /// Nota do moderador (`messageToUser`), quando há.
    pub note: Option<String>,
    /// O tipo como o Roblox escreve (`punishmentTypeDescription`).
    pub punishment: Option<String>,
}

impl ModerationStatus {
    pub fn clean() -> Self {
        Self { state: ModerationState::Clean, until: None, note: None, punishment: None }
    }
}

/// Por que a consulta não respondeu. Só [`ModerationFailure::Unauthorized`]
/// diz algo sobre a conta (cookie morto); limite e rede são "tente depois" e
/// **nunca** viram "banida".
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModerationFailure {
    Unauthorized,
    RateLimited,
    Other(String),
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct NotApproved {
    #[serde(default)]
    punishment_type_description: Option<String>,
    #[serde(default)]
    end_date: Option<String>,
    #[serde(default)]
    message_to_user: Option<String>,
    #[serde(default)]
    verification_category: Option<String>,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Resume o corpo do `not-approved`. Tipo desconhecido **sem** data de fim vira
/// "advertida", não "banida": bloquear o launch por um rótulo que não
/// entendemos é pior que deixar o Roblox recusar.
///
/// Trava ("confirm you're human"): o tipo cita "lock", ou o site pede uma
/// verificação (`verificationCategory`), ou a nota fala em "suspicious activity"
/// — sempre que não for ban nem encerramento, que continuam valendo.
fn classify(body: NotApproved) -> ModerationStatus {
    let verification = non_empty(body.verification_category);
    let Some(punishment) = non_empty(body.punishment_type_description) else {
        if verification.is_some() {
            return ModerationStatus {
                state: ModerationState::Locked,
                until: None,
                note: non_empty(body.message_to_user),
                punishment: None,
            };
        }
        return ModerationStatus::clean();
    };
    let until = non_empty(body.end_date)
        .filter(|d| chrono::DateTime::parse_from_rfc3339(d).is_ok() || parse_roblox_date(d).is_some())
        .map(|d| normalize_date(&d));
    let note = non_empty(body.message_to_user);
    let kind = punishment.to_ascii_lowercase();
    let suspicious = note
        .as_deref()
        .is_some_and(|n| n.to_ascii_lowercase().contains("suspicious activity"));
    let state = if kind.contains("delete") || kind.contains("terminat") {
        ModerationState::Terminated
    } else if kind.starts_with("ban") {
        ModerationState::Banned
    } else if kind.contains("lock") || verification.is_some() || suspicious {
        ModerationState::Locked
    } else if until.is_some() {
        ModerationState::Banned
    } else {
        ModerationState::Warned
    };
    ModerationStatus { state, until, note, punishment: Some(punishment) }
}

/// O Roblox às vezes manda a data sem fuso (`2026-10-12T18:00:00.123`), que é UTC.
fn parse_roblox_date(value: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(value) {
        return Some(d.with_timezone(&chrono::Utc));
    }
    chrono::NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f")
        .ok()
        .map(|n| n.and_utc())
}

fn normalize_date(value: &str) -> String {
    parse_roblox_date(value)
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| value.to_string())
}

/// `v2/not-approved`: só a presença da restrição é lida. Conta normal responde
/// `{"restriction":null}`; a trava "confirm you're human" responde um objeto
/// (`source`, `moderationStatus`, `startTime`, `endTime`...) com o v1 vazio.
#[derive(Deserialize, Default)]
struct NotApprovedV2 {
    #[serde(default)]
    restriction: Option<serde_json::Value>,
}

/// A trava que o v1 não mostra (medido em 13/11/2026: v1 `{}`, v2 com a
/// restrição). Complemento do v1: falha de rede, status estranho ou corpo
/// ilegível devolvem `None` e vale o que o v1 disse.
async fn restriction_from_v2(security_token: &str, client: &reqwest::Client) -> Option<ModerationStatus> {
    let response = client
        .get(format!("{}/v2/not-approved", endpoints::host("usermoderation")))
        .with_account(security_token)
        .accept_json()
        .send_noting()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let text = response.text().await.ok()?;
    let body: NotApprovedV2 = serde_json::from_str(&text).ok()?;
    let restriction = body.restriction.filter(|r| r.is_object())?;
    let until = restriction
        .get("endTime")
        .and_then(|v| v.as_str())
        .filter(|d| parse_roblox_date(d).is_some())
        .map(normalize_date);
    Some(ModerationStatus { state: ModerationState::Locked, until, note: None, punishment: None })
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PunishedUser {
    #[serde(default)]
    punished_user_id: Option<i64>,
}

/// De qual conta é a sessão, para conta moderada: as consultas de sempre
/// (`my/account/json`, `users/authenticated`) recusam, e a moderação diz o ID da
/// conta punida. `None` quando ela não diz (conta sem moderação, ou resposta
/// sem o campo). Leitura pura, como [`get_moderation_status`].
pub async fn punished_user_id(security_token: &str, client: &reqwest::Client) -> Result<Option<i64>, String> {
    let response = client
        .get(format!("{}/v1/not-approved", endpoints::host("usermoderation")))
        .with_account(security_token)
        .accept_json()
        .send_noting()
        .await
        .map_err(|e| http_client::describe_error(&e))?;
    if !response.status().is_success() {
        return Err(format!("Moderation check failed (status {})", response.status().as_u16()));
    }
    let text = response
        .text()
        .await
        .map_err(|e| format!("Failed to read the moderation status: {e}"))?;
    if text.trim().is_empty() {
        return Ok(None);
    }
    let body: PunishedUser =
        serde_json::from_str(&text).map_err(|_| "Unexpected moderation response".to_string())?;
    Ok(body.punished_user_id.filter(|id| *id > 0))
}

/// Lê a moderação da conta. Leitura pura: não renova sessão, não aceita termos,
/// não reativa conta.
pub async fn get_moderation_status(
    security_token: &str,
    client: &reqwest::Client,
) -> Result<ModerationStatus, ModerationFailure> {
    let response = client
        .get(format!("{}/v1/not-approved", endpoints::host("usermoderation")))
        .header(COOKIE, cookie_header(security_token))
        .header("Accept", "application/json")
        .send_noting()
        .await
        .map_err(|e| ModerationFailure::Other(http_client::describe_error(&e)))?;

    match response.status().as_u16() {
        200..=299 => {}
        401 => return Err(ModerationFailure::Unauthorized),
        429 => return Err(ModerationFailure::RateLimited),
        status => return Err(ModerationFailure::Other(format!("Moderation check failed (status {status})"))),
    }

    let text = response
        .text()
        .await
        .map_err(|e| ModerationFailure::Other(format!("Failed to read the moderation status: {e}")))?;
    let status = if text.trim().is_empty() {
        ModerationStatus::clean()
    } else {
        let body: NotApproved = serde_json::from_str(&text)
            .map_err(|_| ModerationFailure::Other("Unexpected moderation response".to_string()))?;
        classify(body)
    };
    if status.state == ModerationState::Clean {
        if let Some(locked) = restriction_from_v2(security_token, client).await {
            return Ok(locked);
        }
    }
    Ok(status)
}

#[cfg(test)]
mod moderation_http_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    async fn mount(token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path("usermoderation", "/v1/not-approved")))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    async fn check(token: &str) -> Result<ModerationStatus, ModerationFailure> {
        get_moderation_status(token, &http_client::client()).await
    }

    /// "Fazer login de novo" numa conta moderada (relato de 26/10/2026): as
    /// consultas de "de quem é esta sessão" recusam; a moderação diz o ID da
    /// conta punida, e é com ele que o app confere que a sessão é desta conta.
    #[tokio::test]
    async fn the_moderation_says_which_account_was_punished() {
        mount(
            "mod-whose",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "punishmentTypeDescription": "Warn",
                "messageToUser": "Spam",
                "punishedUserId": 4242
            })),
        )
        .await;
        assert_eq!(punished_user_id("mod-whose", &http_client::client()).await.unwrap(), Some(4242));
    }

    #[tokio::test]
    async fn no_punished_id_means_it_cannot_say_whose_session_it_is() {
        mount("mod-noid", ResponseTemplate::new(200).set_body_json(serde_json::json!({ "punishmentTypeDescription": "Warn" }))).await;
        assert_eq!(punished_user_id("mod-noid", &http_client::client()).await.unwrap(), None);
        mount("mod-empty", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        assert_eq!(punished_user_id("mod-empty", &http_client::client()).await.unwrap(), None);
    }

    async fn mount_standing(token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path("usermoderation", "/v1/account-standing")))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    #[tokio::test]
    async fn the_account_standing_comes_as_roblox_writes_it() {
        mount_standing(
            "standing-critical",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "statusInfo": {
                    "status": "critical",
                    "statusDescription": "You are close to a permanent ban."
                },
                "features": [],
                "worstPlatformIntervention": null
            })),
        )
        .await;
        assert_eq!(
            get_account_standing("standing-critical", &http_client::client()).await.unwrap(),
            AccountStanding {
                status: "critical".into(),
                description: Some("You are close to a permanent ban.".into())
            }
        );
    }

    #[tokio::test]
    async fn an_answer_without_a_status_never_reads_as_a_good_account() {
        for (token, body) in [
            ("standing-empty", serde_json::json!({})),
            ("standing-blank", serde_json::json!({ "statusInfo": { "status": "  " } })),
        ] {
            mount_standing(token, ResponseTemplate::new(200).set_body_json(body)).await;
            assert!(matches!(
                get_account_standing(token, &http_client::client()).await,
                Err(ModerationFailure::Other(_))
            ));
        }
    }

    #[tokio::test]
    async fn a_standing_refusal_keeps_its_meaning() {
        mount_standing("standing-401", ResponseTemplate::new(401)).await;
        assert_eq!(
            get_account_standing("standing-401", &http_client::client()).await,
            Err(ModerationFailure::Unauthorized)
        );
        mount_standing("standing-429", ResponseTemplate::new(429)).await;
        assert_eq!(
            get_account_standing("standing-429", &http_client::client()).await,
            Err(ModerationFailure::RateLimited)
        );
    }

    #[tokio::test]
    async fn an_empty_object_is_a_clean_account() {
        mount("mod-clean", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        assert_eq!(check("mod-clean").await.unwrap(), ModerationStatus::clean());
    }

    #[tokio::test]
    async fn a_ban_with_an_end_date() {
        mount(
            "mod-ban",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "punishmentTypeDescription": "Ban 3 Days",
                "beginDate": "2026-10-09T12:00:00.000Z",
                "endDate": "2026-10-12T12:00:00.000Z",
                "messageToUser": "Harassment",
                "punishedUserId": 1
            })),
        )
        .await;
        let status = check("mod-ban").await.unwrap();
        assert_eq!(status.state, ModerationState::Banned);
        assert_eq!(status.until.as_deref(), Some("2026-10-12T12:00:00Z"));
        assert_eq!(status.note.as_deref(), Some("Harassment"));
        assert_eq!(status.punishment.as_deref(), Some("Ban 3 Days"));
    }

    #[tokio::test]
    async fn a_warning() {
        mount(
            "mod-warn",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "punishmentTypeDescription": "Warn",
                "endDate": null,
                "messageToUser": "Be nice"
            })),
        )
        .await;
        let status = check("mod-warn").await.unwrap();
        assert_eq!(status.state, ModerationState::Warned);
        assert_eq!(status.until, None);
    }

    #[tokio::test]
    async fn a_deleted_account_is_terminated() {
        mount(
            "mod-delete",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "punishmentTypeDescription": "Delete",
                "messageToUser": ""
            })),
        )
        .await;
        let status = check("mod-delete").await.unwrap();
        assert_eq!(status.state, ModerationState::Terminated);
        assert_eq!(status.note, None, "an empty note is no note");
    }

    /// 429 é "tente depois": nunca pode virar banida (nem inválida).
    #[tokio::test]
    async fn a_429_is_rate_limited_not_banned() {
        mount("mod-429", ResponseTemplate::new(429)).await;
        assert_eq!(check("mod-429").await.unwrap_err(), ModerationFailure::RateLimited);
    }

    #[tokio::test]
    async fn a_401_is_a_dead_cookie_not_a_ban() {
        mount("mod-401", ResponseTemplate::new(401)).await;
        assert_eq!(check("mod-401").await.unwrap_err(), ModerationFailure::Unauthorized);
    }

    #[tokio::test]
    async fn a_server_error_is_reported_as_is() {
        mount("mod-503", ResponseTemplate::new(503)).await;
        assert!(matches!(check("mod-503").await.unwrap_err(), ModerationFailure::Other(_)));
    }

    /// Relato de 13/11/2026: a conta caía em `roblox.com/not-approved` com
    /// "Account locked — confirm that you're human", e o app dizia "All good".
    /// O site lê esse aviso do mesmo `not-approved`; a trava não é um ban, então
    /// vem com o tipo vazio e a verificação pedida em `verificationCategory`.
    #[tokio::test]
    async fn a_lock_that_asks_to_confirm_you_are_human_is_locked_not_clean() {
        mount(
            "mod-lock",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "punishedUserId": 99,
                "punishmentTypeDescription": "",
                "messageToUser": "",
                "endDate": "",
                "verificationCategory": "Captcha"
            })),
        )
        .await;
        let status = check("mod-lock").await.unwrap();
        assert_eq!(status.state, ModerationState::Locked);
        assert_eq!(status.until, None);
    }

    async fn mount_v2(token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path("usermoderation", "/v2/not-approved")))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    /// Medido no PC do dono em 13/11/2026 com a conta de teste travada ("Account
    /// locked — confirm you're human"): o `v1/not-approved` responde `{}` e quem
    /// diz a trava é o `v2/not-approved`, com a restrição abaixo. Uma conta normal
    /// responde `{"restriction":null}` no v2.
    #[tokio::test]
    async fn a_restriction_in_v2_with_an_empty_v1_is_locked() {
        mount("mod-v2-lock", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        mount_v2(
            "mod-v2-lock",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "restriction": {
                    "source": 5,
                    "moderationStatus": 2,
                    "startTime": "2026-10-21T10:32:15.906Z",
                    "endTime": null,
                    "durationSeconds": null
                }
            })),
        )
        .await;
        let status = check("mod-v2-lock").await.unwrap();
        assert_eq!(status.state, ModerationState::Locked);
        assert_eq!(status.until, None);
    }

    #[tokio::test]
    async fn no_restriction_in_v2_stays_clean() {
        mount("mod-v2-clean", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        mount_v2("mod-v2-clean", ResponseTemplate::new(200).set_body_json(serde_json::json!({ "restriction": null }))).await;
        assert_eq!(check("mod-v2-clean").await.unwrap(), ModerationStatus::clean());
    }

    /// O v2 é complemento: se ele falha, vale o que o v1 disse (nunca vira erro
    /// nem trava por falta de resposta).
    #[tokio::test]
    async fn a_failing_v2_keeps_the_v1_answer() {
        mount("mod-v2-503", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        mount_v2("mod-v2-503", ResponseTemplate::new(503)).await;
        assert_eq!(check("mod-v2-503").await.unwrap(), ModerationStatus::clean());
    }

    #[test]
    fn a_lock_type_or_the_suspicious_activity_note_is_locked() {
        for body in [
            NotApproved { punishment_type_description: Some("Lock".into()), ..Default::default() },
            NotApproved { punishment_type_description: Some("Account Locked".into()), ..Default::default() },
            NotApproved {
                punishment_type_description: Some("Something New".into()),
                message_to_user: Some("We've detected suspicious activity on this account.".into()),
                ..Default::default()
            },
        ] {
            assert_eq!(classify(body).state, ModerationState::Locked);
        }
    }

    /// Ban e encerramento continuam valendo mesmo com uma verificação pedida.
    #[test]
    fn a_ban_or_a_termination_wins_over_a_verification() {
        let ban = classify(NotApproved {
            punishment_type_description: Some("Ban 1 Day".into()),
            verification_category: Some("Captcha".into()),
            ..Default::default()
        });
        assert_eq!(ban.state, ModerationState::Banned);
        let gone = classify(NotApproved {
            punishment_type_description: Some("Delete".into()),
            verification_category: Some("Captcha".into()),
            ..Default::default()
        });
        assert_eq!(gone.state, ModerationState::Terminated);
    }

    #[test]
    fn an_empty_verification_category_is_still_a_clean_account() {
        let clean = classify(NotApproved { verification_category: Some("  ".into()), ..Default::default() });
        assert_eq!(clean, ModerationStatus::clean());
    }

    #[test]
    fn an_unknown_type_without_an_end_date_is_only_a_warning() {
        let status = classify(NotApproved {
            punishment_type_description: Some("Something New".into()),
            end_date: None,
            message_to_user: None,
            verification_category: None,
        });
        assert_eq!(status.state, ModerationState::Warned);
    }

    #[test]
    fn a_date_without_a_time_zone_is_read_as_utc() {
        let status = classify(NotApproved {
            punishment_type_description: Some("Ban 1 Day".into()),
            end_date: Some("2026-10-10T08:30:00.123".into()),
            message_to_user: None,
            verification_category: None,
        });
        assert_eq!(status.until.as_deref(), Some("2026-10-10T08:30:00Z"));
    }

    #[test]
    fn a_garbage_end_date_is_dropped() {
        let status = classify(NotApproved {
            punishment_type_description: Some("Ban 7 Days".into()),
            end_date: Some("soon".into()),
            message_to_user: None,
            verification_category: None,
        });
        assert_eq!(status.state, ModerationState::Banned);
        assert_eq!(status.until, None);
    }
}

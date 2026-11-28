// Faixa etária, chat de voz e idade verificada da conta (ideia 47), para a
// página de perfil do Account Utilities. Nas duas builds. `include!` de
// roblox.rs.
//
// Regras:
// - Só `GET` com o cookie, e quem chama passa por `read_without_refresh`
//   (nunca o refresh que desloga a conta de todas as sessões).
// - A data de nascimento **não sai daqui**: o backend devolve só a faixa
//   ("13–15", "21+"...). Ninguém precisa ver o aniversário da conta para
//   saber em que faixa ela está, e a tela pode estar sendo transmitida.
// - Resposta sem o campo esperado é erro ("não deu para ver"), nunca um "não"
//   inventado.

/// As faixas que o Roblox usa para chat e experiências (as do "age check").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AgeGroup {
    Under9,
    From9To12,
    From13To15,
    From16To17,
    From18To20,
    Over21,
}

/// A faixa de quem nasceu em `birth` no dia `today`. Data impossível (mês 13,
/// nascido no futuro) é `None`.
pub fn age_group_of(birth: (i32, u32, u32), today: chrono::NaiveDate) -> Option<AgeGroup> {
    use chrono::Datelike;
    let (year, month, day) = birth;
    let born = chrono::NaiveDate::from_ymd_opt(year, month, day)?;
    if born > today {
        return None;
    }
    let mut age = today.year() - born.year();
    if (today.month(), today.day()) < (born.month(), born.day()) {
        age -= 1;
    }
    Some(match age {
        i32::MIN..=8 => AgeGroup::Under9,
        9..=12 => AgeGroup::From9To12,
        13..=15 => AgeGroup::From13To15,
        16..=17 => AgeGroup::From16To17,
        18..=20 => AgeGroup::From18To20,
        _ => AgeGroup::Over21,
    })
}

/// Chat de voz: `GET voice.roblox.com/v1/settings`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    /// `isVoiceEnabled`: a voz está ligada nesta conta.
    pub enabled: bool,
    /// `isBanned`: a voz foi suspensa pelo Roblox.
    pub banned: bool,
}

async fn profile_get(url: String, security_token: &str, client: &reqwest::Client) -> Result<serde_json::Value, String> {
    let response = client
        .get(url)
        .with_account(security_token)
        .accept_json()
        .send_noting()
        .await
        .map_err(|e| http_client::describe_error(&e))?;
    match response.status().as_u16() {
        200..=299 => {}
        401 => return Err("This account's session is no longer valid.".to_string()),
        429 => return Err("Roblox is limiting requests right now. Try again in a minute.".to_string()),
        status => return Err(format!("Roblox answered with status {status}")),
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|_| "Unexpected response".to_string())
}

pub async fn get_voice_status(security_token: &str, client: &reqwest::Client) -> Result<VoiceStatus, String> {
    let body = profile_get(format!("{}/v1/settings", endpoints::host("voice")), security_token, client).await?;
    let Some(enabled) = body.get("isVoiceEnabled").and_then(|v| v.as_bool()) else {
        return Err("Unexpected response".to_string());
    };
    let banned = body.get("isBanned").and_then(|v| v.as_bool()).unwrap_or(false);
    Ok(VoiceStatus { enabled, banned })
}

/// `GET accountinformation.roblox.com/v1/birthdate` →
/// `{ "birthMonth": 5, "birthDay": 17, "birthYear": 2004 }`, devolvido já como
/// faixa (a data fica aqui dentro).
pub async fn get_age_group(
    security_token: &str,
    client: &reqwest::Client,
    today: chrono::NaiveDate,
) -> Result<AgeGroup, String> {
    let body = profile_get(
        format!("{}/v1/birthdate", endpoints::host("accountinformation")),
        security_token,
        client,
    )
    .await?;
    let part = |key: &str| body.get(key).and_then(|v| v.as_i64());
    let (Some(year), Some(month), Some(day)) = (part("birthYear"), part("birthMonth"), part("birthDay")) else {
        return Err("Unexpected response".to_string());
    };
    let (Ok(year), Ok(month), Ok(day)) = (i32::try_from(year), u32::try_from(month), u32::try_from(day)) else {
        return Err("Unexpected response".to_string());
    };
    age_group_of((year, month, day), today).ok_or_else(|| "Unexpected response".to_string())
}

/// Idade verificada (documento/selfie): `GET apis.roblox.com/age-verification-service/v1/age-verification/verified-age`.
/// A resposta já veio como `{ "isVerified": bool }` e como
/// `{ "verifiedAge": N | null }`: as duas formas valem.
pub async fn get_age_verified(security_token: &str, client: &reqwest::Client) -> Result<bool, String> {
    let body = profile_get(
        format!("{}/age-verification-service/v1/age-verification/verified-age", endpoints::host("apis")),
        security_token,
        client,
    )
    .await?;
    if let Some(verified) = body.get("isVerified").and_then(|v| v.as_bool()) {
        return Ok(verified);
    }
    match body.get("verifiedAge") {
        Some(serde_json::Value::Null) => Ok(false),
        Some(age) if age.as_i64().is_some() => Ok(true),
        _ => Err("Unexpected response".to_string()),
    }
}

#[cfg(test)]
mod account_age_voice_http_tests {
    use super::*;
    use crate::api::endpoints::test_support::{cookie_of, mock_path, mock_server};
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, ResponseTemplate};

    async fn mount(sub: &str, route: &str, token: &str, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path(mock_path(sub, route)))
            .and(header("cookie", cookie_of(token)))
            .respond_with(response)
            .mount(mock_server().await)
            .await;
    }

    fn day(y: i32, m: u32, d: u32) -> chrono::NaiveDate {
        chrono::NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    #[test]
    fn the_age_group_turns_on_the_birthday_itself() {
        let today = day(2026, 11, 14);
        assert_eq!(age_group_of((2005, 11, 14), today), Some(AgeGroup::Over21));
        assert_eq!(age_group_of((2005, 11, 15), today), Some(AgeGroup::From18To20));
        assert_eq!(age_group_of((2013, 11, 14), today), Some(AgeGroup::From13To15));
        assert_eq!(age_group_of((2013, 11, 15), today), Some(AgeGroup::From9To12));
        assert_eq!(age_group_of((2009, 1, 1), today), Some(AgeGroup::From16To17));
        assert_eq!(age_group_of((2020, 1, 1), today), Some(AgeGroup::Under9));
        assert_eq!(age_group_of((2030, 1, 1), today), None, "born in the future");
        assert_eq!(age_group_of((2000, 13, 1), today), None, "month 13");
    }

    #[tokio::test]
    async fn voice_reads_enabled_and_banned() {
        mount(
            "voice",
            "/v1/settings",
            "agev-voice",
            ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "isVoiceEnabled": true, "isUserOptIn": true, "isUserEligible": true, "isBanned": false
            })),
        )
        .await;
        let status = get_voice_status("agev-voice", &http_client::client()).await.unwrap();
        assert_eq!(status, VoiceStatus { enabled: true, banned: false });
    }

    #[tokio::test]
    async fn a_voice_answer_without_the_flag_is_an_error_not_a_no() {
        mount("voice", "/v1/settings", "agev-voice-odd", ResponseTemplate::new(200).set_body_json(serde_json::json!({}))).await;
        assert!(get_voice_status("agev-voice-odd", &http_client::client()).await.is_err());
    }

    #[tokio::test]
    async fn the_birthdate_becomes_only_a_group() {
        mount(
            "accountinformation",
            "/v1/birthdate",
            "agev-birth",
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "birthMonth": 6, "birthDay": 2, "birthYear": 2010 })),
        )
        .await;
        let group = get_age_group("agev-birth", &http_client::client(), day(2026, 11, 14)).await.unwrap();
        assert_eq!(group, AgeGroup::From16To17);
        assert_eq!(serde_json::to_value(group).unwrap(), serde_json::json!("from16To17"));
    }

    #[tokio::test]
    async fn a_dead_session_is_an_error_on_every_read() {
        for (sub, route) in [
            ("voice", "/v1/settings"),
            ("accountinformation", "/v1/birthdate"),
            ("apis", "/age-verification-service/v1/age-verification/verified-age"),
        ] {
            mount(sub, route, "agev-dead", ResponseTemplate::new(401)).await;
        }
        let client = http_client::client();
        assert!(get_voice_status("agev-dead", &client).await.is_err());
        assert!(get_age_group("agev-dead", &client, day(2026, 1, 1)).await.is_err());
        assert!(get_age_verified("agev-dead", &client).await.is_err());
    }

    #[tokio::test]
    async fn age_verification_reads_both_answer_shapes() {
        let route = "/age-verification-service/v1/age-verification/verified-age";
        mount("apis", route, "agev-v1", ResponseTemplate::new(200).set_body_json(serde_json::json!({ "isVerified": true }))).await;
        mount("apis", route, "agev-v2", ResponseTemplate::new(200).set_body_json(serde_json::json!({ "verifiedAge": 19 }))).await;
        mount("apis", route, "agev-v3", ResponseTemplate::new(200).set_body_json(serde_json::json!({ "verifiedAge": null }))).await;
        mount("apis", route, "agev-v4", ResponseTemplate::new(200).set_body_json(serde_json::json!({ "other": 1 }))).await;
        let client = http_client::client();
        assert_eq!(get_age_verified("agev-v1", &client).await, Ok(true));
        assert_eq!(get_age_verified("agev-v2", &client).await, Ok(true));
        assert_eq!(get_age_verified("agev-v3", &client).await, Ok(false));
        assert!(get_age_verified("agev-v4", &client).await.is_err());
    }
}

//! Status dos serviços do Roblox (Settings › Checks and cleanup, RAM+ onda 5).
//!
//! A página `status.roblox.com` é do status.io; a API pública dele devolve o
//! mesmo conteúdo em JSON: `api.status.io/1.0/status/<id da página>`
//! (conferido em 04/12/2026). Só leitura, sem conta e sem cookie. A tela só
//! pede quando a seção abre — nada em segundo plano, nada no caminho do launch.
//! O host passa por `endpoints::external_host("robloxstatus")`, que os testes
//! apontam para o mock.

use serde::{Deserialize, Serialize};
use std::time::Duration;

use super::endpoints;

/// O id da página de status do Roblox no status.io.
const ROBLOX_STATUS_PAGE_ID: &str = "59db90dbcdeb2f04dadcf16d";

/// `status_code` do status.io para "Operational".
const OPERATIONAL: u32 = 100;

/// Teto da consulta: a tela espera por ela, então é curto.
const STATUS_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
const STATUS_TOTAL_TIMEOUT: Duration = Duration::from_secs(10);

/// Um serviço que não está normal ("Website: Degraded Performance").
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusProblem {
    /// O grupo do status.io ("User", "Player"...).
    pub group: String,
    pub name: String,
    pub status: String,
}

/// O que a tela mostra.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RobloxStatus {
    /// Tudo normal?
    pub operational: bool,
    /// A frase geral do status.io ("Operational", "Partial Service Disruption").
    pub overall: String,
    /// Quando o status.io atualizou (texto ISO, como veio).
    pub updated: Option<String>,
    pub problems: Vec<StatusProblem>,
}

#[derive(Deserialize)]
struct Envelope {
    result: StatusResult,
}

#[derive(Deserialize)]
struct StatusResult {
    status_overall: Overall,
    #[serde(default)]
    status: Vec<Group>,
}

#[derive(Deserialize)]
struct Overall {
    #[serde(default)]
    updated: Option<String>,
    status: String,
    status_code: u32,
}

#[derive(Deserialize)]
struct Group {
    name: String,
    #[serde(default)]
    containers: Vec<Container>,
}

#[derive(Deserialize)]
struct Container {
    name: String,
    status: String,
    status_code: u32,
}

/// Lê a resposta do status.io. JSON quebrado = erro (a tela diz "não deu").
pub fn parse_roblox_status(body: &str) -> Result<RobloxStatus, String> {
    let envelope: Envelope =
        serde_json::from_str(body).map_err(|_| "The Roblox status page answered something unreadable.".to_string())?;
    let result = envelope.result;
    let problems = result
        .status
        .iter()
        .flat_map(|group| {
            group.containers.iter().filter(|c| c.status_code != OPERATIONAL).map(|c| StatusProblem {
                group: group.name.clone(),
                name: c.name.clone(),
                status: c.status.clone(),
            })
        })
        .collect::<Vec<_>>();
    Ok(RobloxStatus {
        operational: result.status_overall.status_code == OPERATIONAL && problems.is_empty(),
        overall: result.status_overall.status,
        updated: result.status_overall.updated,
        problems,
    })
}

/// Busca o status agora.
pub async fn fetch_roblox_status() -> Result<RobloxStatus, String> {
    let client = super::http_client::builder_with(STATUS_CONNECT_TIMEOUT, STATUS_TOTAL_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("{}/1.0/status/{}", endpoints::external_host("robloxstatus"), ROBLOX_STATUS_PAGE_ID);
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| "Couldn't reach the Roblox status page.".to_string())?;
    if !response.status().is_success() {
        return Err("Couldn't reach the Roblox status page.".to_string());
    }
    let body = response.text().await.map_err(|_| "Couldn't reach the Roblox status page.".to_string())?;
    parse_roblox_status(&body)
}

#[cfg(test)]
mod roblox_status_tests {
    use super::*;

    const ALL_GOOD: &str = r#"{"result":{"status_overall":{"updated":"2026-12-03T22:40:55.249Z","status":"Operational","status_code":100},
        "status":[{"id":"a","name":"User","status":"Operational","status_code":100,
        "containers":[{"id":"w","name":"Website","status":"Operational","status_code":100}]}]}}"#;

    const ONE_DOWN: &str = r#"{"result":{"status_overall":{"status":"Partial Service Disruption","status_code":300},
        "status":[{"name":"Player","containers":[
            {"name":"Windows App","status":"Operational","status_code":100},
            {"name":"Game Joins","status":"Degraded Performance","status_code":300}]}]}}"#;

    #[test]
    fn all_operational_has_no_problems() {
        let status = parse_roblox_status(ALL_GOOD).unwrap();
        assert!(status.operational);
        assert_eq!(status.overall, "Operational");
        assert_eq!(status.updated.as_deref(), Some("2026-12-03T22:40:55.249Z"));
        assert!(status.problems.is_empty());
    }

    #[test]
    fn a_degraded_service_is_listed_with_its_group() {
        let status = parse_roblox_status(ONE_DOWN).unwrap();
        assert!(!status.operational);
        assert_eq!(
            status.problems,
            vec![StatusProblem { group: "Player".into(), name: "Game Joins".into(), status: "Degraded Performance".into() }]
        );
    }

    #[test]
    fn an_unreadable_answer_is_an_error() {
        assert!(parse_roblox_status("<html>404</html>").is_err());
        assert!(parse_roblox_status("{}").is_err());
    }

    #[tokio::test]
    async fn the_status_comes_from_the_status_io_api() {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, ResponseTemplate};
        let server = endpoints::test_support::mock_server().await;
        Mock::given(method("GET"))
            .and(path(format!("/robloxstatus/1.0/status/{ROBLOX_STATUS_PAGE_ID}")))
            .respond_with(ResponseTemplate::new(200).set_body_string(ONE_DOWN))
            .mount(server)
            .await;
        let status = fetch_roblox_status().await.unwrap();
        assert_eq!(status.problems.len(), 1);
    }
}

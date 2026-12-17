use axum::{
    Json, Router,
    extract::{Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::any,
};
use mcp_sre::{
    config::Config,
    infrastructure::{
        ai::{Ai, RemoteAi},
        prometheus::{Prometheus, scalar},
    },
};
use serde_json::json;
use std::{collections::HashMap, sync::Arc, time::Duration};
#[derive(Clone)]
struct Mode(&'static str);
async fn endpoint(State(mode): State<Mode>, request: Request) -> Response {
    let path = request.uri().path();
    if mode.0 == "slow" {
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    if mode.0 == "invalid" {
        return "not-json".into_response();
    }
    if path == "/responses" {
        return Json(
            json!({"output":[{"content":[{"type":"output_text","text":"synthetic response"}]}]}),
        )
        .into_response();
    }
    if path == "/api/v1/rules" && mode.0 == "partial" {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let data = match path {
        "/api/v1/targets" => json!({"activeTargets":[]}),
        "/api/v1/rules" => json!({"groups":[]}),
        "/api/v1/alerts" => json!({"alerts":[]}),
        "/api/v1/query" => {
            json!({"resultType":"vector","result":[{"metric":{"instance":"synthetic:9100"},"value":[1700000000,"0"]}]})
        }
        "/api/v1/query_range" => {
            json!({"resultType":"matrix","result":[{"metric":{},"values":[[1700000000,"12.5"]]}]})
        }
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    Json(json!({"status":"success","data":data})).into_response()
}
async fn mock(mode: &'static str) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = Router::new()
        .route("/{*path}", any(endpoint))
        .with_state(Mode(mode));
    let task = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    (format!("http://{address}"), task)
}
fn config() -> Config {
    Config::from_map(&HashMap::from([
        (
            "JWT_SECRET".into(),
            "synthetic-long-secret-for-upstream-fixtures".into(),
        ),
        ("LOCAL_AUTH_STORE".into(), "file".into()),
        ("SYNTHETIC_AUTH_FILE".into(), "true".into()),
    ]))
    .unwrap()
}

#[test]
fn vectors_empty_multi_instance_and_nonfinite() {
    assert_eq!(scalar(&json!({"result":[]})), None);
    assert_eq!(scalar(&json!({"result":[{"value":[0,"NaN"]}]})), None);
    assert_eq!(scalar(&json!({"result":[{"value":[0,"0"]}]})), Some(0.));
    assert_eq!(
        scalar(&json!({"result":[{"value":[0,"1"]},{"value":[0,"2"]}]})),
        None
    );
}
#[tokio::test]
async fn prometheus_partial_success_and_range_bounds() {
    let (base, task) = mock("partial").await;
    let mut c = config();
    c.prometheus_url = base;
    let p = Prometheus::new(
        &c,
        reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap(),
    );
    let snap = p.snapshot().await;
    assert_eq!(snap["quality"], "degraded");
    assert_eq!(snap["metrics"]["cpu"], 0.);
    assert!(snap["targets"].is_array());
    assert!(snap["rules"].is_null());
    assert_eq!(
        p.history(30, 30).await.unwrap()["series"]["cpu"][0]["value"],
        12.5
    );
    assert!(p.history(0, 30).await.is_err());
    assert!(p.history(360, 1).await.is_err());
    assert!(p.query(&"x".repeat(4097)).await.is_err());
    task.abort();
}
#[tokio::test]
async fn prometheus_and_ai_timeout_invalid_and_openai_single_text() {
    for mode in ["slow", "invalid", "ok"] {
        let (base, task) = mock(mode).await;
        let mut c = config();
        c.prometheus_url = base.clone();
        c.ai_url = format!("{base}/responses");
        c.ai_provider = "openai".into();
        c.ai_key = "synthetic-test-token-not-real".into();
        c.ai_model = "synthetic-model".into();
        c.ai_timeout = Duration::from_millis(100);
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(100))
            .build()
            .unwrap();
        let p = Prometheus::new(&c, client.clone());
        let ai = RemoteAi::new(Arc::new(c), client);
        if mode == "ok" {
            assert!(p.query("up").await.is_ok());
            assert_eq!(
                ai.respond("synthetic", "synthetic").await.unwrap(),
                "synthetic response"
            );
        } else {
            assert!(p.query("up").await.is_err());
            assert!(ai.respond("synthetic", "synthetic").await.is_err());
        }
        task.abort();
    }
}

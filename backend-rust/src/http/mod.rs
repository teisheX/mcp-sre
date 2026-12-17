use crate::{
    application::App,
    config::parse_duration,
    domain::{
        actions::{action, catalogue},
        models::{Permission, Snapshot, now},
    },
    error::{AppError, Result},
    infrastructure::ai::system_prompt,
};
use axum::routing::{get, post};
use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::{HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::sync::Arc;
use tower_http::cors::{AllowOrigin, CorsLayer};
pub fn router(app: Arc<App>) -> Router {
    let origins: Vec<HeaderValue> = app
        .config
        .origins
        .iter()
        .filter_map(|s| s.parse().ok())
        .collect();
    let mut router = Router::new();
    for path in [
        "/",
        "/health",
        "/ready",
        "/prometheus/metrics",
        "/api/auth/me",
        "/metrics",
        "/api/metrics",
        "/metrics/history",
        "/api/metrics/history",
        "/services",
        "/api/services",
        "/alerts",
        "/api/alerts",
        "/api/actions",
        "/api/actions/history",
        "/api/incidents",
        "/api/snapshot",
        "/api/prometheus/metrics",
        "/api/prometheus/targets",
        "/api/prometheus/rules",
        "/api/prometheus/alerts",
        "/api/prometheus/snapshot",
    ] {
        router = router.route(path, get(dispatch));
    }
    for path in [
        "/api/auth/login",
        "/api/update-status",
        "/chat",
        "/api/chat",
        "/api/ai/diagnose",
        "/api/actions/execute",
        "/api/executions/{id}/reconcile",
        "/api/incidents/{id}/resolve",
        "/api/incidents/{id}/ignore",
        "/api/incidents/{id}/rediagnose",
        "/api/incidents/{id}/approve",
    ] {
        router = router.route(path, post(dispatch));
    }
    for path in ["/api/prometheus/query", "/api/prometheus/history"] {
        router = router.route(path, get(dispatch).post(dispatch));
    }
    router
        .fallback(not_found)
        .method_not_allowed_fallback(not_found)
        .layer(middleware::from_fn_with_state(app.clone(), check_origin))
        .layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(origins))
                .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
                .allow_headers([
                    axum::http::header::AUTHORIZATION,
                    axum::http::header::CONTENT_TYPE,
                    axum::http::HeaderName::from_static("idempotency-key"),
                ]),
        )
        .with_state(app)
}
async fn not_found(uri: axum::http::Uri) -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(json!({"error":"Rota não encontrada.","path":uri.to_string()})),
    )
        .into_response()
}
async fn check_origin(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    if let Some(origin) = request.headers().get("origin") {
        if !origin
            .to_str()
            .ok()
            .is_some_and(|o| app.config.origins.iter().any(|a| a == o))
        {
            return AppError::denied().into_response();
        }
    }
    let Ok(_permit) = app.http_permits.clone().try_acquire_owned() else {
        return AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Limite de requisições simultâneas.",
        )
        .into_response();
    };
    tokio::time::timeout(std::time::Duration::from_secs(135), next.run(request))
        .await
        .unwrap_or_else(|_| {
            AppError::new(
                StatusCode::GATEWAY_TIMEOUT,
                "Requisição excedeu prazo; verifique o estado antes de repetir mutações.",
            )
            .into_response()
        })
}
async fn dispatch(State(app): State<Arc<App>>, request: Request) -> Response {
    match handle(app, request).await {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}
async fn budget(app: &App, key: String, maximum: u32) -> Result<()> {
    let minute = chrono::Utc::now().timestamp() / 60;
    let mut buckets = app.rate.lock().await;
    buckets.retain(|_, (m, _)| *m == minute);
    if buckets.len() > 10000 {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Limite de requisições.",
        ));
    }
    let entry = buckets.entry(key).or_insert((minute, 0));
    entry.1 += 1;
    if entry.1 > maximum {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Limite por minuto atingido. Aguarde para tentar novamente.",
        ));
    }
    Ok(())
}
fn reply(value: Value) -> Response {
    Json(value).into_response()
}
fn text_alias(body: &Value, names: &[&str]) -> Result<String> {
    for name in names {
        if let Some(value) = body.get(name) {
            if value.is_null() {
                continue;
            }
            let value = value
                .as_str()
                .ok_or_else(|| AppError::bad("Campo de texto deve ser string."))?;
            if !value.is_empty() {
                if value.len() > 16000 {
                    return Err(AppError::bad("Texto excede limite de 16000 bytes."));
                }
                return Ok(value.into());
            }
        }
    }
    Err(AppError::bad("Campo obrigatório não informado."))
}
async fn handle(app: Arc<App>, request: Request) -> Result<Response> {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path().to_owned();
    let method = parts.method;
    let query: std::collections::HashMap<String, String> =
        url_query(parts.uri.query().unwrap_or_default());
    let bytes = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        to_bytes(body, 2 * 1024 * 1024),
    )
    .await
    .map_err(|_| AppError::new(StatusCode::REQUEST_TIMEOUT, "Corpo recebido fora do prazo."))?
    .map_err(|_| AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Corpo excede 2 MiB."))?;
    let body: Value = if bytes.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&bytes).map_err(|_| AppError::bad("JSON inválido."))?
    };
    if !body.is_object() {
        return Err(AppError::bad("Corpo deve ser um objeto JSON."));
    }
    if method == Method::GET && path == "/" {
        return Ok(reply(
            json!({"status":"online","service":"MCP SRE Backend","version":"4.0.0","authProvider":app.config.auth_provider,"aiProvider":app.config.ai_provider,"automationLevel":app.config.automation_level,"autoMonitorEnabled":app.config.auto_monitor,"autoMonitorIntervalMs":app.config.interval.as_millis(),"metricsProvider":app.config.metrics_provider,"executorMode":app.config.executor_mode}),
        ));
    }
    if method == Method::GET && ["/health", "/ready"].contains(&path.as_str()) {
        let authentication_ready = app.auth.ready().await;
        let snapshot = app.snapshot.read().await;
        let age = snapshot
            .collected_at
            .as_ref()
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .map(|t| chrono::Utc::now().signed_duration_since(t).num_seconds());
        let fresh =
            age.is_some_and(|age| age <= app.config.collect_interval.as_secs() as i64 * 3 + 10);
        let ready = app.store.healthy() && fresh && authentication_ready;
        return Ok((if path=="/ready"&&!ready{StatusCode::SERVICE_UNAVAILABLE}else{StatusCode::OK},Json(json!({"status":"online","service":"mcp-sre-backend","timestamp":now(),"ready":ready,"authenticationReady":authentication_ready,"storage":if app.store.healthy(){"available"}else{"unavailable"},"snapshotAgeSeconds":age,"metricsProvider":app.config.metrics_provider,"prometheus":if snapshot.prometheus.is_null(){"unavailable"}else{snapshot.prometheus["quality"].as_str().unwrap_or("unavailable")},"automationLevel":app.config.automation_level,"autoMonitorEnabled":app.config.auto_monitor}))).into_response());
    }
    if method == Method::GET && path == "/prometheus/metrics" {
        let text = {
            let snapshot_guard = app.snapshot.read().await;
            exporter(&snapshot_guard, app.config.automation_level)
        };
        return Ok((
            [(
                axum::http::header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            )],
            text,
        )
            .into_response());
    }
    if method == Method::POST && path == "/api/auth/login" {
        budget(&app, "login:global".into(), 20).await?;
        let identifier = text_alias(
            &body,
            &[
                "email",
                "usernameOrEmail",
                "identifier",
                "login",
                "username",
            ],
        )?;
        let password = text_alias(&body, &["password"])?;
        return Ok(reply(app.auth.login(&identifier, &password).await?));
    }
    let token = parts
        .headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or_else(AppError::auth)?;
    let user = app.auth.authenticate(token).await?;
    user.authorize(Permission::Read)?;
    budget(&app, format!("read:{}", user.id), 600).await?;
    let normalized = match path.as_str() {
        "/metrics" => "/api/metrics",
        "/metrics/history" => "/api/metrics/history",
        "/services" => "/api/services",
        "/alerts" => "/api/alerts",
        "/chat" => "/api/chat",
        other => other,
    };
    if method == Method::GET {
        let snapshot = app.snapshot.read().await.clone();
        match normalized {
            "/api/auth/me" => return Ok(reply(json!({"user":user}))),
            "/api/snapshot" => return Ok(reply(serde_json::to_value(snapshot)?)),
            "/api/metrics" => return Ok(reply(serde_json::to_value(snapshot.metrics)?)),
            "/api/metrics/history" => return Ok(reply(json!({"history":snapshot.history}))),
            "/api/services" => return Ok(reply(json!({"services":snapshot.services}))),
            "/api/alerts" => return Ok(reply(json!({"alerts":snapshot.alerts}))),
            "/api/actions" => {
                return Ok(reply(
                    json!({"automationLevel":app.config.automation_level,"autoMonitorEnabled":app.config.auto_monitor,"executorMode":app.config.executor_mode,"actions":catalogue()}),
                ));
            }
            "/api/actions/history" => {
                user.authorize(Permission::Audit)?;
                let db = app.store.read().await;
                let mut history: Vec<_> = db.executions.values().cloned().collect();
                history.sort_by(|a, b| {
                    let priority = |e: &Value| {
                        u8::from(e["status"] == "indeterminate" || e["status"] == "executing")
                    };
                    priority(b)
                        .cmp(&priority(a))
                        .then_with(|| b["executedAt"].as_str().cmp(&a["executedAt"].as_str()))
                });
                history.truncate(100);
                return Ok(reply(
                    json!({"history":history,"audit":db.audit,"recoveryRequired":db.recovery_required}),
                ));
            }
            "/api/incidents" => {
                return Ok(reply(
                    json!({"automationLevel":app.config.automation_level,"autoMonitorEnabled":app.config.auto_monitor,"intervalMs":app.config.interval.as_millis(),"incidents":app.store.read().await.incidents}),
                ));
            }
            _ => {}
        }
    }
    if (method == Method::GET || method == Method::POST)
        && normalized.starts_with("/api/prometheus/")
    {
        budget(&app, format!("prometheus:{}", user.id), 30).await?;
        let resource = normalized.trim_start_matches("/api/prometheus/");
        let param = |k: &str| {
            query.get(k).cloned().or_else(|| {
                body.get(k).and_then(|v| {
                    if v.is_string() {
                        v.as_str().map(str::to_owned)
                    } else if v.is_number() {
                        Some(v.to_string())
                    } else {
                        None
                    }
                })
            })
        };
        let value = match resource {
            "query" => {
                let q = param("query").ok_or_else(|| AppError::bad("Informe a query PromQL."))?;
                let data = app.prometheus.query(&q).await?;
                json!({"success":true,"provider":"prometheus","query":q,"data":data})
            }
            "history" => {
                let minutes = param("minutes")
                    .unwrap_or_else(|| "30".into())
                    .parse::<u64>()
                    .map_err(|_| AppError::bad("minutes inválido."))?;
                let step =
                    parse_duration(&param("step").unwrap_or_else(|| "30s".into()))?.as_secs();
                app.prometheus.history(minutes, step).await?
            }
            "metrics" if method == Method::GET => {
                json!({"success":true,"provider":"prometheus","metrics":app.prometheus.metrics().await?})
            }
            "snapshot" if method == Method::GET => {
                json!({"success":true,"provider":"prometheus","snapshot":app.prometheus.snapshot().await})
            }
            "targets" | "alerts" | "rules" if method == Method::GET => {
                let mut v = json!({"success":true,"provider":"prometheus"});
                v[resource] = app.prometheus.resource(resource).await?;
                v
            }
            _ => return Err(AppError::new(StatusCode::NOT_FOUND, "Rota não encontrada.")),
        };
        return Ok(reply(value));
    }
    if method == Method::POST {
        user.authorize(Permission::Operate)?;
        budget(&app, format!("write:{}", user.id), 30).await?;
        match normalized {
            "/api/update-status" => {
                let snapshot = app.collect().await?;
                return Ok(reply(
                    json!({"success":true,"metrics":snapshot.metrics,"services":snapshot.services,"alerts":snapshot.alerts,"history":snapshot.history}),
                ));
            }
            "/api/chat" => {
                budget(&app, format!("ai:{}", user.id), 10).await?;
                let message = text_alias(&body, &["message", "prompt", "question", "text"])?;
                if message.trim().is_empty() {
                    return Err(AppError::bad("Mensagem não informada."));
                }
                let snapshot = app.snapshot.read().await.clone();
                let result = app
                    .ai
                    .respond(
                        &system_prompt(&snapshot, app.config.automation_level),
                        &message,
                    )
                    .await;
                return Ok(match result {
                    Ok(answer) => reply(
                        json!({"success":true,"provider":app.config.ai_provider,"answer":answer,"reply":answer,"message":answer,"response":answer,"data":{"answer":answer,"reply":answer,"message":answer}}),
                    ),
                    Err(_) => {
                        let answer = "A IA não conseguiu responder agora. Verifique configuração e disponibilidade do provedor.";
                        (StatusCode::BAD_GATEWAY,Json(json!({"success":false,"error":answer,"answer":answer,"reply":answer,"message":answer,"response":answer}))).into_response()
                    }
                });
            }
            "/api/ai/diagnose" => {
                budget(&app, format!("ai:{}", user.id), 10).await?;
                let text = text_alias(&body, &["alert", "message", "problem", "text"])?;
                let alert = json!({"title":"Diagnóstico manual","message":text,"serviceName":body.get("service").or_else(||body.get("serviceName")),"severity":body.get("severity").and_then(Value::as_str).unwrap_or("MEDIUM"),"source":"manual"});
                let (raw, mut diagnosis) = app.diagnose(&alert).await?;
                diagnosis["success"] = json!(true);
                diagnosis["provider"] = json!(app.config.ai_provider);
                diagnosis["automationLevel"] = json!(app.config.automation_level);
                diagnosis["raw"] = json!(raw);
                diagnosis["allowedAction"] = diagnosis["suggestedAction"]
                    .as_str()
                    .and_then(|k| action(k).ok())
                    .and_then(|a| serde_json::to_value(a).ok())
                    .unwrap_or(Value::Null);
                return Ok(reply(diagnosis));
            }
            "/api/actions/execute" => {
                user.authorize(Permission::Execute)?;
                if body["approved"] != true {
                    return Err(AppError::denied());
                }
                let action = text_alias(&body, &["action"])?;
                let key = parts
                    .headers
                    .get("idempotency-key")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| AppError::bad("Idempotency-Key obrigatório."))?
                    .to_owned();
                let task =
                    tokio::spawn(async move { app.execute(key, action, None, user, false).await });
                return Ok(reply(task.await.map_err(|_| AppError::internal())??));
            }
            _ => {}
        }
        let segments: Vec<_> = normalized.trim_matches('/').split('/').collect();
        if segments.len() == 4 && segments[0] == "api" && segments[1] == "incidents" {
            let id = segments[2];
            let operation = segments[3];
            if ["resolve", "ignore", "rediagnose"].contains(&operation) {
                if operation == "rediagnose" {
                    budget(&app, format!("ai:{}", user.id), 10).await?;
                }
                let incident = app.mutate_incident(id, operation, body, &user).await?;
                return Ok(reply(
                    json!({"success":true,"message":"Incidente atualizado.","incident":incident}),
                ));
            }
            if operation == "approve" {
                user.authorize(Permission::Execute)?;
                let current = app
                    .store
                    .read()
                    .await
                    .incidents
                    .into_iter()
                    .find(|i| i.id == id)
                    .ok_or_else(|| {
                        AppError::new(StatusCode::NOT_FOUND, "Incidente não encontrado.")
                    })?;
                let action = body
                    .get("action")
                    .and_then(Value::as_str)
                    .or_else(|| current.action())
                    .ok_or_else(|| AppError::bad("Incidente sem ação permitida."))?
                    .to_owned();
                current.can_approve(&action)?;
                let key = format!("incident:{id}");
                let incident_id = Some(id.to_owned());
                let task = tokio::spawn(async move {
                    app.execute(key, action, incident_id, user, false).await
                });
                return Ok(reply(task.await.map_err(|_| AppError::internal())??));
            }
        }
        if segments.len() == 4
            && segments[0] == "api"
            && segments[1] == "executions"
            && segments[3] == "reconcile"
        {
            let outcome = text_alias(&body, &["outcome"])?;
            let note = text_alias(&body, &["note"])?;
            return Ok(reply(
                json!({"success":true,"result":app.reconcile(segments[2],&outcome,&note,&user).await?}),
            ));
        }
    }
    Ok((
        StatusCode::NOT_FOUND,
        Json(json!({"error":"Rota não encontrada.","path":path})),
    )
        .into_response())
}
fn url_query(query: &str) -> std::collections::HashMap<String, String> {
    reqwest::Url::parse(&format!("http://localhost/?{query}"))
        .map(|u| u.query_pairs().into_owned().collect())
        .unwrap_or_default()
}
pub fn exporter(snapshot: &Snapshot, level: u8) -> String {
    let mut lines = Vec::new();
    for (name, value) in [
        ("cpu", snapshot.metrics.cpu),
        ("ram", snapshot.metrics.ram),
        ("disk", snapshot.metrics.disk),
    ] {
        if let Some(value) = value {
            lines.push(format!("# HELP mcp_sre_{name}_usage_percent Uso atual em percentual\n# TYPE mcp_sre_{name}_usage_percent gauge\nmcp_sre_{name}_usage_percent {value}"));
        }
    }
    lines.push("# HELP mcp_sre_service_online Estado atual dos serviços\n# TYPE mcp_sre_service_online gauge".into());
    for service in &snapshot.services {
        if let Some(online) = service["online"].as_bool() {
            let escape = |key: &str| {
                service[key]
                    .as_str()
                    .unwrap_or("unknown")
                    .replace('\\', "\\\\")
                    .replace('"', "\\\"")
                    .replace('\n', " ")
            };
            lines.push(format!(
                "mcp_sre_service_online{{name=\"{}\",type=\"{}\",label=\"{}\"}} {}",
                escape("name"),
                escape("type"),
                escape("label"),
                u8::from(online)
            ));
        }
    }
    lines.push(format!("# HELP mcp_sre_alerts_total Alertas ativos\n# TYPE mcp_sre_alerts_total gauge\nmcp_sre_alerts_total {}",snapshot.alerts.len()));
    lines.push(format!("# HELP mcp_sre_automation_level Nível de automação\n# TYPE mcp_sre_automation_level gauge\nmcp_sre_automation_level {level}"));
    lines.join("\n") + "\n"
}

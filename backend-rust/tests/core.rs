use async_trait::async_trait;
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use mcp_sre::{
    application::App,
    config::Config,
    domain::{
        actions::{action, auto_eligible, catalogue},
        models::{Incident, Metrics, Principal, Role, build_alerts, now},
    },
    error::{AppError, Result},
    infrastructure::{
        ai::{Ai, extract_openai, normalize},
        auth::LocalUser,
        executor::FakeExecutor,
        store::{Store, atomic_write},
    },
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{Arc, atomic::Ordering},
};
use tower::ServiceExt;
struct SyntheticAi;
#[async_trait]
impl Ai for SyntheticAi {
    async fn respond(&self, _: &str, _: &str) -> Result<String> {
        Ok(r#"{"diagnosis":"Contexto sintético","suggestedAction":"check_disk","requiresApproval":true}"#.into())
    }
}
struct Fixture {
    _dir: tempfile::TempDir,
    app: Arc<App>,
    fake: Arc<FakeExecutor>,
    users: Vec<Principal>,
    secret: String,
}
impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("users.json");
        let roles = [Role::Admin, Role::Sre, Role::Devops, Role::Viewer];
        let users: Vec<_> = roles
            .into_iter()
            .enumerate()
            .map(|(i, role)| Principal {
                id: format!("synthetic-{i}"),
                email: format!("synthetic-{i}@example.test"),
                username: format!("fixture-{i}"),
                name: format!("Fixture {i}"),
                role,
                active: true,
            })
            .collect();
        let hash = bcrypt::hash("synthetic-password-fixture", 10).unwrap();
        let local: Vec<_> = users
            .iter()
            .map(|u| LocalUser {
                principal: u.clone(),
                password_hash: hash.clone(),
            })
            .collect();
        atomic_write(&file, &serde_json::to_vec(&local).unwrap()).unwrap();
        let secret = "synthetic-test-secret-not-an-operational-secret".to_owned();
        let map = std::collections::HashMap::from([
            ("LOCAL_AUTH_STORE".into(), "file".into()),
            ("SYNTHETIC_AUTH_FILE".into(), "true".into()),
            ("JWT_SECRET".into(), secret.clone()),
            ("DATA_DIR".into(), dir.path().to_str().unwrap().into()),
            ("LOCAL_USERS_FILE".into(), file.to_str().unwrap().into()),
            ("MONITORED_SERVICES".into(), String::new()),
            ("MONITORED_PM2_APPS".into(), "[]".into()),
            ("AUTO_MONITOR_ENABLED".into(), "false".into()),
            ("EXECUTOR_MODE".into(), "fake".into()),
        ]);
        let config = Arc::new(Config::from_map(&map).unwrap());
        let fake = Arc::new(FakeExecutor::default());
        let app = App::with_dependencies(
            config,
            reqwest::Client::new(),
            Arc::new(SyntheticAi),
            fake.clone(),
        )
        .await
        .unwrap();
        Self {
            _dir: dir,
            app,
            fake,
            users,
            secret,
        }
    }
    fn token(&self, index: usize, expired: bool) -> String {
        let t = chrono::Utc::now().timestamp() as u64;
        jsonwebtoken::encode(
            &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS256),
            &json!({"id":self.users[index].id,"email":self.users[index].email,"username":self.users[index].username,"name":self.users[index].name,"role":self.users[index].role,"active":true,"iat":t-100,"exp":if expired {t-1}else{t+3600},"auth_version":0,"iss":mcp_sre::infrastructure::auth::ISSUER,"aud":mcp_sre::infrastructure::auth::AUDIENCE}),
            &jsonwebtoken::EncodingKey::from_secret(self.secret.as_bytes()),
        )
        .unwrap()
    }
    async fn call(
        &self,
        method: &str,
        path: &str,
        body: Value,
        role: Option<usize>,
        key: Option<&str>,
    ) -> (StatusCode, Value) {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if let Some(role) = role {
            request = request.header(
                "authorization",
                format!("Bearer {}", self.token(role, false)),
            );
        }
        if let Some(key) = key {
            request = request.header("idempotency-key", key);
        }
        let response = mcp_sre::http::router(self.app.clone())
            .oneshot(request.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }
    async fn incident(&self) -> String {
        let i = synthetic_incident();
        let id = i.id.clone();
        self.app.store.import(vec![i]).await.unwrap();
        id
    }
}
fn synthetic_incident() -> Incident {
    Incident {
        id: "synthetic-incident".into(),
        alert: json!({"id":"fixture-alert","title":"Synthetic","message":"Synthetic only","severity":"HIGH","source":"fixture"}),
        diagnosis: json!({"suggestedAction":"check_disk","requiresApproval":true}),
        ai_raw: String::new(),
        automation_level: 2,
        status: "pending_approval".into(),
        created_at: now(),
        auto_execution: None,
        timeline: Vec::new(),
        extra: BTreeMap::new(),
    }
}
#[test]
fn strict_configuration_and_policy() {
    let mut map = std::collections::HashMap::new();
    assert!(Config::from_map(&map).is_err());
    map.insert(
        "JWT_SECRET".into(),
        "synthetic-test-secret-long-enough-for-config".into(),
    );
    assert!(Config::from_map(&map).is_err());
    map.insert(
        "LOCAL_DATABASE_URL".into(),
        "postgresql://synthetic:unused@127.0.0.1/mcp_sre_v4_auth_test".into(),
    );
    assert!(Config::from_map(&map).is_ok());
    map.insert("AUTH_PROVIDER".into(), "supabase".into());
    assert!(Config::from_map(&map).is_err());
    map.insert("AUTH_PROVIDER".into(), "local".into());
    map.insert("AUTO_MONITOR_INTERVAL_MS".into(), "NaN".into());
    assert!(Config::from_map(&map).is_err());
    map.remove("AUTO_MONITOR_INTERVAL_MS");
    map.insert("AUTO_MONITOR_ENABLED".into(), "true".into());
    assert!(Config::from_map(&map).is_err());
    assert_eq!(catalogue().len(), 16);
    assert!(action("toString").is_err());
    assert!(action("arbitrary;sh").is_err());
    assert!(!auto_eligible(3, &action("restart_nginx").unwrap(), false));
    assert!(!auto_eligible(3, &action("check_disk").unwrap(), true));
    assert!(auto_eligible(3, &action("check_disk").unwrap(), false));
}
#[test]
fn unknown_is_not_zero_and_404_is_not_offline() {
    let mut m = Metrics::default();
    assert_eq!(m.cpu, None);
    m.cpu = Some(0.);
    m.ram = Some(85.);
    m.disk = Some(95.);
    let alerts = build_alerts(
        &m,
        &[
            json!({"name":"fixture","label":"Fixture","type":"pm2-app","online":true,"http":{"statusCode":404},"health":{"statusCode":200}}),
        ],
    );
    assert_eq!(alerts.len(), 3);
    assert_eq!(alerts[0]["severity"], "HIGH");
    assert_eq!(alerts[1]["severity"], "CRITICAL");
    assert_eq!(alerts[2]["severity"], "WARNING");
    let unknown = build_alerts(
        &Metrics::default(),
        &[json!({"online":null,"name":"unknown"})],
    );
    assert!(unknown.is_empty());
}
#[test]
fn ai_schema_and_text() {
    assert_eq!(normalize("not json")["suggestedAction"], Value::Null);
    assert_eq!(
        normalize(r#"{"suggestedAction":"toString"}"#)["riskLevel"],
        "blocked"
    );
    assert_eq!(
        normalize(r#"{"suggestedAction":42,"requiresApproval":"false"}"#)["canAutoExecute"],
        false
    );
    assert_eq!(
        extract_openai(&json!({"output":[{"content":[{"type":"output_text","text":"fixture"}]}]})),
        "fixture"
    );
}
#[tokio::test]
async fn routes_aliases_and_auth() {
    let f = Fixture::new().await;
    for path in [
        "/metrics",
        "/api/metrics",
        "/metrics/history",
        "/api/metrics/history",
        "/services",
        "/api/services",
        "/alerts",
        "/api/alerts",
        "/api/incidents",
        "/api/actions",
        "/api/auth/me",
        "/api/snapshot",
    ] {
        assert_eq!(
            f.call("GET", path, json!({}), None, None).await.0,
            StatusCode::UNAUTHORIZED,
            "{path}"
        );
        assert_eq!(
            f.call("GET", path, json!({}), Some(0), None).await.0,
            StatusCode::OK,
            "{path}"
        );
    }
    for (a, b) in [
        ("/metrics", "/api/metrics"),
        ("/services", "/api/services"),
        ("/alerts", "/api/alerts"),
        ("/metrics/history", "/api/metrics/history"),
    ] {
        assert_eq!(
            f.call("GET", a, json!({}), Some(0), None).await.1,
            f.call("GET", b, json!({}), Some(0), None).await.1
        );
    }
    let login = f
        .call(
            "POST",
            "/api/auth/login",
            json!({"identifier":"fixture-0","password":"synthetic-password-fixture"}),
            None,
            None,
        )
        .await;
    assert_eq!(login.0, StatusCode::OK);
    assert!(login.1["token"].is_string());
    assert_eq!(
        f.call(
            "POST",
            "/api/auth/login",
            json!({"identifier":"fixture-0","password":"incorrect"}),
            None,
            None
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    for path in ["/chat", "/api/chat"] {
        let result = f
            .call("POST", path, json!({"question":"synthetic"}), Some(0), None)
            .await;
        assert_eq!(result.0, StatusCode::OK);
        assert_eq!(result.1["answer"], result.1["response"]);
    }
}
#[tokio::test]
async fn expired_and_inactive_user_and_role_reload() {
    let f = Fixture::new().await;
    assert!(f.app.auth.authenticate(&f.token(0, true)).await.is_err());
    let mut users = mcp_sre::infrastructure::auth::read_users(&f.app.config.users_file).unwrap();
    users[0].principal.active = false;
    atomic_write(
        &f.app.config.users_file,
        &serde_json::to_vec(&users).unwrap(),
    )
    .unwrap();
    assert!(f.app.auth.authenticate(&f.token(0, false)).await.is_err());
    users[0].principal.active = true;
    users[0].principal.role = Role::Viewer;
    atomic_write(
        &f.app.config.users_file,
        &serde_json::to_vec(&users).unwrap(),
    )
    .unwrap();
    assert_eq!(
        f.app
            .auth
            .authenticate(&f.token(0, false))
            .await
            .unwrap()
            .role,
        Role::Viewer
    );
}
#[tokio::test]
async fn viewer_is_read_only_and_other_roles_cannot_execute() {
    let f = Fixture::new().await;
    let id = f.incident().await;
    for path in [
        "/api/chat",
        "/api/ai/diagnose",
        "/api/update-status",
        &format!("/api/incidents/{id}/resolve"),
        &format!("/api/incidents/{id}/ignore"),
        &format!("/api/incidents/{id}/rediagnose"),
    ] {
        assert_eq!(
            f.call("POST", path, json!({"message":"synthetic"}), Some(3), None)
                .await
                .0,
            StatusCode::FORBIDDEN
        );
    }
    for role in [1, 2, 3] {
        assert_eq!(
            f.call(
                "POST",
                "/api/actions/execute",
                json!({"action":"check_disk","approved":true}),
                Some(role),
                Some("synthetic-key")
            )
            .await
            .0,
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(f.fake.calls.load(Ordering::SeqCst), 0);
}
#[tokio::test]
async fn incident_parallel_approval_runs_fake_only_once() {
    let f = Fixture::new().await;
    let id = f.incident().await;
    let path = format!("/api/incidents/{id}/approve");
    let (a, b) = tokio::join!(
        f.call("POST", &path, json!({"action":"check_disk"}), Some(0), None),
        f.call("POST", &path, json!({"action":"check_disk"}), Some(0), None)
    );
    assert!(a.0 == StatusCode::OK || b.0 == StatusCode::OK);
    assert_eq!(f.fake.calls.load(Ordering::SeqCst), 1);
    assert_eq!(f.app.store.read().await.incidents[0].status, "simulated");
    assert_eq!(
        f.call("POST", &path, json!({}), Some(0), None).await.0,
        StatusCode::CONFLICT
    );
}
#[tokio::test]
async fn approval_bound_to_suggestion_and_direct_idempotency() {
    let f = Fixture::new().await;
    let id = f.incident().await;
    assert_eq!(
        f.call(
            "POST",
            &format!("/api/incidents/{id}/approve"),
            json!({"action":"restart_nginx"}),
            Some(0),
            None
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let body = json!({"action":"check_disk","approved":true});
    assert_eq!(
        f.call("POST", "/api/actions/execute", body.clone(), Some(0), None)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        f.call(
            "POST",
            "/api/actions/execute",
            body.clone(),
            Some(0),
            Some("same-key")
        )
        .await
        .0,
        StatusCode::OK
    );
    let repeat = f
        .call(
            "POST",
            "/api/actions/execute",
            body,
            Some(0),
            Some("same-key"),
        )
        .await;
    assert_eq!(repeat.0, StatusCode::OK);
    assert_eq!(repeat.1["replayed"], true);
    assert_eq!(f.fake.calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        f.call(
            "POST",
            "/api/actions/execute",
            json!({"action":"check_memory","approved":true}),
            Some(0),
            Some("same-key")
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
}
#[tokio::test]
async fn store_lock_restart_recovery_and_roundtrip() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), 200).await.unwrap();
    assert!(Store::open(dir.path(), 200).await.is_err());
    store.import(vec![synthetic_incident()]).await.unwrap();
    store.transaction(|db|{db.executions.insert("fixture".into(),json!({"id":"synthetic-action","status":"executing","incidentId":"synthetic-incident"}));Ok(())}).await.unwrap();
    drop(store);
    let reopened = Store::open(dir.path(), 200).await.unwrap();
    let db = reopened.read().await;
    assert_eq!(db.incidents.len(), 1);
    assert_eq!(db.incidents[0].id, "synthetic-incident");
    assert_eq!(db.incidents[0].status, "execution_indeterminate");
    assert_eq!(db.executions["fixture"]["status"], "indeterminate");
    let exported = serde_json::to_vec(&db.incidents).unwrap();
    let other = tempfile::tempdir().unwrap();
    let imported = Store::open(other.path(), 200).await.unwrap();
    assert_eq!(
        imported
            .import(serde_json::from_slice(&exported).unwrap())
            .await
            .unwrap(),
        1
    );
    assert!(reopened.import(vec![synthetic_incident()]).await.is_err());
}
#[tokio::test]
async fn write_failure_propagated_and_memory_not_committed() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), 200).await.unwrap();
    // Deterministic failure also when running tests as root: target becomes a directory.
    std::fs::remove_file(&store.path).unwrap();
    std::fs::create_dir(&store.path).unwrap();
    assert!(store.import(vec![synthetic_incident()]).await.is_err());
    assert!(store.read().await.incidents.is_empty());
    assert!(!store.healthy());
}
#[tokio::test]
async fn concurrent_collect_coalesces_and_disabled_monitor_has_no_effects() {
    let f = Fixture::new().await;
    let (a, b) = tokio::join!(f.app.collect(), f.app.collect());
    assert_eq!(a.unwrap().collected_at, b.unwrap().collected_at);
    assert_eq!(f.app.snapshot.read().await.history.len(), 1);
    let (a, b) = tokio::join!(f.app.auto_cycle(), f.app.auto_cycle());
    assert!(a.is_ok());
    assert!(b.is_ok());
    assert_eq!(f.fake.calls.load(Ordering::SeqCst), 0);
}
#[tokio::test]
async fn cors_body_limits_and_exporter_no_collection() {
    let f = Fixture::new().await;
    let router = mcp_sre::http::router(f.app.clone());
    let request = Request::builder()
        .uri("/health")
        .header("origin", "https://untrusted.example.test")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        router.clone().oneshot(request).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let request = Request::builder()
        .method("POST")
        .uri("/api/auth/login")
        .body(Body::from(vec![b'x'; 2 * 1024 * 1024 + 1]))
        .unwrap();
    assert_eq!(
        router.clone().oneshot(request).await.unwrap().status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    f.app.snapshot.write().await.metrics.cpu = Some(0.0);
    let response = router
        .oneshot(
            Request::builder()
                .uri("/prometheus/metrics")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["content-type"],
        "text/plain; version=0.0.4; charset=utf-8"
    );
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let text = std::str::from_utf8(&body).unwrap();
    assert!(text.contains("mcp_sre_cpu_usage_percent 0\n"));
    assert!(!text.contains("mcp_sre_ram_usage_percent"));
    let snapshot = f
        .app
        .snapshot
        .try_write()
        .expect("Exporter must release its read guard before returning");
    assert!(snapshot.history.is_empty());
}
struct FailingExecutor;
#[async_trait]
impl mcp_sre::infrastructure::executor::Executor for FailingExecutor {
    async fn execute(&self, _: &mcp_sre::domain::actions::ActionSpec) -> Result<Value> {
        Err(AppError::unavailable(
            "Synthetic timeout after unknown effect.",
        ))
    }
}
#[tokio::test]
async fn unknown_effect_not_retried_and_reconciliation_audited() {
    let f = Fixture::new().await;
    f.app
        .store
        .transaction(|db| {
            db.executions.insert(
                "unknown".into(),
                json!({"id":"fixture-unknown","status":"indeterminate"}),
            );
            Ok(())
        })
        .await
        .unwrap();
    assert!(
        f.app
            .clone()
            .execute(
                "new-key".into(),
                "check_disk".into(),
                None,
                f.users[0].clone(),
                false
            )
            .await
            .is_err()
    );
    assert_eq!(f.fake.calls.load(Ordering::SeqCst), 0);
    assert!(
        f.app
            .reconcile(
                "fixture-unknown",
                "observed_completed",
                "synthetic inspection evidence",
                &f.users[0]
            )
            .await
            .is_ok()
    );
    assert_eq!(
        f.app.store.read().await.executions["unknown"]["status"],
        "observed_completed"
    );
    // Isolated second DATA_DIR, same synthetic users, fail-after-unknown-effect substitute.
    let isolated = tempfile::tempdir().unwrap();
    let mut config = (*f.app.config).clone();
    config.data_dir = isolated.path().into();
    let app = App::with_dependencies(
        Arc::new(config),
        reqwest::Client::new(),
        Arc::new(SyntheticAi),
        Arc::new(FailingExecutor),
    )
    .await
    .unwrap();
    assert!(
        app.clone()
            .execute(
                "timeout-key".into(),
                "check_disk".into(),
                None,
                f.users[0].clone(),
                false
            )
            .await
            .is_err()
    );
    assert_eq!(
        app.store.read().await.executions.values().next().unwrap()["status"],
        "indeterminate"
    );
    assert!(
        app.clone()
            .execute(
                "timeout-key".into(),
                "check_disk".into(),
                None,
                f.users[0].clone(),
                false
            )
            .await
            .is_err()
    );
}
#[tokio::test]
async fn cancellation_does_not_leave_persisted_and_memory_states_divergent() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), 200).await.unwrap();
    let caller = store.clone();
    let (began, waiting) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        caller
            .transaction(move |db| {
                db.audit.push(json!({"type":"synthetic-cancel-test"}));
                let _ = began.send(());
                Ok(())
            })
            .await
    });
    waiting.await.unwrap();
    task.abort();
    let observed = store.read().await;
    let disk: mcp_sre::infrastructure::store::Database =
        serde_json::from_slice(&std::fs::read(&store.path).unwrap()).unwrap();
    assert_eq!(observed.audit, disk.audit);
    assert_eq!(observed.audit[0]["type"], "synthetic-cancel-test");
}
#[tokio::test]
async fn injected_executor_serializes_different_concurrent_requests() {
    struct DetectOverlap {
        active: std::sync::atomic::AtomicUsize,
        maximum: std::sync::atomic::AtomicUsize,
    }
    #[async_trait]
    impl mcp_sre::infrastructure::executor::Executor for DetectOverlap {
        async fn execute(&self, _: &mcp_sre::domain::actions::ActionSpec) -> Result<Value> {
            let current = self.active.fetch_add(1, Ordering::SeqCst) + 1;
            self.maximum.fetch_max(current, Ordering::SeqCst);
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            self.active.fetch_sub(1, Ordering::SeqCst);
            Ok(json!({"simulated":true,"stdout":"synthetic","stderr":""}))
        }
    }
    let f = Fixture::new().await;
    let isolated = tempfile::tempdir().unwrap();
    let mut config = (*f.app.config).clone();
    config.data_dir = isolated.path().into();
    let fake = Arc::new(DetectOverlap {
        active: 0.into(),
        maximum: 0.into(),
    });
    let app = App::with_dependencies(
        Arc::new(config),
        reqwest::Client::new(),
        Arc::new(SyntheticAi),
        fake.clone(),
    )
    .await
    .unwrap();
    let (a, b) = tokio::join!(
        app.clone().execute(
            "serial-a".into(),
            "check_disk".into(),
            None,
            f.users[0].clone(),
            false
        ),
        app.clone().execute(
            "serial-b".into(),
            "check_memory".into(),
            None,
            f.users[0].clone(),
            false
        )
    );
    assert!(a.is_ok() || b.is_ok());
    assert!(a.is_err() || b.is_err());
    assert_eq!(fake.maximum.load(Ordering::SeqCst), 1);
}
#[test]
fn pm2_commands_use_the_selected_daemon_without_exporting_runtime_secrets() {
    let environment = std::collections::HashMap::from([
        ("PATH".into(), "/synthetic/path".into()),
        ("PM2_HOME".into(), "/synthetic/pm2".into()),
        ("LOCAL_AUTH_STORE".into(), "file".into()),
        ("SYNTHETIC_AUTH_FILE".into(), "true".into()),
        ("JWT_SECRET".into(), "synthetic-not-a-real-secret".into()),
        (
            "SUPABASE_SERVICE_ROLE_KEY".into(),
            "synthetic-not-a-real-key".into(),
        ),
    ]);
    let child = mcp_sre::infrastructure::executor::subprocess_environment(&environment);
    assert!(
        child
            .iter()
            .all(|(key, _)| key != "JWT_SECRET" && key != "SUPABASE_SERVICE_ROLE_KEY")
    );
    assert!(child.iter().any(|(key, _)| key == "PM2_HOME"));
    let restart = action("restart_backend").unwrap();
    assert_eq!(
        restart.target,
        mcp_sre::domain::deployment::PM2_BACKEND_NAME
    );
    assert_eq!(
        restart.commands[0].0,
        mcp_sre::domain::deployment::PM2_COMMAND
    );
    assert!(!restart.commands[0].1.contains(&"--update-env"));
}

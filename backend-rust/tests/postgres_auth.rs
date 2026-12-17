// Requires scripts/provision-local-postgres.sh test on the EXISTING server.
// Missing DB is a failed/blocked test, never an ignored or fabricated pass.
use mcp_sre::{
    config::Config,
    domain::models::{Permission, Role},
    infrastructure::{
        auth::{AUDIENCE, Auth, ISSUER},
        postgres_auth,
    },
};
use serde_json::json;
use std::{collections::HashMap, path::PathBuf, sync::Arc, time::Duration};
fn map(file: &str) -> HashMap<String, String> {
    dotenvy::from_path_iter(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(file))
        .expect("BLOCKED: private isolated PostgreSQL config missing")
        .map(|v| v.expect("Private test config invalid"))
        .collect()
}
#[tokio::test]
async fn postgres_login_revocation_privileges_restart_and_contract() {
    let admin = map("../.runtime/postgres/test/admin.env");
    let mut runtime = map("../.runtime/postgres/test/runtime.env");
    let owner_url = &admin["AUTH_ADMIN_DATABASE_URL"];
    assert_eq!(
        reqwest::Url::parse(owner_url).unwrap().path(),
        "/mcp_sre_v4_auth_test"
    );
    let owner = postgres_auth::pool(owner_url, 1, Duration::from_secs(3))
        .await
        .expect("BLOCKED: PostgreSQL test database unreachable");
    postgres_auth::migrate(&owner).await.unwrap();
    let temp = tempfile::tempdir().unwrap();
    runtime.insert("DATA_DIR".into(), temp.path().to_str().unwrap().into());
    let cfg = Arc::new(Config::from_map(&runtime).unwrap());
    let app_pool = postgres_auth::pool(
        cfg.database_url.as_deref().unwrap(),
        2,
        Duration::from_secs(3),
    )
    .await
    .unwrap();
    postgres_auth::check_runtime_privileges(&app_pool)
        .await
        .unwrap();
    let other_db = postgres_auth::options(cfg.database_url.as_deref().unwrap())
        .unwrap()
        .database("postgres");
    assert!(
        sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(3))
            .connect_with(other_db)
            .await
            .is_err(),
        "Runtime role must be denied access to other databases by scoped HBA"
    );
    let id = uuid::Uuid::new_v4().to_string();
    let login = format!("probe-{id}");
    let hash = bcrypt::hash("synthetic-pg-password", 12).unwrap();
    sqlx::query("INSERT INTO sre_auth.users(id,email,username,full_name,role,password_hash) VALUES($1::uuid,$2,$3,'Synthetic PG test','admin',$4)").bind(&id).bind(format!("{login}@example.test")).bind(&login).bind(hash).execute(&owner).await.unwrap();
    let auth = Auth::new(cfg.clone(), reqwest::Client::new())
        .await
        .unwrap();
    let result = auth
        .login(&login.to_ascii_uppercase(), "synthetic-pg-password")
        .await
        .unwrap();
    assert_eq!(result["success"], true);
    assert_eq!(result["user"]["id"], id);
    assert_eq!(result["user"]["role"], "admin");
    assert!(result["expiresIn"].is_number());
    let token = result["token"].as_str().unwrap();
    let administrator = auth.authenticate(token).await.unwrap();
    assert!(administrator.authorize(Permission::Execute).is_ok());
    assert!(administrator.authorize(Permission::Audit).is_ok());
    let wrong = auth.login(&login, "incorrect").await.unwrap_err();
    let absent = auth
        .login("no-such-synthetic-user", "incorrect")
        .await
        .unwrap_err();
    assert_eq!(wrong.status, absent.status);
    assert_eq!(wrong.message, absent.message);
    assert!(auth.authenticate("invalid.jwt.token").await.is_err());
    let expired = json!({"id":id,"email":"fixture@example.test","username":login,"name":"Synthetic","role":"admin","active":true,"auth_version":1,"iss":ISSUER,"aud":AUDIENCE,"iat":1,"exp":2});
    let key = jsonwebtoken::EncodingKey::from_secret(cfg.jwt_secret.as_bytes());
    let expired_token = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS256),
        &expired,
        &key,
    )
    .unwrap();
    assert!(auth.authenticate(&expired_token).await.is_err());
    let invalid_algorithm = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS384),
        &expired,
        &key,
    )
    .unwrap();
    assert!(auth.authenticate(&invalid_algorithm).await.is_err());
    // A separate backend authentication instance uses the same durable PostgreSQL users.
    let restarted = Auth::new(cfg.clone(), reqwest::Client::new())
        .await
        .unwrap();
    assert_eq!(restarted.authenticate(token).await.unwrap().id, id);
    assert!(
        sqlx::query("UPDATE sre_auth.users SET role='admin' WHERE id=$1::uuid")
            .bind(&id)
            .execute(&app_pool)
            .await
            .is_err()
    );
    assert!(sqlx::query("INSERT INTO sre_auth.users(email,username,full_name,password_hash) VALUES('x@example.test','fixture-x','X','invalid')").execute(&app_pool).await.is_err());
    // No alias can equal another user's email/login, even with different case.
    let collision=sqlx::query("INSERT INTO sre_auth.users(email,username,full_name,password_hash) SELECT email,'other-login','Other',password_hash FROM sre_auth.users WHERE id=$1::uuid").bind(&id).execute(&owner).await;
    assert!(collision.is_err());
    assert!(
        sqlx::query("UPDATE sre_auth.users SET username=upper(username) WHERE id=$1::uuid")
            .bind(&id)
            .execute(&owner)
            .await
            .is_err()
    );
    sqlx::query("UPDATE sre_auth.users SET active=false WHERE id=$1::uuid")
        .bind(&id)
        .execute(&owner)
        .await
        .unwrap();
    assert!(auth.authenticate(token).await.is_err());
    assert_eq!(
        auth.login(&login, "synthetic-pg-password")
            .await
            .unwrap_err()
            .message,
        wrong.message
    );
    sqlx::query("UPDATE sre_auth.users SET active=true,role='viewer' WHERE id=$1::uuid")
        .bind(&id)
        .execute(&owner)
        .await
        .unwrap();
    assert!(auth.authenticate(token).await.is_err());
    let viewer = auth.login(&login, "synthetic-pg-password").await.unwrap();
    let viewer_token = viewer["token"].as_str().unwrap();
    let principal = auth.authenticate(viewer_token).await.unwrap();
    assert_eq!(principal.role, Role::Viewer);
    assert!(principal.authorize(Permission::Read).is_ok());
    assert!(principal.authorize(Permission::Operate).is_err());
    assert!(principal.authorize(Permission::Execute).is_err());
    assert!(principal.authorize(Permission::Audit).is_err());
    // Even a validly signed admin claim cannot replace the DB role authority.
    let mut forged: serde_json::Value = jsonwebtoken::decode::<serde_json::Value>(
        viewer_token,
        &jsonwebtoken::DecodingKey::from_secret(cfg.jwt_secret.as_bytes()),
        &{
            let mut v = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::HS256);
            v.set_audience(&[AUDIENCE]);
            v
        },
    )
    .unwrap()
    .claims;
    forged["role"] = json!("admin");
    let forged = jsonwebtoken::encode(&jsonwebtoken::Header::default(), &forged, &key).unwrap();
    assert_eq!(auth.authenticate(&forged).await.unwrap().role, Role::Viewer);
    for role in ["sre", "devops"] {
        sqlx::query("UPDATE sre_auth.users SET role=$1 WHERE id=$2::uuid")
            .bind(role)
            .bind(&id)
            .execute(&owner)
            .await
            .unwrap();
        let session = auth.login(&login, "synthetic-pg-password").await.unwrap();
        let principal = auth
            .authenticate(session["token"].as_str().unwrap())
            .await
            .unwrap();
        assert!(principal.authorize(Permission::Operate).is_ok());
        assert!(principal.authorize(Permission::Execute).is_err());
        assert!(principal.authorize(Permission::Audit).is_err());
    }
    sqlx::query("UPDATE sre_auth.users SET role='viewer' WHERE id=$1::uuid")
        .bind(&id)
        .execute(&owner)
        .await
        .unwrap();
    let viewer = auth.login(&login, "synthetic-pg-password").await.unwrap();
    let viewer_token = viewer["token"].as_str().unwrap();
    let new_hash = bcrypt::hash("synthetic-new-password", 12).unwrap();
    sqlx::query("UPDATE sre_auth.users SET password_hash=$1 WHERE id=$2::uuid")
        .bind(new_hash)
        .bind(&id)
        .execute(&owner)
        .await
        .unwrap();
    assert!(auth.authenticate(viewer_token).await.is_err());
    assert!(auth.login(&login, "synthetic-pg-password").await.is_err());
    assert!(
        auth.login(&format!("{login}@example.test"), "synthetic-new-password")
            .await
            .is_ok()
    );
    for _ in 0..6 {
        assert!(auth.login("rate-limit-synthetic", "invalid").await.is_err());
    }
    assert_eq!(
        auth.login("rate-limit-synthetic", "invalid")
            .await
            .unwrap_err()
            .status,
        axum::http::StatusCode::TOO_MANY_REQUESTS
    );
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM sre_auth.users WHERE id=$1::uuid")
        .bind(&id)
        .fetch_one(&owner)
        .await
        .unwrap();
    postgres_auth::migrate(&owner).await.unwrap();
    assert_eq!(before, 1);
    sqlx::query("DELETE FROM sre_auth.users WHERE id=$1::uuid")
        .bind(&id)
        .execute(&owner)
        .await
        .unwrap();
    assert!(restarted.authenticate(token).await.is_err());
    app_pool.close().await;
    owner.close().await;
}

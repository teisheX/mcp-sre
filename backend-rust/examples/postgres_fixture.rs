// Only seeds the explicitly provisioned test database, never production accounts.
use mcp_sre::{
    error::{AppError, Result},
    infrastructure::postgres_auth,
};
#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("{}", e.message);
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let file = std::env::var_os("CONFIG_FILE")
        .ok_or_else(|| AppError::bad("Test admin config required."))?;
    dotenvy::from_path(file).map_err(|_| AppError::bad("Test admin config invalid."))?;
    let url = std::env::var("AUTH_ADMIN_DATABASE_URL")
        .map_err(|_| AppError::bad("Test database required."))?;
    if reqwest::Url::parse(&url)
        .map_err(|_| AppError::bad("Test URL invalid."))?
        .path()
        != "/mcp_sre_v4_auth_test"
    {
        return Err(AppError::bad("Fixture refuses non-test database."));
    }
    let pool = postgres_auth::pool(&url, 1, std::time::Duration::from_secs(7)).await?;
    postgres_auth::check_schema(&pool).await?;
    let hash = bcrypt::hash("synthetic-password-fixture", 12).map_err(|_| AppError::internal())?;
    let mut tx = pool.begin().await.map_err(|_| AppError::upstream())?;
    for (suffix, username, role) in [
        (1, "fixture-admin", "admin"),
        (2, "fixture-viewer", "viewer"),
    ] {
        let id = format!("00000000-0000-4000-8000-{suffix:012}");
        sqlx::query("INSERT INTO sre_auth.users(id,email,username,full_name,role,password_hash,active) VALUES($1::uuid,$2,$3,$3,$4,$5,true) ON CONFLICT(id) DO UPDATE SET password_hash=EXCLUDED.password_hash,role=EXCLUDED.role,active=true WHERE sre_auth.users.username=EXCLUDED.username AND sre_auth.users.email=EXCLUDED.email")
            .bind(id).bind(format!("{username}@example.test")).bind(username).bind(role).bind(&hash).execute(&mut *tx).await.map_err(|_|AppError::bad("Test identities conflict; no production user modified."))?;
    }
    tx.commit().await.map_err(|_| AppError::upstream())?;
    println!("Synthetic PostgreSQL identities prepared in exclusive test database.");
    Ok(())
}

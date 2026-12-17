use crate::error::{AppError, Result};
use sqlx::{
    PgPool, Row,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use std::{str::FromStr, time::Duration};
pub const MIGRATION: &str = include_str!("../../../database/migrations/0001_local_auth.sql");
pub fn options(url: &str) -> Result<PgConnectOptions> {
    let parsed = reqwest::Url::parse(url).map_err(|_| AppError::bad("URL PostgreSQL inválida."))?;
    if !["postgres", "postgresql"].contains(&parsed.scheme())
        || !matches!(
            parsed.host_str(),
            Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
        )
        || !(parsed.path() == "/mcp_sre_v4_auth" || parsed.path() == "/mcp_sre_v4_auth_test")
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(AppError::bad(
            "Autenticação exige PostgreSQL local explícito sem parâmetros de redirecionamento.",
        ));
    }
    PgConnectOptions::from_str(url)
        .map(|o| o.statement_cache_capacity(32))
        .map_err(|_| AppError::bad("URL PostgreSQL inválida."))
}
pub async fn pool(url: &str, limit: u32, timeout: Duration) -> Result<PgPool> {
    let opts = options(url)?;
    let pool = PgPoolOptions::new()
        .max_connections(limit)
        .min_connections(0)
        .acquire_timeout(timeout)
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("SET statement_timeout = '7000ms'")
                    .execute(&mut *conn)
                    .await?;
                sqlx::query("SET lock_timeout = '3000ms'")
                    .execute(&mut *conn)
                    .await?;
                Ok(())
            })
        })
        .connect_with(opts)
        .await
        .map_err(|_| AppError::unavailable("PostgreSQL local indisponível."))?;
    let marker: Option<String> = sqlx::query_scalar("SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname=current_database()")
        .fetch_one(&pool).await.map_err(|_|AppError::upstream())?;
    let expected = if reqwest::Url::parse(url)
        .map_err(|_| AppError::internal())?
        .path()
        == "/mcp_sre_v4_auth"
    {
        "mcp-sre-v4-auth:production"
    } else {
        "mcp-sre-v4-auth:test"
    };
    if marker.as_deref() != Some(expected) {
        return Err(AppError::bad(
            "Banco sem marca exclusiva do projeto; não será adotado automaticamente.",
        ));
    }
    Ok(pool)
}
pub async fn migrate(pool: &PgPool) -> Result<()> {
    let mut tx = pool.begin().await.map_err(|_| AppError::upstream())?;
    sqlx::query("SELECT pg_advisory_xact_lock(740043001)")
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::upstream())?;
    sqlx::raw_sql("CREATE SCHEMA IF NOT EXISTS sre_auth; REVOKE ALL ON SCHEMA sre_auth FROM PUBLIC; CREATE TABLE IF NOT EXISTS sre_auth.schema_migrations(version bigint PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()); REVOKE ALL ON sre_auth.schema_migrations FROM PUBLIC;").execute(&mut *tx).await.map_err(|_| AppError::upstream())?;
    let newest: i64 =
        sqlx::query_scalar("SELECT coalesce(max(version),0) FROM sre_auth.schema_migrations")
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| AppError::upstream())?;
    if newest > 1 {
        return Err(AppError::bad(
            "Banco usa migração mais nova; downgrade recusado.",
        ));
    }
    let checksum: String = sqlx::query_scalar("SELECT encode(sha256(convert_to($1,'UTF8')),'hex')")
        .bind(MIGRATION)
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| AppError::upstream())?;
    let existing: Option<String> =
        sqlx::query_scalar("SELECT checksum FROM sre_auth.schema_migrations WHERE version=1")
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::upstream())?;
    match existing {
        Some(old) if old != checksum => {
            return Err(AppError::bad(
                "Checksum da migração diverge; não alterar migrações aplicadas.",
            ));
        }
        Some(_) => {}
        None => {
            sqlx::raw_sql(MIGRATION)
                .execute(&mut *tx)
                .await
                .map_err(|_| {
                    AppError::bad("Migração recusada; confira banco exclusivo e permissões.")
                })?;
            sqlx::query("INSERT INTO sre_auth.schema_migrations(version,checksum) VALUES(1,$1)")
                .bind(checksum)
                .execute(&mut *tx)
                .await
                .map_err(|_| AppError::upstream())?;
        }
    }
    tx.commit().await.map_err(|_| AppError::upstream())
}
pub async fn check_schema(pool: &PgPool) -> Result<()> {
    let version: i64 = sqlx::query_scalar("SELECT max(version) FROM sre_auth.schema_migrations")
        .fetch_one(pool)
        .await
        .map_err(|_| AppError::unavailable("Migrações de autenticação não aplicadas."))?;
    if version != 1 {
        return Err(AppError::bad(
            "Versão de schema de autenticação incompatível.",
        ));
    }
    Ok(())
}
pub async fn check_runtime_privileges(pool: &PgPool) -> Result<()> {
    let row = sqlx::query("SELECT r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolbypassrls OR r.rolreplication AS elevated, has_table_privilege(current_user,'sre_auth.users','INSERT,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS writes, has_column_privilege(current_user,'sre_auth.users','role','UPDATE') OR has_column_privilege(current_user,'sre_auth.users','active','UPDATE') OR has_column_privilege(current_user,'sre_auth.users','password_hash','UPDATE') OR has_column_privilege(current_user,'sre_auth.users','auth_version','UPDATE') OR has_column_privilege(current_user,'sre_auth.users','id','UPDATE') OR has_column_privilege(current_user,'sre_auth.users','email','UPDATE') OR has_column_privilege(current_user,'sre_auth.users','username','UPDATE') OR has_schema_privilege(current_user,'sre_auth','CREATE') OR has_database_privilege(current_user,current_database(),'CREATE') OR pg_has_role(current_user,(SELECT relowner FROM pg_class WHERE oid='sre_auth.users'::regclass),'MEMBER') AS admin FROM pg_roles r WHERE r.rolname=current_user").fetch_one(pool).await.map_err(|_| AppError::upstream())?;
    if row.get::<bool, _>("elevated") || row.get::<bool, _>("writes") || row.get::<bool, _>("admin")
    {
        return Err(AppError::bad(
            "Papel PostgreSQL do backend tem privilégios administrativos; use papel runtime exclusivo.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn connection_scope_rejects_remote_other_project_and_redirect_options() {
        assert!(options("postgresql://fixture:unused@127.0.0.1/mcp_sre_v4_auth_test").is_ok());
        for url in [
            "postgresql://fixture:unused@remote.invalid/mcp_sre_v4_auth",
            "postgresql://fixture:unused@127.0.0.1/other_project",
            "postgresql://fixture:unused@127.0.0.1/mcp_sre_v4_auth?host=remote.invalid",
            "postgresql://fixture:unused@127.0.0.1/mcp_sre_v4_auth_test_other",
        ] {
            assert!(options(url).is_err());
        }
    }
}

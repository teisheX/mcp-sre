use crate::{
    config::Config,
    domain::models::Principal,
    error::{AppError, Result},
    infrastructure::postgres_auth,
};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::Row;
use std::{
    collections::BTreeMap,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Semaphore};
pub const ISSUER: &str = "mcp-sre-v4-local";
pub const AUDIENCE: &str = "mcp-sre-v4-console";
#[derive(Clone, Serialize, Deserialize)]
pub struct LocalUser {
    #[serde(flatten)]
    pub principal: Principal,
    pub password_hash: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Claims {
    #[serde(flatten)]
    pub principal: Principal,
    pub exp: u64,
    pub iat: u64,
}
#[derive(Serialize, Deserialize)]
struct VersionedClaims {
    #[serde(flatten)]
    claims: Claims,
    auth_version: i64,
    iss: String,
    aud: String,
}
#[derive(Clone)]
pub struct Auth {
    config: Arc<Config>,
    pool: Option<sqlx::PgPool>,
    permits: Arc<Semaphore>,
    attempts: Arc<Mutex<BTreeMap<String, (Instant, u32)>>>,
}
pub fn canonical_login(value: &str) -> Result<String> {
    let value = value.trim().to_ascii_lowercase();
    if !(3..=254).contains(&value.len())
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_.@+-".contains(&b))
    {
        return Err(invalid_credentials());
    }
    Ok(value)
}
fn invalid_credentials() -> AppError {
    AppError::new(
        axum::http::StatusCode::UNAUTHORIZED,
        "Credenciais inválidas.",
    )
}
impl Auth {
    pub async fn new(config: Arc<Config>, _client: reqwest::Client) -> Result<Self> {
        let pool = if config.local_store == "postgres" {
            let pool = postgres_auth::pool(
                config
                    .database_url
                    .as_deref()
                    .ok_or_else(AppError::internal)?,
                4,
                config.upstream_timeout,
            )
            .await?;
            postgres_auth::check_schema(&pool).await?;
            postgres_auth::check_runtime_privileges(&pool).await?;
            Some(pool)
        } else {
            if !config.data_dir.canonicalize()?.starts_with("/tmp") {
                return Err(AppError::bad(
                    "Fixtures file auth exigem DATA_DIR temporário /tmp.",
                ));
            }
            if read_users(&config.users_file)?.is_empty() {
                return Err(AppError::bad("Fixture de usuários vazia."));
            }
            None
        };
        Ok(Self {
            config,
            pool,
            permits: Arc::new(Semaphore::new(4)),
            attempts: Arc::new(Mutex::new(BTreeMap::new())),
        })
    }
    async fn local_user(&self, identifier: &str, by_id: bool) -> Result<(LocalUser, i64)> {
        if let Some(pool) = &self.pool {
            if by_id && uuid::Uuid::parse_str(identifier).is_err() {
                return Err(AppError::auth());
            }
            let sql = if by_id {
                "SELECT id::text,email,username,full_name,role,active,password_hash,auth_version FROM sre_auth.users WHERE id=$1::uuid"
            } else {
                "SELECT u.id::text,u.email,u.username,u.full_name,u.role,u.active,u.password_hash,u.auth_version FROM sre_auth.users u JOIN sre_auth.login_identifiers l ON l.user_id=u.id WHERE l.identifier=$1"
            };
            let row = tokio::time::timeout(
                self.config.upstream_timeout,
                sqlx::query(sql).bind(identifier).fetch_optional(pool),
            )
            .await
            .map_err(|_| AppError::upstream())?
            .map_err(|_| AppError::upstream())?
            .ok_or_else(AppError::auth)?;
            let role: String = row.try_get("role").map_err(|_| AppError::upstream())?;
            let get = |k: &str| {
                row.try_get::<String, _>(k)
                    .map_err(|_| AppError::upstream())
            };
            let user = LocalUser {
                principal: Principal {
                    id: get("id")?,
                    email: get("email")?,
                    username: get("username")?,
                    name: get("full_name")?,
                    role: serde_json::from_value(json!(role)).map_err(|_| AppError::upstream())?,
                    active: row.try_get("active").map_err(|_| AppError::upstream())?,
                },
                password_hash: get("password_hash")?,
            };
            let hash = bcrypt::HashParts::from_str(&user.password_hash)
                .map_err(|_| AppError::upstream())?;
            if !(10..=14).contains(&hash.get_cost()) {
                return Err(AppError::upstream());
            }
            Ok((
                user,
                row.try_get("auth_version")
                    .map_err(|_| AppError::upstream())?,
            ))
        } else {
            read_users(&self.config.users_file)?
                .into_iter()
                .find(|u| {
                    if by_id {
                        u.principal.id == identifier
                    } else {
                        u.principal.email.to_ascii_lowercase() == identifier
                            || u.principal.username.to_ascii_lowercase() == identifier
                    }
                })
                .map(|u| (u, 0))
                .ok_or_else(AppError::auth)
        }
    }
    pub async fn login(&self, identifier: &str, password: &str) -> Result<Value> {
        let identifier = canonical_login(identifier)?;
        if password.is_empty() || password.len() > 72 {
            return Err(invalid_credentials());
        }
        {
            let mut attempts = self.attempts.lock().await;
            attempts.retain(|_, (start, _)| start.elapsed() < Duration::from_secs(60));
            if attempts.len() >= 1024 && !attempts.contains_key(&identifier) {
                return Err(AppError::new(
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    "Tente novamente mais tarde.",
                ));
            }
            let (_, count) = attempts
                .entry(identifier.clone())
                .or_insert((Instant::now(), 0));
            if *count >= 6 {
                return Err(AppError::new(
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    "Tente novamente mais tarde.",
                ));
            }
            *count += 1;
        }
        let permit = self.permits.clone().try_acquire_owned().map_err(|_| {
            AppError::new(
                axum::http::StatusCode::TOO_MANY_REQUESTS,
                "Tente novamente mais tarde.",
            )
        })?;
        let user = self.local_user(&identifier, false).await;
        let hash = match &user {
            Ok((u, _)) => u.password_hash.clone(),
            Err(_) => "$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6Ttx6IJnn/CkdxmsKS0cmDOF5gHFO".into(),
        };
        let password = password.to_owned();
        let valid = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            bcrypt::verify(password, &hash).unwrap_or(false)
        })
        .await
        .map_err(|_| AppError::internal())?;
        let (user, version) = user.map_err(|e| {
            if e.status == axum::http::StatusCode::UNAUTHORIZED {
                invalid_credentials()
            } else {
                e
            }
        })?;
        if !valid || !user.principal.active {
            return Err(invalid_credentials());
        }
        if let Some(pool) = &self.pool {
            let changed = sqlx::query("UPDATE sre_auth.users SET last_login=now() WHERE id=$1::uuid AND auth_version=$2 AND active=true").bind(&user.principal.id).bind(version).execute(pool).await.map_err(|_|AppError::upstream())?;
            if changed.rows_affected() != 1 {
                return Err(invalid_credentials());
            }
        }
        self.attempts.lock().await.remove(&identifier);
        let now = chrono::Utc::now().timestamp() as u64;
        let token = encode(
            &Header::new(Algorithm::HS256),
            &VersionedClaims {
                claims: Claims {
                    principal: user.principal.clone(),
                    iat: now,
                    exp: now + self.config.jwt_seconds,
                },
                auth_version: version,
                iss: ISSUER.into(),
                aud: AUDIENCE.into(),
            },
            &EncodingKey::from_secret(self.config.jwt_secret.as_bytes()),
        )
        .map_err(|_| AppError::internal())?;
        Ok(
            json!({"success":true,"token":token,"user":user.principal,"expiresIn":self.config.jwt_seconds}),
        )
    }
    pub async fn ready(&self) -> bool {
        if let Some(pool) = &self.pool {
            matches!(
                tokio::time::timeout(
                    Duration::from_secs(2),
                    sqlx::query_scalar::<_, bool>(
                        "SELECT EXISTS(SELECT 1 FROM sre_auth.users WHERE active AND role='admin')"
                    )
                    .fetch_one(pool)
                )
                .await,
                Ok(Ok(true))
            )
        } else {
            true
        } // Explicit synthetic-only file fixture, never operational fallback.
    }
    pub async fn authenticate(&self, token: &str) -> Result<Principal> {
        if token.len() > 16384 {
            return Err(AppError::auth());
        }
        let mut validation = Validation::new(Algorithm::HS256);
        validation.leeway = 0;
        validation.set_audience(&[AUDIENCE]);
        validation.set_issuer(&[ISSUER]);
        validation.set_required_spec_claims(&["exp", "iat", "iss", "aud"]);
        let claims = decode::<VersionedClaims>(
            token,
            &DecodingKey::from_secret(self.config.jwt_secret.as_bytes()),
            &validation,
        )
        .map_err(|_| AppError::auth())?
        .claims;
        let now = chrono::Utc::now().timestamp() as u64;
        if claims.claims.iat > now + 30
            || claims.claims.exp <= claims.claims.iat
            || claims.claims.exp - claims.claims.iat > 86400
        {
            return Err(AppError::auth());
        }
        let (user, version) = self.local_user(&claims.claims.principal.id, true).await?;
        if !user.principal.active {
            return Err(AppError::denied());
        }
        if version != claims.auth_version {
            return Err(AppError::auth());
        }
        Ok(user.principal)
    }
}
pub fn read_users(path: &Path) -> Result<Vec<LocalUser>> {
    for_private_file(path)?;
    let bytes = std::fs::read(path)?;
    if bytes.len() > 1024 * 1024 {
        return Err(AppError::bad("Arquivo de usuários excede limite."));
    }
    let users: Vec<LocalUser> = serde_json::from_slice(&bytes)?;
    let mut ids = std::collections::HashSet::new();
    let mut identifiers = std::collections::HashSet::new();
    for u in &users {
        if u.principal.id.is_empty()
            || u.principal.username.is_empty()
            || u.principal.email.is_empty()
            || !ids.insert(&u.principal.id)
            || !identifiers.insert(u.principal.username.clone())
            || !identifiers.insert(u.principal.email.clone())
        {
            return Err(AppError::bad("Usuários locais inválidos ou duplicados."));
        }
        let parts = bcrypt::HashParts::from_str(&u.password_hash)
            .map_err(|_| AppError::bad("Hash bcrypt inválido."))?;
        if !(10..=14).contains(&parts.get_cost()) {
            return Err(AppError::bad("Custo bcrypt deve estar entre 10 e 14."));
        }
    }
    Ok(users)
}
use std::str::FromStr;

fn for_private_file(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if std::fs::metadata(path)?.permissions().mode() & 0o077 != 0 {
            return Err(AppError::bad(
                "Arquivo de usuários deve ser privado (0600).",
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_identifiers_are_ascii_trimmed_and_case_insensitive() {
        assert_eq!(
            canonical_login("  Alice.Example@EXAMPLE.TEST ").unwrap(),
            "alice.example@example.test"
        );
        assert_eq!(
            canonical_login("Admin-User").unwrap(),
            canonical_login("admin-user").unwrap()
        );
        for value in ["", "ab", "álice", "a b c", "_admin", "user;drop"] {
            assert!(canonical_login(value).is_err());
        }
    }
}

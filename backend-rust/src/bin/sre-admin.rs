use mcp_sre::{
    error::{AppError, Result},
    infrastructure::{auth::canonical_login, postgres_auth},
};
use sqlx::Row;
use std::time::Duration;

#[path = "sre_admin/input.rs"]
mod input;
use input::{field, password};
#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("{}", e.message);
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    if std::env::args().len() > 2 {
        return Err(AppError::bad(
            "Somente um subcomando; senhas nunca são argumentos.",
        ));
    }
    mcp_sre::config::load_explicit_private_config()?;
    let command = std::env::args().nth(1).unwrap_or_else(|| "help".into());
    if command == "help" {
        println!(
            "sre-admin migrate | check | inventory | bootstrap-admin | create | set-password | set-role | set-active | lookup. CONFIG_FILE explícito; operações administrativas exigem configuração separada AUTH_ADMIN_DATABASE_URL."
        );
        return Ok(());
    }
    if command == "check" {
        let config = mcp_sre::config::Config::from_env()?;
        if config.local_store != "postgres" {
            return Err(AppError::bad("Verificação operacional exige PostgreSQL."));
        }
    }
    let key = if command == "check" {
        "LOCAL_DATABASE_URL"
    } else {
        "AUTH_ADMIN_DATABASE_URL"
    };
    let url = std::env::var(key)
        .map_err(|_| AppError::bad("URL de banco exigida na configuração privada apropriada."))?;
    let pool = postgres_auth::pool(&url, 1, Duration::from_secs(7)).await?;
    if command == "migrate" {
        postgres_auth::migrate(&pool).await?;
        println!("Migração 0001 aplicada/verificada; nenhum schema legado alterado.");
        return Ok(());
    }
    postgres_auth::check_schema(&pool).await?;
    if command == "check" {
        postgres_auth::check_runtime_privileges(&pool).await?;
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM sre_auth.users WHERE active AND role='admin'")
                .fetch_one(&pool)
                .await
                .map_err(|_| AppError::upstream())?;
        if count == 0 {
            return Err(AppError::bad("Administrador ativo ainda não preparado."));
        }
        println!("Schema e papel runtime validados; administrador ativo presente. Dados omitidos.");
        return Ok(());
    }
    if command == "inventory" {
        let rows = sqlx::query(
            "SELECT role,active,count(*) AS total FROM sre_auth.users GROUP BY role,active",
        )
        .fetch_all(&pool)
        .await
        .map_err(|_| AppError::upstream())?;
        for row in rows {
            println!(
                "papel={} ativo={} quantidade={}",
                row.get::<String, _>("role"),
                row.get::<bool, _>("active"),
                row.get::<i64, _>("total")
            );
        }
        return Ok(());
    }
    if command == "lookup" {
        let login = canonical_login(&field("ADMIN_LOGIN", "Login a localizar")?)?;
        let id: Option<String> = sqlx::query_scalar(
            "SELECT user_id::text FROM sre_auth.login_identifiers WHERE identifier=$1",
        )
        .bind(login)
        .fetch_optional(&pool)
        .await
        .map_err(|_| AppError::upstream())?;
        println!(
            "{}",
            id.ok_or_else(|| AppError::bad("Identidade não localizada."))?
        );
        return Ok(());
    }
    if ![
        "bootstrap-admin",
        "create",
        "set-password",
        "set-role",
        "set-active",
    ]
    .contains(&command.as_str())
    {
        return Err(AppError::bad("Subcomando inválido."));
    }
    // Collect terminal input and hash BEFORE acquiring administrative locks.
    let creating = command == "create" || command == "bootstrap-admin";
    let email = if creating {
        canonical_login(&field("ADMIN_EMAIL", "E-mail")?)?
    } else {
        String::new()
    };
    let username = if creating {
        canonical_login(&field("ADMIN_USERNAME", "Login")?)?
    } else {
        String::new()
    };
    let name = if creating {
        field("ADMIN_FULL_NAME", "Nome")?
    } else {
        String::new()
    };
    let hash = if creating || command == "set-password" {
        password()?
    } else {
        String::new()
    };
    let requested_id = if creating {
        std::env::var("ADMIN_ID").unwrap_or_else(|_| uuid::Uuid::new_v4().to_string())
    } else {
        field("ADMIN_ID", "UUID da identidade existente")?
    };
    let id = uuid::Uuid::parse_str(&requested_id)
        .map_err(|_| AppError::bad("UUID inválido."))?
        .to_string();
    let requested_value = if command == "set-role" {
        field("ADMIN_ROLE", "Novo papel explícito")?
    } else if command == "set-active" {
        field("ADMIN_ACTIVE", "Ativo (true/false)")?
    } else {
        String::new()
    };
    let mut tx = pool.begin().await.map_err(|_| AppError::upstream())?;
    // Serialize administrative operations and protect the last active administrator.
    sqlx::query("LOCK TABLE sre_auth.users IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::upstream())?;
    if command == "create" || command == "bootstrap-admin" {
        let role = if command == "bootstrap-admin" {
            let admins: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM sre_auth.users WHERE role='admin' AND active",
            )
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| AppError::upstream())?;
            if admins != 0 {
                return Err(AppError::bad(
                    "Já existe administrador ativo; bootstrap não altera contas existentes.",
                ));
            }
            "admin".to_owned()
        } else {
            std::env::var("ADMIN_ROLE").unwrap_or_else(|_| "viewer".into())
        };
        let _: mcp_sre::domain::models::Role = serde_json::from_value(serde_json::json!(role))?;
        sqlx::query("INSERT INTO sre_auth.users(id,email,username,full_name,role,password_hash) VALUES($1::uuid,$2,$3,$4,$5,$6)").bind(&id).bind(email).bind(username).bind(name).bind(role).bind(hash).execute(&mut *tx).await.map_err(|_|AppError::bad("Criação recusada: colisão de identidade ou valores inválidos. Nenhuma conta foi sobrescrita."))?;
    } else {
        let row =
            sqlx::query("SELECT role,active FROM sre_auth.users WHERE id=$1::uuid FOR UPDATE")
                .bind(&id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|_| AppError::upstream())?
                .ok_or_else(|| AppError::bad("Identidade não localizada."))?;
        match command.as_str() {
            "set-password" => {
                sqlx::query("UPDATE sre_auth.users SET password_hash=$1 WHERE id=$2::uuid")
                    .bind(&hash)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|_| AppError::upstream())?;
            }
            "set-role" | "set-active" => {
                let value = requested_value;
                let revokes = if command == "set-role" {
                    value != "admin"
                } else {
                    value == "false"
                };
                if row.get::<String, _>("role") == "admin"
                    && row.get::<bool, _>("active")
                    && revokes
                {
                    let others:i64=sqlx::query_scalar("SELECT count(*) FROM sre_auth.users WHERE role='admin' AND active AND id<>$1::uuid").bind(&id).fetch_one(&mut *tx).await.map_err(|_|AppError::upstream())?;
                    if others == 0 {
                        return Err(AppError::bad("Não remova o último administrador ativo."));
                    }
                }
                if command == "set-role" {
                    let _: mcp_sre::domain::models::Role =
                        serde_json::from_value(serde_json::json!(value))?;
                    sqlx::query("UPDATE sre_auth.users SET role=$1 WHERE id=$2::uuid")
                        .bind(value)
                        .bind(&id)
                        .execute(&mut *tx)
                        .await
                        .map_err(|_| AppError::upstream())?;
                } else {
                    let active = value
                        .parse::<bool>()
                        .map_err(|_| AppError::bad("Use true ou false."))?;
                    sqlx::query("UPDATE sre_auth.users SET active=$1 WHERE id=$2::uuid")
                        .bind(active)
                        .bind(&id)
                        .execute(&mut *tx)
                        .await
                        .map_err(|_| AppError::upstream())?;
                }
            }
            _ => unreachable!(),
        }
    }
    tx.commit().await.map_err(|_| AppError::internal())?;
    pool.close().await;
    if creating {
        println!("Identidade criada com UUID {id}; nenhuma conta preexistente sobrescrita.");
    }
    println!("Operação confirmada; mudanças de senha/papel/active revogam tokens anteriores.");
    Ok(())
}

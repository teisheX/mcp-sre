use crate::error::{AppError, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    time::Duration,
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitoredApp {
    pub name: String,
    pub label: String,
    pub url: String,
    pub health_url: String,
    pub port: u16,
}
#[derive(Clone)]
pub struct Config {
    pub bind: SocketAddr,
    pub origins: Vec<String>,
    pub data_dir: PathBuf,
    pub auth_provider: String,
    pub local_store: String,
    pub jwt_secret: String,
    pub jwt_seconds: u64,
    pub users_file: PathBuf,
    pub database_url: Option<String>,
    pub prometheus_url: String,
    pub instance: Option<String>,
    pub metrics_provider: String,
    pub collect_commands: bool,
    pub services: Vec<String>,
    pub apps: Vec<MonitoredApp>,
    pub executor_mode: String,
    pub auto_monitor: bool,
    pub automation_level: u8,
    pub interval: Duration,
    pub collect_interval: Duration,
    pub dedup_ttl: Duration,
    pub retention: usize,
    pub history_retention: usize,
    pub upstream_timeout: Duration,
    pub ai_timeout: Duration,
    pub ai_provider: String,
    pub ai_key: String,
    pub ai_model: String,
    pub ai_url: String,
    pub process_timeout: Duration,
    pub output_limit: usize,
}
impl Config {
    pub fn from_env() -> Result<Self> {
        Self::from_map(&std::env::vars().collect())
    }
    pub fn from_map(m: &HashMap<String, String>) -> Result<Self> {
        let get = |k: &str, default: &str| m.get(k).cloned().unwrap_or_else(|| default.into());
        let boolean = |k: &str, default: bool| -> Result<bool> {
            match m.get(k).map(String::as_str) {
                None => Ok(default),
                Some("true") => Ok(true),
                Some("false") => Ok(false),
                _ => Err(AppError::bad(&format!("{k}: use true ou false."))),
            }
        };
        let number = |k: &str, default: u64, min: u64, max: u64| -> Result<u64> {
            let v = get(k, &default.to_string())
                .parse::<u64>()
                .map_err(|_| AppError::bad(&format!("{k} inválido.")))?;
            if !(min..=max).contains(&v) {
                return Err(AppError::bad(&format!("{k} fora do limite.")));
            }
            Ok(v)
        };
        let auth_provider = get("AUTH_PROVIDER", "local");
        if auth_provider != "local" {
            return Err(AppError::bad("AUTH_PROVIDER inválido."));
        }
        let local_store = get("LOCAL_AUTH_STORE", "postgres");
        if !["file", "postgres"].contains(&local_store.as_str()) {
            return Err(AppError::bad("LOCAL_AUTH_STORE inválido."));
        }
        if local_store == "file"
            && (get("SYNTHETIC_AUTH_FILE", "false") != "true"
                || get("EXECUTOR_MODE", "fake") != "fake")
        {
            return Err(AppError::bad(
                "Auth file disponível somente para fixtures sintéticas explícitas com executor fake.",
            ));
        }
        let jwt_secret = get("JWT_SECRET", "");
        if auth_provider == "local"
            && (jwt_secret.len() < 32
                || jwt_secret.contains("troque")
                || jwt_secret.contains("change-me"))
        {
            return Err(AppError::bad(
                "JWT_SECRET deve ser aleatório, com pelo menos 32 bytes, sem placeholder.",
            ));
        }
        let database_url = m
            .get("LOCAL_DATABASE_URL")
            .filter(|s| !s.is_empty())
            .cloned();
        if auth_provider == "local" && local_store == "postgres" && database_url.is_none() {
            return Err(AppError::bad(
                "LOCAL_DATABASE_URL obrigatório para PostgreSQL.",
            ));
        }
        if let Some(url) = &database_url {
            crate::infrastructure::postgres_auth::options(url)?;
        }
        let executor_mode = get("EXECUTOR_MODE", "fake");
        if !["fake", "disabled", "real"].contains(&executor_mode.as_str()) {
            return Err(AppError::bad("EXECUTOR_MODE inválido."));
        }
        let auto_monitor = boolean("AUTO_MONITOR_ENABLED", false)?;
        if (executor_mode == "real" || auto_monitor)
            && !boolean("OPERATIONAL_MODE_CONFIRMED", false)?
        {
            return Err(AppError::bad(
                "Modo operacional exige OPERATIONAL_MODE_CONFIRMED=true e procedimento de corte.",
            ));
        }
        if auto_monitor && executor_mode == "fake" {
            return Err(AppError::bad("Automação não pode usar executor simulado."));
        }
        let origins: Vec<_> = get("FRONTEND_ORIGIN", "http://127.0.0.1:4174")
            .split(',')
            .map(str::trim)
            .map(str::to_owned)
            .collect();
        for origin in &origins {
            validate_url(origin)?;
            if origin.parse::<axum::http::HeaderValue>().is_err() {
                return Err(AppError::bad("Origem CORS inválida para cabeçalho HTTP."));
            }
            let u = reqwest::Url::parse(origin).map_err(|_| AppError::bad("Origem inválida."))?;
            if origin.ends_with('/')
                || u.path() != "/"
                || u.query().is_some()
                || u.fragment().is_some()
            {
                return Err(AppError::bad(
                    "CORS exige origens sem caminho ou barra final.",
                ));
            }
        }
        let prometheus_url = get("PROMETHEUS_URL", "http://127.0.0.1:9090")
            .trim_end_matches('/')
            .to_owned();
        validate_url(&prometheus_url)?;
        if m.get("PROMETHEUS_INSTANCE")
            .is_some_and(|s| s.len() > 255 || s.chars().any(char::is_control))
        {
            return Err(AppError::bad("PROMETHEUS_INSTANCE inválido."));
        }
        let metrics_provider = get("METRICS_PROVIDER", "local");
        if !["local", "prometheus"].contains(&metrics_provider.as_str()) {
            return Err(AppError::bad("METRICS_PROVIDER inválido."));
        }
        let ai_provider = get("AI_PROVIDER", "groq");
        if !["openai", "groq"].contains(&ai_provider.as_str()) {
            return Err(AppError::bad("AI_PROVIDER inválido."));
        }
        let (key, model, endpoint) = if ai_provider == "openai" {
            (
                "OPENAI_API_KEY",
                "OPENAI_MODEL",
                "https://api.openai.com/v1/responses",
            )
        } else {
            (
                "GROQ_API_KEY",
                "GROQ_MODEL",
                "https://api.groq.com/openai/v1/chat/completions",
            )
        };
        let ai_url = get("AI_ENDPOINT", endpoint);
        validate_url(&ai_url)?;
        let ai_key = get(key, "");
        let ai_model = get(model, "");
        if !ai_key.is_empty() && ai_model.is_empty() {
            return Err(AppError::bad(
                "Configure o modelo do provedor IA selecionado.",
            ));
        }
        if auto_monitor && ai_key.is_empty() {
            return Err(AppError::bad("Auto monitor exige IA configurada."));
        }
        let apps: Vec<MonitoredApp> = serde_json::from_str(&get(
            "MONITORED_PM2_APPS",
            r#"[{"name":"3rn-ativos-api","label":"Almoxarifado","url":"http://127.0.0.1:3001","healthUrl":"http://127.0.0.1:3001/health","port":3001}]"#,
        ))?;
        if apps.len() > 20 {
            return Err(AppError::bad("Máximo de 20 aplicações."));
        }
        for app in &apps {
            validate_name(&app.name)?;
            validate_url(&app.url)?;
            validate_url(&app.health_url)?;
        }
        let services: Vec<_> = get(
            "MONITORED_SERVICES",
            "nginx,pm2-root,ssh,cron,systemd-journald",
        )
        .split(',')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
        if services.len() > 30 {
            return Err(AppError::bad("Máximo de 30 serviços."));
        }
        for name in &services {
            validate_name(name)?;
        }
        let host = get("BIND_HOST", "127.0.0.1")
            .parse::<IpAddr>()
            .map_err(|_| AppError::bad("BIND_HOST inválido."))?;
        let jwt_seconds = parse_duration(&get("JWT_EXPIRES_IN", "8h"))?.as_secs();
        if !(60..=86400).contains(&jwt_seconds) {
            return Err(AppError::bad("JWT_EXPIRES_IN entre 60s e 24h."));
        }
        Ok(Self {
            bind: SocketAddr::new(host, number("PORT", 4300, 1024, 65535)? as u16),
            origins,
            data_dir: PathBuf::from(get("DATA_DIR", "./runtime")),
            auth_provider,
            local_store,
            jwt_secret,
            jwt_seconds,
            users_file: PathBuf::from(get("LOCAL_USERS_FILE", "./runtime/users.json")),
            database_url,
            prometheus_url,
            instance: m
                .get("PROMETHEUS_INSTANCE")
                .filter(|s| !s.is_empty())
                .cloned(),
            metrics_provider,
            collect_commands: boolean("COLLECT_COMMANDS_ENABLED", false)?,
            services,
            apps,
            executor_mode,
            auto_monitor,
            automation_level: number("AUTOMATION_LEVEL", 2, 1, 3)? as u8,
            interval: Duration::from_millis(number(
                "AUTO_MONITOR_INTERVAL_MS",
                60000,
                10000,
                3600000,
            )?),
            collect_interval: Duration::from_millis(number(
                "COLLECT_INTERVAL_MS",
                10000,
                1000,
                300000,
            )?),
            dedup_ttl: Duration::from_millis(number(
                "ALERT_DEDUP_TTL_MS",
                600000,
                10000,
                86400000,
            )?),
            retention: number("INCIDENT_RETENTION", 200, 1, 10000)? as usize,
            history_retention: number("HISTORY_RETENTION", 60, 1, 10000)? as usize,
            upstream_timeout: Duration::from_millis(number(
                "UPSTREAM_TIMEOUT_MS",
                7000,
                100,
                30000,
            )?),
            ai_timeout: Duration::from_millis(number("AI_TIMEOUT_MS", 30000, 100, 120000)?),
            ai_provider,
            ai_key,
            ai_model,
            ai_url,
            process_timeout: Duration::from_millis(number(
                "PROCESS_TIMEOUT_MS",
                30000,
                100,
                30000,
            )?),
            output_limit: number("PROCESS_OUTPUT_LIMIT", 1048576, 1024, 1048576)? as usize,
        })
    }
}
pub fn validate_name(s: &str) -> Result<()> {
    if s.is_empty()
        || s.len() > 100
        || s.starts_with('-')
        || !s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._@-".contains(&b))
    {
        return Err(AppError::bad("Nome de serviço/aplicação inválido."));
    }
    Ok(())
}
pub fn validate_url(s: &str) -> Result<()> {
    let u = reqwest::Url::parse(s).map_err(|_| AppError::bad("URL inválida."))?;
    if !["http", "https"].contains(&u.scheme())
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(AppError::bad("URL HTTP(S) sem credenciais obrigatória."));
    }
    Ok(())
}
pub fn parse_duration(s: &str) -> Result<Duration> {
    let (n, factor) = if let Some(v) = s.strip_suffix('h') {
        (v, 3600)
    } else if let Some(v) = s.strip_suffix('m') {
        (v, 60)
    } else if let Some(v) = s.strip_suffix('s') {
        (v, 1)
    } else {
        (s, 1)
    };
    let n = n
        .parse::<u64>()
        .map_err(|_| AppError::bad("Duração inválida."))?;
    Ok(Duration::from_secs(
        n.checked_mul(factor)
            .ok_or_else(|| AppError::bad("Duração inválida."))?,
    ))
}

pub fn load_explicit_private_config() -> Result<()> {
    if let Some(path) = std::env::var_os("CONFIG_FILE") {
        let metadata = std::fs::symlink_metadata(&path)?;
        if !metadata.file_type().is_file() || metadata.len() > 128 * 1024 {
            return Err(AppError::bad(
                "CONFIG_FILE exige arquivo regular privado até 128 KiB.",
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if metadata.permissions().mode() & 0o077 != 0 {
                return Err(AppError::bad("CONFIG_FILE deve ser privado (0600)."));
            }
        }
        dotenvy::from_path(path).map_err(|_| AppError::bad("CONFIG_FILE inválido."))?;
    }
    Ok(())
}

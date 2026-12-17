use crate::error::{AppError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
pub fn id(prefix: &str) -> String {
    format!("{prefix}-{}", uuid::Uuid::new_v4())
}
pub fn round(n: f64, d: i32) -> f64 {
    let p = 10f64.powi(d);
    (n * p + 0.5).floor() / p
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    Sre,
    Devops,
    Viewer,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Principal {
    pub id: String,
    pub email: String,
    pub username: String,
    pub name: String,
    pub role: Role,
    #[serde(default = "yes")]
    pub active: bool,
}
fn yes() -> bool {
    true
}
#[derive(Clone, Copy)]
pub enum Permission {
    Read,
    Operate,
    Execute,
    Audit,
}
impl Principal {
    pub fn authorize(&self, p: Permission) -> Result<()> {
        if !self.active {
            return Err(AppError::denied());
        }
        match p {
            Permission::Read => Ok(()),
            Permission::Operate if self.role != Role::Viewer => Ok(()),
            Permission::Execute | Permission::Audit if self.role == Role::Admin => Ok(()),
            _ => Err(AppError::denied()),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub cpu: Option<f64>,
    pub ram: Option<f64>,
    pub disk: Option<f64>,
    pub uptime_seconds: Option<f64>,
    pub load1: Option<f64>,
    pub source: String,
    pub timestamp: String,
    pub quality: String,
    pub fallback: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prometheus_url: Option<String>,
}
impl Default for Metrics {
    fn default() -> Self {
        Self {
            cpu: None,
            ram: None,
            disk: None,
            uptime_seconds: None,
            load1: None,
            source: "unavailable".into(),
            timestamp: now(),
            quality: "unavailable".into(),
            fallback: false,
            prometheus_url: None,
        }
    }
}
impl Metrics {
    pub fn quality(&mut self) {
        self.quality = if self.cpu.is_some() && self.ram.is_some() && self.disk.is_some() {
            "available"
        } else if self.cpu.is_some() || self.ram.is_some() || self.disk.is_some() {
            "degraded"
        } else {
            "unavailable"
        }
        .into();
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub metrics: Metrics,
    pub services: Vec<Value>,
    pub alerts: Vec<Value>,
    pub history: Vec<Value>,
    pub prometheus: Value,
    pub collected_at: Option<String>,
    pub freshness_window_ms: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Incident {
    pub id: String,
    pub alert: Value,
    pub diagnosis: Value,
    #[serde(default)]
    pub ai_raw: String,
    pub automation_level: u8,
    pub status: String,
    pub created_at: String,
    #[serde(default)]
    pub auto_execution: Option<Value>,
    #[serde(default)]
    pub timeline: Vec<Value>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
impl Incident {
    pub fn event(&mut self, kind: &str, actor: &str) {
        self.timeline
            .push(json!({"type":kind,"actor":actor,"timestamp":now()}));
    }
    pub fn action(&self) -> Option<&str> {
        self.diagnosis
            .get("suggestedAction")
            .and_then(Value::as_str)
    }
    pub fn can_approve(&self, action: &str) -> Result<()> {
        if self.status != "pending_approval" || self.action() != Some(action) {
            return Err(AppError::conflict(
                "Aprovação não corresponde à ação e ao estado pendente do incidente.",
            ));
        }
        Ok(())
    }
}
pub fn build_alerts(metrics: &Metrics, services: &[Value]) -> Vec<Value> {
    let mut alerts = Vec::new();
    for (key, value, label, action) in [
        ("cpu", metrics.cpu, "CPU", "check_pm2_status"),
        ("ram", metrics.ram, "memória RAM", "check_memory"),
        ("disk", metrics.disk, "disco", "check_disk"),
    ] {
        if let Some(v) = value.filter(|v| *v >= 85.) {
            alerts.push(json!({"id":format!("{key}-threshold"),"title":format!("Uso alto de {label}"),"message":format!("{label} em {v}%"),"severity":if v>=95.{"CRITICAL"}else{"HIGH"},"source":"system","suggestedLowRiskAction":action,"createdAt":now()}));
        }
    }
    for s in services {
        let name = s["name"].as_str().unwrap_or("unknown");
        let label = s["label"].as_str().unwrap_or(name);
        if s["online"] == false {
            alerts.push(json!({"id":format!("service-{name}"),"title":format!("Serviço offline: {label}"),"message":format!("Serviço com status {}",s["status"].as_str().unwrap_or("unknown")),"severity":if ["nginx","pm2-root","ssh","3rn-ativos-api"].contains(&name){"HIGH"}else{"MEDIUM"},"source":s["type"],"serviceName":name,"suggestedLowRiskAction":if name=="3rn-ativos-api"{"check_almoxarifado_status"}else{"check_pm2_status"},"createdAt":now()}));
        }
        if s["http"]["statusCode"] == 404 {
            alerts.push(json!({"id":format!("http-404-{name}"),"title":format!("Health check inadequado: {label}"),"message":"HTTP 404 na URL base não comprova indisponibilidade.","severity":"WARNING","source":"pm2-app","serviceName":name,"suggestedLowRiskAction":"check_almoxarifado_health","createdAt":now()}));
        }
        if s["health"]["statusCode"].as_u64().is_some_and(|v| v >= 500) {
            alerts.push(json!({"id":format!("health-5xx-{name}"),"title":format!("Health check com erro: {label}"),"message":"Rota health retornou erro 5xx.","severity":"HIGH","source":"pm2-app","serviceName":name,"suggestedLowRiskAction":"check_almoxarifado_logs","createdAt":now()}));
        }
    }
    alerts
}

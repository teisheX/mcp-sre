use crate::{
    config::Config,
    domain::models::{Metrics, now, round},
    error::{AppError, Result},
    infrastructure::http_client::bounded_json,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::sync::Semaphore;
#[derive(Clone)]
pub struct Prometheus {
    client: reqwest::Client,
    base: String,
    instance: Option<String>,
    limit: Arc<Semaphore>,
    wait: std::time::Duration,
}
impl Prometheus {
    pub fn new(config: &Config, client: reqwest::Client) -> Self {
        Self {
            client,
            base: config.prometheus_url.clone(),
            instance: config.instance.clone(),
            limit: Arc::new(Semaphore::new(6)),
            wait: config.upstream_timeout,
        }
    }
    async fn get(&self, path: &str, params: &[(&str, String)]) -> Result<Value> {
        let _permit = tokio::time::timeout(self.wait, self.limit.acquire())
            .await
            .map_err(|_| {
                AppError::new(
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    "Limite de consultas Prometheus.",
                )
            })?
            .map_err(|_| AppError::internal())?;
        let response = self
            .client
            .get(format!("{}{path}", self.base))
            .query(params)
            .send()
            .await
            .map_err(|_| AppError::upstream())?;
        let data = bounded_json(response, 2 * 1024 * 1024).await?;
        if data["status"] != "success" {
            return Err(AppError::upstream());
        }
        data.get("data").cloned().ok_or_else(AppError::upstream)
    }
    pub async fn query(&self, query: &str) -> Result<Value> {
        if query.trim().is_empty() || query.len() > 4096 {
            return Err(AppError::bad("Informe uma query PromQL de até 4096 bytes."));
        }
        self.get(
            "/api/v1/query",
            &[("query", query.into()), ("timeout", "5s".into())],
        )
        .await
    }
    pub async fn range(&self, query: &str, start: i64, end: i64, step: u64) -> Result<Value> {
        if query.is_empty()
            || query.len() > 4096
            || step < 5
            || end <= start
            || (end - start) > 21600
            || (end - start) as u64 / step > 4320
        {
            return Err(AppError::bad("Range PromQL fora dos limites."));
        }
        self.get(
            "/api/v1/query_range",
            &[
                ("query", query.into()),
                ("start", start.to_string()),
                ("end", end.to_string()),
                ("step", step.to_string()),
                ("timeout", "5s".into()),
            ],
        )
        .await
    }
    pub fn queries(&self) -> [(&'static str, String); 5] {
        let extra = self
            .instance
            .as_ref()
            .map(|s| {
                format!(
                    ",instance=\"{}\"",
                    s.replace('\\', "\\\\").replace('"', "\\\"")
                )
            })
            .unwrap_or_default();
        let metric = |name: &str| {
            if extra.is_empty() {
                name.to_owned()
            } else {
                format!("{name}{{{}}}", &extra[1..])
            }
        };
        [
            (
                "cpu",
                format!(
                    "100 - (avg(rate(node_cpu_seconds_total{{mode=\"idle\"{extra}}}[2m])) * 100)"
                ),
            ),
            (
                "ram",
                format!(
                    "100 * (1 - ({} / {}))",
                    metric("node_memory_MemAvailable_bytes"),
                    metric("node_memory_MemTotal_bytes")
                ),
            ),
            (
                "disk",
                format!(
                    "100 * (1 - (node_filesystem_avail_bytes{{mountpoint=\"/\"{extra}}} / node_filesystem_size_bytes{{mountpoint=\"/\"{extra}}}))"
                ),
            ),
            (
                "uptimeSeconds",
                format!(
                    "{} - {}",
                    metric("node_time_seconds"),
                    metric("node_boot_time_seconds")
                ),
            ),
            ("load1", metric("node_load1")),
        ]
    }
    pub async fn metrics(&self) -> Result<Metrics> {
        let mut result = Metrics {
            source: "prometheus".into(),
            timestamp: now(),
            prometheus_url: Some(self.base.clone()),
            ..Metrics::default()
        };
        let queries = self.queries();
        let values = tokio::join!(
            self.query(&queries[0].1),
            self.query(&queries[1].1),
            self.query(&queries[2].1),
            self.query(&queries[3].1),
            self.query(&queries[4].1)
        );
        let results = [values.0, values.1, values.2, values.3, values.4];
        if results.iter().filter_map(|v| v.as_ref().ok()).any(|v| {
            v["result"]
                .as_array()
                .is_some_and(|series| series.len() > 1)
        }) {
            return Err(AppError::bad(
                "Mais de uma série por métrica; configure instância e revise labels.",
            ));
        }
        if results.iter().all(std::result::Result::is_err) {
            return Err(AppError::upstream());
        }
        for ((key, _), value) in queries.into_iter().zip(results) {
            let v = value.ok().as_ref().and_then(scalar);
            match key {
                "cpu" => result.cpu = v.map(|v| round(v, 1)),
                "ram" => result.ram = v.map(|v| round(v, 1)),
                "disk" => result.disk = v.map(|v| round(v, 1)),
                "uptimeSeconds" => result.uptime_seconds = v.map(f64::round),
                _ => result.load1 = v.map(|v| round(v, 2)),
            }
        }
        result.quality();
        Ok(result)
    }
    pub async fn resource(&self, name: &str) -> Result<Value> {
        let data = self.get(&format!("/api/v1/{name}"), &[]).await?;
        let array = match name {
            "targets" => data["activeTargets"].as_array(),
            "rules" => data["groups"].as_array(),
            "alerts" => data["alerts"].as_array(),
            _ => return Err(AppError::bad("Recurso inválido.")),
        }
        .ok_or_else(AppError::upstream)?;
        Ok(Value::Array(array.iter().map(|v|match name {
            "targets"=>json!({"job":v["labels"]["job"],"instance":v["labels"]["instance"],"health":v["health"],"scrapeUrl":v["scrapeUrl"],"lastScrape":v["lastScrape"],"lastError":v["lastError"].as_str().unwrap_or("")}),
            "alerts"=>json!({"state":v["state"],"name":v["labels"]["alertname"],"severity":v["labels"]["severity"],"service":v["labels"]["service"],"summary":v["annotations"]["summary"],"description":v["annotations"]["description"],"activeAt":v["activeAt"],"labels":v["labels"],"annotations":v["annotations"]}),
            _=>json!({"name":v["name"],"file":v["file"],"rules":v["rules"].as_array().unwrap_or(&Vec::new()).iter().map(|r|json!({"name":r.get("name").or_else(||r.get("alert")),"type":r["type"],"state":r["state"].as_str().unwrap_or("unknown"),"query":r["query"],"duration":r["duration"],"labels":r["labels"],"annotations":r["annotations"]})).collect::<Vec<_>>()})
        }).collect()))
    }
    pub async fn snapshot(&self) -> Value {
        let (metrics, targets, rules, alerts) = tokio::join!(
            self.metrics(),
            self.resource("targets"),
            self.resource("rules"),
            self.resource("alerts")
        );
        let mut errors = Vec::new();
        let mut resource = |name: &str, r: Result<Value>| match r {
            Ok(v) => v,
            Err(_) => {
                errors.push(name.to_owned());
                Value::Null
            }
        };
        let metrics = resource(
            "metrics",
            metrics.and_then(|v| serde_json::to_value(v).map_err(|_| AppError::internal())),
        );
        let targets = resource("targets", targets);
        let rules = resource("rules", rules);
        let alerts = resource("alerts", alerts);
        json!({"url":self.base,"metrics":metrics,"targets":targets,"rules":rules,"alerts":alerts,"updatedAt":now(),"errors":errors,"quality":if errors.is_empty(){"available"}else{"degraded"}})
    }
    pub async fn history(&self, minutes: u64, step: u64) -> Result<Value> {
        if !(1..=360).contains(&minutes)
            || !(5..=3600).contains(&step)
            || minutes * 60 / step > 4320
        {
            return Err(AppError::bad(
                "Use minutes 1..360 e step 5s..1h, até 4320 pontos.",
            ));
        }
        let end = chrono::Utc::now().timestamp();
        let start = end - minutes as i64 * 60;
        let mut series = serde_json::Map::new();
        for (name, query) in self.queries() {
            if name == "uptimeSeconds" {
                continue;
            }
            let data = self.range(&query, start, end, step).await?;
            let results = data["result"].as_array().ok_or_else(AppError::upstream)?;
            if results.len() > 1 {
                return Err(AppError::bad(
                    "Selecione PROMETHEUS_INSTANCE; múltiplas séries encontradas.",
                ));
            }
            let points=results.first().and_then(|r|r["values"].as_array()).map(|v|v.iter().filter_map(|p|{let t=p[0].as_f64()?;let n=p[1].as_str()?.parse::<f64>().ok()?;if !n.is_finite(){return None;}Some(json!({"timestamp":chrono::DateTime::from_timestamp(t as i64,0)?.to_rfc3339(),"value":round(n,if name=="load1"{2}else{1})}))}).collect::<Vec<_>>()).unwrap_or_default();
            series.insert(name.into(), json!(points));
        }
        Ok(
            json!({"success":true,"provider":"prometheus","range":{"minutes":minutes,"step":format!("{step}s"),"start":chrono::DateTime::from_timestamp(start,0),"end":chrono::DateTime::from_timestamp(end,0)},"series":series}),
        )
    }
}
pub fn scalar(data: &Value) -> Option<f64> {
    let results = data["result"].as_array()?;
    if results.len() != 1 {
        return None;
    }
    let n = results[0]["value"][1].as_str()?.parse::<f64>().ok()?;
    n.is_finite().then_some(n)
}

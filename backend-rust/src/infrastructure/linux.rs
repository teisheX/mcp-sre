use crate::{
    config::Config,
    domain::models::{Metrics, now, round},
    infrastructure::executor::ProcessCollector,
};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
#[derive(Clone)]
pub struct Linux {
    config: Arc<Config>,
    process: ProcessCollector,
    client: reqwest::Client,
}
impl Linux {
    pub fn new(config: Arc<Config>, client: reqwest::Client) -> Self {
        Self {
            process: ProcessCollector {
                enabled: config.collect_commands,
                timeout: Duration::from_secs(5),
                limit: 1024 * 1024,
                permits: Arc::new(tokio::sync::Semaphore::new(4)),
            },
            config,
            client,
        }
    }
    pub async fn metrics(&self) -> Metrics {
        let mut m = Metrics {
            source: "local".into(),
            ..Default::default()
        };
        let start = tokio::fs::read_to_string("/proc/stat")
            .await
            .ok()
            .and_then(|s| cpu_stat(&s));
        tokio::time::sleep(Duration::from_millis(250)).await;
        let end = tokio::fs::read_to_string("/proc/stat")
            .await
            .ok()
            .and_then(|s| cpu_stat(&s));
        if let (Some((idle1, total1)), Some((idle2, total2))) = (start, end) {
            if total2 > total1 && idle2 >= idle1 {
                m.cpu = Some(round(
                    (100. * (1. - (idle2 - idle1) as f64 / (total2 - total1) as f64))
                        .clamp(0., 100.),
                    1,
                ));
            }
        }
        if let Ok(s) = tokio::fs::read_to_string("/proc/meminfo").await {
            m.ram = ram(&s);
        }
        if let Ok(s) = tokio::fs::read_to_string("/proc/uptime").await {
            m.uptime_seconds = s
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .map(f64::round);
        }
        if let Ok(s) = tokio::fs::read_to_string("/proc/loadavg").await {
            m.load1 = s
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .map(|v| round(v, 2));
        }
        if let Ok(output) = self.process.run("df", &["-P", "/"]).await {
            m.disk = output["stdout"]
                .as_str()
                .and_then(|s| s.lines().nth(1))
                .and_then(|s| s.split_whitespace().nth(4))
                .and_then(|s| s.trim_end_matches('%').parse::<f64>().ok())
                .filter(|v| v.is_finite());
        }
        m.timestamp = now();
        m.quality();
        m
    }
    async fn probe(&self, url: &str) -> Value {
        let start = std::time::Instant::now();
        match self
            .client
            .get(url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
        {
            Ok(r) => {
                json!({"reachable":r.status().as_u16()<500,"statusCode":r.status().as_u16(),"responseTimeMs":start.elapsed().as_millis()})
            }
            Err(_) => {
                json!({"reachable":false,"statusCode":null,"responseTimeMs":null,"error":"Endpoint indisponível ou timeout."})
            }
        }
    }
    pub async fn services(&self) -> Vec<Value> {
        let mut results = Vec::new();
        for name in &self.config.services {
            let output = self.process.run("systemctl", &["is-active", name]).await;
            let (status, online) = match output {
                Ok(v) => {
                    let s = v["stdout"].as_str().unwrap_or("unknown").trim().to_owned();
                    let b = match s.as_str() {
                        "active" => Some(true),
                        "inactive" | "failed" => Some(false),
                        _ => None,
                    };
                    (s, b)
                }
                Err(_) => ("unavailable".into(), None),
            };
            results.push(json!({"name":name,"label":name,"type":"systemd","status":status,"online":online,"updatedAt":now()}));
        }
        // PM2 CLI may start its daemon. It is never invoked when collection is disabled.
        let processes = match self
            .process
            .run(crate::domain::deployment::PM2_COMMAND, &["jlist"])
            .await
        {
            Ok(v) => serde_json::from_str::<Value>(v["stdout"].as_str().unwrap_or_default()).ok(),
            Err(_) => None,
        };
        for app in &self.config.apps {
            if !self.config.collect_commands
                || processes.as_ref().and_then(Value::as_array).is_none()
            {
                results.push(json!({"name":app.name,"label":app.label,"type":"pm2-app","status":"unavailable","online":null,"updatedAt":now()}));
                continue;
            }
            let (http, health) = tokio::join!(self.probe(&app.url), self.probe(&app.health_url));
            let process = processes
                .as_ref()
                .and_then(Value::as_array)
                .and_then(|p| p.iter().find(|p| p["name"] == app.name));
            let pm2_online = process.is_some_and(|p| p["pm2_env"]["status"] == "online");
            let online = pm2_online && http["reachable"] == true;
            results.push(json!({"name":app.name,"label":app.label,"type":"pm2-app","status":if online{"online"}else if process.is_none(){"not_found"}else{process.and_then(|p|p["pm2_env"]["status"].as_str()).unwrap_or("unknown")},"online":online,"pm2Online":pm2_online,"httpOnline":http["reachable"],"healthOnline":health["reachable"],"cpu":process.map(|p|p["monit"]["cpu"].clone()),"memory":process.map(|p|p["monit"]["memory"].clone()),"memoryMb":process.and_then(|p|p["monit"]["memory"].as_f64()).map(|v|round(v/1048576.,1)),"url":app.url,"healthUrl":app.health_url,"port":app.port,"http":http,"health":health,"updatedAt":now()}));
        }
        results
    }
}
pub fn cpu_stat(s: &str) -> Option<(u64, u64)> {
    let p = s
        .lines()
        .next()?
        .split_whitespace()
        .skip(1)
        .take(8)
        .map(str::parse::<u64>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .ok()?;
    if p.len() < 4 {
        return None;
    }
    Some((p[3] + p.get(4).copied().unwrap_or(0), p.iter().sum()))
}
pub fn ram(s: &str) -> Option<f64> {
    let value = |name: &str| {
        s.lines()
            .find(|l| l.starts_with(name))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|v| v.parse::<f64>().ok())
    };
    let total = value("MemTotal:")?;
    let available = value("MemAvailable:")?;
    if total <= 0. || available > total {
        return None;
    }
    Some(round(100. * (1. - available / total), 1))
}

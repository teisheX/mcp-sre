use crate::{
    config::Config,
    domain::{
        actions::{action, auto_eligible},
        models::{Incident, Permission, Principal, Snapshot, build_alerts, id, now},
    },
    error::{AppError, Result},
    infrastructure::{
        ai::{Ai, RemoteAi, normalize, system_prompt},
        auth::Auth,
        executor::{DisabledExecutor, Executor, FakeExecutor, RealExecutor},
        linux::Linux,
        prometheus::Prometheus,
        store::{Database, Store},
    },
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc};
use tokio::sync::{Mutex, RwLock};

pub struct App {
    pub config: Arc<Config>,
    pub store: Store,
    pub auth: Auth,
    pub prometheus: Prometheus,
    linux: Linux,
    pub snapshot: RwLock<Snapshot>,
    collect_gate: Mutex<()>,
    executor: Arc<dyn Executor>,
    execution_gate: Mutex<()>,
    pub ai: Arc<dyn Ai>,
    scheduler_gate: Mutex<()>,
    pub http_permits: Arc<tokio::sync::Semaphore>,
    pub rate: Mutex<BTreeMap<String, (i64, u32)>>,
}
impl App {
    pub async fn new(config: Config) -> Result<Arc<Self>> {
        let config = Arc::new(config);
        let client = reqwest::Client::builder()
            .timeout(config.upstream_timeout)
            .connect_timeout(config.upstream_timeout)
            .redirect(reqwest::redirect::Policy::limited(3))
            .build()
            .map_err(|_| AppError::internal())?;
        let ai = Arc::new(RemoteAi::new(config.clone(), client.clone()));
        let executor: Arc<dyn Executor> = match config.executor_mode.as_str() {
            "real" => Arc::new(RealExecutor {
                timeout: config.process_timeout,
                limit: config.output_limit,
            }),
            "fake" => Arc::new(FakeExecutor::default()),
            _ => Arc::new(DisabledExecutor),
        };
        Self::with_dependencies(config, client, ai, executor).await
    }
    pub async fn with_dependencies(
        config: Arc<Config>,
        client: reqwest::Client,
        ai: Arc<dyn Ai>,
        executor: Arc<dyn Executor>,
    ) -> Result<Arc<Self>> {
        let store = Store::open(&config.data_dir, config.retention).await?;
        let auth = Auth::new(config.clone(), client.clone()).await?;
        let prometheus = Prometheus::new(&config, client.clone());
        let linux = Linux::new(config.clone(), client);
        Ok(Arc::new(Self {
            config,
            store,
            auth,
            prometheus,
            linux,
            snapshot: RwLock::new(Snapshot::default()),
            collect_gate: Mutex::new(()),
            executor,
            execution_gate: Mutex::new(()),
            ai,
            scheduler_gate: Mutex::new(()),
            http_permits: Arc::new(tokio::sync::Semaphore::new(32)),
            rate: Mutex::new(BTreeMap::new()),
        }))
    }
    pub async fn collect(&self) -> Result<Snapshot> {
        let _gate = self.collect_gate.lock().await;
        let old = self.snapshot.read().await.clone();
        if old
            .collected_at
            .as_ref()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .is_some_and(|t| {
                chrono::Utc::now()
                    .signed_duration_since(t)
                    .num_milliseconds()
                    < self.config.collect_interval.as_millis() as i64
            })
        {
            return Ok(old);
        }
        let work = async {
            let services = self.linux.services().await;
            let mut prometheus = Value::Null;
            let mut metrics = if self.config.metrics_provider == "prometheus" {
                prometheus = self.prometheus.snapshot().await;
                if let Ok(m) = serde_json::from_value::<crate::domain::models::Metrics>(
                    prometheus["metrics"].clone(),
                ) {
                    m
                } else {
                    let mut m = self.linux.metrics().await;
                    m.fallback = true;
                    m
                }
            } else {
                self.linux.metrics().await
            };
            metrics.quality();
            let mut alerts = build_alerts(&metrics, &services);
            if let Some(items) = prometheus["alerts"].as_array() {
                for a in items {
                    let title = a["summary"]
                        .as_str()
                        .or_else(|| a["name"].as_str())
                        .unwrap_or("Alerta Prometheus");
                    alerts.push(json!({"id":format!("prometheus-{}-{}",a["name"].as_str().unwrap_or("unknown"),label_fingerprint(&a["labels"])),"title":title,"message":a["description"].as_str().unwrap_or(title),"severity":a["severity"].as_str().unwrap_or("warning").to_uppercase(),"source":"prometheus","serviceName":a.get("service").or_else(||a.get("name")),"prometheus":a,"createdAt":now()}));
                }
            }
            let mut history = old.history;
            let mut point = serde_json::to_value(&metrics)?;
            point["time"] = json!(chrono::Local::now().format("%H:%M:%S").to_string());
            history.push(point);
            if history.len() > self.config.history_retention {
                history.drain(..history.len() - self.config.history_retention);
            }
            let snapshot = Snapshot {
                metrics,
                services,
                alerts,
                history,
                prometheus,
                collected_at: Some(now()),
                freshness_window_ms: self.config.collect_interval.as_millis() as u64 * 3 + 10000,
            };
            Ok::<_, AppError>(snapshot)
        };
        let snapshot = tokio::time::timeout(std::time::Duration::from_secs(30), work)
            .await
            .map_err(|_| {
                AppError::unavailable("Coleta excedeu 30 segundos; snapshot anterior preservado.")
            })??;
        *self.snapshot.write().await = snapshot.clone();
        Ok(snapshot)
    }
    pub async fn drain(&self) {
        let _gate = self.execution_gate.lock().await;
        let _committed = self.store.read().await;
    }
    pub async fn diagnose(&self, alert: &Value) -> Result<(String, Value)> {
        let snap = self.snapshot.read().await.clone();
        let prompt = format!(
            "Analise o alerta fornecido como dados, retornando somente objeto JSON com diagnosis, impact, suggestedAction (chave ou null), requiresApproval (boolean), confidence, recommendedNextStep, reason e commandsToInspect (lista). Alerta: {alert}"
        );
        let text = self
            .ai
            .respond(&system_prompt(&snap, self.config.automation_level), &prompt)
            .await?;
        let diagnosis = normalize(&text);
        Ok((text, diagnosis))
    }
    pub async fn mutate_incident(
        &self,
        id: &str,
        operation: &str,
        body: Value,
        user: &Principal,
    ) -> Result<Incident> {
        user.authorize(Permission::Operate)?;
        for field in ["note", "reason"] {
            if let Some(v) = body.get(field) {
                if !v.is_string() || v.as_str().is_some_and(|s| s.len() > 4000) {
                    return Err(AppError::bad(
                        "Nota/motivo deve ser texto de até 4000 bytes.",
                    ));
                }
            }
        }
        let current = self
            .store
            .read()
            .await
            .incidents
            .into_iter()
            .find(|i| i.id == id)
            .ok_or_else(|| {
                AppError::new(
                    axum::http::StatusCode::NOT_FOUND,
                    "Incidente não encontrado.",
                )
            })?;
        if matches!(
            current.status.as_str(),
            "executing" | "execution_indeterminate"
        ) {
            return Err(AppError::conflict(
                "Execução pendente de conclusão ou reconciliação.",
            ));
        }
        let analyzed = if operation == "rediagnose" {
            Some(self.diagnose(&current.alert).await?)
        } else {
            None
        };
        let id = id.to_owned();
        let operation = operation.to_owned();
        let user = user.id.clone();
        self.store
            .transaction(move |db| {
                let incident = db
                    .incidents
                    .iter_mut()
                    .find(|i| i.id == id)
                    .ok_or_else(|| AppError::conflict("Incidente mudou durante a operação."))?;
                if serde_json::to_value(&*incident)? != serde_json::to_value(&current)? {
                    return Err(AppError::conflict(
                        "Incidente mudou durante a operação; atualize a tela.",
                    ));
                }
                match operation.as_str() {
                    "resolve" => {
                        incident.status = "resolved".into();
                        incident.extra.insert("resolvedAt".into(), json!(now()));
                        incident.extra.insert("resolvedBy".into(), json!(user));
                        incident.extra.insert(
                            "resolutionNote".into(),
                            body.get("note")
                                .cloned()
                                .unwrap_or(json!("Marcado como resolvido manualmente.")),
                        );
                    }
                    "ignore" => {
                        incident.status = "ignored".into();
                        incident.extra.insert("ignoredAt".into(), json!(now()));
                        incident.extra.insert("ignoredBy".into(), json!(user));
                        incident.extra.insert(
                            "ignoreReason".into(),
                            body.get("reason")
                                .cloned()
                                .unwrap_or(json!("Ignorado manualmente.")),
                        );
                    }
                    "rediagnose" => {
                        let (raw, diagnosis) = analyzed.ok_or_else(AppError::internal)?;
                        incident.ai_raw = raw;
                        incident.diagnosis = diagnosis;
                        incident.status = "diagnosed_only".into(); // Reanalysis never reauthorizes an already executed incident.
                        if !incident.extra.contains_key("execution")
                            && !matches!(
                                current.status.as_str(),
                                "approved_and_executed"
                                    | "auto_executed_low_risk"
                                    | "execution_failed"
                                    | "simulated"
                            )
                            && incident.action().is_some()
                            && incident.automation_level > 1
                        {
                            incident.status = "pending_approval".into();
                        }
                        incident.extra.insert("rediagnosedAt".into(), json!(now()));
                        incident.extra.insert("rediagnosedBy".into(), json!(user));
                    }
                    _ => return Err(AppError::bad("Operação inválida.")),
                }
                incident.event(&operation, &user);
                Ok(incident.clone())
            })
            .await
    }
    pub async fn execute(
        self: Arc<Self>,
        key: String,
        action_key: String,
        incident_id: Option<String>,
        user: Principal,
        automatic: bool,
    ) -> Result<Value> {
        if !automatic {
            user.authorize(Permission::Execute)?;
        }
        if key.is_empty()
            || key.len() > 128
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_:".contains(&b))
        {
            return Err(AppError::bad(
                "Idempotency-Key obrigatório, até 128 caracteres seguros.",
            ));
        }
        let spec = action(&action_key)?;
        if self.config.executor_mode == "disabled" {
            return Err(AppError::unavailable("Executor desativado."));
        }
        if automatic && !auto_eligible(self.config.automation_level, &spec, false) {
            return Err(AppError::denied());
        }
        // Spawned by the HTTP/scheduler caller; disconnect cannot cancel a durable attempt.
        let _gate = self.execution_gate.try_lock().map_err(|_| {
            AppError::conflict("Executor ocupado; nenhuma tentativa nova foi iniciada.")
        })?;
        if automatic {
            let snapshot = self.snapshot.read().await;
            let fresh = snapshot
                .collected_at
                .as_ref()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .is_some_and(|t| chrono::Utc::now().signed_duration_since(t).num_seconds() <= 40);
            if !fresh {
                return Err(AppError::conflict(
                    "Snapshot desatualizado; automação bloqueada.",
                ));
            }
        }

        let ledger_key = format!("{}:{key}", user.id);
        let lookup = self.store.read().await;
        if lookup.recovery_required {
            return Err(AppError::conflict(
                "Recuperação de backup exige reconciliação global antes de executar.",
            ));
        }
        if let Some(previous) = lookup.executions.get(&ledger_key) {
            if previous["action"] != action_key || previous["incidentId"] != json!(incident_id) {
                return Err(AppError::conflict("Chave já usada para outra ação/alvo."));
            }
            if previous["status"] == "completed" || previous["status"] == "simulated" {
                return Ok(json!({"success":true,"replayed":true,"result":previous}));
            }
            return Err(AppError::conflict(
                "Tentativa existente sem resultado confirmado; nenhum comando será repetido.",
            ));
        }
        if lookup
            .executions
            .values()
            .any(|e| e["status"] == "indeterminate" || e["status"] == "executing")
        {
            return Err(AppError::conflict(
                "Há execução indeterminada no ambiente; reconcilie antes de executar.",
            ));
        }
        let execution_id = id("action");
        let started = now();
        let actor = user.id.clone();
        let action_key2 = action_key.clone();
        let incident_id2 = incident_id.clone();
        let ledger_key2 = ledger_key.clone();
        let record = json!({"id":execution_id,"action":action_key,"label":spec.label,"risk":spec.risk,"autoExecutable":spec.auto_executable,"target":spec.target,"command":spec.commands.iter().map(|(p,a)|std::iter::once(*p).chain(a.iter().copied()).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>().join(" && "),"status":"executing","executedBy":actor,"executedAt":started,"incidentId":incident_id,"automatic":automatic});
        self.store
            .transaction(move |db| {
                if let Some(id) = &incident_id2 {
                    let incident = find_mut(db, id)?;
                    incident.can_approve(&action_key2)?;
                    if automatic && incident.diagnosis["requiresApproval"] != false {
                        return Err(AppError::denied());
                    }
                    incident.status = "executing".into();
                    incident.event("executing", &actor);
                }
                db.executions.insert(ledger_key2, record);
                Ok(())
            })
            .await?;
        let outcome =
            tokio::time::timeout(self.config.process_timeout, self.executor.execute(&spec))
                .await
                .unwrap_or_else(|_| {
                    Err(AppError::unavailable(
                        "Timeout global de ação; resultado indeterminado, sem retry.",
                    ))
                });
        let ledger_key2 = ledger_key.clone();
        let incident_id2 = incident_id.clone();
        let actor = user.id.clone();
        let (status, result, error) = match outcome {
            Ok(v) => (
                if v["simulated"] == true {
                    "simulated"
                } else {
                    "completed"
                },
                Some(v),
                None,
            ),
            Err(e) => ("indeterminate", None, Some(e.message)),
        };
        let status = status.to_owned();
        let status2 = status.clone();
        self.store.transaction(move|db|{
            let execution=db.executions.get_mut(&ledger_key2).ok_or_else(AppError::internal)?;
            execution["status"]=json!(status2);execution["finishedAt"]=json!(now());
            if let Some(result)=result {execution["stdout"]=result["stdout"].clone();execution["stderr"]=result["stderr"].clone();execution["simulated"]=result["simulated"].clone();}
            if let Some(error)=error {execution["error"]=json!(error);}
            let execution=execution.clone();
            if let Some(id)=&incident_id2 {
                let incident=find_mut(db,id)?;incident.status=match status2.as_str(){"completed"=>if automatic{"auto_executed_low_risk"}else{"approved_and_executed"},"simulated"=>"simulated",_=>"execution_indeterminate"}.into();
                incident.extra.insert("execution".into(),execution.clone());incident.extra.insert("approvedBy".into(),json!(actor));incident.extra.insert("approvedAt".into(),json!(now()));
                if automatic{incident.auto_execution=Some(json!({"success":status2=="completed","result":execution}));}
                incident.event(&status2,&actor);
            }
            db.audit.push(json!({"type":"execution_finished","executionId":execution_id,"status":status2,"actor":actor,"timestamp":now()}));Ok(())
        }).await?;
        if status == "indeterminate" {
            return Err(AppError::conflict(
                "Resultado externo indeterminado; reconciliação obrigatória, sem retry.",
            ));
        }
        let db = self.store.read().await;
        Ok(
            json!({"success":true,"simulated":status=="simulated","message":if status=="simulated"{"Simulação concluída. Nenhum comando executado."}else{"Ação executada."},"result":db.executions.get(&ledger_key),"incident":incident_id.and_then(|id|db.incidents.iter().find(|i|i.id==id)),"snapshot":self.snapshot.read().await.clone()}),
        )
    }
    pub async fn auto_cycle(self: &Arc<Self>) -> Result<()> {
        let _gate = self
            .scheduler_gate
            .try_lock()
            .map_err(|_| AppError::conflict("Ciclo já em execução."))?;
        if !self.config.auto_monitor {
            return Ok(());
        }
        if !self.store.healthy() {
            return Err(AppError::unavailable(
                "Persistência indisponível; monitor IA não iniciará novos trabalhos.",
            ));
        }
        let snapshot = self.snapshot.read().await.clone();
        let mut processed = 0;
        for alert in snapshot.alerts.iter() {
            if processed >= 3 {
                break;
            }
            let key = format!(
                "{}|{}|{}|{}",
                alert["source"], alert["serviceName"], alert["id"], alert["severity"]
            );
            let now_ms = chrono::Utc::now().timestamp_millis();
            if self
                .store
                .read()
                .await
                .dedup
                .get(&key)
                .is_some_and(|t| now_ms - *t < self.config.dedup_ttl.as_millis() as i64)
            {
                continue;
            }
            processed += 1;
            let (raw, diagnosis) = match self.diagnose(alert).await {
                Ok(v) => v,
                Err(_) => {
                    tracing::warn!(
                        dependency = "ai",
                        "Diagnóstico automático falhou; alerta permanece elegível em próximo ciclo."
                    );
                    continue;
                }
            };
            let incident = Incident {
                id: id("incident"),
                alert: alert.clone(),
                diagnosis,
                ai_raw: raw,
                automation_level: self.config.automation_level,
                status: "diagnosed_only".into(),
                created_at: now(),
                auto_execution: None,
                timeline: Vec::new(),
                extra: BTreeMap::new(),
            };
            let mut incident = incident;
            if self.config.automation_level > 1 && incident.action().is_some() {
                incident.status = "pending_approval".into();
            }
            incident.event("diagnosed", "system");
            let incident_id = incident.id.clone();
            let suggested = incident.action().map(str::to_owned);
            let approval = incident.diagnosis["requiresApproval"] != false;
            let ttl = self.config.dedup_ttl.as_millis() as i64;
            self.store
                .transaction(move |db| {
                    db.dedup.retain(|_, t| now_ms - *t < ttl);
                    db.dedup.insert(key, now_ms);
                    db.incidents.insert(0, incident);
                    Ok(())
                })
                .await?;
            if let Some(suggested) = suggested {
                let spec = action(&suggested)?;
                if auto_eligible(self.config.automation_level, &spec, approval) {
                    let app = self.clone();
                    let key = format!("incident:{incident_id}");
                    let system = Principal {
                        id: "system".into(),
                        email: String::new(),
                        username: "system".into(),
                        name: "Monitor".into(),
                        role: crate::domain::models::Role::Viewer,
                        active: true,
                    };
                    let task = tokio::spawn(async move {
                        app.execute(key, suggested, Some(incident_id), system, true)
                            .await
                    });
                    if !matches!(task.await, Ok(Ok(_))) {
                        tracing::warn!("Execução automática não confirmada; verificar auditoria.");
                    }
                }
            }
        }
        Ok(())
    }
    pub async fn reconcile(
        &self,
        key: &str,
        outcome: &str,
        note: &str,
        user: &Principal,
    ) -> Result<Value> {
        user.authorize(Permission::Execute)?;
        if !["observed_completed", "observed_failed"].contains(&outcome)
            || note.trim().len() < 10
            || note.len() > 4000
        {
            return Err(AppError::bad(
                "Informe resultado observado e evidência de ao menos 10 caracteres.",
            ));
        }
        let _gate = self.execution_gate.lock().await;
        let key = key.to_owned();
        let outcome = outcome.to_owned();
        let note = note.to_owned();
        let actor = user.id.clone();
        self.store.transaction(move|db|{
            if key=="environment" {
                if !db.recovery_required{return Err(AppError::conflict("Ambiente não está em recuperação."));}
                if db.executions.values().any(|e|e["status"]=="indeterminate"||e["status"]=="executing"){return Err(AppError::conflict("Reconcilie cada execução primeiro."));}
                db.recovery_required=false;
                for i in &mut db.incidents{if i.status=="execution_indeterminate"{i.status="reconciled".into();i.event("recovery_reconciled",&actor);}}
                db.audit.push(json!({"type":"recovery_reconciled","note":note,"actor":actor,"timestamp":now()}));
                return Ok(json!({"recovered":true}));
            }
            let e=db.executions.values_mut().find(|e|e["id"]==key).ok_or_else(||AppError::bad("Execução não encontrada."))?;
            if e["status"]!="indeterminate"{return Err(AppError::conflict("Somente execução indeterminada pode ser reconciliada."));}
            e["status"]=json!(outcome);e["reconciliation"]=json!({"actor":actor,"note":note,"timestamp":now()});let result=e.clone();
            if let Some(id)=result["incidentId"].as_str(){let i=find_mut(db,id)?;i.status="reconciled".into();i.extra.insert("execution".into(),result.clone());i.event("reconciled",&actor);}
            db.audit.push(json!({"type":"reconciled","executionId":key,"actor":actor,"timestamp":now()}));Ok(result)
        }).await
    }
}
fn find_mut<'a>(db: &'a mut Database, id: &str) -> Result<&'a mut Incident> {
    db.incidents.iter_mut().find(|i| i.id == id).ok_or_else(|| {
        AppError::new(
            axum::http::StatusCode::NOT_FOUND,
            "Incidente não encontrado.",
        )
    })
}

fn label_fingerprint(labels: &Value) -> String {
    // deterministic identity only, never cryptographic authorization
    let mut value = 0xcbf29ce484222325u64;
    for byte in labels.to_string().bytes() {
        value ^= u64::from(byte);
        value = value.wrapping_mul(0x100000001b3);
    }
    format!("{value:016x}")
}

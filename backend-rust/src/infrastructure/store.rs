use crate::{
    domain::models::{Incident, now},
    error::{AppError, Result},
};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::Mutex;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Database {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub recovery_required: bool,
    #[serde(default)]
    pub incidents: Vec<Incident>,
    #[serde(default)]
    pub executions: BTreeMap<String, Value>,
    #[serde(default)]
    pub dedup: BTreeMap<String, i64>,
    #[serde(default)]
    pub audit: Vec<Value>,
}
#[derive(Clone)]
pub struct Store {
    pub path: PathBuf,
    state: Arc<Mutex<Database>>,
    _lock: Arc<File>,
    healthy: Arc<AtomicBool>,
    retention: usize,
}
impl Store {
    pub async fn open(dir: &Path, retention: usize) -> Result<Self> {
        std::fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        }
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("environment.lock"))?;
        lock.try_lock_exclusive()
            .map_err(|_| AppError::conflict("Outro processo/escritor já usa DATA_DIR."))?;
        let path = dir.join("state.json");
        let db = if path.exists() {
            let bytes = std::fs::read(&path)?;
            if bytes.len() > 64 * 1024 * 1024 {
                return Err(AppError::bad("Arquivo de estado excede 64 MiB."));
            }
            serde_json::from_slice::<Database>(&bytes).map_err(|_| {
                AppError::unavailable(
                    "Estado inválido. Use recuperação offline; não será reinicializado.",
                )
            })?
        } else {
            Database {
                version: 2,
                ..Default::default()
            }
        };
        validate(&db)?;
        let store = Self {
            path,
            state: Arc::new(Mutex::new(db)),
            _lock: Arc::new(lock),
            healthy: Arc::new(AtomicBool::new(true)),
            retention,
        };
        store
            .transaction(|db| {
                for execution in db.executions.values_mut() {
                    if execution["status"] == "executing" {
                        execution["status"] = json!("indeterminate");
                        execution["reconciledAt"] = json!(now());
                        if let Some(id) = execution["incidentId"].as_str() {
                            if let Some(i) = db.incidents.iter_mut().find(|i| i.id == id) {
                                i.status = "execution_indeterminate".into();
                                i.event("execution_indeterminate", "recovery");
                            }
                        }
                    }
                }
                Ok(())
            })
            .await?;
        Ok(store)
    }
    pub fn healthy(&self) -> bool {
        self.healthy.load(Ordering::SeqCst)
    }
    pub async fn read(&self) -> Database {
        self.state.lock().await.clone()
    }
    pub async fn transaction<T, F>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&mut Database) -> Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let store = self.clone();
        tokio::spawn(async move {
            let this = &store;
            if !this.healthy() {
                return Err(AppError::unavailable(
                    "Persistência indisponível; reinicie e reconcilie antes de mutações.",
                ));
            }
            let mut state = this.state.lock().await;
            if !this.healthy() {
                return Err(AppError::unavailable("Persistência bloqueada após falha."));
            }
            let mut next = state.clone();
            let result = f(&mut next)?;
            // Never evict unresolved incidents or idempotency records. Refuse unbounded growth.
            while next.incidents.len() > this.retention {
                if let Some(index) = next
                    .incidents
                    .iter()
                    .rposition(|i| matches!(i.status.as_str(), "resolved" | "ignored"))
                {
                    next.incidents.remove(index);
                } else {
                    return Err(AppError::unavailable(
                        "Retenção atingida: resolva/exporte incidentes antes de novos registros.",
                    ));
                }
            }
            let mut execution_order: Vec<_> = next
                .executions
                .iter()
                .map(|(k, v)| {
                    (
                        k.clone(),
                        v["executedAt"].as_str().unwrap_or_default().to_owned(),
                    )
                })
                .collect();
            execution_order.sort_by(|a, b| b.1.cmp(&a.1));
            for (key, _) in execution_order.into_iter().skip(100) {
                if let Some(record) = next.executions.get_mut(&key).and_then(Value::as_object_mut) {
                    record.remove("stdout");
                    record.remove("stderr");
                    record.insert("outputRetained".into(), json!(false));
                }
            }
            if next.executions.len() > 10000 || next.audit.len() > 100000 {
                return Err(AppError::unavailable(
                    "Limite de auditoria: arquivamento administrativo necessário.",
                ));
            }
            validate(&next)?;
            let path = this.path.clone();
            let bytes = serde_json::to_vec_pretty(&next).map_err(|_| AppError::internal())?;
            if bytes.len() > 64 * 1024 * 1024 {
                return Err(AppError::unavailable(
                    "Estado excede limite; arquivamento necessário antes de novas mutações.",
                ));
            }
            // One writer protected by state mutex; only file work leaves the runtime.
            let write = tokio::task::spawn_blocking(move || atomic_write(&path, &bytes))
                .await
                .map_err(|_| AppError::internal())?;
            if write.is_err() {
                this.healthy.store(false, Ordering::SeqCst);
                return Err(AppError::internal());
            }
            *state = next;
            Ok(result)
        })
        .await
        .map_err(|_| AppError::internal())?
    }
    pub async fn import(&self, mut incoming: Vec<Incident>) -> Result<usize> {
        let count = incoming.len();
        self.transaction(move |db| {
            let mut ids: HashSet<_> = db.incidents.iter().map(|i| i.id.clone()).collect();
            for i in &mut incoming {
                if !ids.insert(i.id.clone()) {
                    return Err(AppError::conflict("Identificador duplicado na importação."));
                }
                if i.status == "executing" {
                    i.status = "execution_indeterminate".into();
                }
                if i.status == "execution_indeterminate" {
                    db.recovery_required = true;
                }
                if i.timeline.is_empty() {
                    i.event("imported", "migration");
                }
            }
            db.incidents.extend(incoming);
            db.audit
                .push(json!({"type":"import","count":count,"timestamp":now()}));
            Ok(count)
        })
        .await
    }
}
pub fn validate(db: &Database) -> Result<()> {
    if db.version != 2 {
        return Err(AppError::bad("Versão de persistência não suportada."));
    }
    let mut ids = HashSet::new();
    for i in &db.incidents {
        if i.id.is_empty()
            || i.id.len() > 128
            || !i
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._@-".contains(&b))
            || !ids.insert(&i.id)
            || !i.alert.is_object()
            || !i.diagnosis.is_object()
            || !(1..=3).contains(&i.automation_level)
        {
            return Err(AppError::bad("Incidente inválido ou ID duplicado."));
        }
    }
    Ok(())
}
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or_else(AppError::internal)?;
    let temporary = parent.join(format!(".write-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        // The backup is the last validated, committed state, not an unchecked copy.
        if path.exists() {
            let current = std::fs::read(path)?;
            if path.file_name().is_some_and(|n| n == "state.json") {
                let previous: Database = serde_json::from_slice(&current)?;
                validate(&previous)?;
            }
            let backup = path.with_extension("json.bak");
            let backup_tmp = parent.join(format!(".backup-{}.tmp", uuid::Uuid::new_v4()));
            let mut backup_file = options.open(&backup_tmp)?;
            backup_file.write_all(&current)?;
            backup_file.sync_all()?;
            std::fs::rename(&backup_tmp, backup)?;
        }
        std::fs::rename(&temporary, path)?;
        File::open(parent)?.sync_all()?;
        Ok(())
    })();
    if temporary.exists() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

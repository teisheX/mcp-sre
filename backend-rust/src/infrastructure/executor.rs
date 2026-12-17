use crate::{
    domain::actions::ActionSpec,
    error::{AppError, Result},
};
use async_trait::async_trait;
use serde_json::{Value, json};
use std::{
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, sync::Semaphore};
#[async_trait]
pub trait Executor: Send + Sync {
    async fn execute(&self, action: &ActionSpec) -> Result<Value>;
}
#[derive(Default)]
pub struct FakeExecutor {
    pub calls: AtomicUsize,
}
#[async_trait]
impl Executor for FakeExecutor {
    async fn execute(&self, action: &ActionSpec) -> Result<Value> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Ok(
            json!({"simulated":true,"stdout":"Execução simulada: nenhum comando iniciado.","stderr":"","action":action.key}),
        )
    }
}
pub struct DisabledExecutor;
#[async_trait]
impl Executor for DisabledExecutor {
    async fn execute(&self, _: &ActionSpec) -> Result<Value> {
        Err(AppError::unavailable("Executor desativado."))
    }
}
pub struct RealExecutor {
    pub timeout: Duration,
    pub limit: usize,
}
#[async_trait]
impl Executor for RealExecutor {
    async fn execute(&self, action: &ActionSpec) -> Result<Value> {
        let mut stdout = String::new();
        let mut stderr = String::new();
        for (program, args) in &action.commands {
            let output = run(
                program,
                args,
                self.timeout,
                self.limit.saturating_sub(stdout.len() + stderr.len()),
            )
            .await?;
            stdout.push_str(output["stdout"].as_str().unwrap_or_default());
            stderr.push_str(output["stderr"].as_str().unwrap_or_default());
            if output["exitCode"] != 0 {
                return Err(AppError::new(
                    axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                    "Comando retornou falha; consultar auditoria e verificar o alvo antes de repetir.",
                ));
            }
        }
        Ok(json!({"simulated":false,"stdout":stdout,"stderr":stderr}))
    }
}
struct ProcessGroup(i32);
impl Drop for ProcessGroup {
    fn drop(&mut self) {
        #[cfg(unix)]
        if self.0 > 0 {
            // PID is a new process group created by this process only.
            unsafe {
                libc::kill(-self.0, libc::SIGKILL);
            }
        }
    }
}
/// Only callers with fixed allowlisted program/arguments may call this function.
pub async fn run(program: &str, args: &[&str], timeout: Duration, limit: usize) -> Result<Value> {
    let mut command = Command::new(program);
    command.env_clear();
    for (key, value) in subprocess_environment(&std::env::vars().collect()) {
        command.env(key, value);
    }
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env("LC_ALL", "C");
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .spawn()
        .map_err(|_| AppError::unavailable("Programa permitido indisponível no ambiente."))?;
    let _group = ProcessGroup(child.id().unwrap_or_default() as i32);
    let stdout = child.stdout.take().ok_or_else(AppError::internal)?;
    let stderr = child.stderr.take().ok_or_else(AppError::internal)?;
    let capture = async {
        let read = |stream: tokio::process::ChildStdout| async move {
            let mut bytes = Vec::new();
            stream
                .take(limit as u64 + 1)
                .read_to_end(&mut bytes)
                .await
                .map(|_| bytes)
        };
        let err_read = async move {
            let mut bytes = Vec::new();
            stderr
                .take(limit as u64 + 1)
                .read_to_end(&mut bytes)
                .await
                .map(|_| bytes)
        };
        let (out, err) =
            tokio::try_join!(read(stdout), err_read).map_err(|_| AppError::internal())?;
        if out.len() + err.len() > limit {
            return Err(AppError::unavailable(
                "Saída do subprocesso excedeu o limite; resultado indeterminado.",
            ));
        }
        let status = child.wait().await.map_err(|_| AppError::internal())?;
        Ok(
            json!({"stdout":String::from_utf8_lossy(&out),"stderr":String::from_utf8_lossy(&err),"exitCode":status.code()}),
        )
    };
    tokio::time::timeout(timeout, capture).await.map_err(|_| {
        AppError::unavailable(
            "Subprocesso excedeu timeout; resultado indeterminado, sem retry automático.",
        )
    })?
}
#[derive(Clone)]
pub struct ProcessCollector {
    pub enabled: bool,
    pub timeout: Duration,
    pub limit: usize,
    pub permits: Arc<Semaphore>,
}
impl ProcessCollector {
    pub async fn run(&self, program: &str, args: &[&str]) -> Result<Value> {
        if !self.enabled {
            return Err(AppError::unavailable("Coleta de comandos desativada."));
        }
        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|_| AppError::internal())?;
        run(program, args, self.timeout, self.limit).await
    }
}

/// Child programs never inherit provider credentials or JWT secrets; in particular
/// a PM2 CLI must not import this process's dotenv secrets into the daemon metadata.
pub fn subprocess_environment(
    input: &std::collections::HashMap<String, String>,
) -> Vec<(String, String)> {
    ["PATH", "HOME", "PM2_HOME", "USER", "LOGNAME", "LANG", "TZ"]
        .iter()
        .filter_map(|key| {
            input
                .get(*key)
                .map(|value| ((*key).to_owned(), value.clone()))
        })
        .collect()
}

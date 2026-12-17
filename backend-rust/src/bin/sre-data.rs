use mcp_sre::{
    domain::models::Incident,
    error::{AppError, Result},
    infrastructure::store::{Database, Store, atomic_write, validate},
};
use std::{fs::OpenOptions, io::Write, path::PathBuf};
#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("{}", e.message);
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() < 3
        || (args[1] == "inspect" && args.len() != 3)
        || (args[1] != "inspect" && args.len() != 4)
    {
        return Err(AppError::bad(
            "Uso: sre-data inspect DATA_DIR | import/export/recover DATA_DIR ARQUIVO (não sobrescreve destino de export).",
        ));
    }
    let command = &args[1];
    let dir = PathBuf::from(&args[2]);
    let file = args.get(3).map(PathBuf::from).unwrap_or_default();
    if command == "recover" {
        std::fs::create_dir_all(&dir)?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("environment.lock"))?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|_| {
            AppError::conflict("Pare apenas a instância nova antes de recuperação.")
        })?;
        let mut db: Database = serde_json::from_slice(&std::fs::read(&file)?)?;
        validate(&db)?;
        // Backup may predate an effect. Fail closed: invalidate all unverified attempts and pending approvals.
        db.recovery_required = true;
        for e in db.executions.values_mut() {
            e["status"] = serde_json::json!("indeterminate");
        }
        for i in &mut db.incidents {
            if i.status == "executing" || i.status == "pending_approval" {
                i.status = "execution_indeterminate".into();
            }
        }
        let target = dir.join("state.json");
        if target.exists() {
            let quarantine = dir.join(format!("quarantine-{}.json", uuid::Uuid::new_v4()));
            std::fs::rename(&target, quarantine)?;
        }
        atomic_write(&target, &serde_json::to_vec_pretty(&db)?)?;
        println!(
            "Backup restaurado; aprovações bloqueadas. Verifique efeitos e registros posteriores ao backup antes de reativar executor."
        );
        return Ok(());
    }
    let store = Store::open(&dir, 10000).await?;
    match command.as_str() {
        "import" => {
            let bytes = std::fs::read(file)?;
            if bytes.len() > 64 * 1024 * 1024 {
                return Err(AppError::bad("Entrada excede 64 MiB."));
            }
            let incidents: Vec<Incident> = serde_json::from_slice(&bytes)?;
            let count = store.import(incidents).await?;
            println!("Importação validada: {count} registros; IDs preservados.");
        }
        "export" => {
            let db = store.read().await;
            let bytes = serde_json::to_vec_pretty(&db.incidents)?;
            let mut options = OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut output = options.open(&file)?;
            output.write_all(&bytes)?;
            output.sync_all()?;
            let read: Vec<Incident> = serde_json::from_slice(&std::fs::read(&file)?)?;
            if serde_json::to_value(&read)? != serde_json::to_value(&db.incidents)? {
                return Err(AppError::internal());
            }
            println!(
                "Exportação validada: {} incidentes; arquivo privado, sem sobrescrita. Preserve também state.json e auditoria para rollback.",
                read.len()
            );
        }
        "inspect" => {
            let db = store.read().await;
            println!(
                "Incidentes: {}; execuções: {}; indeterminadas: {}. Conteúdo omitido.",
                db.incidents.len(),
                db.executions.len(),
                db.executions
                    .values()
                    .filter(|e| e["status"] == "indeterminate")
                    .count()
            );
        }
        _ => return Err(AppError::bad("Comando inválido.")),
    }
    Ok(())
}

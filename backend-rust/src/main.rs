use mcp_sre::{
    application::App,
    config::Config,
    error::{AppError, Result},
};
#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter("mcp_sre=info")
        .init();
    if let Err(error) = start().await {
        eprintln!("Inicialização recusada: {}", error.message);
        std::process::exit(1);
    }
}
async fn start() -> Result<()> {
    mcp_sre::config::load_explicit_private_config()?;
    let config = Config::from_env()?;
    let bind = config.bind;
    let app = App::new(config).await?;
    app.collect().await?;
    let listener = tokio::net::TcpListener::bind(bind)
        .await
        .map_err(|_| AppError::unavailable("Porta isolada indisponível."))?;
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);
    let worker = app.clone();
    let task = tokio::spawn(async move {
        let mut next_auto = tokio::time::Instant::now() + worker.config.interval;
        let mut auto_task: Option<tokio::task::JoinHandle<()>> = None;
        loop {
            tokio::select! {_ = shutdown_rx.changed()=>break,_ = tokio::time::sleep(worker.config.collect_interval)=>{
                if worker.collect().await.is_err(){tracing::warn!("Coleta não atualizada.");}
                if tokio::time::Instant::now()>=next_auto {
                    if auto_task.as_ref().is_none_or(tokio::task::JoinHandle::is_finished) {
                        if let Some(previous)=auto_task.take(){let _=previous.await;}
                        let automatic=worker.clone();
                        auto_task=Some(tokio::spawn(async move{if automatic.auto_cycle().await.is_err(){tracing::warn!("Ciclo automático não concluído.");}}));
                    }
                    next_auto=tokio::time::Instant::now()+worker.config.interval;
                }
            }}
        }
        if let Some(task) = auto_task {
            let _ = task.await;
        }
    });
    tracing::info!(address=%bind,executor=%app.config.executor_mode,auto_monitor=app.config.auto_monitor,"Backend isolado iniciado");
    let drain = app.clone();
    let server =
        axum::serve(listener, mcp_sre::http::router(app)).with_graceful_shutdown(async move {
            #[cfg(unix)]
            {
                let mut term =
                    tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                        .expect("signal");
                tokio::select! {_ = tokio::signal::ctrl_c()=>{},_ = term.recv()=>{}}
            }
            #[cfg(not(unix))]
            let _ = tokio::signal::ctrl_c().await;
            let _ = shutdown_tx.send(true);
        });
    server.await.map_err(|_| AppError::internal())?;
    task.await.map_err(|_| AppError::internal())?;
    drain.drain().await;
    Ok(())
}

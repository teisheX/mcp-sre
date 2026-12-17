//! Synthetic data only. Refuses any destination outside /tmp and any nonempty directory.
use mcp_sre::{
    domain::models::{Incident, Principal, Role, now},
    infrastructure::{
        auth::LocalUser,
        store::{Store, atomic_write},
    },
};
use serde_json::json;
#[tokio::main]
async fn main() {
    run().await.expect("synthetic fixture setup failed");
}
async fn run() -> mcp_sre::error::Result<()> {
    let path = std::path::PathBuf::from(std::env::args().nth(1).expect("temporary path required"));
    std::fs::create_dir_all(&path)?;
    let path = path.canonicalize()?;
    if !path.starts_with("/tmp/") || std::fs::read_dir(&path)?.next().is_some() {
        return Err(mcp_sre::error::AppError::bad(
            "Use um diretório vazio dentro de /tmp exclusivamente para testes.",
        ));
    }
    let hash = bcrypt::hash("synthetic-password-fixture", 10)
        .map_err(|_| mcp_sre::error::AppError::internal())?;
    let users: Vec<_> = [
        ("fixture-admin", Role::Admin),
        ("fixture-viewer", Role::Viewer),
    ]
    .into_iter()
    .map(|(name, role)| LocalUser {
        principal: Principal {
            id: name.into(),
            email: format!("{name}@example.test"),
            username: name.into(),
            name: name.into(),
            role,
            active: true,
        },
        password_hash: hash.clone(),
    })
    .collect();
    atomic_write(&path.join("users.json"), &serde_json::to_vec(&users)?)?;
    let store = Store::open(&path, 200).await?;
    store.import(vec![Incident{id:"synthetic-incident".into(),alert:json!({"id":"synthetic-alert","title":"Incidente sintético de teste","message":"Fixture explícita para testes isolados, sem serviço real.","severity":"HIGH","source":"fixture","createdAt":now()}),diagnosis:json!({"diagnosis":"Contexto sintético de teste.","impact":"Nenhum serviço operacional afetado.","suggestedAction":"check_disk","requiresApproval":true,"riskLevel":"low","confidence":"media","reason":"Fixture sintética.","commandsToInspect":[]}),ai_raw:String::new(),automation_level:2,status:"pending_approval".into(),created_at:now(),auto_execution:None,timeline:Vec::new(),extra:Default::default()}]).await?;
    println!("Fixture sintética criada em diretório temporário; executor real não é utilizado.");
    Ok(())
}

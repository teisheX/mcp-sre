use super::deployment::{PM2_BACKEND_NAME, PM2_COMMAND};
use crate::error::{AppError, Result};
use serde::Serialize;
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionSpec {
    pub key: &'static str,
    pub label: &'static str,
    pub risk: &'static str,
    pub auto_executable: bool,
    pub description: &'static str,
    pub target: &'static str,
    #[serde(skip)]
    pub commands: Vec<(&'static str, Vec<&'static str>)>,
}
pub fn catalogue() -> Vec<ActionSpec> {
    vec![
        ActionSpec {
            key: "check_pm2_status",
            label: "Verificar status geral do PM2",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Não altera serviços.",
            target: "VPS local",
            commands: vec![(PM2_COMMAND, vec!["status"])],
        },
        ActionSpec {
            key: "check_services_ports",
            label: "Verificar portas abertas no servidor",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Ajuda a identificar portas ativas.",
            target: "VPS local",
            commands: vec![("ss", vec!["-tulpn"])],
        },
        ActionSpec {
            key: "check_disk",
            label: "Verificar uso de disco",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Não altera o servidor.",
            target: "VPS local",
            commands: vec![("df", vec!["-h"])],
        },
        ActionSpec {
            key: "check_memory",
            label: "Verificar uso de memória",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Não altera o servidor.",
            target: "VPS local",
            commands: vec![("free", vec!["-m"])],
        },
        ActionSpec {
            key: "check_nginx_status",
            label: "Verificar status do Nginx",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Não reinicia o Nginx.",
            target: "nginx",
            commands: vec![("systemctl", vec!["status", "nginx", "--no-pager"])],
        },
        ActionSpec {
            key: "check_backend_logs",
            label: "Ver logs do backend MCP SRE",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Consulta logs recentes do backend.",
            target: PM2_BACKEND_NAME,
            commands: vec![(
                PM2_COMMAND,
                vec!["logs", PM2_BACKEND_NAME, "--lines", "80", "--nostream"],
            )],
        },
        ActionSpec {
            key: "check_frontend_logs",
            label: "Ver logs do frontend MCP SRE",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Consulta logs recentes do frontend.",
            target: "Nginx / frontend estático",
            commands: vec![("journalctl", vec!["-u", "nginx", "-n", "80", "--no-pager"])],
        },
        ActionSpec {
            key: "check_almoxarifado_status",
            label: "Verificar status do sistema de almoxarifado",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Consulta status do processo PM2.",
            target: "3rn-ativos-api",
            commands: vec![(PM2_COMMAND, vec!["describe", "3rn-ativos-api"])],
        },
        ActionSpec {
            key: "check_almoxarifado_http",
            label: "Testar HTTP do almoxarifado",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Testa resposta HTTP base.",
            target: "3rn-ativos-api",
            commands: vec![(
                "curl",
                vec!["-I", "--max-time", "5", "http://localhost:3001"],
            )],
        },
        ActionSpec {
            key: "check_almoxarifado_health",
            label: "Testar rota health do almoxarifado",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Testa endpoint de saúde se existir.",
            target: "3rn-ativos-api",
            commands: vec![(
                "curl",
                vec!["-s", "--max-time", "5", "http://localhost:3001/health"],
            )],
        },
        ActionSpec {
            key: "check_almoxarifado_logs",
            label: "Ver logs do sistema de almoxarifado",
            risk: "low",
            auto_executable: true,
            description: "Ação apenas de leitura. Consulta logs recentes do almoxarifado.",
            target: "3rn-ativos-api",
            commands: vec![(
                PM2_COMMAND,
                vec!["logs", "3rn-ativos-api", "--lines", "80", "--nostream"],
            )],
        },
        ActionSpec {
            key: "restart_almoxarifado",
            label: "Reiniciar sistema de almoxarifado",
            risk: "medium",
            auto_executable: false,
            description: "Reinicia aplicação. Pode interromper usuários por alguns segundos.",
            target: "3rn-ativos-api",
            commands: vec![(
                PM2_COMMAND,
                vec!["restart", "3rn-ativos-api", "--update-env"],
            )],
        },
        ActionSpec {
            key: "restart_backend",
            label: "Reiniciar backend MCP SRE",
            risk: "medium",
            auto_executable: false,
            description: "Reinicia o backend do próprio monitoramento.",
            target: PM2_BACKEND_NAME,
            commands: vec![(PM2_COMMAND, vec!["restart", PM2_BACKEND_NAME])],
        },
        ActionSpec {
            key: "restart_frontend",
            label: "Reiniciar frontend MCP SRE",
            risk: "medium",
            auto_executable: false,
            description: "Recarrega Nginx, que serve o frontend Vue estático; não recompila assets.",
            target: "Nginx / frontend estático",
            commands: vec![("systemctl", vec!["reload", "nginx"])],
        },
        ActionSpec {
            key: "restart_nginx",
            label: "Reiniciar Nginx",
            risk: "medium",
            auto_executable: false,
            description: "Reinicia o servidor web. Pode afetar sites no mesmo servidor.",
            target: "nginx",
            commands: vec![("systemctl", vec!["restart", "nginx"])],
        },
        ActionSpec {
            key: "fix_pm2_root",
            label: "Reativar serviço pm2-root",
            risk: "high",
            auto_executable: false,
            description: "Altera serviço de inicialização do PM2. Exige aprovação humana.",
            target: "pm2-root",
            commands: vec![
                ("systemctl", vec!["enable", "pm2-root"]),
                ("systemctl", vec!["restart", "pm2-root"]),
                (PM2_COMMAND, vec!["save"]),
            ],
        },
    ]
}
pub fn action(key: &str) -> Result<ActionSpec> {
    catalogue()
        .into_iter()
        .find(|a| a.key == key)
        .ok_or_else(|| AppError::bad("Ação não permitida."))
}
pub fn auto_eligible(level: u8, a: &ActionSpec, requires_approval: bool) -> bool {
    level == 3 && a.risk == "low" && a.auto_executable && !requires_approval
}

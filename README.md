# MCP SRE: observabilidade com IA

Plataforma web de observabilidade para servidores Linux, com diagnóstico assistido por IA. Projeto do meu TCC, iniciado em Node/React e migrado para Rust/Vue.

## Stack
- **Backend:** Rust (Axum, Tokio, Reqwest), PostgreSQL, JWT + bcrypt
- **Frontend:** Vue 3, TypeScript, Vite, Tailwind
- **Observabilidade:** Prometheus, systemd, PM2
- **IA:** OpenAI ou Groq

## Funcionalidades
- Métricas de servidor e status de serviços
- Alertas e histórico de incidentes
- Chat e diagnóstico com IA
- Ações em allowlist, sob autorização

## Estrutura
| Pasta | Conteúdo |
|---|---|
| `backend-rust/` | API atual em Rust |
| `frontend-vue/` | Interface atual em Vue 3 |
| `backend/`, `frontend/` | Primeira versão, em Node e React |
| `mcp-server/` | Protótipo inicial do servidor de análise com IA |
| `database/` | Schemas e migrations |

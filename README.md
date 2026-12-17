<div align="center">

# MCP SRE

**Observabilidade de servidores Linux com diagnóstico assistido por IA**

![Rust](https://img.shields.io/badge/Rust-000000?style=flat-square&logo=rust&logoColor=white)
![Axum](https://img.shields.io/badge/Axum_0.8-000000?style=flat-square)
![Vue](https://img.shields.io/badge/Vue_3-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Prometheus](https://img.shields.io/badge/Prometheus-E6522C?style=flat-square&logo=prometheus&logoColor=white)

</div>

---

## O problema

Uma VPS costuma falhar sem ninguém olhando. O MCP SRE junta métricas, serviços, alertas e incidentes em um painel só, usa um LLM para sugerir o diagnóstico e deixa a ação final sob autorização de uma pessoa.

Projeto do meu TCC em Sistemas de Informação (UEG). Começou em Node + React e foi reescrito em Rust + Vue.

## Funcionalidades

| | |
|:--|:--|
| 📊 **Métricas** | Estado atual e histórico do servidor, via coleta local ou Prometheus |
| ⚙️ **Serviços** | Acompanhamento de unidades systemd e apps PM2 |
| 🚨 **Incidentes** | Aprovar, resolver, ignorar ou pedir novo diagnóstico |
| 🤖 **IA** | Chat e diagnóstico com Groq ou OpenAI |
| 🔒 **Ações controladas** | Só comandos em allowlist, com histórico de execução |
| 🔑 **Autenticação** | JWT + bcrypt, usuários em PostgreSQL |

## Arquitetura

```mermaid
flowchart LR
    UI["Vue 3 + TypeScript"] -->|REST + JWT| API["API Rust<br/>Axum · Tokio"]
    API --> PG[("PostgreSQL<br/>autenticação")]
    API --> ST[("Store JSON<br/>incidentes")]
    API --> PR["Prometheus"]
    API --> LX["Linux<br/>systemd · PM2"]
    API --> AI["Groq / OpenAI"]
    API --> EX["Executor<br/>allowlist"]
```

## Decisões de projeto

- **Seguro por padrão:** executor em modo `fake`, automação e coleta de comandos desligadas até serem habilitadas explicitamente.
- **Sem credencial padrão na API em Rust:** o backend recusa iniciar sem `JWT_SECRET`.
- **Camadas separadas:** `domain`, `application`, `infrastructure` e `http`.
- **Sem dado inventado:** métrica ausente aparece como ausente.

## Principais endpoints

| Método | Rota | Descrição |
|:--|:--|:--|
| `POST` | `/api/auth/login` | Autenticação |
| `GET` | `/api/snapshot` | Visão geral do servidor |
| `GET` | `/api/metrics/history` | Histórico de métricas |
| `GET` | `/api/incidents` | Lista de incidentes |
| `POST` | `/api/ai/diagnose` | Diagnóstico com IA |
| `POST` | `/api/incidents/{id}/approve` | Aprovação de incidente |
| `POST` | `/api/actions/execute` | Execução de ação permitida |

## Como rodar

```bash
# Backend  →  http://127.0.0.1:4300
cd backend-rust
cp .env.example .env    # defina JWT_SECRET, banco e chave de IA
cargo run --bin mcp-sre

# Frontend →  http://127.0.0.1:4174
cd frontend-vue
npm install
npm run dev
```

O schema do banco está em [`database/`](database/) e as variáveis estão em [`backend-rust/.env.example`](backend-rust/.env.example).

## Testes

```bash
cd backend-rust && cargo test
cd frontend-vue && npm test && npm run test:e2e   # Vitest + Playwright
```

## Estrutura

```text
├── backend-rust/   API atual (Rust)
├── frontend-vue/   Interface atual (Vue 3)
├── database/       Schemas e migrations
├── backend/        Primeira versão (Node)
├── frontend/       Primeira versão (React)
└── mcp-server/     Protótipo inicial de análise com IA
```

---

<div align="center">Feito por <a href="https://github.com/teisheX">Victor Lino</a></div>

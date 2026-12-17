#!/usr/bin/env node
const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { CallToolRequestSchema, ListToolsRequestSchema } = require("@modelcontextprotocol/sdk/types.js");
const dotenv = require("dotenv");
const Groq = require("groq-sdk");

dotenv.config();

if (!process.env.GROQ_API_KEY) {
  console.error("❌ GROQ_API_KEY não encontrada no .env");
  process.exit(1);
}

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

const server = new Server(
  { name: "sre-analyzer", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

// 1. Definição das Ferramentas
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "analyze_sre_issue",
        description: "Usa IA para analisar logs ou problemas de rede/servidor.",
        inputSchema: {
          type: "object",
          properties: {
            issue: { type: "string", description: "Descrição do erro ou log do servidor" },
          },
          required: ["issue"],
        },
      },
      {
        name: "get_server_health",
        description: "Verifica o status atual da infraestrutura (CPU/Memória).",
        inputSchema: { type: "object", properties: {} },
      }
    ],
  };
});

// 2. Execução das Ferramentas
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    if (name === "analyze_sre_issue") {
      const completion = await groq.chat.completions.create({
        messages: [{ role: "system", content: "Você é um SRE experiente. Seja direto e técnico." },
                   { role: "user", content: `Analise: ${args.issue}` }],
        model: "llama-3.3-70b-versatile",
      });

      return {
        content: [{ type: "text", text: completion.choices[0]?.message?.content || "Sem análise disponível." }],
      };
    }

    if (name === "get_server_health") {
      // Mock funcional enquanto não conectamos o banco
      return {
        content: [{ type: "text", text: "Status: Operacional | CPU: 42% | RAM: 58% | Uptime: 14h" }],
      };
    }
  } catch (err) {
    console.error(`Erro na ferramenta ${name}:`, err);
    return {
      content: [{ type: "text", text: `Erro técnico: ${err.message}` }],
      isError: true
    };
  }

  throw new Error("Ferramenta não encontrada");
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("🚀 MCP SRE Server operacional via Stdio");
}

main().catch((err) => {
  console.error("Falha fatal no MCP Server:", err);
  process.exit(1);
});

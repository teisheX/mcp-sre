require("dotenv").config();

const express = require("express");
const Groq = require("groq-sdk");
const axios = require("axios");
const os = require("os");

const app = express();

const PORT = 3000;
const PROM_URL = "http://localhost:9090";

if (!process.env.GROQ_API_KEY) {
  console.error("GROQ_API_KEY não encontrada");
  process.exit(1);
}

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

function getSystemMetrics() {
  const freeMem = os.freemem();
  const totalMem = os.totalmem();
  const usedMem = totalMem - freeMem;

  return {
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus().length,
    loadAvg: os.loadavg(),
    uptime: (os.uptime() / 3600).toFixed(2) + " hours",

    memory: {
      total: (totalMem / 1024 / 1024 / 1024).toFixed(2) + " GB",
      used: (usedMem / 1024 / 1024 / 1024).toFixed(2) + " GB",
      free: (freeMem / 1024 / 1024 / 1024).toFixed(2) + " GB",
      percent: ((usedMem / totalMem) * 100).toFixed(2) + "%",
    },
  };
}

async function queryPrometheus(query) {
  try {

    const response = await axios.get(
      `${PROM_URL}/api/v1/query`,
      {
        params: { query }
      }
    );

    return response.data.data.result;

  } catch (err) {

    console.error("Prometheus error:", err.message);

    return null;
  }
}

async function getPrometheusMetrics() {

  const cpuQuery =
    '100 - (avg by(instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)';

  const ramQuery =
    '(node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes) / 1024 / 1024 / 1024';

  const cpu = await queryPrometheus(cpuQuery);

  const ram = await queryPrometheus(ramQuery);

  return {
    cpu,
    ram,
  };
}

app.get("/", (req, res) => {

  res.json({
    message: "MCP SRE API Running",

    endpoints: {
      health: "/health",
      metrics: "/metrics-real",
      analysis: "/ai-analysis",
    },
  });
});

app.get("/health", (req, res) => {

  res.json({
    status: "ok",
    local_metrics: getSystemMetrics(),
  });
});

app.get("/metrics-real", async (req, res) => {

  const metrics = await getPrometheusMetrics();

  res.json({
    status: "ok",
    metrics,
  });
});

app.get("/ai-analysis", async (req, res) => {

  try {

    const localMetrics = getSystemMetrics();

    const promMetrics = await getPrometheusMetrics();

    const cpuValue =
      promMetrics?.cpu?.[0]?.value?.[1] || "0";

    const ramValue =
      promMetrics?.ram?.[0]?.value?.[1] || "0";

    const prompt = `
Você é um engenheiro SRE.

Analise os dados:

CPU: ${cpuValue}%
RAM: ${ramValue} GB

Load Average:
${localMetrics.loadAvg.join(", ")}

Forneça:
- estado do servidor
- possíveis gargalos
- recomendações SRE

Responda em português.
`;

    const completion =
      await groq.chat.completions.create({

        messages: [
          {
            role: "user",
            content: prompt,
          },
        ],

        model: "llama-3.3-70b-versatile",

        temperature: 0.4,
      });

    const result =
      completion.choices[0]?.message?.content || "Sem resposta";

    res.json({
      status: "ok",

      metrics: {
        local: localMetrics,
        prometheus: promMetrics,
      },

      ai_analysis: result,
    });

  } catch (err) {

    console.error(err.message);

    res.status(500).json({
      status: "error",
      message: err.message,
    });
  }
});

app.use((req, res) => {

  res.status(404).json({
    status: "error",
    message: "Rota não encontrada",
  });
});

app.listen(PORT, "0.0.0.0", () => {

  console.log(`Servidor rodando na porta ${PORT}`);

});

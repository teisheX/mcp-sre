const express = require("express");
const router = express.Router();

const { analyzeWithGemini } = require("../services/geminiService");

router.get("/ai-analysis", async (req, res) => {
  const prompt = `
Você é um engenheiro SRE.

Analise um servidor Node.js rodando em VPS.

Responda em JSON:
- status
- problema
- causa
- ação recomendada
`;

  try {
    const result = await analyzeWithGemini(prompt);

    res.json({
      status: "ok",
      ai_result: result
    });
  } catch (err) {
    res.json({
      status: "error",
      message: err.message
    });
  }
});

module.exports = router;

const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const { exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs/promises');
const path = require('path');
require('dotenv').config({ override: true });

const { createMaintenance } = require('./maintenance.cjs');
const crypto = require('node:crypto');
const startupSourceHash = crypto.createHash('sha256')
  .update(require('node:fs').readFileSync(__filename))
  .update(require('node:fs').readFileSync(path.join(__dirname, 'maintenance.cjs')))
  .digest('hex');
const maintenance = createMaintenance({
  directory: path.join(__dirname, '..', '.runtime', 'legacy-maintenance'),
  sourceHash: startupSourceHash,
  startPaused: true, // This staged retirement build must not resume automation on a future start.
  requirePredecessorReview: true,
});
const execAsync = maintenance.observeExec(promisify(exec));

const app = express();
maintenance.instrumentApp(app);

const PORT = Number(process.env.PORT || 3000);
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:5143';
const AUTH_PROVIDER = process.env.AUTH_PROVIDER || 'local';
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '8h';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const AI_PROVIDER = (process.env.AI_PROVIDER || 'groq').toLowerCase();

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-5';

const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';

const PROMETHEUS_URL = (process.env.PROMETHEUS_URL || 'http://localhost:9090').replace(/\/$/, '');
const METRICS_PROVIDER = (process.env.METRICS_PROVIDER || 'prometheus').toLowerCase();

const AUTO_MONITOR_ENABLED = String(process.env.AUTO_MONITOR_ENABLED || 'true') === 'true';
const AUTO_MONITOR_INTERVAL_MS = Number(process.env.AUTO_MONITOR_INTERVAL_MS || 60000);

/*
  AUTOMATION_LEVEL:
  1 = Somente diagnóstico. A IA analisa, mas não sugere execução automática.
  2 = Correção assistida. A IA sugere ação, mas sempre pede aprovação.
  3 = Autonomia controlada. Ações de baixo risco são executadas automaticamente.
      Ações médias/altas continuam exigindo aprovação do administrador.
*/
const AUTOMATION_LEVEL = Number(process.env.AUTOMATION_LEVEL || 2);

let supabase = null;

if (AUTH_PROVIDER === 'supabase') {
  if (!SUPABASE_URL || !/^https?:\/\//i.test(SUPABASE_URL)) {
    console.error('[ERRO] SUPABASE_URL inválida:', SUPABASE_URL);
    process.exit(1);
  }

  const supabaseKey = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;

  if (!supabaseKey) {
    console.error('[ERRO] SUPABASE_ANON_KEY ou SUPABASE_SERVICE_ROLE_KEY não configurada.');
    process.exit(1);
  }

  supabase = createClient(SUPABASE_URL, supabaseKey);
}

app.use(express.json({ limit: '2mb' }));

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);

      const allowedOrigins = [
        FRONTEND_ORIGIN,
        'http://localhost:5143',
        'http://127.0.0.1:5143',
        'http://SEU_IP',
        'http://SEU_IP:5143',
        'http://SEU_IP:3000',
      ];

      if (allowedOrigins.includes(origin)) return callback(null, true);

      return callback(null, true);
    },
    credentials: true,
  })
);

const localUsers = [
  {
    id: 'local-admin',
    email: process.env.LOCAL_ADMIN_EMAIL || 'admin@mcp.local',
    username: process.env.LOCAL_ADMIN_USERNAME || 'admin',
    password: process.env.LOCAL_ADMIN_PASSWORD,
    name: 'Administrador',
    role: 'admin',
    active: true,
  },
];

let metricsHistory = [];
let alerts = [];
let actionHistory = [];
let aiIncidentHistory = [];

const INCIDENTS_DATA_DIR = path.join(__dirname, 'data');
const INCIDENTS_DATA_FILE = path.join(INCIDENTS_DATA_DIR, 'incidents.json');

async function loadIncidentHistoryFromDisk() {
  try {
    await fs.mkdir(INCIDENTS_DATA_DIR, { recursive: true });
    const raw = await fs.readFile(INCIDENTS_DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);

    if (Array.isArray(parsed)) {
      aiIncidentHistory = parsed.slice(0, 200);
      console.log(`[INCIDENTS] ${aiIncidentHistory.length} incidentes carregados do disco.`);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      maintenance.persistenceFailure();
      console.error('[INCIDENTS] erro ao carregar histórico:', error.message);
    }
  }
}

async function saveIncidentHistoryToDisk() {
  // Capture a stable image at admission and serialize every pending write.
  const bytes = JSON.stringify(aiIncidentHistory.slice(0, 200), null, 2);
  try {
    await maintenance.write(async () => {
      await fs.mkdir(INCIDENTS_DATA_DIR, { recursive: true });
      await fs.writeFile(INCIDENTS_DATA_FILE, bytes);
    });
  } catch (error) {
    console.error('[INCIDENTS] erro ao salvar histórico:', error.message);
  }
}

let lastAnalyzedAlertKeys = new Map();

const ALERT_DEDUP_TTL_MS = Number(process.env.ALERT_DEDUP_TTL_MS || 10 * 60 * 1000);

const serviceNames = [
  'nginx',
  'pm2-root',
  'ssh',
  'cron',
  'systemd-journald',
];

const monitoredPm2Apps = [
  {
    name: '3rn-ativos-api',
    label: 'Sistema Almoxarifado 3RN',
    type: 'pm2-app',
    url: 'http://localhost:3001',
    healthUrl: 'http://localhost:3001/health',
    port: 3001,
  },
];

const allowedActions = {
  check_pm2_status: {
    label: 'Verificar status geral do PM2',
    command: 'pm2 status',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Não altera serviços.',
  },

  check_services_ports: {
    label: 'Verificar portas abertas no servidor',
    command: 'ss -tulpn',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Ajuda a identificar portas ativas.',
  },

  check_disk: {
    label: 'Verificar uso de disco',
    command: 'df -h',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Não altera o servidor.',
  },

  check_memory: {
    label: 'Verificar uso de memória',
    command: 'free -m',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Não altera o servidor.',
  },

  check_nginx_status: {
    label: 'Verificar status do Nginx',
    command: 'systemctl status nginx --no-pager',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Não reinicia o Nginx.',
  },

  check_backend_logs: {
    label: 'Ver logs do backend MCP SRE',
    command: 'pm2 logs mcp-sre-backend --lines 80 --nostream',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Consulta logs recentes do backend.',
  },

  check_frontend_logs: {
    label: 'Ver logs do frontend MCP SRE',
    command: 'pm2 logs mcp-sre-frontend --lines 80 --nostream',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Consulta logs recentes do frontend.',
  },

  check_almoxarifado_status: {
    label: 'Verificar status do sistema de almoxarifado',
    command: 'pm2 describe 3rn-ativos-api',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Consulta status do processo PM2.',
  },

  check_almoxarifado_http: {
    label: 'Testar HTTP do almoxarifado',
    command: 'curl -I --max-time 5 http://localhost:3001',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Testa resposta HTTP base.',
  },

  check_almoxarifado_health: {
    label: 'Testar rota health do almoxarifado',
    command: 'curl -s --max-time 5 http://localhost:3001/health',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Testa endpoint de saúde se existir.',
  },

  check_almoxarifado_logs: {
    label: 'Ver logs do sistema de almoxarifado',
    command: 'pm2 logs 3rn-ativos-api --lines 80 --nostream',
    risk: 'low',
    autoExecutable: true,
    description: 'Ação apenas de leitura. Consulta logs recentes do almoxarifado.',
  },

  restart_almoxarifado: {
    label: 'Reiniciar sistema de almoxarifado',
    command: 'pm2 restart 3rn-ativos-api --update-env',
    risk: 'medium',
    autoExecutable: false,
    description: 'Reinicia aplicação. Pode interromper usuários por alguns segundos.',
  },

  restart_backend: {
    label: 'Reiniciar backend MCP SRE',
    command: 'pm2 restart mcp-sre-backend --update-env',
    risk: 'medium',
    autoExecutable: false,
    description: 'Reinicia o backend do próprio monitoramento.',
  },

  restart_frontend: {
    label: 'Reiniciar frontend MCP SRE',
    command: 'pm2 restart mcp-sre-frontend --update-env',
    risk: 'medium',
    autoExecutable: false,
    description: 'Reinicia o frontend do painel.',
  },

  restart_nginx: {
    label: 'Reiniciar Nginx',
    command: 'systemctl restart nginx',
    risk: 'medium',
    autoExecutable: false,
    description: 'Reinicia o servidor web. Pode afetar sites no mesmo servidor.',
  },

  fix_pm2_root: {
    label: 'Reativar serviço pm2-root',
    command: 'systemctl enable pm2-root && systemctl restart pm2-root && pm2 save',
    risk: 'high',
    autoExecutable: false,
    description: 'Altera serviço de inicialização do PM2. Exige aprovação humana.',
  },
};

function round(value, decimals = 1) {
  const factor = Math.pow(10, decimals);
  return Math.round(Number(value || 0) * factor) / factor;
}

function nowIso() {
  return new Date().toISOString();
}

async function prometheusFetch(path) {
  const url = `${PROMETHEUS_URL}${path}`;

  const response = await fetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(7000),
  });

  const data = await response.json();

  if (!response.ok || data.status !== 'success') {
    throw new Error(data?.error || data?.errorType || `Erro ao consultar Prometheus: ${url}`);
  }

  return data.data;
}

async function prometheusQuery(query) {
  return prometheusFetch(`/api/v1/query?query=${encodeURIComponent(query)}`);
}

async function prometheusRangeQuery(query, start, end, step = '30s') {
  const params = new URLSearchParams({
    query,
    start: String(start),
    end: String(end),
    step: String(step),
  });

  return prometheusFetch(`/api/v1/query_range?${params.toString()}`);
}

function prometheusScalar(data) {
  const result = data?.result || [];
  if (!result.length || !result[0].value || result[0].value.length < 2) {
    return null;
  }

  const value = Number(result[0].value[1]);
  return Number.isFinite(value) ? value : null;
}

async function getPrometheusMetrics() {
  const queries = {
    cpu: '100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[2m])) * 100)',
    ram: '100 * (1 - (node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))',
    disk: '100 * (1 - (node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}))',
    uptimeSeconds: 'node_time_seconds - node_boot_time_seconds',
    load1: 'node_load1',
  };

  const entries = await Promise.all(
    Object.entries(queries).map(async ([key, query]) => {
      const data = await prometheusQuery(query);
      return [key, prometheusScalar(data)];
    })
  );

  const values = Object.fromEntries(entries);

  return {
    cpu: round(values.cpu),
    ram: round(values.ram),
    disk: round(values.disk),
    uptimeSeconds: values.uptimeSeconds ? Math.round(values.uptimeSeconds) : null,
    load1: values.load1 !== null ? round(values.load1, 2) : null,
    source: 'prometheus',
    prometheusUrl: PROMETHEUS_URL,
    timestamp: nowIso(),
  };
}

async function getPrometheusTargets() {
  const data = await prometheusFetch('/api/v1/targets');

  return (data.activeTargets || []).map((target) => ({
    job: target.labels?.job,
    instance: target.labels?.instance,
    health: target.health,
    scrapeUrl: target.scrapeUrl,
    lastScrape: target.lastScrape,
    lastError: target.lastError || '',
  }));
}

async function getPrometheusRules() {
  const data = await prometheusFetch('/api/v1/rules');

  return (data.groups || []).map((group) => ({
    name: group.name,
    file: group.file,
    rules: (group.rules || []).map((rule) => ({
      name: rule.name || rule.alert,
      type: rule.type,
      state: rule.state || 'unknown',
      query: rule.query,
      duration: rule.duration,
      labels: rule.labels || {},
      annotations: rule.annotations || {},
    })),
  }));
}

async function getPrometheusAlerts() {
  const data = await prometheusFetch('/api/v1/alerts');

  return (data.alerts || []).map((alert) => ({
    state: alert.state,
    name: alert.labels?.alertname,
    severity: alert.labels?.severity,
    service: alert.labels?.service,
    summary: alert.annotations?.summary,
    description: alert.annotations?.description,
    activeAt: alert.activeAt,
    labels: alert.labels || {},
    annotations: alert.annotations || {},
  }));
}

async function getPrometheusSnapshot() {
  const [metrics, targets, rules, prometheusAlerts] = await Promise.all([
    getPrometheusMetrics(),
    getPrometheusTargets(),
    getPrometheusRules(),
    getPrometheusAlerts(),
  ]);

  return {
    url: PROMETHEUS_URL,
    metrics,
    targets,
    rules,
    alerts: prometheusAlerts,
    updatedAt: nowIso(),
  };
}

function extractToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  return null;
}

function isAdmin(user) {
  return user?.role === 'admin';
}

async function getProfileByUserId(userId, fallbackEmail = '') {
  if (!supabase || !userId) return null;

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id,email,username,full_name,role,active')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      console.error('[Supabase profiles] erro:', error.message);
      return null;
    }

    if (!data) {
      return {
        id: userId,
        email: fallbackEmail,
        username: fallbackEmail || 'usuario',
        name: fallbackEmail || 'Usuário',
        role: 'viewer',
        active: true,
      };
    }

    return {
      id: data.id,
      email: data.email || fallbackEmail,
      username: data.username || data.email || fallbackEmail,
      name: data.full_name || data.username || data.email || fallbackEmail,
      role: data.role || 'viewer',
      active: data.active !== false,
    };
  } catch (error) {
    console.error('[getProfileByUserId] erro:', error.message);
    return null;
  }
}

async function requireAuth(req, res, next) {
  try {
    const token = extractToken(req);

    if (!token) return res.status(401).json({ error: 'Token não informado.' });

    if (AUTH_PROVIDER === 'supabase') {
      const { data, error } = await supabase.auth.getUser(token);

      if (error || !data?.user) {
        return res.status(401).json({ error: 'Token inválido ou expirado.' });
      }

      const profile = await getProfileByUserId(data.user.id, data.user.email);

      if (!profile || profile.active === false) {
        return res.status(403).json({ error: 'Usuário sem perfil ativo.' });
      }

      req.user = profile;
      return next();
    }

    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    return next();
  } catch (_error) {
    return res.status(401).json({ error: 'Não autorizado.' });
  }
}

function requireAdmin(req, res, next) {
  if (!isAdmin(req.user)) {
    return res.status(403).json({
      error: 'Apenas administradores podem executar ações corretivas.',
    });
  }

  return next();
}

async function readCpuStat() {
  const content = await fs.readFile('/proc/stat', 'utf8');
  const line = content.split('\n')[0];
  const parts = line.trim().split(/\s+/).slice(1).map(Number);

  const idle = parts[3] + (parts[4] || 0);
  const total = parts.reduce((sum, value) => sum + value, 0);

  return { idle, total };
}

async function getCpuUsage() {
  try {
    const start = await readCpuStat();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const end = await readCpuStat();

    const idleDiff = end.idle - start.idle;
    const totalDiff = end.total - start.total;

    if (totalDiff <= 0) return 0;

    const usage = 100 * (1 - idleDiff / totalDiff);
    return round(Math.max(0, Math.min(100, usage)));
  } catch (error) {
    console.error('[CPU] erro:', error.message);
    return 0;
  }
}

async function getRamUsage() {
  try {
    const content = await fs.readFile('/proc/meminfo', 'utf8');

    const getValue = (key) => {
      const match = content.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'));
      return match ? Number(match[1]) : 0;
    };

    const total = getValue('MemTotal');
    const available = getValue('MemAvailable');

    if (!total) return 0;

    const used = total - available;
    return round((used / total) * 100);
  } catch (error) {
    console.error('[RAM] erro:', error.message);
    return 0;
  }
}

async function getDiskUsage() {
  try {
    const { stdout } = await execAsync('df -P /');
    const lines = stdout.trim().split('\n');

    if (lines.length < 2) return 0;

    const parts = lines[1].trim().split(/\s+/);
    const percentText = parts[4] || '0%';

    return round(Number(percentText.replace('%', '')));
  } catch (error) {
    console.error('[DISCO] erro:', error.message);
    return 0;
  }
}

async function getServiceStatus(serviceName) {
  try {
    const { stdout } = await execAsync(`systemctl is-active ${serviceName}`);
    const status = stdout.trim();

    return {
      name: serviceName,
      label: serviceName,
      type: 'systemd',
      status,
      online: status === 'active',
      updatedAt: nowIso(),
    };
  } catch (_error) {
    return {
      name: serviceName,
      label: serviceName,
      type: 'systemd',
      status: 'inactive',
      online: false,
      updatedAt: nowIso(),
    };
  }
}

async function checkHttpUrl(url) {
  try {
    const startedAt = Date.now();

    const response = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
    });

    const responseTimeMs = Date.now() - startedAt;

    return {
      reachable: response.status < 500,
      statusCode: response.status,
      responseTimeMs,
    };
  } catch (error) {
    return {
      reachable: false,
      statusCode: null,
      responseTimeMs: null,
      error: error.message,
    };
  }
}

async function getPm2AppsStatus() {
  try {
    const { stdout } = await execAsync('pm2 jlist');
    const processes = JSON.parse(stdout);

    const result = [];

    for (const appItem of monitoredPm2Apps) {
      const process = processes.find((p) => p.name === appItem.name);
      const http = appItem.url ? await checkHttpUrl(appItem.url) : null;
      const health = appItem.healthUrl ? await checkHttpUrl(appItem.healthUrl) : null;

      if (!process) {
        result.push({
          name: appItem.name,
          label: appItem.label,
          type: appItem.type,
          status: 'not_found',
          online: false,
          pm2Online: false,
          httpOnline: http?.reachable || false,
          healthOnline: health?.reachable || false,
          url: appItem.url,
          healthUrl: appItem.healthUrl,
          port: appItem.port,
          http,
          health,
          updatedAt: nowIso(),
        });
        continue;
      }

      const pm2Status = process.pm2_env?.status || 'unknown';
      const pm2Online = pm2Status === 'online';
      const httpOnline = http ? http.reachable : true;

      /*
        Observação:
        HTTP 404 em "/" pode significar apenas rota inexistente, não necessariamente aplicação fora.
        Por isso consideramos reachable=true quando status < 500.
        Se existir /health e retornar erro, a IA recebe esse contexto para diferenciar.
      */
      result.push({
        name: appItem.name,
        label: appItem.label,
        type: appItem.type,
        status: pm2Online && httpOnline ? 'online' : pm2Status,
        online: pm2Online && httpOnline,
        pm2Online,
        httpOnline,
        healthOnline: health?.reachable || false,
        cpu: process.monit?.cpu || 0,
        memory: process.monit?.memory || 0,
        memoryMb: round((process.monit?.memory || 0) / 1024 / 1024),
        url: appItem.url,
        healthUrl: appItem.healthUrl,
        port: appItem.port,
        http,
        health,
        updatedAt: nowIso(),
      });
    }

    return result;
  } catch (error) {
    return monitoredPm2Apps.map((appItem) => ({
      name: appItem.name,
      label: appItem.label,
      type: appItem.type,
      status: 'error',
      online: false,
      error: error.message,
      url: appItem.url,
      healthUrl: appItem.healthUrl,
      port: appItem.port,
      updatedAt: nowIso(),
    }));
  }
}

async function getSystemServices() {
  const result = [];

  for (const serviceName of serviceNames) {
    const service = await getServiceStatus(serviceName);
    result.push(service);
  }

  return result;
}

async function getServices() {
  const [systemServices, pm2Apps] = await Promise.all([
    getSystemServices(),
    getPm2AppsStatus(),
  ]);

  return [...systemServices, ...pm2Apps];
}

function buildAlerts(metrics, services) {
  const generated = [];

  if (metrics.cpu >= 85) {
    generated.push({
      id: `cpu-${Date.now()}`,
      title: 'Uso alto de CPU',
      message: `CPU em ${metrics.cpu}%`,
      severity: metrics.cpu >= 95 ? 'CRITICAL' : 'HIGH',
      source: 'system',
      suggestedLowRiskAction: 'check_pm2_status',
      createdAt: nowIso(),
    });
  }

  if (metrics.ram >= 85) {
    generated.push({
      id: `ram-${Date.now()}`,
      title: 'Uso alto de memória RAM',
      message: `RAM em ${metrics.ram}%`,
      severity: metrics.ram >= 95 ? 'CRITICAL' : 'HIGH',
      source: 'system',
      suggestedLowRiskAction: 'check_memory',
      createdAt: nowIso(),
    });
  }

  if (metrics.disk >= 85) {
    generated.push({
      id: `disk-${Date.now()}`,
      title: 'Uso alto de disco',
      message: `Disco em ${metrics.disk}%`,
      severity: metrics.disk >= 95 ? 'CRITICAL' : 'HIGH',
      source: 'system',
      suggestedLowRiskAction: 'check_disk',
      createdAt: nowIso(),
    });
  }

  for (const service of services) {
    if (!service.online) {
      generated.push({
        id: `service-${service.name}-${Date.now()}`,
        title: `Serviço offline: ${service.label || service.name}`,
        message: `O serviço ${service.label || service.name} está com status ${service.status}.`,
        severity: ['nginx', 'pm2-root', 'ssh', '3rn-ativos-api'].includes(service.name)
          ? 'HIGH'
          : 'MEDIUM',
        source: service.type || 'service',
        serviceName: service.name,
        suggestedLowRiskAction: service.name === '3rn-ativos-api'
          ? 'check_almoxarifado_status'
          : 'check_pm2_status',
        createdAt: nowIso(),
      });
    }

    if (service.type === 'pm2-app' && service.http?.statusCode === 404) {
      generated.push({
        id: `http-404-${service.name}-${Date.now()}`,
        title: `Health check inadequado: ${service.label || service.name}`,
        message: `A aplicação ${service.label || service.name} respondeu HTTP 404 na URL ${service.url}. Isso pode indicar rota inexistente, não necessariamente indisponibilidade.`,
        severity: 'WARNING',
        source: service.type,
        serviceName: service.name,
        suggestedLowRiskAction: 'check_almoxarifado_health',
        createdAt: nowIso(),
      });
    }

    if (service.type === 'pm2-app' && service.health && service.health.statusCode && service.health.statusCode >= 500) {
      generated.push({
        id: `health-5xx-${service.name}-${Date.now()}`,
        title: `Health check com erro: ${service.label || service.name}`,
        message: `A rota health da aplicação retornou HTTP ${service.health.statusCode}.`,
        severity: 'HIGH',
        source: service.type,
        serviceName: service.name,
        suggestedLowRiskAction: 'check_almoxarifado_logs',
        createdAt: nowIso(),
      });
    }
  }

  return generated;
}

async function collectSnapshot() {
  const [localCpu, localRam, localDisk, services] = await Promise.all([
    getCpuUsage(),
    getRamUsage(),
    getDiskUsage(),
    getServices(),
  ]);

  let metrics = {
    cpu: localCpu,
    ram: localRam,
    disk: localDisk,
    source: 'local',
    timestamp: nowIso(),
  };

  if (METRICS_PROVIDER === 'prometheus') {
    try {
      const prometheusMetrics = await getPrometheusMetrics();
      metrics = {
        ...prometheusMetrics,
        fallback: false,
      };
    } catch (error) {
      console.error('[PROMETHEUS] fallback para métricas locais:', error.message);
      metrics = {
        ...metrics,
        fallback: true,
        prometheusError: error.message,
      };
    }
  }

  const generatedAlerts = buildAlerts(metrics, services);

  if (METRICS_PROVIDER === 'prometheus') {
    try {
      const prometheusAlerts = await getPrometheusAlerts();

      for (const prometheusAlert of prometheusAlerts) {
        generatedAlerts.push({
          id: `prometheus-${prometheusAlert.name}-${Date.now()}`,
          title: prometheusAlert.summary || prometheusAlert.name || 'Alerta Prometheus',
          message: prometheusAlert.description || prometheusAlert.summary || 'Alerta gerado pelo Prometheus.',
          severity: String(prometheusAlert.severity || 'warning').toUpperCase(),
          source: 'prometheus',
          serviceName: prometheusAlert.service || prometheusAlert.name,
          prometheus: prometheusAlert,
          createdAt: nowIso(),
        });
      }
    } catch (error) {
      console.error('[PROMETHEUS ALERTS] erro:', error.message);
    }
  }

  alerts = generatedAlerts;

  metricsHistory.push({
    time: new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    timestamp: metrics.timestamp,
    cpu: metrics.cpu,
    ram: metrics.ram,
    disk: metrics.disk,
    source: metrics.source,
    load1: metrics.load1,
    uptimeSeconds: metrics.uptimeSeconds,
  });

  if (metricsHistory.length > 60) {
    metricsHistory = metricsHistory.slice(-60);
  }

  return {
    metrics,
    services,
    alerts,
    history: metricsHistory,
  };
}

function buildSreSystemPrompt(snapshot, user) {
  return `
Você é um assistente técnico SRE/DevOps integrado ao painel MCP SRE.
Responda sempre em português do Brasil.

Seu papel:
- Diagnosticar problemas em VPS Debian.
- Explicar falhas de PM2, Nginx, Node.js, Supabase, serviços Linux e aplicações web.
- Analisar métricas de CPU, RAM, disco, serviços, alertas e aplicações PM2.
- Sugerir ações corretivas seguras.
- Diferenciar diagnóstico, correção assistida e correção automática.
- Não inventar logs que não foram fornecidos.
- Não sugerir comandos destrutivos.
- Para correção automática ou assistida, sugira apenas uma ação existente em allowedActions.

Níveis de operação do sistema:
- Nível 1: somente diagnóstico. A IA explica o problema e não executa ação.
- Nível 2: correção assistida. A IA sugere ação, mas o administrador precisa aprovar.
- Nível 3: autonomia controlada. A IA pode executar automaticamente somente ações de baixo risco e somente se autoExecutable=true. Ações médias e altas exigem aprovação.

Ambiente:
- Sistema principal: MCP SRE
- Sistema monitorado adicional: Sistema Almoxarifado 3RN
- Processo PM2 do almoxarifado: 3rn-ativos-api
- Porta do almoxarifado: 3001
- Usuário logado: ${user?.email || user?.username || 'desconhecido'}
- Perfil: ${user?.role || 'não informado'}
- Nível de automação ativo: ${AUTOMATION_LEVEL}

Métricas atuais:
- Fonte das métricas: ${snapshot.metrics.source || 'local'}
- CPU: ${snapshot.metrics.cpu}%
- RAM: ${snapshot.metrics.ram}%
- Disco: ${snapshot.metrics.disk}%
- Load average 1m: ${snapshot.metrics.load1 ?? 'não informado'}
- Uptime em segundos: ${snapshot.metrics.uptimeSeconds ?? 'não informado'}

Serviços monitorados:
${snapshot.services.map((s) => `- ${s.label || s.name}: status=${s.status} | online=${s.online} | tipo=${s.type || 'systemd'} | pm2Online=${s.pm2Online ?? 'n/a'} | httpOnline=${s.httpOnline ?? 'n/a'} | httpStatus=${s.http?.statusCode ?? 'n/a'} | healthStatus=${s.health?.statusCode ?? 'n/a'} | porta=${s.port ?? 'n/a'} | url=${s.url ?? 'n/a'}`).join('\n')}

Alertas atuais:
${snapshot.alerts.length ? snapshot.alerts.map((a) => `- ${a.severity}: ${a.title} - ${a.message}`).join('\n') : '- Nenhum alerta no momento.'}

Ações seguras permitidas:
${Object.entries(allowedActions).map(([key, value]) => `- ${key}: ${value.label} | risco=${value.risk} | autoExecutable=${value.autoExecutable}`).join('\n')}

Regras de diagnóstico:
- Antes de sugerir reinicialização, verifique se o problema é realmente indisponibilidade.
- Se o processo PM2 estiver online e o HTTP retornar 404, classifique como rota inválida ou health check mal configurado, não como serviço offline.
- Sugira reiniciar somente quando PM2 estiver offline, HTTP não responder, houver erro 5xx ou logs indicarem travamento.
- Se o HTTP responder 404, recomende criar ou testar uma rota /health.
- Diferencie processo online, porta aberta, API respondendo, rota inexistente e aplicação realmente indisponível.

Regras de segurança:
- A IA nunca executa comandos livres.
- A IA apenas escolhe uma ação pelo nome.
- O backend valida se a ação existe em allowedActions.
- No nível 3, somente ações com risk=low e autoExecutable=true podem ser executadas automaticamente.
- Ações medium ou high sempre exigem aprovação humana.
`;
}

function extractOpenAIText(data) {
  if (data?.output_text) return data.output_text;

  const parts = [];

  if (Array.isArray(data?.output)) {
    for (const item of data.output) {
      if (Array.isArray(item.content)) {
        for (const content of item.content) {
          if (content.text) parts.push(content.text);
          if (content.type === 'output_text' && content.text) parts.push(content.text);
        }
      }
    }
  }

  return parts.join('\n').trim();
}

async function callOpenAI(systemPrompt, userMessage) {
  if (!OPENAI_API_KEY) throw new Error('OPENAI_API_KEY não configurada no .env.');

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      instructions: systemPrompt,
      input: userMessage,
      max_output_tokens: 900,
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error?.message || 'Erro desconhecido na OpenAI API.');
  }

  return extractOpenAIText(data) || 'A OpenAI respondeu, mas não retornou texto.';
}

async function callGroq(systemPrompt, userMessage) {
  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY não configurada no .env.');

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${GROQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.2,
      max_tokens: 900,
      messages: [
        {
          role: 'system',
          content: systemPrompt,
        },
        {
          role: 'user',
          content: userMessage,
        },
      ],
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error?.message || 'Erro desconhecido na Groq API.');
  }

  return data?.choices?.[0]?.message?.content || 'A Groq respondeu, mas não retornou texto.';
}

async function callAI(systemPrompt, userMessage) {
  if (AI_PROVIDER === 'openai') return callOpenAI(systemPrompt, userMessage);
  if (AI_PROVIDER === 'groq') return callGroq(systemPrompt, userMessage);
  if (OPENAI_API_KEY) return callOpenAI(systemPrompt, userMessage);
  if (GROQ_API_KEY) return callGroq(systemPrompt, userMessage);

  throw new Error('Nenhum provedor de IA configurado. Configure OPENAI_API_KEY ou GROQ_API_KEY.');
}

function parseJsonFromText(text) {
  try {
    return JSON.parse(text);
  } catch (_error) {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;

    try {
      return JSON.parse(match[0]);
    } catch (_error2) {
      return null;
    }
  }
}

function normalizeAiDiagnosis(parsed, rawText) {
  if (!parsed) {
    return {
      diagnosis: rawText,
      impact: 'A IA retornou texto livre. Revise manualmente antes de agir.',
      suggestedAction: null,
      requiresApproval: true,
      confidence: 'baixa',
      recommendedNextStep: 'diagnose_first',
      riskLevel: 'unknown',
      reason: 'Resposta não veio em JSON válido.',
    };
  }

  const actionKey = parsed.suggestedAction || null;
  const action = actionKey ? allowedActions[actionKey] : null;

  if (actionKey && !action) {
    return {
      ...parsed,
      suggestedAction: null,
      requiresApproval: true,
      confidence: parsed.confidence || 'baixa',
      recommendedNextStep: 'diagnose_first',
      riskLevel: 'blocked',
      reason: 'A IA sugeriu uma ação fora da lista permitida. A sugestão foi bloqueada pelo backend.',
    };
  }

  const riskLevel = action?.risk || parsed.riskLevel || 'none';
  const canAutoExecute = Boolean(action && action.risk === 'low' && action.autoExecutable === true);

  return {
    diagnosis: parsed.diagnosis || 'Diagnóstico não informado.',
    impact: parsed.impact || 'Impacto não informado.',
    suggestedAction: actionKey,
    requiresApproval: parsed.requiresApproval !== false,
    confidence: parsed.confidence || 'media',
    recommendedNextStep: parsed.recommendedNextStep || 'diagnose_first',
    riskLevel,
    canAutoExecute,
    reason: parsed.reason || 'Motivo não informado.',
    commandsToInspect: Array.isArray(parsed.commandsToInspect) ? parsed.commandsToInspect : [],
  };
}

async function executeAllowedAction(actionKey, executedBy = 'system') {
  const action = allowedActions[actionKey];

  if (!action) throw new Error('Ação não permitida.');

  const { stdout, stderr, outputTruncated } = await maintenance.action(action.command, {
    maxBuffer: 1024 * 1024,
    actionKey,
  });

  const record = {
    id: `action-${Date.now()}`,
    action: actionKey,
    label: action.label,
    command: action.command,
    risk: action.risk,
    autoExecutable: action.autoExecutable,
    stdout,
    stderr,
    outputTruncated,
    executedBy,
    executedAt: nowIso(),
  };

  actionHistory.unshift(record);

  if (actionHistory.length > 100) {
    actionHistory = actionHistory.slice(0, 100);
  }

  return record;
}

function cleanupAlertDedup() {
  const now = Date.now();
  for (const [key, timestamp] of lastAnalyzedAlertKeys.entries()) {
    if (now - timestamp > ALERT_DEDUP_TTL_MS) {
      lastAnalyzedAlertKeys.delete(key);
    }
  }
}

function getAlertKey(alert) {
  return `${alert.source || 'unknown'}|${alert.serviceName || alert.title}|${alert.severity}|${alert.message}`;
}

async function analyzeAlertWithAI(alert, snapshot, user = null) {
  const systemPrompt = buildSreSystemPrompt(snapshot, user || {
    email: 'auto-monitor@mcp-sre.local',
    username: 'auto-monitor',
    role: 'system',
  });

  const userPrompt = `
Analise este alerta operacional e retorne somente JSON válido, sem markdown.
Não escreva explicações fora do JSON.
Não use bloco de código.
Não use texto antes ou depois do JSON.
A resposta precisa começar com { e terminar com }.

Alerta:
- Título: ${alert.title}
- Mensagem: ${alert.message}
- Serviço: ${alert.serviceName || 'não informado'}
- Severidade: ${alert.severity}
- Fonte: ${alert.source || 'não informado'}
- Ação inicial sugerida pelo monitor: ${alert.suggestedLowRiskAction || 'não informado'}

Nível de automação ativo: ${AUTOMATION_LEVEL}

Formato obrigatório:
{
  "diagnosis": "diagnóstico objetivo",
  "impact": "impacto operacional",
  "suggestedAction": "uma chave de allowedActions ou null",
  "requiresApproval": true,
  "confidence": "alta | media | baixa",
  "recommendedNextStep": "diagnose_first | execute_action",
  "riskLevel": "low | medium | high | none",
  "reason": "motivo da recomendação",
  "commandsToInspect": ["comando seguro para diagnóstico"]
}

Regras:
- suggestedAction deve ser uma destas chaves: ${Object.keys(allowedActions).join(', ')}
- Se não tiver certeza, use null.
- Não crie comandos destrutivos.
- Não invente logs.
- Para HTTP 404 com PM2 online, prefira uma ação de diagnóstico como check_almoxarifado_health ou check_almoxarifado_logs.
- Para serviço PM2 offline ou HTTP sem resposta, pode sugerir restart_almoxarifado, mas isso exige aprovação.
`;

  const aiText = await callAI(systemPrompt, userPrompt);
  const parsed = parseJsonFromText(aiText);
  const diagnosis = normalizeAiDiagnosis(parsed, aiText);

  return {
    raw: aiText,
    diagnosis,
  };
}

function shouldAutoExecute(diagnosis) {
  if (AUTOMATION_LEVEL !== 3) return false;
  if (!diagnosis?.suggestedAction) return false;

  const action = allowedActions[diagnosis.suggestedAction];
  if (!action) return false;

  return action.risk === 'low' && action.autoExecutable === true;
}

async function runAutoMonitor() {
  if (!AUTO_MONITOR_ENABLED) return;

  try {
    cleanupAlertDedup();

    const snapshot = await collectSnapshot();

    if (!snapshot.alerts || snapshot.alerts.length === 0) return;

    for (const alert of snapshot.alerts) {
      if (maintenance.isPaused()) break;
      const alertKey = getAlertKey(alert);

      if (lastAnalyzedAlertKeys.has(alertKey)) {
        continue;
      }

      lastAnalyzedAlertKeys.set(alertKey, Date.now());

      const analyzed = await analyzeAlertWithAI(alert, snapshot);

      const incident = {
        id: `incident-${Date.now()}`,
        alert,
        aiRaw: analyzed.raw,
        diagnosis: analyzed.diagnosis,
        automationLevel: AUTOMATION_LEVEL,
        status: 'diagnosed',
        createdAt: nowIso(),
        autoExecution: null,
      };

      if (AUTOMATION_LEVEL === 1) {
        incident.status = 'diagnosed_only';
      }

      if (AUTOMATION_LEVEL === 2) {
        incident.status = analyzed.diagnosis.suggestedAction
          ? 'pending_approval'
          : 'diagnosed_only';
      }

      if (AUTOMATION_LEVEL === 3) {
        if (shouldAutoExecute(analyzed.diagnosis)) {
          try {
            const actionResult = await executeAllowedAction(
              analyzed.diagnosis.suggestedAction,
              'auto-monitor'
            );

            incident.status = 'auto_executed_low_risk';
            incident.autoExecution = {
              success: true,
              result: actionResult,
            };
          } catch (error) {
            incident.status = maintenance.isAdmissionError(error) ? 'pending_approval' : 'auto_execution_failed';
            incident.autoExecution = {
              success: false,
              notStarted: maintenance.isAdmissionError(error),
              error: error.message,
            };
          }
        } else {
          incident.status = analyzed.diagnosis.suggestedAction
            ? 'pending_approval'
            : 'diagnosed_only';
        }
      }

      aiIncidentHistory.unshift(incident);

      if (aiIncidentHistory.length > 100) {
        aiIncidentHistory = aiIncidentHistory.slice(0, 100);
      }

      saveIncidentHistoryToDisk().catch((error) => {
        console.error('[INCIDENTS] erro ao persistir incidente:', error.message);
      });

      console.log(`[AUTO MONITOR] Incidente ${incident.id} criado com status ${incident.status}`);
    }
  } catch (error) {
    console.error('[AUTO MONITOR] erro:', error.message);
  }
}

async function handleMetrics(_req, res) {
  try {
    const snapshot = await collectSnapshot();
    return res.json(snapshot.metrics);
  } catch (error) {
    console.error('[GET metrics] erro:', error.message);
    return res.status(500).json({ error: 'Erro ao coletar métricas.' });
  }
}

function handleMetricsHistory(_req, res) {
  return res.json({ history: metricsHistory });
}

async function handleServices(_req, res) {
  try {
    const services = await getServices();
    return res.json({ services });
  } catch (error) {
    console.error('[GET services] erro:', error.message);
    return res.status(500).json({ error: 'Erro ao consultar serviços.' });
  }
}

function handleAlerts(_req, res) {
  return res.json({ alerts });
}

function handleActionsList(_req, res) {
  const actions = Object.entries(allowedActions).map(([key, value]) => ({
    key,
    label: value.label,
    risk: value.risk,
    autoExecutable: value.autoExecutable,
    description: value.description,
  }));

  return res.json({
    automationLevel: AUTOMATION_LEVEL,
    autoMonitorEnabled: AUTO_MONITOR_ENABLED,
    actions,
  });
}

function handleActionHistory(_req, res) {
  return res.json({ history: actionHistory });
}

async function handlePrometheusMetrics(_req, res) {
  try {
    const metrics = await getPrometheusMetrics();
    return res.json({ success: true, provider: 'prometheus', metrics });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Erro ao consultar métricas do Prometheus.',
      details: error.message,
    });
  }
}

async function handlePrometheusTargets(_req, res) {
  try {
    const targets = await getPrometheusTargets();
    return res.json({ success: true, provider: 'prometheus', targets });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Erro ao consultar targets do Prometheus.',
      details: error.message,
    });
  }
}

async function handlePrometheusAlerts(_req, res) {
  try {
    const prometheusAlerts = await getPrometheusAlerts();
    return res.json({ success: true, provider: 'prometheus', alerts: prometheusAlerts });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Erro ao consultar alertas do Prometheus.',
      details: error.message,
    });
  }
}

async function handlePrometheusRules(_req, res) {
  try {
    const rules = await getPrometheusRules();
    return res.json({ success: true, provider: 'prometheus', rules });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Erro ao consultar regras do Prometheus.',
      details: error.message,
    });
  }
}

async function handlePrometheusSnapshot(_req, res) {
  try {
    const snapshot = await getPrometheusSnapshot();
    return res.json({ success: true, provider: 'prometheus', snapshot });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Erro ao consultar snapshot do Prometheus.',
      details: error.message,
    });
  }
}

async function handlePrometheusQuery(req, res) {
  try {
    const query = req.query.query || req.body?.query;

    if (!query) {
      return res.status(400).json({ error: 'Informe a query PromQL.' });
    }

    const data = await prometheusQuery(query);
    return res.json({ success: true, provider: 'prometheus', query, data });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Erro ao executar query PromQL.',
      details: error.message,
    });
  }
}

async function handlePrometheusHistory(req, res) {
  try {
    const minutes = Math.min(Number(req.query.minutes || req.body?.minutes || 30), 360);
    const step = req.query.step || req.body?.step || '30s';
    const end = Math.floor(Date.now() / 1000);
    const start = end - minutes * 60;

    const queries = {
      cpu: '100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[2m])) * 100)',
      ram: '100 * (1 - (node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes))',
      disk: '100 * (1 - (node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}))',
      load1: 'node_load1',
    };

    const seriesEntries = await Promise.all(
      Object.entries(queries).map(async ([key, query]) => {
        const data = await prometheusRangeQuery(query, start, end, step);
        const values = data?.result?.[0]?.values || [];
        return [
          key,
          values.map(([timestamp, value]) => ({
            timestamp: new Date(Number(timestamp) * 1000).toISOString(),
            value: round(Number(value), key === 'load1' ? 2 : 1),
          })),
        ];
      })
    );

    return res.json({
      success: true,
      provider: 'prometheus',
      range: { minutes, step, start: new Date(start * 1000).toISOString(), end: new Date(end * 1000).toISOString() },
      series: Object.fromEntries(seriesEntries),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Erro ao consultar histórico do Prometheus.',
      details: error.message,
    });
  }
}

function promLabel(value) {
  return String(value || 'unknown')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, ' ');
}

async function handlePrometheusTextMetrics(_req, res) {
  try {
    const snapshot = await collectSnapshot();
    const lines = [];

    lines.push('# HELP mcp_sre_cpu_usage_percent Uso atual de CPU em percentual');
    lines.push('# TYPE mcp_sre_cpu_usage_percent gauge');
    lines.push(`mcp_sre_cpu_usage_percent ${Number(snapshot.metrics.cpu || 0)}`);

    lines.push('# HELP mcp_sre_ram_usage_percent Uso atual de memoria RAM em percentual');
    lines.push('# TYPE mcp_sre_ram_usage_percent gauge');
    lines.push(`mcp_sre_ram_usage_percent ${Number(snapshot.metrics.ram || 0)}`);

    lines.push('# HELP mcp_sre_disk_usage_percent Uso atual do disco raiz em percentual');
    lines.push('# TYPE mcp_sre_disk_usage_percent gauge');
    lines.push(`mcp_sre_disk_usage_percent ${Number(snapshot.metrics.disk || 0)}`);

    lines.push('# HELP mcp_sre_service_online Status dos servicos monitorados pelo MCP SRE');
    lines.push('# TYPE mcp_sre_service_online gauge');
    for (const service of snapshot.services || []) {
      const name = promLabel(service.name);
      const type = promLabel(service.type);
      const label = promLabel(service.label || service.name);
      lines.push(`mcp_sre_service_online{name="${name}",type="${type}",label="${label}"} ${service.online ? 1 : 0}`);
    }

    lines.push('# HELP mcp_sre_alerts_total Quantidade de alertas ativos calculados pelo MCP SRE');
    lines.push('# TYPE mcp_sre_alerts_total gauge');
    lines.push(`mcp_sre_alerts_total ${Array.isArray(snapshot.alerts) ? snapshot.alerts.length : 0}`);

    lines.push('# HELP mcp_sre_automation_level Nivel de automacao atual do MCP SRE');
    lines.push('# TYPE mcp_sre_automation_level gauge');
    lines.push(`mcp_sre_automation_level ${AUTOMATION_LEVEL}`);

    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    return res.send(lines.join('\n') + '\n');
  } catch (error) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(500).send(`# erro ao gerar metricas do MCP SRE: ${error.message}\n`);
  }
}

function handleIncidents(_req, res) {
  return res.json({
    automationLevel: AUTOMATION_LEVEL,
    autoMonitorEnabled: AUTO_MONITOR_ENABLED,
    intervalMs: AUTO_MONITOR_INTERVAL_MS,
    incidents: aiIncidentHistory,
  });
}

function findIncidentById(incidentId) {
  return aiIncidentHistory.find((item) => item.id === incidentId);
}

async function handleResolveIncident(req, res) {
  try {
    const incident = findIncidentById(req.params.id);

    if (!incident) {
      return res.status(404).json({
        success: false,
        error: 'Incidente não encontrado.',
      });
    }

    incident.status = 'resolved';
    incident.resolvedAt = nowIso();
    incident.resolvedBy = req.user?.email || req.user?.username || 'unknown';
    incident.resolutionNote = req.body?.note || 'Marcado como resolvido manualmente.';

    await saveIncidentHistoryToDisk();

    return res.json({
      success: true,
      message: 'Incidente marcado como resolvido.',
      incident,
    });
  } catch (error) {
    console.error('[resolve incident] erro:', error.message);
    return res.status(500).json({
      success: false,
      error: 'Erro ao resolver incidente.',
    });
  }
}

async function handleIgnoreIncident(req, res) {
  try {
    const incident = findIncidentById(req.params.id);

    if (!incident) {
      return res.status(404).json({
        success: false,
        error: 'Incidente não encontrado.',
      });
    }

    incident.status = 'ignored';
    incident.ignoredAt = nowIso();
    incident.ignoredBy = req.user?.email || req.user?.username || 'unknown';
    incident.ignoreReason = req.body?.reason || 'Ignorado manualmente.';

    await saveIncidentHistoryToDisk();

    return res.json({
      success: true,
      message: 'Incidente ignorado.',
      incident,
    });
  } catch (error) {
    console.error('[ignore incident] erro:', error.message);
    return res.status(500).json({
      success: false,
      error: 'Erro ao ignorar incidente.',
    });
  }
}

async function handleRediagnoseIncident(req, res) {
  try {
    const incident = findIncidentById(req.params.id);

    if (!incident) {
      return res.status(404).json({
        success: false,
        error: 'Incidente não encontrado.',
      });
    }

    const snapshot = await collectSnapshot();
    const analyzed = await analyzeAlertWithAI(incident.alert, snapshot, req.user);

    incident.aiRaw = analyzed.raw;
    incident.diagnosis = analyzed.diagnosis;
    incident.rediagnosedAt = nowIso();
    incident.rediagnosedBy = req.user?.email || req.user?.username || 'unknown';

    if (incident.status === 'resolved' || incident.status === 'ignored') {
      incident.status = 'diagnosed_only';
    }

    await saveIncidentHistoryToDisk();

    return res.json({
      success: true,
      message: 'Incidente reanalisado pela IA.',
      incident,
    });
  } catch (error) {
    console.error('[rediagnose incident] erro:', error.message);
    return res.status(500).json({
      success: false,
      error: 'Erro ao reanalisar incidente.',
    });
  }
}

async function handleApproveIncident(req, res) {
  try {
    const incidentId = req.params.id;
    const incident = aiIncidentHistory.find((item) => item.id === incidentId);

    if (!incident) {
      return res.status(404).json({
        success: false,
        error: 'Incidente não encontrado.',
      });
    }

    const action = req.body.action || incident.diagnosis?.suggestedAction;

    if (!action || !allowedActions[action]) {
      return res.status(400).json({
        success: false,
        error: 'Incidente não possui ação permitida para execução.',
      });
    }

    const result = await executeAllowedAction(
      action,
      req.user?.email || req.user?.username || 'admin'
    );

    incident.status = 'approved_and_executed';
    incident.approvedBy = req.user?.email || req.user?.username || 'admin';
    incident.approvedAt = nowIso();
    incident.execution = result;

    const snapshot = await collectSnapshot();

    return res.json({
      success: true,
      message: 'Incidente aprovado e ação executada.',
      incident,
      snapshot,
    });
  } catch (error) {
    console.error('[APPROVE INCIDENT] erro:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Erro ao aprovar e executar incidente.',
      details: error.message,
    });
  }
}

async function handleChat(req, res) {
  try {
    const message =
      req.body.message ||
      req.body.prompt ||
      req.body.question ||
      req.body.text ||
      '';

    if (!message.trim()) {
      return res.status(400).json({ error: 'Mensagem não informada.' });
    }

    const snapshot = await collectSnapshot();
    const systemPrompt = buildSreSystemPrompt(snapshot, req.user);
    const answer = await callAI(systemPrompt, message);

    return res.json({
      success: true,
      provider: AI_PROVIDER,
      answer,
      reply: answer,
      message: answer,
      response: answer,
      data: {
        answer,
        reply: answer,
        message: answer,
      },
    });
  } catch (error) {
    console.error('[CHAT/IA] erro:', error.message);

    const fallbackAnswer = `A IA não conseguiu responder agora. Detalhe: ${error.message}`;

    return res.status(502).json({
      success: false,
      error: fallbackAnswer,
      answer: fallbackAnswer,
      reply: fallbackAnswer,
      message: fallbackAnswer,
      response: fallbackAnswer,
    });
  }
}

async function handleDiagnose(req, res) {
  try {
    const alertText =
      req.body.alert ||
      req.body.message ||
      req.body.problem ||
      req.body.text ||
      '';

    const serviceName = req.body.service || req.body.serviceName || null;
    const severity = req.body.severity || 'MEDIUM';

    if (!alertText.trim()) {
      return res.status(400).json({
        error: 'Informe o alerta ou problema para diagnóstico.',
      });
    }

    const snapshot = await collectSnapshot();

    const alert = {
      id: `manual-${Date.now()}`,
      title: 'Diagnóstico manual',
      message: alertText,
      serviceName,
      severity,
      source: 'manual',
      createdAt: nowIso(),
    };

    const analyzed = await analyzeAlertWithAI(alert, snapshot, req.user);

    return res.json({
      success: true,
      provider: AI_PROVIDER,
      automationLevel: AUTOMATION_LEVEL,
      ...analyzed.diagnosis,
      raw: analyzed.raw,
      allowedAction: analyzed.diagnosis.suggestedAction
        ? {
            key: analyzed.diagnosis.suggestedAction,
            label: allowedActions[analyzed.diagnosis.suggestedAction]?.label,
            risk: allowedActions[analyzed.diagnosis.suggestedAction]?.risk,
            autoExecutable: allowedActions[analyzed.diagnosis.suggestedAction]?.autoExecutable,
          }
        : null,
    });
  } catch (error) {
    console.error('[DIAGNOSE/IA] erro:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Erro ao gerar diagnóstico com IA.',
      details: error.message,
    });
  }
}

async function handleExecuteAction(req, res) {
  try {
    const action = req.body.action;
    const approved = req.body.approved === true;

    if (!approved) {
      return res.status(403).json({
        success: false,
        error: 'Ação não autorizada pelo administrador.',
      });
    }

    if (!action || !allowedActions[action]) {
      return res.status(400).json({
        success: false,
        error: 'Ação não permitida ou não informada.',
        allowedActions: Object.keys(allowedActions),
      });
    }

    const result = await executeAllowedAction(
      action,
      req.user?.email || req.user?.username || 'admin'
    );

    const snapshot = await collectSnapshot();

    return res.json({
      success: true,
      message: 'Ação executada com sucesso.',
      result,
      snapshot,
    });
  } catch (error) {
    console.error('[EXECUTE ACTION] erro:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Erro ao executar ação corretiva.',
      details: error.message,
    });
  }
}

app.get('/', (_req, res) => {
  return res.json({
    status: 'online',
    service: 'MCP SRE Backend',
    authProvider: AUTH_PROVIDER,
    aiProvider: AI_PROVIDER,
    openai: Boolean(OPENAI_API_KEY),
    openaiModel: OPENAI_MODEL,
    groq: Boolean(GROQ_API_KEY),
    groqModel: GROQ_MODEL,
    autoMonitorEnabled: AUTO_MONITOR_ENABLED,
    autoMonitorIntervalMs: AUTO_MONITOR_INTERVAL_MS,
    automationLevel: AUTOMATION_LEVEL,
    metricsProvider: METRICS_PROVIDER,
    prometheusUrl: PROMETHEUS_URL,
    monitoredPm2Apps,
  });
});

app.get('/health', async (_req, res) => {
  const prometheus = await prometheusFetch('/api/v1/query?query=up').then(() => true).catch(() => false);

  return res.json({
    status: 'online',
    service: 'mcp-sre-backend',
    timestamp: nowIso(),
    port: PORT,
    metricsProvider: METRICS_PROVIDER,
    prometheus: prometheus ? 'connected' : 'unavailable',
    prometheusUrl: PROMETHEUS_URL,
    automationLevel: AUTOMATION_LEVEL,
    autoMonitorEnabled: AUTO_MONITOR_ENABLED,
  });
});

// Endpoint em formato Prometheus text/plain para scrape futuro do proprio MCP SRE.
app.get('/prometheus/metrics', handlePrometheusTextMetrics);

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = req.body.email || req.body.usernameOrEmail || req.body.identifier || req.body.login;
    const username = req.body.username;
    const password = req.body.password;

    if ((!email && !username) || !password) {
      return res.status(400).json({ error: 'Informe usuário/e-mail e senha.' });
    }

    if (AUTH_PROVIDER === 'supabase') {
      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Informe um e-mail válido para login via Supabase.' });
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error || !data?.session?.access_token || !data?.user) {
        return res.status(401).json({
          error: 'Usuário ou senha inválidos.',
          details: error?.message,
        });
      }

      const profile = await getProfileByUserId(data.user.id, data.user.email);

      if (!profile || profile.active === false) {
        return res.status(403).json({ error: 'Usuário sem perfil ativo.' });
      }

      return res.json({
        success: true,
        token: data.session.access_token,
        user: profile,
      });
    }

    const foundUser = localUsers.find((user) => {
      return (
        user.active &&
        user.password === password &&
        (
          user.email === email ||
          user.username === username ||
          user.username === email
        )
      );
    });

    if (!foundUser) {
      return res.status(401).json({ error: 'Usuário ou senha inválidos.' });
    }

    const userPayload = {
      id: foundUser.id,
      email: foundUser.email,
      username: foundUser.username,
      name: foundUser.name,
      role: foundUser.role,
    };

    const token = jwt.sign(userPayload, JWT_SECRET, {
      expiresIn: JWT_EXPIRES_IN,
    });

    return res.json({
      success: true,
      token,
      user: userPayload,
    });
  } catch (error) {
    console.error('[POST login] erro:', error);
    return res.status(500).json({ error: 'Erro interno no login.' });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

app.get('/metrics', requireAuth, handleMetrics);
app.get('/api/metrics', requireAuth, handleMetrics);

app.get('/metrics/history', requireAuth, handleMetricsHistory);
app.get('/api/metrics/history', requireAuth, handleMetricsHistory);

app.get('/services', requireAuth, handleServices);
app.get('/api/services', requireAuth, handleServices);

app.get('/alerts', requireAuth, handleAlerts);
app.get('/api/alerts', requireAuth, handleAlerts);

app.get('/api/actions', requireAuth, handleActionsList);
app.get('/api/actions/history', requireAuth, handleActionHistory);

app.get('/api/prometheus/metrics', requireAuth, handlePrometheusMetrics);
app.get('/api/prometheus/targets', requireAuth, handlePrometheusTargets);
app.get('/api/prometheus/alerts', requireAuth, handlePrometheusAlerts);
app.get('/api/prometheus/rules', requireAuth, handlePrometheusRules);
app.get('/api/prometheus/snapshot', requireAuth, handlePrometheusSnapshot);
app.get('/api/prometheus/query', requireAuth, handlePrometheusQuery);
app.post('/api/prometheus/query', requireAuth, handlePrometheusQuery);
app.get('/api/prometheus/history', requireAuth, handlePrometheusHistory);
app.post('/api/prometheus/history', requireAuth, handlePrometheusHistory);

app.get('/api/incidents', requireAuth, handleIncidents);
app.post('/api/incidents/:id/resolve', requireAuth, handleResolveIncident);
app.post('/api/incidents/:id/ignore', requireAuth, handleIgnoreIncident);
app.post('/api/incidents/:id/rediagnose', requireAuth, handleRediagnoseIncident);
app.post('/api/incidents/:id/approve', requireAuth, requireAdmin, handleApproveIncident);

app.post('/api/update-status', requireAuth, async (_req, res) => {
  try {
    const snapshot = await collectSnapshot();

    return res.json({
      success: true,
      metrics: snapshot.metrics,
      services: snapshot.services,
      alerts: snapshot.alerts,
      history: snapshot.history,
    });
  } catch (error) {
    console.error('[POST update-status] erro:', error.message);
    return res.status(500).json({ error: 'Erro ao atualizar status.' });
  }
});

app.post('/chat', requireAuth, handleChat);
app.post('/api/chat', requireAuth, handleChat);

app.post('/api/ai/diagnose', requireAuth, handleDiagnose);
app.post('/api/actions/execute', requireAuth, requireAdmin, handleExecuteAction);

app.use((req, res) => {
  return res.status(404).json({
    error: 'Rota não encontrada.',
    path: req.originalUrl,
  });
});

maintenance.track('startup', loadIncidentHistoryFromDisk).catch(() => maintenance.persistenceFailure());

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Backend MCP SRE online na porta ${PORT} usando AUTH_PROVIDER=${AUTH_PROVIDER}`);
  console.log(`IA Provider: ${AI_PROVIDER}`);
  console.log(`OpenAI: ${OPENAI_API_KEY ? 'configurada' : 'não configurada'} | Modelo: ${OPENAI_MODEL}`);
  console.log(`Groq: ${GROQ_API_KEY ? 'configurada' : 'não configurada'} | Modelo: ${GROQ_MODEL}`);
  console.log(`Métricas: ${METRICS_PROVIDER} | Prometheus: ${PROMETHEUS_URL}`);
  console.log(`Auto Monitor: ${AUTO_MONITOR_ENABLED ? 'ativado' : 'desativado'} | Intervalo: ${AUTO_MONITOR_INTERVAL_MS}ms | Nível: ${AUTOMATION_LEVEL}`);

  if (AUTO_MONITOR_ENABLED) {
    maintenance.schedule(runAutoMonitor, AUTO_MONITOR_INTERVAL_MS, 10000);
  }
});

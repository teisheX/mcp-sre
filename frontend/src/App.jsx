import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  Bot,
  Cpu,
  Database,
  HardDrive,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  MemoryStick,
  Send,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import './App.css';
import IncidentsPanel from './components/IncidentsPanel';
import PrometheusStatus from './components/PrometheusStatus';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';

const api = axios.create({ baseURL: BASE_URL });

api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('authToken');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      sessionStorage.removeItem('authToken');
      sessionStorage.removeItem('user');
      window.location.reload();
    }
    return Promise.reject(err);
  },
);

function formatNumber(value, suffix = '%') {
  const n = Number(value || 0);
  return `${n.toFixed(1)}${suffix}`;
}

function statusColor(value) {
  const n = Number(value || 0);
  if (n >= 90) return 'danger';
  if (n >= 75) return 'warning';
  return 'success';
}

function LoginScreen({ onLogin }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await axios.post(`${BASE_URL}/api/auth/login`, {
        identifier,
        username: identifier,
        email: identifier,
        password,
      });

      if (res.data.success) {
        sessionStorage.setItem('authToken', res.data.token);
        sessionStorage.setItem('user', JSON.stringify(res.data.user));
        onLogin(res.data.user);
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Não foi possível conectar ao backend.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-visual" aria-hidden="true">
        <div className="orb orb-one" />
        <div className="orb orb-two" />
        <div className="grid-glow" />
        <div className="hero-copy">
          <span className="eyebrow"><ShieldCheck size={16} /> Observabilidade segura</span>
          <h1>MCP SRE</h1>
          <p>Dashboard para acompanhar saúde da VPS Debian, serviços, alertas e suporte por IA.</p>
          <div className="hero-stats">
            <div><strong>24/7</strong><span>Monitoramento</span></div>
            <div><strong>IA</strong><span>Diagnóstico</span></div>
            <div><strong>JWT</strong><span>Acesso protegido</span></div>
          </div>
        </div>
      </section>

      <section className="login-panel">
        <form className="login-card pro-card" onSubmit={handleSubmit}>
          <div className="brand-mark">
            <div className="brand-icon"><Activity size={28} /></div>
            <div>
              <h2>Entrar no painel</h2>
              <p>Acesso restrito ao ambiente SRE</p>
            </div>
          </div>

          {error && <div className="form-error"><AlertTriangle size={16} /> {error}</div>}

          <label className="field-label">
            E-mail ou usuário
            <div className="input-shell">
              <Lock size={17} />
              <input
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                placeholder="admin@empresa.com ou admin"
                autoComplete="username"
                required
              />
            </div>
          </label>

          <label className="field-label">
            Senha
            <div className="input-shell">
              <Lock size={17} />
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Digite sua senha"
                autoComplete="current-password"
                required
              />
            </div>
          </label>

          <button className="primary-btn" type="submit" disabled={loading}>
            {loading ? 'Validando acesso...' : 'Acessar dashboard'}
          </button>

          <small className="muted-text">As senhas são validadas no backend. Nada fica fixo no frontend.</small>
        </form>
      </section>
    </main>
  );
}

function MetricCard({ label, value, icon: Icon, description }) {
  const tone = statusColor(value);
  const numeric = Math.min(Number(value || 0), 100);

  return (
    <article className={`metric-card ${tone}`}>
      <div className="metric-header">
        <div className="metric-icon"><Icon size={22} /></div>
        <span>{label}</span>
      </div>
      <strong>{formatNumber(value)}</strong>
      <div className="progress-track"><span style={{ width: `${numeric}%` }} /></div>
      <small>{description}</small>
    </article>
  );
}

function DashboardChart({ history }) {
  const data = history?.length ? history : [];

  return (
    <section className="pro-card chart-card">
      <div className="section-title">
        <div>
          <span className="eyebrow">Tempo real</span>
          <h2>Histórico de uso da VPS</h2>
        </div>
      </div>
      <div className="chart-wrap">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
            <defs>
              <linearGradient id="cpu" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="currentColor" stopOpacity={0.35} />
                <stop offset="95%" stopColor="currentColor" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="time" tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis tickLine={false} axisLine={false} domain={[0, 100]} />
            <Tooltip contentStyle={{ background: '#111827', border: '1px solid rgba(255,255,255,.12)', borderRadius: '14px' }} />
            <Legend />
            <Area type="monotone" dataKey="cpu" name="CPU" strokeWidth={3} fill="url(#cpu)" />
            <Area type="monotone" dataKey="ram" name="RAM" strokeWidth={3} fillOpacity={0.12} />
            <Area type="monotone" dataKey="disk" name="Disco" strokeWidth={3} fillOpacity={0.08} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function ServicesPie({ services }) {
  const online = services.filter((service) => service.online).length;
  const offline = Math.max(services.length - online, 0);
  const data = [
    { name: 'Online', value: online },
    { name: 'Offline', value: offline },
  ];

  return (
    <section className="pro-card pie-card">
      <div className="section-title compact">
        <div>
          <span className="eyebrow">Serviços</span>
          <h2>Disponibilidade</h2>
        </div>
      </div>
      <div className="pie-wrap">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={data} dataKey="value" nameKey="name" innerRadius={54} outerRadius={82} paddingAngle={4}>
              {data.map((entry) => <Cell key={entry.name} />)}
            </Pie>
            <Tooltip contentStyle={{ background: '#111827', border: '1px solid rgba(255,255,255,.12)', borderRadius: '14px' }} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pie-center"><strong>{services.length ? Math.round((online / services.length) * 100) : 0}%</strong><span>online</span></div>
      </div>
    </section>
  );
}

function ServicesSection({ services }) {
  return (
    <section className="content-stack">
      <div className="section-title">
        <div>
          <span className="eyebrow">Infraestrutura</span>
          <h2>Serviços monitorados</h2>
        </div>
        <span className="pill">{services.length} serviços</span>
      </div>
      <div className="services-grid">
        {services.map((service) => (
          <article key={service.name} className={`service-card ${service.online ? 'online' : 'offline'}`}>
            <div className="service-icon"><Server size={22} /></div>
            <div>
              <strong>{service.name}</strong>
              <span>{service.online ? `${service.responseTime || 0}ms de resposta` : service.error || service.details || 'Offline'}</span>
            </div>
            <em>{service.online ? 'Online' : 'Offline'}</em>
          </article>
        ))}
      </div>
    </section>
  );
}

function AlertsSection({ alerts }) {
  return (
    <section className="content-stack">
      <div className="section-title">
        <div>
          <span className="eyebrow">Incidentes</span>
          <h2>Alertas recentes</h2>
        </div>
        <span className="pill warning">{alerts.length} registros</span>
      </div>
      <div className="timeline pro-card">
        {alerts.length === 0 && <p className="empty-state">Nenhum alerta registrado até agora.</p>}
        {alerts.slice(0, 12).map((alert) => (
          <div key={alert.id} className={`timeline-item ${alert.severity?.toLowerCase() || 'info'}`}>
            <div className="timeline-dot" />
            <div>
              <strong>{alert.service}</strong>
              <p>{alert.message || alert.type}</p>
              <small>{new Date(alert.timestamp).toLocaleString('pt-BR')}</small>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ChatSection({ messages, input, setInput, sendMessage, chatLoading, messagesEndRef }) {
  return (
    <section className="chat-section content-stack">
      <div className="section-title">
        <div>
          <span className="eyebrow">Assistente técnico</span>
          <h2>Chat IA SRE</h2>
        </div>
      </div>
      <div className="chat-container pro-card">
        <div className="chat-messages">
          {messages.length === 0 && (
            <div className="chat-placeholder">
              <Bot size={42} />
              <strong>Pronto para diagnosticar sua VPS</strong>
              <p>Pergunte sobre CPU, RAM, serviços, Nginx, Prometheus, PM2 ou incidentes.</p>
            </div>
          )}
          {messages.map((msg, index) => (
            <div key={`${msg.time}-${index}`} className={`message ${msg.role === 'user' ? 'sent' : 'received'}`}>
              <div className="message-avatar">{msg.role === 'user' ? '👤' : '🤖'}</div>
              <div>
                <div className="message-text">{msg.text}</div>
                <div className="message-time">{msg.time.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</div>
              </div>
            </div>
          ))}
          {chatLoading && <div className="typing">Gerando diagnóstico...</div>}
          <div ref={messagesEndRef} />
        </div>
        <div className="chat-input-area">
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                sendMessage();
              }
            }}
            placeholder="Ex.: Verifique por que o Nginx caiu..."
            disabled={chatLoading}
          />
          <button onClick={sendMessage} disabled={chatLoading || !input.trim()} aria-label="Enviar pergunta">
            <Send size={18} />
          </button>
        </div>
      </div>
    </section>
  );
}

function Dashboard({ user, onLogout }) {
  const [metrics, setMetrics] = useState(null);
  const [history, setHistory] = useState([]);
  const [services, setServices] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const messagesEndRef = useRef(null);

  const loadData = useCallback(async () => {
    const [metricsRes, servicesRes, alertsRes, historyRes] = await Promise.allSettled([
      api.get('/metrics'),
      api.get('/services'),
      api.get('/alerts'),
      api.get('/metrics/history'),
    ]);

    if (metricsRes.status === 'fulfilled') setMetrics(metricsRes.value.data);
    if (servicesRes.status === 'fulfilled') setServices(servicesRes.value.data.services || []);
    if (alertsRes.status === 'fulfilled') setAlerts(alertsRes.value.data.alerts || []);
    if (historyRes.status === 'fulfilled') setHistory(historyRes.value.data.history || []);
  }, []);

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 10000);
    return () => clearInterval(interval);
  }, [loadData]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const summary = useMemo(() => {
    const online = services.filter((service) => service.online).length;
    return {
      online,
      offline: Math.max(services.length - online, 0),
      critical: alerts.filter((alert) => ['HIGH', 'CRITICAL'].includes(alert.severity)).length,
    };
  }, [services, alerts]);

  async function sendMessage() {
    const text = input.trim();
    if (!text || chatLoading) return;

    setMessages((prev) => [...prev, { role: 'user', text, time: new Date() }]);
    setInput('');
    setChatLoading(true);

    try {
      const res = await api.post('/chat', { message: text });
      setMessages((prev) => [...prev, { role: 'ai', text: res.data.response, time: new Date() }]);
    } catch (err) {
      setMessages((prev) => [...prev, { role: 'ai', text: `❌ ${err.response?.data?.error || 'Erro ao consultar a IA.'}`, time: new Date() }]);
    } finally {
      setChatLoading(false);
    }
  }

  const menu = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'services', label: 'Serviços', icon: Server },
    { id: 'alerts', label: 'Alertas', icon: AlertTriangle },
    { id: 'chat', label: 'Chat IA', icon: Bot },
  ];

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-top">
          <div className="logo-block">
            <div className="logo-icon"><Activity size={24} /></div>
            <div><strong>MCP SRE</strong><span>VPS Debian</span></div>
          </div>
          <button className="icon-btn mobile-only" onClick={() => setSidebarOpen(false)}><X size={20} /></button>
        </div>

        <nav className="nav-list">
          {menu.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} className={activeTab === item.id ? 'active' : ''} onClick={() => { setActiveTab(item.id); setSidebarOpen(false); }}>
                <Icon size={18} /> {item.label}
                {item.id === 'alerts' && alerts.length > 0 && <span className="badge">{alerts.length}</span>}
              </button>
            );
          })}
        </nav>

        <div className="user-box">
          <span>Logado como</span>
          <strong>{user?.name || user?.full_name || user?.username || user?.email}</strong>
          <small>{user?.role || 'operador'}</small>
          <button className="logout-btn" onClick={onLogout}><LogOut size={16} /> Sair</button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button className="icon-btn mobile-only" onClick={() => setSidebarOpen(true)}><Menu size={20} /></button>
          <div>
            <span className="eyebrow">Painel operacional</span>
            <h1>{activeTab === 'dashboard' ? 'Visão geral da infraestrutura' : menu.find((item) => item.id === activeTab)?.label}</h1>
          </div>
          <div className="status-chip"><span /> API {metrics?.source || 'carregando'}</div>
        </header>

        {activeTab === 'dashboard' && (
          <div className="dashboard-grid">
            <section className="metrics-grid full-row">
              <MetricCard label="CPU" value={metrics?.cpu} icon={Cpu} description="Uso do processador" />
              <MetricCard label="RAM" value={metrics?.ram} icon={MemoryStick} description="Memória em uso" />
              <MetricCard label="Disco" value={metrics?.disk} icon={HardDrive} description="Partição raiz" />
              <article className="metric-card neutral">
                <div className="metric-header"><div className="metric-icon"><Database size={22} /></div><span>Serviços</span></div>
                <strong>{summary.online}/{services.length}</strong>
                <div className="mini-grid"><span>{summary.offline} offline</span><span>{summary.critical} alertas</span></div>
                <small>Disponibilidade atual</small>
              </article>
            </section>
            <DashboardChart history={history} />
            <PrometheusStatus />
            <IncidentsPanel />
            <ServicesPie services={services} />
            <AlertsSection alerts={alerts.slice(0, 5)} />
          </div>
        )}

        {activeTab === 'services' && <ServicesSection services={services} />}
        {activeTab === 'alerts' && <AlertsSection alerts={alerts} />}
        {activeTab === 'chat' && <ChatSection messages={messages} input={input} setInput={setInput} sendMessage={sendMessage} chatLoading={chatLoading} messagesEndRef={messagesEndRef} />}
      </main>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(() => {
    try {
      const stored = sessionStorage.getItem('user');
      const token = sessionStorage.getItem('authToken');
      return stored && token ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });

  function handleLogout() {
    sessionStorage.removeItem('authToken');
    sessionStorage.removeItem('user');
    setUser(null);
  }

  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Dashboard user={user} onLogout={handleLogout} />;
}

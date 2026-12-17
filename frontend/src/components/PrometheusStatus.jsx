import { useEffect, useState } from 'react';

function findTokenInStorage() {
  const directKeys = [
    'token',
    'access_token',
    'accessToken',
    'authToken',
    'mcp_sre_token',
    'mcp_sre_access_token',
    'supabase.auth.token',
  ];

  for (const storage of [localStorage, sessionStorage]) {
    for (const key of directKeys) {
      const value = storage.getItem(key);
      if (value && value.split('.').length === 3) return value;
    }

    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      const value = storage.getItem(key);

      if (!value) continue;

      if (value.split('.').length === 3 && value.startsWith('ey')) {
        return value;
      }

      try {
        const parsed = JSON.parse(value);
        const found = findTokenInObject(parsed);
        if (found) return found;
      } catch {
        //
      }
    }
  }

  return '';
}

function findTokenInObject(obj) {
  if (!obj || typeof obj !== 'object') return '';

  const possibleKeys = [
    'token',
    'access_token',
    'accessToken',
    'authToken',
    'jwt',
    'session',
  ];

  for (const key of possibleKeys) {
    const value = obj[key];

    if (typeof value === 'string' && value.split('.').length === 3) {
      return value;
    }

    if (value && typeof value === 'object') {
      const found = findTokenInObject(value);
      if (found) return found;
    }
  }

  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') {
      const found = findTokenInObject(value);
      if (found) return found;
    }
  }

  return '';
}

function getToken(token) {
  return token || findTokenInStorage();
}

function formatMetric(value, suffix = '') {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '--';
  return `${value}${suffix}`;
}

export default function PrometheusStatus({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    async function load() {
      try {
        const authToken = getToken(token);

        if (!authToken) {
          throw new Error('Token não encontrado. Faça login novamente.');
        }

        const res = await fetch('/api/prometheus/snapshot', {
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        });

        const json = await res.json();

        if (!res.ok) {
          throw new Error(json.error || 'Erro ao carregar Prometheus');
        }

        setData(json.snapshot);
        setError('');
      } catch (err) {
        setError(err.message);
      }
    }

    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, [token]);

  const metrics = data?.metrics || {};
  const targets = data?.targets || [];
  const alerts = data?.alerts || [];

  return (
    <section className="monitor-card">
      <div className="monitor-card__header">
        <div>
          <p className="monitor-card__eyebrow">OBSERVABILIDADE</p>
          <h2 className="monitor-card__title">Prometheus</h2>
        </div>

        <span className="monitor-pill">
          Fonte: <strong>{metrics.source || 'prometheus'}</strong>
        </span>
      </div>

      {error ? (
        <div className="monitor-empty">
          <p>Erro: {error}</p>
        </div>
      ) : !data ? (
        <div className="monitor-empty">
          <p>Carregando métricas...</p>
        </div>
      ) : (
        <>
          <div className="monitor-metrics-grid">
            <div className="monitor-mini-card">
              <span>CPU</span>
              <strong>{formatMetric(metrics.cpu, '%')}</strong>
            </div>

            <div className="monitor-mini-card">
              <span>RAM</span>
              <strong>{formatMetric(metrics.ram, '%')}</strong>
            </div>

            <div className="monitor-mini-card">
              <span>Disco</span>
              <strong>{formatMetric(metrics.disk, '%')}</strong>
            </div>

            <div className="monitor-mini-card">
              <span>Load</span>
              <strong>{formatMetric(metrics.load1)}</strong>
            </div>
          </div>

          <div className="monitor-section">
            <div className="monitor-section__top">
              <h3>Targets monitorados</h3>
              <span className="monitor-badge">{targets.length} targets</span>
            </div>

            <div className="monitor-targets">
              {targets.map((target) => (
                <div
                  key={`${target.job}-${target.instance}`}
                  className="monitor-target-item"
                >
                  <div>
                    <strong>{target.job}</strong>
                    <p>{target.instance}</p>
                  </div>

                  <span
                    className={`status-pill ${
                      target.health === 'up' ? 'is-online' : 'is-offline'
                    }`}
                  >
                    {target.health}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="monitor-footer-inline">
            <span>Alertas ativos</span>
            <strong>{alerts.length}</strong>
          </div>
        </>
      )}
    </section>
  );
}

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

function formatDate(dateString) {
  if (!dateString) return 'Sem data';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return 'Sem data';
  return date.toLocaleString('pt-BR');
}

export default function IncidentsPanel({ token }) {
  const [incidents, setIncidents] = useState([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function requestIncidentAction(incidentId, action, payload = {}) {
    try {
      setMessage('Processando ação...');

      const authToken = getToken(token);

      if (!authToken) {
        throw new Error('Token não encontrado. Faça login novamente.');
      }

      const res = await fetch(`/api/incidents/${incidentId}/${action}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const json = await res.json();

      if (!res.ok) {
        throw new Error(json.error || 'Erro ao executar ação.');
      }

      setMessage(json.message || 'Ação executada.');
      await load();
    } catch (err) {
      setMessage(err.message);
    }
  }

  async function load() {
    try {
      const authToken = getToken(token);

      if (!authToken) {
        throw new Error('Token não encontrado. Faça login novamente.');
      }

      const res = await fetch('/api/incidents', {
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });

      const json = await res.json();

      if (!res.ok) {
        throw new Error(json.error || 'Erro ao carregar incidentes');
      }

      setIncidents(json.incidents || []);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, [token]);

  return (
    <section className="monitor-card monitor-card--full">
      <div className="monitor-card__header">
        <div>
          <p className="monitor-card__eyebrow">INCIDENTES</p>
          <h2 className="monitor-card__title">Incidentes IA</h2>
        </div>

        <span className="monitor-badge">{incidents.length} registros</span>
      </div>

      {message && <p className="monitor-message">{message}</p>}

      {error ? (
        <div className="monitor-empty">
          <p>Erro: {error}</p>
        </div>
      ) : incidents.length === 0 ? (
        <div className="monitor-empty">
          <p>Nenhum incidente registrado.</p>
        </div>
      ) : (
        <div className="incident-list">
          {incidents.map((incident) => {
            const alert = incident.alert || {};
            const diagnosis = incident.diagnosis || {};
            const isClosed = incident.status === 'resolved' || incident.status === 'ignored';

            return (
              <article key={incident.id} className="incident-card-ui">
                <div className="incident-card-ui__top">
                  <div>
                    <h3>{alert.title || incident.id}</h3>
                    <p>{formatDate(incident.createdAt || alert.createdAt)}</p>
                  </div>

                  <div className="incident-card-ui__badges">
                    <span className="monitor-badge">{incident.status}</span>

                    {alert.severity && (
                      <span
                        className={`status-pill ${
                          alert.severity === 'CRITICAL'
                            ? 'is-offline'
                            : alert.severity === 'HIGH'
                            ? 'is-warning'
                            : 'is-neutral'
                        }`}
                      >
                        {alert.severity}
                      </span>
                    )}

                    {diagnosis.riskLevel && (
                      <span className="status-pill is-neutral">
                        risco: {diagnosis.riskLevel}
                      </span>
                    )}
                  </div>
                </div>

                {alert.message && (
                  <p className="incident-card-ui__text">{alert.message}</p>
                )}

                {diagnosis.diagnosis && (
                  <div className="incident-card-ui__box">
                    <span>Diagnóstico IA</span>
                    <strong>{diagnosis.diagnosis}</strong>
                  </div>
                )}

                {diagnosis.suggestedAction && (
                  <div className="incident-card-ui__box">
                    <span>Ação sugerida</span>
                    <strong>{diagnosis.suggestedAction}</strong>
                  </div>
                )}

                <div className="incident-card-ui__actions">
                  <button
                    className="monitor-action-btn monitor-action-btn--secondary"
                    onClick={() => requestIncidentAction(incident.id, 'rediagnose')}
                  >
                    Reanalisar IA
                  </button>

                  {!isClosed && (
                    <>
                      <button
                        className="monitor-action-btn monitor-action-btn--success"
                        onClick={() => requestIncidentAction(incident.id, 'resolve')}
                      >
                        Marcar resolvido
                      </button>

                      <button
                        className="monitor-action-btn monitor-action-btn--muted"
                        onClick={() => requestIncidentAction(incident.id, 'ignore')}
                      >
                        Ignorar
                      </button>
                    </>
                  )}

                  {incident.status === 'pending_approval' && (
                    <button
                      className="monitor-action-btn"
                      onClick={() => requestIncidentAction(incident.id, 'approve')}
                    >
                      Autorizar correção
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

<script setup lang="ts">
import { computed } from 'vue';
import {
  Cpu,
  MemoryStick,
  HardDrive,
  Server,
  ArrowUpRight,
  Clock,
  RefreshCw,
  Activity,
} from 'lucide-vue-next';
import PageHeader from '../components/PageHeader.vue';
import DataState from '../components/DataState.vue';
import StatusBadge from '../components/StatusBadge.vue';
import MetricsChart from '../components/MetricsChart.vue';
import { monitor } from '../stores/monitor';
const { snapshot, loading } = monitor;
const cards = computed(() => [
  { name: 'CPU', key: 'cpu' as const, icon: Cpu, detail: 'Processamento' },
  { name: 'Memória', key: 'ram' as const, icon: MemoryStick, detail: 'Memória em uso' },
  { name: 'Disco', key: 'disk' as const, icon: HardDrive, detail: 'Partição raiz' },
]);
const online = computed(() => snapshot.value?.services.filter((s) => s.online === true).length ?? 0);
const unknown = computed(() => snapshot.value?.services.filter((s) => s.online === null).length ?? 0);
function percent(v: number | null | undefined) {
  return v == null ? '—' : `${v.toFixed(1)}%`;
}
</script>
<template>
  <section>
    <PageHeader
      eyebrow="CENTRO DE OPERAÇÕES"
      title="Visão geral"
      description="O estado da infraestrutura, com contexto para a próxima decisão."
      ><button class="secondary-button" :disabled="loading" @click="monitor.refresh()">
        <RefreshCw :size="16" /> Atualizar
      </button></PageHeader
    ><DataState :loading="loading && !snapshot" :empty="!snapshot" label="Aguardando primeiro snapshot"
      ><div v-if="snapshot">
        <div class="metric-grid">
          <article v-for="card in cards" :key="card.key" class="metric-card">
            <div class="metric-top">
              <span>{{ card.name }}</span
              ><component :is="card.icon" :size="19" />
            </div>
            <strong>{{ percent(snapshot.metrics[card.key]) }}</strong>
            <div class="metric-track">
              <span
                v-if="snapshot.metrics[card.key] !== null"
                :style="{ width: `${Math.min(snapshot.metrics[card.key]!, 100)}%` }"
                :class="{ 'track-danger': snapshot.metrics[card.key]! >= 85 }"
              ></span>
            </div>
            <div class="metric-foot">
              <small>{{ card.detail }}</small
              ><StatusBadge
                :value="snapshot.metrics[card.key] === null ? 'unavailable' : snapshot.metrics.source"
              />
            </div>
            <small class="metric-time">{{
              new Date(snapshot.metrics.timestamp).toLocaleTimeString('pt-BR')
            }}</small>
          </article>
          <article class="metric-card">
            <div class="metric-top"><span>Serviços online agora</span><Server :size="19" /></div>
            <strong
              >{{ online }}<span class="metric-denominator"> / {{ snapshot.services.length }}</span></strong
            >
            <div class="metric-track">
              <span
                :style="{
                  width: `${snapshot.services.length ? (online / snapshot.services.length) * 100 : 0}%`,
                }"
                class="track-teal"
              ></span>
            </div>
            <div class="metric-foot">
              <small>{{ unknown }} desconhecidos</small><span class="muted">Estado atual</span>
            </div>
            <small class="metric-time">Não representa SLO ou disponibilidade histórica</small>
          </article>
        </div>
        <div class="dashboard-columns">
          <article class="panel history-panel">
            <div class="panel-heading">
              <div>
                <h2>Histórico de recursos</h2>
                <p>Amostras observadas · {{ snapshot.metrics.source }}</p>
              </div>
              <span class="period-chip"
                ><Clock :size="13" /> Últimas {{ snapshot.history.length }} amostras</span
              >
            </div>
            <DataState :empty="!snapshot.history.length"
              ><MetricsChart :history="snapshot.history"
            /></DataState>
          </article>
          <article class="panel">
            <div class="panel-heading">
              <div>
                <h2>Saúde da coleta</h2>
                <p>Qualidade e origem dos dados</p>
              </div>
            </div>
            <div class="health-content">
              <div class="health-orbit">
                <Activity :size="38" /><StatusBadge :value="snapshot.metrics.quality" />
              </div>
              <dl class="detail-list">
                <div>
                  <dt>Fonte</dt>
                  <dd>{{ snapshot.metrics.source }}</dd>
                </div>
                <div>
                  <dt>Fallback local</dt>
                  <dd>{{ snapshot.metrics.fallback ? 'Ativo' : 'Não' }}</dd>
                </div>
                <div>
                  <dt>Load 1 min</dt>
                  <dd>{{ snapshot.metrics.load1 ?? '—' }}</dd>
                </div>
                <div>
                  <dt>Uptime</dt>
                  <dd>
                    {{
                      snapshot.metrics.uptimeSeconds == null
                        ? '—'
                        : `${Math.floor(snapshot.metrics.uptimeSeconds / 3600)} h`
                    }}
                  </dd>
                </div>
                <div>
                  <dt>Última coleta</dt>
                  <dd>
                    {{
                      snapshot.collectedAt ? new Date(snapshot.collectedAt).toLocaleTimeString('pt-BR') : '—'
                    }}
                  </dd>
                </div>
              </dl>
            </div>
          </article>
        </div>
        <div class="dashboard-columns">
          <article class="panel">
            <div class="panel-heading">
              <div>
                <h2>Serviços monitorados</h2>
                <p>Processos, HTTP e systemd</p>
              </div>
              <RouterLink to="/services" class="text-link">Ver todos <ArrowUpRight :size="15" /></RouterLink>
            </div>
            <DataState :empty="!snapshot.services.length" label="Nenhum serviço configurado"
              ><div class="service-compact-list">
                <div
                  v-for="service in snapshot.services.slice(0, 6)"
                  :key="service.name"
                  class="service-compact"
                >
                  <span class="service-symbol"><Server :size="17" /></span>
                  <div>
                    <strong>{{ service.label }}</strong
                    ><small>{{ service.type }}</small>
                  </div>
                  <StatusBadge
                    :value="service.online === null ? 'unavailable' : service.online ? 'online' : 'offline'"
                  />
                </div></div
            ></DataState>
          </article>
          <article class="panel">
            <div class="panel-heading">
              <div>
                <h2>Sinais que merecem atenção</h2>
                <p>{{ snapshot.alerts.length }} alertas no snapshot atual</p>
              </div>
              <RouterLink to="/alerts" class="text-link">Ver todos <ArrowUpRight :size="15" /></RouterLink>
            </div>
            <DataState :empty="!snapshot.alerts.length" label="Nenhum alerta observado"
              ><div class="alert-compact-list">
                <div v-for="alert in snapshot.alerts.slice(0, 4)" :key="alert.id" class="alert-compact">
                  <StatusBadge :value="alert.severity" />
                  <h3>{{ alert.title }}</h3>
                  <p>{{ alert.message }}</p>
                </div>
              </div></DataState
            >
          </article>
        </div>
      </div></DataState
    >
  </section>
</template>

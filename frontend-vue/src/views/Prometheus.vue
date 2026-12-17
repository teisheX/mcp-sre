<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { RefreshCw, Play, Radio } from 'lucide-vue-next';
import PageHeader from '../components/PageHeader.vue';
import DataState from '../components/DataState.vue';
import StatusBadge from '../components/StatusBadge.vue';
import { request, post, errorMessage } from '../api';
import type { PrometheusSnapshot } from '../types';
const data = ref<PrometheusSnapshot | null>(null),
  loading = ref(false),
  error = ref(''),
  query = ref('up'),
  queryBusy = ref(false),
  queryResult = ref(''),
  queryError = ref(''),
  minutes = ref(30),
  step = ref('30s'),
  history = ref(''),
  historyBusy = ref(false);
async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    data.value = (
      await request<{
        snapshot: PrometheusSnapshot;
      }>('/api/prometheus/snapshot')
    ).snapshot;
    error.value = '';
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}
async function runQuery() {
  queryBusy.value = true;
  queryError.value = '';
  try {
    queryResult.value = JSON.stringify(
      (
        await post<{
          data: unknown;
        }>('/api/prometheus/query', { query: query.value })
      ).data,
      null,
      2,
    );
  } catch (e) {
    queryError.value = errorMessage(e);
  } finally {
    queryBusy.value = false;
  }
}
async function loadHistory() {
  historyBusy.value = true;
  queryError.value = '';
  try {
    history.value = JSON.stringify(
      await post('/api/prometheus/history', { minutes: minutes.value, step: step.value }),
      null,
      2,
    );
  } catch (e) {
    queryError.value = errorMessage(e);
  } finally {
    historyBusy.value = false;
  }
}
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  void load();
  timer = setInterval(() => void load(), 30000);
});
onUnmounted(() => clearInterval(timer));
</script>
<template>
  <section aria-label="Prometheus">
    <PageHeader
      eyebrow="TELEMETRIA"
      title="Prometheus"
      description="Targets, regras, alertas e consultas da fonte de observabilidade."
      ><button class="secondary-button" :disabled="loading" @click="load()">
        <RefreshCw :size="16" /> Atualizar
      </button></PageHeader
    ><DataState :loading="loading && !data" :error="error" @retry="load()"
      ><template v-if="data"
        ><div v-if="data.errors.length" class="message warning tw:mb-5" role="status">
          Coleta parcial: {{ data.errors.join(', ') }} indisponíveis. Os demais recursos continuam visíveis.
        </div>
        <article class="panel tw:mb-5">
          <div class="panel-heading">
            <div>
              <h2 class="tw:flex tw:items-center tw:gap-2"><Radio :size="18" /> Targets monitorados</h2>
              <p>Última atualização {{ new Date(data.updatedAt).toLocaleTimeString('pt-BR') }}</p>
            </div>
            <StatusBadge :value="data.quality" />
          </div>
          <DataState
            :empty="!data.targets?.length"
            :label="data.targets === null ? 'Targets indisponíveis' : 'Nenhum target configurado'"
            ><div class="table-scroll">
              <table class="operational-table">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Instância</th>
                    <th>Saúde</th>
                    <th>Último scrape</th>
                    <th>Erro</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="target in data.targets" :key="`${target.job}:${target.instance}`">
                    <td>{{ target.job }}</td>
                    <td class="mono">{{ target.instance }}</td>
                    <td><StatusBadge :value="target.health" /></td>
                    <td>
                      {{ target.lastScrape ? new Date(target.lastScrape).toLocaleTimeString('pt-BR') : '—' }}
                    </td>
                    <td>{{ target.lastError || '—' }}</td>
                  </tr>
                </tbody>
              </table>
            </div></DataState
          >
        </article>
        <div class="dashboard-columns">
          <article class="panel">
            <div class="panel-heading">
              <div>
                <h2>Regras</h2>
                <p>Regras de gravação e alertas</p>
              </div>
            </div>
            <DataState
              :empty="!data.rules?.length"
              :label="data.rules === null ? 'Regras indisponíveis' : 'Nenhuma regra configurada'"
              ><div class="rules-list">
                <details v-for="group in data.rules" :key="group.name">
                  <summary>
                    {{ group.name }} <small>{{ group.rules.length }} regras</small>
                  </summary>
                  <article v-for="rule in group.rules" :key="rule.name">
                    <div class="tw:flex tw:gap-3 tw:items-center">
                      <strong>{{ rule.name }}</strong
                      ><StatusBadge :value="rule.state" />
                    </div>
                    <code>{{ rule.query }}</code>
                  </article>
                </details>
              </div></DataState
            >
          </article>
          <article class="panel">
            <div class="panel-heading">
              <div>
                <h2>Alertas da fonte</h2>
                <p>Estado reportado pelo Prometheus</p>
              </div>
            </div>
            <DataState
              :empty="!data.alerts?.length"
              :label="data.alerts === null ? 'Alertas indisponíveis' : 'Nenhum alerta reportado'"
              ><div class="alert-compact-list">
                <div v-for="(alert, index) in data.alerts" :key="index" class="alert-compact">
                  <StatusBadge :value="alert.state" />
                  <h3>{{ alert.name }}</h3>
                  <p>{{ alert.summary }}</p>
                </div>
              </div></DataState
            >
          </article>
        </div></template
      ></DataState
    >
    <article class="panel tw:mt-5">
      <div class="panel-heading">
        <div>
          <h2>Explorar PromQL</h2>
          <p>Consultas limitadas a 4096 bytes. Nenhum comando operacional é executado.</p>
        </div>
      </div>
      <form class="query-form" @submit.prevent="runQuery()">
        <label for="promql">Expressão</label
        ><textarea
          id="promql"
          v-model="query"
          class="field mono"
          rows="3"
          maxlength="4096"
          required
        ></textarea>
        <div class="tw:flex tw:justify-end">
          <button class="primary-button" :disabled="queryBusy">
            <Play :size="15" /> {{ queryBusy ? 'Consultando…' : 'Executar consulta' }}
          </button>
        </div>
      </form>
      <p v-if="queryError" role="alert" class="message error tw:mx-5">{{ queryError }}</p>
      <pre v-if="queryResult" class="json-output" tabindex="0">{{ queryResult }}</pre>
      <details class="history-query">
        <summary>Consultar histórico de métricas</summary>
        <form @submit.prevent="loadHistory()">
          <label
            >Janela em minutos<input
              v-model.number="minutes"
              type="number"
              min="1"
              max="360"
              class="field"
              required /></label
          ><label
            >Passo<select v-model="step" class="field">
              <option value="5s">5 segundos</option>
              <option value="30s">30 segundos</option>
              <option value="1m">1 minuto</option>
              <option value="5m">5 minutos</option>
            </select></label
          ><button class="secondary-button" :disabled="historyBusy">
            {{ historyBusy ? 'Consultando…' : 'Carregar histórico' }}
          </button>
        </form>
        <pre v-if="history" class="json-output" tabindex="0">{{ history }}</pre>
      </details>
    </article>
  </section>
</template>

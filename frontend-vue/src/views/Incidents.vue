<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Search, RefreshCw, ChevronDown, ShieldCheck, Check, EyeOff, Sparkles } from 'lucide-vue-next';
import PageHeader from '../components/PageHeader.vue';
import StatusBadge from '../components/StatusBadge.vue';
import DataState from '../components/DataState.vue';
import ConfirmAction from '../components/ConfirmAction.vue';
import { request, post, errorMessage } from '../api';
import { session } from '../stores/session';
import { ui } from '../stores/ui';
import type { Incident, Action } from '../types';
const incidents = ref<Incident[]>([]),
  actions = ref<Action[]>([]),
  loading = ref(false),
  error = ref(''),
  search = ref(''),
  filter = ref('all'),
  expanded = ref<string | null>(null),
  busy = ref(false),
  selected = ref<Incident | null>(null),
  simulation = ref(true),
  page = ref(1);
const selectedAction = computed(
  () => actions.value.find((a) => a.key === selected.value?.diagnosis.suggestedAction) ?? null,
);
const rows = computed(() =>
  incidents.value.filter(
    (i) =>
      (filter.value === 'all' || i.status === filter.value) &&
      `${i.alert.title} ${i.alert.message} ${i.id}`.toLowerCase().includes(search.value.toLowerCase()),
  ),
);
const pages = computed(() => Math.max(1, Math.ceil(rows.value.length / 10))),
  visible = computed(() => rows.value.slice((page.value - 1) * 10, page.value * 10));
watch([search, filter], () => (page.value = 1));
watch(pages, (n) => (page.value = Math.min(page.value, n)));
async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    const [data, catalogue] = await Promise.all([
      request<{
        incidents: Incident[];
      }>('/api/incidents'),
      request<{
        actions: Action[];
        executorMode: string;
      }>('/api/actions'),
    ]);
    incidents.value = data.incidents;
    actions.value = catalogue.actions;
    simulation.value = catalogue.executorMode === 'fake';
    error.value = '';
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}
async function mutate(incident: Incident, operation: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    await post(`/api/incidents/${encodeURIComponent(incident.id)}/${operation}`);
    ui.notify('Incidente atualizado.', 'success');
    await load();
  } catch (e) {
    ui.notify(errorMessage(e), 'error');
  } finally {
    busy.value = false;
  }
}
async function approve() {
  const incident = selected.value;
  if (!incident || !selectedAction.value || busy.value) return;
  busy.value = true;
  try {
    await post(`/api/incidents/${encodeURIComponent(incident.id)}/approve`, {
      action: selectedAction.value.key,
    });
    ui.notify(
      simulation.value
        ? 'Simulação registrada, sem execução de comandos.'
        : 'Resultado registrado. Verifique a trilha da ação.',
      'success',
    );
    selected.value = null;
    await load();
  } catch (e) {
    ui.notify(errorMessage(e), 'error');
    selected.value = null;
    await load();
  } finally {
    busy.value = false;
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
  <section>
    <PageHeader
      eyebrow="RESPOSTA E INVESTIGAÇÃO"
      title="Incidentes"
      description="Diagnóstico, contexto e decisões em uma trilha única."
      ><button class="secondary-button" :disabled="loading" @click="load()">
        <RefreshCw :size="16" /> Atualizar
      </button></PageHeader
    >
    <div class="incident-summary">
      <article>
        <small>REGISTRADOS</small><strong>{{ incidents.length }}</strong>
      </article>
      <article>
        <small>AGUARDANDO APROVAÇÃO</small
        ><strong>{{ incidents.filter((i) => i.status === 'pending_approval').length }}</strong>
      </article>
      <article>
        <small>RESULTADO INDETERMINADO</small
        ><strong>{{ incidents.filter((i) => i.status === 'execution_indeterminate').length }}</strong>
      </article>
    </div>
    <article class="panel">
      <div class="table-toolbar">
        <label class="search-field"
          ><Search :size="17" /><input
            v-model="search"
            placeholder="Buscar incidente"
            aria-label="Buscar incidente" /></label
        ><select v-model="filter" class="field compact-field" aria-label="Filtrar incidente">
          <option value="all">Todos os estados</option>
          <option value="pending_approval">Aguardando aprovação</option>
          <option value="execution_indeterminate">Resultado indeterminado</option>
          <option value="resolved">Resolvidos</option>
          <option value="ignored">Ignorados</option>
        </select>
      </div>
      <DataState
        :loading="loading && !incidents.length"
        :error="error"
        :empty="!rows.length"
        label="Nenhum incidente para este filtro"
        @retry="load()"
        ><div class="incident-list">
          <article v-for="incident in visible" :key="incident.id" class="incident-row">
            <button
              class="incident-toggle"
              :aria-expanded="expanded === incident.id"
              @click="expanded = expanded === incident.id ? null : incident.id"
            >
              <span class="incident-symbol"><ShieldCheck :size="21" /></span
              ><span class="incident-title"
                ><strong>{{ incident.alert.title }}</strong
                ><small
                  >{{ new Date(incident.createdAt).toLocaleString('pt-BR') }} ·
                  {{ incident.alert.serviceName || incident.alert.source }}</small
                ></span
              ><span class="incident-badges"
                ><StatusBadge :value="incident.alert.severity" /><StatusBadge
                  :value="incident.status" /></span
              ><ChevronDown :size="18" :class="{ 'tw:rotate-180': expanded === incident.id }" /></button
            ><Transition name="expand"
              ><div v-if="expanded === incident.id" class="incident-details">
                <p>{{ incident.alert.message }}</p>
                <div class="diagnosis-box">
                  <span class="eyebrow">DIAGNÓSTICO IA</span>
                  <h3>{{ incident.diagnosis.diagnosis }}</h3>
                  <p>{{ incident.diagnosis.impact }}</p>
                  <small
                    >Confiança: {{ incident.diagnosis.confidence }} · {{ incident.diagnosis.reason }}</small
                  >
                </div>
                <dl class="detail-list">
                  <div>
                    <dt>Ação sugerida</dt>
                    <dd>
                      {{
                        actions.find((a) => a.key === incident.diagnosis.suggestedAction)?.label ||
                        incident.diagnosis.suggestedAction ||
                        'Nenhuma ação sugerida'
                      }}
                    </dd>
                  </div>
                  <div>
                    <dt>Risco</dt>
                    <dd><StatusBadge :value="incident.diagnosis.riskLevel" /></dd>
                  </div>
                </dl>
                <div v-if="incident.timeline?.length" class="incident-timeline">
                  <h3>Linha do tempo</h3>
                  <ol>
                    <li v-for="(event, index) in incident.timeline" :key="index">
                      <strong>{{ event.type }}</strong
                      ><time>{{ new Date(event.timestamp).toLocaleString('pt-BR') }}</time>
                    </li>
                  </ol>
                </div>
                <div
                  v-if="incident.execution"
                  class="message"
                  :class="incident.execution.status === 'indeterminate' ? 'warning' : 'info'"
                >
                  <strong>{{
                    incident.execution.simulated ? 'Simulação registrada' : 'Tentativa de ação registrada'
                  }}</strong>
                  <p>{{ incident.execution.label }} · {{ incident.execution.status }}</p>
                  <small>{{ incident.execution.id }}</small>
                  <pre
                    v-if="session.isAdmin.value && (incident.execution.stdout || incident.execution.error)"
                    class="execution-output"
                    >{{ incident.execution.stdout || incident.execution.error }}</pre
                  >
                </div>
                <div v-if="session.canOperate.value" class="incident-actions">
                  <button
                    class="secondary-button small-button"
                    :disabled="busy || ['executing', 'execution_indeterminate'].includes(incident.status)"
                    @click="mutate(incident, 'rediagnose')"
                  >
                    <Sparkles :size="15" /> Reanalisar</button
                  ><button
                    class="secondary-button small-button"
                    :disabled="
                      busy ||
                      ['resolved', 'ignored', 'executing', 'execution_indeterminate'].includes(
                        incident.status,
                      )
                    "
                    @click="mutate(incident, 'resolve')"
                  >
                    <Check :size="15" /> Resolver</button
                  ><button
                    class="secondary-button small-button"
                    :disabled="
                      busy ||
                      ['resolved', 'ignored', 'executing', 'execution_indeterminate'].includes(
                        incident.status,
                      )
                    "
                    @click="mutate(incident, 'ignore')"
                  >
                    <EyeOff :size="15" /> Ignorar</button
                  ><button
                    v-if="session.isAdmin.value && incident.status === 'pending_approval'"
                    class="primary-button small-button"
                    :disabled="busy || !actions.find((a) => a.key === incident.diagnosis.suggestedAction)"
                    @click="selected = incident"
                  >
                    Revisar e aprovar
                  </button>
                </div>
              </div></Transition
            >
          </article>
        </div>
        <div class="table-pagination">
          <small>{{ rows.length }} registros · página {{ page }} de {{ pages }}</small>
          <div class="tw:flex tw:gap-2">
            <button class="secondary-button small-button" :disabled="page <= 1" @click="page--">
              Anterior</button
            ><button class="secondary-button small-button" :disabled="page >= pages" @click="page++">
              Próxima
            </button>
          </div>
        </div></DataState
      >
    </article>
    <ConfirmAction
      :action="selectedAction"
      :busy="busy"
      :simulation="simulation"
      @close="selected = null"
      @confirm="approve()"
    />
  </section>
</template>

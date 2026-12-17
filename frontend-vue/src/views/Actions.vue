<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Terminal, RefreshCw, ShieldAlert } from 'lucide-vue-next';
import PageHeader from '../components/PageHeader.vue';
import DataState from '../components/DataState.vue';
import StatusBadge from '../components/StatusBadge.vue';
import ConfirmAction from '../components/ConfirmAction.vue';
import { request, post, errorMessage } from '../api';
import { session } from '../stores/session';
import { ui } from '../stores/ui';
import type { Action, Execution } from '../types';
const recovery = ref(false);
const actions = ref<Action[]>([]),
  history = ref<Execution[]>([]),
  loading = ref(false),
  error = ref(''),
  simulation = ref(true),
  mode = ref(''),
  selected = ref<Action | null>(null),
  busy = ref(false),
  filter = ref('all'),
  reconcileId = ref(''),
  reconcileOutcome = ref('observed_completed'),
  note = ref('');
let attempt: {
  action: string;
  key: string;
} | null = null;
async function load() {
  loading.value = true;
  try {
    const data = await request<{
      actions: Action[];
      executorMode: string;
    }>('/api/actions');
    actions.value = data.actions;
    mode.value = data.executorMode;
    simulation.value = mode.value === 'fake';
    if (session.isAdmin.value) {
      const audit = await request<{ history: Execution[]; recoveryRequired: boolean }>(
        '/api/actions/history',
      );
      history.value = audit.history;
      recovery.value = audit.recoveryRequired;
    }
    error.value = '';
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}
function select(action: Action) {
  selected.value = action; // A failed/uncertain submission retains the same key for explicit resubmission.
  if (attempt?.action !== action.key) attempt = { action: action.key, key: crypto.randomUUID() };
}
async function execute() {
  if (!selected.value || !attempt || busy.value) return;
  busy.value = true;
  try {
    const response = await post<{
      simulated?: boolean;
      message: string;
    }>(
      '/api/actions/execute',
      { action: selected.value.key, approved: true },
      { 'Idempotency-Key': attempt.key },
    );
    ui.notify(response.message, response.simulated ? 'info' : 'success');
    attempt = null;
    selected.value = null;
    await load();
  } catch (e) {
    ui.notify(`${errorMessage(e)} Não repita com outra chave; verifique a auditoria.`, 'error');
    selected.value = null;
    await load();
  } finally {
    busy.value = false;
  }
}
async function reconcile() {
  busy.value = true;
  try {
    await post(`/api/executions/${encodeURIComponent(reconcileId.value)}/reconcile`, {
      outcome: reconcileOutcome.value,
      note: note.value,
    });
    ui.notify('Reconciliação registrada; nenhum comando repetido.', 'success');
    reconcileId.value = '';
    note.value = '';
    await load();
  } catch (e) {
    ui.notify(errorMessage(e), 'error');
  } finally {
    busy.value = false;
  }
}
onMounted(() => void load());
</script>
<template>
  <section>
    <PageHeader
      eyebrow="CONTROLE OPERACIONAL"
      title="Ações e auditoria"
      description="Catálogo fechado de ações. Cada tentativa tem identidade e registro durável."
      ><button class="secondary-button" :disabled="loading" @click="load()">
        <RefreshCw :size="16" /> Atualizar
      </button></PageHeader
    >
    <div v-if="simulation" class="message warning tw:mb-5">
      <ShieldAlert :size="19" /> Executor simulado. Nenhuma ação desta interface iniciará comandos reais.
    </div>
    <div v-if="!session.isAdmin.value" class="message info tw:mb-5">
      A execução e a leitura de saídas de comandos são restritas a administradores.
    </div>
    <div v-if="recovery" class="message warning tw:mb-5">
      Recuperação de backup exige reconciliação global. Verifique todas as execuções e efeitos
      posteriores.<button class="secondary-button small-button" @click="reconcileId = 'environment'">
        Registrar verificação do ambiente
      </button>
    </div>
    <DataState :loading="loading && !actions.length" :error="error" @retry="load()"
      ><article class="panel">
        <div class="panel-heading">
          <div>
            <h2>Catálogo de ações</h2>
            <p>{{ actions.length }} ações permitidas · executor {{ mode }}</p>
          </div>
          <select v-model="filter" class="field compact-field" aria-label="Filtrar por risco">
            <option value="all">Todos os riscos</option>
            <option value="low">Baixo</option>
            <option value="medium">Médio</option>
            <option value="high">Alto</option>
          </select>
        </div>
        <div class="action-grid">
          <article
            v-for="action in actions.filter((a) => filter === 'all' || a.risk === filter)"
            :key="action.key"
            class="action-card"
          >
            <div class="tw:flex tw:justify-between tw:items-center">
              <span class="section-icon"><Terminal :size="19" /></span><StatusBadge :value="action.risk" />
            </div>
            <h3>{{ action.label }}</h3>
            <p>{{ action.description }}</p>
            <small>Alvo: {{ action.target }}</small
            ><button
              v-if="session.isAdmin.value"
              class="secondary-button"
              :disabled="busy || mode === 'disabled'"
              @click="select(action)"
            >
              Revisar ação →
            </button>
          </article>
        </div>
      </article>
      <article v-if="session.isAdmin.value" class="panel tw:mt-5">
        <div class="panel-heading">
          <div>
            <h2>Trilha de execuções</h2>
            <p>Uma resposta ausente pode esconder um efeito externo. Não repita sem reconciliação.</p>
          </div>
        </div>
        <DataState :empty="!history.length" label="Nenhuma tentativa registrada"
          ><div class="execution-list">
            <details v-for="execution in history" :key="execution.id">
              <summary>
                <div>
                  <strong>{{ execution.label }}</strong
                  ><small
                    >{{ new Date(execution.executedAt).toLocaleString('pt-BR') }} ·
                    {{ execution.target }}</small
                  >
                </div>
                <StatusBadge :value="execution.status" />
              </summary>
              <div class="execution-detail">
                <code>{{ execution.id }}</code>
                <p v-if="execution.simulated" class="message info">Simulação, sem efeito externo.</p>
                <pre class="execution-output" tabindex="0">{{
                  execution.stdout || execution.error || 'Sem saída registrada.'
                }}</pre>
                <pre v-if="execution.stderr" class="execution-output">{{ execution.stderr }}</pre>
                <button
                  v-if="execution.status === 'indeterminate'"
                  class="secondary-button"
                  @click="reconcileId = execution.id"
                >
                  Registrar resultado observado
                </button>
              </div>
            </details>
          </div></DataState
        >
      </article>
      <form v-if="reconcileId" class="panel reconcile-form tw:mt-5" @submit.prevent="reconcile()">
        <h2>Reconciliação manual</h2>
        <p>
          Inspecione o alvo fora do painel antes de registrar. Esta operação não executa nem repete comandos.
        </p>
        <code>{{ reconcileId }}</code
        ><label
          >Resultado observado<select v-model="reconcileOutcome" class="field">
            <option value="observed_completed">Efeito confirmado</option>
            <option value="observed_failed">Falha confirmada / efeito ausente</option>
          </select></label
        ><label
          >Evidência da verificação<textarea
            v-model="note"
            class="field"
            minlength="10"
            maxlength="4000"
            required
            rows="3"
          ></textarea>
        </label>
        <div class="tw:flex tw:gap-3">
          <button class="primary-button" :disabled="busy || note.trim().length < 10">
            Registrar reconciliação</button
          ><button type="button" class="secondary-button" @click="reconcileId = ''">Cancelar</button>
        </div>
      </form></DataState
    ><ConfirmAction
      :action="selected"
      :busy="busy"
      :simulation="simulation"
      @close="selected = null"
      @confirm="execute()"
    />
  </section>
</template>

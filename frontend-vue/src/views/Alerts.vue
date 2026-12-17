<script setup lang="ts">
import { session } from '../stores/session';
import { computed, ref } from 'vue';
import { Search, Bell } from 'lucide-vue-next';
import PageHeader from '../components/PageHeader.vue';
import StatusBadge from '../components/StatusBadge.vue';
import DataState from '../components/DataState.vue';
import { monitor } from '../stores/monitor';
const search = ref(''),
  severity = ref('all');
const alerts = computed(() =>
  (monitor.snapshot.value?.alerts ?? []).filter(
    (a) =>
      (severity.value === 'all' || a.severity === severity.value) &&
      `${a.title} ${a.message} ${a.serviceName ?? ''}`.toLowerCase().includes(search.value.toLowerCase()),
  ),
);
</script>
<template>
  <section>
    <PageHeader
      eyebrow="SINAIS OPERACIONAIS"
      title="Alertas"
      description="Alertas do snapshot atual. O histórico de investigação está em Incidentes."
    />
    <article class="panel">
      <div class="table-toolbar">
        <label class="search-field"
          ><Search :size="17" /><input
            v-model="search"
            placeholder="Buscar alerta ou serviço"
            aria-label="Buscar alerta" /></label
        ><select v-model="severity" class="field compact-field" aria-label="Severidade">
          <option value="all">Todas as severidades</option>
          <option v-for="s in ['CRITICAL', 'HIGH', 'MEDIUM', 'WARNING']" :key="s">{{ s }}</option>
        </select>
      </div>
      <DataState
        :loading="monitor.loading.value && !monitor.snapshot.value"
        :empty="!alerts.length"
        label="Nenhum alerta para este filtro"
        ><div class="alerts-list">
          <article v-for="alert in alerts" :key="alert.id" class="alert-row">
            <span class="alert-icon"><Bell :size="19" /></span>
            <div class="tw:grow">
              <div class="tw:flex tw:items-center tw:gap-3 tw:flex-wrap">
                <h2>{{ alert.title }}</h2>
                <StatusBadge :value="alert.severity" />
              </div>
              <p>{{ alert.message }}</p>
              <div class="alert-meta">
                <span>{{ alert.serviceName || 'Recursos da VPS' }}</span
                ><span>{{ alert.source }}</span
                ><time>{{ new Date(alert.createdAt).toLocaleString('pt-BR') }}</time>
              </div>
            </div>
            <RouterLink v-if="session.canOperate.value" to="/assistant" class="text-link"
              >Diagnosticar →</RouterLink
            >
          </article>
        </div></DataState
      >
    </article>
  </section>
</template>

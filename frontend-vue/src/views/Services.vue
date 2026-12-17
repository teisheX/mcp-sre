<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Search, Server, ExternalLink } from 'lucide-vue-next';
import PageHeader from '../components/PageHeader.vue';
import StatusBadge from '../components/StatusBadge.vue';
import DataState from '../components/DataState.vue';
import { monitor } from '../stores/monitor';
const search = ref(''),
  filter = ref('all'),
  page = ref(1),
  size = 10;
const rows = computed(() =>
  (monitor.snapshot.value?.services ?? []).filter(
    (s) =>
      `${s.name} ${s.label}`.toLowerCase().includes(search.value.toLowerCase()) &&
      (filter.value === 'all' ||
        (filter.value === 'online' && s.online === true) ||
        (filter.value === 'offline' && s.online === false) ||
        (filter.value === 'unknown' && s.online === null)),
  ),
);
const pages = computed(() => Math.max(1, Math.ceil(rows.value.length / size)));
const paginated = computed(() => rows.value.slice((page.value - 1) * size, page.value * size));
watch([search, filter], () => (page.value = 1));
watch(pages, (n) => {
  page.value = Math.min(page.value, n);
});
</script>
<template>
  <section>
    <PageHeader
      eyebrow="INFRAESTRUTURA"
      title="Serviços"
      description="Diferencie processo ativo, endpoint HTTP e verificação de saúde."
    />
    <article class="panel">
      <div class="table-toolbar">
        <label class="search-field"
          ><Search :size="17" /><input
            v-model="search"
            aria-label="Buscar serviço"
            placeholder="Buscar por nome ou aplicação" /></label
        ><select v-model="filter" class="field compact-field" aria-label="Filtrar estado">
          <option value="all">Todos os estados</option>
          <option value="online">Online</option>
          <option value="offline">Offline</option>
          <option value="unknown">Indisponível</option>
        </select>
      </div>
      <DataState
        :loading="monitor.loading.value && !monitor.snapshot.value"
        :empty="!rows.length"
        label="Nenhum serviço para este filtro"
        ><div class="table-scroll">
          <table class="operational-table">
            <thead>
              <tr>
                <th>Serviço</th>
                <th>Estado</th>
                <th>Processo / sistema</th>
                <th>HTTP base</th>
                <th>Health</th>
                <th>Atualização</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="service in paginated" :key="service.name">
                <td>
                  <div class="table-name">
                    <Server :size="18" />
                    <div>
                      <strong>{{ service.label }}</strong
                      ><small>{{ service.name }}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <StatusBadge
                    :value="service.online === null ? 'unavailable' : service.online ? 'online' : 'offline'"
                  />
                </td>
                <td>
                  {{ service.status }}<small class="tw:block muted">{{ service.type }}</small>
                </td>
                <td>
                  <span v-if="service.http"
                    >{{ service.http.statusCode ?? 'Sem resposta' }}
                    <small class="muted">{{
                      service.http.responseTimeMs == null ? '' : `${service.http.responseTimeMs} ms`
                    }}</small></span
                  ><span v-else class="muted">Não coletado</span>
                </td>
                <td>{{ service.health?.statusCode ?? '—' }}</td>
                <td class="muted">{{ new Date(service.updatedAt).toLocaleTimeString('pt-BR') }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="table-pagination">
          <small>{{ rows.length }} serviços · página {{ page }} de {{ pages }}</small>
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
    <div class="message info tw:mt-5">
      <ExternalLink :size="17" /> HTTP 404 na URL base pode indicar uma rota inexistente. O estado online
      também considera o processo PM2; um erro na rota health é exibido separadamente.
    </div>
  </section>
</template>

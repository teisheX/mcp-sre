<script setup lang="ts">
import { Inbox, AlertTriangle, RefreshCw } from 'lucide-vue-next';
defineProps<{
  loading?: boolean;
  error?: string;
  empty?: boolean;
  label?: string;
}>();
defineEmits<{
  retry: [];
}>();
</script>
<template>
  <div v-if="loading" class="loading-state" role="status" aria-label="Carregando dados">
    <div v-for="n in 3" :key="n" class="skeleton"></div>
    <span class="tw:sr-only">Carregando dados</span>
  </div>
  <div v-else-if="error" class="empty-state" role="alert">
    <AlertTriangle :size="30" />
    <h3>Não foi possível atualizar</h3>
    <p>{{ error }}</p>
    <button class="secondary-button" @click="$emit('retry')">
      <RefreshCw :size="15" /> Tentar novamente
    </button>
  </div>
  <div v-else-if="empty" class="empty-state">
    <Inbox :size="32" />
    <h3>{{ label || 'Nenhum dado disponível' }}</h3>
    <p>Os registros aparecerão aqui quando estiverem disponíveis.</p>
  </div>
  <slot v-else />
</template>

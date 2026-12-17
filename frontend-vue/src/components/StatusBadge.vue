<script setup lang="ts">
import { computed } from 'vue';
const props = defineProps<{
  value?: string | null;
}>();
const tone = computed(() => {
  const v = props.value?.toLowerCase() ?? '';
  if (
    [
      'online',
      'active',
      'available',
      'up',
      'completed',
      'resolved',
      'approved_and_executed',
      'auto_executed_low_risk',
      'low',
    ].includes(v)
  )
    return 'positive';
  if (
    ['critical', 'high', 'offline', 'failed', 'execution_indeterminate', 'indeterminate', 'firing'].includes(
      v,
    )
  )
    return 'negative';
  if (['warning', 'medium', 'pending_approval', 'degraded', 'executing', 'pending'].includes(v))
    return 'caution';
  return 'neutral';
});
const names: Record<string, string> = {
  pending_approval: 'Aguardando aprovação',
  diagnosed_only: 'Diagnosticado',
  approved_and_executed: 'Executado após aprovação',
  auto_executed_low_risk: 'Consulta automática executada',
  execution_indeterminate: 'Resultado indeterminado',
  indeterminate: 'Indeterminado',
  simulated: 'Simulação',
  unavailable: 'Indisponível',
  available: 'Disponível',
  degraded: 'Parcial',
  resolved: 'Resolvido',
  ignored: 'Ignorado',
  reconciled: 'Reconciliado',
  executing: 'Em execução',
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
};
</script>
<template>
  <span class="status-badge" :class="tone"
    ><span class="status-dot"></span>{{ names[value ?? ''] ?? value ?? 'Sem dados' }}</span
  >
</template>

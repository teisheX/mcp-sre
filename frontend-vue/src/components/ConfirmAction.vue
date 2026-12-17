<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { ShieldAlert, X } from 'lucide-vue-next';
import StatusBadge from './StatusBadge.vue';
import type { Action } from '../types';
const props = defineProps<{
  action: Action | null;
  busy: boolean;
  simulation: boolean;
}>();
const emit = defineEmits<{
  confirm: [];
  close: [];
}>();
const dialog = ref<HTMLDialogElement | null>(null),
  agreed = ref(false);
watch(
  () => props.action,
  async (action) => {
    agreed.value = false;
    await nextTick();
    if (action && !dialog.value?.open) dialog.value?.showModal();
    else if (!action && dialog.value?.open) dialog.value.close();
  },
);
</script>
<template>
  <dialog
    ref="dialog"
    class="confirmation-dialog"
    aria-labelledby="confirmation-title"
    @cancel.prevent="!busy && emit('close')"
  >
    <div v-if="action">
      <div class="tw:flex tw:items-center tw:justify-between">
        <span class="warning-icon"><ShieldAlert :size="25" /></span
        ><button class="icon-button" :disabled="busy" aria-label="Fechar confirmação" @click="emit('close')">
          <X :size="20" />
        </button>
      </div>
      <h2 id="confirmation-title">Confirmar ação operacional</h2>
      <p>{{ action.description }}</p>
      <dl class="confirmation-details">
        <div>
          <dt>Alvo</dt>
          <dd>{{ action.target }}</dd>
        </div>
        <div>
          <dt>Ação</dt>
          <dd>{{ action.label }}</dd>
        </div>
        <div>
          <dt>Risco</dt>
          <dd><StatusBadge :value="action.risk" /></dd>
        </div>
      </dl>
      <p v-if="simulation" class="message warning">Executor simulado: nenhum comando será executado.</p>
      <p v-else class="message warning">
        Esta operação pode afetar serviços reais. Uma falha de resposta não significa que a ação não ocorreu.
      </p>
      <label class="confirm-checkbox"
        ><input v-model="agreed" type="checkbox" :disabled="busy" /> Entendi o alvo, o risco e o efeito desta
        ação.</label
      >
      <div class="tw:flex tw:justify-end tw:gap-3 tw:mt-6">
        <button class="secondary-button" :disabled="busy" @click="emit('close')">Cancelar</button
        ><button class="primary-button" :disabled="!agreed || busy" @click="emit('confirm')">
          {{ busy ? 'Aguardando confirmação…' : simulation ? 'Confirmar simulação' : 'Confirmar execução' }}
        </button>
      </div>
    </div>
  </dialog>
</template>

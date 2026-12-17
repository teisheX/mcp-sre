<script setup lang="ts">
import { monitor } from '../stores/monitor';
import { nextTick, ref } from 'vue';
import { Bot, Send, RotateCcw, Sparkles, ArrowRight } from 'lucide-vue-next';
import PageHeader from '../components/PageHeader.vue';
import StatusBadge from '../components/StatusBadge.vue';
import { post, errorMessage } from '../api';
import { session } from '../stores/session';
import type { Diagnosis, Alert } from '../types';
const tab = ref('chat'),
  input = ref(''),
  loading = ref(false),
  messages = ref<
    Array<{
      id: string;
      role: 'user' | 'assistant';
      text: string;
      failed?: boolean;
      retry?: string;
    }>
  >([]),
  error = ref(''),
  diagnosis = ref<Diagnosis | null>(null),
  service = ref(''),
  severity = ref('MEDIUM'),
  end = ref<HTMLElement | null>(null);
async function send(text = input.value) {
  if (!text.trim() || loading.value) return;
  input.value = '';
  loading.value = true;
  error.value = '';
  messages.value.push({ id: crypto.randomUUID(), role: 'user', text });
  try {
    const data = await post<{
      response: string;
    }>('/api/chat', { message: text });
    messages.value.push({ id: crypto.randomUUID(), role: 'assistant', text: data.response });
  } catch (e) {
    messages.value.push({
      id: crypto.randomUUID(),
      role: 'assistant',
      text: errorMessage(e),
      failed: true,
      retry: text,
    });
  } finally {
    loading.value = false;
    await nextTick();
    end.value?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'end',
    });
  }
}
async function diagnose() {
  loading.value = true;
  error.value = '';
  diagnosis.value = null;
  try {
    diagnosis.value = await post<Diagnosis>('/api/ai/diagnose', {
      alert: input.value,
      service: service.value,
      severity: severity.value,
    });
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}
function useAlert(alert: Alert) {
  input.value = alert.message;
  service.value = alert.serviceName ?? '';
  tab.value = 'diagnose';
}
</script>
<template>
  <section>
    <PageHeader
      eyebrow="APOIO À DECISÃO"
      title="Assistente IA"
      description="Investigue os sinais da infraestrutura. Sugestões não concedem permissão para executar ações."
    />
    <div v-if="!session.canOperate.value" class="message info" role="status">
      Seu perfil é somente leitura. Chat e diagnóstico exigem papel operacional.
    </div>
    <template v-else
      ><div class="segmented-control" role="tablist" aria-label="Modo de assistência">
        <button
          role="tab"
          :aria-selected="tab === 'chat'"
          :class="{ active: tab === 'chat' }"
          @click="tab = 'chat'"
        >
          Conversa</button
        ><button
          role="tab"
          :aria-selected="tab === 'diagnose'"
          :class="{ active: tab === 'diagnose' }"
          @click="tab = 'diagnose'"
        >
          Diagnóstico estruturado
        </button>
      </div>
      <article v-if="tab === 'chat'" class="panel chat-panel">
        <div class="panel-heading">
          <div class="tw:flex tw:items-center tw:gap-3">
            <span class="section-icon"><Bot :size="22" /></span>
            <div>
              <h2>Assistente SRE</h2>
              <p>Contexto do snapshot atual · conversa não persistida</p>
            </div>
          </div>
          <StatusBadge :value="loading ? 'Aguardando IA' : 'Pronto'" />
        </div>
        <div class="chat-log" aria-live="polite" aria-relevant="additions text">
          <div v-if="!messages.length" class="chat-welcome">
            <span class="bot-orbit"><Sparkles :size="30" /></span>
            <h2>Qual sinal vamos investigar?</h2>
            <p>
              O assistente recebe o estado atual dos serviços e métricas. Nenhuma ação é executada pelo chat.
            </p>
            <div class="suggestion-chips">
              <button @click="input = 'Analise as métricas atuais e explique os sinais de atenção.'">
                Analisar recursos <ArrowRight :size="14" /></button
              ><button @click="input = 'Explique o estado dos serviços e os próximos passos de diagnóstico.'">
                Investigar serviços <ArrowRight :size="14" />
              </button>
            </div>
          </div>
          <article
            v-for="message in messages"
            :key="message.id"
            class="chat-message"
            :class="[message.role, { failed: message.failed }]"
          >
            <small>{{ message.role === 'user' ? 'Você' : 'Assistente SRE' }}</small>
            <p>{{ message.text }}</p>
            <button
              v-if="message.failed && message.retry"
              class="text-link"
              :disabled="loading"
              @click="send(message.retry)"
            >
              <RotateCcw :size="14" /> Tentar novamente
            </button>
          </article>
          <div v-if="loading" class="chat-wait" role="status">
            <span></span><span></span><span></span> Analisando contexto…
          </div>
          <div ref="end"></div>
        </div>
        <form class="chat-compose" @submit.prevent="send()">
          <label for="chat-input" class="tw:sr-only">Mensagem para o assistente</label
          ><textarea
            id="chat-input"
            v-model="input"
            placeholder="Descreva o que está observando…"
            rows="2"
            maxlength="16000"
            :disabled="loading"
            @keydown.ctrl.enter.prevent="send()"
          ></textarea
          ><button class="primary-button" :disabled="loading || !input.trim()" aria-label="Enviar mensagem">
            <Send :size="18" />
          </button>
        </form>
        <small class="chat-note">Ctrl + Enter para enviar. Valide o diagnóstico antes de agir.</small>
      </article>
      <article v-else class="panel">
        <div class="panel-heading">
          <div>
            <h2>Diagnóstico estruturado</h2>
            <p>Receba impacto, risco e uma ação do catálogo permitido.</p>
          </div>
        </div>
        <form class="diagnose-form" @submit.prevent="diagnose()">
          <label for="diagnosis-alert">Alerta ou problema</label
          ><textarea
            id="diagnosis-alert"
            v-model="input"
            class="field"
            rows="5"
            maxlength="16000"
            required
          ></textarea>
          <div class="tw:grid tw:md:grid-cols-2 tw:gap-4">
            <label>Serviço (opcional)<input v-model="service" class="field" maxlength="100" /></label
            ><label
              >Severidade<select v-model="severity" class="field">
                <option>MEDIUM</option>
                <option>HIGH</option>
                <option>CRITICAL</option>
                <option>WARNING</option>
              </select></label
            >
          </div>
          <button class="primary-button" :disabled="loading || !input.trim()">
            <Sparkles :size="17" /> {{ loading ? 'Diagnosticando…' : 'Gerar diagnóstico' }}
          </button>
          <p v-if="error" class="message error" role="alert">{{ error }}</p>
        </form>
        <div v-if="diagnosis" class="diagnosis-result">
          <div class="tw:flex tw:gap-3 tw:items-center">
            <h2>Resultado da análise</h2>
            <StatusBadge :value="diagnosis.riskLevel" />
          </div>
          <h3>{{ diagnosis.diagnosis }}</h3>
          <p>{{ diagnosis.impact }}</p>
          <dl class="detail-list">
            <div>
              <dt>Ação sugerida</dt>
              <dd>{{ diagnosis.suggestedAction || 'Nenhuma' }}</dd>
            </div>
            <div>
              <dt>Confiança</dt>
              <dd>{{ diagnosis.confidence }}</dd>
            </div>
            <div>
              <dt>Aprovação necessária</dt>
              <dd>{{ diagnosis.requiresApproval ? 'Sim' : 'Sujeita à política do backend' }}</dd>
            </div>
          </dl>
          <p>{{ diagnosis.reason }}</p>
          <p class="message info">
            Este diagnóstico manual não cria nem executa um incidente automaticamente.
          </p>
        </div>
      </article>
      <details v-if="monitor.snapshot.value?.alerts.length" class="panel tw:mt-5 context-alerts">
        <summary>Usar contexto de um alerta atual</summary>
        <button
          v-for="alert in monitor.snapshot.value.alerts"
          :key="alert.id"
          class="context-alert"
          @click="useAlert(alert)"
        >
          {{ alert.title }} <ArrowRight :size="15" />
        </button></details
    ></template>
  </section>
</template>

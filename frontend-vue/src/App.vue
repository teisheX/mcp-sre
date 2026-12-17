<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  Activity,
  LayoutDashboard,
  Server,
  Bell,
  ShieldAlert,
  Radio,
  Bot,
  Terminal,
  Sun,
  Moon,
  LogOut,
  Menu,
  RefreshCw,
  ArrowUpRight,
} from 'lucide-vue-next';
import { session } from './stores/session';
import { monitor } from './stores/monitor';
import { ui } from './stores/ui';
const synthetic = import.meta.env.VITE_SYNTHETIC_DATA === 'true';
const { user } = session;
const { loading, stale, error } = monitor;
const { theme, toasts } = ui;
const route = useRoute(),
  router = useRouter(),
  open = ref(false);
const navigation = [
  { path: '/', label: 'Visão geral', icon: LayoutDashboard },
  { path: '/services', label: 'Serviços', icon: Server },
  { path: '/alerts', label: 'Alertas', icon: Bell },
  { path: '/incidents', label: 'Incidentes', icon: ShieldAlert },
  { path: '/prometheus', label: 'Prometheus', icon: Radio },
  { path: '/assistant', label: 'Assistente IA', icon: Bot },
  { path: '/actions', label: 'Ações e auditoria', icon: Terminal },
];
let polling: ReturnType<typeof setInterval> | undefined;
watch(
  user,
  (value) => {
    if (polling) clearInterval(polling);
    if (value) {
      void monitor.refresh();
      polling = setInterval(() => {
        monitor.clock.value = Date.now();
        void monitor.refresh();
      }, 10000);
    } else {
      monitor.reset();
      void router.replace('/login');
    }
  },
  { immediate: true },
);
watch(
  () => route.path,
  () => {
    open.value = false;
  },
);
onUnmounted(() => {
  if (polling) clearInterval(polling);
});
</script>
<template>
  <a href="#main-content" class="skip-link">Pular para o conteúdo</a>
  <template v-if="user">
    <div class="app-shell">
      <aside class="sidebar" :class="{ 'sidebar-open': open }" aria-label="Navegação principal">
        <RouterLink to="/" class="brand"
          ><span class="brand-symbol"><Activity :size="24" /></span
          ><span
            >MCP<span class="brand-light"> / SRE</span><small>OPERAÇÕES DE INFRAESTRUTURA</small></span
          ></RouterLink
        >
        <p class="nav-caption">WORKSPACE</p>
        <nav>
          <RouterLink
            v-for="item in navigation"
            :key="item.path"
            :to="item.path"
            class="nav-item"
            :class="{ selected: route.path === item.path }"
            ><component :is="item.icon" :size="18" /><span>{{ item.label }}</span
            ><span
              v-if="item.path === '/alerts' && monitor.snapshot.value?.alerts.length"
              class="nav-counter"
              >{{ monitor.snapshot.value.alerts.length }}</span
            ></RouterLink
          >
        </nav>
        <div class="sidebar-bottom">
          <div class="environment">
            <span class="live-dot"></span>
            <div>
              Ambiente conectado<small>{{
                user.role === 'viewer' ? 'Acesso somente leitura' : 'Acesso por permissões'
              }}</small>
            </div>
            <ArrowUpRight :size="15" />
          </div>
          <div class="identity">
            <span class="avatar">{{ (user.name || user.username).slice(0, 2).toUpperCase() }}</span>
            <div>
              <strong>{{ user.name || user.username }}</strong
              ><small>{{ user.role }}</small>
            </div>
            <button class="icon-button" aria-label="Sair da sessão" @click="session.logout()">
              <LogOut :size="18" />
            </button>
          </div>
        </div>
      </aside>
      <div class="workspace">
        <header class="topbar">
          <div class="tw:flex tw:items-center tw:gap-3">
            <button
              class="icon-button mobile-menu"
              :aria-expanded="open"
              aria-label="Alternar navegação"
              @click="open = !open"
            >
              <Menu :size="21" /></button
            ><span class="breadcrumb-label"
              >Workspace <span>/</span> <strong>{{ route.meta.title }}</strong></span
            >
          </div>
          <div class="tw:flex tw:items-center tw:gap-3">
            <span class="connection" :class="{ 'connection-error': error || stale }"
              ><span class="live-dot"></span
              >{{
                error
                  ? 'API indisponível'
                  : stale
                    ? 'Dados desatualizados'
                    : monitor.snapshot.value
                      ? 'API conectada'
                      : 'Conectando'
              }}</span
            ><button
              class="icon-button"
              :aria-label="theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'"
              @click="ui.toggle()"
            >
              <Sun v-if="theme === 'dark'" :size="18" /><Moon v-else :size="18" /></button
            ><button
              class="icon-button"
              :disabled="loading"
              aria-label="Atualizar dados"
              @click="monitor.refresh()"
            >
              <RefreshCw :size="18" :class="{ spinning: loading }" />
            </button>
          </div>
        </header>
        <main id="main-content" class="main-content" tabindex="-1">
          <div v-if="synthetic" class="message warning tw:mb-4" role="status">
            MODO DE TESTE · DADOS SINTÉTICOS
          </div>
          <div v-if="error" role="alert" aria-label="Estado da API principal" class="message error tw:mb-4">
            {{ error }} Dados anteriores, quando disponíveis, foram mantidos.
          </div>
          <div v-if="stale" role="status" class="message warning tw:mb-4">
            Snapshot desatualizado. Verifique o coletor antes de tomar uma decisão.
          </div>
          <RouterView v-slot="{ Component }"
            ><Transition name="page" mode="out-in"><component :is="Component" /></Transition
          ></RouterView>
        </main>
        <footer class="footer">
          <span>MCP SRE · Console operacional</span
          ><span>Dados observados · sem estimativas de disponibilidade histórica</span>
        </footer>
      </div>
    </div>
  </template>
  <main v-else id="main-content"><RouterView /></main>
  <div class="toast-stack" aria-live="polite" aria-atomic="false">
    <div
      v-for="toast in toasts"
      :key="toast.id"
      class="toast show"
      :class="`toast-${toast.kind}`"
      role="status"
    >
      <div class="toast-body">
        {{ toast.text
        }}<button class="toast-dismiss" aria-label="Dispensar notificação" @click="ui.dismiss(toast.id)">
          ×
        </button>
      </div>
    </div>
  </div>
</template>

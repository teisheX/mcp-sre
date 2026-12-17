import { createRouter, createWebHistory } from 'vue-router';
import { session } from './stores/session';
import Login from './views/Login.vue';
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: Login, meta: { title: 'Entrar', public: true } },
    { path: '/', component: () => import('./views/Dashboard.vue'), meta: { title: 'Visão geral' } },
    { path: '/services', component: () => import('./views/Services.vue'), meta: { title: 'Serviços' } },
    { path: '/alerts', component: () => import('./views/Alerts.vue'), meta: { title: 'Alertas' } },
    { path: '/incidents', component: () => import('./views/Incidents.vue'), meta: { title: 'Incidentes' } },
    { path: '/prometheus', component: () => import('./views/Prometheus.vue'), meta: { title: 'Prometheus' } },
    {
      path: '/assistant',
      component: () => import('./views/Assistant.vue'),
      meta: { title: 'Assistente IA' },
    },
    {
      path: '/actions',
      component: () => import('./views/Actions.vue'),
      meta: { title: 'Ações e auditoria' },
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});
router.beforeEach((to) => {
  if (!session.user.value && !to.meta.public) return '/login';
  if (session.user.value && to.path === '/login') return '/';
  document.title = `${String(to.meta.title ?? 'Operações')} · MCP SRE`;
});
export default router;

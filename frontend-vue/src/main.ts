import { createApp } from 'vue';
import App from './App.vue';
import router from './router';
import { session } from './stores/session';
import { ui } from './stores/ui';
import './style.css';
ui.apply();
await session.bootstrap();
createApp(App).use(router).mount('#app');

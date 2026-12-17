import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import deployment from '../deploy/production.json';
// Server-side override: the E2E harness must never proxy to production.
const backendTarget =
  process.env.DEV_API_PROXY_TARGET ?? `http://${deployment.bindHost}:${deployment.backendPort}`;
export default defineConfig({
  build: { target: 'es2022' },
  plugins: [vue(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 4174,
    strictPort: true,
    proxy: {
      '^/api/': { target: backendTarget },
      '^/prometheus/metrics(?:\\?.*)?$': { target: backendTarget },
    },
  },
  test: { environment: 'jsdom', include: ['src/**/*.test.ts'], restoreMocks: true },
});

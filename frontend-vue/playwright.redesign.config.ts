import { defineConfig } from '@playwright/test';
const run = process.env.REDESIGN_RUN === 'desktop' ? 'desktop-closure-fixed' : 'closure-fixed';
export default defineConfig({
  testDir: './tests',
  testMatch: 'login-redesign.spec.ts',
  workers: 1,
  timeout: 60000,
  outputDir: `../.runtime/login-redesign/browser-${run}`,
  reporter: [['list'], ['json', { outputFile: `../.runtime/login-redesign/results-${run}.json` }]],
  use: {
    baseURL: 'http://127.0.0.1:4176',
    video: 'on',
    trace: 'on',
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } },
    { name: 'tablet', use: { viewport: { width: 834, height: 1112 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    command: 'node scripts/preview-login-redesign.mjs',
    url: 'http://127.0.0.1:4176',
    reuseExistingServer: false,
    env: { DEV_API_PROXY_TARGET: 'http://127.0.0.1:1' },
  },
});

import { defineConfig, devices } from '@playwright/test';
import endpoints from '../scripts/e2e-endpoints.json' with { type: 'json' };
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  use: { baseURL: endpoints.frontend, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } },
    { name: 'tablet', use: { ...devices['Desktop Chrome'], viewport: { width: 834, height: 1112 } } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
  webServer: [
    {
      command: 'node ../scripts/isolated-e2e.mjs',
      url: `${endpoints.backend}/health`,
      reuseExistingServer: false,
      timeout: 120000,
    },
    {
      command: 'npm run dev',
      url: endpoints.frontend,
      reuseExistingServer: false,
      // Same-origin requests exercise the actual Vite proxy used by the SPA.
      env: { VITE_API_URL: '', DEV_API_PROXY_TARGET: endpoints.backend, VITE_SYNTHETIC_DATA: 'true' },
    },
  ],
});

import { defineConfig } from '@playwright/test';
import functional from './playwright.config';
export default defineConfig({
  ...functional,
  // This capture produces 15 full-page artifacts per viewport. Functional timeouts are unchanged.
  timeout: 90000,
  testMatch: 'visual.capture.ts',
  outputDir: '../.runtime/visual-capture-updated',
  reporter: 'list',
});

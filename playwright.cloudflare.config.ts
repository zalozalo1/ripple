import { defineConfig } from '@playwright/test';
export default defineConfig({
  outputDir: './test-results-cloudflare',
  testDir: './tests',
  testMatch: 'cloudflare.spec.ts',
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:8787',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});

import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests',
  testMatch: 'calls.spec.ts',
  workers: 1,
  timeout: 120_000,
  outputDir: './test-results-calls',
  use: {
    baseURL: process.env.RIPPLE_CALL_TEST_URL || 'http://127.0.0.1:3000',
    headless: true,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    permissions: ['microphone', 'camera'],
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--auto-select-tab-capture-source-by-title=Ripple',
        '--allow-http-screen-capture',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
      ],
    },
  },
});

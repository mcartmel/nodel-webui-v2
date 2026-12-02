import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'konva-portable-layout.pw.ts',
  outputDir: '../test-results/konva-portable-layout',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: 'list',
  use: { browserName: 'chromium' }
});

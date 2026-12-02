import { defineConfig } from '@playwright/test';

// Focused storage acceptance; no topology UI/build or running Nodel is needed.
export default defineConfig({
  testDir: '.', testMatch: 'konva-remembered-idb.pw.ts', outputDir: '../test-results/konva-remembered',
  timeout: 30_000, workers: 1, reporter: 'list', use: { browserName: 'chromium' }
});

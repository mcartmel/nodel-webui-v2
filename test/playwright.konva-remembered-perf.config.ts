import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.', testMatch: 'konva-remembered-perf.pw.ts', outputDir: '/tmp/kilo/konva-remembered-perf-test-results',
  timeout: 180_000, workers: 1, reporter: 'list', use: { browserName: 'chromium', viewport: { width: 1366, height: 768 } }
});

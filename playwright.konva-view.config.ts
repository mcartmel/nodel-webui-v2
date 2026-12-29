import { defineConfig } from '@playwright/test';

/** Runs the isolated Konva page with readable defaults and View preference checks. */
export default defineConfig({
  testDir: './experiments/konva-browser',
  testMatch: ['view-preferences.pw.ts'],
  outputDir: 'test-results/konva-view',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 12_000 },
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:5200', browserName: 'chromium', channel: 'chromium', viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, reducedMotion: 'reduce' },
  webServer: {
    command: 'npm run dev:experiment:konva -- --host 127.0.0.1 --port 5200 --strictPort',
    url: 'http://127.0.0.1:5200/topology-canvas.html',
    reuseExistingServer: false,
    timeout: 30_000
  }
});

import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const baseURL = process.env.KONVA_EXPERIMENT_URL;
if (!baseURL) throw new Error('Set KONVA_EXPERIMENT_URL to a standalone loopback preview URL.');
const previewURL = new URL(baseURL);
if (previewURL.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(previewURL.hostname)) {
  throw new Error('Konva visibility tests are restricted to an HTTP loopback preview.');
}

const runId = `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`;

export default defineConfig({
  testDir: '.',
  testMatch: 'konva-visibility.pw.ts',
  outputDir: join(tmpdir(), `konva-visibility-results-${runId}`),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 5_000 },
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    channel: 'chromium',
    colorScheme: 'light',
    deviceScaleFactor: 1,
    viewport: { width: 1366, height: 768 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  }
});

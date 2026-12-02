import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runId = `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`;

export default defineConfig({
  testDir: '.', testMatch: 'konva-bounded-gesture-probe.pw.ts', outputDir: join(tmpdir(), `konva-bounded-gesture-artifacts-${runId}`),
  timeout: 180_000, workers: 1, reporter: 'list', use: { browserName: 'chromium', viewport: { width: 1366, height: 768 } }
});

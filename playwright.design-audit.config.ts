import { defineConfig, devices } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import baseConfig from './playwright.config';
import { findDesignAuditProvenance } from './e2e/design-audit/runtime-audit';

const isListOnly = process.env.NODEL_DESIGN_AUDIT_LIST_ONLY === '1';
const explicitOutputPath = isListOnly ? null : process.env.NODEL_DESIGN_AUDIT_OUTPUT ?? null;
if (!isListOnly && !explicitOutputPath) {
  throw new Error('Design audit requires an explicit --output path under a run with provenance.json.');
}
const evidenceRoot = explicitOutputPath ? resolve(process.cwd(), explicitOutputPath) : resolve(process.cwd(), 'test-results');
const runProvenance = isListOnly ? null : findDesignAuditProvenance(evidenceRoot, process.cwd());
if (!isListOnly) {
  const runToken = process.env.NODEL_DESIGN_AUDIT_RUN_TOKEN;
  if (!runToken) throw new Error('Pinned browser wrapper did not provide a design-audit run token.');
  const reservationPath = `${evidenceRoot}.reservation.json`;
  if (existsSync(reservationPath)) {
    const reservation = JSON.parse(readFileSync(reservationPath, 'utf8')) as { runToken?: string; outputPath?: string };
    if (reservation.runToken !== runToken || reservation.outputPath !== evidenceRoot) {
      throw new Error(`Design audit output is reserved by an earlier run; choose a fresh --output path: ${evidenceRoot}`);
    }
  } else {
    if (existsSync(evidenceRoot)) throw new Error(`Design audit output already exists; choose a fresh --output path: ${evidenceRoot}`);
    writeFileSync(reservationPath, `${JSON.stringify({ runToken, outputPath: evidenceRoot, provenancePath: runProvenance?.provenancePath }, null, 2)}\n`, { flag: 'wx' });
  }
}

export default defineConfig({
  ...baseConfig,
  testDir: './e2e',
  testMatch: ['design-audit/**/*.spec.ts'],
  testIgnore: [],
  outputDir: evidenceRoot,
  metadata: runProvenance ? {
    designAudit: {
      runId: runProvenance.runId,
      sourceCommit: runProvenance.sourceCommit,
      provenancePath: runProvenance.provenancePath,
      evidenceRoot
    }
  } : {},
  reporter: isListOnly ? [['list']] : [
    ['list'],
    ['json', { outputFile: resolve(evidenceRoot, 'playwright-report.json') }]
  ],
  projects: [
    { name: 'chromium-light-desktop', use: { ...devices['Desktop Chrome'], colorScheme: 'light', viewport: { width: 1440, height: 1000 } } },
    { name: 'chromium-dark-desktop', use: { ...devices['Desktop Chrome'], colorScheme: 'dark', viewport: { width: 1440, height: 1000 } } },
    { name: 'chromium-light-mobile', use: { ...devices['iPhone 13'], colorScheme: 'light', viewport: { width: 390, height: 844 } } },
    { name: 'chromium-dark-mobile', use: { ...devices['iPhone 13'], colorScheme: 'dark', viewport: { width: 390, height: 844 } } },
    { name: 'chromium-forced-colors', use: { ...devices['Desktop Chrome'], colorScheme: 'light', forcedColors: 'active', viewport: { width: 1440, height: 1000 } } },
    { name: 'chromium-increased-contrast', use: { ...devices['Desktop Chrome'], colorScheme: 'light', contrast: 'more', viewport: { width: 1440, height: 1000 } } },
    { name: 'chromium-reduced-motion', use: { ...devices['Desktop Chrome'], colorScheme: 'light', reducedMotion: 'reduce', viewport: { width: 1440, height: 1000 } } },
    { name: 'chromium-320px', use: { ...devices['Desktop Chrome'], colorScheme: 'light', viewport: { width: 320, height: 800 } } },
    { name: 'firefox-light-desktop', use: { browserName: 'firefox', colorScheme: 'light', viewport: { width: 1440, height: 1000 } } },
    { name: 'webkit-light-desktop', use: { browserName: 'webkit', colorScheme: 'light', viewport: { width: 1440, height: 1000 } } }
  ]
});

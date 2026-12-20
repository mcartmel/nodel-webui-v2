import { createServer as createHttpServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { expect, test, type Download, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import type * as BackupBinding from '../src/experiments/konva-canvas/layout-backup-binding';
import type { RememberedLayout } from '../src/experiments/konva-canvas/remembered-map-model';
import type { PortableLayoutControls } from '../src/experiments/konva-canvas/portable-layout-controls';

interface PortableLayoutHarness {
  mergeCalls?: { revision: number; size: number };
  cameraApplied?: number;
  payload: string;
  failExport: boolean;
  delayNextExport: boolean;
  resolveExport?: (layout: RememberedLayout) => void;
  controls?: PortableLayoutControls;
  unbind?: () => void;
}

declare global {
  interface Window {
    portableLayoutHarness: PortableLayoutHarness;
    portableDiscoveryCalls: number;
  }
}

let vite: ViteDevServer;
let http: Server;
let origin: string;

test.beforeAll(async () => {
  vite = await createServer({
    configFile: 'vite.konva.config.ts',
    mode: 'konva-preview-test',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true, include: ['konva'] }
  });
  http = createHttpServer(vite.middlewares);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (typeof address !== 'object' || !address) throw new Error('Expected Vite loopback address');
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await Promise.all([vite.close(), new Promise<void>((resolve) => http.close(() => resolve()))]);
});

async function installFixture(page: Page): Promise<void> {
  await page.route('**/topology-canvas.html*', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<!doctype html><html><body><main><div class="view-controls"><button type="button" data-more-tools aria-expanded="false">More</button><section data-more-popover hidden><section data-device-map hidden><div data-backup-slot></div><div data-clear-slot></div></section></section></div></main></body></html>'
  }));
  await page.goto(`${origin}/topology-canvas.html?source=synthetic`);
  await page.evaluate(() => {
    const more = document.querySelector<HTMLButtonElement>('[data-more-tools]')!;
    const popover = document.querySelector<HTMLElement>('[data-more-popover]')!;
    more.addEventListener('click', () => {
      popover.hidden = !popover.hidden;
      more.setAttribute('aria-expanded', String(!popover.hidden));
    });
    const nativeFetch = window.fetch.bind(window);
    window.portableDiscoveryCalls = 0;
    window.fetch = (...args: Parameters<typeof window.fetch>) => {
      window.portableDiscoveryCalls += 1;
      return nativeFetch(...args);
    };
    window.portableLayoutHarness = {
      payload: JSON.stringify({
        format: 'nodel-topology-layout', version: 2, sourcePage: '/different.html',
        cards: [
          { key: 'simple:alpha', x: 0, y: 0, pinned: true },
          { key: 'simple:pending', x: 80, y: 90, pinned: false }
        ],
        camera: { cx: 100, cy: 200, scale: 0.8 }
      }),
      failExport: false,
      delayNextExport: false
    };
  });
  await page.evaluate(async (modulePath) => {
    const { bindLayoutBackup } = await import(modulePath) as typeof BackupBinding;
    const recovered: RememberedLayout = { cards: new Map([['simple:recovered', { x: 31, y: 42, pinned: true }]]) };
    const host = {
      sourcePage: '/topology-canvas.html',
      snapshot: () => ({ revision: 4, durable: true, layout: { cards: new Map([
        ['simple:alpha', { x: 5, y: 6, pinned: false }],
        ['simple:unrelated', { x: 20, y: 30, pinned: true }]
      ]) } }),
      apply: async (revision: number, imported: RememberedLayout) => {
        window.portableLayoutHarness.mergeCalls = { revision, size: imported.cards.size };
        if (imported.camera) window.portableLayoutHarness.cameraApplied = imported.camera.scale;
        return { status: 'committed' as const, revision: revision + 1 };
      },
      exportLayout: async (): Promise<RememberedLayout> => {
        const state = window.portableLayoutHarness;
        if (state.failExport) throw new Error('durable read unavailable');
        if (state.delayNextExport) {
          state.delayNextExport = false;
          return new Promise((resolve) => { state.resolveExport = resolve; });
        }
        return recovered;
      }
    };
    window.portableLayoutHarness.unbind = bindLayoutBackup(host);
  }, '/src/experiments/konva-canvas/layout-backup-binding.ts');
}

async function readDownload(download: Download): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(await download.path(), 'utf8')) as Record<string, unknown>;
}

async function openMoreTools(page: Page) {
  const more = page.locator('[data-more-tools]');
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  await expect(page.locator('[data-more-popover]')).toBeVisible();
}

test('portable backup binding has accessible preview, hidden styling, safe merge, and explicit fallback export', async ({ page }) => {
  await installFixture(page);
  const root = page.locator('[data-topology-layout-backup-root]');
  await openMoreTools(page);
  await expect(root.locator('.portable-layout-controls')).toHaveAttribute('aria-label', 'Portable layout backup');

  const exportButton = page.getByRole('button', { name: 'Export saved device layout', exact: true });
  const exportPromise = page.waitForEvent('download');
  await exportButton.click();
  const saved = await readDownload(await exportPromise);
  expect(saved.version).toBe(2);
  expect(saved.cards).toEqual([{ key: 'simple:recovered', x: 31, y: 42, pinned: true }]);
  expect(saved.wires).toBeUndefined();

  const preview = page.locator('[aria-label="Layout merge preview"]');
  await expect(preview).toBeHidden();
  expect(await preview.evaluate((element) => getComputedStyle(element).display)).toBe('none');
  const fileInput = page.getByLabel('Import layout file');
  const payload = await page.evaluate(() => window.portableLayoutHarness.payload);
  const unsupported = JSON.stringify({ ...JSON.parse(payload) as object, version: 1 });
  await fileInput.setInputFiles({ name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(unsupported) });
  await expect(page.getByRole('status')).toContainText('Import rejected: unsupported version.');
  await expect(preview).toBeHidden();
  await fileInput.setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(payload) });
  await expect(preview).toBeVisible();
  expect(await preview.evaluate((element) => getComputedStyle(element).display)).toBe('grid');
  await expect(preview).toContainText('different source page');
  await expect(preview).toContainText('unmatched placement');
  expect(await page.evaluate(() => window.portableLayoutHarness.mergeCalls)).toBeUndefined();
  await page.getByRole('button', { name: 'Cancel import' }).click();
  await expect(preview).toBeHidden();
  expect(await page.evaluate(() => window.portableLayoutHarness.mergeCalls)).toBeUndefined();

  await fileInput.setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(payload) });
  await page.getByRole('button', { name: 'Apply merge' }).click();
  await expect(page.getByRole('status')).toContainText('Layout merge applied');
  expect(await page.evaluate(() => window.portableLayoutHarness.mergeCalls)).toEqual({ revision: 4, size: 2 });
  expect(await page.evaluate(() => window.portableLayoutHarness.cameraApplied)).toBe(0.8);
  await expect(preview).toBeHidden();
  expect(await preview.evaluate((element) => getComputedStyle(element).display)).toBe('none');

  await page.evaluate(() => { window.portableLayoutHarness.failExport = true; });
  await exportButton.click();
  await expect(page.getByRole('status')).toContainText('Durable layout could not be read');
  const fallbackDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export current view only' }).click();
  const currentView = await readDownload(await fallbackDownload);
  expect((currentView.cards as Array<{ key: string }>).map((row) => row.key)).toEqual(['simple:alpha', 'simple:unrelated']);
  await expect(page.getByRole('status')).toContainText('Current-view-only layout exported');
  expect(await page.evaluate(() => window.portableDiscoveryCalls)).toBe(0);
  await page.evaluate(() => window.portableLayoutHarness.unbind?.());
  await expect(root).toHaveCount(0);
});

test('Cancel during delayed export-before-apply suppresses stale download but permits a fresh export', async ({ page }) => {
  await installFixture(page);
  await openMoreTools(page);
  const fileInput = page.getByLabel('Import layout file');
  const payload = await page.evaluate(() => window.portableLayoutHarness.payload);
  await fileInput.setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(payload) });
  await expect(page.getByRole('button', { name: 'Apply merge' })).toBeEnabled();

  await page.evaluate(() => { window.portableLayoutHarness.delayNextExport = true; });
  const beforeApply = page.locator('.portable-layout-controls button').filter({ hasText: 'Export saved device layout before applying' });
  await beforeApply.click();
  await expect(beforeApply).toBeDisabled();
  const exportButton = page.getByRole('button', { name: 'Export saved device layout', exact: true });
  await expect(exportButton).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel import' }).click();
  await expect(exportButton).toBeEnabled();
  await expect(beforeApply).toBeEnabled();

  let staleDownloads = 0;
  const countDownload = () => { staleDownloads += 1; };
  page.on('download', countDownload);
  const delayedResolved = await page.evaluate(() => {
    const resolve = window.portableLayoutHarness.resolveExport;
    if (!resolve) return false;
    resolve({ cards: new Map([['simple:stale', { x: 99, y: 99, pinned: true }]]) });
    return true;
  });
  expect(delayedResolved).toBe(true);
  await expect(page.getByRole('status')).toContainText('Import cancelled');
  await page.waitForTimeout(50);
  expect(staleDownloads).toBe(0);
  page.off('download', countDownload);

  const freshDownload = page.waitForEvent('download');
  await exportButton.click();
  const fresh = await readDownload(await freshDownload);
  expect(fresh.cards).toEqual([{ key: 'simple:recovered', x: 31, y: 42, pinned: true }]);
  expect(staleDownloads).toBe(0);
});

test('large v2 file preview remains cancellable on 4× throttled Chromium', async ({ page, context }) => {
  await installFixture(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const point = (x: number, y: number) => ({ x, y });
  const cards = Array.from({ length: 4096 }, (_, i) => ({ key: `simple:workstation${i.toString(16).padStart(4, '0')}${'x'.repeat(420)}`, x: i, y: i, pinned: false }));
  const geometry = { version: 1, family: 'corridor', source: { side: 'right', point: point(0, 0) }, target: { side: 'left', point: point(100, 0) },
    sourceLead: point(10, 0), targetLead: point(90, 0), bends: [] };
  const routes = Array.from({ length: 10_000 }, (_, i) => ({ fingerprint: `sha256:${i.toString(16).padStart(64, '0')}`,
    ownerKey: cards[i % cards.length]!.key, targetKey: cards[(i + 1) % cards.length]!.key, geometry }));
  const buffer = Buffer.from(JSON.stringify({ format: 'nodel-topology-layout', version: 2, cards, routes }));
  await openMoreTools(page);
  const start = performance.now();
  await page.getByLabel('Import layout file').setInputFiles({ name: 'large-layout.json', mimeType: 'application/json', buffer });
  const preview = page.getByRole('region', { name: 'Layout merge preview' });
  await expect(preview).toContainText('Legacy connection hints are kept for backup only (10000 route hints, 0 representation hints).', { timeout: 18000 });
  const elapsed = Math.round(performance.now() - start);
  await page.getByRole('button', { name: 'Cancel import' }).click();
  await expect(preview).toBeHidden();
  expect(await page.evaluate(() => window.portableLayoutHarness.mergeCalls)).toBeUndefined();
  test.info().annotations.push({ type: '4× CPU', description: `${buffer.byteLength} bytes; ${elapsed} ms file selection to merge preview` });
});

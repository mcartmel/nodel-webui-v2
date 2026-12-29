import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import type * as BackupBinding from '../src/experiments/konva-canvas/layout-backup-binding';
import type { LayoutArea } from '../src/experiments/konva-canvas/layout-area';
import type { RememberedLayout } from '../src/experiments/konva-canvas/remembered-map-model';
import type * as CanvasToolbar from '../src/experiments/konva-canvas/canvas-toolbar';

interface PortableLayoutHarness {
  mergeCalls?: { revision: number; size: number };
  cameraApplied?: number;
  payload: string;
  failExport: boolean;
  delayNextExport: boolean;
  resolveExport?: (layout: RememberedLayout) => void;
  delayApply?: boolean;
  finishApply?: () => void;
  finishFile?: () => void;
  bind?: () => void;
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
let cacheDir: string;

test.beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'konva-portable-layout-vite-'));
  vite = await createServer({
    configFile: 'vite.konva.config.ts',
    mode: 'konva-preview-test',
    cacheDir,
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { entries: ['topology-canvas.html'] }
  });
  http = createHttpServer(vite.middlewares);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (typeof address !== 'object' || !address) throw new Error('Expected Vite loopback address');
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  try { await Promise.all([vite?.close(), http && new Promise<void>((resolve) => http.close(() => resolve()))]); }
  finally { if (cacheDir) await rm(cacheDir, { recursive: true, force: true }); }
});

async function installFixture(page: Page, areas: LayoutArea[] = []): Promise<void> {
  await page.route('**/topology-canvas.html*', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<!doctype html><html lang="en" data-theme="light"><head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="stylesheet" href="/src/styles.css">
      <link rel="stylesheet" href="/src/experiments/konva-canvas/topology-map.css">
      </head><body><main class="experiment-shell"><div class="experiment-header"><div class="view-controls">
      <button type="button" data-more-tools aria-expanded="false">More</button>
      <section class="view-popover" data-more-popover hidden><div data-layout-actions>
      <button type="button" class="nodel-menu-item" data-layout-files aria-haspopup="dialog" hidden>Import / export layout…</button>
      </div><section data-device-map hidden><div data-clear-slot></div></section></section></div></div></main></body></html>`
  }));
  await page.goto(`${origin}/topology-canvas.html?source=synthetic`);
  await page.evaluate(() => {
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
  await page.evaluate(async ({ modulePath, areas }) => {
    const { bindLayoutBackup } = await import(modulePath) as typeof BackupBinding;
    const toolbarPath = '/src/experiments/konva-canvas/canvas-toolbar.ts';
    const { bindCanvasToolbar } = await import(toolbarPath) as typeof CanvasToolbar;
    const root = document.querySelector('main')!;
    bindCanvasToolbar(root);
    const recovered: RememberedLayout = { cards: new Map([['simple:recovered', { x: 31, y: 42, pinned: true }]]) };
    const host = {
      sourcePage: '/topology-canvas.html',
      snapshot: () => ({ revision: 4, durable: true, layout: { cards: new Map([
        ['simple:alpha', { x: 5, y: 6, pinned: false }],
        ['simple:unrelated', { x: 20, y: 30, pinned: true }]
      ]), ...(areas.length ? { areas: new Map(areas.map(area => [area.id, area])) } : {}) } }),
      apply: async (revision: number, imported: RememberedLayout) => {
        window.portableLayoutHarness.mergeCalls = { revision, size: imported.cards.size };
        if (window.portableLayoutHarness.delayApply) await new Promise<void>(resolve => { window.portableLayoutHarness.finishApply = resolve; });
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
    const state = window.portableLayoutHarness;
    state.bind = () => { state.unbind = bindLayoutBackup(host, root); };
    state.bind();
  }, { modulePath: '/src/experiments/konva-canvas/layout-backup-binding.ts', areas });
}

async function readDownload(download: Download): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(await download.path(), 'utf8')) as Record<string, unknown>;
}

async function openLayoutFiles(page: Page) {
  await page.locator('[data-more-tools]').click();
  const action = page.locator('[data-layout-files]');
  await expect(action.locator('svg')).toHaveAttribute('aria-hidden', 'true');
  await action.click();
  await expect(page.locator('[data-more-popover]')).toBeHidden();
  const dialog = page.getByRole('dialog', { name: 'Import / export layout' });
  await expect(dialog.getByRole('heading')).toBeFocused();
  return dialog;
}

test('portable backup binding has accessible preview, hidden styling, safe merge, and explicit fallback export', async ({ page }) => {
  await installFixture(page);
  const root = page.locator('[data-topology-layout-backup-root]');
  await openLayoutFiles(page);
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

test('delayed export-before-apply blocks Apply, downloads unless cancelled, and allows a fresh export', async ({ page }) => {
  await installFixture(page);
  await openLayoutFiles(page);
  const fileInput = page.getByLabel('Import layout file');
  const payload = await page.evaluate(() => window.portableLayoutHarness.payload);
  const file = { name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(payload) };
  const apply = page.getByRole('button', { name: 'Apply merge' });
  const cancel = page.getByRole('button', { name: 'Cancel import' });
  const beforeApply = page.getByRole('button', { name: 'Export saved device layout before applying', exact: true });
  const exportButton = page.getByRole('button', { name: 'Export saved device layout', exact: true });
  const startDelayedExport = async () => {
    await fileInput.setInputFiles(file);
    await expect(apply).toBeEnabled();
    await page.evaluate(() => { window.portableLayoutHarness.delayNextExport = true; });
    await beforeApply.click();
    await expect(beforeApply).toBeDisabled();
    await expect(exportButton).toBeDisabled();
    await expect(apply).toBeDisabled();
    await expect(cancel).toBeEnabled();
  };
  const releaseDelayedExport = (key: string) => page.evaluate(key => {
    const state = window.portableLayoutHarness;
    const resolve = state.resolveExport;
    if (!resolve) throw new Error('No delayed export to release');
    delete state.resolveExport;
    resolve({ cards: new Map([[key, { x: 99, y: 99, pinned: true }]]) });
  }, key);

  await startDelayedExport();
  await apply.evaluate((button: HTMLButtonElement) => {
    // Exercise the handler guard independently of the native disabled state.
    button.disabled = false;
    button.click();
    button.disabled = true;
  });
  expect(await page.evaluate(() => window.portableLayoutHarness.mergeCalls)).toBeUndefined();
  const requestedDownload = page.waitForEvent('download');
  await releaseDelayedExport('simple:requested');
  expect((await readDownload(await requestedDownload)).cards).toEqual([{ key: 'simple:requested', x: 99, y: 99, pinned: true }]);
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(page.getByRole('status')).toHaveText('Layout merge applied.');

  await startDelayedExport();
  await cancel.click();
  await expect(exportButton).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Layout merge preview' })).toBeHidden();

  let staleDownloads = 0;
  const countDownload = () => { staleDownloads += 1; };
  page.on('download', countDownload);
  await releaseDelayedExport('simple:stale');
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
  await openLayoutFiles(page);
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

test('Escape and Close cannot interrupt Apply; status stays inside until dismissal', async ({ page }) => {
  await installFixture(page);
  await page.evaluate(() => { window.portableLayoutHarness.delayApply = true; });
  const dialog = await openLayoutFiles(page);
  const raw = await page.evaluate(() => window.portableLayoutHarness.payload);
  await dialog.getByLabel('Import layout file').setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(raw) });
  await dialog.getByRole('button', { name: 'Apply merge' }).click();
  const status = dialog.getByRole('status');
  const close = dialog.getByRole('button', { name: 'Close' });
  await expect(status).toBeFocused();
  await expect(status).toHaveText('Applying layout merge…');
  await expect(close).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel import' })).toBeDisabled();
  await page.evaluate(() => window.portableLayoutHarness.finishApply?.());
  await expect(status).toHaveText('Layout merge applied.');
  await close.click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-more-tools]')).toBeFocused();
});

test('closing during a file read and remounting discards the old input and late result', async ({ page }) => {
  await installFixture(page);
  const dialog = await openLayoutFiles(page);
  const file = dialog.getByLabel('Import layout file');
  const preview = dialog.getByRole('region', { name: 'Layout merge preview' });
  const raw = await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = function () {
      File.prototype.text = text;
      return new Promise(resolve => { window.portableLayoutHarness.finishFile = () => { void text.call(this).then(resolve); }; });
    };
    return window.portableLayoutHarness.payload;
  });
  const payload = { name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(raw) };
  await file.setInputFiles(payload);
  await expect(preview).toContainText('Reading selected');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-more-tools]')).toBeFocused();
  await page.evaluate(() => { window.portableLayoutHarness.unbind?.(); window.portableLayoutHarness.bind?.(); });
  await openLayoutFiles(page);
  await page.evaluate(() => window.portableLayoutHarness.finishFile?.());
  await expect(preview).toBeHidden();
  await expect(file).toHaveValue('');
  await expect(dialog.getByRole('status')).toHaveText('');
  await file.setInputFiles(payload);
  await expect(preview).toContainText('unmatched placement');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await openLayoutFiles(page);
  await expect(preview).toBeHidden();
  await expect(file).toHaveValue('');
  expect(await page.evaluate(() => window.portableLayoutHarness.mergeCalls)).toBeUndefined();
});

for (const viewport of [{ width: 320, height: 480 }, { width: 390, height: 640 }]) {
  test.describe(`layout files on ${viewport.width}×${viewport.height} touch`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    test('expanded help does not push file feedback or Close below the fold', async ({ page }) => {
      const areas: LayoutArea[] = Array.from({ length: 16 }, (_, i) => ({
        id: `fixture-area-${i}`, label: `Existing area ${i}`, colour: 'teal', x: i * 200, y: 0, width: 160, height: 80
      }));
      await installFixture(page, areas);
      const dialog = await openLayoutFiles(page);
      const about = dialog.getByRole('button', { name: 'About backup contents' });
      await about.tap();
      await expect(about).toHaveAttribute('aria-expanded', 'true');
      const file = dialog.getByLabel('Import layout file');
      const status = dialog.getByRole('status');
      const close = dialog.getByRole('button', { name: 'Close', exact: true });
      const expectFooterVisible = async () => {
        await expect(status).toBeInViewport({ ratio: 1 });
        await expect(close).toBeInViewport({ ratio: 1 });
      };
      const chooseFile = async (raw: string) => {
        const chooser = page.waitForEvent('filechooser');
        await file.tap();
        await (await chooser).setFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(raw) });
      };
      await chooseFile('{');
      await expect(status).toHaveText(/Import rejected: malformed/u);
      await expect(file).toBeFocused();
      await expect(file).toBeInViewport({ ratio: 1 });
      await expectFooterVisible();

      const raw = await page.evaluate(() => window.portableLayoutHarness.payload);
      // Enough area conflicts to exercise a long preview, not only a long help paragraph.
      await chooseFile(JSON.stringify({ ...JSON.parse(raw) as object, version: 3,
        areas: areas.map(area => ({ ...area, label: `Updated ${area.label}` })) }));
      const preview = dialog.getByRole('region', { name: 'Layout merge preview' });
      const summary = preview.getByText(/^Version 3 backup:/u);
      await expect(status).toHaveText('Review the merge preview. Nothing has changed yet.');
      await expect(summary).toBeFocused();
      await expect(summary).toBeInViewport({ ratio: 1 });
      await expect(about).toHaveAttribute('aria-expanded', 'true');
      await expectFooterVisible();

      const scrollers = await dialog.evaluate(root => [root, ...root.querySelectorAll('*')].filter(element =>
        /^(auto|scroll)$/u.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight).length);
      expect(scrollers).toBe(1);
      await expect(preview.getByRole('list', { name: 'Area conflicts' }).getByRole('listitem')).toHaveCount(16);
      for (const button of [preview.getByRole('button', { name: /before applying$/u }), preview.getByRole('button', { name: 'Apply merge' }),
        preview.getByRole('button', { name: 'Cancel import' }), about, close]) {
        await page.keyboard.press('Tab');
        await expect(button).toBeFocused();
        await expect(button).toBeInViewport({ ratio: 1 });
        await expectFooterVisible();
      }
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();
      await expect(page.locator('[data-more-tools]')).toBeFocused();
      expect(await page.evaluate(() => window.portableDiscoveryCalls)).toBe(0);
    });
  });
}

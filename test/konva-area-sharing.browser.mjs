// Run with node test/konva-area-sharing.browser.mjs. HTTP is loopback-only;
// persistence uses Chromium's real IndexedDB implementation.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const cacheDir = await mkdtemp(join(tmpdir(), 'konva-area-sharing-vite-'));
const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', cacheDir,
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, colorScheme: 'light' });
  const failures = [];
  /** @type {string[]} */ const restRequests = [];
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => { if (message.type() === 'error') failures.push(`console: ${message.text()}`); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { failures.push(`external request: ${url.href}`); return route.abort(); }
    if (!url.pathname.includes('/REST')) return route.continue();
    restRequests.push(url.pathname);
    if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { 'Area sharing fixture': {} } } });
    if (url.pathname === '/REST/nodeURLs' || url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
    if (url.pathname.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
    failures.push(`unexpected REST request: ${url.pathname}`);
    return route.abort();
  });

  try {
    await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=on`);
    const stage = page.locator('.konvajs-content');
    await expect(stage).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-area-tool]')).toBeVisible();
    assert.equal(await page.evaluate(() => typeof indexedDB.open), 'function', 'browser exposes real IndexedDB');

    const openMore = async () => {
      const more = page.locator('[data-more-tools]');
      if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    };
    const openAreas = async () => {
      await openMore();
      await page.locator('[data-area-list]').click();
      await expect(page.locator('.canvas-area-editor')).toBeVisible();
    };
    /** @param {string} label @param {number} x */
    const createArea = async (label, x) => {
      await openAreas();
      const editor = page.locator('.canvas-area-editor');
      await editor.getByRole('button', { name: 'Create area' }).click();
      await editor.locator('[name="label"]').fill(label);
      await editor.locator('[name="x"]').fill(String(x));
      await editor.locator('[name="y"]').fill('140');
      await editor.locator('[name="width"]').fill('220');
      await editor.locator('[name="height"]').fill('120');
      await editor.getByRole('button', { name: 'Save area' }).click();
      await expect(page.locator('[data-canvas-undo]')).toBeEnabled();
    };
    await createArea('Import target', 100);
    await createArea('Keep this area', 420);

    // Export from the visible UI, then reload to verify the durable IDB-backed areas.
    const backup = page.getByRole('dialog', { name: 'Import / export layout' });
    const openBackup = async () => {
      await openMore();
      await page.locator('[data-layout-files]').click();
      await expect(backup).toBeVisible();
    };
    const closeBackup = () => backup.getByRole('button', { name: 'Close', exact: true }).click();
    await openBackup();
    const downloadPromise = page.waitForEvent('download');
    await backup.getByRole('button', { name: 'Export saved device layout' }).click();
    const download = await downloadPromise;
    /** @typedef {{id: string; label: string; colour: string; x: number; y: number; width: number; height: number}} Area */
    /** @typedef {{format: string; version: number; areas: Area[]}} ExportPayload */
    /** @param {string} raw @returns {ExportPayload} */
    const parseExport = raw => {
      const parsed = /** @type {unknown} */ (JSON.parse(raw));
      return /** @type {ExportPayload} */ (parsed);
    };
    const exported = parseExport(await readFile(await download.path(), 'utf8'));
    assert.equal(exported.format, 'nodel-topology-layout');
    assert.equal(exported.version, 3, 'an export containing areas uses v3');
    assert.deepEqual(exported.areas.map(area => area.label).sort(), ['Import target', 'Keep this area']);
    const targetId = exported.areas.find(area => area.label === 'Import target').id;
    await page.reload();
    await expect(stage).toBeVisible({ timeout: 15000 });
    await openAreas();
    const editor = page.locator('.canvas-area-editor');
    await expect(editor.locator('.canvas-area-row-name')).toHaveCount(2);

    // Modify the exported record by its stable ID and add one. Existing unlisted
    // area stays put; applying the same file again must not create another row.
    const v3Import = { ...exported, areas: [
      ...exported.areas.map(area => area.id === targetId ? { ...area, label: 'Imported update', x: 175 } : area),
      { id: 'shared-added-area', label: 'Imported addition', colour: 'teal', x: 700, y: 140, width: 210, height: 110 }
    ] };
    const importFile = async payload => {
      await openBackup();
      await backup.locator('input[type="file"]').setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) });
      await expect(page.getByRole('region', { name: 'Layout merge preview' })).toBeVisible();
      await page.getByRole('button', { name: 'Apply merge' }).click();
      await expect(page.locator('.portable-layout-status')).toHaveText('Layout merge applied.');
      await closeBackup();
    };
    await importFile(v3Import);
    await openAreas();
    await expect(editor.locator('.canvas-area-row-name')).toHaveCount(3);
    assert.deepEqual((await editor.locator('.canvas-area-row-name').allTextContents()).sort(), ['Imported addition', 'Imported update', 'Keep this area']);
    await openBackup();
    const mergedExportPromise = page.waitForEvent('download');
    await backup.getByRole('button', { name: 'Export saved device layout' }).click();
    const mergedDownload = await mergedExportPromise;
    await closeBackup();
    const merged = parseExport(await readFile(await mergedDownload.path(), 'utf8'));
    assert.equal(merged.areas.find(area => area.id === targetId).x, 175, 'same ID was updated, not replaced by label');
    assert.equal(merged.areas.length, 3);

    await importFile(v3Import);
    await openAreas();
    await expect(editor.locator('.canvas-area-row-name')).toHaveCount(3);
    assert.deepEqual((await editor.locator('.canvas-area-row-name').allTextContents()).sort(), ['Imported addition', 'Imported update', 'Keep this area']);

    // v2 has no areas field; it must not be interpreted as an instruction to delete.
    await importFile({ format: 'nodel-topology-layout', version: 2, sourcePage: '/topology-canvas.html', cards: [] });
    await openAreas();
    await expect(editor.locator('.canvas-area-row-name')).toHaveCount(3);
    assert.deepEqual((await editor.locator('.canvas-area-row-name').allTextContents()).sort(), ['Imported addition', 'Imported update', 'Keep this area']);

    // Compact viewport + keyboard-only entry into the area list (responsive UI).
    await page.setViewportSize({ width: 320, height: 640 });
    await editor.getByRole('button', { name: 'Close area editor' }).click();
    await page.locator('[data-more-tools]').focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-area-list]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.canvas-area-editor')).toBeVisible();
    const narrow = await page.evaluate(() => {
      const { clientWidth: width, scrollWidth } = document.documentElement;
      const overflow = [...document.querySelectorAll('main *')].flatMap(element => {
        const rect = element.getBoundingClientRect();
        return rect.right > width + 1 ? [`${element.tagName}.${element.getAttribute('class') ?? ''} (${rect.right.toFixed(1)})`] : [];
      });
      return { width, scrollWidth, overflow: overflow.slice(0, 12) };
    });
    assert.ok(narrow.scrollWidth <= narrow.width + 1, `320px viewport has no page-level horizontal overflow (${narrow.scrollWidth}/${narrow.width}): ${narrow.overflow.join(', ')}`);
    await editor.getByRole('button', { name: 'Close area editor' }).click();
    await openBackup();
    await backup.locator('input[type="file"]').setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(v3Import)) });
    await expect(backup.getByRole('region', { name: 'Layout merge preview' })).toBeVisible();
    const compact = await backup.evaluate(dialog => ({ width: dialog.clientWidth, scrollWidth: dialog.scrollWidth }));
    assert.ok(compact.scrollWidth <= compact.width + 1, `320px layout preview fits without horizontal scrolling (${compact.scrollWidth}/${compact.width})`);
    await page.keyboard.press('Escape');
    await expect(backup).toBeHidden();
    await expect(page.locator('[data-more-tools]')).toBeFocused();

    assert.ok(restRequests.includes('/REST'), 'local inventory mock was exercised');
    assert.ok(restRequests.some(path => path.endsWith('/REST/remote')), 'remote interface mock was exercised');
    assert.deepEqual(failures, [], failures.join('\n'));
    process.stdout.write('Area sharing passed: real IndexedDB reload, v3 export/import merge by ID, repeat without duplicates, v2 no-delete, 320px keyboard UI, and loopback-only mocked discovery.\n');
  } finally { await page.close(); }
} finally { await browser?.close(); await server.close(); await rm(cacheDir, { recursive: true, force: true }); }

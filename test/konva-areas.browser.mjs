// Run with node test/konva-areas.browser.mjs. All HTTP is isolated to Vite loopback.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, colorScheme: 'light' });
  const failures = [];
  const restRequests = /** @type {string[]} */ ([]);
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => { if (message.type() === 'error') failures.push(`console: ${message.text()}`); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { failures.push(`external request: ${url.href}`); return route.abort(); }
    if (!url.pathname.includes('/REST')) return route.continue();
    restRequests.push(url.pathname);
    if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { 'Area fixture': {} } } });
    if (url.pathname === '/REST/nodeURLs' || url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
    if (url.pathname === '/nodes/Area%20fixture/REST/remote' || url.pathname === '/nodes/Area fixture/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
    if (url.pathname.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
    failures.push(`unexpected REST request: ${url.pathname}`);
    return route.abort();
  });

  try {
    await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=on`);
    const openAreaList = async () => {
      await page.locator('[data-more-tools]').click();
      await page.locator('[data-area-list]').click();
    };
    const stage = page.locator('.konvajs-content');
    await expect(stage).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-area-tool]')).toBeVisible();
    await expect(page.locator('[data-area-list]')).toBeHidden();

    // Draw a new area on an otherwise blank canvas. Its editor remains an isolated draft.
    await page.locator('[data-area-tool]').click();
    const bounds = await stage.boundingBox();
    assert.ok(bounds, 'Konva stage has a measurable viewport');
    const start = { x: bounds.x + bounds.width * .2, y: bounds.y + bounds.height * .25 };
    const finish = { x: bounds.x + bounds.width * .66, y: bounds.y + bounds.height * .62 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(finish.x, finish.y, { steps: 8 });
    await page.mouse.up();
    const editor = page.locator('.canvas-area-editor');
    await expect(editor).toBeVisible();
    await editor.locator('[name="label"]').fill('North work area');
    await editor.locator('[name="x"]').fill('250');
    await editor.locator('[name="y"]').fill('160');
    await editor.locator('[name="width"]').fill('260');
    await editor.locator('[name="height"]').fill('160');
    await editor.locator('[data-colour="teal"]').click();
    await editor.getByRole('button', { name: 'Save area' }).click();
    await expect(editor).toBeHidden();
    await expect(page.locator('[data-canvas-undo]')).toBeEnabled();

    // The stage includes Konva's rendered canvas; later list/edit assertions
    // exercise the persisted record driving that paint layer.
    const paintEvidence = await page.evaluate(() => {
      const stageNode = document.querySelector('.konvajs-content');
      const canvases = [...(stageNode?.querySelectorAll('canvas') ?? [])];
      return { canvases: canvases.length, names: [...document.querySelectorAll('.topology-layer')].map(node => node.getAttribute('data-layer')) };
    });
    assert.ok(paintEvidence.canvases > 0, 'Konva has rendered stage canvases');

    // More -> Areas is the public entry to list/create, and list actions edit persisted areas.
    await page.locator('[data-more-tools]').click();
    const areaListButton = page.locator('[data-area-list]');
    await expect(areaListButton).toBeVisible();
    await areaListButton.click();
    await expect(editor).toBeVisible();
    await expect(editor.locator('.canvas-area-row-name')).toHaveText('North work area');
    await editor.getByRole('button', { name: 'Edit area North work area' }).click();
    await expect(editor.locator('[name="x"]')).toHaveValue('250');
    await editor.locator('[name="label"]').fill('North workshop');
    await editor.locator('[name="x"]').fill('265');
    await editor.locator('[name="y"]').fill('175');
    await editor.getByRole('button', { name: 'Save area' }).click();
    await expect(page.locator('[data-canvas-undo]')).toBeEnabled();
    await page.locator('[data-canvas-undo]').click();
    await openAreaList();
    await expect(editor.locator('.canvas-area-row-name')).toContainText('North work area');
    await editor.getByRole('button', { name: 'Edit area North work area' }).click();
    await editor.locator('[name="label"]').fill('North workshop');
    await editor.locator('[name="x"]').fill('265');
    await editor.locator('[name="y"]').fill('175');
    await editor.getByRole('button', { name: 'Save area' }).click();

    // Ensure IDB survives a full navigation and the area list is reconstructed from it.
    await page.reload();
    await expect(page.locator('[data-area-tool]')).toBeVisible();
    await openAreaList();
    await expect(editor.locator('.canvas-area-row-name')).toHaveText('North workshop');
    await editor.getByRole('button', { name: 'Close area editor' }).click();

    // Read the actual transparent Konva scene canvas. Locate the teal filled
    // region from its pixels, rather than guessing a camera/world transform.
    const areaPaint = async () => page.evaluate(() => {
      const canvases = [...(document.querySelector('.konvajs-content')?.querySelectorAll('canvas') ?? [])];
      const painted = canvases.map((canvas, index) => {
        const context = canvas.getContext('2d');
        if (!context || !canvas.width || !canvas.height) return undefined;
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1, count = 0;
        let inkLeft = canvas.width, inkTop = canvas.height, inkRight = -1, inkBottom = -1;
        let hash = 2166136261;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          const x = (offset / 4) % canvas.width;
          const y = Math.floor(offset / 4 / canvas.width);
          const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2], a = pixels[offset + 3];
          if (a > 0) {
            inkLeft = Math.min(inkLeft, x); inkTop = Math.min(inkTop, y);
            inkRight = Math.max(inkRight, x); inkBottom = Math.max(inkBottom, y);
          }
          hash = Math.imul(hash ^ a, 16777619) >>> 0;
          hash = Math.imul(hash ^ r, 16777619) >>> 0;
          hash = Math.imul(hash ^ g, 16777619) >>> 0;
          hash = Math.imul(hash ^ b, 16777619) >>> 0;
          if (a > 0 && r > 120 && r < 235 && g > r + 10 && b > r + 10 && Math.abs(g - b) < 40) {
            minX = Math.min(minX, x); minY = Math.min(minY, y);
            maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); count++;
          }
        }
        const rect = canvas.getBoundingClientRect();
        const xScale = rect.width / canvas.width, yScale = rect.height / canvas.height;
        const bounds = count ? {
          left: rect.left + minX * xScale, top: rect.top + minY * yScale,
          right: rect.left + (maxX + 1) * xScale, bottom: rect.top + (maxY + 1) * yScale
        } : undefined;
        const centerAlpha = count ? pixels[(Math.floor((minY + maxY) / 2) * canvas.width + Math.floor((minX + maxX) / 2)) * 4 + 3] : 0;
        const gapX = Math.max(0, Math.min(canvas.width - 1, minX - 12));
        const gapY = Math.floor((minY + maxY) / 2);
        const gapAlpha = count ? pixels[(gapY * canvas.width + gapX) * 4 + 3] : -1;
        const opaqueBounds = inkRight >= 0 ? [inkLeft, inkTop, inkRight, inkBottom] : null;
        return { index, count, bounds, centerAlpha, gapAlpha, hash, opaqueBounds };
      });
      return painted;
    });
    const labelPaintBefore = await areaPaint();
    const areaLayerBefore = labelPaintBefore.find(layer => layer?.count && layer.count > 1000);
    assert.ok(areaLayerBefore?.bounds, `teal area pixels exist in a Konva scene canvas: ${JSON.stringify(labelPaintBefore)}`);
    assert.ok(areaLayerBefore.centerAlpha > 0, 'area interior is non-transparent in its scene canvas');
    assert.equal(areaLayerBefore.gapAlpha, 0, 'canvas is transparent in a gap just outside the area');
    const stableOtherLayerBounds = labelPaintBefore.filter(layer => layer && layer.index !== areaLayerBefore.index).map(layer => [layer.index, layer.opaqueBounds]);
    const labelStart = { x: areaLayerBefore.bounds.left + 35, y: areaLayerBefore.bounds.top + 13 };
    await page.mouse.move(labelStart.x, labelStart.y);
    await page.mouse.down();
    await page.mouse.move(labelStart.x + 45, labelStart.y + 30, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('[data-canvas-undo]')).toBeEnabled();
    const labelPaintAfter = await areaPaint();
    const movedAreaLayer = labelPaintAfter[areaLayerBefore.index];
    assert.ok(movedAreaLayer?.bounds, 'area remains painted after label drag');
    assert.ok(movedAreaLayer.bounds.left > areaLayerBefore.bounds.left + 20,
      `physical label drag moved the painted area right: ${JSON.stringify({ before: areaLayerBefore.bounds, after: movedAreaLayer.bounds })}`);
    assert.ok(movedAreaLayer.bounds.top > areaLayerBefore.bounds.top + 12,
      `physical label drag moved the painted area down: ${JSON.stringify({ before: areaLayerBefore.bounds, after: movedAreaLayer.bounds })}`);
    assert.deepEqual(labelPaintAfter.filter(layer => layer && layer.index !== areaLayerBefore.index).map(layer => [layer.index, layer.opaqueBounds]),
      stableOtherLayerBounds, 'area label drag leaves all non-area scene geometry (including node positions) unchanged');

    // A short label press selects the area (and exposes corner handles) while
    // opening the editor. Keep it open so the controller retains the selected ID.
    await page.mouse.click(movedAreaLayer.bounds.left + 45, movedAreaLayer.bounds.top + 10);
    await expect(editor).toBeVisible();
    const selectedPaint = await areaPaint();
    const selectedAreaLayer = selectedPaint[areaLayerBefore.index];
    assert.ok(selectedAreaLayer?.bounds, 'selected area remains painted with active corner handles');

    // Selected-corner handle pixels extend a few CSS pixels beyond the fill;
    // dragging that active southeast handle must enlarge the painted region.
    const resizeStart = { x: selectedAreaLayer.bounds.right - 3, y: selectedAreaLayer.bounds.bottom - 3 };
    await page.mouse.move(resizeStart.x, resizeStart.y);
    await page.mouse.down();
    await page.mouse.move(resizeStart.x + 42, resizeStart.y + 28, { steps: 6 });
    await page.mouse.up();
    const resizedPaint = await areaPaint();
    const resizedAreaLayer = resizedPaint[areaLayerBefore.index];
    assert.ok(resizedAreaLayer?.bounds, 'area remains painted after corner resize');
    assert.ok(resizedAreaLayer.bounds.right > selectedAreaLayer.bounds.right + 25,
      `physical southeast-corner drag enlarged painted width: ${JSON.stringify({ selected: selectedAreaLayer.bounds, resized: resizedAreaLayer.bounds })}`);
    assert.ok(resizedAreaLayer.bounds.bottom > selectedAreaLayer.bounds.bottom + 15,
      `physical southeast-corner drag enlarged painted height: ${JSON.stringify({ selected: selectedAreaLayer.bounds, resized: resizedAreaLayer.bounds })}`);
    assert.deepEqual(resizedPaint.filter(layer => layer && layer.index !== areaLayerBefore.index).map(layer => [layer.index, layer.opaqueBounds]),
      stableOtherLayerBounds,
      `area corner resize leaves all non-area scene geometry unchanged; area=${JSON.stringify(movedAreaLayer.bounds)}, point=${JSON.stringify(resizeStart)}`);

    const readAreaGeometry = async () => {
      await openAreaList();
      await editor.getByRole('button', { name: 'Edit area North workshop' }).click();
      const value = await editor.evaluate(form => Object.fromEntries(['x', 'y', 'width', 'height'].map(name => [name,
        Number(form.querySelector(`[name="${name}"]`)?.value)])));
      await editor.getByRole('button', { name: 'Cancel' }).click();
      return value;
    };
    const geometryAfterGestures = await readAreaGeometry();
    assert.ok(geometryAfterGestures.x > 265 && geometryAfterGestures.y > 175, `label drag saved moved coordinates: ${JSON.stringify(geometryAfterGestures)}`);
    assert.ok(geometryAfterGestures.width > 260 && geometryAfterGestures.height > 160, `corner resize saved larger dimensions: ${JSON.stringify(geometryAfterGestures)}`);
    await page.keyboard.press('Control+z');
    const afterResizeUndo = await readAreaGeometry();
    assert.equal(afterResizeUndo.width, 260, 'Ctrl-Z undoes corner resize width');
    assert.equal(afterResizeUndo.height, 160, 'Ctrl-Z undoes corner resize height');
    assert.ok(afterResizeUndo.x > 265 && afterResizeUndo.y > 175, 'resize Undo keeps the preceding label drag');

    // Palette changes are persisted browser UI preferences; the canvas remains usable in both themes.
    await page.locator('[data-view-preferences]').click();
    await page.locator('[data-theme-select]').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.locator('[data-view-preferences]').click();
    await page.screenshot({ path: '/tmp/kilo/areas-dark.png', fullPage: true });
    await page.locator('[data-view-preferences]').click();
    await page.locator('[data-theme-select]').selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.locator('[data-view-preferences]').click();
    await page.screenshot({ path: '/tmp/kilo/areas-light.png', fullPage: true });

    // Undo the preceding area edit, then test the default create path from Areas…
    await page.keyboard.press('Escape');
    const undo = page.locator('[data-canvas-undo]');
    if (await undo.isEnabled()) await undo.click();
    await openAreaList();
    await editor.getByRole('button', { name: 'Create area' }).click();
    await editor.locator('[name="label"]').fill('Created from list');
    await editor.getByRole('button', { name: 'Save area' }).click();
    await expect(undo).toBeEnabled();
    await openAreaList();
    await expect(editor.locator('.canvas-area-row-name')).toHaveCount(2);
    assert.deepEqual((await editor.locator('.canvas-area-row-name').allTextContents()).sort(), ['Created from list', 'North workshop']);
    await editor.getByRole('button', { name: 'Edit area North workshop' }).click();
    page.once('dialog', dialog => dialog.accept());
    await editor.getByRole('button', { name: 'Delete area' }).click();
    await expect(page.locator('[data-canvas-undo]')).toBeEnabled();
    await page.reload();
    await openAreaList();
    await expect(editor.locator('.canvas-area-row-name')).toHaveText('Created from list');

    assert.ok(restRequests.includes('/REST'), 'mock local inventory endpoint was exercised');
    assert.ok(restRequests.some(path => path.endsWith('/REST/remote')), 'mock remote endpoint was exercised');
    assert.deepEqual(failures, [], failures.join('\n'));
    process.stdout.write('Area workflows passed: draw/edit/save, reload persistence, list/create/delete, undo, and light/dark themes\n');
    process.stdout.write(`REST requests: ${restRequests.length}; screenshots: /tmp/kilo/areas-light.png, /tmp/kilo/areas-dark.png\n`);
  } finally {
    await page.close();
  }
} finally { await browser?.close(); await server.close(); }

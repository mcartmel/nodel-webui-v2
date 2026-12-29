// Run with node test/konva-area-focus.browser.mjs. All REST responses are mocked on loopback.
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/*', async route => {
    const { origin: target, pathname } = new URL(route.request().url());
    if (target !== origin) { failures.push(`Unexpected external request: ${target}`); return route.abort(); }
    if (pathname === '/REST') return route.fulfill({ json: { nodes: { 'Area fixture': {} } } });
    if (pathname === '/REST/nodeURLs' || pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
    if (pathname.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
    if (pathname.includes('/REST')) { failures.push(`Unexpected REST request: ${pathname}`); return route.abort(); }
    return route.continue();
  });
  await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=on`);
  const stage = page.locator('.canvas-stage');
  const content = page.locator('.konvajs-content');
  const editor = page.locator('.canvas-area-editor');
  const name = editor.locator('[name="label"]');
  const undo = page.locator('[data-canvas-undo]');
  const areaTool = page.locator('[data-area-tool]');
  await expect(areaTool).toBeVisible({ timeout: 15000 });
  const bounds = await content.boundingBox();
  assert.ok(bounds);
  const start = { x: bounds.x + bounds.width * 0.19, y: bounds.y + bounds.height * 0.24 };
  const end = { x: bounds.x + bounds.width * 0.46, y: bounds.y + bounds.height * 0.45 };
  const label = { x: start.x + 15, y: start.y + 14 };
  const drag = { x: label.x + 65, y: label.y + 55 };
  const render = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const scale = () => page.evaluate(() => {
    const { Konva } = /** @type {Window & {Konva: {stages: {scaleX(): number}[]}}} */ (window);
    const stage = Konva.stages[0];
    if (!stage) throw new Error('Expected a Konva stage');
    return stage.scaleX();
  });
  await areaTool.click();
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
  await expect(name).toBeFocused();
  await name.fill('Area focus regression');
  const x = await editor.locator('[name="x"]').inputValue();
  await editor.getByRole('button', { name: 'Save area' }).click();
  await expect(stage).toBeFocused();
  await expect(undo).toBeEnabled();
  await render();
  const initialScale = await scale();

  // A label click transfers focus from the canvas into the editor without its blur canceling the form.
  await page.mouse.click(label.x, label.y);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('Area focus regression');
  await page.mouse.down();
  await expect(stage).toBeFocused();
  await page.mouse.move(drag.x, drag.y, { steps: 3 });
  await expect(editor).toBeHidden();
  await page.mouse.wheel(0, 120);
  await render();
  assert.equal(await scale(), initialScale);
  await page.mouse.up();
  await expect(page.locator('[data-move-status]')).toContainText('Area updated');
  await expect(stage).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(undo).toBeDisabled();
  await render();
  await page.mouse.click(label.x, label.y);
  await expect(name).toBeFocused();
  await expect(editor.locator('[name="x"]')).toHaveValue(x);

  // Enqueue wheel zoom, then claim and release a label without committing a
  // layout transaction. Nothing else will block the frame after release.
  await content.evaluate((surface, label) => {
    const mouse = { bubbles: true, cancelable: true, clientX: label.x, clientY: label.y };
    surface.dispatchEvent(new WheelEvent('wheel', { ...mouse, deltaY: 120 }));
    const pointer = { ...mouse, isPrimary: true, pointerId: 51, pointerType: 'mouse', button: 0 };
    surface.dispatchEvent(new PointerEvent('pointerdown', pointer));
    surface.dispatchEvent(new PointerEvent('pointerup', pointer));
  }, label);
  await render();
  assert.equal(await scale(), initialScale);
  await expect(name).toBeFocused();
  await expect(editor.locator('[name="x"]')).toHaveValue(x);

  // External focus must still tear down a live press, and the canceled
  // gesture must never steal focus or claim the external Ctrl+Z.
  await page.mouse.down();
  await page.mouse.move(drag.x, drag.y, { steps: 3 });
  await page.evaluate(() => {
    const outside = document.createElement('input');
    outside.id = 'external-area-focus';
    document.body.append(outside);
    outside.focus();
    outside.addEventListener('keydown', event => {
      queueMicrotask(() => { outside.dataset.prevented = String(event.defaultPrevented); });
    });
  });
  await page.mouse.up();
  const outside = page.locator('#external-area-focus');
  await expect(outside).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(outside).toHaveAttribute('data-prevented', 'false');
  await expect(undo).toBeDisabled();
  await page.mouse.click(label.x, label.y);
  await expect(editor.locator('[name="x"]')).toHaveValue(x);
  await page.mouse.wheel(0, 120);
  await expect.poll(scale).toBeLessThan(initialScale);
  assert.deepEqual(failures, []);
  process.stdout.write('Area focus, keyboard Undo, external blur, and active/queued wheel regressions passed\n');
} finally {
  await browser?.close();
  await server.close();
}

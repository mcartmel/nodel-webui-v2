// Run with node test/konva-discovery-hint.browser.mjs. All inventory responses are mocked.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-discovery-hint-vite-cache', server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  for (const [width, height] of [[320, 200], [1280, 720]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.includes('/REST')) return route.abort();
        if (url.pathname !== '/discovery-hint-fixture') return route.continue();
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
          <html data-topology-navigation-started>
          <meta charset="UTF-8">
          <link rel="stylesheet" href="/src/styles.css">
          <link rel="stylesheet" href="/src/experiments/konva-canvas/topology-map.css">
          <main class="experiment-shell" data-topology-real-mode="true"><header class="experiment-header">
            <button type="button" data-discovery-toggle></button>
            <section class="nodel-panel" data-discovery-panel aria-label="Discovery details" hidden></section>
          </header></main>
          <script type="module">
            import { bindCanvasHints } from '/src/experiments/konva-canvas/canvas-controls.ts';
            import { createDiscoveryPanel } from '/src/experiments/konva-canvas/discovery-panel.ts';
            import { buildLocalGraph } from '/src/experiments/konva-canvas/local-graph.ts';
            const root = document.querySelector('main');
            const controller = createDiscoveryPanel(root, () => false);
            bindCanvasHints(root);
            const graph = buildLocalGraph({ locals: [{ name: 'Retained', readState: 'read', actions: [], events: [] }] });
            const publish = failed => controller.update(graph, {
              discoveries: [], results: [], finish: 'complete', paused: false,
              inventory: { state: failed ? 'failed' : 'complete', local: failed ? 'unknown' : 'known',
                coverage: 'HTTP advertisements only', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
              counts: { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0,
                invalid: 0, lookupFailed: 0, noRoute: 0 }
            });
            publish(true);
            document.addEventListener('recover-inventory', () => publish(false));
          </script>` });
      });
      await page.goto(`${origin}/discovery-hint-fixture`);
      const toggle = page.locator('[data-discovery-toggle]');
      const panel = page.getByRole('dialog', { name: 'Discovery details' });
      const tooltip = page.locator('.canvas-control-tooltip-discovery');
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute('data-hint-inventory', 'failed');

      // No focused element inside the canvas: Escape must also dismiss a mouse-only tooltip.
      await page.mouse.move(width - 10, height - 10);
      await toggle.hover();
      await expect(tooltip.locator('.canvas-control-tooltip-count')).toHaveText('1 node');
      await expect(tooltip.locator('.canvas-control-tooltip-row').first().locator('span').last()).toHaveText('failed');
      await expect(toggle).toHaveAccessibleDescription(/^1 node\..*HTTP inventory failed\./);
      const triggerBounds = await toggle.boundingBox();
      const tipBounds = await tooltip.boundingBox();
      assert.ok(tipBounds.x >= 0 && tipBounds.y >= 0 && tipBounds.x + tipBounds.width <= width && tipBounds.y + tipBounds.height <= height);
      assert.equal(tipBounds.y, triggerBounds.y + triggerBounds.height);
      const id = await tooltip.getAttribute('id');
      const description = await toggle.getAttribute('aria-describedby');
      assert.ok(description?.split(' ').includes(id));
      const x = Math.ceil(Math.max(triggerBounds.x, tipBounds.x)) + 2;
      const seam = tipBounds.y;
      // Visit every pixel around the seam, pausing longer than the old grace period each time.
      for (const offsets of [[-3, -2, -1, 0, 1, 2, 3], [2, 1, 0, -1, -2, -3]]) {
        for (const offset of offsets) {
          await page.mouse.move(x, seam + offset);
          await page.waitForTimeout(170);
          await expect(tooltip).toHaveAttribute('id', id, { timeout: 500 });
          await expect(toggle).toHaveAttribute('aria-describedby', description);
        }
      }

      await page.mouse.move(x + 12, seam + 15);
      await page.evaluate(() => { document.dispatchEvent(new Event('recover-inventory')); });
      await expect(tooltip).toHaveAttribute('id', id);
      await expect(toggle).toHaveAccessibleDescription(/^1 node\..*HTTP inventory complete\./);
      await page.mouse.move(width - 10, height - 10);
      await expect(tooltip).toHaveCount(0);
      await expect(toggle).not.toHaveAttribute('aria-describedby', description);
      await toggle.hover();
      await page.mouse.move(x, seam + 3);
      await expect(tooltip).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(tooltip).toHaveCount(0);
      await toggle.hover();
      await expect(tooltip).toBeVisible();
      await toggle.click();
      await expect(panel).toBeVisible();
      await expect(tooltip).toHaveCount(0);
      process.stdout.write(`Discovery hover passed at ${width}x${height}\n`);
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  await server.close();
}

// Run with `node test/konva-refresh-handoff.browser.mjs`. Loopback fixtures only.
/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- Konva is provided by the page */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-refresh-handoff-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
let attach;
const held = new Promise(resolve => { attach = resolve; });
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  let waiting = false, inventories = 0, reads = 0, nodes = {};
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      if (url.pathname.endsWith('/local-enrichment-projection.ts')) {
        waiting = true;
        await held;
      }
      if (!url.pathname.includes('/REST')) return route.continue();
      if (url.pathname === '/REST') { inventories++; return route.fulfill({ json: { nodes } }); }
      if (url.pathname === '/REST/nodeURLs') return route.fulfill({ json: [] });
      if (url.pathname === '/nodes/Owner/REST/remote/schema') return route.fulfill({ status: 404 });
      if (url.pathname === '/nodes/Peer/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
      if (url.pathname === '/nodes/Owner/REST/remote') {
        reads++;
        return route.fulfill({ json: { actions: { Link: { node: 'Peer', action: 'Play' } }, events: {} } });
      }
    }
    errors.push(`Unexpected request ${url.href}`);
    return route.abort();
  });
  await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=off&health=off`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-topology-status]')).toContainText('No nodes found');
  await expect.poll(() => waiting).toBe(true);
  await page.locator('[data-discovery-toggle]').click();
  const refresh = page.locator('[data-refresh-topology]');
  await expect(refresh).toBeVisible();
  await expect(refresh).toBeDisabled();
  nodes = { Owner: {}, Peer: {} };
  // Deliver an already queued intent even though the button now prevents new clicks.
  await refresh.dispatchEvent('click');
  assert.equal(inventories, 1);
  attach();
  const wires = () => page.evaluate(() => window.Konva?.stages[0]?.find('.topology-wire')
    .map(wire => [wire.getAttr('bindingAlias'), !!wire.getAttr('historical')]));
  await expect.poll(wires).toEqual([['Link', false]]);
  await expect(refresh).toBeEnabled();
  assert.equal(reads, 1);

  nodes = { Peer: {}, Invalid: 5 };
  await refresh.click();
  await expect.poll(() => inventories).toBe(3);
  await expect(refresh).toBeEnabled();
  assert.deepEqual(await wires(), [['Link', false]]);
  nodes = { Peer: {} };
  await page.clock.fastForward(65_000);
  await expect.poll(wires).toEqual([['Link', true]]);
  assert.equal(reads, 1);
  assert.deepEqual(errors, []);
} finally {
  attach();
  await browser?.close();
  await server.close();
}

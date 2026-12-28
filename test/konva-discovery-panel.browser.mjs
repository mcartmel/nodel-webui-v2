// Run with node test/konva-discovery-panel.browser.mjs. No requests leave the fixture.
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
  for (const remembered of [true, false]) {
    const page = await browser.newPage({ viewport: remembered ? { width: 1280, height: 800 } : { width: 360, height: 640 },
      hasTouch: !remembered, colorScheme: remembered ? 'light' : 'dark' });
    const errors = [], requests = /** @type {string[]} */ ([]);
    page.setDefaultTimeout(5000);
    let release = () => {};
    const delayed = new Promise(resolve => { release = () => resolve(true); });
    let inventoryOnly = false;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { errors.push(url.origin); return route.abort(); }
      const path = url.pathname;
      if (!path.includes('/REST')) return route.continue();
      requests.push(path);
      if (path === '/REST') return route.fulfill({ json: { nodes: { Controller: {}, Screen: {}, Sound: {}, Projector: {} } } });
      if (path === '/REST/nodeURLs' && inventoryOnly) return route.abort('connectionrefused');
      if (path === '/REST/nodeURLs' || path === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
      if (path === '/nodes/Controller/REST/remote/schema') return route.fulfill({ status: 404 });
      if (inventoryOnly && path.endsWith('/REST/remote')) return route.fulfill({ json: { actions: {}, events: {} } });
      if (path === '/nodes/Controller/REST/remote') return route.fulfill({ json: { actions: {
        Start: { node: 'Screen', action: 'Wake' }, Power: { node: 'Projector', action: 'On' },
        Stop: { node: 'Unadvertised', action: 'Off' }
      }, events: {} } });
      if (path === '/nodes/Screen/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
      if (path === '/nodes/Sound/REST/remote') { await delayed; return route.fulfill({ json: { actions: {}, events: {} } }); }
      if (path === '/nodes/Projector/REST/remote') return route.abort('connectionrefused');
      errors.push(path);
      return route.abort();
    });
    try {
      // Request counts below measure Locate, not independent health telemetry.
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}`);
      const toggle = page.locator('[data-discovery-toggle]');
      const panel = page.locator('[data-discovery-panel]');
      await expect(toggle.locator('[data-topology-short-summary]')).toHaveText('5 nodes');
      await toggle.click();
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(/pending|checking|in progress/i);
      release();
      const locate = panel.getByRole('button', { name: /Locate Projector/i });
      await expect(locate).toBeVisible();
      await expect(panel.locator('[data-discovery-nodes] li')).toHaveCount(2);
      await expect(panel.getByRole('button', { name: /Locate Unadvertised/i })).toHaveCount(1);
      await expect(panel.locator('[data-discovery-legend]')).toContainText(/no advertised route/i);
      await expect(panel.locator('[data-discovery-legend]')).toContainText(/unreachable/i);
      await expect(panel.locator('[data-discovery-legend]')).not.toContainText(/pending|checking/i);
      const bounds = await panel.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width + 1);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height + 1);
      await page.keyboard.press('Escape');
      await expect(toggle).toBeFocused();
      await expect(panel).toBeHidden();
      await expect(page.locator('.canvas-stage')).toHaveAttribute('data-route-ready', 'true');
      await toggle.click();
      await page.getByRole('button', { name: 'View', exact: true }).click();
      await expect(panel).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-view-popover]')).toBeHidden();
      const before = [...requests];
      if (remembered) { await toggle.press('Enter'); await locate.press('Enter'); }
      else { await toggle.tap(); await locate.tap(); }
      await expect(panel).toBeHidden();
      await expect(page.locator('.canvas-binding-node-name')).toHaveText('Projector');
      await page.keyboard.press('Escape');
      await expect(page.locator('.canvas-stage')).toBeFocused();
      await toggle.click();
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Close discovery details' }).click();
      await expect(toggle).toBeFocused();
      // Inventory coverage and per-node reachability are independent. Previously
      // drawn cards from the stored map are not additional current discoveries.
      assert.deepEqual(requests, before, 'Locating a node must not trigger a fresh lookup');
      inventoryOnly = true;
      await page.reload();
      await expect(toggle.locator('[data-topology-short-summary]')).toHaveText('4 nodes');
      await toggle.click();
      await expect(panel.locator('[data-discovery-caveats]')).toContainText(/advertisement/i);
      await expect(panel.locator('[data-discovery-legend]')).not.toContainText(/unreachable|pending/i);
      await expect(panel).toContainText(/last confirmed discovery|not discovered|inspection unavailable/i);
      assert.deepEqual(errors, []);
      process.stdout.write(`${remembered ? 'Remembered desktop' : 'Live-only touch'} discovery and navigation passed\n`);
    } finally { release(); await page.close(); }
  }
} finally { await browser?.close(); await server.close(); }

// Mocked Vite regression: `node test/topology-css-scope.browser.mjs`.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const cacheDir = await mkdtemp('/tmp/kilo/topology-css-scope-');
let server;
let browser;
try {
  server = await createServer({ cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const external = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { TestNode: { name: 'TestNode' } } } });
    if (/\/REST\/nodeURLs(?:ForNode)?$/i.test(url.pathname)) return route.fulfill({ json: [] });
    if (/\/REST\/remote$/i.test(url.pathname)) return route.fulfill({ json: { actions: {}, events: {} } });
    if (/\/REST(?:\/|$)/i.test(url.pathname) || url.pathname === '/build.json') return route.fulfill({ json: {} });
    return route.continue();
  });

  await page.goto(`${origin}/nodes.html`);
  await expect(page.getByText('TestNode', { exact: true })).toBeVisible();
  const locals = page.locator('nodel-page[title="Locals"]');
  // Deliberately reuse ordinary class names in authored content outside the map.
  await locals.evaluate(element => {
    const probe = document.createElement('div');
    probe.id = 'topology-css-scope-probe';
    probe.style.cssText = 'container-type: inline-size; width: 320px';
    probe.innerHTML = `
      <div class="view-controls" data-probe="view controls">
        <div class="selection-controls" data-probe="selection controls">
          <button class="nodel-button" data-probe="semantic button">Button</button>
        </div>
      </div>
      <label class="theme-control" data-probe="theme control">
        Theme <select data-probe="theme select"><option>System</option></select>
      </label>
      <section class="view-popover" data-probe="popover">
        <label class="wire-choice" data-probe="wire choice">Wire</label>
      </section>
      <div class="arrange-miniatures" data-probe="arrange preview"><figure data-probe="preview figure"></figure></div>
      <div class="discovery-panel" data-probe="discovery panel"></div>
      <div class="edge-navigation" data-probe="edge navigation"></div>
      <div class="portable-layout-controls" data-probe="layout controls"></div>
      <div class="canvas-stage" data-probe="canvas stage"></div>`;
    element.append(probe);
  });

  const snapshot = () => page.locator('#topology-css-scope-probe [data-probe]').evaluateAll(elements =>
    Object.fromEntries(elements.map(element => {
      const { display, position, fontSize, height, gap, padding, margin, alignItems, overflow } = getComputedStyle(element);
      return /** @type {const} */ ([element.getAttribute('data-probe') ?? '', { display, position, fontSize, height, gap, padding, margin, alignItems, overflow }]);
    })));
  const stylesheet = page.locator('link[data-topology-stylesheet]');
  await expect(stylesheet).toHaveCount(0);
  const before = await snapshot();

  /** @param {string} name */
  const nav = name => page.locator('nodel-toolbar').getByRole('button', { name, exact: true });
  await nav('Topology').click();
  const map = page.locator('nodel-topology .experiment-shell');
  await expect(map.locator('.canvas-stage canvas').first()).toBeVisible();
  await expect(map.locator('.view-controls')).toHaveCSS('display', 'flex');
  await expect(map.locator('.canvas-stage')).toHaveCSS('position', 'absolute');
  await nav('Locals').click();
  await expect(page.locator('#topology-css-scope-probe')).toBeVisible();
  await expect(stylesheet).toHaveCount(1);
  assert.deepEqual(await snapshot(), before, 'retained topology stylesheet must not change authored Locals styles');
  assert.deepEqual(external, [], 'browser uses only intercepted REST and loopback assets');
  process.stdout.write('PASS lazy Topology stylesheet does not change sibling Locals styles.\n');
} finally {
  await browser?.close();
  await server?.close();
  await rm(cacheDir, { recursive: true, force: true });
}

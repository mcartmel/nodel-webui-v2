// Run with node test/konva-discovery-panel.browser.mjs. No requests leave the fixture.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-discovery-panel-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });

/** @param {import('@playwright/test').Page} page @param {number} width @param {{ nodes: string, issues: string }} [labels] */
async function checkLoadedHeader(page, width, labels) {
  const toggle = page.locator('[data-discovery-toggle]');
  const panel = page.locator('[data-discovery-panel]');
  await page.setViewportSize({ width, height: 640 });
  await expect(page.locator('.view-controls > .selection-controls > [data-area-tool]')).toHaveCount(width >= 460 ? 1 : 0);
  await expect(page.locator('.view-controls > [data-zoom-tools]')).toHaveCount(width > 650 ? 1 : 0);
  if (width > 650) await expect(page.locator('[data-view="zoom-in"]')).toBeVisible();
  if (width >= 460) await expect(page.locator('[data-area-tool]')).toBeVisible();
  await expect(page.locator('[data-topology-arrange]')).toBeVisible();
  if (labels) {
    await toggle.evaluate((button, { nodes, issues }) => {
      button.querySelector('[data-topology-short-summary]').textContent = nodes;
      button.querySelector('.discovery-toggle-indicator').textContent = issues;
    }, labels);
  } else {
    await expect(toggle).toHaveAccessibleName(/5 nodes, 1 issue\b/);
    await expect(toggle.locator('[data-topology-short-summary]')).toHaveText('5 nodes');
    await expect(toggle.locator('.discovery-toggle-indicator')).toHaveText('1 issue');
  }
  await expect.poll(() => toggle.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const toolbar = document.querySelector('.view-controls');
    const problems = [];
    for (const control of [button, ...toolbar.querySelectorAll('button')]) {
      if (control.closest('[hidden]') || !control.getClientRects().length) continue;
      const { left, right, top, bottom } = control.getBoundingClientRect();
      if (left < 0 || right > innerWidth || top < 0 || bottom > innerHeight) problems.push(`offscreen: ${control.outerHTML}`);
      for (const [x, y] of [[left + 3, (top + bottom) / 2], [(left + right) / 2, (top + bottom) / 2], [right - 3, (top + bottom) / 2]]) {
        if (!control.contains(document.elementFromPoint(x, y))) problems.push(`blocked at ${x},${y}: ${control.outerHTML}`);
      }
    }
    for (const text of button.querySelectorAll('[data-topology-short-summary], .discovery-toggle-indicator')) {
      const range = document.createRange();
      range.selectNodeContents(text);
      const fragments = [...range.getClientRects()];
      // Counts can stack, but neither number/label pair should break across lines.
      if (fragments.length !== 1 || fragments.some(rect => rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom)
        || text.scrollWidth > text.clientWidth || text.scrollHeight > text.clientHeight
        || getComputedStyle(text).textOverflow === 'ellipsis') problems.push(`split or clipped: ${text.textContent} in ${bounds.width}px`);
    }
    return problems;
  }), `Loaded header at ${width}px`).toEqual([]);
  await toggle.click();
  await expect(panel).toBeVisible();
  await toggle.click();
  await expect(panel).toBeHidden();
}

let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  for (const remembered of [true, false]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 },
      hasTouch: !remembered, colorScheme: remembered ? 'light' : 'dark' });
    const errors = [], requests = /** @type {string[]} */ ([]);
    page.setDefaultTimeout(5000);
    let release = () => {};
    const delayed = new Promise(resolve => { release = () => resolve(true); });
    let releaseRenderer = () => {};
    const renderer = new Promise(resolve => { releaseRenderer = () => resolve(true); });
    let inventoryOnly = false;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { errors.push(url.origin); return route.abort(); }
      const path = url.pathname;
      if (path === '/src/experiments/konva-canvas/main.ts') await renderer;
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
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&refresh=off&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}`, { waitUntil: 'commit' });
      const toggle = page.locator('[data-discovery-toggle]');
      const panel = page.locator('[data-discovery-panel]');
      const stats = panel.locator('[data-map-stats]');
      const checkMore = async () => {
        const more = page.getByRole('button', { name: 'More', exact: true });
        const menu = page.locator('[data-more-popover]');
        await page.setViewportSize({ width: 390, height: 640 });
        await more.hover();
        await expect(page.locator('.canvas-control-tooltip')).toContainText('More actions');
        await more.click();
        await expect(menu).toBeVisible();
        await expect(page.locator('.canvas-control-tooltip')).toHaveCount(0);
        const visibleActions = menu.locator('button.nodel-menu-item:visible');
        await expect(menu.getByRole('button', { name: 'Import / export layout…' })).toBeVisible();
        for (const action of await visibleActions.all()) {
          await expect(action.locator('svg')).toHaveAttribute('aria-hidden', 'true');
          await expect(action.locator('svg')).toBeVisible();
          await expect(action.locator('.canvas-menu-label')).toBeVisible();
          await expect(action.locator('.canvas-menu-label')).not.toBeEmpty();
        }
        const shortcutsAction = menu.getByRole('button', { name: 'Keyboard shortcuts' });
        await shortcutsAction.hover();
        await shortcutsAction.focus();
        await expect(page.locator('.canvas-control-tooltip')).toHaveCount(0);
        await page.screenshot({ path: '/tmp/kilo/topology-acceptance-real-more-open-mobile-390.png', fullPage: true, animations: 'disabled' });
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(page.locator('.canvas-control-tooltip')).toContainText('More actions');
        await page.mouse.move(8, 100);
        await more.hover();
        await expect(page.locator('.canvas-control-tooltip')).toContainText('More actions');
        await page.mouse.move(8, 100);
        await more.click();
        await menu.getByRole('button', { name: 'Keyboard shortcuts' }).click();
        const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
        await expect(shortcuts).toBeVisible();
        await shortcuts.evaluate(element => { element.scrollTop = 0; });
        await shortcuts.screenshot({ path: '/tmp/kilo/topology-acceptance-real-key-open-mobile-390.png', animations: 'disabled' });
        await page.getByRole('button', { name: 'Close' }).click();
      };
      const expectPanelFit = async () => {
        await expect.poll(() => panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
        await expect.poll(() => stats.evaluate(table => table.scrollWidth - table.clientWidth)).toBe(0);
        await expect.poll(() => stats.evaluate(table => {
          const panelBounds = table.closest('[data-discovery-panel]')?.getBoundingClientRect();
          const bounds = table.getBoundingClientRect();
          return Boolean(panelBounds && bounds.left >= panelBounds.left && bounds.right <= panelBounds.right);
        })).toBe(true);
      };
      await expect(toggle.locator('[data-topology-short-summary]')).toHaveText('5 nodes');
      await toggle.click();
      await expect(panel).toBeVisible();
      await expect(panel.locator('[data-map-stats] caption')).toHaveText('On this map');
      await expect(panel.locator('[data-map-stats] tbody tr')).toHaveCount(2);
      await expect(panel.locator('[data-inventory-scope]')).toContainText('HTTP advertisements only');
      await expect(stats.getByText('Unavailable')).toHaveCount(2);
      await expectPanelFit();
      releaseRenderer();
      await expect(panel).toContainText(/pending|checking|in progress/i);
      release();
      const locate = panel.getByRole('button', { name: /Locate Projector/i });
      await expect(locate).toBeVisible();
      await expect(panel.locator('[data-discovery-nodes] li')).toHaveCount(2);
      await expect(panel.getByRole('button', { name: /Locate Unadvertised/i })).toHaveCount(1);
      await expect(panel.locator('[data-discovery-legend]')).toContainText(/no advertised route/i);
      await expect(panel.locator('[data-discovery-legend]')).toContainText(/unreachable/i);
      await expect(panel.locator('[data-discovery-legend]')).not.toContainText(/pending|checking/i);
      await expect(stats.locator('tbody tr').first().locator('td')).toHaveText(['5', '0', '5']);
      await expect(page.locator('[data-topology-accessible-summary]')).toContainText('scheduler settled');
      await expect(page.locator('.canvas-stage')).toHaveAttribute('data-route-ready', 'true');
      await expect(page.locator('[data-topology-scrim]')).toBeHidden();
      await expectPanelFit();
      const bounds = await panel.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width + 1);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height + 1);
      await page.keyboard.press('Escape');
      await expect(toggle).toBeFocused();
      await expect(panel).toBeHidden();
      if (remembered) {
        await expect(toggle).toHaveAccessibleName(/5 nodes, .*issues?\b/);
        await checkMore();
        await page.setViewportSize({ width: 1280, height: 800 });
      }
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
      await toggle.click();
      await stats.scrollIntoViewIfNeeded();
      await stats.screenshot({ path: `/tmp/kilo/konva-discovery-counts-${remembered ? 'remembered' : 'live'}.png`, animations: 'disabled' });
      // Inventory coverage and per-node reachability are independent. Previously
      // drawn cards from the stored map are not additional current discoveries.
      assert.deepEqual(requests, before, 'Locating a node must not trigger a fresh lookup');
      inventoryOnly = true;
      await page.reload();
      await expect(toggle.locator('[data-topology-short-summary]')).toHaveText('4 nodes');
      await toggle.click();
      await expect(panel.locator('[data-discovery-caveats]')).toContainText(/advertisement/i);
      await expect(panel.locator('[data-discovery-legend]')).not.toContainText(/unreachable|pending/i);
      await expect(panel.locator('[data-map-stats]')).toContainText('Nodes');
      await expect(page.locator('[data-inventory-scope]')).toHaveAttribute('data-hint', /Current includes nodes known only from current bindings/);
      assert.deepEqual(errors, []);
      process.stdout.write(`${remembered ? 'Remembered desktop' : 'Live-only touch'} discovery and navigation passed\n`);
    } finally { releaseRenderer(); release(); await page.close(); }
  }

  {
    const page = await browser.newPage({ viewport: { width: 390, height: 640 } });
    const unexpected = [];
    await page.route('**/*', route => {
      const { origin: host, pathname } = new URL(route.request().url());
      if (host === origin) {
        if (pathname === '/REST') return route.fulfill({ json: { nodes: { MapNode0: {}, MapNode1: {}, MapNode2: {}, MapNode3: {}, MapNode4: {} } } });
        if (pathname === '/REST/nodeURLs' || pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
        const owner = /^\/nodes\/MapNode(\d+)\/REST\/remote$/.exec(pathname);
        if (owner) return route.fulfill({ json: owner[1] === '0' ? null : { actions: {}, events: {} } });
        if (!pathname.includes('/REST')) return route.continue();
      }
      unexpected.push(`${host}${pathname}`);
      return route.abort();
    });
    try {
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&refresh=off&previewMs=0&rememberedMap=on`);
      await expect(page.locator('.canvas-stage')).toHaveAttribute('data-route-ready', 'true', { timeout: 15_000 });
      await expect(page.locator('[data-topology-accessible-summary]')).toContainText('scheduler settled', { timeout: 20_000 });
      await expect(page.locator('[data-topology-scrim]')).toBeHidden();
      const widths = [471, 320, 355, 390, 400, 401, 459, 460, 470, 576, 600, 601, 650, 651];
      for (const width of widths) await checkLoadedHeader(page, width);
      // Select a real card where Remove first shows its full label, then resize
      // across both tool overflow boundaries with the selection still active.
      await page.setViewportSize({ width: 471, height: 640 });
      await page.getByRole('button', { name: 'Select tool' }).click();
      await page.locator('.canvas-stage').press('Shift+Space');
      await expect(page.locator('[data-selection-status]')).toHaveText('1 node selected');
      const remove = page.locator('[data-remove-saved-selection]');
      for (const width of widths) {
        await checkLoadedHeader(page, width);
        await expect(remove).toBeVisible();
      }
      await page.locator('.canvas-stage').press('Escape');
      await expect(remove).toBeHidden();
      process.stdout.write('Loaded remembered-mode header fits with and without selection: 5 nodes, 1 issue\n');
      for (const [nodes, issues] of [['451 nodes', '184 issues'], ['1204 nodes', '1,002 issues']]) {
        for (const width of widths) {
          // Stress the actual loaded controls without waiting minutes for the
          // rate-limited scan. Opening details restores the live issue label.
          await checkLoadedHeader(page, width, { nodes, issues });
        }
        process.stdout.write(`Loaded remembered-mode header fits: ${nodes}, ${issues}\n`);
      }
      assert.deepEqual(unexpected, []);
    } finally { await page.close(); }
  }

  for (const remembered of [true, false]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    // The held response must not race the 3s request deadline while Playwright
    // opens panels and checks the before/after scenes. Advance the browser
    // clock only while a paint or background scheduler step is needed.
    await page.clock.install({ time: new Date(0) });
    await page.clock.pauseAt(new Date(10_000));
    const until = (/** @type {() => Promise<boolean>} */ condition) => expect.poll(async () => {
      await page.clock.runFor(32);
      return condition();
    }, { intervals: [25], timeout: 10_000 }).toBe(true);
    const remote = origin.replace('127.0.0.1:', 'localhost:');
    const names = Array.from({ length: 45 }, (_, index) => `Member${String(index).padStart(2, '0')}`);
    const advertisements = names.map(node => ({ node, address: `${remote}/nodes/${node}/` }));
    const unexpected = /** @type {string[]} */ ([]);
    let releasePeer = () => {};
    const peer = new Promise(resolve => { releasePeer = () => resolve(true); });
    let peerStarted = false;
    await page.route('**/*', async route => {
      const { origin: host, pathname } = new URL(route.request().url());
      if (host === remote && /^\/nodes\/Member\d{2}\/REST\/remote$/.test(pathname)) {
        const first = pathname.includes('/Member00/');
        if (first) { peerStarted = true; await peer; }
        return route.fulfill({ headers: { 'access-control-allow-origin': origin }, json: { actions: first ? { Late: { node: 'Late peer', action: 'Run' } } : {}, events: {} } });
      }
      if (host === origin) {
        if (pathname === '/REST') return route.fulfill({ json: { nodes: { Controller: {} } } });
        if (pathname === '/nodes/Controller/REST/remote/schema') return route.fulfill({ status: 404 });
        if (pathname === '/nodes/Controller/REST/remote') return route.fulfill({ json: { actions: { Start: { node: 'Member00', action: 'Run' } }, events: {} } });
        if (pathname === '/REST/nodeURLs') return route.fulfill({ json: advertisements });
        if (pathname === '/REST/nodeURLsForNode') {
          const body = route.request().postData();
          return route.fulfill({ json: advertisements.filter(({ node }) => body === JSON.stringify({ name: node })) });
        }
        if (!pathname.includes('/REST')) return route.continue();
      }
      unexpected.push(`${host}${pathname}`);
      return route.abort();
    });
    try {
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&refresh=off&rememberedMap=${remembered ? 'on' : 'off'}`);
      const toggle = page.locator('[data-discovery-toggle]');
      const panel = page.locator('[data-discovery-panel]');
      const nodes = panel.locator('[data-map-stats] tbody tr').nth(0).locator('td');
      const wires = panel.locator('[data-map-stats] tbody tr').nth(1).locator('td');
      const scan = panel.locator('[data-discovery-total]');
      await until(async () => peerStarted && await page.locator('.canvas-stage[data-route-ready="true"]').count() === 1);
      await expect(toggle.locator('[data-topology-short-summary]')).toHaveText('46 nodes');
      await toggle.click();
      await until(async () => (await nodes.count()) === 3);
      await expect(nodes).toHaveText(['2', '0', '2']);
      await expect(wires).toHaveText(['1', '0', '1']);
      await expect(scan).toHaveText('2 on map · 46 admitted · 1 local');
      await page.locator('[data-more-tools]').click();
      await page.locator('[data-topology-show-all]').click();
      await until(async () => (await page.locator('[data-fixture-summary]').textContent())?.includes('46 shown') ?? false);
      await toggle.click();
      await expect(nodes).toHaveText(['46', '0', '46']);
      await expect(wires).toHaveText(['1', '0', '1']);
      await expect(scan).toHaveText('46 on map · 46 admitted · 1 local');
      await expect(page.locator('[data-fixture-summary]')).toContainText('46 shown');
      releasePeer();
      await until(async () => (await page.locator('[data-fixture-summary]').textContent())?.includes('47 shown') ?? false);
      await expect(nodes).toHaveText(['47', '0', '47']);
      await expect(wires).toHaveText(['2', '0', '2']);
      await expect(scan).toHaveText('47 on map · 47 admitted · 1 local');
      await expect(page.locator('[data-fixture-summary]')).toContainText('47 shown');
      assert.deepEqual(unexpected, []);
      process.stdout.write(`${remembered ? 'Remembered' : 'Live-only'} discovery counts follow deferred reveal and late enrichment\n`);
    } finally { releasePeer(); await page.close(); }
  }
} finally { await browser?.close(); await server.close(); }

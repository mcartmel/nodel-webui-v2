// Run with `node test/konva-node-links.browser.mjs`. Only loopback and intercepted fixtures are reachable.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture uses Playwright and Konva runtime objects */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-node-links-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
const nodeName = 'RemoteNodeWithAnIntentionallyVeryLongNameForNarrowLayouts';
const remoteOrigin = 'http://topology-remote.invalid';
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  for (const remembered of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 760 },
      hasTouch: remembered, isMobile: remembered, deviceScaleFactor: remembered ? 2 : 1 });
    const failures = [], requests = [], remoteRequests = [], popupRequests = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => failures.push(error.message));
    const context = page.context();
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) {
        if (url.pathname === '/inspection-fixture') return route.fulfill({ contentType: 'text/html', body: '<title>Seed fixture</title>' });
        if (!url.pathname.includes('/REST')) return route.continue();
        requests.push(`${request.method()} ${url.pathname}`);
        if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {} } } });
        if (url.pathname === '/REST/nodeURLs') return route.fulfill({ json: [
          { node: nodeName, address: `${remoteOrigin}/nodes/${nodeName}/`, host: 'topology-remote.invalid' }
        ] });
        if (url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
        if (url.pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: {
          FollowLink: { node: nodeName, action: 'Receive' }, SearchFallback: { node: 'MissingNode', action: 'Receive' }
        } } });
        return route.fulfill({ json: {} });
      }
      if (url.origin === remoteOrigin) {
        remoteRequests.push(`${request.method()} ${url.pathname}`);
        if (url.pathname === `/nodes/${nodeName}/REST/remote`) return route.fulfill({ json: {} });
        if (url.pathname === `/nodes/${nodeName}/`) {
          popupRequests.push(url.href);
          return route.fulfill({ contentType: 'text/html', body: '<title>Intercepted remote node UI</title><p>Fixture only</p>' });
        }
      }
      failures.push(`Unexpected/unmocked request: ${request.method()} ${url.href}`);
      return route.abort();
    });
    try {
      if (remembered) {
        await page.goto(`${origin}/inspection-fixture`);
        await page.evaluate(async name => {
          const base = '/src/experiments/konva-canvas/remembered-map-';
          const { rememberedMapScope, assignmentKey } = await import(`${base}model.ts`);
          const { RememberedMapStore } = await import(`${base}store.ts`);
          const { createIndexedDbRememberedAdapter } = await import(`${base}adapter.ts`);
          const store = new RememberedMapStore(rememberedMapScope('/topology-canvas.html'), createIndexedDbRememberedAdapter());
          const cards = ['Owner', name, 'MissingNode'].map(value => ({ key: `simple:${value.toLowerCase()}`, name: value, lastSeenAt: 1700000000000 }));
          const wire = { ownerKey: cards[0].key, kind: 'action', alias: 'FollowLink', targetKey: cards[1].key, endpoint: 'Receive' };
          const fallback = { ownerKey: cards[0].key, kind: 'action', alias: 'SearchFallback', targetKey: 'simple:missingnode', endpoint: 'Receive' };
          const { revision } = await store.read();
          const result = await store.commit(revision, { cards: new Map(cards.map(card => [card.key, card])),
            positions: new Map(cards.map((card, index) => [card.key, { x: 70 + index * 340, y: 160, pinned: true }])),
            camera: { cx: 500, cy: 380, scale: .8 }, assignments: new Map([[assignmentKey(wire), wire], [assignmentKey(fallback), fallback]]) });
          if (result.status !== 'committed') throw new Error(`Remembered fixture seed failed: ${result.status}`);
        }, nodeName);
      }
      await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}`);
      const summary = page.locator('[data-fixture-summary]');
      await expect(summary).toContainText('inventory coverage complete', { timeout: 10000 });
      await expect.poll(() => remoteRequests.length).toBe(1);
      await page.locator('[data-canvas-tool="select"]').click();
      const cardPoint = async name => page.waitForFunction(name => {
        const scene = window.Konva?.stages[0];
        const card = scene?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        if (!card) return;
        const bounds = scene.getContent().getBoundingClientRect();
        const p = card.getAbsoluteTransform().point({ x: 80, y: 42 });
        return { x: bounds.left + p.x, y: bounds.top + p.y };
      }, name).then(handle => handle.jsonValue());
      const point = await cardPoint(nodeName);
      if (remembered) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      const panel = page.locator('#topology-binding-chooser');
      const link = panel.locator('.canvas-binding-navigation[aria-label="Open ' + nodeName + ' in new tab"]');
      await expect(panel).toBeVisible();
      await expect(link).toHaveCount(1);
      await expect(link).toHaveAttribute('href', `${remoteOrigin}/nodes/${nodeName}/`);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      await expect(panel.locator('.canvas-binding-node-name')).toContainText(nodeName);
      const smallScreen = await panel.evaluate(el => ({ width: el.getBoundingClientRect().width,
        right: el.getBoundingClientRect().right, scroll: el.scrollWidth, client: el.clientWidth }));
      assert.ok(smallScreen.right <= 321, `Inspector must fit 320px viewport: ${JSON.stringify(smallScreen)}`);
      assert.ok(smallScreen.scroll <= smallScreen.client + 1, `Long name must not widen inspector: ${JSON.stringify(smallScreen)}`);

      // Binding-detail endpoint links are distinct from Follow, and unresolved names get search.
      await panel.getByRole('button', { name: /Action call: Owner, FollowLink/ }).click();
      let followLink = panel.locator('.canvas-binding-endpoint .canvas-binding-navigation[aria-label="Open ' + nodeName + ' in new tab"]');
      await expect(followLink).toHaveCount(1);
      await expect(panel.getByRole('button', { name: 'Follow Owner', exact: true })).toBeVisible();
      if (!remembered) {
        await panel.getByRole('button', { name: 'Bindings', exact: true }).click();
        const ownerPoint = await cardPoint('Owner');
        await page.mouse.click(ownerPoint.x, ownerPoint.y);
        await panel.getByRole('button', { name: /Action call: Owner, SearchFallback/ }).click();
        const fallback = panel.locator('.canvas-binding-navigation[aria-label="Find MissingNode in Network"]');
        await expect(fallback).toHaveCount(1);
        await expect(fallback).toHaveAttribute('href', /\/nodes\.html\?filter=MissingNode#Network/);
        await expect(panel.getByRole('button', { name: 'Follow MissingNode', exact: true })).toBeVisible();
        await panel.getByRole('button', { name: 'Bindings', exact: true }).click();
        await panel.getByRole('button', { name: /Action call: Owner, FollowLink/ }).click();
        followLink = panel.locator('.canvas-binding-endpoint .canvas-binding-navigation[aria-label="Open ' + nodeName + ' in new tab"]');
      }

      // Exercise native anchor activation in keyboard and pointer/touch paths. All route
      // contexts include popups, and every non-loopback request is fulfilled/aborted here.
      const beforeNavigation = [...requests];
      if (remembered) {
        await followLink.focus();
        const popupPromise = page.waitForEvent('popup');
        await page.keyboard.press('Enter');
        const popup = await popupPromise;
        await expect(popup).toHaveTitle('Intercepted remote node UI');
        await popup.close();
        const touchPopupPromise = page.waitForEvent('popup');
        await page.touchscreen.tap((await followLink.boundingBox()).x + 8, (await followLink.boundingBox()).y + 8);
        const touchPopup = await touchPopupPromise;
        await expect(touchPopup).toHaveTitle('Intercepted remote node UI');
        await touchPopup.close();
      } else {
        const popupPromise = page.waitForEvent('popup');
        await followLink.click();
        const popup = await popupPromise;
        await expect(popup).toHaveTitle('Intercepted remote node UI');
        await popup.close();
      }
      assert.deepEqual(requests, beforeNavigation, 'navigation must not cause any additional REST reads');
      assert.deepEqual(remoteRequests.filter(path => path.endsWith('/REST/remote')),
        [`GET /nodes/${nodeName}/REST/remote`], 'remote assignment REST must be mocked exactly once');
      assert.deepEqual(popupRequests, Array(remembered ? 2 : 1).fill(`${remoteOrigin}/nodes/${nodeName}/`));
      assert.deepEqual(failures, []);
      process.stdout.write(`${remembered ? 'Remembered keyboard/touch' : 'Live pointer'} node-link navigation passed (${requests.length} mocked REST requests)\n`);
    } finally { await page.close(); }
  }
} finally { await browser?.close(); await server.close(); }

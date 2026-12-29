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
    const failures = [], requests = [], remoteRequests = [], popupRequests = [], localPopupRequests = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => failures.push(error.message));
    const context = page.context();
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) {
        if (url.pathname === '/inspection-fixture') return route.fulfill({ contentType: 'text/html', body: '<title>Seed fixture</title>' });
        if (url.pathname === '/nodes/Owner/') {
          localPopupRequests.push(url.href);
          return route.fulfill({ contentType: 'text/html', body: '<title>Intercepted local node UI</title>' });
        }
        if (url.pathname === '/nodes.html') {
          localPopupRequests.push(url.href);
          return route.fulfill({ contentType: 'text/html', body: '<title>Intercepted Network search</title>' });
        }
        if (!url.pathname.includes('/REST')) return route.continue();
        requests.push(`${request.method()} ${url.pathname}`);
        if (url.pathname === '/REST') return route.fulfill({ json: { nodes: { Owner: {} } } });
        if (url.pathname === '/REST/nodeURLs') return route.fulfill({ json: [
          { node: nodeName, address: `${remoteOrigin}/nodes/${nodeName}/`, host: 'topology-remote.invalid' }
        ] });
        if (url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
        if (url.pathname === '/nodes/Owner/REST/remote/schema') return route.fulfill({ status: 404 });
        if (url.pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: {
          FollowLink: { node: nodeName, action: 'Receive' }, SearchFallback: { node: 'MissingNode', action: 'Receive' }
        }, events: {} } });
        return route.fulfill({ json: {} });
      }
      if (url.origin === remoteOrigin) {
        remoteRequests.push(`${request.method()} ${url.pathname}`);
        if (url.pathname === `/nodes/${nodeName}/REST/remote`) return route.fulfill({ json: { actions: {}, events: {} } });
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
      // Isolate click traffic from the independent runtime-status sweep.
      await page.goto(`${origin}/topology-canvas.html?source=local&health=off&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}`);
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
      const hostPoint = async name => page.waitForFunction(name => {
        const scene = window.Konva?.stages[0];
        const card = scene?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        const glyph = card?.find(node => node.name().startsWith('host-location-') && node.isVisible())[0];
        if (!scene || !card || !glyph) return;
        const bounds = glyph.getClientRect({ relativeTo: card });
        const p = card.getAbsoluteTransform().point({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
        const rect = scene.getContent().getBoundingClientRect();
        return { x: rect.left + p.x, y: rect.top + p.y };
      }, name).then(handle => handle.jsonValue());
      const titlePoint = async name => page.waitForFunction(name => {
        const scene = window.Konva?.stages[0];
        const card = scene?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        const title = card?.find('Text').find(text => text.text() === name);
        if (!scene || !card || !title) return;
        const bounds = scene.getContent().getBoundingClientRect();
        const p = card.getAbsoluteTransform().point({ x: title.x() + Math.min(title.getTextWidth() / 2, title.width() / 2), y: title.y() + title.height() / 2 });
        return { x: bounds.left + p.x, y: bounds.top + p.y };
      }, name).then(handle => handle.jsonValue());
      let point = await cardPoint(nodeName);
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
      await expect.poll(() => page.evaluate(name => {
        const card = window.Konva?.stages[0]?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        return card?.find('Text').find(text => text.text() === name)?.getAttr('navigationHref');
      }, nodeName)).toBe(`${remoteOrigin}/nodes/${nodeName}/`);
      const glyph = await hostPoint(nodeName);
      await page.mouse.move(glyph.x, glyph.y);
      await expect.poll(() => page.locator('.canvas-stage').evaluate(el => el.style.cursor)).toBe('pointer');
      const hoverTitle = await page.locator('.canvas-stage').getAttribute('title');
      assert.match(hoverTitle ?? '', new RegExp(`Name: ${nodeName}\\nHost:`));
      assert.match(hoverTitle ?? '', /\n(?:Host|Status):/);
      assert.match(hoverTitle ?? '', /\nAction: (Open|Find)/);
      // Exercise the visible host glyph before opening the inspector overlay.
      for (const tool of ['select', 'pan']) {
        await page.locator(`[data-canvas-tool="${tool}"]`).click();
        const target = await hostPoint(nodeName);
        const popupPromise = page.waitForEvent('popup');
        if (remembered) await page.touchscreen.tap(target.x, target.y);
        else await page.mouse.click(target.x, target.y);
        const popup = await popupPromise;
        await expect(popup).toHaveTitle('Intercepted remote node UI');
        await popup.close();
      }
      const popupCount = popupRequests.length;
      await page.locator('[data-canvas-tool="pan"]').click();
      const rightClickTarget = await hostPoint(nodeName);
      await page.mouse.click(rightClickTarget.x, rightClickTarget.y, { button: 'right' });
      assert.equal(popupRequests.length, popupCount, 'right-clicking a host icon in Pan must not open its destination');
      await page.locator('[data-canvas-tool="pan"]').click();
      const dragTarget = await hostPoint(nodeName);
      await page.mouse.move(dragTarget.x, dragTarget.y);
      await page.mouse.down();
      await page.mouse.move(dragTarget.x + 32, dragTarget.y + 4, { steps: 4 });
      await page.mouse.up();
      assert.equal(popupRequests.length, popupCount, 'dragging from a host icon must not open its destination');
      await page.locator('[data-canvas-tool="select"]').click();
      const cancelTarget = await hostPoint(nodeName);
      await page.mouse.move(cancelTarget.x, cancelTarget.y);
      await page.mouse.down();
      await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'mouse' })));
      await page.mouse.up();
      assert.equal(popupRequests.length, popupCount, 'canceled host-icon presses must not open their destination');
      point = await cardPoint(nodeName);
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
        await page.setViewportSize({ width: 640, height: 760 });
        const ownerPoint = await cardPoint('Owner');
        await page.mouse.click(ownerPoint.x, ownerPoint.y);
        await panel.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(panel).toBeHidden();
        const remoteGlyph = await hostPoint(nodeName);
        await page.mouse.move(remoteGlyph.x, remoteGlyph.y);
        await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.canvas-stage') !== null, remoteGlyph)).toBe(true);
        const hoverHit = await page.evaluate(() => {
          const scene = window.Konva.stages[0], target = scene.getIntersection(scene.getPointerPosition());
          const card = target?.findAncestor('.topology-card');
          return { point: scene.getPointerPosition(), target: target?.getClassName(), card: card?.find('Text').map(text => text.text()) };
        });
        assert.ok(hoverHit.card?.includes(nodeName), `remote icon should hit its card: ${JSON.stringify(hoverHit)}`);
        await expect.poll(() => page.locator('.canvas-stage').getAttribute('title')).toContain(`Name: ${nodeName}`);
        await expect(page.locator('.canvas-stage')).toHaveAttribute('aria-label', /Owner/);
        assert.doesNotMatch(await page.locator('.canvas-stage').getAttribute('title') ?? '', /Name: Owner/);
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
      // Physical Pan-tool title activation exercises the canvas gesture route
      // itself for validated remote/local links and an unresolved Network search.
      await panel.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(panel).toBeHidden();
      await page.locator('[data-canvas-tool="pan"]').click();
      const remoteTitlePoint = await titlePoint(nodeName);
      const remoteTitlePopupPromise = page.waitForEvent('popup');
      await page.mouse.click(remoteTitlePoint.x, remoteTitlePoint.y);
      const remoteTitlePopup = await remoteTitlePopupPromise;
      await expect(remoteTitlePopup).toHaveTitle('Intercepted remote node UI');
      expect(new URL(remoteTitlePopup.url()).href).toBe(`${remoteOrigin}/nodes/${nodeName}/`);
      await remoteTitlePopup.close();
      if (!remembered) {
        const localTitlePoint = await titlePoint('Owner');
        const localTitlePopupPromise = page.waitForEvent('popup');
        await page.mouse.click(localTitlePoint.x, localTitlePoint.y);
        const localTitlePopup = await localTitlePopupPromise;
        await expect(localTitlePopup).toHaveTitle('Intercepted local node UI');
        expect(new URL(localTitlePopup.url()).href).toBe(`${origin}/nodes/Owner/`);
        await localTitlePopup.close();

        const fallbackTitlePoint = await titlePoint('MissingNode');
        const fallbackTitlePopupPromise = page.waitForEvent('popup');
        await page.mouse.click(fallbackTitlePoint.x, fallbackTitlePoint.y);
        const fallbackTitlePopup = await fallbackTitlePopupPromise;
        await expect(fallbackTitlePopup).toHaveTitle('Intercepted Network search');
        expect(new URL(fallbackTitlePopup.url()).pathname).toBe('/nodes.html');
        expect(new URL(fallbackTitlePopup.url()).searchParams.get('filter')).toBe('MissingNode');
        expect(new URL(fallbackTitlePopup.url()).hash).toBe('#Network');
        await fallbackTitlePopup.close();
      }
      assert.deepEqual(requests, beforeNavigation, 'navigation must not cause any additional REST reads');
      assert.deepEqual(remoteRequests.filter(path => path.endsWith('/REST/remote')),
        [`GET /nodes/${nodeName}/REST/remote`], 'remote assignment REST must be mocked exactly once');
       assert.deepEqual(popupRequests, Array(remembered ? 5 : 4).fill(`${remoteOrigin}/nodes/${nodeName}/`));
      assert.deepEqual(localPopupRequests, remembered ? [] : [
        `${origin}/nodes/Owner/`, `${origin}/nodes.html?filter=MissingNode`
      ]);
      assert.deepEqual(failures, []);
      process.stdout.write(`${remembered ? 'Remembered keyboard/touch' : 'Live pointer'} node-link navigation passed (${requests.length} mocked REST requests)\n`);
    } finally { await page.close(); }
  }
} finally { await browser?.close(); await server.close(); }

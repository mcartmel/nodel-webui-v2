// Run with `node test/konva-refresh.browser.mjs`. All runtime traffic is loopback fixture data.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture imports source modules and inspects Konva runtime objects */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-refresh-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const remoteOrigin = origin.replace('127.0.0.1:', 'localhost:');
  browser = await chromium.launch();
  for (const remembered of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1320, height: 850 }, hasTouch: remembered });
    const page = await context.newPage();
    const errors = [], requests = [], ownerReads = [];
    let assignment = { node: 'Peer', action: 'On' };
    let membership = 'empty', remoteReads = 0;
    const slowPeer = Promise.withResolvers();
    let discovering = true;
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === remoteOrigin && url.pathname === '/nodes/Owner/REST/remote' && request.method() === 'GET') {
        remoteReads++;
        return route.fulfill({ headers: { 'access-control-allow-origin': origin }, json: { actions: {}, events: {} } });
      }
      if (url.origin !== origin) { errors.push(`Unexpected origin ${url.origin}`); return route.abort(); }
      if (url.pathname === '/nodes/Owner/') {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Owner save fixture</title>' });
      }
      if (!url.pathname.includes('/REST')) return route.continue();
      requests.push(`${request.method()} ${url.pathname}`);
      if (url.pathname === '/REST') return route.fulfill({ json: { nodes: membership === 'empty' ? {} : membership === 'local' ?
        { Owner: {}, Peer: {}, Next: {} } : membership === 'limited' ? { Peer: {}, Next: {}, Invalid: 5 } : { Peer: {}, Next: {} } } });
      const advertisements = membership === 'remote' ? [{ node: 'Owner', address: `${remoteOrigin}/nodes/Owner/` }] : [];
      if (url.pathname === '/REST/nodeURLs') {
        assert.equal(request.method(), 'POST', 'local node inventory discovery uses the expected POST route');
        return route.fulfill({ json: advertisements });
      }
      if (url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: advertisements });
      if (url.pathname === '/nodes/Owner/REST/remote/schema') return route.fulfill({ status: 404 });
      if (url.pathname === '/nodes/Owner/REST/remoteActions' && request.method() === 'GET') {
        return route.fulfill({ json: assignment ? { Power: { name: 'Power', ...assignment,
          bindingState: discovering ? 'ResolutionFailure' : 'Wired' } } : {} });
      }
      if (url.pathname === '/nodes/Owner/REST/remote') {
        ownerReads.push(assignment ? { ...assignment } : null);
        return route.fulfill({ json: { actions: assignment ? { Power: assignment } : {}, events: {} } });
      }
      if (url.pathname === '/nodes/Peer/REST/remote') await slowPeer.promise;
      if (/^\/nodes\/(Peer|Next)\/REST\/remote$/.test(url.pathname)) return route.fulfill({ json: { actions: {}, events: {} } });
      errors.push(`Unexpected REST ${url.pathname}`);
      return route.abort();
    });

    try {
      await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}`);
      const summary = page.locator('[data-fixture-summary]');
      const panel = page.locator('#topology-binding-chooser');
      const toggle = page.locator('[data-discovery-toggle]');
      const discovery = page.locator('[data-discovery-panel]');
      const refreshTopology = discovery.locator('[data-refresh-topology]');
      const nodeCounts = discovery.locator('[data-map-stats] tbody tr').nth(0).locator('td');
      const wireCounts = discovery.locator('[data-map-stats] tbody tr').nth(1).locator('td');
      const scanCounts = discovery.locator('[data-discovery-info-body] [data-discovery-total]');
      const fullRefresh = async () => {
        await expect(refreshTopology).toBeEnabled();
        await refreshTopology.click();
      };
      const cardPoint = name => page.waitForFunction(name => {
        const stage = window.Konva?.stages[0];
        const card = stage?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        if (!card) return;
        const rect = stage.getContent().getBoundingClientRect();
        const point = card.getAbsoluteTransform().point({ x: 82, y: 45 });
        return { x: rect.left + point.x, y: rect.top + point.y };
      }, name).then(handle => handle.jsonValue());
      const clickOwner = async () => {
        const point = await cardPoint('Owner');
        if (remembered) await page.touchscreen.tap(point.x, point.y);
        else await page.mouse.click(point.x, point.y);
      };
      const camera = () => page.evaluate(() => {
        const stage = window.Konva.stages[0];
        return [stage.x(), stage.y(), stage.scaleX()];
      });
      const wireAliases = () => page.evaluate(() => window.Konva.stages[0].find('.topology-wire').map(wire => wire.getAttr('bindingAlias')));
      await expect(page.locator('[data-topology-status]')).toContainText('No nodes found');
      assert.equal(await page.evaluate(() => window.Konva?.stages.length ?? 0), 0);
      await toggle.click();
      membership = 'local';
      await fullRefresh();
      await expect.poll(() => ownerReads.length).toBe(1);
      await expect.poll(async () => (await wireAliases()).includes('Power')).toBe(true);
      await expect(page.locator('[data-topology-scrim]')).toBeHidden();
      // The target's configuration is still in flight. The owner alone can
      // establish the fault, which must already be painted on the wire layer.
      await page.waitForFunction(() => {
        const canvas = window.Konva.stages[0].findOne('.wires').getNativeCanvasElement();
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] > 80 && data[i] > 150 && data[i + 1] < 100 && data[i + 2] < 100) return true;
        }
        return false;
      });
      await expect(refreshTopology).toBeDisabled();
      discovering = false;
      slowPeer.resolve();
      await expect(summary).toContainText('inventory coverage complete');
      // A progressive batch can draw Owner's wire before the full pass commits
      // the owner membership used by Refresh bindings. Restore the settled map.
      await expect(refreshTopology).toBeEnabled();
      await page.evaluate(() => {
        window.stageBeforeResume = window.Konva.stages[0];
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      });
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await expect.poll(() => page.evaluate(() => window.Konva.stages.length === 1 && window.Konva.stages[0] === window.stageBeforeResume)).toBe(true);
      await clickOwner();
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Node menu' }).click();
      const refresh = panel.getByRole('button', { name: 'Refresh bindings', exact: true });
      await expect(refresh).toBeVisible();

      // Explicit owner refresh is invoked from the real selected-node menu. The
      // camera is deliberately non-default so refresh cannot silently refit it.
      await page.evaluate(() => {
        const stage = window.Konva.stages[0];
        stage.position({ x: -73, y: 41 }); stage.scale({ x: 0.83, y: 0.83 }); stage.batchDraw();
      });
      const beforeRefreshPose = await camera();
      await panel.locator('[data-binding-id]').first().evaluate(element => { window.staleBindingButton = element; });
      assignment = { node: 'Next', action: 'Start' };
      await refresh.click();
      await expect.poll(() => ownerReads.length).toBe(2);
      await expect.poll(async () => (await wireAliases()).includes('Power')).toBe(true);
      await expect(panel.getByRole('button', { name: /Action call.*Power/ })).toContainText('Next');
      await page.evaluate(() => {
        if (window.staleBindingButton.isConnected) throw new Error('Refresh did not replace the stale binding row');
        window.staleBindingButton.click();
      });
      await expect(panel.getByRole('heading', { name: 'Bindings', exact: true })).toBeVisible();
      await expect(panel.getByRole('heading', { name: 'Binding details', exact: true })).toBeHidden();
      assert.deepEqual(await camera(), beforeRefreshPose, 'Refresh bindings preserves the current camera');

      // Invalidate a real same-origin /nodes/Owner/ save using the production
      // capture helper. This exercises the page's local event subscriber rather
      // than manually invoking the topology diagnostics callback.
      const publisher = await context.newPage();
      await publisher.goto(`${origin}/nodes/Owner/`);
      assignment = null;
      await publisher.evaluate(async () => {
        const { captureBindingInvalidation } = await import('/src/data/binding-invalidation.ts');
        const publish = captureBindingInvalidation(window);
        if (!publish) throw new Error('Owner page did not capture a local binding invalidation');
        publish();
      });
      await expect.poll(() => ownerReads.length).toBe(3);
      await expect.poll(async () => (await wireAliases()).includes('Power')).toBe(false);
      await expect(panel).toContainText(/removed|no bindings|0 bindings/i);
      assert.deepEqual(await camera(), beforeRefreshPose, 'save invalidation preserves the current camera');
      await publisher.close();

      // Background checks can be disabled while explicit manual Refresh
      // topology remains available and still re-reads the current owner.
      await toggle.click();
      await expect(discovery).toBeVisible();
      await expect(wireCounts).toHaveText(['0', '0', '0']);
      const background = discovery.locator('[data-background-checks]');
      await expect(background).toBeVisible();
      if (await background.isChecked()) await background.uncheck();
      await expect(background).not.toBeChecked();
      const countWithBackgroundDisabled = ownerReads.length;
      assignment = { node: 'Peer', action: 'On' };
      // Zoom inside Peer so neither of the earlier alphabetical owners is in
      // view. Record fetch starts in-page; concurrent requests can arrive at
      // the Playwright router in a different order.
      await page.evaluate(() => {
        const stage = window.Konva.stages[0];
        const peer = stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Peer'));
        const scale = 16;
        stage.scale({ x: scale, y: scale });
        stage.position({ x: stage.width() / 2 - (peer.x() + 90) * scale, y: stage.height() / 2 - (peer.y() + 40) * scale });
        const fetch = window.fetch.bind(window);
        window.bindingReads = [];
        window.fetch = (url, init) => {
          const path = new URL(url, location.href).pathname;
          if (path.endsWith('/REST/remote')) window.bindingReads.push(path);
          return fetch(url, init);
        };
      });
      await page.waitForTimeout(150);
      assert.equal(ownerReads.length, countWithBackgroundDisabled, 'disabled background checks do not start another owner read');
      assert.deepEqual(await page.evaluate(() => window.bindingReads), [], 'zooming does not trigger additional reads');
      await fullRefresh();
      await expect.poll(() => ownerReads.length).toBe(countWithBackgroundDisabled + 1);
      assert.equal(await page.evaluate(() => window.bindingReads[0]), '/nodes/Peer/REST/remote', 'visible card is checked first');
      await expect.poll(async () => (await wireAliases()).includes('Power')).toBe(true);

      // Authoritative omission withdraws local route authority but is not an
      // empty binding response. A later advertised owner may replace its set.
      const powerStatus = () => page.evaluate(() => window.Konva.stages[0].find('.topology-wire')
        .filter(wire => wire.getAttr('bindingAlias') === 'Power').map(wire => !!wire.getAttr('historical')));
      membership = 'limited';
      await fullRefresh();
      await expect(refreshTopology).toBeEnabled();
      assert.deepEqual(await powerStatus(), [false], 'limited inventory cannot withdraw local ownership');
      membership = 'missing';
      await fullRefresh();
      await expect.poll(powerStatus).toEqual([true]);
      await expect(nodeCounts).toHaveText(['2', '1', '3']);
      await expect(wireCounts).toHaveText(['0', '1', '1']);
      await expect(scanCounts).toHaveText('3 on map · 2 in scan · 2 local · 0 other');
      await expect(toggle.locator('[data-discovery-scan-count] b')).toHaveText('2');
      await expect(toggle).toHaveAccessibleName(/2 nodes\b/);
      await toggle.click();
      await toggle.click();
      await expect(scanCounts).toHaveText('3 on map · 2 in scan · 2 local · 0 other');
      await cardPoint('Owner');
      membership = 'local';
      await fullRefresh();
      await expect.poll(powerStatus).toEqual([false]);
      await expect(nodeCounts).toHaveText(['3', '0', '3']);
      await expect(wireCounts).toHaveText(['1', '0', '1']);
      await expect(scanCounts).toHaveText('3 on map · 3 in scan · 3 local · 0 other');
      const beforeRemote = ownerReads.length;
      membership = 'remote';
      await fullRefresh();
      await expect.poll(() => remoteReads).toBe(1);
      await expect.poll(powerStatus).toEqual([]);
      await expect(wireCounts).toHaveText(['0', '0', '0']);
      assert.equal(ownerReads.length, beforeRemote, 'previous local route was not used after the direct move');
      await cardPoint('Owner');

      assert.deepEqual(errors, []);
      assert.ok(requests.every(value => value.startsWith('GET ') || value === 'POST /REST/nodeURLs'),
        `fixture used only mocked reads plus expected POST /REST/nodeURLs discovery: ${requests.join(', ')}`);
      process.stdout.write(`${remembered ? 'rememberedMap on' : 'rememberedMap off'}: empty-to-live resume, owner and topology refresh, stale-click guard, local departure/remote empty bindings, camera and background controls passed\n`);
    } finally { slowPeer.resolve(); await context.close(); }
  }
} finally { await browser?.close(); await server.close(); }

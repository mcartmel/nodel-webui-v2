// Run with `node test/konva-health.browser.mjs`. Isolated loopback-only integration fixture.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture inspects runtime Konva objects */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const fixture = JSON.parse(await readFile(new URL('./fixtures/java-binding-health.json', import.meta.url), 'utf8'));
assert.equal(fixture.remoteActions.path, '/REST/remoteActions');
assert.equal(fixture.remoteEvents.path, '/REST/remoteEvents');
assert.ok(fixture.remoteActions.body.includes('"bindingState":"ResolutionFailure"'));
assert.ok(fixture.remoteEvents.body.includes('"bindingState":"Wired"'));
const javaActions = JSON.parse(fixture.remoteActions.body);
const javaEvents = JSON.parse(fixture.remoteEvents.body);
let actionRows = { 'Self Link': { ...javaActions['Self Link'], node: 'Peer', action: 'On',
  bindingState: 'Empty', bindingStateSeqNum: 0, bindingStateTimestamp: undefined } };
const eventRows = { 'Self Link': { ...javaEvents['Self Link'], node: 'Peer', event: 'Show Ready', eventPoint: 'Show Ready' } };
const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-health-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const remoteOrigin = 'http://health-remote.invalid';
  browser = await chromium.launch();
  const profiles = [
    { scheme: 'light', device: 'desktop', viewport: { width: 1360, height: 840 } },
    { scheme: 'dark', device: 'desktop', viewport: { width: 1360, height: 840 } },
    { scheme: 'light', device: 'mobile', viewport: { width: 390, height: 760 } },
    { scheme: 'dark', device: 'mobile', viewport: { width: 390, height: 760 } }
  ];
  for (const { scheme, device, viewport } of profiles) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, hasTouch: device === 'mobile', colorScheme: scheme });
    page.setDefaultTimeout(7000);
    const requests = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === remoteOrigin) {
        if (route.request().method() !== 'GET') { errors.push(`unexpected remote method ${route.request().method()} ${url.pathname}`); return route.abort(); }
        const remotePath = decodeURIComponent(url.pathname);
        if (remotePath === '/REST') return route.fulfill({ json: { nodes: { Peer: {} } } });
        if (/^\/nodes\/Peer\/REST\/(?:remote|remoteActions|remoteEvents)$/.test(remotePath)) return route.fulfill({ json: { actions: {}, events: {} } });
        errors.push(`unexpected remote fixture path ${remotePath}`);
        return route.abort();
      }
      if (url.origin !== origin) { errors.push(`unexpected external request ${url.origin}`); return route.abort(); }
      const path = decodeURIComponent(url.pathname);
      if (!/\/REST(?:\/|$)/i.test(path)) return route.continue();
      requests.push({ method: route.request().method(), path });
      if (route.request().method() !== 'GET' && !(path === '/REST/nodeURLs' && route.request().method() === 'POST')) {
        errors.push(`unexpected method ${route.request().method()} ${path}`); return route.abort();
      }
      if (path === '/REST') return route.fulfill({ json: { nodes: { Owner: {} } } });
      if (path === '/REST/nodeURLs') return route.fulfill({ json: [
        { node: 'Peer', address: `${remoteOrigin}/nodes/Peer/`, host: 'health-remote.invalid' }
      ] });
      if (path === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
      if (path === '/nodes/Owner/REST/remote') return route.fulfill({ json: {
        actions: { 'Self Link': { node: 'Peer', action: 'On' }, 'Dormant Link': { node: 'Missing', action: 'Never' } },
        events: { 'Self Link': { node: 'Peer', event: 'Show Ready' }, 'Dormant Link': { node: 'Missing', event: 'Never' } }
      } });
      if (path === '/nodes/Owner/REST/remote/schema') return route.fulfill({ json: { type: 'object', properties: {
        actions: { type: 'object', properties: { 'Self Link': { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } } } },
        events: { type: 'object', properties: { 'Self Link': { type: 'object', properties: { node: { type: 'string' }, event: { type: 'string' } } } } }
      } } });
      if (path === '/nodes/Owner/REST/remoteActions') return route.fulfill({ json: actionRows });
      if (path === '/nodes/Owner/REST/remoteEvents') return route.fulfill({ json: eventRows });
      if (/^\/nodes\/Peer\/REST\/remote$/.test(path)) return route.fulfill({ json: { actions: {}, events: {} } });
      errors.push(`unexpected REST path ${path}`);
      return route.abort();
    });
    try {
      await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=off`);
      const stage = page.locator('.canvas-stage');
      await expect(stage).toHaveAttribute('data-route-ready', 'true');
      await expect(page.locator('[data-fixture-summary]')).toContainText(/inventory|nodes/i, { timeout: 15_000 });
      await page.waitForFunction(() => Boolean(window.Konva?.stages?.[0]?.find('.topology-card').length));

      const sceneGeometry = () => page.evaluate(() => {
        const stage = window.Konva.stages[0];
        const card = name => stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        const owner = card('Owner'), peer = card('Peer');
        const wires = stage.find('.topology-wire').map(shape => shape.getClientRect({ relativeTo: stage }))
          .sort((a, b) => a.x - b.x || a.y - b.y || a.width - b.width || a.height - b.height);
        const hostKinds = [owner, peer].map(group => group.find('.host-location-local, .host-location-remote, .host-location-unknown').map(shape => shape.name()));
        return { owner: [owner.x(), owner.y(), owner.width(), owner.height()], peer: [peer.x(), peer.y(), peer.width(), peer.height()], wires, hostKinds };
      });
      await expect.poll(async () => (await sceneGeometry()).wires.length, { timeout: 15_000 }).toBe(2);
      const clickCard = async name => {
        const point = await page.evaluate(name => {
          const stage = window.Konva.stages[0];
          const card = stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
          const rect = stage.getContent().getBoundingClientRect();
          const pos = card.getAbsoluteTransform().point({ x: 80, y: 42 });
          return { x: rect.left + pos.x, y: rect.top + pos.y };
        }, name);
        await page.mouse.click(point.x, point.y);
      };
      const pixels = layerName => page.evaluate(layerName => {
        const stage = window.Konva.stages[0];
        const layer = stage.findOne(`.${layerName}`).getNativeCanvasElement();
        const data = layer.getContext('2d').getImageData(0, 0, layer.width, layer.height).data;
        let hash = 2166136261;
        for (const byte of data) hash = Math.imul(hash ^ byte, 16777619);
        return `${hash >>> 0}:${data.length}`;
      }, layerName);
      assert.ok((await sceneGeometry()).hostKinds.some(names => names.includes('host-location-local')), 'local host marker is rendered');
      assert.ok((await sceneGeometry()).hostKinds.some(names => names.includes('host-location-remote')), 'scanned remote host marker is rendered');

      // Keep the selection stable and capture actual canvas pixels before the
      // action changes from Empty to the Java fixture's ResolutionFailure.
      await clickCard('Owner');
      const chooser = page.locator('#topology-binding-chooser');
      await expect(chooser).toBeVisible();
      await expect(chooser).not.toContainText('Dormant Link');
      assert.ok(!requests.some(({ path }) => /\/nodes\/Missing\//.test(path)), 'inactive saved aliases do not trigger node lookups');
      await chooser.getByRole('button', { name: 'Node menu' }).click();
      const refreshBindings = chooser.getByRole('button', { name: 'Refresh bindings', exact: true });
      await expect(refreshBindings).toBeVisible();
      const baseline = await sceneGeometry();
      const healthyWirePixels = await pixels('wires');
      const healthyCardPixels = await pixels('cards');
      const getCount = path => requests.filter(row => row.path === path).length;
      actionRows = { 'Self Link': { ...javaActions['Self Link'], node: 'Peer', action: 'On' } };
      const firstActionRead = getCount('/nodes/Owner/REST/remoteActions');
      await refreshBindings.click();
      await expect.poll(() => getCount('/nodes/Owner/REST/remoteActions')).toBeGreaterThan(firstActionRead);
      await expect.poll(() => getCount('/nodes/Owner/REST/remoteEvents'), { timeout: 15_000 }).toBeGreaterThan(0);
      const discovery = page.locator('[data-discovery-panel]');
      await page.locator('[data-discovery-toggle]').click();
      await expect(discovery).toBeVisible();
      await expect(discovery).toContainText(/Binding faults 1/);
      const faultWirePixels = await pixels('wires');
      const faultCardPixels = await pixels('cards');
      assert.notEqual(faultWirePixels, healthyWirePixels, 'ResolutionFailure repaints actual custom wire pixels');
      assert.notEqual(faultCardPixels, healthyCardPixels, 'confirmed fault paints actual owner marker pixels');
      assert.deepEqual(await sceneGeometry(), baseline, 'health paint preserves card and wire geometry');
      if (device === 'desktop') await page.screenshot({ path: `/tmp/kilo/konva-health-${scheme}.png`, fullPage: true });

      // Inspect through the actual diagnostic row. The exact alias/kind must open
      // the existing binding chooser on the exact Self Link action, not merely select the owner card.
      const inspect = page.locator('[data-discovery-panel] [data-inspect-owner][data-inspect-alias="Self Link"][data-inspect-kind="action"]');
      await expect(inspect).toBeVisible();
      await inspect.click();
      await expect(page.locator('#topology-binding-chooser')).toBeVisible();
      await expect(page.locator('#topology-binding-chooser')).toContainText(/Self Link/);
      await expect(page.locator('#topology-binding-chooser')).toContainText(/Peer/);
      assert.deepEqual(await sceneGeometry(), baseline, 'exact inspection does not change card or wire geometry');

      // Recheck the exact selected binding with the Java fixture's current Wired
      // state; this is owner-targeted and must not issue a full topology scan.
      actionRows = { ...javaActions, 'Self Link': { ...javaActions['Self Link'], bindingState: 'Wired',
        bindingStateSeqNum: javaActions['Self Link'].bindingStateSeqNum + 1 } };
      const recheck = chooser.getByRole('button', { name: 'Recheck binding', exact: true });
      await expect(recheck).toBeVisible();
      const beforeRecheck = getCount('/nodes/Owner/REST/remoteActions');
      await recheck.click();
      await expect.poll(() => getCount('/nodes/Owner/REST/remoteActions')).toBeGreaterThan(beforeRecheck);
      await expect.poll(() => pixels('wires')).toBe(healthyWirePixels);
      await expect.poll(() => pixels('cards')).not.toBe(faultCardPixels);
      assert.deepEqual(await sceneGeometry(), baseline, 'recovery preserves original geometry');

      assert.ok(getCount('/nodes/Owner/REST/remoteActions') >= 2, 'action status fetched through targeted GET checks');
      assert.ok(getCount('/nodes/Owner/REST/remoteEvents') >= 1, 'event status fetched through its production GET endpoint');
      assert.ok(requests.filter(({ path }) => /\/REST\/remote(?:Actions|Events)$/.test(path)).every(({ method }) => method === 'GET'),
        'binding health endpoints are read only');
      assert.deepEqual(errors, []);
      process.stdout.write(`${scheme} ${device}: host markers, geometry, real health fault lifecycle, exact inspection and recovery passed\n`);
    } finally { await page.close(); }
  }
} finally { await browser?.close(); await server.close(); }

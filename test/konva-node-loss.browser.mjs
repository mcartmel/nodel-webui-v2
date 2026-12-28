// Run with `node test/konva-node-loss.browser.mjs`. Loopback fixture only.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser fixture inspects live Konva canvas objects */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-node-loss-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1320, height: 850 }, deviceScaleFactor: 1, colorScheme: 'light' });
  const errors = [], unexpected = [], ownerReads = [];
  let membership = 'local';
  let membership2 = 'local';
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) { unexpected.push(url.href); return route.abort(); }
    if (!url.pathname.includes('/REST')) return route.continue();
    if (url.pathname === '/REST') return route.fulfill({ json: { nodes: membership === 'local' ? { Owner: {}, Peer: {} } : { Peer: {} } } });
    if (url.pathname === '/REST/nodeURLs' || url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
    if (url.pathname === '/nodes/Owner/REST/remote/schema') return route.fulfill({ status: 404 });
    if (url.pathname === '/nodes/Owner/REST/remoteActions') return route.fulfill({ json: { Power: { name: 'Power', node: 'Peer', action: 'On', bindingState: 'Wired' } } });
    if (url.pathname === '/nodes/Owner/REST/remote') {
      ownerReads.push(request.method());
      return route.fulfill({ json: { actions: { Power: { node: 'Peer', action: 'On' } }, events: {} } });
    }
    if (/^\/nodes\/Peer\/REST\/remote$/.test(url.pathname)) return route.fulfill({ json: { actions: {}, events: {} } });
    errors.push(`Unexpected REST ${request.method()} ${url.pathname}`);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=off`);
  await expect(page.locator('[data-topology-status]')).not.toContainText('No nodes found');
  const discoveryToggle = page.locator('[data-discovery-toggle]');
  await discoveryToggle.click();
  const discovery = page.locator('[data-discovery-panel]');
  const refresh = discovery.locator('[data-refresh-topology]');
  await expect(refresh).toBeEnabled();
  const diagnosticsSummary = discovery.locator('[data-diagnostics-summary]');
  const refreshTopology = async () => {
    await expect(refresh).toBeEnabled();
    await refresh.click();
    await expect(diagnosticsSummary).toContainText('Pass complete');
  };
  const owner = () => page.evaluate(() => {
    const stage = window.Konva.stages[0];
    return stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
  });
  await page.waitForFunction(() => window.Konva?.stages?.[0]?.find('.topology-card').some(group => group.find('Text').some(text => text.text() === 'Owner')));
  const initialOwnerReads = ownerReads.length;
  assert.ok(initialOwnerReads > 0, 'fixture first confirms Owner through its normal local owner scan');

  // Sample the warning outline and the selection ring independently.
  const selectionInk = () => page.evaluate(() => {
    const stage = window.Konva.stages[0];
    const card = stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
    const ctx = card.getLayer().getCanvas()._canvas.getContext('2d');
    const p = card.getAbsoluteTransform().point({ x: card.findOne('Rect').width() / 2, y: 0 });
    const sample = y => Array.from(ctx.getImageData(Math.floor(p.x), Math.round(p.y) + y, 1, 1).data);
    return { outer: sample(0), inner: sample(4) };
  });
  const markerPixel = () => page.evaluate(() => {
    const stage = window.Konva.stages[0];
    const card = stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
    const layer = card.getLayer(), canvas = layer.getCanvas()._canvas;
    const localX = card.width() - Math.max(stage.scaleX() ** -1 * 10, 7) * .72;
    const localY = Math.max(stage.scaleX() ** -1 * 10, 7) * .72;
    const p = card.getAbsoluteTransform().point({ x: localX, y: localY });
    const image = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const candidates = [];
    const nearby = [];
    for (let i = 0; i < image.length; i += 4) {
      const [r, g, b, a] = image.slice(i, i + 4);
      const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
      if (a > 180 && r > 120 && r < 205 && g > 15 && g < 90 && b < 40) {
        candidates.push([r, g, b, a]);
        if (Math.abs(x - p.x) < 20 && Math.abs(y - p.y) < 20) nearby.push([r, g, b, a]);
      }
    }
    return { rgba: nearby[0] ?? [0, 0, 0, 0], colorCount: candidates.length, nearbyCount: nearby.length, scale: stage.scaleX(), dpr: devicePixelRatio, cardId: card.id(), point: [p.x, p.y], canvas: [canvas.width, canvas.height] };
  });
  const isAmber = ({ rgba: [r, g, b, a] }) => a > 180 && r > 160 && r < 200 && g > 65 && g < 105 && b < 30;
  const isRed = ({ rgba: [r, g, b, a] }) => a > 180 && r > 150 && g < 60 && b < 60;
  const phase = async (expected, predicate) => {
    let latest;
    try { await expect.poll(async () => predicate(latest = await markerPixel())).toBe(true); }
    catch (error) { throw new Error(`${expected} pixel did not match; last sample=${JSON.stringify(latest)}; summary=${await diagnosticsSummary.innerText()}; rows=${await discovery.locator('[data-diagnostics-list]').innerText()}`, { cause: error }); }
    const observation = await markerPixel();
    assert.ok(predicate(observation), `${expected} marker pixel: ${JSON.stringify(observation)}`);
    return observation;
  };

  // One completed authoritative inventory miss is amber, two are red.
  membership = 'missing';
  await refreshTopology();
  const amber = await phase('single-miss amber', isAmber);
  await page.screenshot({ path: '/tmp/kilo/loss-amber.png' });
  await discoveryToggle.click();
  const before = await selectionInk();
  await discoveryToggle.click();
  await discovery.getByRole('button', { name: 'Locate Owner', exact: true }).click();
  await expect.poll(async () => (await selectionInk()).inner).not.toEqual(before.inner);
  const selected = await selectionInk();
  assert.ok(isAmber({ rgba: selected.outer }), 'selected card retains its amber edge');
  assert.ok(selected.inner[2] > selected.inner[0] + 60, 'selection paints a distinct blue inner ring');
  await page.screenshot({ path: '/tmp/kilo/loss-amber-selected.png' });
  await page.keyboard.press('Escape');
  await discoveryToggle.click();
  assert.equal(ownerReads.length, initialOwnerReads, 'inventory omission is not converted into a missing HTTP owner read');
  await refreshTopology();
  const red = await phase('two-scan lost red', isRed);
  await page.screenshot({ path: '/tmp/kilo/loss-red.png' });
  assert.equal(ownerReads.length, initialOwnerReads, 'two completed absence scans do not infer binding/wiring status from HTTP absence');

  // Positive local inventory recovers the same rendered card to its ordinary theme paint.
  membership = 'local';
  await refreshTopology();
  await expect.poll(async () => { const value = await markerPixel(); return !isAmber(value) && !isRed(value); }).toBe(true);
  const recovered = await markerPixel();
  assert.ok(!isAmber(recovered) && !isRed(recovered), `recovered marker is normal: ${JSON.stringify(recovered)}`);

  // Exercise the real manual refresh control at all requested zooms. Pixel samples
  // remain on the card outline and verify presence state at each scale.
  for (const zoom of [5, 10, 25, 100]) {
    await page.evaluate(zoom => {
      const stage = window.Konva.stages[0];
      stage.scale({ x: zoom / 100, y: zoom / 100 });
      stage.position({ x: 320, y: 220 }); stage.batchDraw();
    }, zoom);
    await page.waitForTimeout(30);
    membership = 'missing';
    await refreshTopology();
    await phase(`amber at ${zoom}%`, isAmber);
    await refreshTopology();
    await phase(`red at ${zoom}%`, isRed);
    membership = 'local';
    await refreshTopology();
    await expect.poll(async () => { const value = await markerPixel(); return !isAmber(value) && !isRed(value); }).toBe(true);
  }

  // Keyboard focus/selection and forced-colors remain non-interfering with the
  // marker's semantic distinction; DPR 2 is checked in a separate real context.
  await page.keyboard.press('Tab');
  assert.ok(await page.evaluate(() => document.activeElement instanceof HTMLElement), 'keyboard focus remains available');
  await page.emulateMedia({ forcedColors: 'active' });
  membership = 'missing'; await refreshTopology();
  await expect(discovery.locator('[data-diagnostics-list]')).toContainText('Not seen on last check');
  await refreshTopology();
  await expect(discovery.locator('[data-diagnostics-list]')).toContainText('No longer discovered');
  await page.emulateMedia({ forcedColors: 'none' });
  const selectedPoint = await page.evaluate(() => {
    const stage = window.Konva.stages[0];
    const card = stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
    const bounds = stage.getContent().getBoundingClientRect();
    const point = card.getAbsoluteTransform().point({ x: 82, y: 45 });
    return { x: bounds.left + point.x, y: bounds.top + point.y };
  });
  await page.mouse.click(selectedPoint.x, selectedPoint.y);
  assert.ok(await owner(), 'selected Owner card remains mounted');
  await phase('selected lost-card red', isRed);

  const dpr2 = await browser.newContext({ viewport: { width: 1320, height: 850 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await dpr2.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/REST') return route.fulfill({ json: { nodes: membership2 === 'local' ? { Owner: {}, Peer: {} } : { Peer: {} } } });
    if (url.pathname === '/REST/nodeURLs' || url.pathname === '/REST/nodeURLsForNode') return route.fulfill({ json: [] });
    if (url.pathname === '/nodes/Owner/REST/remote/schema') return route.fulfill({ status: 404 });
    if (url.pathname === '/nodes/Owner/REST/remoteActions') return route.fulfill({ json: { Power: { name: 'Power', node: 'Peer', action: 'On', bindingState: 'Wired' } } });
    if (url.pathname === '/nodes/Owner/REST/remote') return route.fulfill({ json: { actions: { Power: { node: 'Peer', action: 'On' } }, events: {} } });
    if (url.pathname === '/nodes/Peer/REST/remote') return route.fulfill({ json: { actions: {}, events: {} } });
    return route.continue();
  });
  const page2 = await dpr2.newPage();
  await page2.goto(`${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=off`);
  await page2.waitForFunction(() => window.Konva?.stages?.length);
  // Actual DPR 2 dark-theme marker sample from the card scene canvas.
  await page2.locator('[data-discovery-toggle]').click();
  const refresh2 = page2.locator('[data-discovery-panel] [data-refresh-topology]');
  const summary2 = page2.locator('[data-discovery-panel] [data-diagnostics-summary]');
  await page2.waitForFunction(() => window.Konva.stages[0].find('.topology-card').some(group => group.find('Text').some(text => text.text() === 'Owner')));
  const sample2 = async () => page2.evaluate(() => {
    const stage = window.Konva.stages[0];
    const card = stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
    if (!card) return undefined;
    const canvas = card.getLayer().getCanvas()._canvas;
    const p = card.getAbsoluteTransform().point({ x: card.width() - 7 * .72, y: 7 * .72 });
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data, colors = [], ratio = canvas.width / stage.width();
    for (let i = 0; i < pixels.length; i += 4) {
      const x = i / 4 % canvas.width, y = Math.floor(i / 4 / canvas.width), [r, g, b, a] = pixels.slice(i, i + 4);
      if (a > 180 && Math.abs(x / ratio - p.x) < 20 && Math.abs(y / ratio - p.y) < 20) colors.push([r, g, b, a]);
    }
    return { color: colors[0], count: colors.length, reds: colors.filter(([r, g, b]) => r > 100 && r > g * 1.4 && r > b * 1.4).slice(0, 5), dpr: devicePixelRatio, ratio, point: [p.x, p.y] };
  });
  await page2.waitForFunction(() => Boolean(window.Konva.stages[0].find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'))));
  membership2 = 'missing';
  for (let i = 0; i < 2; i++) {
    await expect(refresh2).toBeEnabled(); await refresh2.click(); await expect(summary2).toContainText('Pass complete');
  }
  await expect(summary2).toContainText('Lost nodes 1');
  const badge = await sample2();
  assert.equal(badge?.dpr, 2);
  assert.ok(badge?.reds?.length, `DPR2 dark-theme red rendered pixels: ${JSON.stringify(badge)}`);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  process.stdout.write(`node-loss: single-scan amber ${JSON.stringify(amber.rgba)}, two-scan red ${JSON.stringify(red.rgba)}, recovered normal; zoom 5/10/25/100%, DPR 1/2, dark/light, keyboard, forced-colors diagnostics; owner reads stayed ${initialOwnerReads}; screenshots /tmp/kilo/loss-amber.png and /tmp/kilo/loss-red.png\n`);
  await dpr2.close();
  await context.close();
} finally { await browser?.close(); await server.close(); }

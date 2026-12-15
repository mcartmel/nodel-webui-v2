// Run with `node test/konva-retained-routing.browser.mjs` (or set VITE_KONVA_ROUTING=0 to test rollback).
// Loopback Vite dev server; no compile/build, REST calls, or deployed hosts.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser-only fixture modules and Konva globals are injected at runtime */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

if (process.env.VITE_KONVA_ROUTING === '0') {
  process.stdout.write('Skipped retained-routing browser fixture because VITE_KONVA_ROUTING=0 disables routing.\n');
  process.exit(0);
}

const server = await createServer({ configFile: 'vite.konva.config.ts', server: { host: '127.0.0.1', port: 0, open: false } });
let browser;
try {
  await server.listen();
  const { port } = server.httpServer.address();
  const origin = `http://127.0.0.1:${port}`;
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.includes('/REST')) {
      errors.push(`Unexpected request ${url.href}`);
      return route.abort();
    }
    if (url.pathname === '/src/experiments/konva-canvas/preview-entry.ts') return route.fulfill({ contentType: 'text/javascript', body: '' });
    return route.continue();
  });

  const preferenceKey = `nodel.konva.wire-style.v1:${origin}/topology-canvas.html`;
  async function mount(mode = 'single') {
    await page.goto(`${origin}/topology-canvas.html${mode.startsWith('whole-map') ? '?compareWires=1' : mode === 'progressive' ? '?nodes=450' : ''}`);
    await page.evaluate(async mode => {
      const { fixtureNodes, fixtureEdges } = await import('/src/experiments/konva-canvas/fixture.ts');
      const card = (id, x, y) => ({ id, name: id, x, y, width: 120, ports: [
        { id: 'out', label: 'Out', direction: 'out', side: 'right' }, { id: 'in', label: 'In', direction: 'in', side: 'left' }
      ] });
      const wire = (id, from = 'a', to = 'b') => ({ id, from: { nodeId: from, portId: 'out' }, to: { nodeId: to, portId: 'in' } });
      const extras = Array.from({ length: 6 }, (_, i) => card(`extra${i}`, 760 + Math.floor(i / 3) * 135, 20 + i % 3 * 155));
      if (mode === 'ordered-events') {
        const publisher = card('publisher', 30, 1280);
        publisher.ports[0].localKind = 'local-event';
        publisher.ports[0].label = 'Pulse';
        const subscribers = [0, 320, 640, 960, 1600, 1920, 2240, 2560].map((y, i) => {
          const node = card(`subscriber-${i}`, 630, y);
          node.ports[1].localKind = 'remote-event';
          node.ports[1].label = `Receive ${i}`;
          return node;
        });
        const { CardFootprint } = await import('/src/experiments/konva-canvas/card-footprint.ts');
        const pageable = subscribers[0];
        pageable.ports = [{ ...pageable.ports[1], id: 'placeholder', label: 'Another alias' }, pageable.ports[1]];
        pageable.footprint = new CardFootprint({ left: 1, right: 0 });
        pageable.footprint.append(pageable.ports);
        fixtureNodes.splice(0, Infinity, publisher, ...subscribers);
        fixtureEdges.splice(0, Infinity, ...subscribers.map((node, i) => ({ ...wire(`event-${i}`, publisher.id, node.id),
          bindingKind: 'event', bindingAlias: `Receive ${i}`, ownerId: node.id })));
      } else if (mode === 'progressive') {
        const remote = Array.from({ length: 223 }, (_, i) => [card(`left-${i}`, 10000, i * 200), card(`right-${i}`, 10420, i * 200)]);
        // Both sockets are offscreen. The 13,000-unit run exceeds the fine
        // reservation grid, but none of the 500 earlier wires can compete.
        fixtureNodes.splice(0, Infinity, card('a', -6120, 100), card('b', 7000, 100), card('paint-a', 760, 20), card('paint-b', 760, 430), ...remote.flat());
        fixtureEdges.splice(0, Infinity, ...Array.from({ length: 500 }, (_, i) => {
          const [l, r] = remote[i % remote.length];
          return wire(`remote-${i}`, l.id, r.id);
        }), wire('ab'));
      } else {
        fixtureNodes.splice(0, Infinity, ...(mode === 'unrelated'
          || mode === 'camera-order' ? [card('a', 0, 0), card('b', 200, 800), card('c', 16, 200), card('d', 216, 1000), ...extras.slice(0, 5)]
          : mode === 'shared' ? [card('a', 0, 120), card('b', 420, 200), card('c', 420, 20), ...extras]
          : mode === 'stack' ? [card('a', 0, 0), card('b', 120, 240), card('c', 330, 360), ...extras]
          : [card('a', 30, 100), card('b', mode === 'fan-short' ? 230 : 630, mode === 'batch' || mode === 'startup' ? 230 : 100),
            mode === 'whole-map' ? card('c', 144, 100) : card('c', 330, 360), ...extras]));
        fixtureEdges.splice(0, Infinity, wire('ab'), ...(mode.startsWith('fan') || mode.startsWith('whole-map') ? [wire('second'), wire('third'), wire('fourth')] : []),
          ...(mode === 'unrelated' || mode === 'camera-order' ? [wire('cd', 'c', 'd')] : []),
          ...(mode === 'shared' ? [wire('ac', 'a', 'c')] : []),
          ...(mode === 'batch' ? Array.from({ length: 160 }, (_, i) => wire(`other-${i}`, 'extra0', 'extra5')) : []));
      }
      if (mode === 'startup') localStorage.setItem(`nodel.konva.wire-style.v1:${location.origin}${location.pathname}`, 'automatic');
      if (['batch', 'startup', 'progressive', 'camera-order'].includes(mode) || mode.startsWith('whole-map')) {
        const raf = window.requestAnimationFrame.bind(window);
        const pending = new Map();
        let token = -1;
        window.requestAnimationFrame = callback => {
          if (!new Error().stack.split('\n')[2]?.includes('scheduleRouting')) return raf(callback);
          pending.set(token, callback);
          return token--;
        };
        const cancel = window.cancelAnimationFrame.bind(window);
        window.cancelAnimationFrame = id => id < 0 ? void pending.delete(id) : cancel(id);
        window.stepRouting = (limit = 1) => {
          for (let i = 0; i < limit && pending.size; i++) {
            const [id, callback] = pending.entries().next().value;
            pending.delete(id);
            callback(performance.now());
          }
          return pending.size;
        };
      }
      const api = await import('/src/experiments/konva-canvas/main.ts');
       if (!api.retainedRoutingEnabled || !api.mountSynthetic()) throw new Error('Default retained-routing synthetic fixture could not mount');
      window.routingApi = api;
      const stage = window.Konva.stages[0];
      if (mode === 'progressive' || mode === 'startup' || mode === 'camera-order') {
        while (stage.width() < 100) await new Promise(resolve => requestAnimationFrame(resolve));
      }
      stage.scale({ x: 1, y: 1 }); stage.position({ x: 20, y: 20 }); stage.draw();
    }, mode);
  }

  const hit = (x, y) => page.evaluate(({ x, y }) => {
    const stage = window.Konva.stages[0];
    const point = stage.getAbsoluteTransform().point({ x, y });
    return stage.getIntersection(point)?.id() ?? null;
  }, { x, y });
  const client = (x, y) => page.evaluate(({ x, y }) => {
    const stage = window.Konva.stages[0], rect = stage.getContent().getBoundingClientRect();
    const point = stage.getAbsoluteTransform().point({ x, y });
    return { x: point.x + rect.left, y: point.y + rect.top };
  }, { x, y });
  const wirePixel = (x, y, layer = 'wires') => page.evaluate(({ x, y, layer }) => {
    const stage = window.Konva.stages[0];
    const point = stage.getAbsoluteTransform().point({ x, y });
    const canvas = stage.findOne(`.${layer}`).getNativeCanvasElement();
    const ratio = canvas.width / stage.width();
    const rgba = canvas.getContext('2d').getImageData(Math.round(point.x * ratio) - 1, Math.round(point.y * ratio) - 1, 3, 3).data;
    return Math.max(...[3, 7, 11, 15, 19, 23, 27, 31, 35].map(i => rgba[i]));
  }, { x, y, layer });
  async function waitHit(x, y, id) {
    await page.waitForFunction(({ x, y, id }) => {
      const stage = window.Konva.stages[0];
      return (stage.getIntersection(stage.getAbsoluteTransform().point({ x, y }))?.id() ?? null) === id;
    }, { x, y, id });
  }
  const pose = () => page.evaluate(() => {
    const stage = window.Konva.stages[0];
    return { camera: [stage.x(), stage.y(), stage.scaleX()], cards: stage.find('.topology-card').map(card => [card.id(), card.x(), card.y()]) };
  });
  await page.addInitScript(() => {
    window.captureWirePath = (id = 'ab') => {
      const wire = window.Konva.stages[0].findOne(`#${id}`);
      const points = [];
      const ctx = { beginPath() {}, moveTo() {}, bezierCurveTo(...args) { points.push(args); }, lineTo() {}, closePath() {}, strokeShape() {}, fillShape() {} };
      wire.getHitFunc().call(wire, ctx, wire);
      return JSON.stringify(points);
    };
  });

  await mount();
  await waitHit(265, 199, 'ab');
  const before = await pose();
  const start = await client(381, 377), drop = await client(381, 117);
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(drop.x, drop.y, { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#c').y() < 110);
  await waitHit(265, 199, null); // Neither the blocker nor the card layer covers this old hit point.
  const newY = await page.evaluate(() => {
    const stage = window.Konva.stages[0];
    for (let y = 60; y <= 285; y++) if (stage.getIntersection(stage.getAbsoluteTransform().point({ x: 381, y }))?.id() === 'ab') return y;
    return null;
  });
  assert.notEqual(newY, null, 'detour must be pickable beyond the footprint of the old path');
  const after = await pose();
  const routed = await page.evaluate(() => window.captureWirePath());
  await page.evaluate(() => window.routingApi.setWireStyle('curved'));
  await page.waitForFunction(previous => window.captureWirePath() !== previous, routed);
  await page.evaluate(() => { window.routingApi.setWireStyle('routed'); window.routingApi.setWireStyle('automatic'); });
  await page.waitForFunction(previous => window.captureWirePath() === previous, routed);
  await waitHit(381, newY + 2, 'ab');
  assert.deepEqual(await pose(), after, 'style request must not move cards or camera');
  await page.keyboard.press('Control+z');
  await waitHit(265, 199, 'ab');
  assert.deepEqual(await pose(), before, 'Undo restores blocker and keeps the camera');

  // A connected cancel may display temporary wire geometry, but must restore
  // the pre-gesture hit path and must not create a new Undo record.
  const anchor = await client(90, 118);
  await page.mouse.move(anchor.x, anchor.y); await page.mouse.down();
  await page.mouse.move(anchor.x, anchor.y - 40, { steps: 5 });
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#a').y() < 90);
  await page.evaluate(() => window.routingApi.setWireStyle('curved'));
  await page.keyboard.press('Escape'); await page.mouse.up();
  await waitHit(265, 199, 'ab');
  assert.deepEqual(await pose(), before);

  await page.locator('[data-canvas-tool="select"]').click();
  const selectAnchor = await client(90, 118);
  await page.mouse.move(selectAnchor.x, selectAnchor.y); await page.mouse.down();
  await page.mouse.move(selectAnchor.x, selectAnchor.y - 40, { steps: 5 });
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#a').y() < 90);
  await page.keyboard.press('Escape'); await page.mouse.up();
  await waitHit(265, 199, 'ab');
  assert.deepEqual(await pose(), before);

  await mount('fan-short');
  for (const style of ['routed', 'automatic', 'curved']) {
    await page.waitForFunction(() => window.routingApi.wireRoutingDemand().peakTracks === 4, undefined, { timeout: 3000 });
    await page.evaluate(style => {
      window.routingApi.setWireStyle(style);
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }, style);
    const ids = await Promise.all([187, 199, 211, 223].map(y => hit(190, y)));
    assert.deepEqual(ids.sort(), ['ab', 'fourth', 'second', 'third'], style);
  }
  await mount('fan');
  await page.waitForFunction(() => window.routingApi.wireRoutingDemand().peakTracks === 4);
  assert.equal(await hit(390, 199), 'ab');
  const laneIds = await page.evaluate(() => {
    const stage = window.Konva.stages[0], ids = new Set();
    for (let y = 163; y < 236; y++) {
      const hit = stage.getIntersection(stage.getAbsoluteTransform().point({ x: 390, y }));
      if (hit) ids.add(hit.id());
    }
    return [...ids].sort();
  });
  assert.deepEqual(laneIds, ['ab', 'fourth', 'second', 'third']);

  // A disconnected moved card has no route to expand world bounds.
  await page.evaluate(() => {
    const stage = window.Konva.stages[0];
    stage.scale({ x: 0.2, y: 0.2 }); stage.position({ x: 30, y: 40 }); stage.draw();
  });
  const isolated = await client(380, 377), distant = await client(5050, 377);
  await page.mouse.move(isolated.x, isolated.y); await page.mouse.down();
  await page.mouse.move(distant.x, distant.y, { steps: 10 }); await page.mouse.up();
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#c').x() > 4900);
  await page.locator('[data-view="reset"]').click();
  assert.equal(await page.evaluate(() => {
    const stage = window.Konva.stages[0], card = stage.findOne('#c');
    const p = stage.getAbsoluteTransform().point({ x: card.x() + 60, y: card.y() + 60 });
    return p.x >= 0 && p.x < stage.width() && p.y >= 0 && p.y < stage.height();
  }), true);

  await mount('unrelated');
  await waitHit(160, 500, 'ab');
  await waitHit(176, 500, 'cd');
  const previous = await page.evaluate(() => window.captureWirePath());
  await page.evaluate(() => window.routingApi.setWireStyle('curved'));
  await page.waitForFunction(routed => window.captureWirePath() !== routed, previous);
  assert.equal(await hit(160, 500), 'ab');
  assert.equal(await hit(176, 500), 'cd');

  const settleFromCamera = async side => {
    await mount('camera-order');
    const result = await page.evaluate(side => {
      const stage = window.Konva.stages[0];
      // The two offset wires compete in the middle. Show only one stub in
      // each camera; a viewport-first allocator without a conflict guard
      // reserves their common corridor in opposite orders.
      const offset = side === 'left' ? stage.width() + 18 : -455;
      stage.position({ x: offset, y: 0 });
      stage.fire('xChange');
      stage.draw();
      if (window.stepRouting(100)) throw new Error('Camera-order fixture did not settle');
      return ['ab', 'cd'].map(window.captureWirePath);
    }, side);
    await page.waitForSelector('.canvas-stage[data-route-ready="true"]');
    return result;
  };
  assert.deepEqual(await settleFromCamera('left'), await settleFromCamera('right'),
    'changing only the startup camera must not swap settled lane assignments');

  await mount('batch');
  const burst = await page.evaluate(() => {
    const layer = window.Konva.stages[0].findOne('.wires');
    let draws = 0;
    layer.on('draw.burst', () => { draws++; });
    // Force single-plan slices independently of the browser's CPU speed.
    const now = performance.now.bind(performance);
    let clock = performance.now();
    performance.now = () => clock += 10;
    const sample = steps => {
      window.stepRouting(steps);
      const { pending, ready } = window.routingApi.wireRoutingStatus();
      return { pending, ready, draws };
    };
    try {
      const first = sample(1), held = sample(1), progress = sample(11);
      sample(1);
      window.routingApi.setWireStyle('curved');
      return { first, held, progress, swapped: sample(2) };
    } finally { performance.now = now; }
  });
  assert.equal(burst.first.draws, 1, 'first visible promotion is immediate');
  assert.deepEqual(burst.held, burst.first, 'a held replacement stays pending without another full redraw');
  assert.ok(!burst.progress.ready && burst.progress.pending < burst.held.pending && burst.progress.draws === 2,
    'dense promotions commit together within twelve slices');
  assert.equal(burst.swapped.pending, burst.progress.pending - 1, 'style switch also publishes the held replacement');

  await mount('batch');
  const [batchRouted, batchCurved] = await page.evaluate(() => {
    if (window.routingApi.wireRoutingDemand().wires !== 161 || window.stepRouting(400)) throw new Error('161-wire fixture did not settle');
    const routed = window.captureWirePath();
    window.routingApi.setWireStyle('curved'); window.stepRouting(2);
    const curved = window.captureWirePath();
    window.routingApi.setWireStyle('routed'); window.stepRouting(2);
    return [routed, curved];
  });
  assert.notEqual(batchCurved, batchRouted);
  assert.equal(await page.evaluate(() => {
    window.routingApi.setWireStyle('curved');
    return window.stepRouting();
  }), 1, 'the first frame prepares only 160 of the 161 wires');
  assert.equal(await page.evaluate(() => window.captureWirePath()), batchRouted);
  const batchAnchor = await client(90, 118);
  await page.mouse.move(batchAnchor.x, batchAnchor.y); await page.mouse.down();
  await page.mouse.move(batchAnchor.x, batchAnchor.y - 40, { steps: 5 });
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#a').y() < 90);
  assert.equal(await page.locator('.canvas-stage').getAttribute('data-route-ready'), 'false');
  await page.keyboard.press('Escape'); await page.mouse.up();
  assert.equal(await page.evaluate(() => window.captureWirePath()), batchRouted);
  const afterCommit = await page.evaluate(() => { window.stepRouting(2); return window.captureWirePath(); });
  assert.equal(afterCommit, batchCurved, 'the canceled drag invalidated a previously prepared wire, which must still commit Curved');
  await page.waitForSelector('.canvas-stage[data-route-ready="true"]');
  const status = JSON.parse(await page.locator('.canvas-stage').getAttribute('data-route-status'));
  assert.equal(status.pending, 0);
  assert.equal(status.mounted, 161);
  assert.equal(status.style, 'curved');
  assert.equal(status.gesture, false);
  assert.ok(status.lastRouteDrawAtMs > 0 && status.readyAtMs >= status.lastRouteDrawAtMs);

  await mount('startup');
  const automaticFirst = await page.evaluate(() => JSON.parse(window.captureWirePath()));
  assert.equal(automaticFirst.length, 1, 'stored Automatic paints the clear offset forward link as one cubic before settlement');
  assert.notEqual(automaticFirst[0][1], automaticFirst[0][3]);
  for (const style of ['automatic', 'routed', 'curved']) {
    await page.evaluate(style => {
      window.routingApi.setWireStyle(style);
      if (window.stepRouting(100)) throw new Error('Offset path did not settle');
    }, style);
    await page.waitForFunction(style => {
      const status = window.routingApi.wireRoutingStatus();
      return status.ready && status.style === style && !status.pending;
    }, style);
    const settled = await page.evaluate(() => JSON.parse(window.captureWirePath()));
    if (style === 'routed') assert.ok(settled.length > 1);
    else assert.deepEqual(settled, automaticFirst, `${style} retains the first-paint cubic after settlement`);
    // At t=1/4 the cubic sits ~20 units below the original horizontal run.
    assert.equal(await hit(273, 219), style === 'routed' ? null : 'ab', `settled ${style} hit path`);
  }
  await page.evaluate(key => localStorage.removeItem(key), preferenceKey);

  await mount('progressive');
  assert.equal(await page.evaluate(() => window.routingApi.wireRoutingStatus().pending), 501);
  assert.ok(await wirePixel(800, 40, 'cards') > 0, 'cards already paint while settlement is held');
  const temporaryPath = await page.evaluate(() => window.captureWirePath());
  const firstAlpha = await wirePixel(500, 199);
  assert.ok(firstAlpha >= 40 && firstAlpha <= 100, `first route paint is faint (alpha ${firstAlpha})`);
  const early = await client(500, 199);
  await page.mouse.click(early.x, early.y);
  const inspector = page.getByRole('dialog', { name: /Connection details/ });
  assert.equal(await inspector.isVisible(), true, 'physical click picks the still-faint wire');
  assert.ok(await wirePixel(500, 199, 'trace-ink') > 200, 'selected trace remains strong');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const layer = window.Konva.stages[0].findOne('.wires');
    window.routePublicationDraws = 0;
    layer.on('draw.progressive', () => { window.routePublicationDraws++; });
    window.stepRouting();
  });
  const earlyFinal = await page.evaluate(() => ({ ...window.routingApi.wireRoutingStatus(), draws: window.routePublicationDraws }));
  assert.ok(earlyFinal.pending >= 501 - 48 && !earlyFinal.ready, 'at most one bounded slice ran');
  assert.equal(earlyFinal.draws, 1, 'one combined redraw for the settlement slice');
  assert.equal(await page.evaluate(() => window.captureWirePath()), temporaryPath, 'the straight path did not change');
  const finalAlpha = await wirePixel(500, 199);
  assert.ok(finalAlpha >= firstAlpha * 2.5, `opacity-only promotion repainted before unrelated routes finished (${firstAlpha} → ${finalAlpha})`);
  assert.equal(await hit(500, 199), 'ab', 'opacity promotion keeps the hit geometry');
  await page.evaluate(() => window.stepRouting(400));
  await page.waitForSelector('.canvas-stage[data-route-ready="true"]');

  await mount('startup');
  const startInk = await wirePixel(260, 219);
  assert.ok(startInk >= 40 && startInk <= 100);
  const swapPendingStyle = style => page.evaluate(style => {
    window.routingApi.setWireStyle(style);
    window.stepRouting();
    return window.routingApi.wireRoutingStatus();
  }, style);
  const stillPending = await swapPendingStyle('routed');
  assert.ok(stillPending.pending && stillPending.style === 'routed');
  assert.ok((await wirePixel(260, 199)) >= 40 && (await wirePixel(260, 199)) <= 100, 'style commit does not promote provisional ink');
  assert.equal(await hit(260, 219), null, 'style commit clears the obsolete hit path');
  await swapPendingStyle('automatic');
  const loadingCard = await client(90, 118);
  await page.mouse.move(loadingCard.x, loadingCard.y); await page.mouse.down();
  await page.mouse.move(loadingCard.x, loadingCard.y - 40, { steps: 5 });
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#a').y() < 90);
  assert.ok(await wirePixel(260, 186) > 140, 'live drag temporarily uses normal-strength ink');
  await page.keyboard.press('Escape'); await page.mouse.up();
  const canceledInk = await wirePixel(260, 219);
  assert.ok(canceledInk >= 40 && canceledInk <= 100, 'cancel restores faint geometry until the held route settles');
  await page.evaluate(key => localStorage.removeItem(key), preferenceKey);

  await mount('shared');
  const checkShared = async () => {
    for (const style of ['routed', 'automatic', 'curved']) {
      await page.evaluate(style => window.routingApi.setWireStyle(style), style);
      await page.waitForFunction(style => {
        const status = window.routingApi.wireRoutingStatus();
        return status.ready && status.style === style && status.mounted === 2;
      }, style);
      const { failures, ids } = await page.evaluate(() => {
        const stage = window.Konva.stages[0], ids = new Set();
        for (let y = 100; y < 320; y++) {
          const id = stage.getIntersection(stage.getAbsoluteTransform().point({ x: 320, y }))?.id();
          if (id) ids.add(id);
        }
        return { failures: window.routingApi.wireRoutingStatus().failures, ids: [...ids].sort() };
      });
      assert.deepEqual(Object.values(failures), [0, 0, 0], `${style} shared reservations`);
      assert.deepEqual(ids, ['ab', 'ac'], `${style} independent shared-socket branches`);
    }
  };
  await checkShared();
  const sharedAnchor = await client(60, 138);
  await page.mouse.move(sharedAnchor.x, sharedAnchor.y); await page.mouse.down();
  await page.mouse.move(sharedAnchor.x, sharedAnchor.y - 10, { steps: 4 }); await page.mouse.up();
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#a').y() < 120);
  await checkShared();
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#a').y() === 120);
  await checkShared();

  await mount('stack');
  for (const style of ['routed', 'automatic', 'curved']) {
    await page.evaluate(style => window.routingApi.setWireStyle(style), style);
    await page.waitForFunction(style => {
      const status = window.routingApi.wireRoutingStatus();
      return status.ready && status.style === style;
    }, style);
    const path = await page.evaluate(() => JSON.parse(window.captureWirePath()));
    assert.ok(path.length > 1);
    for (let i = 1; i < path.length; i++) {
      const [, , u, v, x, y] = path[i - 1], [p, q] = path[i];
      assert.ok((x - u) * (p - x) + (y - v) * (q - y) > 0, `settled ${style} join ${i} must not reverse`);
    }
  }

  await mount('batch');
  await page.evaluate(() => window.stepRouting(400));
  const writer = await context.newPage();
  await writer.route('**/wire-style-writer', route => route.fulfill({ contentType: 'text/html', body: '<title>Preference writer</title>' }));
  await writer.goto(`${origin}/wire-style-writer`);
  await page.bringToFront();
  const held = await client(90, 118);
  await page.mouse.move(held.x, held.y); await page.mouse.down();
  await page.mouse.move(held.x, held.y - 40, { steps: 5 });
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#a').y() < 90);
  const heldRouted = await page.evaluate(() => window.captureWirePath());
  await writer.evaluate(key => localStorage.setItem(key, 'curved'), preferenceKey);
  await page.waitForFunction(() => document.querySelector('[data-wire-choice][value="curved"]').checked);
  await page.mouse.move(held.x, held.y - 50, { steps: 4 });
  await page.mouse.move(held.x, held.y - 40, { steps: 4 });
  assert.equal(await page.evaluate(() => window.captureWirePath()), heldRouted, 'pending cross-tab choice must not affect live drag ink');
  await page.mouse.up();
  await page.evaluate(() => window.stepRouting(400));
  assert.notEqual(await page.evaluate(() => window.captureWirePath()), heldRouted);
  await writer.close();

  await mount('whole-map');
  await page.evaluate(() => window.stepRouting(400));
  assert.equal(await page.evaluate(() => window.routingApi.wireRoutingDemand().peakTracks), 0);
  const view = page.getByRole('button', { name: 'View', exact: true });
  const label = page.locator('[data-whole-map-label]');
  await view.click(); await page.locator('[data-wire-choice][value="whole-map"]').check();
  assert.match(await label.textContent(), /using Curved$/);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.stepRouting(400));
  const blocker = await client(190, 117), away = await client(190, 440);
  await page.mouse.move(blocker.x, blocker.y); await page.mouse.down();
  await page.mouse.move(away.x, away.y, { steps: 6 }); await page.mouse.up();
  await page.waitForFunction(() => window.Konva.stages[0].findOne('#c').y() > 300);
  await page.evaluate(() => window.stepRouting(400));
  assert.equal(await page.evaluate(() => window.routingApi.wireRoutingDemand().peakTracks), 4);
  assert.match(await label.textContent(), /using Curved$/, 'ordinary drag settlement is not progressive discovery');
  await view.click();
  await page.locator('[data-wire-choice][value="curved"]').check();
  await page.locator('[data-wire-choice][value="whole-map"]').check();
  assert.match(await label.textContent(), /using Routed$/, 'an explicit choice may reevaluate the same demand');

  await mount('whole-map-load');
  await view.click(); await page.locator('[data-wire-choice][value="whole-map"]').check();
  assert.match(await label.textContent(), /using Curved$/);
  await page.evaluate(() => window.stepRouting(400));
  assert.equal(await page.evaluate(() => window.routingApi.wireRoutingDemand().peakTracks), 4);
  assert.match(await label.textContent(), /using Routed$/, 'unsettled initial routes can promote once after mounting');

  if (process.env.VITE_KONVA_READABLE !== '0') {
    await mount('ordered-events');
    const centerOn = (x, y, scale = 1.6) => page.evaluate(({ x, y, scale }) => {
      const stage = window.Konva.stages[0];
      stage.scale({ x: scale, y: scale });
      stage.position({ x: stage.width() / 2 - x * scale, y: stage.height() / 2 - y * scale });
      stage.draw();
    }, { x, y, scale });
    const readPath = id => page.evaluate(id => {
      const wire = window.Konva.stages[0].findOne(`#${id}`);
      const curves = [];
      const ctx = { beginPath() {}, moveTo() {}, bezierCurveTo(...args) { curves.push(args); },
        lineTo() {}, closePath() {}, strokeShape() {}, fillShape() {} };
      wire.getHitFunc().call(wire, ctx, wire);
      return curves;
    }, id);
    const clickWorld = async (x, y) => { const screen = await client(x, y); await page.mouse.click(screen.x, screen.y); };
    const dialog = page.getByRole('dialog', { name: /Connection details/ });
    const announcement = page.locator('.canvas-failure');
    for (const style of ['routed', 'curved', 'automatic']) {
      await page.evaluate(style => window.routingApi.setWireStyle(style), style);
      await page.waitForFunction(style => {
        const status = window.routingApi.wireRoutingStatus();
        return status.ready && status.style === style;
      }, style);
      await centerOn(159, 1379);
      await clickWorld(159, 1379);
      assert.equal(await dialog.isVisible(), true, `${style} shared lead must open chooser`);
      assert.equal(await dialog.getByRole('button', { name: /^Event delivery:/ }).count(), 8);
      await dialog.getByRole('button', { name: /publisher, Pulse to subscriber-0, Receive 0, Owner/ }).click();
      assert.match(await announcement.textContent(), /Event delivery selected: publisher, Pulse to subscriber-0, Receive 0 via Receive 0/);
      await page.waitForFunction(() => window.routingApi.wireRoutingStatus().ready);
      for (let i = 0; i < 8; i++) {
        const y = [0, 320, 640, 960, 1600, 1920, 2240, 2560][i] + 99;
        await centerOn(445, y);
        assert.equal(await hit(445, y), `event-${i}`);
        await clickWorld(445, y);
        assert.match(await announcement.textContent(), new RegExp(`to subscriber-${i}, Receive ${i} via Receive ${i}`));
      }
    }
    const siblingBefore = await readPath('event-1');
    // Fit the entire move into this viewport, then restore maximum zoom for picking.
    await centerOn(695, 245, 1);
    const start = await client(691, 18), end = await client(691, 500);
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.waitForFunction(() => window.Konva.stages[0].findOne('#subscriber-0').y() > 450);
    assert.deepEqual(await readPath('event-1'), siblingBefore, 'sibling ink is untouched on drag frames');
    assert.equal(await page.evaluate(() => window.routingApi.wireRoutingStatus().ready), false);
    await page.mouse.up();
    await page.waitForFunction(() => window.routingApi.wireRoutingStatus().ready);
    assert.notDeepEqual(await readPath('event-1'), siblingBefore, 'drop settles sibling membership');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => window.routingApi.wireRoutingStatus().ready);
    assert.deepEqual(await readPath('event-1'), siblingBefore, 'Undo settles the restored order');
    process.stdout.write('Verified ordered event branches, overlap chooser, paging, close-up picking and deferred sibling settlement in Chromium.\n');
  }

  assert.deepEqual(errors, []);
  process.stdout.write('Verified progressive opacity and viewport publication, settled offset cubics, zero-gap joins, hit targets, gestures, cross-tab deferral and whole-map drag stability in Chromium.\n');
} finally {
  await browser?.close();
  await server.close();
}

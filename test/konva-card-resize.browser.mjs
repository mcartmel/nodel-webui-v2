// Real Chromium pointer/keyboard interaction; no live Nodel or full build.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- fixture modules and Konva globals run inside Chromium */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', server: { host: '127.0.0.1', port: 0, hmr: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, hasTouch: true });
  const errors = [];
  const workerUrls = [];
  page.on('pageerror', error => { errors.push(error.message); });
  page.on('worker', worker => { workerUrls.push(worker.url()); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith('/REST')) {
      errors.push(`Unexpected request ${url.href}`);
      return route.abort();
    }
    if (url.pathname.endsWith('/preview-entry.ts')) return route.fulfill({ contentType: 'text/javascript', body: '' });
    return route.continue();
  });
  const panel = page.locator('#topology-binding-chooser');
  const ready = () => page.waitForFunction(() => window.resizeTest.wireRoutingStatus().ready);
  const routeState = (alias) => page.evaluate(alias => {
    const stage = window.Konva.stages[0], points = [];
    const wire = alias ? stage.find('.topology-wire').find(w => w.getAttr('bindingAlias') === alias) : stage.findOne('#tracked');
    const ctx = new Proxy({ moveTo: (...args) => points.push(['M', ...args]), bezierCurveTo: (...args) => points.push(['C', ...args]),
      lineTo: (...args) => points.push(['L', ...args]) }, { get: (obj, name) => obj[name] ?? (() => undefined) });
    wire.getHitFunc().call(wire, ctx, wire);
    return points;
  }, alias);
  const rows = (id, expected) => page.waitForFunction(([id, expected]) => window.Konva.stages[0].findOne(`#${id}`).findOne('Rect').height() === 110 + 26 * expected, [id, expected]);
  const state = id => page.evaluate(id => {
    const stage = window.Konva.stages[0], card = stage.findOne(`#${id}`);
    return { x: card.x(), y: card.y(), height: card.findOne('Rect').height(),
      visible: card.find('Circle').filter(socket => socket.getAttr('portId')).map(socket => socket.getAttr('portId')),
      grip: card.findOne('.topology-resize-grip').isVisible(), camera: [stage.x(), stage.y(), stage.scaleX()],
      storage: [JSON.stringify(localStorage), JSON.stringify(sessionStorage)] };
  }, id);
  async function mount(tool = 'pan', { blocked = false, tall = false } = {}) {
    await page.goto(`${origin}/topology-canvas.html?source=synthetic`);
    await page.evaluate(async ({ blocked, tall }) => {
      const { fixtureNodes, fixtureEdges } = await import('/src/experiments/konva-canvas/demo.ts');
      const { NODE_WIDTH } = await import('/src/experiments/konva-canvas/fixture.ts');
      const { CardFootprint, footprintHeight } = await import('/src/experiments/konva-canvas/card-footprint.ts');
      const make = (id, x, y, left, right, initial = 10) => {
        const ports = ['left', 'right'].flatMap((side, i) => Array.from({ length: i ? right : left }, (_, j) => ({
          id: `${side}-${j}`, label: `${side} ${j}`, side, direction: i ? 'out' : 'in', localKind: i ? 'remote-action' : 'local-action'
        })));
        const footprint = new CardFootprint({ left: Math.min(initial, left), right: Math.min(initial, right) }, { left: Math.min(6, left), right: Math.min(6, right) });
        footprint.append(ports);
        return { id, name: id, x, y, width: NODE_WIDTH, ports, footprint };
      };
      const lower = footprintHeight({ left: 14, right: 14 }) + 28;
      fixtureNodes.splice(0, Infinity, make('reference', 80, 35, tall ? 123 : 19, tall ? 135 : 24),
        make('peer', 540, 70, 1, 0), make('obstacle', blocked ? 80 : 540, 35 + lower, 0, 0),
        ...Array.from({ length: 6 }, (_, i) => make(`unused-${i}`, 1900, i * 250, 0, 0)));
      fixtureEdges.splice(0, Infinity, { id: 'tracked', from: { nodeId: 'reference', portId: `right-${tall ? 130 : 22}` }, to: { nodeId: 'peer', portId: 'left-0' } });
      document.querySelector('[data-topology-scrim]').hidden = true;
      window.resizeTest = await import('/src/experiments/konva-canvas/test-adapter.ts');
      if (!window.resizeTest.mountSynthetic()) throw Error('Unable to mount resize fixture');
    }, { blocked, tall });
    await ready();
    await page.locator(`[data-canvas-tool="${tool}"]`).click();
    await page.evaluate(() => {
      const stage = window.Konva.stages[0];
      stage.scale({ x: 1, y: 1 }); stage.position({ x: 20, y: 25 }); stage.draw();
    });
  }
  const client = (id, position) => page.evaluate(([id, position]) => {
    const stage = window.Konva.stages[0], card = stage.findOne(`#${id}`), body = card.findOne('Rect');
    const p = position === 'grip' ? { x: body.width() / 2, y: body.height() - 7 / stage.scaleX() } : position;
    const point = card.getAbsoluteTransform().point(p), rect = stage.getContent().getBoundingClientRect();
    return [point.x + rect.left, point.y + rect.top];
  }, [id, position]);
  const pressGrip = async () => {
    const point = await client('reference', 'grip');
    await page.mouse.move(point[0], point[1] - 30);
    await page.mouse.move(...point);
    assert.equal(await page.evaluate(() => window.Konva.stages[0].container().style.cursor), 'ns-resize');
    await page.mouse.down();
    return point;
  };
  async function openInspector() {
    const point = await client('reference', { x: 108, y: 30 });
    await page.mouse.click(...point);
    await panel.waitFor({ state: 'visible' });
    const menu = panel.getByRole('button', { name: 'Node menu' });
    if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
    const size = panel.getByRole('button', { name: 'Card size' });
    if (await size.getAttribute('aria-expanded') !== 'true') await size.click();
  }
  async function custom(value) {
    const input = panel.getByRole('spinbutton', { name: 'Custom physical port rows' });
    await input.fill(String(value));
    await input.press('Enter');
  }

  // Direct geometry remains attached to the resized card's current sockets.
  await mount('pan');
  const original = await state('reference');
  const [x, y] = await pressGrip();
  await page.mouse.move(x, y + 14 * 26);
  await rows('reference', 24);
  await page.mouse.wheel(0, -500);
  await page.keyboard.press('PageDown');
  assert.deepEqual((await state('reference')).camera, original.camera);
  assert.deepEqual((await state('reference')).storage, original.storage);
  await page.mouse.up();
  await ready();
  assert.equal(await panel.isVisible(), false);
  const grown = await state('reference');
  assert.equal(grown.visible.filter(id => id.startsWith('left')).length, 19);
  assert.equal(grown.visible.filter(id => id.startsWith('right')).length, 24);
  assert.deepEqual([grown.x, grown.y, grown.storage], [original.x, original.y, original.storage]);
  const [zx, zy] = await pressGrip();
  await page.mouse.move(zx, zy - 78);
  await rows('reference', 21);
  await page.mouse.move(zx, zy);
  await rows('reference', 24);
  await page.waitForTimeout(230);
  await page.mouse.up();
  await ready();
  await openInspector();
  assert.match(await panel.innerText(), /Requested 24 rows; fitted 24/);
  await custom(8);
  await rows('reference', 8);
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.mouse.click(...await client('reference', { x: 22, y: 110 + 8 * 26 - 12 }));
  await page.mouse.click(...await client('reference', { x: 196, y: 110 + 8 * 26 - 12 }));
  assert.deepEqual((await state('reference')).visible, ['left-8', 'left-9', 'left-10', 'left-11', 'left-12', 'left-13', 'left-14', 'left-15',
    'right-8', 'right-9', 'right-10', 'right-11', 'right-12', 'right-13', 'right-14', 'right-15']);
  const paged = (await state('reference')).visible;
  await page.mouse.dblclick(...await client('reference', 'grip'));
  await rows('reference', 24);
  await page.getByRole('button', { name: 'Undo last resize' }).click();
  await rows('reference', 8);
  assert.deepEqual((await state('reference')).visible.sort(), paged.sort());
  await page.mouse.dblclick(...await client('reference', 'grip'));
  await rows('reference', 24);
  await ready();
  await openInspector();
  assert.equal(await panel.getByRole('button', { name: 'Fit all ports' }).getAttribute('aria-pressed'), 'true');
  await custom(25);
  await rows('reference', 25);
  assert.equal((await state('reference')).visible.length, 43);
  await panel.getByRole('button', { name: 'Auto', exact: true }).click();
  assert.ok((await state('reference')).height <= 110 + 16 * 26);
  await page.evaluate(() => {
    const stage = window.Konva.stages[0];
    stage.scale({ x: 0.25, y: 0.25 }); stage.draw();
  });
  assert.equal((await state('reference')).grip, false);
  await custom(23);
  await rows('reference', 23);
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.evaluate(() => {
    window.resizeTest.resizeCardPorts('peer', { mode: 'custom', rows: 0 });
    window.resizeTest.resizeCardPorts('obstacle', { mode: 'custom', rows: 5 });
  });
  await rows('peer', 0);
  await rows('obstacle', 5);
  assert.deepEqual((await state('peer')).visible, ['left-0']);
  assert.deepEqual((await state('obstacle')).visible, []);

  await mount('select', { blocked: true });
  // A selected group still gives the grip exclusive ownership of one card.
  const cardPoint = await client('reference', { x: 100, y: 30 });
  await page.mouse.click(...cardPoint);
  await page.keyboard.down('Shift');
  await page.mouse.click(...await client('peer', { x: 100, y: 30 }));
  await page.keyboard.up('Shift');
  const peer = await state('peer'), obstacle = await state('obstacle');
  let [sx, sy] = await pressGrip();
  await page.mouse.move(sx, sy + 14 * 26);
  await rows('reference', 14);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await rows('reference', 10);
  const cdp = await page.context().newCDPSession(page);
  const [tx, ty] = await client('reference', 'grip');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: ty, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tx, y: ty + 52, id: 1 }] });
  await rows('reference', 12);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await rows('reference', 10);
  await ready();
  [sx, sy] = await pressGrip();
  await page.mouse.move(sx, sy + 14 * 26);
  // Release the actual capture from Chromium, rather than firing Konva events.
  await page.evaluate(() => {
    const host = window.Konva.stages[0].container();
    for (let id = 1; id <= 32; id++) if (host.hasPointerCapture(id)) host.releasePointerCapture(id);
  });
  await page.mouse.move(sx, sy + 14 * 26 + 1);
  await page.mouse.up();
  await rows('reference', 10);
  await ready();
  [sx, sy] = await pressGrip();
  await page.mouse.move(sx, sy + 14 * 26);
  await rows('reference', 14);
  await page.mouse.up();
  await ready();
  assert.deepEqual(await state('peer'), peer);
  assert.deepEqual(await state('obstacle'), obstacle);
  await openInspector();
  assert.match(await panel.innerText(), /Requested 24 rows; fitted 14/);
  await panel.getByRole('button', { name: 'Close' }).click();
  const [ox, oy] = await client('obstacle', { x: 90, y: 25 });
  await page.mouse.move(ox, oy); await page.mouse.down(); await page.mouse.move(ox + 330, oy, { steps: 4 }); await page.mouse.up();
  await rows('reference', 24);
  assert.equal((await state('reference')).y, original.y);
  const undoMove = page.getByRole('button', { name: 'Undo last move' });
  await undoMove.click();
  await rows('reference', 14);
  // Moving the constrained card (not its blocker) also frees its growth.
  const [mx, my] = cardPoint;
  await page.mouse.move(mx, my); await page.mouse.down(); await page.mouse.move(mx + 800, my, { steps: 4 }); await page.mouse.up();
  await rows('reference', 24);
  await undoMove.click();
  await ready();
  const restored = await state('reference');
  assert.deepEqual([restored.x, restored.y, restored.height], [original.x, original.y, 110 + 14 * 26]);
  await openInspector();
  assert.match(await panel.innerText(), /Requested 24 rows; fitted 14/);

  await mount('pan', { tall: true });
  await openInspector();
  await panel.getByRole('button', { name: 'Fit all ports' }).click();
  await rows('reference', 135);
  await ready();
  assert.match(await panel.innerText(), /Requested 135 rows; fitted 135/);
  const top = await state('reference');
  assert.ok(top.visible.length < 80 && top.visible.includes('right-0') && !top.visible.includes('right-130'));
  assert.doesNotMatch(await panel.innerText(), /right: \d+ hidden/i);
  for (let i = 0; i < 3; i++) {
    await custom(6);
    await rows('reference', 6);
    assert.equal((await state('reference')).visible.length, 12);
    await panel.getByRole('button', { name: 'Fit all ports' }).click();
    await rows('reference', 135);
    assert.deepEqual((await state('reference')).visible.sort(), [...top.visible].sort());
  }
  await panel.getByRole('button', { name: 'Close' }).click();
  const [px, py] = await client('reference', { x: 420, y: 700 });
  for (let i = 0; i < 3; i++) {
    await page.mouse.move(px, py); await page.mouse.down(); await page.mouse.move(px, py - 540, { steps: 6 }); await page.mouse.up();
  }
  const middle = await state('reference');
  // Full-height stage: one row per 26 world units, two overscan rows on
  // each end and two socket columns. Use the actual viewport at each zoom.
  const visibleLimit = snapshot => 2 * (Math.ceil(page.viewportSize().height / snapshot.camera[2] / 26) + 4);
  assert.ok(middle.visible.length <= visibleLimit(middle) && !middle.visible.includes('right-0'));
  assert.ok(middle.camera[1] < -1000 && middle.camera[1] + middle.y + middle.height > 1000);
  assert.equal(new Set(middle.visible).size, middle.visible.length);
  assert.equal(middle.height, top.height);
  await page.mouse.move(px, py / 2); await page.mouse.wheel(0, 100);
  await page.waitForFunction(scale => window.Konva.stages[0].scaleX() < scale, middle.camera[2]);
  const zoomed = await state('reference');
  assert.ok(zoomed.visible.length <= visibleLimit(zoomed));
  for (const mode of ['expand', 'custom']) {
    // Exercise both automatic and custom row policies against live updates.
    await page.goto(`${origin}/topology-canvas.html?source=local`);
    const { Reference: id, Peer: peerId } = await page.evaluate(async mode => {
      const { buildLocalGraph, prepareRemoteOwnerInspection } = await import('/src/experiments/konva-canvas/local-graph.ts');
      const { localCardId } = await import('/src/experiments/konva-canvas/local-projection.ts');
      const { ownerFromName } = await import('/src/experiments/konva-canvas/enrichment-transport.ts');
      const actions = length => Array.from({ length }, (_, i) => ({ alias: `Action ${i}`, node: 'Peer', endpoint: 'Receive' }));
      const graph = buildLocalGraph({ locals: [{ name: 'Reference', readState: 'read', actions: actions(24) }, { name: 'Peer', readState: 'read' },
        ...['Anchor', 'Far'].map(name => ({ name, readState: 'read', actions: [{ alias: 'Loop', node: name, endpoint: 'Loop' }] }))] });
      const ids = Object.fromEntries([...graph.nodes.values()].map(node => [node.name, localCardId(node.id)]));
      const { saveSessionLayout } = await import('/src/experiments/konva-canvas/session-layout.ts');
      const { NODE_WIDTH } = await import('/src/experiments/konva-canvas/fixture.ts');
      const anchor = mode === 'expand' ? { x: 0, y: 110 + 26 * 26 + 28 } : { x: -NODE_WIDTH - 150, y: 300 };
      saveSessionLayout(() => sessionStorage, [[ids.Reference, { x: 0, y: 0, pinned: true }], [ids.Peer, { x: 480, y: 0, pinned: true }],
        [ids.Anchor, { ...anchor, pinned: true }], [ids.Far, { x: 40000, y: 0, pinned: true }]]);
      window.resizeTest = await import('/src/experiments/konva-canvas/main.ts');
      const shell = { generation: 1, releaseReason: 'deadline', on: () => () => {}, update() {}, setControls() {},
        setArrangePreflight() {}, setArrangeCommit() {}, setArrangePolicy() {}, onArrangePolicy() {}, onArrangeApplied() {} };
      const live = await window.resizeTest.createLocalRenderer(shell);
      document.querySelector('[data-topology-scrim]').hidden = true;
      if (!live.renderer.mount(graph, () => {})) throw Error('Unable to mount local projection');
      window.receivePorts = (length, ownerName = 'Reference', additions = {}) => {
        const source = [...graph.nodes.values()].find(node => node.name === ownerName);
        const owner = ownerFromName(source.name, source.key);
        const bindings = { actions: { ...Object.fromEntries(actions(length).map(({ alias, node, endpoint }) => [alias, { node, action: endpoint }])), ...additions } };
        live.renderer.patch({ discoveries: [], results: [{ owner, lookupState: 'pending', source: 'local', issues: [], attempts: [],
          ...prepareRemoteOwnerInspection(owner, bindings) }], paused: false,
          counts: { total: 1, pending: 0, read: 1, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 },
          inventory: { state: 'pending', local: 'known', coverage: 'HTTP advertisements only', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 } });
      };
      return ids;
    }, mode);
    await ready();
    assert.match(await page.evaluate(([nodeId, mode]) => window.resizeTest.resizeCardPorts(nodeId, { mode, ...(mode === 'custom' ? { rows: 24 } : {}) }), [id, mode]), /fitted 24/);
    await rows(id, 24);
    await page.evaluate(() => window.receivePorts(25));
    await rows(id, mode === 'expand' ? 25 : 24);
    await ready();
    assert.equal((await state(id)).height, 110 + (mode === 'expand' ? 25 : 24) * 26);
    await page.evaluate(id => {
      const stage = window.Konva.stages[0], card = stage.findOne(`#${id}`);
      stage.scale({ x: .75, y: .75 }); stage.position({ x: 100 - card.x() * .75, y: 80 - card.y() * .75 }); stage.draw();
    }, id);
    if (mode === 'expand') {
      // Unlike synthetic fixtures, live-only replay checks target occupancy
      // before publishing. Fit all must keep following inventory after Undo.
      await page.evaluate(() => window.receivePorts(31));
      await rows(id, 26);
      await ready();
      const [x, y] = await client(id, { x: 90, y: 35 });
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 650, y, { steps: 4 }); await page.mouse.up();
      await rows(id, 31);
      await undoMove.click();
      await ready();
      const back = await state(id);
      assert.deepEqual([back.x, back.y, back.height], [0, 0, 110 + 26 * 26]);
    } else {
      await page.evaluate(peerId => window.resizeTest.resizeCardPorts(peerId, { mode: 'custom', rows: 0 }), peerId);
      await rows(peerId, 0);
      await ready();
      const [x, y] = await client(id, 'grip');
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y - 4 * 26 * .75);
      // Distant insertions must not keep restarting a stationary grip's solve.
      await page.evaluate(async () => {
        for (let i = 0; i < 4; i++) {
          window.receivePorts(0, 'Far', { [`Remote${i}`]: { node: 'Far', action: 'Loop' } });
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        if (window.Konva.stages[0].find('.topology-wire').filter(w => w.getAttr('bindingAlias').startsWith('Remote')).length !== 4) throw Error('Missing distant wires');
      });
      // Add a sibling wire to the same peer while the physical resize is active.
      await page.evaluate(() => window.receivePorts(0, 'Anchor', { Sibling: { node: 'Peer', action: 'Receive' } }));
      await page.waitForFunction(() => window.Konva.stages[0].find('.topology-wire').some(wire => wire.getAttr('bindingAlias') === 'Sibling'));
      const endY = async () => (await routeState('Action 0')).filter(step => step[0] === 'C').at(-1).at(-1);
      assert.equal(await endY(), 86);
      // A second incoming port changes Peer to overflow during the same resize.
      await page.evaluate(() => window.receivePorts(0, 'Anchor', { Added: { node: 'Peer', action: 'Second' } }));
      await page.evaluate(() => window.receivePorts(1, 'Peer'));
      await page.waitForFunction(() => window.Konva.stages[0].find('.topology-card').some(card =>
        card.find('Text').some(label => label.text() === 'Peer') && card.find('Text').some(label => label.text() === 'Action 0')));
      await rows(id, 20);
      await page.mouse.up();
      await rows(id, 20);
      await ready();
      assert.equal(await endY(), 98);
      await page.getByRole('button', { name: 'Undo last resize' }).click();
      await rows(id, 24);
      await ready();
      // Anchor's preferred insertion at (0,300) is inside the rollback window.
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y - 21 * 26 * .75);
      await rows(id, 3);
      const late = await page.evaluate(() => {
        window.receivePorts(0, 'Anchor', { Late: { node: 'Late', action: 'Receive' } });
        const card = window.Konva.stages[0].find('.topology-card').find(card => card.find('Text').some(label => label.text() === 'Late'));
        return { ...card.position(), height: card.findOne('Rect').height() };
      });
      await page.keyboard.press('Escape'); await page.mouse.up();
      await rows(id, 24);
      assert.ok(Math.abs(late.x) >= 218 + 28 || late.y >= 110 + 24 * 26 + 28 || late.y + late.height + 28 <= 0, JSON.stringify(late));

    }
  }

  // Direct-wire discovery during a physical resize uses the default geometry.
  const workersBeforeDirectCase = workerUrls.length;
  await page.goto(`${origin}/topology-canvas.html?source=local`);
  const { directReference, directPeer } = await page.evaluate(async () => {
    const { buildLocalGraph, prepareRemoteOwnerInspection } = await import('/src/experiments/konva-canvas/local-graph.ts');
    const { localCardId } = await import('/src/experiments/konva-canvas/local-projection.ts');
    const { ownerFromName } = await import('/src/experiments/konva-canvas/enrichment-transport.ts');
    const actions = length => Array.from({ length }, (_, i) => ({ alias: `Action ${i}`, node: 'Peer', endpoint: 'Receive' }));
    const graph = buildLocalGraph({ locals: [{ name: 'Reference', readState: 'read', actions: actions(24) },
      { name: 'Peer', readState: 'read' }] });
    const ids = Object.fromEntries([...graph.nodes.values()].map(node => [node.name, localCardId(node.id)]));
    const { saveSessionLayout } = await import('/src/experiments/konva-canvas/session-layout.ts');
    saveSessionLayout(() => sessionStorage, [[ids.Reference, { x: 0, y: 0, pinned: true }], [ids.Peer, { x: 480, y: 0, pinned: true }]]);
    window.resizeTest = await import('/src/experiments/konva-canvas/main.ts');
    const shell = { generation: 1, releaseReason: 'deadline', on: () => () => {}, update() {}, setControls() {},
      setArrangePreflight() {}, setArrangeCommit() {}, setArrangePolicy() {}, onArrangePolicy() {}, onArrangeApplied() {} };
    const live = await window.resizeTest.createLocalRenderer(shell);
    document.querySelector('[data-topology-scrim]').hidden = true;
    if (!live.renderer.mount(graph, () => {})) throw Error('Unable to mount direct-wire fixture');
    window.receivePorts = (length, ownerName = 'Reference', additions = {}) => {
      const source = [...graph.nodes.values()].find(node => node.name === ownerName);
      const owner = ownerFromName(source.name, source.key);
      const bindings = { actions: { ...Object.fromEntries(actions(length).map(({ alias, node, endpoint }) => [alias, { node, action: endpoint }])), ...additions } };
      live.renderer.patch({ discoveries: [], results: [{ owner, lookupState: 'pending', source: 'local', issues: [], attempts: [],
        ...prepareRemoteOwnerInspection(owner, bindings) }], paused: false,
        counts: { total: 1, pending: 0, read: 1, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 },
        inventory: { state: 'pending', local: 'known', coverage: 'HTTP advertisements only', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 } });
    };
    return { directReference: ids.Reference, directPeer: ids.Peer };
  });
  await ready();
  const directRouteStatus = await page.locator('.canvas-stage').getAttribute('data-route-status');
  assert.equal(JSON.parse(directRouteStatus).style, 'curved', 'default direct-wire style must be curved');
  await page.evaluate(id => window.resizeTest.resizeCardPorts(id, { mode: 'custom', rows: 24 }), directReference);
  await rows(directReference, 24);
  await page.evaluate(id => window.resizeTest.resizeCardPorts(id, { mode: 'custom', rows: 0 }), directPeer);
  await rows(directPeer, 0);
  await page.evaluate(id => {
    const stage = window.Konva.stages[0], card = stage.findOne(`#${id}`);
    stage.scale({ x: .75, y: .75 }); stage.position({ x: 100 - card.x() * .75, y: 80 - card.y() * .75 }); stage.draw();
  }, directReference);
  await ready();
  const beforeDirectResize = await state(directReference);
  const existingDirectHit = await routeState('Action 0');
  const [directX, directY] = await client(directReference, 'grip');
  await page.mouse.move(directX, directY); await page.mouse.down();
  await page.mouse.move(directX, directY - 3 * 26 * .75);
  await rows(directReference, 21);
  await page.evaluate(() => window.receivePorts(24, 'Reference', {
    Discovered: { node: 'Peer', action: 'Receive' }
  }));
  await page.waitForFunction(() => window.Konva.stages[0].find('.topology-wire')
    .some(wire => wire.getAttr('bindingAlias') === 'Discovered'));
  const discoveredDirectAtMount = await routeState('Discovered');
  await page.mouse.move(directX, directY - 5 * 26 * .75);
  assert.ok((await routeState('Discovered')).length > 1);
  await page.keyboard.press('Escape'); await page.mouse.up();
  await rows(directReference, 24);
  await ready();
  const afterDirectResize = await state(directReference);
  assert.deepEqual([afterDirectResize.x, afterDirectResize.y, afterDirectResize.height],
    [beforeDirectResize.x, beforeDirectResize.y, beforeDirectResize.height]);
  const restoredDiscoveredHit = await routeState('Discovered');
  assert.deepEqual(restoredDiscoveredHit, discoveredDirectAtMount,
    'direct wire should return to its original logical anchors after Escape');
  const endAnchor = hitPath => hitPath.filter(step => step[0] === 'C').at(-1).slice(-2);
  assert.deepEqual(endAnchor(restoredDiscoveredHit), endAnchor(existingDirectHit),
    'discovered direct wire should remain attached to the existing Peer port');
  assert.deepEqual(await routeState('Action 0'), existingDirectHit,
    'original direct wire hit path should remain unchanged');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(workerUrls.slice(workersBeforeDirectCase), [], 'default direct-wire mode must not start a worker');
  assert.deepEqual(page.workers(), [], 'default direct-wire mode must not retain a worker');
  assert.deepEqual(errors, []);
  process.stdout.write('Chromium resize: capture, double-click, paging, blocked recovery, inspector and viewport row pool passed.\n');
} finally {
  await browser?.close();
  await server.close();
}

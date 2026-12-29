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
const eventRows = { 'Self Link': { ...javaEvents['Self Link'], node: 'Peer', event: 'Show Ready', eventPoint: 'Show Ready' } };
const ownerRest = '/nodes/Owner/REST/';
const roundPaths = ['remote', 'remote/schema', 'remoteActions', 'remoteEvents'].map(path => ownerRest + path);
const statusPaths = ['remoteActions', 'remoteEvents'].map(path => ownerRest + path);
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

function gapAtZoom(page, scale) {
  return page.evaluate(async scale => {
    const stage = window.Konva.stages[0];
    const wire = stage.find('.topology-wire').find(shape => shape.getAttr('bindingKind') === 'action');
    // Use route geometry for candidate points, but choose a gap using the real
    // scene pixels, not the hit buffer (which is what the click must prove).
    let x = 0, y = 0;
    const samples = [];
    const segment = (ex, ey, curve) => {
      const length = Math.hypot(ex - x, ey - y);
      const steps = Math.max(8, Math.ceil(length * scale * 4));
      for (let i = 1; i <= steps; i++) samples.push(curve(i / steps));
      x = ex; y = ey;
    };
    wire.getHitFunc()({
      beginPath() {}, closePath() {}, strokeShape() {}, fillShape() {},
      moveTo(ex, ey) { x = ex; y = ey; },
      lineTo(ex, ey) { segment(ex, ey, t => ({ x: x + (ex - x) * t, y: y + (ey - y) * t })); },
      bezierCurveTo(ax, ay, bx, by, ex, ey) {
        const cubic = (t, p, a, b, q) => (1 - t) ** 3 * p + 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3 * q;
        segment(ex, ey, t => ({ x: cubic(t, x, ax, bx, ex), y: cubic(t, y, ay, by, ey) }));
      }
    }, wire);
    const center = samples[Math.floor(samples.length / 2)];
    stage.scale({ x: scale, y: scale });
    stage.position({ x: stage.width() * 0.45 - center.x * scale, y: stage.height() * 0.44 - center.y * scale });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const layer = stage.findOne('.wires');
    const canvas = layer.getNativeCanvasElement();
    const dpr = layer.getCanvas().getPixelRatio();
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const rect = canvas.getBoundingClientRect();
    const alpha = (px, py) => data[(Math.floor(py * dpr) * canvas.width + Math.floor(px * dpr)) * 4 + 3];
    const toScreen = wire.getAbsoluteTransform();
    const points = samples.map(point => toScreen.point(point));
    const mid = Math.floor(points.length / 2);
    for (let offset = 0; offset < mid / 2; offset++) {
      const i = mid + (offset % 2 === 0 ? offset : -offset);
      const point = points[i];
      const { x, y } = point;
      if (x < 1 || x >= rect.width - 1 || y < 1 || y >= rect.height - 1) continue;
      const target = document.elementFromPoint(rect.left + x, rect.top + y);
      if (!stage.getContent().contains(target)) continue;
      if ([-0.75, 0, 0.75].some(dx => [-0.75, 0, 0.75].some(dy => alpha(x + dx, y + dy) !== 0))) continue;
      const adjacentInk = step => {
        for (let j = i + step; points[j]; j += step) {
          const p = points[j];
          if (Math.hypot(p.x - x, p.y - y) > 6) break;
          if (alpha(p.x, p.y) > 0) return true;
        }
        return false;
      };
      if (adjacentInk(-1) && adjacentInk(1)) return {
        x: rect.left + x, y: rect.top + y, dpr, scale: stage.scaleX(), hit: stage.getIntersection(point)?.id(), id: wire.id()
      };
    }
    return null;
  }, scale);
}

async function drawAudit(page) {
  await page.evaluate(() => {
    const stage = window.Konva.stages[0];
    window.healthDraws = {};
    for (const name of ['wires', 'trace-ink', 'cards']) {
      const layer = stage.findOne(`.${name}`);
      const counts = window.healthDraws[name] = { drawScene: 0, drawHit: 0 };
      for (const method of ['drawScene', 'drawHit']) {
        const original = layer[method].bind(layer);
        layer[method] = (...args) => { counts[method]++; return original(...args); };
      }
    }
  });
  return () => page.evaluate(() => window.healthDraws);
}

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  cacheDir: '/tmp/kilo/konva-health-vite-cache',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const mapUrl = `${origin}/topology-canvas.html?source=local&previewMs=0&rememberedMap=off`;
  const remoteOrigin = 'http://health-remote.invalid';
  browser = await chromium.launch();
  const profiles = [
    { scheme: 'light', device: 'desktop', viewport: { width: 1920, height: 1080 } },
    { scheme: 'dark', device: 'desktop', viewport: { width: 1360, height: 840 } },
    { scheme: 'light', device: 'mobile', viewport: { width: 390, height: 760 } },
    { scheme: 'dark', device: 'mobile', viewport: { width: 390, height: 760 } },
    { scheme: 'light', device: 'desktop', viewport: { width: 1360, height: 840 }, dpr: 2, forcedColors: 'active' }
  ];
  const only = process.env.KONVA_HEALTH_PROFILE;
  const selected = only ? profiles.filter(({ scheme, device, forcedColors }) => `${device}-${forcedColors === 'active' ? 'forced' : scheme}` === only) : profiles;
  assert.ok(selected.length, `Unknown KONVA_HEALTH_PROFILE: ${only}`);
  for (const { scheme, device, viewport, dpr = 1, forcedColors } of selected) {
    const touch = device === 'mobile';
    const page = await browser.newPage({ viewport, deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch, colorScheme: scheme, forcedColors });
    const auditChurn = device === 'desktop' && scheme === 'light' && !forcedColors;
    if (auditChurn) await page.clock.install();
    page.setDefaultTimeout(7000);
    const requests = [], errors = [];
    const actionReport = (bindingState, seq) => ({ 'Self Link': {
      ...javaActions['Self Link'], node: 'Peer', action: 'On', bindingState,
      bindingStateSeqNum: seq === undefined ? undefined : javaActions['Self Link'].bindingStateSeqNum + seq,
      bindingStateTimestamp: bindingState === undefined ? undefined : javaActions['Self Link'].bindingStateTimestamp
    } });
    let actionRows = actionReport(undefined);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === remoteOrigin) {
        if (route.request().method() !== 'GET') { errors.push(`unexpected remote method ${route.request().method()} ${url.pathname}`); return route.abort(); }
        const remotePath = decodeURIComponent(url.pathname);
        requests.push({ method: 'GET', path: remotePath });
        if (remotePath === '/REST') return route.fulfill({ json: { nodes: { Peer: {} } } });
        if (/^\/nodes\/Peer\/REST\/(?:remote|remoteActions|remoteEvents)$/.test(remotePath)) return route.fulfill({ json: { actions: {}, events: {} } });
        if (remotePath === '/nodes/Peer/REST/remote/schema') return route.fulfill({ json: { type: 'object', properties: { actions: { type: 'object', properties: {} }, events: { type: 'object', properties: {} } } } });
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
      if (path === '/REST') return route.fulfill({ json: { nodes: { Owner: {}, Unreadable: {} } } });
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
      if (path === '/nodes/Unreadable/REST/remote') return route.fulfill({ json: null });
      if (/^\/nodes\/Peer\/REST\/remote$/.test(path)) return route.fulfill({ json: { actions: {}, events: {} } });
      errors.push(`unexpected REST path ${path}`);
      return route.abort();
    });
    try {
      await page.goto(mapUrl);
      const stage = page.locator('.canvas-stage');
      const waitForMap = async () => {
          await expect.poll(() => page.evaluate(() => window.Konva?.stages[0]?.find('.topology-wire').length ?? 0),
            { timeout: 15_000 }).toBe(2);
          await expect(stage).toHaveAttribute('data-route-ready', 'true');
      };
      await waitForMap();
      await expect(page.locator('[data-fixture-summary]')).toContainText(/inventory|nodes/i, { timeout: 15_000 });
      const keyDiscoveryToggle = page.locator('[data-discovery-toggle]');
      if (await keyDiscoveryToggle.getAttribute('aria-expanded') === 'true') await keyDiscoveryToggle.click();
      const mapKey = page.getByRole('button', { name: 'Map key' });
      const openKey = () => touch ? mapKey.tap() : mapKey.click();
      await expect(mapKey).toHaveAttribute('aria-expanded', 'false');
      await openKey();
      const mapKeyContent = page.locator('.canvas-map-key-content');
      await expect(mapKeyContent).toBeVisible();
      const keyPanel = page.locator('.canvas-map-key-panel');
      const panelMetrics = () => keyPanel.evaluate(el => ({ ...el.getBoundingClientRect().toJSON(), scroll: el.scrollHeight - el.clientHeight, horizontal: el.scrollWidth - el.clientWidth }));
      const panelBounds = await panelMetrics();
      const triggerBounds = await mapKey.boundingBox();
      assert.ok(panelBounds.width > 0 && panelBounds.height >= 180 && panelBounds.bottom <= triggerBounds.y, JSON.stringify(panelBounds));
      assert.equal(panelBounds.horizontal, 0);
      if (viewport.height === 1080) assert.equal(panelBounds.scroll, 0, 'all 17 rows should fit at 1080p');
      process.stdout.write(`${device} ${scheme}${forcedColors ? ' forced' : ''}: Map key ${panelBounds.width}×${panelBounds.height} at ${panelBounds.x},${panelBounds.y}, scroll range ${panelBounds.scroll}px\n`);
      await expect(mapKeyContent).toContainText('Historical');
      await expect(mapKeyContent).toContainText('Unconfirmed');
      await expect(mapKeyContent.locator('[data-state="unknown"]')).toHaveAttribute('data-hint', /Host location is unknown/);
      await expect(mapKeyContent.locator('[data-state="selection"]')).toHaveAttribute('data-hint', /Selection adds an inner ring/);
      await expect(mapKeyContent.locator('[data-state="historical"]')).toHaveAttribute('data-hint', /Subdued dashed action blue\/event teal/);
      await expect(mapKeyContent.locator('[data-state="unconfirmed transitional"]')).toHaveAttribute('data-hint', /wiring is not yet confirmed/);
      await expect(mapKeyContent.locator('[data-state="remote-socket"] .canvas-map-key-sockets > span')).toHaveCount(2);
      const assertKeyPalette = async () => {
        const parity = await mapKeyContent.evaluate(content => {
          const style = selector => getComputedStyle(content.querySelector(selector));
          const stage = window.Konva.stages[0];
          const wires = stage.find('.topology-wire');
          const cardFill = name => stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name))?.findOne('Rect').fill();
          const probe = document.createElement('span');
          probe.style.forcedColorAdjust = 'none';
          content.append(probe);
          const resolved = value => { probe.style.color = value; return getComputedStyle(probe).color; };
          const readLine = line => [line.borderTopColor, line.borderTopStyle, line.opacity];
          const theme = getComputedStyle(stage.container());
          try {
            return {
              lines: ['action', 'event'].map(kind => ({
                sample: readLine(style(`[data-state="historical"] .canvas-map-key-line-${kind}`)),
                kindSample: style(`[data-state="${kind}"] .canvas-map-key-line`).borderTopColor,
                canvas: resolved(wires.find(wire => wire.getAttr('bindingKind') === kind).stroke())
              })),
              ring: style('[data-state="selection"] .canvas-map-key-inner-ring').borderTopColor,
              activeEdge: resolved('var(--topology-active-edge-paint, rgb(var(--nodel-accent)))'),
              traceInk: resolved('var(--nodel-topology-selection)'),
              fills: ['read', 'not-inspected'].map(key => style(`[data-state~="${key}"] .canvas-map-key-sample`).backgroundColor),
              sockets: ['local-action', 'local-event', 'remote-action', 'remote-event'].map(localKind => {
                const state = localKind.startsWith('local-') ? 'local' : 'remote';
                const kind = localKind.endsWith('action') ? 'action' : 'event';
                const sample = style(`[data-state~="${state}-socket"] .canvas-map-key-socket-${state}-${kind}`);
                const socket = stage.find('Circle').find(shape => shape.getAttr('localKind') === localKind);
                return { sampleFill: sample.backgroundColor, sampleStroke: sample.borderColor,
                  canvasFill: resolved(socket.fill()), canvasStroke: resolved(socket.stroke()) };
              }),
              canvasFills: ['Owner', 'Unreadable'].map(name => resolved(cardFill(name))),
              forced: theme.getPropertyValue('--topology-card-paint').trim() !== ''
            };
          } finally { probe.remove(); }
        });
        for (const { sample, kindSample, canvas } of parity.lines) {
          assert.deepEqual(sample, [canvas, 'dashed', '0.56'], 'historical swatch preserves the canvas kind ink with subdued opacity');
          assert.equal(kindSample, canvas, 'direction swatch uses the same kind ink');
        }
        assert.notEqual(parity.lines[0].canvas, parity.lines[1].canvas, 'action and event inks remain distinct');
        assert.equal(parity.ring, parity.activeEdge, 'selection swatch uses the card inner-ring ink');
        if (!parity.forced) assert.notEqual(parity.ring, parity.traceInk, 'card ring is not wire trace ink');
        assert.deepEqual(parity.fills, parity.canvasFills, 'normal and muted legend fills match the canvas');
        assert.notEqual(parity.fills[0], parity.fills[1], 'normal and muted stay distinguishable in every palette');
        for (const socket of parity.sockets) {
          assert.equal(socket.sampleFill, socket.canvasFill, 'socket swatch fill matches its endpoint socket');
          assert.equal(socket.sampleStroke, socket.canvasStroke, 'socket swatch outline matches its endpoint socket');
        }
      };
      await expect(assertKeyPalette).toPass({ timeout: 7_000 });
      await page.screenshot({ path: `/tmp/kilo/konva-map-key-open-${device}-${forcedColors ?? scheme}.png`, fullPage: true });
      if (auditChurn) {
        const actionSwatch = page.locator('[data-state="action"] .canvas-map-key-line');
        const lightInk = await actionSwatch.evaluate(line => getComputedStyle(line).borderTopColor);
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(actionSwatch).not.toHaveCSS('border-top-color', lightInk);
        await expect(assertKeyPalette).toPass({ timeout: 7_000 });
        await page.emulateMedia({ colorScheme: 'light' });
        await expect(actionSwatch).toHaveCSS('border-top-color', lightInk);
      }
      const countSample = mapKeyContent.locator('.canvas-map-key-count');
      await expect(countSample).toHaveText('3');
      await expect(countSample).toHaveCSS('border-radius', '50%');
      await expect(countSample).toHaveCSS('border-style', 'none');
      const legendCountInk = await countSample.evaluate(sample => {
        const { width, height } = sample.getBoundingClientRect();
        const style = getComputedStyle(sample);
        const ink = document.createElement('canvas').getContext('2d');
        ink.fillStyle = style.backgroundColor;
        const disk = ink.fillStyle;
        ink.fillStyle = style.color;
        return { width, height, disk, numeral: ink.fillStyle };
      });
      assert.ok(legendCountInk.width > 0 && Math.abs(legendCountInk.width - legendCountInk.height) < 1, `fault count swatch is circular (${legendCountInk.width}×${legendCountInk.height})`);
      await mapKey.press('Tab');
      const keyRows = mapKeyContent.locator('.canvas-map-key-item');
      await expect(keyRows).toHaveCount(17);
      await expect(keyRows.nth(0)).toBeFocused();
      const keyHint = page.locator('.canvas-bottom-left-stack [role="tooltip"]');
      await page.keyboard.press('ArrowDown');
      await expect(keyRows.nth(1)).toBeFocused();
      await expect(keyHint).toContainText('wiring is not yet confirmed');
      await page.keyboard.press('Escape');
      await expect(mapKeyContent).toBeVisible();
      await expect(keyHint).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(mapKeyContent).toBeHidden();
      await expect(mapKey).toBeFocused();

      const discovery = page.locator('[data-discovery-panel]');
      if (touch) {
        if (scheme === 'light') await page.setViewportSize({ width: 320, height: 640 });
        await openKey();
        await keyDiscoveryToggle.tap();
        await expect(discovery).toBeVisible();
        await expect(mapKey).toBeHidden();
        await expect(keyPanel).toBeHidden();
        await keyDiscoveryToggle.tap();
        await expect(mapKey).toBeVisible();
        await expect(keyPanel).toBeHidden();
        await openKey();
        if (scheme === 'light') await page.screenshot({ path: '/tmp/kilo/konva-map-key-open-mobile-320.png', fullPage: true });
        await keyRows.first().tap();
        await expect(keyHint).toContainText(/reported this exact assignment as wired/i);
        const camera = () => page.evaluate(() => {
          const stage = window.Konva.stages[0];
          return { position: stage.position(), scale: stage.scale(), width: window.innerWidth };
        });
        const beforeSwipe = await camera();
        const beforeRequests = requests.length;
        const box = await keyPanel.boundingBox();
        const session = await page.context().newCDPSession(page);
        const finger = (type, y) => session.send('Input.dispatchTouchEvent', { type,
          touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(box.x + box.width / 2), y: Math.round(y) }] });
        await finger('touchStart', box.y + box.height - 36);
        for (let index = 1; index <= 8; ++index) await finger('touchMove', box.y + box.height - 36 - index * 16);
        // End a drag at rest. A fling would consume the next tap to stop inertia.
        await finger('touchMove', box.y + box.height - 36 - 8 * 16);
        await frames(page);
        await frames(page);
        await frames(page);
        await finger('touchEnd');
        await session.detach();
        await expect.poll(() => keyPanel.evaluate(el => el.scrollTop)).toBeGreaterThan(30);
        assert.deepEqual(await camera(), beforeSwipe, 'swiping the key scrolls only the palette, not the Konva camera');
        assert.equal(requests.length, beforeRequests, 'key interaction does not fetch REST');
        if (scheme === 'light') {
          assert.equal(beforeSwipe.width, 320, 'native mobile layout uses narrow CSS viewport');
        }
        await mapKey.press('Escape');
        await expect(keyPanel).toBeHidden();
        if (scheme === 'light') await page.setViewportSize(viewport);
      } else if (auditChurn) {
        // Discovery is top-left and can overlap the key at shorter heights.
        await page.setViewportSize({ ...viewport, height: 1440 });
        await keyDiscoveryToggle.click();
        await expect(discovery).toBeVisible();
        await openKey();
        await expect(keyPanel).toBeVisible();
        await expect(discovery).toBeVisible();
        await keyRows.first().click();
        await expect(discovery).toBeVisible();
        await expect(keyPanel).toBeVisible();
        await keyDiscoveryToggle.click();
        await openKey();

        const trigger = page.locator('.canvas-map-key-trigger');
        const discoveryHeight = height => discovery.evaluate((el, height) => { el.style.height = height; }, height);
        const rect = locator => locator.evaluate(el => el.getBoundingClientRect().toJSON());
        await page.setViewportSize({ width: 1280, height: 600 });
        await discoveryHeight('520px');
        await keyDiscoveryToggle.click();
        assert.ok((await rect(discovery)).bottom > (await rect(trigger)).top, 'tall Discovery crosses the closed trigger');
        await expect(trigger).toBeHidden();
        await trigger.evaluate(el => { el.focus(); el.click(); });
        await expect(trigger).not.toBeFocused();
        await expect(keyPanel).toBeHidden();
        await keyDiscoveryToggle.click();
        await expect(trigger).toBeVisible();
        await expect(keyPanel).toBeHidden();

        await page.setViewportSize({ width: 1280, height: 800 });
        await discoveryHeight('120px');
        await keyDiscoveryToggle.click();
        await openKey();
        await mapKey.press('Tab');
        await expect(keyRows.first()).toBeFocused();
        await discoveryHeight('450px'); // No toggle, window resize, or width change.
        await expect(keyPanel).toBeHidden();
        await expect(mapKey).toBeVisible();
        await expect(mapKey).toBeFocused();
        await discoveryHeight('120px');
        await frames(page);
        await expect(keyPanel).toBeHidden();
        await keyDiscoveryToggle.click();
        await discoveryHeight('');
        await page.setViewportSize(viewport);
      }

      const sceneGeometry = () => page.evaluate(() => {
        const stage = window.Konva.stages[0];
        const card = name => stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        const owner = card('Owner'), peer = card('Peer');
        const wires = stage.find('.topology-wire').map(shape => shape.getClientRect({ relativeTo: stage }))
          .sort((a, b) => a.x - b.x || a.y - b.y || a.width - b.width || a.height - b.height);
        const hostKinds = [owner, peer].map(group => group.find('.host-location-local, .host-location-remote, .host-location-unknown').map(shape => shape.name()));
        return { owner: [owner.x(), owner.y(), owner.width(), owner.height()], peer: [peer.x(), peer.y(), peer.width(), peer.height()], wires, hostKinds };
      });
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

      const discoveryToggle = page.locator('[data-discovery-toggle]');
      await discoveryToggle.click();
      await discovery.getByRole('switch', { name: 'Background checks' }).uncheck();
      await discoveryToggle.click();
      await clickCard('Owner');
      const chooser = page.locator('#topology-binding-chooser');
      await expect(chooser).toBeVisible();
      await expect(chooser).not.toContainText('Dormant Link');
      assert.ok(!requests.some(({ path }) => /\/nodes\/Missing\//.test(path)), 'inactive saved aliases do not trigger node lookups');
      await chooser.getByRole('button', { name: 'Node menu' }).click();
      const refreshBindings = chooser.getByRole('button', { name: 'Refresh bindings', exact: true });
      await expect(refreshBindings).toBeVisible();

      const refreshRound = async (button, rows) => {
        actionRows = rows;
        const at = requests.length;
        // A manual intent is configuration -> action -> event. Clicking again
        // after action ink changes, but before the event settles, coalesces into
        // that same intent and does NOT enqueue another read of the action.
        const settled = page.waitForEvent('requestfinished', {
          predicate: req => req.method() === 'GET' && req.url() === `${origin}${roundPaths.at(-1)}`,
          timeout: 15_000
        });
        await button.click();
        await settled;
        await frames(page);
        assert.deepEqual(requests.slice(at), roundPaths.map(path => ({ path, method: 'GET' })),
          'manual check reads only the exact owner’s configuration and two status kinds without a topology scan');
      };

      // Settle the Wired event first, so only the action changes in subsequent
      // whole-layer pixel comparisons. Background is paused, not disabled.
      await refreshRound(refreshBindings, actionReport(undefined));
      const baseline = await sceneGeometry();
      const unconfirmedWirePixels = await pixels('wires');
      const healthyCardPixels = await pixels('cards');
      await refreshRound(refreshBindings, actionReport('Wired', 1));
      const wiredWirePixels = await pixels('wires');
      assert.notEqual(wiredWirePixels, unconfirmedWirePixels, 'Wired repaints actual visible wire pixels from unconfirmed dots to solid');
      assert.deepEqual(await sceneGeometry(), baseline, 'unconfirmed-to-Wired paint preserves card and wire geometry');

      await refreshRound(refreshBindings, actionReport('Empty', 2));
      assert.equal(await pixels('wires'), unconfirmedWirePixels, 'a transitional Empty report paints the same dots as unknown');
      assert.equal(await pixels('cards'), healthyCardPixels, 'the transitional report is not a fault');
      await refreshRound(refreshBindings, actionReport('ResolutionFailure', 3));
      await discoveryToggle.click();
      await expect(discovery).toBeVisible();
      await expect(discovery.getByRole('button', { name: 'Faults 1' })).toBeVisible();
      await expect(discoveryToggle).toHaveAccessibleName(/1 faulty binding/);
      const faultWirePixels = await pixels('wires');
      const faultCardPixels = await pixels('cards');
      assert.notEqual(faultWirePixels, wiredWirePixels, 'ResolutionFailure repaints actual custom wire pixels');
      assert.notEqual(faultCardPixels, healthyCardPixels, 'confirmed fault paints actual owner marker pixels');
      const canvasCountInk = await page.evaluate(() => {
        const stage = window.Konva.stages[0];
        const owner = stage.find('.topology-card').find(card => card.find('Text').some(text => text.text() === 'Owner'));
        const header = owner.getChildren().find(shape => shape.getClassName() === 'Rect' && !shape.listening());
        // Read the actual owner-marker paint operations on a scratch context, without changing the live layer.
        const ink = document.createElement('canvas').getContext('2d');
        let circle = false, disk, numeral;
        ink.beginPath = () => { circle = false; };
        ink.arc = (_x, _y, _radius, start, end) => { circle = start === 0 && end === 2 * Math.PI; };
        ink.fill = () => { if (circle) disk = ink.fillStyle; };
        ink.fillText = text => { if (/^[1-9]$/.test(String(text))) numeral = ink.fillStyle; };
        header.getSceneFunc()({ _context: ink }, header);
        return [disk, numeral];
      });
      if (canvasCountInk[0] !== undefined || canvasCountInk[1] !== undefined) {
        assert.deepEqual([legendCountInk.disk, legendCountInk.numeral], canvasCountInk, 'fault count disk and numeral match the canvas owner marker inks when the zoom permits it');
      }
      assert.deepEqual(await sceneGeometry(), baseline, 'health paint preserves card and wire geometry');
      if (device === 'desktop') await page.screenshot({ path: `/tmp/kilo/konva-step3-sol-${forcedColors ?? scheme}.png`, fullPage: true });

      // Inspect through the actual diagnostic row. The exact alias/kind must open
      // the existing binding chooser on the exact Self Link action, not merely select the owner card.
      await discovery.locator('[data-issue-faults]:not([hidden]) summary').click();
      const inspect = discovery.locator('[data-inspect-owner][data-inspect-alias="Self Link"][data-inspect-kind="action"]');
      await expect(inspect).toBeVisible();
      await inspect.click();
      await expect(page.locator('#topology-binding-chooser')).toBeVisible();
      await expect(page.locator('#topology-binding-chooser')).toContainText(/Self Link/);
      await expect(page.locator('#topology-binding-chooser')).toContainText(/Peer/);
      await expect(page.locator('.canvas-binding-wiring-status')).toContainText('Last reported runtime state: ResolutionFailure.');
      await expect(page.locator('.canvas-binding-wiring-status')).toContainText('Binding fault:');
      assert.deepEqual(await sceneGeometry(), baseline, 'exact inspection does not change card or wire geometry');

      // Recheck the exact selected binding with the Java fixture's current Wired
      // state; this is owner-targeted and must not issue a full topology scan.
      const recheck = chooser.getByRole('button', { name: 'Recheck binding', exact: true });
      const wiring = chooser.locator('.canvas-binding-wiring-status');
      await expect(recheck).toBeVisible();
      const faultTrace = await pixels('trace-ink');
      await refreshRound(recheck, actionReport('Wired', 4));
      await expect(wiring).toContainText('Wired');
      await expect.poll(() => pixels('wires')).toBe(wiredWirePixels);
      const wiredTrace = await pixels('trace-ink');
      assert.notEqual(wiredTrace, faultTrace, 'a selected trace repaints on fault recovery');
      await expect.poll(() => pixels('cards')).not.toBe(faultCardPixels);
      assert.deepEqual(await sceneGeometry(), baseline, 'recovery preserves original geometry');

      const drawing = auditChurn ? await drawAudit(page) : undefined;
      if (drawing) {
        const originalDraws = await drawing();
        const trace = await pixels('trace-ink');
        const route = await stage.getAttribute('data-route-status');
        const count = requests.length;
        await page.clock.fastForward(65_000); // Health is due at 60s but not expired until >=180s.
        await frames(page);
        assert.equal(requests.length, count, 'paused checks do not poll overdue owners');
        await expect(wiring).toContainText('Wired');
        assert.equal(await pixels('wires'), wiredWirePixels, 'pause retains valid Wired ink');
        await refreshRound(recheck, actionReport('Wired', 4));
        assert.deepEqual(await drawing(), originalDraws, 'equivalent reports do not draw wire, trace, card or hit layers');
        assert.equal(await pixels('trace-ink'), trace);
        assert.equal(await stage.getAttribute('data-route-status'), route, 'equivalent reports do not invalidate routing');
        process.stdout.write('paused 65s: evidence retained, no automatic REST; equivalent manual refresh: zero scene/hit redraws\n');
      }

      // A removed/unusable accepted sample is not a fault and must return to
      // the unconfirmed dotted presentation without changing the assignment.
      await refreshRound(recheck, actionReport(undefined));
      await expect(wiring).toContainText(/unknown or not yet checked/i);
      await expect.poll(() => pixels('wires')).toBe(unconfirmedWirePixels);
      assert.notEqual(await pixels('trace-ink'), wiredTrace, 'a selected trace repaints on sample invalidation');
      assert.deepEqual(await sceneGeometry(), baseline, 'Wired-to-unconfirmed paint preserves assignment geometry');

      if (drawing) {
        const dottedTrace = await pixels('trace-ink');
        const expectedDraws = [], actualDraws = [];
        // Keep the exact binding selected: the status text must change in both
        // directions, but the ordinary and selected dotted paint must not.
        for (const { transition, rows, status } of [
          { transition: 'absent → Empty', rows: actionReport('Empty', 5), status: /Last reported runtime state: Empty/ },
          { transition: 'Empty → absent', rows: {}, status: /unknown or not yet checked/i }
        ]) {
          expectedDraws.push({ transition, draws: await drawing() });
          await refreshRound(recheck, rows);
          await expect(wiring).toContainText(status);
          assert.equal(await pixels('wires'), unconfirmedWirePixels, `${transition} preserves ordinary dotted pixels`);
          assert.equal(await pixels('trace-ink'), dottedTrace, `${transition} preserves selected dotted pixels`);
          actualDraws.push({ transition, draws: await drawing() });
        }
        assert.deepEqual(actualDraws, expectedDraws, 'absent and transitional samples do not redraw scene or hit layers in either direction');
        process.stdout.write('absent ↔ Empty: status changed in both directions, dotted pixels unchanged, zero scene/hit redraws\n');
      }

      if (device === 'desktop' && scheme === 'light') {
        const view = page.getByRole('button', { name: 'View', exact: true });
        const wireMode = async mode => {
          await view.click();
          await page.locator(`[data-wire-visibility-choice][value="${mode}"]`).check();
          await view.press('Escape');
          await frames(page);
        };
        const clickGap = async scale => {
          await page.keyboard.press('Escape');
          const gap = await gapAtZoom(page, scale);
          assert.ok(gap, `visible action dots with a transparent gap at zoom ${scale}`);
          assert.equal(gap.scale, scale);
          assert.equal(gap.dpr, dpr);
          assert.equal(gap.hit, gap.id, 'continuous Konva hit buffer at the transparent scene pixel');
          const beforeTrace = await pixels('trace-ink');
          await page.mouse.click(gap.x, gap.y);
          await expect(chooser).toBeVisible();
          await expect(chooser).toContainText('Self Link');
          await expect(wiring).toContainText(/unknown or not yet checked/i);
          await expect.poll(() => pixels('trace-ink')).not.toBe(beforeTrace);
          return gap;
        };
        await clickGap(0.3);
        const gap = await clickGap(1);
        await wireMode('selected');
        const listening = () => page.evaluate(() => window.Konva.stages[0].find('.topology-wire').filter(shape => shape.isListening()).length);
        assert.ok(await listening() > 0, 'selected-only retains incident listening wires');
        // The first Escape dismisses the inspector. With canvas focus, Escape
        // then clears the active card/trace rather than acting on View.
        await stage.press('Escape');
        await expect(chooser).toBeHidden();
        await stage.press('Escape');
        assert.equal(await listening(), 0, 'selected-only clears hit ownership when selection is dismissed');
        for (let step = 0; step < 3 && await listening() === 0; ++step) await stage.press('ArrowDown');
        const incident = await listening();
        assert.ok(incident > 0, 'keyboard-active card without inspection owns incident wires');
        await page.keyboard.press('Tab');
        await expect(mapKey).toBeFocused();
        assert.equal(await listening(), incident, 'tab to Map key must not clear the keyboard-active card');
        await mapKey.press('Enter');
        await mapKey.press('Tab');
        await expect(keyRows.first()).toBeFocused();
        const selectedGap = await gapAtZoom(page, 1);
        assert.ok(selectedGap && selectedGap.hit === selectedGap.id, 'incident wire remains hit-testable with focus in the key');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await expect(keyPanel).toBeHidden();
        await wireMode('hidden');
        assert.equal(await listening(), 0, 'hidden wires do not listen');
        await page.mouse.click(gap.x, gap.y);
        await expect(chooser).toBeHidden();
        process.stdout.write(`DPR ${dpr}: physical gap clicks at overview/working zoom; selected-only and hidden hit filters passed\n`);
      }

      if (auditChurn) {
        actionRows = actionReport('Wired', 5);
        for (const option of ['health=off', 'refresh=off']) {
          // Restore default background and wire visibility in the new session.
          await page.evaluate(() => localStorage.clear());
          const at = requests.length;
          await page.goto(`${mapUrl}&${option}`);
          await waitForMap();
          await page.clock.fastForward(65_000);
          await frames(page);
          assert.ok(await gapAtZoom(page, 1), `${option} paints current assignments with dots even when fixture can report Wired`);
          const reads = requests.slice(at);
          assert.ok(reads.some(({ path }) => path === roundPaths[0]), `${option} still reads current assignments`);
          assert.ok(reads.some(({ path }) => path === roundPaths[1]), `${option} still reads the declared-alias schema before projecting assignments`);
          assert.ok(!reads.some(({ path }) => statusPaths.includes(path)), `${option} does not read runtime health`);
          await clickCard('Owner');
          const disabledChooser = page.locator('#topology-binding-chooser');
          await expect(disabledChooser).toBeVisible();
          await disabledChooser.locator('[data-binding-id]').first().click();
          await expect(disabledChooser.locator('.canvas-binding-wiring-status')).toContainText('Runtime wiring checks are disabled');
          await expect(disabledChooser.locator('.canvas-binding-wiring-status')).toContainText('Current runtime state is unconfirmed');
          process.stdout.write(`${option}: current configuration and schema, dotted ink, zero runtime-health REST\n`);
        }

        await page.goto(mapUrl.replace('rememberedMap=off', 'rememberedMap=on') + '&refresh=off');
        await waitForMap();
        const warnings = page.locator('.canvas-bottom-left-warnings');
        await expect(warnings.locator('.canvas-saved-map-controls')).toHaveCount(1);
        await expect(mapKey).toHaveAttribute('aria-expanded', 'false');
        const saveWarning = warnings.locator('[data-session-save-warning]');
        await page.setViewportSize({ width: 650, height: 400 });
        await openKey();
        await expect(keyPanel).toBeVisible();
        const shortKey = await panelMetrics();
        await saveWarning.evaluate(el => {
          el.textContent = 'Fixture: the device map could not be saved.';
          el.style.minHeight = '88px';
          el.hidden = false;
        });
        await expect(keyPanel).toBeVisible();
        const warningBounds = await saveWarning.boundingBox();
        const warnedKey = await panelMetrics();
        assert.ok(warnedKey.height >= 180 && warnedKey.height < shortKey.height, JSON.stringify({ shortKey, warnedKey, warningBounds }));
        assert.ok(warnedKey.bottom <= warningBounds.y && warningBounds.y + warningBounds.height <= (await mapKey.boundingBox()).y,
          'save warning sits between the palette and trigger without overlap');
        await page.setViewportSize({ width: 460, height: 400 });
        await saveWarning.evaluate(el => { el.style.minHeight = '150px'; });
        await expect(keyPanel).toBeHidden();
        await saveWarning.evaluate(el => { el.hidden = true; });
        await expect(mapKey).toHaveAttribute('aria-expanded', 'false');
        await openKey();
        await expect(keyPanel).toBeVisible();
        process.stdout.write(`remembered short viewport: key ${shortKey.height}→${warnedKey.height}px with save warning, collapses when cramped\n`);

        const beforeSynthetic = requests.length;
        await page.goto(`${origin}/topology-canvas.html?source=synthetic`);
        await expect(page.locator('.konvajs-content canvas').first()).toBeVisible();
        await page.getByRole('button', { name: 'More', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Map key' })).toHaveCount(0);
        await expect(page.locator('.canvas-map-key, .canvas-bottom-left-stack')).toHaveCount(0);
        assert.equal(requests.length, beforeSynthetic, 'synthetic mode does not discover real nodes');
      }

      assert.ok(requests.filter(({ path }) => /\/REST\/remote(?:Actions|Events)$/.test(path)).every(({ method }) => method === 'GET'),
        'binding health endpoints are read only');
      assert.deepEqual(errors, []);
      process.stdout.write(`${forcedColors ?? scheme} ${device} DPR ${dpr}: host markers, unconfirmed/Wired/transitional/fault pixels, exact inspection, recovery and invalidation passed\n`);
    } finally { await page.close(); }
  }
} finally { await browser?.close(); await server.close(); }

import { expect, test, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, open, readFile } from 'node:fs/promises';
import { extname, relative, resolve, sep, join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { build, createServer as createViteServer, type ViteDevServer } from 'vite';
import type * as Adapter from '../src/experiments/konva-canvas/remembered-map-adapter';
import type * as Model from '../src/experiments/konva-canvas/remembered-map-model';
import type * as Store from '../src/experiments/konva-canvas/remembered-map-store';

// Standard CI needs no machine-specific paths. The candidate is always built
// into a unique temporary directory. Set KONVA_PROBE_BASELINE_BUNDLE only when
// comparing against a preserved production bundle, e.g.
// KONVA_PROBE_BASELINE_BUNDLE=/path/to/frozen/bundle npx playwright test --config test/playwright.konva-bounded-gesture.config.ts
const BASELINE_ROOT = process.env.KONVA_PROBE_BASELINE_BUNDLE ? resolve(process.env.KONVA_PROBE_BASELINE_BUNDLE) : undefined;
// Set to 1 for a frozen bundle from before the v2 IndexedDB namespace switch.
const BASELINE_IDB_VERSION = process.env.KONVA_PROBE_BASELINE_IDB_VERSION ?? '2';
if (!['1', '2'].includes(BASELINE_IDB_VERSION)) throw new Error('KONVA_PROBE_BASELINE_IDB_VERSION must be 1 or 2');
const RUNS = 5;
const WIDTH = 1366;
const HEIGHT = 768;
const CARD_COUNT = 450;
const WIRE_COUNT = 700;
const IDLE_WINDOW_MS = 700;
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2'
};

type Root = { key: string; prefix: string; idbVersion: 1 | 2 };
type Camera = { x: number; y: number; scaleX: number; scaleY: number };
type ProbeState = {
  active: string;
  capture: string;
  frames: Record<string, number[]>;
  draws: { scene: number; hit: number; idleScene: number; idleHit: number };
  dropAt: number | null;
  dropToFinalWireDrawMs: number | null;
  transactions: Array<{ mode: string; started: number; status: string; completedAt?: number }>;
  journalWrites: number;
  networkStarts: Array<{ url: string; at: number }>;
};

let server: Server;
let vite: ViteDevServer;
let origin: string;
let tempRoot: string;
let candidateRoot: string;
const roots = new Map<string, string>();

async function startServer() {
  server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/src/')) {
      vite.middlewares(request, response, (error: Error | null | undefined) => { if (error) response.writeHead(500).end('Vite source transform failed'); });
      return;
    }
    const prefix = /^\/(candidate|baseline)(?=\/|$)/u.exec(pathname)?.[1];
    const root = prefix ? roots.get(prefix) : undefined;
    if (!root) { response.writeHead(404).end(); return; }
    const assetPath = pathname.slice(prefix!.length + 1) || '/topology-canvas.html';
    const file = resolve(root, `.${assetPath}`);
    const pathFromRoot = relative(root, file);
    if (pathFromRoot === '..' || pathFromRoot.startsWith(`..${sep}`)) { response.writeHead(403).end(); return; }
    void readFile(file).then(content => {
      response.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(content);
    }).catch(() => response.writeHead(404).end());
  });
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected isolated loopback HTTP server');
  origin = `http://127.0.0.1:${address.port}`;
}

test.beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'konva-bounded-probe-'));
  candidateRoot = join(tempRoot, 'candidate-dist');
  await build({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', build: { outDir: candidateRoot, emptyOutDir: true } });
  roots.set('candidate', candidateRoot);
  if (BASELINE_ROOT) roots.set('baseline', BASELINE_ROOT);
  vite = await createViteServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', cacheDir: join(tempRoot, 'vite-cache'),
    server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true, include: ['konva'] } });
  await startServer();
});

test.afterAll(async () => {
  if (server) await new Promise<void>(resolveClose => server.close(() => resolveClose()));
  if (vite) await vite.close();
});

function pageUrl(root: Root, query: string) {
  return `${origin}/${root.prefix}/topology-canvas.html${query ? `?${query}` : ''}`;
}

async function installStore(page: Page) {
  await page.evaluate(async (base) => {
    const adapter = await import(`${base}remembered-map-adapter.ts`) as typeof Adapter;
    const model = await import(`${base}remembered-map-model.ts`) as typeof Model;
    const { RememberedMapStore } = await import(`${base}remembered-map-store.ts`) as typeof Store;
    const windowWithStore = window as unknown as Window & { boundedProbeStore?: (path: string) => Store.RememberedMapStore };
    windowWithStore.boundedProbeStore = path => {
      const scope = model.rememberedMapScope(path);
      return new RememberedMapStore(scope, adapter.createIndexedDbRememberedAdapter());
    };
  }, `${origin}/src/experiments/konva-canvas/`);
}

async function seedRemembered(page: Page, path: string, idbVersion: Root['idbVersion']) {
  return page.evaluate(async ({ path, cardCount, wireCount, idbVersion }) => {
    const cards: Model.RememberedCard[] = Array.from({ length: cardCount }, (_, index) => ({
      key: `simple:node${index}`, name: `Node${index}`, lastSeenAt: 1_700_000_000_000
    }));
    const assignments: Model.RememberedAssignment[] = [];
    // Make the first five cards a genuinely dense movement cohort (20 internal
    // directed bindings), then fill the same 700-wire footprint with a ring.
    for (let owner = 0; owner < 5; owner++) for (let target = 0; target < 5; target++) if (owner !== target) {
      const index = assignments.length;
      assignments.push({ ownerKey: cards[owner]!.key, kind: index % 2 ? 'action' : 'event', alias: `Alias${index}`,
        targetKey: cards[target]!.key, endpoint: `Port${index}` });
    }
    while (assignments.length < wireCount) {
      const index = assignments.length;
      const owner = index % cardCount;
      assignments.push({ ownerKey: cards[owner]!.key, kind: index % 2 ? 'action' : 'event', alias: `Alias${index}`,
        targetKey: cards[(owner + 1) % cardCount]!.key, endpoint: `Port${index}` });
    }
    const positions = new Map(cards.map((card, index) => [card.key, index < 5
      ? { x: 100 + index * 250, y: 220, pinned: false }
      : index < 8 ? { x: 100 + (index - 5) * 250, y: 1400, pinned: false }
        : { x: 5000 + (index - 8) * 365, y: 5000 + index * 230, pinned: false }]));
    const assignmentRows = new Map(assignments.map(row => [JSON.stringify(['binding', row.ownerKey, row.kind, `simple:${row.alias.toLowerCase()}`]), row]));
    const camera = { cx: 700, cy: 430, scale: 0.8 };
    if (idbVersion === 1) {
      // The frozen reader requires the original name, DB version and metadata
      // version. Write the identical fixture using its canonical row envelope.
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('nodel.topology-canvas.remembered', 1);
        request.onupgradeneeded = () => { request.result.createObjectStore('rows'); };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('Frozen fixture database blocked'));
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('rows', 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          const rows = tx.objectStore('rows'), scope = JSON.stringify([path, 'real']);
          if (db.version !== 1) { tx.abort(); return; }
          for (const card of cards) rows.put(JSON.stringify(card), [scope, 'cards', card.key]);
          for (const [key, assignment] of assignmentRows) rows.put(JSON.stringify(assignment), [scope, 'assignments', key]);
          for (const [key, position] of positions) rows.put(JSON.stringify(position), [scope, 'layout', key]);
          rows.put(JSON.stringify(camera), [scope, 'layout', '']);
          rows.put(JSON.stringify({ version: 1, revision: 1, hasLayout: true }), [scope, 'meta', '']);
        });
      } finally { db.close(); }
      return { cards: cards.length, wires: assignments.length, status: 'committed' };
    }
    const windowWithStore = window as unknown as Window & { boundedProbeStore(path: string): Store.RememberedMapStore };
    const store = windowWithStore.boundedProbeStore(path);
    const previous = await store.read();
    if (previous.observations || previous.layout) {
      const cleared = await store.clear(previous.revision!);
      if (cleared.status !== 'committed') throw new Error(`Existing IndexedDB data could not be isolated: ${cleared.status}`);
    }
    const clean = await store.read();
    const committed = await store.commit(clean.revision!, { cards: new Map(cards.map(card => [card.key, card])), assignments: assignmentRows,
      positions, camera });
    if (committed.status !== 'committed') throw new Error(`Remembered fixture seed failed: ${committed.status}`);
    return { cards: cards.length, wires: assignments.length, status: committed.status };
  }, { path, cardCount: CARD_COUNT, wireCount: WIRE_COUNT, idbVersion });
}

async function installInstrumentation(page: Page) {
  await page.addInitScript(() => {
    const probe: ProbeState = (window as unknown as Window & { __boundedPerf: ProbeState }).__boundedPerf = {
      active: '', capture: '', frames: {}, draws: { scene: 0, hit: 0, idleScene: 0, idleHit: 0 },
      dropAt: null, dropToFinalWireDrawMs: null, transactions: [], journalWrites: 0, networkStarts: []
    };
    const resourceObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const url = new URL(entry.name);
        if (/\/REST(?:\/|$)|\/nodes\//u.test(url.pathname)) probe.networkStarts.push({ url: url.pathname, at: entry.startTime });
      }
    });
    resourceObserver.observe({ type: 'resource', buffered: true });
    const nativeTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      const tx = Reflect.apply(nativeTransaction, this, args) as IDBTransaction;
      const mode = typeof args[1] === 'string' ? args[1] : 'readonly';
      const started = performance.now(), action = probe.capture;
      const record: ProbeState['transactions'][number] | undefined = action ? { mode, started, status: 'pending' } : undefined;
      if (record) probe.transactions.push(record);
      const finish = (status: string) => {
        if (!record) return;
        record.status = status;
        record.completedAt = performance.now();
      };
      tx.addEventListener('complete', () => finish('complete'), { once: true });
      tx.addEventListener('abort', () => finish('abort'), { once: true });
      tx.addEventListener('error', () => finish('error'), { once: true });
      return tx;
    };
    const nativeSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key: string, value: string) {
      if (probe.capture && /^nodel\.topology-canvas\.pending-edits\.v[12]:/u.test(key)) probe.journalWrites++;
      return Reflect.apply(nativeSetItem, this, [key, value]);
    };
    window.addEventListener('pointerup', () => { if (probe.capture) probe.dropAt = performance.now(); }, true);
    const frame = (time: number) => {
      if (probe.active) probe.frames[probe.active]?.push(time);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

async function resetMeasurement(page: Page, action: string) {
  await page.evaluate(action => {
    const probe = (window as unknown as Window & { __boundedPerf: ProbeState }).__boundedPerf;
    probe.active = '';
    probe.capture = action;
    probe.frames[action] = [];
    probe.dropAt = null;
    probe.dropToFinalWireDrawMs = null;
    probe.transactions = [];
    probe.journalWrites = 0;
    probe.networkStarts = [];
    probe.draws = { scene: 0, hit: 0, idleScene: 0, idleHit: 0 };
    const stage = (window as unknown as { Konva?: { stages?: Array<{ getLayers(): Array<{
      name(): string; drawScene: (...args: unknown[]) => unknown; drawHit: (...args: unknown[]) => unknown; __boundedPerfInstrumented?: boolean
    }> }> } }).Konva?.stages?.[0];
    for (const layer of stage?.getLayers() ?? []) {
      if (layer.__boundedPerfInstrumented) continue;
      const drawScene = layer.drawScene.bind(layer), drawHit = layer.drawHit.bind(layer);
      layer.drawScene = (...args: unknown[]) => {
        if (probe.active) probe.draws.scene++; else probe.draws.idleScene++;
        const result = drawScene(...args);
        if (probe.capture && layer.name() === 'wires' && probe.dropAt !== null) probe.dropToFinalWireDrawMs = performance.now() - probe.dropAt;
        return result;
      };
      layer.drawHit = (...args: unknown[]) => { if (probe.active) probe.draws.hit++; else probe.draws.idleHit++; return drawHit(...args); };
      layer.__boundedPerfInstrumented = true;
    }
    probe.active = action;
  }, action);
}

async function settled(page: Page) {
  await page.waitForFunction(() => {
    const host = document.querySelector<HTMLElement>('.canvas-stage');
    return host && (!host.hasAttribute('data-route-ready') || host.dataset.routeReady === 'true');
  }, undefined, { timeout: 90_000 });
}

async function finishMeasurement(page: Page, action: string) {
  await page.evaluate(() => { (window as unknown as Window & { __boundedPerf: ProbeState }).__boundedPerf.active = ''; });
  await settled(page);
  const settlementDraws = await page.evaluate(() => {
    const draws = (window as unknown as { __boundedPerf: ProbeState }).__boundedPerf.draws;
    const result = { scene: draws.idleScene, hit: draws.idleHit };
    draws.idleScene = draws.idleHit = 0;
    return result;
  });
  await page.waitForTimeout(IDLE_WINDOW_MS);
  return page.evaluate(action => {
    const probe = (window as unknown as Window & { __boundedPerf: ProbeState }).__boundedPerf;
    probe.capture = '';
    const times = probe.frames[action] ?? [];
    const gaps = times.slice(1).map((value, index) => value - times[index]!).sort((a, b) => a - b);
    const p95 = gaps.length ? gaps[Math.ceil(gaps.length * .95) - 1]! : null;
    return {
      action, frameSamples: times.length, frameGapP95Ms: p95,
      dropToFinalWireDrawMs: probe.dropToFinalWireDrawMs,
      journalWrites: probe.journalWrites,
      indexedDbTransactions: probe.transactions, idleDrawsDuring700ms: { scene: probe.draws.idleScene, hit: probe.draws.idleHit },
      gestureDraws: { scene: probe.draws.scene, hit: probe.draws.hit }, networkStartsDuringAction: probe.networkStarts
    };
  }, action).then(result => ({ ...result, settlementDraws }));
}

async function waitForScene(page: Page, root: Root, query: string, local = false) {
  await page.goto(pageUrl(root, query));
  await page.waitForFunction(({ local }) => {
    const stage = (window as Window & { Konva?: { stages?: Array<{ find(selector: string): unknown[] }> } }).Konva?.stages?.[0];
    return stage?.find('.topology-card').length === 450 && stage.find('.topology-wire').length === 700 &&
      (!local || document.querySelector('[data-fixture-summary]')?.textContent?.includes('scheduler settled'));
  }, { local }, { timeout: 60_000 });
  await settled(page);
}

async function installLocal(page: Page, root: Root) {
  await page.goto(pageUrl(root, 'nodes=9'));
  if (root.idbVersion === 2) await installStore(page);
  const path = `/${root.prefix}/topology-canvas.html`;
  const seeded = await seedRemembered(page, path, root.idbVersion);
  if (seeded.cards !== CARD_COUNT || seeded.wires !== WIRE_COUNT) throw new Error(`Invalid local seed: ${JSON.stringify(seeded)}`);
  await page.route(/(?:\/REST(?:\/|$)|\/nodes\/)/u, route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await waitForScene(page, root, 'source=local&rememberedMap=on', true);
  // Let startup activity finish before counting writes, draws, and HTTP starts.
  await page.waitForTimeout(250);
  return path;
}

async function cardData(page: Page, labels: string[]) {
  return page.evaluate(labels => {
    type Shape = { id(): string; x(): number; y(): number; getClientRect(config?: { relativeTo?: unknown }): { x: number; y: number; width: number; height: number }; find(selector: string): Array<{ text(): string }> };
    type Stage = { find(selector: string): Shape[]; x(): number; y(): number; scaleX(): number; scaleY(): number; container(): HTMLElement };
    const stage = (window as unknown as { Konva?: { stages?: Stage[] } }).Konva?.stages?.[0];
    if (!stage) throw new Error('Konva stage unavailable');
    const bounds = stage.container().getBoundingClientRect();
    return labels.map(label => {
      const card = stage.find('.topology-card').find(shape => shape.find('Text').some(text => text.text() === label));
      if (!card) throw new Error(`Card ${label} not mounted`);
      const rect = card.getClientRect({ relativeTo: stage });
      return { label, id: card.id(), x: card.x(), y: card.y(),
        left: bounds.left + stage.x() + rect.x * stage.scaleX(), top: bounds.top + stage.y() + rect.y * stage.scaleY(),
        right: bounds.left + stage.x() + (rect.x + rect.width) * stage.scaleX(), bottom: bounds.top + stage.y() + (rect.y + rect.height) * stage.scaleY(),
        center: { x: bounds.left + stage.x() + (rect.x + rect.width / 2) * stage.scaleX(), y: bounds.top + stage.y() + (rect.y + rect.height / 2) * stage.scaleY() } };
    });
  }, labels);
}

async function selectMembers(page: Page, count: number) {
  await page.getByRole('button', { name: 'Select tool' }).click();
  const cards = await cardData(page, Array.from({ length: count }, (_, index) => `Node${index}`));
  await page.mouse.click(cards[0]!.center.x, cards[0]!.center.y);
  if (cards.length > 1) await page.keyboard.down('Shift');
  for (const card of cards.slice(1)) await page.mouse.click(card.center.x, card.center.y);
  if (cards.length > 1) await page.keyboard.up('Shift');
  const status = await page.locator('[data-selection-status]').textContent();
  if (!status?.includes(`${count} node`)) throw new Error(`Expected ${count} selected nodes, got: ${status}`);
  return cards;
}

async function runGroup(page: Page, count: number) {
  const cards = await selectMembers(page, count);
  const press = cards[0]!.center;
  await resetMeasurement(page, `group-${count}`);
  await page.mouse.move(press.x, press.y);
  await page.mouse.down();
  await page.mouse.move(press.x + 32, press.y + 20, { steps: 8 });
  await page.mouse.up();
  const result = await finishMeasurement(page, `group-${count}`);
  const after = await cardData(page, cards.map(card => card.label));
  const deltas = after.map((card, index) => ({ x: card.x - cards[index]!.x, y: card.y - cards[index]!.y }));
  return { selectedCount: count, deltas, rigid: deltas.every(delta => Math.hypot(delta.x, delta.y) > 1 && Math.abs(delta.x - deltas[0]!.x) < 0.01 && Math.abs(delta.y - deltas[0]!.y) < 0.01), ...result };
}

async function runMarquee(page: Page) {
  await page.getByRole('button', { name: 'Select tool' }).click();
  const cards = await cardData(page, Array.from({ length: 5 }, (_, index) => `Node${index}`));
  const marquee = await page.evaluate(() => {
    type Shape = { findOne(selector: string): { getAbsolutePosition(): { x: number; y: number }; width(): number; height(): number } | null;
      find(selector: string): Array<{ text(): string }> };
    type Stage = { find(selector: string): Shape[]; getContent(): HTMLElement; width(): number; height(): number; scaleX(): number; scaleY(): number;
      getIntersection(point: { x: number; y: number }): unknown };
    const stage = (window as unknown as { Konva?: { stages?: Stage[] } }).Konva?.stages?.[0];
    if (!stage) throw new Error('No stage for marquee');
    const rect = stage.getContent().getBoundingClientRect();
    const labels = Array.from({ length: 5 }, (_, index) => `Node${index}`);
    const members = labels.map(label => {
      const card = stage.find('.topology-card').find(shape => shape.find('Text').some(text => text.text() === label));
      if (!card) throw new Error(`Card ${label} missing in marquee fixture`);
      return card;
    });
    const bodies = members.map(card => {
      const body = card.findOne('Rect');
      if (!body) throw new Error('Card body rectangle missing');
      const position = body.getAbsolutePosition();
      return { left: position.x, top: position.y, right: position.x + body.width() * stage.scaleX(), bottom: position.y + body.height() * stage.scaleY() };
    });
    const start = { x: Math.max(5, Math.min(...bodies.map(body => body.left)) - 15), y: Math.max(5, Math.min(...bodies.map(body => body.top)) - 15) };
    const end = { x: Math.min(stage.width() - 5, Math.max(...bodies.map(body => body.right)) + 15),
      y: Math.min(stage.height() - 5, Math.max(...bodies.map(body => body.bottom)) + 15) };
    return { start: { x: rect.x + start.x, y: rect.y + start.y }, end: { x: rect.x + end.x, y: rect.y + end.y },
      bounds: { width: stage.width(), height: stage.height() }, targetBodies: bodies };
  });
  const { start, end } = marquee;
  await resetMeasurement(page, 'marquee-5');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 10 });
  await page.mouse.up();
  const result = await finishMeasurement(page, 'marquee-5');
  const selected = await page.locator('[data-selection-status]').textContent();
  const ids = await page.evaluate(() => (window as unknown as { Konva?: { stages?: Array<{ find(selector: string): Array<{ getParent(): { id(): string } }> }> } }).Konva?.stages?.[0]?.find('.selection-outline').map(shape => shape.getParent().id()) ?? []);
  return { selected, selectedCount: ids.length, expectedVisibleCards: cards.length, marquee, ...result };
}

async function runCompatibility(page: Page) {
  const target = await page.evaluate(() => {
    type Card = { id(): string; x(): number; y(): number; getClientRect(config?: { relativeTo?: unknown }): { x: number; y: number; width: number; height: number } };
    type Stage = { find(selector: string): Card[]; x(): number; y(): number; scaleX(): number; scaleY(): number; container(): HTMLElement };
    const stage = (window as unknown as { Konva?: { stages?: Stage[] } }).Konva?.stages?.[0];
    if (!stage) throw new Error('No Konva stage');
    const bounds = stage.container().getBoundingClientRect();
    const card = stage.find('.topology-card').find(item => {
      const rect = item.getClientRect({ relativeTo: stage });
      return stage.x() + rect.x * stage.scaleX() < stage.container().clientWidth && stage.y() + rect.y * stage.scaleY() < stage.container().clientHeight;
    });
    if (!card) throw new Error('No visible card for compatibility drag');
    const rect = card.getClientRect({ relativeTo: stage });
    return { id: card.id(), position: { x: card.x(), y: card.y() },
      pointer: { x: bounds.left + stage.x() + (rect.x + rect.width / 2) * stage.scaleX(), y: bounds.top + stage.y() + (rect.y + rect.height / 2) * stage.scaleY() } };
  });
  const dragStart = await camera(page);
  await resetMeasurement(page, 'single-drag');
  await page.mouse.move(target.pointer.x, target.pointer.y); await page.mouse.down();
  await page.mouse.move(target.pointer.x + 30, target.pointer.y + 20, { steps: 8 }); await page.mouse.up();
  const drag = await finishMeasurement(page, 'single-drag');
  const draggedPosition = await page.evaluate(id => {
    const stage = (window as Window & { Konva?: { stages?: Array<{ find(selector: string): Array<{ id(): string; x(): number; y(): number }> }> } }).Konva?.stages?.[0];
    const card = stage?.find('.topology-card').find(shape => shape.id() === id);
    return card ? { x: card.x(), y: card.y() } : null;
  }, target.id);
  const cameraAfterDrag = await camera(page);
  const bounds = await page.locator('.canvas-stage').boundingBox();
  if (!bounds) throw new Error('Canvas bounds unavailable');
  const blank = { x: bounds.x + bounds.width * 0.92, y: bounds.y + bounds.height * 0.88 };
  const beforePan = await camera(page);
  await resetMeasurement(page, 'pan');
  await page.mouse.move(blank.x, blank.y); await page.mouse.down();
  await page.mouse.move(blank.x - 30, blank.y - 20, { steps: 8 }); await page.mouse.up();
  const pan = await finishMeasurement(page, 'pan');
  const afterPan = await camera(page);
  await resetMeasurement(page, 'zoom');
  await page.mouse.move(blank.x - 30, blank.y - 20); await page.mouse.wheel(0, -160); await page.waitForTimeout(50);
  const zoom = await finishMeasurement(page, 'zoom');
  const afterZoom = await camera(page);
  return { drag: { ...drag, moved: Boolean(draggedPosition && (draggedPosition.x !== target.position.x || draggedPosition.y !== target.position.y)),
      cameraUnchanged: dragStart.x === cameraAfterDrag.x && dragStart.y === cameraAfterDrag.y },
    pan: { ...pan, moved: beforePan.x !== afterPan.x || beforePan.y !== afterPan.y },
    zoom: { ...zoom, changed: afterPan.scaleX !== afterZoom.scaleX } };
}

async function camera(page: Page): Promise<Camera> {
  return page.evaluate(() => {
    const stage = (window as Window & { Konva?: { stages?: Array<{ x(): number; y(): number; scaleX(): number; scaleY(): number }> } }).Konva?.stages?.[0];
    if (!stage) throw new Error('Konva stage unavailable');
    return { x: stage.x(), y: stage.y(), scaleX: stage.scaleX(), scaleY: stage.scaleY() };
  });
}

async function newMeasuredPage(browser: { newPage(options?: { viewport?: { width: number; height: number } }): Promise<Page> }) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  await installInstrumentation(page);
  await page.route(/(?:\/REST(?:\/|$)|\/nodes\/)/u, route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  return page;
}

function summarize(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { repeats: values.length, medianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
    p95Ms: sorted.length ? sorted[Math.ceil(sorted.length * .95) - 1]! : null,
    minMs: sorted[0] ?? null, maxMs: sorted.at(-1) ?? null, rangeMs: sorted.length ? sorted.at(-1)! - sorted[0]! : null };
}

function checkGesture(root: string, scenario: string, repeat: number, result: Record<string, unknown>) {
  const sample = `${root} ${scenario} repeat ${repeat}`;
  if (scenario === 'local-small-group' || scenario === 'local-dense-group') {
    expect(result.rigid, sample).toBe(true);
    expect(result.frameGapP95Ms, `${sample}: measured frames during the group move`).not.toBeNull();
    if (root === 'candidate') {
      expect(result.journalWrites, `${sample}: group move publishes one journal checkpoint`).toBe(1);
      expect(result.networkStartsDuringAction, `${sample}: cached group move stays local`).toEqual([]);
    }
  }
  if (scenario === 'synthetic-compat' || scenario === 'local-compat') {
    const compatibility = result as { drag: { frameGapP95Ms: number | null; moved: boolean; cameraUnchanged: boolean }; pan: { moved: boolean }; zoom: { changed: boolean } };
    expect(compatibility.drag.frameGapP95Ms, sample).not.toBeNull();
    expect(compatibility.drag.moved, `${sample}: card moved`).toBe(true);
    expect(compatibility.drag.cameraUnchanged, `${sample}: drag did not pan`).toBe(true);
    expect(compatibility.pan.moved, `${sample}: pan moved`).toBe(true);
    expect(compatibility.zoom.changed, `${sample}: zoom changed`).toBe(true);
  }
  if (scenario === 'local-marquee') expect(result.selectedCount, sample).toBe(5);
}

async function uniqueReportFile() {
  const directory = await mkdtemp(join(tmpdir(), 'konva-bounded-report-'));
  return join(directory, 'measurements.json');
}

test('bounded fresh candidate vs frozen baseline: gestures, group moves, marquee, and persistence cost', async ({ browser }) => {
  test.setTimeout(900_000);
  const reportPath = await uniqueReportFile();
  const errors: Array<{ scenario: string; repeat: number; message: string }> = [];
  const samples: Array<Record<string, unknown>> = [];
  const candidate: Root = { key: 'candidate', prefix: 'candidate', idbVersion: 2 };
  const baseline: Root | undefined = BASELINE_ROOT ? { key: 'baseline', prefix: 'baseline', idbVersion: BASELINE_IDB_VERSION === '1' ? 1 : 2 } : undefined;
  const rootsToCompare = baseline ? [baseline, candidate] : [candidate];

  const runOne = async (root: Root, scenario: string, repeat: number) => {
    process.stdout.write(`bounded ${root.key}:${scenario} r${repeat}\n`);
    const page = await newMeasuredPage(browser);
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const requestFailures: Array<{ url: string; error: string | null }> = [];
    const testStubResponses: Array<{ url: string; status: number }> = [];
    page.on('pageerror', (error: Error) => pageErrors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('requestfailed', request => requestFailures.push({ url: request.url(), error: request.failure()?.errorText ?? null }));
    page.on('response', response => {
      if (response.status() === 503 && /(?:\/REST(?:\/|$)|\/nodes\/)/u.test(new URL(response.url()).pathname)) {
        testStubResponses.push({ url: new URL(response.url()).pathname, status: response.status() });
      }
    });
    try {
      let localPath: string | undefined;
      if (scenario.startsWith('local-')) localPath = await installLocal(page, root);
      else await waitForScene(page, root, 'nodes=450');
      let result: unknown;
      if (scenario === 'synthetic-compat') result = await runCompatibility(page);
      else if (scenario === 'local-compat') result = { firstUsablePaint: await page.evaluate(() => performance.getEntriesByName('topology:first-map-painted')[0]?.startTime), ...await runCompatibility(page) };
      else if (scenario === 'local-small-group') result = await runGroup(page, 2);
      else if (scenario === 'local-dense-group') result = await runGroup(page, 5);
      else if (scenario === 'local-marquee') result = await runMarquee(page);
      else throw new Error(`Unknown benchmark scenario ${scenario}`);
      const stubPaths = new Set(testStubResponses.map(response => response.url));
      const expectedStubConsoleErrors = localPath ? consoleErrors.filter(message => message.includes('status of 503 (Service Unavailable)')) : [];
      const expectedStubRequestFailures = localPath ? requestFailures.filter(item => stubPaths.has(new URL(item.url).pathname)) : [];
      const unhandledConsoleErrors = consoleErrors.filter(message => !expectedStubConsoleErrors.includes(message));
      const unhandledRequestFailures = requestFailures.filter(item => !expectedStubRequestFailures.includes(item));
      samples.push({ root: root.key, scenario, repeat, ...(localPath ? { localFixturePath: localPath } : {}), result,
        pageErrors, consoleErrors, requestFailures, testStubResponses,
        testHarnessDiagnostics: { stubConsoleErrors: expectedStubConsoleErrors, stubRequestFailures: expectedStubRequestFailures } });
      const runtimeErrors = [...pageErrors, ...unhandledConsoleErrors, ...unhandledRequestFailures.map(item => `${item.url}: ${item.error}`)];
      if (runtimeErrors.length) errors.push({ scenario: `${root.key}:${scenario}`, repeat, message: runtimeErrors.join(' | ') });
      try { checkGesture(root.key, scenario, repeat, result as Record<string, unknown>); }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ scenario: `${root.key}:${scenario}`, repeat, message });
        process.stderr.write(`${message}\n`);
      }
    } catch (error) {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      errors.push({ scenario: `${root.key}:${scenario}`, repeat, message });
      const lifecycle = await page.evaluate(() => {
        const stage = (window as Window & { Konva?: { stages?: Array<{ find(selector: string): unknown[] }> } }).Konva?.stages?.[0];
        return { cards: stage?.find('.topology-card').length, wires: stage?.find('.topology-wire').length,
          route: document.querySelector<HTMLElement>('.canvas-stage')?.dataset.routeStatus,
          summary: document.querySelector('[data-fixture-summary]')?.textContent,
          selection: document.querySelector('[data-selection-status]')?.textContent,
          scrimHidden: document.querySelector<HTMLElement>('[data-topology-scrim]')?.hidden,
          action: (window as Window & { __boundedPerf?: ProbeState }).__boundedPerf?.capture };
      }).catch(() => undefined);
      samples.push({ root: root.key, scenario, repeat, error: message, lifecycle, pageErrors, consoleErrors, requestFailures, testStubResponses });
      process.stderr.write(`${root.key}:${scenario} r${repeat}: ${message}\n${JSON.stringify(lifecycle)}\n`);
    } finally { await page.close(); }
  };

  // Run real warm-IDB movement scenarios as matched baseline/candidate pairs;
  // the fixture is reseeded for every run so each pair starts from the same map.
  for (let repeat = 1; repeat <= RUNS; repeat++) {
    for (const scenario of ['synthetic-compat', 'local-compat', 'local-small-group', 'local-dense-group']) {
      for (const root of repeat % 2 ? rootsToCompare : [...rootsToCompare].reverse()) await runOne(root, scenario, repeat);
    }
  }
  for (let repeat = 1; repeat <= RUNS; repeat++) await runOne(candidate, 'local-marquee', repeat);
  const metrics = [...new Set(samples.map(sample => `${String(sample.root)}:${String(sample.scenario)}`))].map(key => {
    const [rootName, scenario] = key.split(':');
    const selected = samples.filter(sample => sample.root === rootName && sample.scenario === scenario && sample.result);
    const p95 = selected.map(sample => {
      const result = sample.result as Record<string, unknown>;
      if (scenario === 'synthetic-compat' || scenario === 'local-compat') {
        const entries = result as { drag: { frameGapP95Ms: number | null }; pan: { frameGapP95Ms: number | null }; zoom: { frameGapP95Ms: number | null } };
        return { drag: entries.drag.frameGapP95Ms, pan: entries.pan.frameGapP95Ms, zoom: entries.zoom.frameGapP95Ms };
      }
      return { [scenario === 'local-marquee' ? 'marquee' : 'groupMove']: (result as { frameGapP95Ms: number | null }).frameGapP95Ms };
    });
    const keys = Object.keys(p95[0] ?? {});
    const measures = Object.fromEntries(keys.map(name => [name, summarize(p95.map(item => (item as Record<string, number>)[name]!).filter(Number.isFinite))]));
    if (scenario === 'local-compat') measures.firstUsablePaint = summarize(selected.map(sample => (sample.result as Record<string, number>).firstUsablePaint!).filter(Number.isFinite));
    if (scenario === 'local-small-group' || scenario === 'local-dense-group') {
      measures.dropToFinalRoute = summarize(selected.map(sample => (sample.result as Record<string, number>).dropToFinalRouteMs!).filter(Number.isFinite));
    }
    return { root: rootName, scenario, measures };
  });
  const pairedComparisons = baseline ? ['synthetic-compat', 'local-compat', 'local-small-group', 'local-dense-group'].map(scenario => {
    const medianFor = (rootName: string, field: string) => {
      const summary = metrics.find(item => item.root === rootName && item.scenario === scenario)?.measures[field];
      return summary?.repeats === RUNS ? summary.medianMs ?? null : null;
    };
    const fields = scenario.endsWith('compat') ? ['drag', 'pan', 'zoom'] : ['groupMove'];
    if (scenario === 'local-compat') fields.push('firstUsablePaint');
    return Object.fromEntries(fields.map(field => {
      const baselineMedianMs = medianFor('baseline', field), candidateMedianMs = medianFor('candidate', field);
      const allowedRegressionMs = baselineMedianMs === null ? null : Math.max(baselineMedianMs * 0.1, 16.7);
      const deltaMs = baselineMedianMs === null || candidateMedianMs === null ? null : candidateMedianMs - baselineMedianMs;
      return [`${scenario}.${field}`, { baselineMedianMs, candidateMedianMs, deltaMs, allowedRegressionMs,
        exceedsProvisionalTolerance: deltaMs !== null && allowedRegressionMs !== null && deltaMs > allowedRegressionMs }];
    }));
  }) : [];
  for (const comparison of pairedComparisons) for (const [scenario, value] of Object.entries(comparison)) {
    if (value.deltaMs === null || value.exceedsProvisionalTolerance) errors.push({ scenario, repeat: RUNS, message: JSON.stringify(value) });
  }
  const report = {
    status: errors.length ? 'completed-with-errors' : 'complete',
    candidate: { root: candidateRoot, idbVersion: candidate.idbVersion, buildMode: 'konva-preview-test (optimized Vite production bundle)', artificialStartupDelayMs: 0 },
    baseline: BASELINE_ROOT ? { root: BASELINE_ROOT, idbVersion: baseline?.idbVersion, artifact: 'frozen bundle served without rebuild', artificialStartupDelayMs: 0 } : null,
    baselineSetup: 'Set KONVA_PROBE_BASELINE_BUNDLE to a frozen production bundle directory; without it, candidate-only measurements run for portable CI. Remembered group-move scenarios run five matched baseline/candidate pairs when configured.',
    fixture: { synthetic: '450 cards / 700 wires', local: '450 remembered cards / 700 remembered assignments, warm IndexedDB fixture; REST intercepted to avoid external dependencies' },
    viewport: { width: WIDTH, height: HEIGHT }, repeats: RUNS, idleWindowMs: IDLE_WINDOW_MS,
    scenarios: metrics.map(({ root, scenario }) => ({ root, scenario })),
    idleMeasurement: 'drawScene/drawHit calls during the following 700ms; counters reset immediately before the physical gesture',
    localHarnessNetwork: 'REST startup calls are intentionally stubbed as 503 to preserve warm remembered evidence; their HTTP statuses, console messages, and request failures remain raw per-run diagnostics, while post-input network starts are separately counted.',
    metrics, pairedComparisons, errors, runs: samples
  };
  await mkdir(dirname(reportPath), { recursive: true });
  const output = await open(reportPath, 'wx');
  try { await output.writeFile(`${JSON.stringify(report, null, 2)}\n`); } finally { await output.close(); }
  process.stdout.write(`BOUNDED_GESTURE_REPORT=${reportPath}\n`);
  expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
});

import { expect, test, type Page } from '@playwright/test';
import type Konva from 'konva';
import { hydratedWithin20s } from './konva-rollout';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, relative, resolve, sep } from 'node:path';
import { build, createServer, type ViteDevServer } from 'vite';
import type * as Adapter from '../src/experiments/konva-canvas/remembered-map-adapter';
import type * as Model from '../src/experiments/konva-canvas/remembered-map-model';
import type * as Store from '../src/experiments/konva-canvas/remembered-map-store';
import { RetainedRouting, ROUTE_WORK } from '../src/experiments/konva-canvas/retained-routing';
import type { Curve, FixtureEdge, FixtureNode, Point } from '../src/experiments/konva-canvas/fixture';
import type { LocalGraph, LocalSnapshot } from '../src/experiments/konva-canvas/local-graph';
import type { LocalCardFootprint } from '../src/experiments/konva-canvas/local-placement';

// Quantitative local Chromium harness for §6. All REST is loopback-routed and
// deterministic; the browser profile contains the same seeded IDB for each
// matching comparison. This is deliberately separate from functional tests.
let vite: ViteDevServer;
let http: Server;
let origin: string;
const WIDTH = 1366, HEIGHT = 768;
let runRoot: string;
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm'
};

test.beforeAll(async () => {
  runRoot = await mkdtemp(resolve(tmpdir(), 'konva-remembered-perf-'));
  const builtRoot = resolve(runRoot, 'bundle');
  // Serve the application from Vite's optimized production bundle. The source
  // middleware is exposed only for browser-side IDB fixture seeding helpers.
  const routingFlag = JSON.stringify(process.env.VITE_KONVA_ROUTING ?? '1');
  await build({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', define: { 'import.meta.env.VITE_KONVA_ROUTING': routingFlag },
    // Read actual retained entries on demand only after the timed idle window.
    plugins: [{ name: 'test-retained-snapshot', enforce: 'pre', transform(code, id) {
      if (id.endsWith('/konva-canvas/main.ts')) return `${code}\nwindow.__retained = () => ({ routing, edgeById, wireGeometry, wireStyle });`;
      return null;
    } }], build: { outDir: builtRoot, emptyOutDir: true } });
  vite = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', cacheDir: resolve(runRoot, 'vite-cache'), define: { 'import.meta.env.VITE_KONVA_ROUTING': routingFlag }, server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true, include: ['konva'] } });
  http = createHttpServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/src/')) {
      vite.middlewares(request, response, (error: unknown) => { if (error) response.writeHead(500).end('Source fixture transform failed'); });
      return;
    }
    const file = resolve(builtRoot, `.${pathname === '/' ? '/topology-canvas.html' : pathname}`);
    const relativeFile = relative(builtRoot, file);
    if (relativeFile === '..' || relativeFile.startsWith(`..${sep}`)) { response.writeHead(403).end(); return; }
    void readFile(file).then(content => {
      response.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(content);
    }).catch(() => response.writeHead(404).end());
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (typeof address !== 'object' || !address) throw new Error('Expected loopback Vite server');
  origin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { await Promise.all([vite.close(), new Promise<void>(resolve => http.close(() => resolve()))]); });

async function install(page: Page) {
  await page.goto(`${origin}/topology-canvas.html?nodes=0`);
  await installStore(page);
}

async function installStore(page: Page) {
  await page.evaluate(async (base) => {
    const a = await import(`${base}adapter.ts`) as typeof Adapter;
    const m = await import(`${base}model.ts`) as typeof Model;
    const { RememberedMapStore } = await import(`${base}store.ts`) as typeof Store;
    const w = window as unknown as Window & { rememberedPerfStore: (path: string) => Store.RememberedMapStore };
    w.rememberedPerfStore = path => {
      const scope = m.rememberedMapScope(path);
      return new RememberedMapStore(scope, a.createIndexedDbRememberedAdapter(), m.legacyRememberedReader(scope, () => sessionStorage));
    };
  }, '/src/experiments/konva-canvas/remembered-map-');
}

async function seed(page: Page, path: string, cardCount: number, wireCount: number, pinned = true, scrambleConnections = false) {
  return page.evaluate(async ({ path, cardCount, wireCount, pinned, scrambleConnections }) => {
    const store = (window as unknown as Window & { rememberedPerfStore(path: string): Store.RememberedMapStore }).rememberedPerfStore(path);
    const previous = await store.read();
    if (previous.observations || previous.layout) {
      const cleared = await store.clear(previous.revision!);
      if (cleared.status !== 'committed') throw new Error(`IDB reset failed: ${cleared.status}`);
    }
    const clean = await store.read();
    const cards = Array.from({ length: cardCount }, (_, i) => ({ key: `simple:node${i}`, name: `Node${i}`, lastSeenAt: 1_700_000_000_000 }));
    const assignments: Model.RememberedAssignment[] = Array.from({ length: wireCount }, (_, i) => ({ ownerKey: cards[i % cardCount]!.key,
      kind: i % 2 ? 'action' : 'event', alias: `Alias${i}`,
      targetKey: cards[scrambleConnections ? (i * 37 + 113) % cardCount : (i + 1) % cardCount]!.key, endpoint: `Port${i}` }));
    const positions = new Map(cards.map((row, i) => [row.key, {
      x: i < 8 ? 70 + i % 4 * 320 : 5000 + (i - 8) * 365,
      y: i < 8 ? 150 + Math.floor(i / 4) * 200 : 5000 + i * 230,
       pinned
    }]));
    const result = await store.commit(clean.revision!, {
      cards: new Map(cards.map(row => [row.key, row])),
      assignments: new Map(assignments.map(row => [JSON.stringify(['binding', row.ownerKey, row.kind, `simple:${row.alias.toLowerCase()}`]), row])),
      positions,
      camera: { cx: 450, cy: 290, scale: 0.6 }
    });
    if (result.status !== 'committed') throw new Error(`IDB seed failed: ${result.status}`);
    return { status: result.status, estimatedCachePayloadBytes: new TextEncoder().encode(JSON.stringify({ cards, assignments, positions: [...positions],
      camera: { cx: 450, cy: 290, scale: 0.6 } })).length };
  }, { path, cardCount, wireCount, pinned, scrambleConnections });
}

function measureRouteSearchLimits() {
  const nodes: FixtureNode[] = Array.from({ length: 450 }, (_, i) => ({ id: `n${i}`, name: `Node ${i}`,
    x: i % 30 * 220, y: Math.floor(i / 30) * 168, width: 218,
    ports: [{ id: 'out', label: 'Out', direction: 'out', side: 'right' }, { id: 'in', label: 'In', direction: 'in', side: 'left' }] }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges: FixtureEdge[] = Array.from({ length: 700 }, (_, i) => ({ id: `e${i}`,
    from: { nodeId: `n${i % nodes.length}`, portId: 'out' }, to: { nodeId: `n${(i * 37 + 113) % nodes.length}`, portId: 'in' } }));
  const router = new RetainedRouting(), started = performance.now();
  for (const node of nodes) router.updateCard(node, new Set());
  for (const edge of edges) router.settle(edge, byId);
  return { elapsedMs: performance.now() - started, cards: nodes.length, wires: edges.length,
    workCaps: ROUTE_WORK, routeFailures: { ...router.failures }, searchBudgetFailureRate: router.failures['search-budget'] / edges.length };
}

async function clearRemembered(page: Page, path: string) {
  return page.evaluate(async path => {
    const store = (window as unknown as Window & { rememberedPerfStore(path: string): Store.RememberedMapStore }).rememberedPerfStore(path);
    const before = await store.read();
    const result = await store.clear(before.revision!);
    if (result.status !== 'committed') throw new Error(`Cold-cache clear failed: ${result.status}`);
    const after = await store.read();
    const count = { cards: after.observations?.cards.length ?? 0, wires: after.observations?.assignments.length ?? 0,
      positions: after.layout?.cards.size ?? 0, camera: Boolean(after.layout?.camera) };
    if (count.cards || count.wires || count.positions || count.camera) throw new Error(`Cold cache is not empty: ${JSON.stringify(count)}`);
    sessionStorage.clear();
    return count;
  }, path);
}

async function visibleSnapshot(page: Page, options: { cardId?: string; sampleInk?: boolean } = {}) {
  return page.evaluate(({ cardId, sampleInk }) => {
    type Card = { id(): string; x(): number; y(): number; getClientRect(config?: { relativeTo?: unknown }): { x: number; y: number; width: number; height: number } };
    type Layer = { getNativeCanvasElement(): HTMLCanvasElement };
    type Stage = { find(selector: string): Card[]; findOne(selector: string): Layer | undefined; x(): number; y(): number; scaleX(): number;
      scaleY(): number; width(): number; height(): number; container(): HTMLElement };
    const stage = (window as unknown as { Konva?: { stages?: Stage[] } }).Konva?.stages?.[0];
    if (!stage) throw new Error('Konva stage missing while sampling visible geometry');
    const bounds = stage.container().getBoundingClientRect();
    const visible = stage.find('.topology-card').filter(card => {
      const rect = card.getClientRect({ relativeTo: stage });
      const left = stage.x() + rect.x * stage.scaleX(), top = stage.y() + rect.y * stage.scaleY();
      return left < stage.width() && top < stage.height() && left + rect.width * stage.scaleX() > 0 && top + rect.height * stage.scaleY() > 0;
    });
    const inkPixels = (selector: string) => {
      if (!sampleInk) return 0;
      const canvas = stage.findOne(selector)?.getNativeCanvasElement(), context = canvas?.getContext('2d', { willReadFrequently: true });
      if (!canvas || !context) return 0;
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let pixels = 0;
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i]! > 16) pixels++;
      return pixels;
    };
    const target = cardId ? stage.find('.topology-card').find(card => card.id() === cardId) : visible[0];
    let pointer: { x: number; y: number } | undefined, position: { x: number; y: number } | undefined;
    if (target) {
      const rect = target.getClientRect({ relativeTo: stage });
      position = { x: target.x(), y: target.y() };
      pointer = { x: bounds.left + stage.x() + (rect.x + rect.width / 2) * stage.scaleX(),
        y: bounds.top + stage.y() + (rect.y + rect.height / 2) * stage.scaleY() };
    }
    return { visibleCardIds: visible.map(card => card.id()), visibleCardCount: visible.length, visibleWireShapes: stage.find('.topology-wire').length,
      cardInkPixels: inkPixels('.cards'), wireInkPixels: inkPixels('.wires'), ...(target ? { targetId: target.id(), position, pointer } : {}) };
  }, options);
}

function installProbe(page: Page) {
  return page.addInitScript(() => {
    const perf = window.performance;
    const mark = (name: string) => { try { perf.mark(name); } catch { return; } };
    mark('harness:navigation-start');
    type PaintProof = { atMs: number; sampledAtMs: number; visibleCardIds: string[]; visibleCardCount: number; visibleWireShapes: number;
      cardInkPixels: number; wireInkPixels: number; canvas: { width: number; height: number }; error?: string };
    type Probe = { net: Array<{ method: string; path: string; start: number; end: number; bytes: number }>; frames: number[]; frameTimes: number[];
      idb: Array<{ mode: string; start: number; durationMs: number }>; longTasks: Array<{ start: number; durationMs: number }>;
      drawOps: number; active: boolean; firstPaintProof?: PaintProof };
    const browserWindow = window as unknown as Window & { rememberedPerf: Probe };
    const probe: Probe = browserWindow.rememberedPerf = { net: [], frames: [], frameTimes: [], idb: [], longTasks: [], drawOps: 0, active: false };
    const resource = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const r = entry as PerformanceResourceTiming;
        if (/\/REST(?:\/|$)|\/nodes\//.test(new URL(r.name).pathname)) {
          const path = new URL(r.name).pathname;
          probe.net.push({ method: path === '/REST/nodeURLs' || path === '/REST/nodeURLsForNode' ? 'POST' : 'GET', path,
            start: r.startTime, end: r.responseEnd, bytes: r.transferSize || 0 });
        }
      }
    });
    resource.observe({ type: 'resource', buffered: true });
    try {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) probe.longTasks.push({ start: entry.startTime, durationMs: entry.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch { /* Long-task reporting is optional in non-Chromium test engines. */ }
    const sampleFirstPaint = () => {
      const atMs = perf.now();
      const app = window as unknown as { Konva?: { stages?: Array<{
        find(selector: string): Array<{ id(): string; getClientRect(config?: { relativeTo?: unknown }): { x: number; y: number; width: number; height: number } }>;
        findOne(selector: string): { getNativeCanvasElement(): HTMLCanvasElement } | undefined;
        x(): number; y(): number; scaleX(): number; scaleY(): number; width(): number; height(): number;
      }> } };
      try {
        const stage = app.Konva?.stages?.[0];
        if (!stage) throw new Error('Konva stage unavailable at first populated draw');
        // Freeze both buffers before walking card subtrees or counting pixels.
        const snapshot = (selector: string) => {
          const canvas = stage.findOne(selector)?.getNativeCanvasElement();
          if (!canvas) throw new Error(`Missing ${selector} canvas`);
          return canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const cards = snapshot('.cards'), wires = snapshot('.wires'), sampledAtMs = perf.now();
        const container = document.querySelector('.canvas-stage')?.getBoundingClientRect();
        if (!container) throw new Error('Canvas viewport unavailable at first populated draw');
        const visibleCardIds = stage.find('.topology-card').filter(card => {
          const rect = card.getClientRect({ relativeTo: stage });
          const left = stage.x() + rect.x * stage.scaleX(), top = stage.y() + rect.y * stage.scaleY();
          return left < stage.width() && top < stage.height() && left + rect.width * stage.scaleX() > 0 && top + rect.height * stage.scaleY() > 0;
        }).map(card => card.id());
        const inkPixels = (rgba: Uint8ClampedArray) => {
          let pixels = 0;
          for (let i = 3; i < rgba.length; i += 4) if (rgba[i]! > 16) pixels++;
          return pixels;
        };
        probe.firstPaintProof = { atMs, sampledAtMs, visibleCardIds, visibleCardCount: visibleCardIds.length,
          visibleWireShapes: stage.find('.topology-wire').length, cardInkPixels: inkPixels(cards), wireInkPixels: inkPixels(wires),
          canvas: { width: container.width, height: container.height } };
      } catch (error) {
        probe.firstPaintProof = { atMs, sampledAtMs: perf.now(), visibleCardIds: [], visibleCardCount: 0, visibleWireShapes: 0,
          cardInkPixels: 0, wireInkPixels: 0, canvas: { width: 0, height: 0 }, error: String(error) };
      }
    };
    const nativeMark = perf.mark.bind(perf);
    perf.mark = function(name: string, options?: PerformanceMarkOptions) {
      const entry = nativeMark(name, options);
      if (name === 'topology:first-map-painted' && !probe.firstPaintProof) sampleFirstPaint();
      return entry;
    };
    const draw = () => {
      const now = perf.now();
      probe.frameTimes.push(now);
      if (probe.active) probe.frames.push(now);
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    const nativeTx = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      const tx = Reflect.apply(nativeTx, this, args) as IDBTransaction;
      const start = perf.now(), mode = typeof args[1] === 'string' ? args[1] : 'readonly';
      tx.addEventListener('complete', () => probe.idb.push({ mode, start, durationMs: perf.now() - start }), { once: true });
      return tx;
    };
    const context = CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>;
    for (const method of ['fill', 'stroke', 'fillRect', 'strokeRect', 'drawImage']) {
      const original = context[method];
      if (typeof original !== 'function') continue;
      context[method] = function(this: CanvasRenderingContext2D, ...args: unknown[]) {
        Reflect.apply(original, this, args);
        if (this.canvas.closest('.canvas-stage')) probe.drawOps++;
      };
    }
    if (new URLSearchParams(location.search).get('dash') === 'muted') {
      const original = CanvasRenderingContext2D.prototype.setLineDash;
      CanvasRenderingContext2D.prototype.setLineDash = function(_segments: number[]) { return Reflect.apply(original, this, [[]]); };
    }
    addEventListener('DOMContentLoaded', () => mark('harness:dom-content-loaded'), { once: true });
  });
}

interface RouteStatusSnapshot {
  ready: boolean;
  pending: number;
  stylePending: boolean;
  gesture: boolean;
  revision: number;
  readyAtMs: number | null;
  lastRouteDrawAtMs: number | null;
  mounted: number;
  failures: { 'socket-buried': number; 'search-budget': number; 'lane-congested': number };
  style: string;
}

interface RouteObservation {
  atMs: number;
  routeReadyAttribute: string | null;
  expectedWireCount: number;
  actualWireCount: number;
  status?: RouteStatusSnapshot;
  parseError?: string;
  drawOps: number;
}

async function observeRouteStatus(page: Page, expectedWires: number, markName?: string): Promise<RouteObservation> {
  return page.evaluate(({ expectedWires, markName }) => {
    type Status = RouteStatusSnapshot;
    const host = document.querySelector<HTMLElement>('.canvas-stage');
    const stage = (window as unknown as Window & { Konva?: { stages?: Array<{ find(selector: string): unknown[] }> } }).Konva?.stages?.[0];
    const raw = host?.dataset.routeStatus;
    let status: Status | undefined, parseError: string | undefined;
    try {
      if (raw === undefined) throw new Error('data-route-status is absent');
      const value = JSON.parse(raw) as Partial<Status>;
      if (typeof value.ready !== 'boolean' || typeof value.pending !== 'number' || !Number.isFinite(value.pending) || typeof value.revision !== 'number' || !Number.isFinite(value.revision) ||
          typeof value.mounted !== 'number' || !Number.isFinite(value.mounted) || typeof value.stylePending !== 'boolean' || typeof value.gesture !== 'boolean' ||
          !(value.readyAtMs === null || typeof value.readyAtMs === 'number' && Number.isFinite(value.readyAtMs)) ||
          !(value.lastRouteDrawAtMs === null || typeof value.lastRouteDrawAtMs === 'number' && Number.isFinite(value.lastRouteDrawAtMs)) ||
          !value.failures || typeof value.style !== 'string') throw new Error(`route timing/status fields invalid: ${raw}`);
      if (host?.dataset.routeReady !== String(value.ready)) throw new Error(`route readiness attribute/status disagree: ${host?.dataset.routeReady} vs ${value.ready}`);
      status = { ready: value.ready, pending: value.pending, stylePending: value.stylePending, gesture: value.gesture,
        revision: value.revision, readyAtMs: value.readyAtMs, lastRouteDrawAtMs: value.lastRouteDrawAtMs,
        mounted: value.mounted, failures: value.failures, style: value.style };
    } catch (error) { parseError = String(error); }
    const perf = window as unknown as Window & { rememberedPerf?: { drawOps: number } };
    const atMs = performance.now();
    if (markName) performance.mark(markName);
    return { atMs, routeReadyAttribute: host?.dataset.routeReady ?? null, expectedWireCount: expectedWires,
      actualWireCount: stage?.find('.topology-wire').length ?? -1, ...(status ? { status } : {}), ...(parseError ? { parseError } : {}),
      drawOps: perf.rememberedPerf?.drawOps ?? Number.NaN };
  }, { expectedWires, markName });
}

async function waitForRouteReady(page: Page, expectedWires: number, revisionAfter?: number) {
  await page.waitForFunction(({ expectedWires, revisionAfter }) => {
    const host = document.querySelector<HTMLElement>('.canvas-stage');
    const stage = (window as unknown as Window & { Konva?: { stages?: Array<{ find(selector: string): unknown[] }> } }).Konva?.stages?.[0];
    if (!host || host.dataset.routeReady !== 'true' || stage?.find('.topology-wire').length !== expectedWires) return false;
    try {
      const status = JSON.parse(host.dataset.routeStatus ?? '') as Partial<RouteStatusSnapshot>;
      return status.pending === 0 && status.stylePending === false && status.gesture === false && status.mounted === expectedWires &&
        typeof status.revision === 'number' && Number.isFinite(status.revision) && (revisionAfter === undefined || status.revision > revisionAfter) &&
        typeof status.readyAtMs === 'number' && Number.isFinite(status.readyAtMs) &&
        (expectedWires === 0 ? status.lastRouteDrawAtMs === null || typeof status.lastRouteDrawAtMs === 'number' && Number.isFinite(status.lastRouteDrawAtMs)
          : typeof status.lastRouteDrawAtMs === 'number' && Number.isFinite(status.lastRouteDrawAtMs));
    } catch { return false; }
  }, { expectedWires, revisionAfter }, { timeout: 90_000 });
  const observation = await observeRouteStatus(page, expectedWires);
  if (!observation.status || observation.routeReadyAttribute !== 'true' || observation.status.ready !== true || observation.actualWireCount !== expectedWires ||
      observation.status.pending !== 0 || observation.status.stylePending || observation.status.gesture || observation.status.mounted !== expectedWires) {
    throw new Error(`Route ready status failed independent validation: ${JSON.stringify(observation)}`);
  }
  return observation;
}

async function routeRest(page: Page, options: { fail?: boolean; delay?: number; nodes?: number; wires?: number }) {
  await page.route(/\/(?:REST(?:\/|$)|nodes\/)/u, async route => {
    const request = route.request(), url = new URL(request.url()), start = performance.now();
    const record = { method: request.method(), path: url.pathname, start, end: 0, bytes: 0 };
    // Keep the same two discovery starts for all runs, and deliberately hold
    // responses so first cached paint can be separated from REST completion.
    if (options.delay) await new Promise(resolve => setTimeout(resolve, options.delay));
    let body: unknown = {};
    let status = 200;
    if (url.pathname === '/REST') { body = { nodes: options.fail ? {} : Object.fromEntries(Array.from({ length: options.nodes ?? 0 }, (_, i) => [`Node${i}`, {}])) }; status = options.fail ? 503 : 200; }
    else if (url.pathname === '/REST/nodeURLs') body = [];
    else if (url.pathname === '/REST/nodeURLsForNode') body = [];
    else if (/\/REST\/remote$/.test(url.pathname)) {
      const owner = Number(decodeURIComponent(url.pathname.split('/')[2] ?? '').replace(/^Node/u, ''));
      const actions: Record<string, unknown> = {}, events: Record<string, unknown> = {};
      for (let i = 0; i < (options.wires ?? 0); i++) {
        if (i % (options.nodes ?? 1) !== owner) continue;
        const alias = `Alias${i}`, target = `Node${(i + 1) % (options.nodes ?? 1)}`;
        if (i % 2) actions[alias] = { node: target, action: `Port${i}` };
        else events[alias] = { node: target, event: `Port${i}` };
      }
      body = { actions, events };
    }
    else { status = 404; }
    const text = JSON.stringify(body); record.end = performance.now(); record.bytes = Buffer.byteLength(text);
    await route.fulfill({ status, contentType: 'application/json', body: text, headers: { 'cache-control': 'no-store' } });
  });
}

async function measure(page: Page, run: string, url: string, expected: { cards: number; wires: number }, timeoutMs = 30_000) {
  const navAt = Date.now();
  await page.goto(`${origin}${url}`);
  try {
    await page.waitForFunction(() => performance.getEntriesByName('topology:first-map-painted').length > 0, undefined, { timeout: timeoutMs });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({ href: location.href, title: document.title, body: document.body.innerText.slice(0, 1000), marks: performance.getEntriesByType('mark').map(mark => mark.name), summary: document.querySelector('[data-fixture-summary]')?.textContent })).catch(() => undefined);
    throw new Error(`First map paint missing in ${run}: ${JSON.stringify(diagnostic)}; ${String(error)}`);
  }
  await page.waitForFunction(() => (window as unknown as Window & { rememberedPerf: { firstPaintProof?: unknown } }).rememberedPerf.firstPaintProof !== undefined,
    undefined, { timeout: 5_000 });
  let hydrated = false;
  try {
    await page.waitForFunction(({ cards, wires }) => {
      const stage = (window as unknown as Window & { Konva?: { stages?: Array<{ find(selector: string): unknown[] }> } }).Konva?.stages?.[0];
      return stage?.find('.topology-card').length === cards && stage.find('.topology-wire').length === wires;
    }, expected, { timeout: run.startsWith('cold-live-') ? 120_000 : 20_000 });
    hydrated = true;
  } catch {
    hydrated = false;
    const stageCounts = await page.evaluate(() => {
      const stage = (window as unknown as Window & { Konva?: { stages?: Array<{ find(selector: string): unknown[] }> } }).Konva?.stages?.[0];
      const host = document.querySelector<HTMLElement>('.canvas-stage');
      return { cards: stage?.find('.topology-card').length ?? null, wires: stage?.find('.topology-wire').length ?? null,
        routeReady: host?.dataset.routeReady ?? null, routeStatus: host?.dataset.routeStatus ?? null,
        fixtureSummary: document.querySelector('[data-fixture-summary]')?.textContent ?? null };
    }).catch(error => ({ diagnosticFailure: String(error) }));
    throw new Error(`Expected wire hydration count was not independently confirmed for ${run}: expected=${JSON.stringify(expected)} observed=${JSON.stringify(stageCounts)}`);
  }
  const dataHydration = hydrated ? await observeRouteStatus(page, expected.wires, 'harness:data-hydrated') : undefined;
  if (!hydrated || !dataHydration || dataHydration.actualWireCount !== expected.wires || !Number.isFinite(dataHydration.drawOps)) {
    throw new Error(`Expected wire hydration count was not independently confirmed for ${run}: ${JSON.stringify({ hydrated, expected, dataHydration })}`);
  }
  const routeReadyAtHydration = dataHydration.status?.ready === true && dataHydration.routeReadyAttribute === 'true' &&
    dataHydration.status.pending === 0 && dataHydration.status.mounted === expected.wires;
  const routeReady = routeReadyAtHydration ? dataHydration : await waitForRouteReady(page, expected.wires);
  if (!routeReady.status || routeReady.status.readyAtMs === null || expected.wires > 0 && routeReady.status.lastRouteDrawAtMs === null ||
      routeReady.status.lastRouteDrawAtMs !== null && routeReady.status.lastRouteDrawAtMs > routeReady.status.readyAtMs) {
    throw new Error(`Verified route-ready timings are missing or inconsistent: ${JSON.stringify(routeReady)}`);
  }
  const idleStart = await observeRouteStatus(page, expected.wires, 'harness:idle-window-start');
  if (!idleStart.status || idleStart.status.ready !== true || idleStart.status.revision !== routeReady.status.revision ||
      !Number.isFinite(idleStart.drawOps)) throw new Error(`Route readiness changed before idle window: ${JSON.stringify({ routeReady, idleStart })}`);
  await page.waitForTimeout(700); // fixed idle window for redraw and memory sampling
  const idleEnd = await observeRouteStatus(page, expected.wires, 'harness:idle-window-end');
  const idleDrawOpsIn700ms = idleEnd.drawOps - idleStart.drawOps;
  const routeReadyStableDuringIdle = idleEnd.status?.ready === true && idleEnd.routeReadyAttribute === 'true' &&
    idleEnd.actualWireCount === expected.wires && idleEnd.status.revision === idleStart.status.revision &&
    idleEnd.status.lastRouteDrawAtMs === idleStart.status.lastRouteDrawAtMs && idleEnd.status.readyAtMs === idleStart.status.readyAtMs;
  const metrics = await page.evaluate(({ run, expected, hydrated, idleDrawOpsIn700ms }) => {
    const entries = (name: string) => performance.getEntriesByName(name).map(e => e.startTime);
    const stage = (window as unknown as { Konva?: { stages?: Array<{ find(selector: string): Array<{ id(): string; getChildren?(): unknown[] }> }> } }).Konva?.stages?.[0];
    const cards = stage?.find('.topology-card') ?? [], wires = stage?.find('.topology-wire') ?? [];
    const allChildren = (items: Array<{ getChildren?(): unknown[] }>) => items.reduce((n, item) => n + 1 + (item.getChildren?.().length ?? 0), 0);
    const p = (window as unknown as Window & { rememberedPerf: { net: Array<{ method: string; path: string; start: number; end: number; bytes: number }>; frames: number[]; frameTimes: number[]; idb: Array<{ mode: string; start: number; durationMs: number }>; longTasks: Array<{ start: number; durationMs: number }>; drawOps: number; active: boolean; firstPaintProof?: { atMs: number; sampledAtMs: number; error?: string; visibleCardCount: number; visibleWireShapes: number; cardInkPixels: number; wireInkPixels: number } } }).rememberedPerf;
    const deltas = p.frames.slice(1).map((value, i) => value - p.frames[i]!);
    const percentile = (values: number[], q: number) => values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * q) - 1)]! : null;
    const resource = performance.getEntriesByType('resource').filter(e => /\/REST(?:\/|$)|\/nodes\//.test(new URL(e.name).pathname));
    const ordered = p.net.flatMap(entry => [{ at: entry.start, delta: 1 }, { at: entry.end, delta: -1 }])
      .sort((a, b) => a.at - b.at || a.delta - b.delta);
    let activeRequests = 0, maxConcurrentRequests = 0;
    for (const point of ordered) { activeRequests += point.delta; maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests); }
    const starts = p.net.map(entry => entry.start).sort((a, b) => a - b);
    let maxStartsPerRollingSecond = 0;
    for (let start = 0, end = 0; start < starts.length; start++) {
      while (end < starts.length && starts[end]! - starts[start]! < 1_000) end++;
      maxStartsPerRollingSecond = Math.max(maxStartsPerRollingSecond, end - start);
    }
    let bucketTokens = 4, bucketUpdatedAt = starts[0] ?? 0, requestTokenBucketCompliant = true;
    for (const start of starts) {
      bucketTokens = Math.min(4, bucketTokens + Math.max(0, start - bucketUpdatedAt) / 250);
      bucketUpdatedAt = start;
      if (bucketTokens < 0.98) requestTokenBucketCompliant = false; // performance timing quantization tolerance
      bucketTokens = Math.max(0, bucketTokens - 1);
    }
    const byPath = new Map<string, { count: number; bytes: number; maxDurationMs: number }>();
    for (const request of p.net) {
      const key = request.path.startsWith('/nodes/') ? '/nodes/{owner}/REST/remote' : request.path;
      const current = byPath.get(key) ?? { count: 0, bytes: 0, maxDurationMs: 0 };
      current.count++; current.bytes += request.bytes; current.maxDurationMs = Math.max(current.maxDurationMs, request.end - request.start);
      byPath.set(key, current);
    }
    const slowestRequest = p.net.reduce<{ path: string; durationMs: number } | null>((slowest, request) => {
      const durationMs = request.end - request.start;
      return !slowest || durationMs > slowest.durationMs ? { path: request.path, durationMs } : slowest;
    }, null);
    const requestHotspots = [...byPath].map(([path, values]) => ({ path, ...values }))
      .sort((a, b) => b.count - a.count || b.bytes - a.bytes).slice(0, 5);
    const firstRestStart = p.net.length ? Math.min(...p.net.map(entry => entry.start)) : null;
    const firstRestResponseEnd = p.net.length ? Math.min(...p.net.map(entry => entry.end)) : null;
    const paints = entries('topology:first-map-painted');
    const firstPaintProof = p.firstPaintProof;
    const firstPaint = firstPaintProof?.atMs ?? paints[0] ?? null;
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
    return {
      run, viewport: { width: innerWidth, height: innerHeight }, firstMapPaintMs: firstPaint,
      firstRestStartMs: firstRestStart, firstRestResponseEndMs: firstRestResponseEnd,
      firstMapPaintBeforeRestResponse: firstPaint !== null && firstRestResponseEnd !== null && firstPaint < firstRestResponseEnd,
      visibleInkBeforeRestResponse: Boolean(firstPaintProof && !firstPaintProof.error && firstPaintProof.cardInkPixels > 100 &&
        (!expected.wires || firstPaintProof.wireInkPixels > 10) && firstRestResponseEnd !== null && firstPaintProof.sampledAtMs < firstRestResponseEnd),
      firstMapPaintAfterRequestStartMs: firstPaint !== null && firstRestStart !== null ? firstPaint - firstRestStart : null,
      firstPaintProof,
      firstMapMarkCount: paints.length, domContentLoadedMs: nav?.domContentLoadedEventEnd ?? null,
      hydrationComplete: hydrated && cards.length === expected.cards && wires.length === expected.wires,
      timeToHydratedMs: hydrated && firstPaint !== null && performance.getEntriesByName('harness:data-hydrated')[0] !== undefined
        ? performance.getEntriesByName('harness:data-hydrated')[0]!.startTime - firstPaint : null,
      requestCount: p.net.length, requests: p.net, responseBytes: p.net.reduce((n, r) => n + r.bytes, 0),
      requestHotspots, slowestRequest, maxConcurrentRequests, maxStartsPerRollingSecond, requestTokenBucketCompliant,
      resources: resource.length, resourceTransferBytes: resource.reduce((n, r) => n + ((r as PerformanceResourceTiming).transferSize || 0), 0),
      cards: cards.length, wires: wires.length, shapeCount: allChildren([...cards, ...wires]),
      frameGapP95Ms: percentile(deltas, .95), frameSamples: deltas.length,
      idleFrameGapP95Ms: percentile(p.frameTimes.slice(1).map((value, i) => value - p.frameTimes[i]!), .95), idleFrames: p.frameTimes.length,
      idleDrawOpsIn700ms,
      longTasks: p.longTasks, longTaskCount: p.longTasks.length,
      idbTransactions: p.idb, initialIdbReadMs: p.idb.find(tx => tx.mode === 'readonly')?.durationMs ?? null,
      idleRedraws: performance.getEntriesByName('topology:idle-redraw').length,
      heapUsedBytes: mem?.usedJSHeapSize ?? null, heapTotalBytes: mem?.totalJSHeapSize ?? null,
      marks: performance.getEntriesByType('mark').filter(e => e.name.startsWith('topology:') || e.name.startsWith('harness:')).map(e => ({ name: e.name, atMs: e.startTime })),
      summary: document.querySelector('[data-fixture-summary]')?.textContent ?? ''
    };
  }, { run, expected, hydrated, idleDrawOpsIn700ms });
  const readyAtMs = routeReady.status.readyAtMs, lastRouteDrawAtMs = routeReady.status.lastRouteDrawAtMs;
  return { elapsedWallMs: Date.now() - navAt, dataHydration, routeReady, idleStart, idleEnd,
    hydratedWithin20s: metrics.hydrationComplete && hydratedWithin20s(dataHydration.atMs),
    routeCompletion: { dataHydrationAtMs: dataHydration.atMs, routeReadyAtMs: readyAtMs, lastRouteDrawAtMs,
      routeReadyWasAlreadyTrueAtHydration: routeReadyAtHydration,
      routeReadyFromHydrationMs: readyAtMs - dataHydration.atMs,
      finalDrawFromHydrationMs: lastRouteDrawAtMs === null ? null : lastRouteDrawAtMs - dataHydration.atMs,
      drawOpsAfterHydrationBeforeReady: routeReady.drawOps - dataHydration.drawOps,
      idleWindowStartMs: idleStart.atMs, idleWindowEndMs: idleEnd.atMs,
      routeReadyStableDuringIdle, idleDrawOpsIn700ms }, ...metrics };
}

// Sample the installed centerlines, not a second run of the router. Tile the
// real hit buffers at working zoom; restore the camera before any user input.
async function auditColdFallbacks(page: Page, expected: RouteStatusSnapshot) {
  return page.evaluate(expected => {
    type Stage = Konva.Stage;
    const app = window as unknown as { Konva: { stages: Stage[] }; __retained(): {
      routing: RetainedRouting; edgeById: Map<string, FixtureEdge>; wireGeometry: Map<string, { curves: Curve[] }>; wireStyle: string
    } };
    const stage = app.Konva.stages[0]!;
    const { routing, edgeById, wireGeometry, wireStyle } = app.__retained();
    const bodies = stage.find<Konva.Group>('.topology-card').map(card => ({ id: card.id(),
      ...card.findOne('Rect')!.getClientRect({ relativeTo: stage, skipShadow: true, skipStroke: true }) }));
    const tiles = new Map<string, Array<{ id: string; x: number; y: number }>>();
    const rows = [];
    const width = stage.width() - 20, height = stage.height() - 20;
    for (const [id, edge] of edgeById) {
      const retained = routing.get(id);
      if (!retained || wireGeometry.get(id) !== retained.styles[wireStyle as keyof typeof retained.styles]) throw new Error(`Unsettled ${id}`);
      if (!retained.failure) continue;
      const blockers = new Set<string>();
      for (const { start: a, control1: b, control2: c, end: d } of wireGeometry.get(id)!.curves) {
        const steps = Math.max(1, Math.ceil(1.5 * Math.max(Math.hypot(a.x-b.x,a.y-b.y), Math.hypot(b.x-c.x,b.y-c.y), Math.hypot(c.x-d.x,c.y-d.y))));
        const nearby = bodies.filter(rect => rect.id !== edge.from.nodeId && rect.id !== edge.to.nodeId &&
          rect.x < Math.max(a.x,b.x,c.x,d.x) && rect.x + rect.width > Math.min(a.x,b.x,c.x,d.x) &&
          rect.y < Math.max(a.y,b.y,c.y,d.y) && rect.y + rect.height > Math.min(a.y,b.y,c.y,d.y));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps, u = 1 - t;
          const x = u**3*a.x + 3*u*u*t*b.x + 3*u*t*t*c.x + t**3*d.x;
          const y = u**3*a.y + 3*u*u*t*b.y + 3*u*t*t*c.y + t**3*d.y;
          for (const r of nearby) if (x > r.x && x < r.x+r.width && y > r.y && y < r.y+r.height) blockers.add(r.id);
          if (i % 4 && i !== steps) continue;
          const key = `${Math.floor(x/width)},${Math.floor(y/height)}`;
          if (!tiles.has(key)) tiles.set(key, []);
          tiles.get(key)!.push({ id, x, y });
        }
      }
      rows.push({ id, reason: retained.failure, blockers: [...blockers] });
    }
    if (rows.length !== Object.values(expected.failures).reduce((a,b) => a+b, 0) || bodies.length !== 450 || edgeById.size !== 700) throw new Error('Cold snapshot mismatch');
    const picked = new Map<string, Point>();
    const position = stage.position(), scale = stage.scale();
    try {
      stage.scale({ x: 1, y: 1 });
      for (const [key, points] of tiles) {
        if (points.every(p => picked.has(p.id))) continue;
        const [col, row] = key.split(',').map(Number);
        stage.position({ x: 10-col!*width, y: 10-row!*height });
        stage.drawHit();
        for (const { id, x, y } of points) {
          if (picked.has(id)) continue;
          const hit = stage.getIntersection({ x: x + stage.x(), y: y + stage.y() });
          if (hit?.hasName('topology-wire') && hit.id() === id) picked.set(id, { x, y });
        }
      }
    } finally { stage.scale(scale); stage.position(position); stage.draw(); }
    return { wireStyle, total: rows.length, occluded: rows.filter(r => r.blockers.length).length, individuallyPicked: picked.size,
      limitation: 'Sampled centerlines ≤2 world units; excludes stroke/arrow. Konva top hit at 1x, not DOM clicks, chooser or fit zoom; misses inconclusive.',
      rows: rows.map(row => ({ ...row, hitAt: picked.get(row.id) ?? null })) };
  }, expected);
}

async function gesture(page: Page, expectedWires: number) {
  const routeBefore = expectedWires > 0 ? await waitForRouteReady(page, expectedWires) : undefined;
  const before = await visibleSnapshot(page, { sampleInk: true });
  if (!before.targetId || !before.pointer || !before.position) throw new Error('No visible card geometry is available for a real drag');
  await page.evaluate(() => { const p = (window as unknown as Window & { rememberedPerf: { frames: number[]; active: boolean } }).rememberedPerf; p.frames.length = 0; p.active = true; });
  const started = performance.now();
  await page.mouse.move(before.pointer.x, before.pointer.y); await page.mouse.down();
  await page.mouse.move(before.pointer.x - 90, before.pointer.y - 55, { steps: 12 });
  const mid = await visibleSnapshot(page, { cardId: before.targetId });
  await page.evaluate(() => {
    const state = window as unknown as Window & { __gestureReleaseAtMs?: number };
    delete state.__gestureReleaseAtMs;
    window.addEventListener('pointerup', () => { state.__gestureReleaseAtMs = performance.now(); }, { capture: true, once: true });
  });
  await page.mouse.up();
  const ended = performance.now();
  const releaseAtMs = await page.evaluate(() => (window as unknown as Window & { __gestureReleaseAtMs?: number }).__gestureReleaseAtMs);
  if (typeof releaseAtMs !== 'number' || !Number.isFinite(releaseAtMs)) throw new Error('Actual pointerup timestamp missing from gesture probe');
  const frames = await page.evaluate(() => { const p = (window as unknown as Window & { rememberedPerf: { frames: number[]; active: boolean } }).rememberedPerf; p.active = false; return p.frames.slice(); });
  const routeAfter = expectedWires > 0 ? await waitForRouteReady(page, expectedWires, routeBefore?.status?.revision) : undefined;
  const after = await visibleSnapshot(page, { cardId: before.targetId, sampleInk: true });
  const gaps = frames.slice(1).map((t, i) => t - frames[i]!).sort((a, b) => a - b);
  const dx = mid.position && before.position ? mid.position.x - before.position.x : 0;
  const dy = mid.position && before.position ? mid.position.y - before.position.y : 0;
  const finalDrawAtMs = routeAfter?.status?.lastRouteDrawAtMs ?? null;
  const routeReadyAtMs = routeAfter?.status?.readyAtMs ?? null;
  const releaseToVerifiedFinalDrawMs = finalDrawAtMs !== null ? finalDrawAtMs - releaseAtMs : null;
  const releaseToRouteReadyMs = routeReadyAtMs !== null ? routeReadyAtMs - releaseAtMs : null;
  return { durationMs: ended - started, frames: gaps.length, frameGapP95Ms: gaps.length ? gaps[Math.ceil(gaps.length * .95) - 1] : null,
    draggedCardId: before.targetId, visibleCardCountBefore: before.visibleCardCount, visibleCardCountDuring: mid.visibleCardCount,
    movedGeometryDuringGesture: Math.abs(dx) + Math.abs(dy) > 5, cardInkBefore: before.cardInkPixels, cardInkAfter: after.cardInkPixels,
    wireInkBefore: before.wireInkPixels, wireInkAfter: after.wireInkPixels,
    releaseAtMs, routeRevisionBeforeRelease: routeBefore?.status?.revision ?? null, routeRevisionAfterRelease: routeAfter?.status?.revision ?? null,
    finalDrawAtMs, routeReadyAtMs, releaseToVerifiedFinalDrawMs, releaseToRouteReadyMs,
    releaseToFinalDrawWithinOld700ms: releaseToVerifiedFinalDrawMs === null ? null : releaseToVerifiedFinalDrawMs <= 700 };
}

/** Measure an operator style change through the visible control to wire-layer painting. */
async function styleToRedraw(page: Page) {
  const view = page.locator('[data-view-preferences]');
  await view.click();
  const routed = page.locator('[data-wire-choice][value="routed"]');
  const curved = page.locator('[data-wire-choice][value="curved"]');
  await expect(routed).toBeVisible();
  if (!(await routed.isChecked())) await selectStyleAndWaitForDraw(page, routed);
  const timing = await selectStyleAndWaitForDraw(page, curved);
  const actualStyle = await curved.isChecked();
  const { styleSelectionStartMs, idleWindowEndMs } = await page.evaluate(() => ({
    styleSelectionStartMs: (window as unknown as Window & { __styleRedraw: { selectionStartedAt?: number } }).__styleRedraw.selectionStartedAt ?? null,
    idleWindowEndMs: performance.getEntriesByName('harness:idle-window-end').at(-1)?.startTime ?? null
  }));
  await view.click();
  return { selection: 'routed→curved', ...timing, wireLayerDrawSceneObserved: true, actualStyle,
    styleSelectionStartMs, idleWindowEndMs, idleWindowDisjoint: typeof styleSelectionStartMs === 'number' && idleWindowEndMs !== null && styleSelectionStartMs > idleWindowEndMs };
}

async function selectStyleAndWaitForDraw(page: Page, input: ReturnType<Page['locator']>) {
  const before = await waitForRouteReady(page, 700);
  const intended = await input.inputValue();
  if (before.status?.style === intended) throw new Error(`No style transition to ${intended}`);
  const selector = await input.evaluate(element => {
    const choice = element as HTMLInputElement;
    if (!choice.matches('[data-wire-choice][value="routed"], [data-wire-choice][value="curved"]')) throw new Error('Unknown wire style control');
    return `[data-wire-choice][value="${choice.value}"]`;
  });
  await page.evaluate(selector => {
    type Layer = { drawScene: (...args: unknown[]) => unknown };
    type Stage = { findOne(selector: string): Layer | undefined };
    const stage = (window as unknown as { Konva?: { stages?: Stage[] } }).Konva?.stages?.[0];
    const layer = stage?.findOne('.wires');
    if (!layer) throw new Error('Wire layer unavailable for style redraw measurement');
    const state = window as unknown as Window & { __styleRedraw?: { start: number | null; selectionStartedAt?: number; latencyMs?: number; drawAt?: number } };
    const measurement: { start: number | null; selectionStartedAt?: number; latencyMs?: number; drawAt?: number } =
      state.__styleRedraw = { start: null as number | null };
    const input = document.querySelector<HTMLInputElement>(selector);
    if (!input) throw new Error('Wire style control missing');
    const drawScene = layer.drawScene.bind(layer);
    layer.drawScene = (...args: unknown[]) => {
      const result = drawScene(...args);
      if (measurement.start !== null && (window as unknown as { __retained(): { wireStyle: string } }).__retained().wireStyle === input.value) {
        measurement.drawAt = performance.now();
        measurement.latencyMs = measurement.drawAt - measurement.start;
      }
      return result;
    };
    window.addEventListener('change', event => {
      if (event.target !== input || !input.checked) throw new Error('Unexpected style change');
      measurement.start = performance.now();
      measurement.selectionStartedAt = measurement.start;
      performance.mark('harness:style-selection-start');
    }, { once: true, capture: true });
    return true;
  }, selector);
  await input.check();
  await page.waitForFunction(() => (window as unknown as Window & { __styleRedraw?: { latencyMs?: number } }).__styleRedraw?.latencyMs !== undefined,
    undefined, { timeout: 5_000 });
  const after = await waitForRouteReady(page, 700, before.status?.revision);
  const timing = await page.evaluate(() => {
    const { latencyMs, drawAt } = (window as unknown as { __styleRedraw: { latencyMs: number; drawAt: number } }).__styleRedraw;
    return { latencyMs, drawAt };
  });
  if (after.status?.style !== intended || !after.status.lastRouteDrawAtMs || after.status.lastRouteDrawAtMs < timing.drawAt ||
      !(await input.isChecked())) throw new Error(`Style draw not confirmed: ${JSON.stringify({ timing, after })}`);
  return { ...timing, before: before.status, after: after.status };
}

async function measureArrange(page: Page) {
  const arrange = page.getByRole('button', { name: 'Arrange by connections' });
  await expect(arrange).toBeVisible();
  const before = await page.evaluate(() => {
    type Card = { id(): string; x(): number; y(): number };
    const stage = (window as unknown as Window & { Konva?: { stages?: Array<{ find(selector: string): Card[] }> } }).Konva?.stages?.[0];
    return stage?.find('.topology-card').map(card => [card.id(), card.x(), card.y()] as const) ?? [];
  });
  const dialog = page.getByRole('dialog', { name: 'Arrange cards?' });
  const startedAt = await page.evaluate(() => performance.now());
  await arrange.click();
  const preflightDurationMs = await page.evaluate(started => performance.now() - started, startedAt);
  if (!(await dialog.isVisible())) return { opened: false, preflightDurationMs, reason: 'Arrange review did not open' };
  const confirm = dialog.getByRole('button', { name: 'Confirm' });
  await expect(confirm).toBeEnabled({ timeout: 15_000 });
  const preflightCompleteMs = await page.evaluate(started => performance.now() - started, startedAt);
  await page.evaluate(() => { (window as unknown as Window & { __arrangeStarted?: number }).__arrangeStarted = performance.now(); });
  await confirm.click();
  // Confirm starts a save-first transaction. Stable pre-save positions are not
  // evidence of a completed arrangement.
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await waitForRouteReady(page, 700);
  const settled = await page.evaluate(async () => {
    type Card = { id(): string; x(): number; y(): number };
    const state = window as unknown as Window & { __arrangeStarted?: number; __arrangeStable?: { hash: string; frames: number } };
    const stage = (window as unknown as Window & { Konva?: { stages?: Array<{ find(selector: string): Card[] }> } }).Konva?.stages?.[0];
    if (!stage || state.__arrangeStarted === undefined) throw new Error('Arrange measurement was not armed');
    let stableHash = '', stableFrames = 0, frames = 0;
    while (stableFrames < 3 && frames < 300) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      frames++;
      const hash = JSON.stringify(stage.find('.topology-card').map(card => [card.id(), card.x(), card.y()]));
      if (hash === stableHash) stableFrames++; else { stableHash = hash; stableFrames = 0; }
    }
    return { settled: stableFrames >= 3, elapsedMs: performance.now() - state.__arrangeStarted,
      frames, cardCount: stage.find('.topology-card').length, positions: JSON.parse(stableHash) as Array<[string, number, number]> };
  });
  const beforeById = new Map(before.map(([id, x, y]) => [id, { x, y }]));
  const changedCards = settled.positions.filter(([id, x, y]) => x !== beforeById.get(id)?.x || y !== beforeById.get(id)?.y).length;
  return { opened: true, preflightDurationMs: preflightCompleteMs, ...settled, changedCards, changed: changedCards > 0 };
}

async function measureArrangeAlgorithm(page: Page) {
  return page.evaluate(async () => {
    const graphModulePath: string = '/src/experiments/konva-canvas/local-graph.ts';
    const placementModulePath: string = '/src/experiments/konva-canvas/local-placement.ts';
    const { buildLocalGraph } = await import(graphModulePath) as unknown as { buildLocalGraph(snapshot: LocalSnapshot): LocalGraph };
    const { arrangeDisplayedLocalGraph } = await import(placementModulePath) as unknown as {
      arrangeDisplayedLocalGraph(graph: LocalGraph, current: ReadonlyMap<string, Point>, pinned: ReadonlySet<string>,
        footprints: ReadonlyMap<string, LocalCardFootprint>, options: { viewportWidth: number; viewportHeight: number }): Map<string, Point>
    };
    const locals = Array.from({ length: 450 }, (_, i) => ({ name: `Node${i}`, readState: 'read' as const,
      actions: Array.from({ length: i < 250 ? 2 : 1 }, (_, j) => {
        const edge = i * 2 + j;
        return { alias: `Alias${edge}`, node: `Node${(edge * 37 + 113) % 450}`, endpoint: `Port${edge}` };
      }), events: [] }));
    const graph = buildLocalGraph({ locals });
    const cards = [...graph.nodes.values()];
    const cardId = (id: string) => `n-${Array.from(id, char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('') || 'empty'}`;
    const current = new Map(cards.map((node, i) => [cardId(node.id), { x: i % 30 * 34, y: Math.floor(i / 30) * 30 }]));
    const footprints = new Map(cards.map(node => [cardId(node.id), { width: 218, height: 144 }]));
    const started = performance.now();
    const plan = arrangeDisplayedLocalGraph(graph, current, new Set(), footprints, { viewportWidth: 1308, viewportHeight: 607 });
    let changedCards = 0;
    for (const [id, point] of plan) {
      const before = current.get(id);
      if (before && (Math.abs(before.x - point.x) > 0.05 || Math.abs(before.y - point.y) > 0.05)) changedCards++;
    }
    return { elapsedMs: performance.now() - started, inputCards: cards.length, inputConnections: graph.connections.size,
      arrangedCards: plan.size, changedCards, changed: changedCards > 0 };
  });
}

test('remembered-map quantitative §6 performance matrix (1366x768)', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  const rows: Array<Record<string, unknown>> = [];
  let arrangeProbe: Record<string, unknown> | undefined;
  const databasePath = '/topology-canvas.html';
  const profile = ['startup', 'warm'].find(name => name === process.env.KONVA_REMEMBERED_PROFILE);
  const reportPath = resolve(runRoot, profile ? `${profile}-profile.json` : 'remembered-map-perf.json');
  let currentScenario = 'setup';
  const scenarioFailures: Array<{ scenario: string; check: string; actual?: unknown }> = [];
  const routeSearchLimitProbe = measureRouteSearchLimits();
  const check = (scenario: string, name: string, pass: boolean, actual?: unknown) => {
    if (!pass) scenarioFailures.push({ scenario, check: name, actual });
  };
  process.stdout.write(`REMEMBERED_PERF_REPORT=${reportPath}\n`);
  await writeFile(reportPath, `${JSON.stringify({ status: 'running', runs: rows }, null, 2)}\n`);
  try {
    await installProbe(page);
    await install(page);
    const scenarios: Array<{ run: string; path: string; fail: boolean; nodes: number; wires: number; cards: number; dash?: 'dashed' | 'muted'; expectedWires?: number }> = [];
    // Validate the key cached card+wire first-populated draw up front so a
    // renderer regression fails with a small raw diagnostic, not after 4m of
    // empty cold discovery. Cold repetitions themselves remain adjacent pairs.
    scenarios.push({ run: 'warm-node-plus-wire-r1', path: `${databasePath}?source=local&rememberedMap=on`, fail: true, nodes: 0, wires: 700, cards: 450 });
    scenarios.push(
      { run: 'warm-node-only-r1', path: `${databasePath}?source=local&rememberedMap=on`, fail: true, nodes: 0, wires: 0, cards: 450 },
      { run: 'warm-sparse-900-r1', path: `${databasePath}?source=local&rememberedMap=on`, fail: true, nodes: 0, wires: 0, cards: 900 },
      { run: 'warm-dashed-700-r1', path: `${databasePath}?source=local&rememberedMap=on`, fail: true, nodes: 0, wires: 700, cards: 450, dash: 'dashed' },
      { run: 'warm-muted-700-r1', path: `${databasePath}?source=local&rememberedMap=on`, fail: true, nodes: 0, wires: 700, cards: 450, dash: 'muted' }
    );
    for (let repeat = 1; repeat <= 5; repeat++) {
      scenarios.push({ run: `cold-live-off-r${repeat}`, path: `${databasePath}?source=local&rememberedMap=off`, fail: false, nodes: 450, wires: 700, cards: 450, expectedWires: 700 });
      scenarios.push({ run: `cold-live-on-r${repeat}`, path: `${databasePath}?source=local&rememberedMap=on`, fail: false, nodes: 450, wires: 700, cards: 450, expectedWires: 700 });
      if (repeat > 1) scenarios.push({ run: `warm-node-plus-wire-r${repeat}`, path: `${databasePath}?source=local&rememberedMap=on`, fail: true, nodes: 0, wires: 700, cards: 450 });
    }
    for (const scenario of scenarios) {
      if (profile === 'startup' && !/^(warm-node-plus-wire-r[123]|cold-live-(off|on)-r1)$/.test(scenario.run)) continue;
      if (profile === 'warm' && !scenario.run.startsWith('warm-node-plus-wire-')) continue;
      currentScenario = scenario.run;
      test.info().annotations.push({ type: 'scenario', description: scenario.run });
      await installStore(page);
      await page.evaluate(() => localStorage.clear()); // isolate the previous run's explicit style choice
      const warm = scenario.run.startsWith('warm-');
      const cacheState: { state: 'empty' | 'seeded'; cards?: number; wires?: number; positions?: number; camera?: boolean; estimatedCachePayloadBytes?: number } =
        warm ? { ...(await seed(page, databasePath, scenario.cards, scenario.wires)), state: 'seeded' }
          : { ...(await clearRemembered(page, databasePath)), state: 'empty' };
      await routeRest(page, { fail: scenario.fail, delay: 175, nodes: scenario.nodes, wires: scenario.wires });
      const runPath = scenario.dash ? `${scenario.path}&dash=${scenario.dash}` : scenario.path;
      const expected = { cards: scenario.cards, wires: 'expectedWires' in scenario ? scenario.expectedWires : scenario.wires };
      const result = await measure(page, scenario.run, runPath, expected, 30_000);
      (result as Record<string, unknown>).initialCacheState = cacheState;
      (result as Record<string, unknown>).estimatedCachePayloadBytes = warm ? cacheState.estimatedCachePayloadBytes : 0;
      rows.push(result);
      if (!warm) (result as Record<string, unknown>).coldFallbacks = await auditColdFallbacks(page, result.routeReady.status!);
      await writeFile(reportPath, `${JSON.stringify({ status: 'running', currentScenario, scenarioFailures, runs: rows }, null, 2)}\n`);
      let gestureResult: Awaited<ReturnType<typeof gesture>> | undefined;
      try {
        gestureResult = await gesture(page, scenario.wires);
        (result as Record<string, unknown>).gesture = gestureResult;
      } catch (error) {
        (result as Record<string, unknown>).gestureFailure = String(error);
        scenarioFailures.push({ scenario: scenario.run, check: 'gesture capture', actual: String(error) });
      }
      if (scenario.run.startsWith('warm-node-plus-wire-')) {
        try {
          const styleResult = await styleToRedraw(page);
          (result as Record<string, unknown>).styleToRedraw = styleResult;
          check(scenario.run, 'style selection reaches actual wire redraw', styleResult.actualStyle && styleResult.wireLayerDrawSceneObserved, styleResult);
          check(scenario.run, 'style selection is disjoint from measured idle window', styleResult.idleWindowDisjoint, styleResult);
        } catch (error) {
          (result as Record<string, unknown>).styleToRedrawFailure = String(error);
          scenarioFailures.push({ scenario: scenario.run, check: 'style selection to actual redraw', actual: String(error) });
        }
      }
      await writeFile(reportPath, `${JSON.stringify({ status: 'running', currentScenario, scenarioFailures, runs: rows }, null, 2)}\n`);
      const hydrationStatus = result.dataHydration as RouteObservation;
      const routeStatusAtReady = result.routeReady as RouteObservation;
      const routeCompletion = result.routeCompletion as { routeReadyStableDuringIdle: boolean; idleDrawOpsIn700ms: number };
      check(scenario.run, 'first-map mark', Number(result.firstMapPaintMs) > 0, result.firstMapPaintMs);
      if (warm) check(scenario.run, 'warm hydration within 20s of navigation', result.hydratedWithin20s, hydrationStatus.atMs);
      check(scenario.run, 'hydrated wire count independently matches fixture', hydrationStatus.actualWireCount === scenario.wires && result.hydrationComplete,
        { hydratedWireCount: hydrationStatus.actualWireCount, expectedWires: scenario.wires });
      check(scenario.run, 'route status proves mounted settled wires', routeStatusAtReady.routeReadyAttribute === 'true' && routeStatusAtReady.status?.ready === true &&
        routeStatusAtReady.status.mounted === scenario.wires && routeStatusAtReady.status.pending === 0 &&
        routeStatusAtReady.status.readyAtMs !== null && (scenario.wires === 0 || routeStatusAtReady.status.lastRouteDrawAtMs !== null), routeStatusAtReady);
      check(scenario.run, 'route status remains stable throughout post-completion idle window', routeCompletion.routeReadyStableDuringIdle, routeCompletion);
      check(scenario.run, 'finite route settlement/idle draw measurements', Number.isFinite(routeCompletion.idleDrawOpsIn700ms), routeCompletion);
      const proof = result.firstPaintProof as { error?: string; visibleCardCount: number; visibleWireShapes: number; cardInkPixels: number; wireInkPixels: number } | undefined;
      check(scenario.run, 'pixel proof available', Boolean(proof && !proof.error), proof?.error);
      check(scenario.run, 'visible card count', Number(proof?.visibleCardCount) >= (warm ? 5 : 3), proof?.visibleCardCount);
      check(scenario.run, 'card canvas ink', Number(proof?.cardInkPixels) > 100, proof?.cardInkPixels);
      if (scenario.wires > 0 && warm) {
        check(scenario.run, 'visible wires at first paint', Number(proof?.visibleWireShapes) > 0, proof?.visibleWireShapes);
        check(scenario.run, 'visible wire canvas ink at first paint', Number(proof?.wireInkPixels) > 10, proof?.wireInkPixels);
        check(scenario.run, 'actual card and wire ink before first REST response', result.visibleInkBeforeRestResponse === true,
          { snapshotStart: (result.firstPaintProof as { atMs?: number } | undefined)?.atMs,
            snapshotEnd: (result.firstPaintProof as { sampledAtMs?: number } | undefined)?.sampledAtMs, response: result.firstRestResponseEndMs });
      }
      if (!warm) {
        check(scenario.run, 'empty cache state', cacheState.state === 'empty' && cacheState.cards === 0 && cacheState.wires === 0 && cacheState.positions === 0, cacheState);
      }
      if (gestureResult) {
        check(scenario.run, 'visible gesture card geometry', gestureResult.visibleCardCountBefore >= 3 && gestureResult.visibleCardCountDuring >= 3 && gestureResult.movedGeometryDuringGesture, gestureResult);
        check(scenario.run, 'visible gesture card ink', gestureResult.cardInkBefore > 100 && gestureResult.cardInkAfter > 100, gestureResult);
        if (scenario.wires > 0 && warm) {
          check(scenario.run, 'visible gesture wire ink', gestureResult.wireInkBefore > 10 && gestureResult.wireInkAfter > 10, gestureResult);
          check(scenario.run, 'gesture release resolves to a new verified final wire draw',
            typeof gestureResult.releaseToVerifiedFinalDrawMs === 'number' && Number.isFinite(gestureResult.releaseToVerifiedFinalDrawMs) &&
              gestureResult.releaseToVerifiedFinalDrawMs >= 0 && typeof gestureResult.routeRevisionBeforeRelease === 'number' &&
              typeof gestureResult.routeRevisionAfterRelease === 'number' && gestureResult.routeRevisionAfterRelease > gestureResult.routeRevisionBeforeRelease,
            gestureResult);
        }
      }
      await page.unrouteAll();
      // Terminate the page's writer epoch before replacing the next dataset.
      await page.goto(`${origin}/topology-canvas.html?nodes=0`);
    }
    if (!profile || profile === 'warm') {
      await installStore(page);
      await seed(page, databasePath, 450, 700, false, true);
      await routeRest(page, { fail: true, nodes: 0, wires: 0 });
      await measure(page, 'arrange-450-unpinned', `${databasePath}?source=local&rememberedMap=on`, { cards: 450, wires: 700 });
      try {
        const arrangementSeedGesture = await gesture(page, 700);
        arrangeProbe = await measureArrange(page);
        arrangeProbe.arrangementSeedGesture = arrangementSeedGesture;
        arrangeProbe.algorithmStress = await measureArrangeAlgorithm(page);
        const algorithm = arrangeProbe.algorithmStress as { changed: boolean; arrangedCards: number; elapsedMs: number };
        check('arrange-450-unpinned', 'Arrange algorithm produced changed positions', algorithm.changed && algorithm.arrangedCards > 0, algorithm);
        check('arrange-450-unpinned', 'Arrange UI performed a non-noop stable layout', arrangeProbe.opened === true && arrangeProbe.settled === true && arrangeProbe.changed === true, arrangeProbe);
      } catch (error) {
        arrangeProbe = { error: String(error) };
        scenarioFailures.push({ scenario: 'arrange-450-unpinned', check: 'Arrange benchmark', actual: String(error) });
      }
    }
  } catch (error) {
    await writeFile(reportPath, `${JSON.stringify({ status: 'failed', failedScenario: currentScenario, failure: String(error), scenarioFailures, runs: rows }, null, 2)}\n`);
    throw error;
  } finally { await page.close(); }
  if (profile) {
    await writeFile(reportPath, `${JSON.stringify({ status: 'profile-only', scenarioFailures, routeSearchLimitProbe, arrangeProbe, runs: rows }, null, 2)}\n`);
    expect(rows).toHaveLength(5);
    expect(scenarioFailures).toEqual([]);
    return;
  }
  const byRun = (name: string) => rows.find(row => row.run === name)!;
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? null;
  const p95 = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1]! : null;
  const coldOff = Array.from({ length: 5 }, (_, i) => byRun(`cold-live-off-r${i + 1}`));
  const coldOn = Array.from({ length: 5 }, (_, i) => byRun(`cold-live-on-r${i + 1}`));
  const warmWire = Array.from({ length: 5 }, (_, i) => byRun(`warm-node-plus-wire-r${i + 1}`));
  const candidateGestureP95 = p95(warmWire.map(row => Number((row.gesture as { frameGapP95Ms?: number } | undefined)?.frameGapP95Ms)));
  const baselineGestureP95 = p95(coldOff.map(row => Number((row.gesture as { frameGapP95Ms?: number } | undefined)?.frameGapP95Ms)));
  const warmRuns = rows.filter(row => String(row.run).startsWith('warm-'));
  const coldRuns = rows.filter(row => String(row.run).startsWith('cold-'));
  const measuredFrames = rows.map(row => row.firstPaintProof as { visibleCardCount: number; cardInkPixels: number; visibleWireShapes: number; wireInkPixels: number });
  const styleRedrawSamples = warmWire.map(row => (row.styleToRedraw as { latencyMs?: number } | undefined)?.latencyMs).filter((value): value is number => Number.isFinite(value));
  const styleRedrawMedianMs = median(styleRedrawSamples);
  const warmWireGestures = warmWire.map(row => row.gesture as { releaseToVerifiedFinalDrawMs?: number | null; releaseToFinalDrawWithinOld700ms?: boolean | null } | undefined);
  const releaseToFinalDrawSamples = warmWireGestures.map(gesture => gesture?.releaseToVerifiedFinalDrawMs)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const gateChecks = {
    minimumFivePairedRuns: coldOff.length >= 5,
    trulyEmptyColdOffOn: coldRuns.length === 10 && coldRuns.every(row => (row.initialCacheState as { state?: string })?.state === 'empty' &&
      Number((row.initialCacheState as { cards?: number })?.cards) === 0 && Number((row.initialCacheState as { wires?: number })?.wires) === 0),
    firstPaintProvesVisibleCardsAndInk: measuredFrames.every(frame => frame.visibleCardCount >= 3 && frame.cardInkPixels > 100),
    warmWireFirstPaintProvesVisibleWireInk: warmWire.every(row => {
      const proof = row.firstPaintProof as { visibleCardCount: number; visibleWireShapes: number; wireInkPixels: number };
      return proof.visibleCardCount >= 5 && proof.visibleWireShapes > 0 && proof.wireInkPixels > 10 && row.visibleInkBeforeRestResponse === true;
    }),
    visibleCardAndInkDuringGesture: rows.every(row => {
      const drag = row.gesture as { movedGeometryDuringGesture: boolean; visibleCardCountBefore: number; visibleCardCountDuring: number; cardInkBefore: number; cardInkAfter: number } | undefined;
      return Boolean(drag && drag.movedGeometryDuringGesture && drag.visibleCardCountBefore >= 3 && drag.visibleCardCountDuring >= 3 && drag.cardInkBefore > 100 && drag.cardInkAfter > 100);
    }),
    coldFirstPaintNoRegression: coldOff.every((row, index) => Number(coldOn[index]!.firstMapPaintMs) <= Number(row.firstMapPaintMs)),
    noAdditionalColdRestStarts: coldOff.every((row, index) => row.requestCount === coldOn[index]!.requestCount),
    warmWireGestureNoRegression: candidateGestureP95 !== null && baselineGestureP95 !== null && candidateGestureP95 <= baselineGestureP95,
    warmMapPaintBeforeFirstRestResponse: warmWire.every(row => row.visibleInkBeforeRestResponse === true),
     zeroWarmPostHydrationDrawOps: warmWire.every(row => row.idleDrawOpsIn700ms === 0 &&
       (row.routeCompletion as { routeReadyStableDuringIdle?: boolean } | undefined)?.routeReadyStableDuringIdle === true),
    boundedRequestConcurrency: rows.every(row => Number(row.maxConcurrentRequests) <= 4),
    requestStartRateWithinFourTokenBucket: rows.every(row => row.requestTokenBucketCompliant === true),
    warmNoRemoteOwnerRequestStarts: warmWire.every(row => !(row.requests as Array<{ path: string }>).some(request => request.path.startsWith('/nodes/'))),
    idbReadUnder120ms: rows.filter(row => row.initialIdbReadMs !== null).every(row => Number(row.initialIdbReadMs) <= 120),
    fullWarmHydration: warmRuns.every(row => row.hydratedWithin20s === true),
    estimatedPayloadUnder8MiB: rows.every(row => Number(row.estimatedCachePayloadBytes) <= 8 * 1024 * 1024),
    scenarioAssertionsPass: scenarioFailures.length === 0
  };
  const gateEnabled = Object.values(gateChecks).every(Boolean);
  const report = {
    status: gateEnabled ? 'complete' : 'gate-failed',
    scenarioFailures,
    createdAt: new Date().toISOString(), fixture: 'production Vite bundle; seeded IndexedDB 450 cards / 700 tuples; 900 sparse cards; delayed loopback REST',
    viewport: { width: WIDTH, height: HEIGHT }, repetitions: 5, runs: rows,
    comparisons: {
      scope: 'Single candidate cache states only; version comparisons are in the bounded gesture report.',
      coldOffFirstPaintMedianMs: median(coldOff.map(row => Number(row.firstMapPaintMs))),
      coldOnFirstPaintMedianMs: median(coldOn.map(row => Number(row.firstMapPaintMs))),
      warmNodeOnlyVsWireHydration: { nodeOnlyPaintMs: byRun('warm-node-only-r1').firstMapPaintMs,
        wirePaintMs: byRun('warm-node-plus-wire-r1').firstMapPaintMs,
        nodeOnlyRestBytes: byRun('warm-node-only-r1').responseBytes, wireRestBytes: byRun('warm-node-plus-wire-r1').responseBytes,
        nodeOnlyEstimatedCachePayloadBytes: byRun('warm-node-only-r1').estimatedCachePayloadBytes,
        plusWireEstimatedCachePayloadBytes: byRun('warm-node-plus-wire-r1').estimatedCachePayloadBytes,
        nodeOnlyHydrationMs: byRun('warm-node-only-r1').timeToHydratedMs, plusWireHydrationMs: byRun('warm-node-plus-wire-r1').timeToHydratedMs },
      dashedVsMutedGestureP95Ms: { dashed: (byRun('warm-dashed-700-r1').gesture as { frameGapP95Ms: number } | undefined)?.frameGapP95Ms ?? null,
        muted: (byRun('warm-muted-700-r1').gesture as { frameGapP95Ms: number } | undefined)?.frameGapP95Ms ?? null },
      styleSelectionToActualWireRedrawMs: warmWire.map(row => ({ run: row.run, ...(row.styleToRedraw as { latencyMs?: number } | undefined) })),
      styleSelectionToActualWireRedrawMedianMs: styleRedrawMedianMs,
      styleSelectionToActualWireRedrawUnder100ms: styleRedrawSamples.length === 5 && styleRedrawMedianMs !== null && styleRedrawMedianMs <= 100,
      releaseToVerifiedFinalDrawMs: warmWireGestures.map(gesture => gesture?.releaseToVerifiedFinalDrawMs ?? null),
      releaseToVerifiedFinalDrawMedianMs: releaseToFinalDrawSamples.length === 5 ? median(releaseToFinalDrawSamples) : null,
      releaseToFinalDrawWithinPrior700msWindow: warmWireGestures.map(gesture => gesture?.releaseToFinalDrawWithinOld700ms ?? null),
      longTaskSummary: { count: rows.reduce((sum, row) => sum + Number(row.longTaskCount ?? 0), 0),
        maxPerRun: Math.max(0, ...rows.map(row => Number(row.longTaskCount ?? 0))),
        maxDurationMs: Math.max(0, ...rows.flatMap(row => (row.longTasks as Array<{ durationMs: number }> | undefined ?? []).map(task => task.durationMs))) },
      retainedRouteSearchLimits: routeSearchLimitProbe,
      arrange450: arrangeProbe ?? null,
      absolute33msBudget: { thresholdMs: 33.3, passed: candidateGestureP95 !== null && candidateGestureP95 <= 33.3,
        note: 'Diagnostic only; §6 requires p95 comparison to the same-device baseline, not an absolute 33.3ms threshold.' },
      resourceRegressionHotspots: rows.map(row => ({ run: row.run, requestCount: row.requestCount, responseBytes: row.responseBytes,
        maxConcurrentRequests: row.maxConcurrentRequests, maxStartsPerRollingSecond: row.maxStartsPerRollingSecond,
        requestTokenBucketCompliant: row.requestTokenBucketCompliant,
        topPaths: row.requestHotspots, slowestRequest: row.slowestRequest }))
    },
    defaultGate: { scope: 'Cache only; run test/konva-rollout.ts with both reports for rollout', enabled: gateEnabled, checks: gateChecks, coldCacheOffGestureP95Ms: baselineGestureP95, warmWireGestureP95Ms: candidateGestureP95,
      failedChecks: Object.entries(gateChecks).filter(([, pass]) => !pass).map(([name]) => name),
      absolute33msBudgetPassed: candidateGestureP95 !== null && candidateGestureP95 <= 33.3,
      rule: 'Enable only after >=5 paired same-device cold off/on runs; no cold first-paint regression; equal cold REST starts; warm 450/700 gesture p95 no worse than cold p95; cached paint before first REST response; <=4 concurrent and 4-token/250ms-refill request pacing; no remote owner requests on warm startup; zero post-hydration draw ops in 700ms; IDB read <=120ms; complete bounded warm hydration; logical payload <= the 8MiB observation-storage cap.' },
    section6PerformanceExtension: { styleSelectionToActualWireRedrawMedianMs: styleRedrawMedianMs,
      samples: styleRedrawSamples.length, targetMs: 100,
      arrangeStableGeometryMs: arrangeProbe?.elapsedMs ?? null,
      routeSearchLimitProbe: routeSearchLimitProbe,
      passed: styleRedrawSamples.length === 5 && styleRedrawMedianMs !== null && styleRedrawMedianMs <= 100 &&
        scenarioFailures.every(failure => failure.check !== 'style selection is disjoint from measured idle window') }
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  expect(rows).toHaveLength(19);
  expect(gateEnabled, `Relative §6 gate failed: ${Object.entries(gateChecks).filter(([, pass]) => !pass).map(([name]) => name).join(', ')}`).toBe(true);
});

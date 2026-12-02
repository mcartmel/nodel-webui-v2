import { expect, test, type Page } from '@playwright/test';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import { build, createServer, type ViteDevServer } from 'vite';
import type * as Adapter from '../src/experiments/konva-canvas/remembered-map-adapter';
import type * as Model from '../src/experiments/konva-canvas/remembered-map-model';
import type * as Store from '../src/experiments/konva-canvas/remembered-map-store';

// Quantitative local Chromium harness for §6. All REST is loopback-routed and
// deterministic; the browser profile contains the same seeded IDB for each
// matching comparison. This is deliberately separate from functional tests.
let vite: ViteDevServer;
let http: Server;
let origin: string;
const WIDTH = 1366, HEIGHT = 768;
const BUILT_ROOT = '/tmp/kilo/konva-remembered-perf-build';
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm'
};

test.beforeAll(async () => {
  // Serve the application from Vite's optimized production bundle. The source
  // middleware is exposed only for browser-side IDB fixture seeding helpers.
  await build({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', build: { outDir: BUILT_ROOT, emptyOutDir: true } });
  vite = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test', server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true, include: ['konva'] } });
  http = createHttpServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/src/')) {
      vite.middlewares(request, response, (error: unknown) => { if (error) response.writeHead(500).end('Source fixture transform failed'); });
      return;
    }
    const file = resolve(BUILT_ROOT, `.${pathname === '/' ? '/topology-canvas.html' : pathname}`);
    const relativeFile = relative(BUILT_ROOT, file);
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

async function seed(page: Page, path: string, cardCount: number, wireCount: number) {
  return page.evaluate(async ({ path, cardCount, wireCount }) => {
    const store = (window as unknown as Window & { rememberedPerfStore(path: string): Store.RememberedMapStore }).rememberedPerfStore(path);
    const previous = await store.read();
    if (previous.observations || previous.layout) {
      const cleared = await store.clear(previous.revision!);
      if (cleared.status !== 'committed') throw new Error(`IDB reset failed: ${cleared.status}`);
    }
    const clean = await store.read();
    const cards = Array.from({ length: cardCount }, (_, i) => ({ key: `simple:node${i}`, name: `Node${i}`, lastSeenAt: 1_700_000_000_000 }));
    const assignments: Model.RememberedAssignment[] = Array.from({ length: wireCount }, (_, i) => ({ ownerKey: cards[i % cardCount]!.key,
      kind: i % 2 ? 'action' : 'event', alias: `Alias${i}`, targetKey: cards[(i + 1) % cardCount]!.key, endpoint: `Port${i}` }));
    const positions = new Map(cards.map((row, i) => [row.key, {
      x: i < 8 ? 70 + i % 4 * 320 : 5000 + (i - 8) * 365,
      y: i < 8 ? 150 + Math.floor(i / 4) * 200 : 5000 + i * 230,
      pinned: true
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
  }, { path, cardCount, wireCount });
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
    const stage = (window as unknown as Window & { Konva?: { stages?: Stage[] } }).Konva?.stages?.[0];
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
      idb: Array<{ mode: string; start: number; durationMs: number }>; drawOps: number; active: boolean; firstPaintProof?: PaintProof };
    const browserWindow = window as unknown as Window & { rememberedPerf: Probe };
    const probe: Probe = browserWindow.rememberedPerf = { net: [], frames: [], frameTimes: [], idb: [], drawOps: 0, active: false };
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
    const sampleFirstPaint = () => {
      const atMs = perf.now();
      const app = window as unknown as Window & { Konva?: { stages?: Array<{
        find(selector: string): Array<{ id(): string; getClientRect(config?: { relativeTo?: unknown }): { x: number; y: number; width: number; height: number } }>;
        findOne(selector: string): { getNativeCanvasElement(): HTMLCanvasElement } | undefined;
        x(): number; y(): number; scaleX(): number; scaleY(): number; width(): number; height(): number;
      }> } };
      try {
        const stage = app.Konva?.stages?.[0];
        if (!stage) throw new Error('Konva stage unavailable at first populated draw');
        const container = document.querySelector('.canvas-stage')?.getBoundingClientRect();
        if (!container) throw new Error('Canvas viewport unavailable at first populated draw');
        const visibleCardIds = stage.find('.topology-card').filter(card => {
          const rect = card.getClientRect({ relativeTo: stage });
          const left = stage.x() + rect.x * stage.scaleX(), top = stage.y() + rect.y * stage.scaleY();
          return left < stage.width() && top < stage.height() && left + rect.width * stage.scaleX() > 0 && top + rect.height * stage.scaleY() > 0;
        }).map(card => card.id());
        const inkPixels = (selector: string) => {
          const canvas = stage.findOne(selector)?.getNativeCanvasElement();
          const context = canvas?.getContext('2d', { willReadFrequently: true });
          if (!canvas || !context || !canvas.width || !canvas.height) return { pixels: 0, width: canvas?.width ?? 0, height: canvas?.height ?? 0 };
          const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let pixels = 0;
          for (let i = 3; i < rgba.length; i += 4) if (rgba[i]! > 16) pixels++;
          return { pixels, width: canvas.width, height: canvas.height };
        };
        const cards = inkPixels('.cards'), wires = inkPixels('.wires'), sampledAtMs = perf.now();
        probe.firstPaintProof = { atMs, sampledAtMs, visibleCardIds, visibleCardCount: visibleCardIds.length,
          visibleWireShapes: stage.find('.topology-wire').length, cardInkPixels: cards.pixels, wireInkPixels: wires.pixels,
          canvas: { width: container.width, height: container.height } };
      } catch (error) {
        probe.firstPaintProof = { atMs, sampledAtMs: perf.now(), visibleCardIds: [], visibleCardCount: 0, visibleWireShapes: 0,
          cardInkPixels: 0, wireInkPixels: 0, canvas: { width: 0, height: 0 }, error: String(error) };
      }
    };
    const nativeMark = perf.mark.bind(perf);
    perf.mark = function(name: string, options?: PerformanceMarkOptions) {
      if (name === 'topology:first-map-painted') sampleFirstPaint();
      return nativeMark(name, options);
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
    await page.waitForFunction(() => performance.getEntriesByName('topology:first-map-painted').length > 0, { timeout: timeoutMs });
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
    }, expected, { timeout: 20_000 });
    hydrated = true;
  } catch { hydrated = false; }
  if (hydrated) await page.evaluate(() => performance.mark('harness:hydrated'));
  await page.waitForFunction(() => document.querySelector('[data-fixture-summary]')?.textContent?.includes('scheduler settled'), { timeout: 10_000 }).catch(() => undefined);
  await page.evaluate(() => {
    const w = window as unknown as Window & { rememberedPerf: { drawOps: number }; __drawOpsBeforeIdle: number };
    w.__drawOpsBeforeIdle = w.rememberedPerf.drawOps;
  });
  await page.waitForTimeout(700); // fixed idle window for redraw and memory sampling
  const metrics = await page.evaluate(({ run, expected, hydrated }) => {
    const entries = (name: string) => performance.getEntriesByName(name).map(e => e.startTime);
    const stage = (window as unknown as Window & { Konva?: { stages?: Array<{ find(selector: string): Array<{ id(): string; getChildren?(): unknown[] }> }> }; rememberedPerf: unknown }).Konva?.stages?.[0];
    const cards = stage?.find('.topology-card') ?? [], wires = stage?.find('.topology-wire') ?? [];
    const allChildren = (items: Array<{ getChildren?(): unknown[] }>) => items.reduce((n, item) => n + 1 + (item.getChildren?.().length ?? 0), 0);
    const p = (window as unknown as Window & { rememberedPerf: { net: Array<{ method: string; path: string; start: number; end: number; bytes: number }>; frames: number[]; frameTimes: number[]; idb: Array<{ mode: string; start: number; durationMs: number }>; drawOps: number; active: boolean; firstPaintProof?: { atMs: number; sampledAtMs: number; error?: string; visibleCardCount: number; visibleWireShapes: number; cardInkPixels: number; wireInkPixels: number } } }).rememberedPerf;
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
      visibleInkBeforeRestResponse: Boolean(firstPaintProof && firstRestResponseEnd !== null && firstPaintProof.atMs < firstRestResponseEnd),
      firstMapPaintAfterRequestStartMs: firstPaint !== null && firstRestStart !== null ? firstPaint - firstRestStart : null,
      firstPaintProof,
      firstMapMarkCount: paints.length, domContentLoadedMs: nav?.domContentLoadedEventEnd ?? null,
      hydratedWithin20s: hydrated && cards.length === expected.cards && wires.length === expected.wires,
      timeToHydratedMs: hydrated && firstPaint !== null ? performance.getEntriesByName('harness:hydrated')[0]?.startTime! - firstPaint : null,
      requestCount: p.net.length, requests: p.net, responseBytes: p.net.reduce((n, r) => n + r.bytes, 0),
      requestHotspots, slowestRequest, maxConcurrentRequests, maxStartsPerRollingSecond, requestTokenBucketCompliant,
      resources: resource.length, resourceTransferBytes: resource.reduce((n, r) => n + ((r as PerformanceResourceTiming).transferSize || 0), 0),
      cards: cards.length, wires: wires.length, shapeCount: allChildren([...cards, ...wires]),
      frameGapP95Ms: percentile(deltas, .95), frameSamples: deltas.length,
      idleFrameGapP95Ms: percentile(p.frameTimes.slice(1).map((value, i) => value - p.frameTimes[i]!), .95), idleFrames: p.frameTimes.length,
      idleDrawOpsIn700ms: p.drawOps - (window as unknown as Window & { __drawOpsBeforeIdle: number }).__drawOpsBeforeIdle,
      idbTransactions: p.idb, initialIdbReadMs: p.idb.find(tx => tx.mode === 'readonly')?.durationMs ?? null,
      idleRedraws: performance.getEntriesByName('topology:idle-redraw').length,
      heapUsedBytes: mem?.usedJSHeapSize ?? null, heapTotalBytes: mem?.totalJSHeapSize ?? null,
      marks: performance.getEntriesByType('mark').filter(e => e.name.startsWith('topology:') || e.name.startsWith('harness:')).map(e => ({ name: e.name, atMs: e.startTime })),
      summary: document.querySelector('[data-fixture-summary]')?.textContent ?? ''
    };
  }, { run, expected, hydrated });
  return { elapsedWallMs: Date.now() - navAt, ...metrics };
}

async function gesture(page: Page) {
  const before = await visibleSnapshot(page, { sampleInk: true });
  if (!before.targetId || !before.pointer || !before.position) throw new Error('No visible card geometry is available for a real drag');
  await page.evaluate(() => { const p = (window as unknown as Window & { rememberedPerf: { frames: number[]; active: boolean } }).rememberedPerf; p.frames.length = 0; p.active = true; });
  const started = performance.now();
  await page.mouse.move(before.pointer.x, before.pointer.y); await page.mouse.down();
  await page.mouse.move(before.pointer.x - 90, before.pointer.y - 55, { steps: 12 });
  const mid = await visibleSnapshot(page, { cardId: before.targetId });
  await page.mouse.up();
  const ended = performance.now();
  const after = await visibleSnapshot(page, { cardId: before.targetId, sampleInk: true });
  const frames = await page.evaluate(() => { const p = (window as unknown as Window & { rememberedPerf: { frames: number[]; active: boolean } }).rememberedPerf; p.active = false; return p.frames.slice(); });
  const gaps = frames.slice(1).map((t, i) => t - frames[i]!).sort((a, b) => a - b);
  const dx = mid.position && before.position ? mid.position.x - before.position.x : 0;
  const dy = mid.position && before.position ? mid.position.y - before.position.y : 0;
  return { durationMs: ended - started, frames: gaps.length, frameGapP95Ms: gaps.length ? gaps[Math.ceil(gaps.length * .95) - 1] : null,
    draggedCardId: before.targetId, visibleCardCountBefore: before.visibleCardCount, visibleCardCountDuring: mid.visibleCardCount,
    movedGeometryDuringGesture: Math.abs(dx) + Math.abs(dy) > 5, cardInkBefore: before.cardInkPixels, cardInkAfter: after.cardInkPixels,
    wireInkBefore: before.wireInkPixels, wireInkAfter: after.wireInkPixels };
}

test('remembered-map quantitative §6 performance matrix (1366x768)', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  const rows: Array<Record<string, unknown>> = [];
  const databasePath = '/topology-canvas.html';
  const profile = ['startup', 'warm'].find(name => name === process.env.KONVA_REMEMBERED_PROFILE);
  const reportPath = profile ? `/tmp/kilo/konva-remembered-${profile}-profile.json` : '/tmp/kilo/konva-remembered-map-perf.json';
  let currentScenario = 'setup';
  const scenarioFailures: Array<{ scenario: string; check: string; actual?: unknown }> = [];
  const check = (scenario: string, name: string, pass: boolean, actual?: unknown) => {
    if (!pass) scenarioFailures.push({ scenario, check: name, actual });
  };
  await mkdir('/tmp/kilo', { recursive: true });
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
      await writeFile(reportPath, `${JSON.stringify({ status: 'running', currentScenario, scenarioFailures, runs: rows }, null, 2)}\n`);
      let gestureResult: Awaited<ReturnType<typeof gesture>> | undefined;
      try {
        gestureResult = await gesture(page);
        (result as Record<string, unknown>).gesture = gestureResult;
      } catch (error) {
        (result as Record<string, unknown>).gestureFailure = String(error);
        scenarioFailures.push({ scenario: scenario.run, check: 'gesture capture', actual: String(error) });
      }
      await writeFile(reportPath, `${JSON.stringify({ status: 'running', currentScenario, scenarioFailures, runs: rows }, null, 2)}\n`);
      check(scenario.run, 'first-map mark', Number(result.firstMapPaintMs) > 0, result.firstMapPaintMs);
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
        }
      }
      await page.unrouteAll();
      // Terminate the page's writer epoch before replacing the next dataset.
      await page.goto(`${origin}/topology-canvas.html?nodes=0`);
    }
  } catch (error) {
    await writeFile(reportPath, `${JSON.stringify({ status: 'failed', failedScenario: currentScenario, failure: String(error), scenarioFailures, runs: rows }, null, 2)}\n`);
    throw error;
  } finally { await page.close(); }
  if (profile) {
    await writeFile(reportPath, `${JSON.stringify({ status: 'profile-only', scenarioFailures, runs: rows }, null, 2)}\n`);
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
    zeroWarmPostHydrationDrawOps: warmWire.every(row => row.idleDrawOpsIn700ms === 0),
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
      coldOffFirstPaintMedianMs: median(coldOff.map(row => Number(row.firstMapPaintMs))),
      coldOnFirstPaintMedianMs: median(coldOn.map(row => Number(row.firstMapPaintMs))),
      warmNodeOnlyVsWireHydration: { nodeOnlyPaintMs: byRun('warm-node-only-r1').firstMapPaintMs,
        wirePaintMs: byRun('warm-node-plus-wire-r1').firstMapPaintMs,
        nodeOnlyRestBytes: byRun('warm-node-only-r1').responseBytes, wireRestBytes: byRun('warm-node-plus-wire-r1').responseBytes,
        nodeOnlyEstimatedCachePayloadBytes: byRun('warm-node-only-r1').estimatedCachePayloadBytes,
        plusWireEstimatedCachePayloadBytes: byRun('warm-node-plus-wire-r1').estimatedCachePayloadBytes,
        nodeOnlyHydrationMs: byRun('warm-node-only-r1').timeToHydratedMs, plusWireHydrationMs: byRun('warm-node-plus-wire-r1').timeToHydratedMs },
      dashedVsMutedGestureP95Ms: { dashed: (byRun('warm-dashed-700-r1').gesture as { frameGapP95Ms: number }).frameGapP95Ms,
        muted: (byRun('warm-muted-700-r1').gesture as { frameGapP95Ms: number }).frameGapP95Ms },
      absolute33msBudget: { thresholdMs: 33.3, passed: candidateGestureP95 !== null && candidateGestureP95 <= 33.3,
        note: 'Diagnostic only; §6 requires p95 comparison to the same-device baseline, not an absolute 33.3ms threshold.' },
      resourceRegressionHotspots: rows.map(row => ({ run: row.run, requestCount: row.requestCount, responseBytes: row.responseBytes,
        maxConcurrentRequests: row.maxConcurrentRequests, maxStartsPerRollingSecond: row.maxStartsPerRollingSecond,
        requestTokenBucketCompliant: row.requestTokenBucketCompliant,
        topPaths: row.requestHotspots, slowestRequest: row.slowestRequest }))
    },
    defaultGate: { enabled: gateEnabled, checks: gateChecks, baselineGestureP95Ms: baselineGestureP95, candidateWarmWireGestureP95Ms: candidateGestureP95,
      failedChecks: Object.entries(gateChecks).filter(([, pass]) => !pass).map(([name]) => name),
      absolute33msBudgetPassed: candidateGestureP95 !== null && candidateGestureP95 <= 33.3,
      rule: 'Enable only after >=5 paired same-device cold off/on runs; no cold first-paint regression; equal cold REST starts; warm 450/700 gesture p95 no worse than cold p95; cached paint before first REST response; <=4 concurrent and 4-token/250ms-refill request pacing; no remote owner requests on warm startup; zero post-hydration draw ops in 700ms; IDB read <=120ms; complete bounded warm hydration; logical payload <= the 8MiB observation-storage cap.' }
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  expect(rows).toHaveLength(19);
  expect(gateEnabled, `Relative §6 gate failed: ${Object.entries(gateChecks).filter(([, pass]) => !pass).map(([name]) => name).join(', ')}`).toBe(true);
});

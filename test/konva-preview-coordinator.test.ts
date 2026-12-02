import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import {
  mergePreviewLocalInventory, startLocalPreview, startRememberedLocalPreview, type PreviewCache, type PreviewCallbacks, type PreviewRelease,
  type PreviewRenderer, type RememberedPreviewCallbacks, type RememberedPreviewRenderer
} from '../src/experiments/konva-canvas/preview-coordinator';
import { applyRemoteDiscovery, applyRemoteEnrichmentResult, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { createEnrichmentLimiter, type RemoteEnrichmentMeasurement, type RemoteEnrichmentTiming } from '../src/experiments/konva-canvas/remote-enrichment';
import { ownerFromName, type RemoteEnrichmentReaders } from '../src/experiments/konva-canvas/enrichment-transport';
import { RememberedScanEvidence } from '../src/experiments/konva-canvas/remembered-map-evidence';

const timing: RemoteEnrichmentTiming = {
  now: () => performance.now(), setTimer: (fn, delay) => window.setTimeout(fn, delay), clearTimer: window.clearTimeout.bind(window),
  requestFrame: (fn) => window.setTimeout(fn, 16), cancelFrame: (id) => window.clearTimeout(id)
};
const origin = 'https://remote.test';
const listing = (names: readonly string[]) => names.map((name) => ({ node: name, address: `${origin}/nodes/${name}/` }));
const localListing = (names: readonly string[]) => ({ nodes: Object.fromEntries(names.map((name) => [name, { name }])) });
const id = (name: string) => ownerFromName(name).id;
const response = (data: unknown) => Response.json(data);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

// Comparison-build latch; production's synchronous zero fallback is tested in the shell suite.
function makeLatch(budget = 1_500) {
  const listeners = new Set<() => void>();
  let reason: PreviewRelease | undefined;
  const released = vi.fn();
  const timer = window.setTimeout(() => latch.release('deadline'), budget);
  const latch = {
    get releaseReason() { return reason; },
    release(value: PreviewRelease) {
      if (reason) return;
      reason = value;
      window.clearTimeout(timer);
      released(value);
      for (const listener of listeners) listener();
    },
    onRelease(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }
  };
  return { latch, released };
}

function harness(budget?: number, shouldAttach = true) {
  const { latch, released } = makeLatch(budget);
  const limiter = createEnrichmentLimiter(timing);
  const measures: RemoteEnrichmentMeasurement[] = [];
  const callbacks = {
    progress: vi.fn<PreviewCallbacks['progress']>(), painted: vi.fn(), settled: vi.fn(), failed: vi.fn()
  };
  const run = startLocalPreview(latch, callbacks, { timing, limiter, measure: (item) => { measures.push(item); } });
  let graph: LocalGraph | undefined;
  let onDraw: (() => void) | undefined;
  const mount = vi.fn<PreviewRenderer['mount']>((accepted, drawn) => { graph = accepted; onDraw = drawn; return true; });
  const patch = vi.fn<PreviewRenderer['patch']>((batch) => {
    if (batch.localSnapshot) mergePreviewLocalInventory(graph!, batch.localSnapshot);
    for (const discovery of batch.discoveries) applyRemoteDiscovery(graph!, discovery);
    for (const result of batch.results) applyRemoteEnrichmentResult(graph!, result);
  });
  const attach = () => run.attach({ connected: ({ connections }) => connections.size > 0, mount, patch });
  if (shouldAttach) attach();
  return { latch, released, run, measures, limiter, callbacks, mount, patch, attach,
    graph: () => graph!, draw: () => onDraw?.(), starts: () => measures.filter(({ event }) => event === 'start') };
}

const savedMap = {
  observations: {
    cards: [
      { key: ownerFromName('Root').key, name: 'ROOT', lastSeenAt: 42 },
      { key: ownerFromName('History').key, name: 'History', lastSeenAt: 42 }
    ],
    assignments: [{ ownerKey: ownerFromName('Root').key, kind: 'event', alias: 'seen',
      targetKey: ownerFromName('History').key, endpoint: 'ready' }]
  },
  layout: { cards: new Map([[ownerFromName('History').key, { x: 14, y: 22, pinned: true }]]), camera: { cx: 9, cy: 7, scale: 1 } }
} satisfies PreviewCache;

function rememberedHarness({ budget = 1_500, shouldAttach = true,
  readCache, readers }: { budget?: number; shouldAttach?: boolean; readCache?: (signal: AbortSignal) => Promise<PreviewCache | undefined>;
    readers?: RemoteEnrichmentReaders } = {}) {
  const storage = deferred<PreviewCache | undefined>();
  const read = vi.fn(readCache ?? (() => storage.promise));
  const { latch, released } = makeLatch(budget);
  const trace: string[] = [];
  const callbacks = {
    progress: vi.fn<PreviewCallbacks['progress']>(),
    painted: vi.fn<RememberedPreviewCallbacks['painted']>(() => { trace.push('painted'); }),
    settled: vi.fn<RememberedPreviewCallbacks['settled']>((empty) => { trace.push(`settled:${empty}`); }),
    failed: vi.fn(), cacheFailed: vi.fn()
  };
  const run = startRememberedLocalPreview(latch, callbacks, { timing, limiter: createEnrichmentLimiter(timing), readCache: read, ...(readers ? { readers } : {}) });
  let graph: LocalGraph | undefined;
  let onDraw: (() => void) | undefined;
  let nodesAtHandoff: string[] | undefined;
  let wiresAtHandoff: number | undefined;
  const renderer = {
    connected: ({ connections }) => connections.size > 0,
    mountLive: vi.fn<RememberedPreviewRenderer['mountLive']>((accepted, drawn) => {
      trace.push('mount-live'); graph = accepted; onDraw = drawn; return true;
    }),
    mountCached: vi.fn<RememberedPreviewRenderer['mountCached']>((_historical, drawn) => {
      trace.push('mount-cache'); onDraw = drawn; return true;
    }),
    catchUp: vi.fn<RememberedPreviewRenderer['catchUp']>((accepted) => {
      trace.push('catch-up'); graph = accepted;
      nodesAtHandoff = [...accepted.nodes.keys()]; wiresAtHandoff = accepted.connections.size;
    }),
    addHistory: vi.fn<RememberedPreviewRenderer['addHistory']>(() => { trace.push('add-history'); }),
    patch: vi.fn<RememberedPreviewRenderer['patch']>((batch) => {
      trace.push('patch');
      if (batch.localSnapshot) mergePreviewLocalInventory(graph!, batch.localSnapshot);
      for (const discovery of batch.discoveries) applyRemoteDiscovery(graph!, discovery);
      for (const result of batch.results) applyRemoteEnrichmentResult(graph!, result);
    })
  } satisfies RememberedPreviewRenderer;
  const attach = () => run.attach(renderer);
  if (shouldAttach) attach();
  return { storage, read, released, trace, callbacks, run, renderer, attach, draw: () => onDraw?.(), graph: () => graph!,
    handoff: () => ({ nodes: nodesAtHandoff, wires: wiresAtHandoff }) };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('single-generation local preview', () => {
  it('starts GET and POST together and first mounts a local event wire while only POST is held', async () => {
    const http = deferred<Response>();
    const local = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url) === '/REST') return local.promise;
      if (String(url).endsWith('/REST/nodeURLs')) return http.promise;
      if (String(url).includes('/Subscriber/')) return response({ events: { ready: { node: 'Publisher', event: 'ready' } } });
      return response({});
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness();
    await advance(1);
    expect(test.starts().map(({ operation }) => operation)).toEqual(['local-inventory', 'inventory']);
    expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST']);
    local.resolve(response(localListing(['Subscriber', 'Publisher'])));
    await advance(100);
    expect(test.released).toHaveBeenCalledExactlyOnceWith('local-connected');
    expect(test.mount).toHaveBeenCalledTimes(1);
    expect(test.graph().ports.get([...test.graph().connections.values()][0]!.fromPortId)?.nodeId).toBe(id('Publisher'));
    expect(test.callbacks.painted).not.toHaveBeenCalled();
    expect(test.callbacks.settled).not.toHaveBeenCalled();
    expect(test.limiter.active).toBe(1);
    test.draw();
    expect(test.callbacks.painted).toHaveBeenCalledTimes(1);
    http.resolve(response(listing(['Subscriber', 'New'])));
    await advance(1_000);
    expect(test.graph().nodes.get(id('Subscriber'))?.origin).toBe('local');
    expect(test.graph().nodes.has(id('New'))).toBe(true);
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.results).map(({ owner }) => owner.id)).toEqual([id('New')]);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false);
    expect(test.mount).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/Subscriber/'))).toHaveLength(1);
  });

  it.each(['show-now', 'deadline'] as const)('latches %s before data and before asynchronous renderer attachment', async (reason) => {
    const http = deferred<Response>();
    const local = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (url) => String(url) === '/REST' ? local.promise : http.promise));
    const test = harness(1_500, false);
    if (reason === 'show-now') test.latch.release('show-now');
    await advance(1_500);
    expect(test.released).toHaveBeenCalledExactlyOnceWith(reason);
    expect(test.mount).not.toHaveBeenCalled();
    local.resolve(response(localListing([])));
    http.resolve(response([{ node: 'NoRoute' }]));
    await advance(20);
    expect(test.mount).not.toHaveBeenCalled();
    test.attach();
    test.attach();
    expect(test.mount).toHaveBeenCalledTimes(1);
    expect(test.graph().nodes.has(id('NoRoute'))).toBe(true);
    test.draw();
    test.draw();
    expect(test.callbacks.painted).toHaveBeenCalledTimes(1);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('publishes advertisement names while local membership is pending but only reads from the verified authority', async () => {
    const local = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url) === '/REST') return local.promise;
      if (String(url).endsWith('/REST/nodeURLs')) return response(listing(['Studio', 'Remote']));
      return response({});
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(40);
    const studio = test.graph().nodes.get(id('Studio'));
    expect(studio?.origin).toBe('referenced');
    expect(fetcher).toHaveBeenCalledTimes(2);
    local.resolve(response(localListing(['Studio'])));
    await advance(600);
    expect(test.graph().nodes.get(id('Studio'))).toBe(studio);
    expect(studio).toMatchObject({ origin: 'local', localPathName: 'Studio', bindingsRead: 'read' });
    expect(fetcher.mock.calls.slice(2).map(([url, init]) => [String(url), init?.credentials])).toEqual([
      [`${window.location.origin}/nodes/Studio/REST/remote`, 'same-origin'], [`${origin}/nodes/Remote/REST/remote`, 'omit']
    ]);
    expect(test.released).toHaveBeenCalledExactlyOnceWith('deadline');
    expect(test.mount).toHaveBeenCalledTimes(1);
  });

  it('does not use local-connected while another local priority owner is outstanding', async () => {
    const pendingLocal = deferred<Response>();
    const http = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root', 'Other']));
      if (url.endsWith('/REST/nodeURLs')) return http.promise;
      if (url.includes('/Other/')) return pendingLocal.promise;
      return response({ actions: { start: { node: 'Other', action: 'start' } } });
    }));
    const test = harness();
    await advance(100);
    expect(test.callbacks.progress.mock.lastCall?.[0].connections.size).toBe(1);
    expect(test.released).not.toHaveBeenCalled();
    pendingLocal.resolve(response({}));
    await advance(40);
    expect(test.released).toHaveBeenCalledExactlyOnceWith('local-connected');
    expect(test.limiter.active).toBe(1);
  });

  it('revokes exact-first host provenance when bulk discovery adds a second host, before the owner read settles', async () => {
    const bulk = deferred<Response>();
    const read = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return bulk.promise;
      if (url.includes('/Root/')) return response({ events: { ready: { node: 'Target', event: 'ready' } } });
      if (url.endsWith('/REST/nodeURLsForNode')) return response(listing(['Target']));
      return read.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(150);
    const target = test.graph().nodes.get(id('Target'));
    expect(target?.hostEvidence).toBe('remote.test');
    expect(test.starts().filter(({ operation }) => operation === 'remote-read')).toHaveLength(0);

    bulk.resolve(response([{ node: 'Target', address: 'https://second.test/nodes/Target/' }]));
    await advance(150);
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.discoveries)).toContainEqual(expect.objectContaining({ hostEvidence: null }));
    expect(target).not.toHaveProperty('hostEvidence');
    expect(test.starts().filter(({ operation }) => operation === 'remote-read')).toHaveLength(1);

    read.resolve(response({}));
    await advance(150);
    expect(target).not.toHaveProperty('hostEvidence');
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.results).filter(({ owner }) => owner.id === id('Target'))).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it.each([false, true])('looks up a direct event owner while POST is held and honors subsequent path conflicts (%s)', async (conflict) => {
    const bulk = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, request) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return bulk.promise;
      if (url.includes('/Root/')) return response({ events: { ready: { node: 'Target', event: 'ready' } } });
      if (url.endsWith('/REST/nodeURLsForNode')) {
        expect(JSON.parse(String(request?.body))).toEqual({ name: 'Target' });
        return response(listing(['Target']));
      }
      return response({});
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(150);
    expect(test.starts().filter(({ operation }) => operation === 'lookup')).toHaveLength(1);
    expect(test.starts().filter(({ operation }) => operation === 'remote-read')).toHaveLength(0);
    bulk.resolve(response(conflict ? [...listing(['Target']), { node: 'Different', address: `${origin}/nodes/Target/` }] : listing(['Target'])));
    await advance(300);
    expect(test.starts().filter(({ operation }) => operation === 'lookup')).toHaveLength(1);
    expect(test.starts().filter(({ operation }) => operation === 'remote-read')).toHaveLength(conflict ? 0 : 1);
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.results).filter(({ owner }) => owner.id === id('Target'))).toHaveLength(1);
    expect(test.graph().nodes.get(id('Target'))?.lookupState).toBe(conflict ? 'blocked' : 'found');
  });

  it.each([
    [localListing([]), [], 'confirmed'],
    [null, null, 'unavailable'],
    [{ nodes: { bad: false } }, [], 'incomplete']
  ] as const)('distinguishes terminal empty evidence (%s)', async (local, remote, status) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (url) => response(String(url) === '/REST' ? local : remote)));
    const test = harness();
    await advance(100);
    expect(test.released).toHaveBeenCalledExactlyOnceWith('priority-settled');
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(status);
    expect(test.mount).not.toHaveBeenCalled();
    expect(test.callbacks.painted).not.toHaveBeenCalled();
  });

  it('retains all physical reservations and never replans or replays an accepted result across BFCache', async () => {
    const http = deferred<Response>();
    const bob = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url) === '/REST') return response(localListing(['Alice', 'Bob']));
      if (String(url).endsWith('/REST/nodeURLs')) return http.promise;
      if (String(url).includes('/Bob/')) return bob.promise;
      return response({ actions: { start: { node: 'Bob', action: 'start' } } });
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(20);
    test.draw();
    const original = test.graph();
    test.run.freeze();
    expect(test.limiter.active).toBe(2);
    http.resolve(response(listing(['New'])));
    bob.resolve(response({}));
    await advance(50);
    expect(test.limiter.active).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(4);
    test.run.resume();
    await advance(500);
    expect(test.graph()).toBe(original);
    expect(test.mount).toHaveBeenCalledTimes(1);
    expect(test.callbacks.painted).toHaveBeenCalledTimes(1);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/Bob/'))).toHaveLength(1);
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.results).filter(({ owner }) => owner.id === id('Bob'))).toHaveLength(1);
  });

  it('prioritizes configured event owners by shortest hop, caps the priority window at eight, and keeps normal work draining', async () => {
    const names = ['AOld', ...Array.from({ length: 10 }, (_, i) => `Normal${i}`), 'P1', 'P2', 'P3', 'P4', 'Large'];
    const http = deferred<Response>();
    const bindings: Record<string, NodelRemoteBindings> = {
      Root: { events: { listening: { node: 'P1', event: 'ready' } }, actions: { chain: { node: 'Large', action: 'go' } } },
      P1: { events: { late: { node: 'P2', event: 'ready' }, cycle: { node: 'Root', event: 'ready' } } },
      P2: { actions: { hop: { node: 'P3', action: 'go' } } }, P3: { actions: { hop: { node: 'P4', action: 'go' } } },
      Large: { actions: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`n${i}`, { node: `Normal${i}`, action: 'go' }])) }
    };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return http.promise;
      return response(bindings[url.split('/').at(-3)!] ?? {});
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness();
    await advance(100);
    http.resolve(response(listing(names)));
    await advance(5_000);
    await test.run.idle;
    const reads = test.starts().filter(({ operation }) => operation.endsWith('-read'));
    const ids = reads.map(({ ownerId }) => ownerId);
    expect(ids.slice(0, 4)).toEqual([id('Root'), id('Large'), id('AOld'), id('P1')]);
    expect(test.starts().find(({ ownerId }) => ownerId === id('AOld'))?.dispatch).toBe('reserved');
    expect(ids.indexOf(id('P2'))).toBeLessThan(ids.indexOf(id('P4')));
    expect(new Set(test.starts().filter(({ dispatch }) => dispatch === 'priority').map(({ ownerId }) => ownerId)).size).toBe(8);
    expect(new Set(ids).size).toBe(names.length + 1);
    expect(reads).toHaveLength(names.length + 1);
  });

  it('propagates a shorter incoming event reference through an inspected owner without reading it again', async () => {
    const http = deferred<Response>();
    const heldB = deferred<Response>();
    const bindings: Record<string, NodelRemoteBindings> = {
      Root: { actions: { toA: { node: 'A', action: 'go' }, toB: { node: 'B', action: 'go' } } },
      A: { actions: { next: { node: 'C', action: 'go' } } },
      C: { actions: { next: { node: 'D', action: 'go' } } },
      D: { actions: { next: { node: 'E', action: 'go' } } }
    };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, request) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return http.promise;
      if (url.endsWith('/REST/nodeURLsForNode')) return response(listing([JSON.parse(String(request?.body)).name as string]));
      const name = url.split('/').at(-3)!;
      return name === 'B' ? heldB.promise : response(bindings[name] ?? {});
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness();
    await advance(100);
    http.resolve(response(listing(['A', 'B', 'C'])));
    for (let i = 0; i < 80 && !test.measures.some(({ event, operation, ownerId }) =>
      event === 'settle' && operation === 'remote-read' && ownerId === id('D')); i += 1) await advance(25);
    expect(test.starts().find(({ ownerId }) => ownerId === id('D'))).toMatchObject({ operation: 'lookup', referenceDistance: 3 });
    expect(test.starts().some(({ ownerId }) => ownerId === id('E'))).toBe(false);
    heldB.resolve(response({ events: { closer: { node: 'D', event: 'ready' } } }));
    await advance(1_000);
    expect(test.starts().find(({ ownerId }) => ownerId === id('E'))).toMatchObject({ referenceDistance: 3 });
    expect(test.starts().filter(({ ownerId, operation }) => ownerId === id('D') && operation === 'remote-read')).toHaveLength(1);
  });

  it('allows eligible anonymous reads after a local inventory timeout without releasing its physical slot', async () => {
    const stalledLocal = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return stalledLocal.promise;
      if (url.endsWith('/REST/nodeURLs')) return response(listing(['Remote']));
      return response({});
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(2_999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await advance(40);
    expect(fetcher.mock.calls[2]).toMatchObject([`${origin}/nodes/Remote/REST/remote`, { credentials: 'omit' }]);
    expect(test.limiter.active).toBe(1);
    expect(test.callbacks.settled).not.toHaveBeenCalled();
    stalledLocal.resolve(response(localListing(['Remote'])));
    await advance(50);
    test.draw();
    expect(test.graph().nodes.get(id('Remote'))?.origin).toBe('referenced');
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('invalidates renderer and model callbacks on true source exit without returning physical leases early', async () => {
    const http = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return http.promise;
      return response({});
    }));
    const test = harness(0);
    await advance(40);
    expect(test.mount).toHaveBeenCalledTimes(1);
    const accepted = test.callbacks.progress.mock.calls.length;
    test.run.cancel();
    test.draw();
    test.run.resume();
    expect(test.limiter.active).toBe(1);
    expect(test.callbacks.painted).not.toHaveBeenCalled();
    http.resolve(response(listing(['NeverPainted'])));
    await advance(50);
    await test.run.idle;
    expect(test.limiter.active).toBe(0);
    expect(test.callbacks.progress).toHaveBeenCalledTimes(accepted);
    expect(test.graph().nodes.has(id('NeverPainted'))).toBe(false);
  });
});

describe('remembered preview ordering contract', () => {
  it.each([true, false])('requires start-to-finish evidence and retains pre-handoff conflict=%s', async (conflict) => {
    const tail = deferred<NodelRemoteBindings>();
    const roots = ['Alpha', 'Beta'].map((name) => ownerFromName(name));
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response(localListing([]))));
    const test = rememberedHarness({ shouldAttach: false, readers: {
      inventory: () => Promise.resolve({ advertisements: roots.map((owner) => ({ owner, advertised: true,
        issues: conflict && owner.name === 'Alpha' ? ['identity-conflict'] : [], routes: [{ url: `${origin}/${owner.name}`, origin }] })), rows: 2, discardedRows: 0 }),
      lookup: () => Promise.resolve({ advertised: false, issues: [], routes: [] }),
      read: (owner) => owner.name === 'Beta' ? tail.promise : Promise.resolve({})
    } });
    const late = new RememberedScanEvidence();
    await advance(100);
    expect(test.run.mounted).toBe(false);
    expect(test.callbacks.progress.mock.calls.flatMap(([, batch]) => batch.results)).toMatchObject([
      { owner: roots[0], issues: conflict ? ['identity-conflict'] : [], outcome: 'read' }
    ]);
    test.callbacks.progress.mockImplementation((graph, batch) => late.update(graph, batch));
    test.attach();
    expect(test.renderer.mountLive).toHaveBeenCalledOnce();
    tail.resolve({});
    await advance(100);
    const terminal = test.callbacks.progress.mock.lastCall!;
    expect(test.run.mounted).toBe(true);
    expect(terminal[1]).toMatchObject({ finish: 'complete', counts: { pending: 0, read: 2, unresolved: 0 }, results: [{ owner: roots[1], issues: [] }] });
    const historical = ownerFromName('Historical').key;
    expect(late.eligibility(historical)).toBe('incomplete');
    expect(late.permit(historical)).toBeUndefined();
    const { scan } = test.run;
    const permit = scan.permit(historical);
    expect(permit?.check() ?? false).toBe(!conflict);
    test.run.freeze();
    expect(scan.permit(historical)).toBeUndefined();
    test.run.resume();
    expect(scan.eligibility(historical)).toBe(conflict ? 'incomplete' : 'eligible');
    expect(permit?.check() ?? false).toBe(false);
    test.run.cancel();
    expect(scan.permit(historical)).toBeUndefined();
  });
  it('paints cache before either REST response, catches up already accepted wires once, then streams later batches', async () => {
    const local = deferred<Response>();
    const remote = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return local.promise;
      if (url.endsWith('/REST/nodeURLs')) return remote.promise;
      if (url.includes('/Root/')) return response({ actions: { send: { node: 'Peer', action: 'go' } } });
      return response({});
    });
    vi.stubGlobal('fetch', fetcher);
    const test = rememberedHarness();
    await advance(1);
    expect(test.read).toHaveBeenCalledExactlyOnceWith(test.run.signal);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${window.location.origin}/REST/nodeURLs`]);
    test.storage.resolve(savedMap);
    await advance(1);
    expect(test.released).toHaveBeenCalledExactlyOnceWith('cache-ready');
    expect(test.renderer.mountCached).toHaveBeenCalledExactlyOnceWith(savedMap, expect.any(Function));
    expect(test.trace).toEqual(['mount-cache']);
    test.draw();
    test.draw();
    expect(test.trace).toEqual(['mount-cache', 'painted']);

    local.resolve(response(localListing(['Root', 'Peer'])));
    await advance(250);
    expect(test.handoff()).toEqual({ nodes: [id('Peer'), id('Root')], wires: 1 });
    expect(test.renderer.patch.mock.calls.flatMap(([batch]) => batch.results)).toEqual([]);
    expect(test.renderer.patch.mock.calls.some(([batch]) => batch.localSnapshot)).toBe(false);
    expect(test.graph().nodes.get(id('Root'))).toMatchObject({ name: 'Root', origin: 'local', bindingsRead: 'read' });
    remote.resolve(response(listing(['Late'])));
    await advance(500);
    expect(test.renderer.catchUp).toHaveBeenCalledTimes(1);
    expect(test.renderer.mountLive).not.toHaveBeenCalled();
    expect(test.renderer.addHistory).not.toHaveBeenCalled();
    expect(test.renderer.patch.mock.calls.flatMap(([batch]) => batch.results).map(({ owner }) => owner.id)).toEqual([id('Late')]);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false, 'settled');
    expect(test.callbacks.progress.mock.lastCall?.[0]).toBe(test.graph());
    expect(test.graph().nodes.has(id('Late'))).toBe(true);
    expect(test.graph().nodes.has(id('History'))).toBe(false);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${window.location.origin}/REST/nodeURLs`,
      `${window.location.origin}/nodes/Peer/REST/remote`, `${window.location.origin}/nodes/Root/REST/remote`, `${origin}/nodes/Late/REST/remote`]);
  });

  it('mounts and settles live data without waiting for late cache, then delivers history but no camera', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      return response(url === '/REST' ? localListing(['Root']) : url.endsWith('/REST/nodeURLs') ? [] : {});
    }));
    const test = rememberedHarness({ budget: 0 });
    await advance(250);
    expect(test.renderer.mountLive).toHaveBeenCalledExactlyOnceWith(test.graph(), expect.any(Function), undefined);
    test.draw();
    expect(test.callbacks.painted).toHaveBeenCalledExactlyOnceWith('live');
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false, 'settled');
    const beforeCache = [...test.trace];

    test.storage.resolve(savedMap);
    await advance(1);
    expect(test.trace).toEqual([...beforeCache, 'add-history']);
    expect(test.renderer.addHistory).toHaveBeenCalledExactlyOnceWith({ observations: savedMap.observations, pendingCards: savedMap.layout.cards });
    expect(test.renderer.catchUp).not.toHaveBeenCalled();
    expect(test.renderer.mountCached).not.toHaveBeenCalled();
    expect(test.graph().nodes.get(id('Root'))).toMatchObject({ name: 'Root', bindingsRead: 'read' });
    expect(test.graph().nodes.has(id('History'))).toBe(false);
  });

  it.each(['live', 'cache'] as const)('prefers live with initial restore when both are ready at attachment (%s buffered first)', async (first) => {
    const local = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      return url === '/REST' ? local.promise : response(url.endsWith('/REST/nodeURLs') ? [] : {});
    }));
    const test = rememberedHarness({ shouldAttach: false });
    const liveReady = () => local.resolve(response(localListing(['Root'])));
    const cacheReady = () => test.storage.resolve(savedMap);
    (first === 'cache' ? cacheReady : liveReady)();
    await advance(150);
    (first === 'cache' ? liveReady : cacheReady)();
    await advance(150);
    expect(test.trace).toEqual([]);

    test.attach();
    test.attach();
    test.draw();
    expect(test.renderer.mountLive).toHaveBeenCalledExactlyOnceWith(test.graph(), expect.any(Function), savedMap);
    expect(test.trace).toEqual(['mount-live', 'painted', 'settled:false']);
  });

  it.each(['sync', 'async'] as const)('reports %s cache failure without treating it as a renderer failure', async (kind) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      return response(url === '/REST' ? localListing(['Root']) : url.endsWith('/REST/nodeURLs') ? [] : {});
    }));
    const test = rememberedHarness(kind === 'sync' ? { readCache: () => { throw new Error('Storage blocked'); } } : {});
    if (kind === 'async') test.storage.reject(new Error('Storage blocked'));
    await advance(250);
    test.draw();
    expect(test.callbacks.cacheFailed).toHaveBeenCalledTimes(1);
    expect(test.callbacks.failed).not.toHaveBeenCalled();
    expect(test.trace).toEqual(['mount-live', 'painted', 'settled:false']);
    expect(test.run.signal.aborted).toBe(false);
  });

  it.each([
    [localListing([]), [], 'complete', 'known'],
    [null, null, 'failed', 'unknown'],
    [{ nodes: { bad: false } }, [], 'complete', 'limited']
  ] as const)('settles a cache-only canvas as nonempty while preserving terminal live evidence (%j)', async (local, remote, state, availability) => {
    const held = deferred<void>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      await held.promise;
      return response(String(url) === '/REST' ? local : remote);
    });
    vi.stubGlobal('fetch', fetcher);
    const test = rememberedHarness();
    test.storage.resolve(savedMap);
    await advance(1);
    held.resolve();
    await advance(100);
    expect(test.trace).toEqual(['mount-cache', 'catch-up']);
    expect(test.renderer.catchUp).toHaveBeenCalledExactlyOnceWith(test.graph(), expect.objectContaining({
      inventory: expect.objectContaining({ state, local: availability }), finish: 'complete'
    }));
    expect(test.graph().nodes.size).toBe(0);
    test.draw();
    expect(test.trace).toEqual(['mount-cache', 'catch-up', 'painted', 'settled:false']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not wait to settle an empty scan, and later cache paints without settling a second time', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (url) => response(String(url) === '/REST' ? localListing([]) : [])));
    const test = rememberedHarness();
    await advance(100);
    expect(test.trace).toEqual(['settled:confirmed']);

    test.storage.resolve(savedMap);
    await advance(1);
    test.draw();
    expect(test.trace).toEqual(['settled:confirmed', 'mount-cache', 'catch-up', 'painted']);
    expect(test.renderer.catchUp).toHaveBeenCalledExactlyOnceWith(test.graph(), expect.objectContaining({ finish: 'complete' }));
  });

  it('does not release or fabricate cards from saved placements without observations', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (url) => response(String(url) === '/REST' ? localListing([]) : [])));
    const test = rememberedHarness();
    test.storage.resolve({ layout: savedMap.layout, observations: { cards: [], assignments: [] } });
    await advance(100);
    expect(test.released).toHaveBeenCalledExactlyOnceWith('priority-settled');
    expect(test.trace).toEqual(['settled:confirmed']);
  });

  it('defers cache presentation and a frozen draw acknowledgement until resume', async () => {
    const held = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(() => held.promise));
    const test = rememberedHarness();
    test.run.freeze();
    test.storage.resolve(savedMap);
    await advance(40);
    expect(test.trace).toEqual([]);
    expect(test.released).not.toHaveBeenCalled();

    test.run.resume();
    expect(test.trace).toEqual(['mount-cache']);
    test.run.freeze();
    test.draw();
    expect(test.trace).toEqual(['mount-cache']);
    test.run.resume();
    test.draw();
    expect(test.trace).toEqual(['mount-cache', 'painted']);
    test.run.cancel();
  });

  it('hydrates late cache only once when a settled live view returns from freeze', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      return response(url === '/REST' ? localListing(['Root']) : url.endsWith('/REST/nodeURLs') ? [] : {});
    }));
    const test = rememberedHarness();
    await advance(250);
    test.draw();
    test.run.freeze();
    test.storage.resolve(savedMap);
    await advance(50);
    expect(test.trace).toEqual(['mount-live', 'painted', 'settled:false']);
    const graph = test.graph();

    test.run.resume();
    test.run.freeze();
    test.run.resume();
    expect(test.trace).toEqual(['mount-live', 'painted', 'settled:false', 'add-history']);
    expect(test.graph()).toBe(graph);
  });

  it.each(['resolved', 'rejected'] as const)('ignores %s cache from a cancelled generation, even after attempted resume', async (outcome) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (url) => response(String(url) === '/REST' ? localListing([]) : [])));
    const obsolete = rememberedHarness();
    obsolete.run.freeze();
    obsolete.run.cancel();
    const current = rememberedHarness();
    if (outcome === 'resolved') obsolete.storage.resolve(savedMap);
    else obsolete.storage.reject(new Error('Obsolete storage error'));
    obsolete.run.resume();
    await advance(200);
    expect(obsolete.run.signal.aborted).toBe(true);
    expect(obsolete.trace).toEqual([]);
    expect(obsolete.callbacks.cacheFailed).not.toHaveBeenCalled();
    expect(obsolete.released).not.toHaveBeenCalled();
    expect(current.trace).toEqual(['settled:confirmed']);
  });

  it('does not publish a synchronous draw if mount reports failure', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response([])));
    const test = rememberedHarness();
    test.renderer.mountCached.mockImplementation((_value, drawn) => { drawn(); return false; });
    test.storage.resolve(savedMap);
    await advance(1);
    expect(test.callbacks.failed).toHaveBeenCalledTimes(1);
    expect(test.run.signal.aborted).toBe(true);
    expect(test.run.mounted).toBe(false);
    expect(test.trace).toEqual([]);
  });
});

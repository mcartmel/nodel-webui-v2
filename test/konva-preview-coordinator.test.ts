import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { captureBindingInvalidation } from '../src/data/binding-invalidation';
import { TopologyRefresh } from '../src/experiments/konva-canvas/topology-refresh';
import {
  mergePreviewLocalInventory, startLocalPreview, startRememberedLocalPreview, type PreviewCache, type PreviewCallbacks, type PreviewRefreshMount, type PreviewRelease,
  type PreviewRenderer, type RememberedPreviewCallbacks, type RememberedPreviewRenderer
} from '../src/experiments/konva-canvas/preview-coordinator';
import { applyRemoteDiscovery, applyRemoteEnrichmentResult, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { createEnrichmentLimiter, type RemoteEnrichmentMeasurement, type RemoteEnrichmentTiming } from '../src/experiments/konva-canvas/remote-enrichment';
import { ownerFromName, type RemoteEnrichmentReaders } from '../src/experiments/konva-canvas/enrichment-transport';
import { rememberedOwnerEvidence, RememberedScanEvidence } from '../src/experiments/konva-canvas/remembered-map-evidence';
import { RememberedOverlay, type RememberedOverlayChange } from '../src/experiments/konva-canvas/remembered-map-overlay';
import { assignmentKey } from '../src/experiments/konva-canvas/remembered-map-model';

const timing: RemoteEnrichmentTiming = {
  now: () => performance.now(), setTimer: (fn, delay) => window.setTimeout(fn, delay), clearTimer: window.clearTimeout.bind(window),
  requestFrame: (fn) => window.setTimeout(fn, 16), cancelFrame: (id) => window.clearTimeout(id)
};
const origin = 'https://remote.test';
const listing = (names: readonly string[]) => names.map((name) => ({ node: name, address: `${origin}/nodes/${name}/` }));
const localListing = (names: readonly string[]) => ({ nodes: Object.fromEntries(names.map((name) => [name, { name }])) });
const id = (name: string) => ownerFromName(name).id;
const response = (data: unknown) => Response.json(data);
const emptyBindings = { actions: {}, events: {} };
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

function rememberedHarness({ budget = 1_500, shouldAttach = true, readCache, readers, acceptStartupOwner, startupRemoval }: {
  budget?: number; shouldAttach?: boolean; readCache?: (signal: AbortSignal) => Promise<PreviewCache | undefined>;
  readers?: RemoteEnrichmentReaders; acceptStartupOwner?: PreviewCallbacks['acceptStartupOwner'];
  startupRemoval?: NonNullable<Parameters<typeof startRememberedLocalPreview>[2]['startupRemoval']>;
} = {}) {
  const storage = deferred<PreviewCache | undefined>();
  const read = vi.fn(readCache ?? (() => storage.promise));
  const { latch, released } = makeLatch(budget);
  const trace: string[] = [];
  const callbacks = {
    awaitStartupReplacement: true,
    progress: vi.fn<PreviewCallbacks['progress']>(),
    painted: vi.fn<RememberedPreviewCallbacks['painted']>(() => { trace.push('painted'); }),
    settled: vi.fn<RememberedPreviewCallbacks['settled']>((empty) => { trace.push(`settled:${empty}`); }),
    failed: vi.fn(), cacheFailed: vi.fn(), ...(acceptStartupOwner ? { acceptStartupOwner } : {})
  };
  const accepted = vi.fn<PreviewCallbacks['progress']>();
  const run = startRememberedLocalPreview(latch, callbacks, { timing, limiter: createEnrichmentLimiter(timing), readCache: read, accepted,
    ...(readers ? { createReaders: () => readers } : {}), ...(startupRemoval ? { startupRemoval } : {}) });
  let graph: LocalGraph | undefined;
  let onDraw: (() => void) | undefined;
  let refreshMount: PreviewRefreshMount | undefined;
  let nodesAtHandoff: string[] | undefined;
  let wiresAtHandoff: number | undefined;
  const renderer = {
    connected: ({ connections }) => connections.size > 0,
    setRefreshMount(mount) { refreshMount = mount; },
    mountLive: vi.fn<RememberedPreviewRenderer['mountLive']>((accepted, drawn) => {
      trace.push('mount-live'); graph = accepted; onDraw = drawn; return true;
    }),
    mountCached: vi.fn<RememberedPreviewRenderer['mountCached']>((_historical, drawn) => {
      trace.push('mount-cache'); onDraw = drawn; return true;
    }),
    catchUp: vi.fn<RememberedPreviewRenderer['catchUp']>((accepted, _status, options) => {
      trace.push('catch-up'); graph = accepted;
      nodesAtHandoff = [...accepted.nodes.keys()]; wiresAtHandoff = accepted.connections.size;
      options.applied();
    }),
    addHistory: vi.fn<RememberedPreviewRenderer['addHistory']>(() => { trace.push('add-history'); }),
    patch: vi.fn<RememberedPreviewRenderer['patch']>((batch, options) => {
      if (options && !options.isCurrent()) return;
      trace.push('patch');
      if (batch.localSnapshot) mergePreviewLocalInventory(graph!, batch.localSnapshot);
      for (const discovery of batch.discoveries) applyRemoteDiscovery(graph!, discovery);
      for (const result of batch.results) applyRemoteEnrichmentResult(graph!, result);
      options?.applied?.();
    })
  } satisfies RememberedPreviewRenderer;
  const attach = () => run.attach(renderer);
  if (shouldAttach) attach();
  return { storage, read, released, trace, callbacks, accepted, run, renderer, attach, draw: () => onDraw?.(), graph: () => graph!,
    refreshMount: (perform: Parameters<PreviewRefreshMount>[0]) => refreshMount?.(perform),
    handoff: () => ({ nodes: nodesAtHandoff, wires: wiresAtHandoff }) };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('remembered startup-only removal', () => {
  const startupRemoval = { active: () => true, afterLayout: (apply: () => void) => apply() };
  const saved = ownerFromName('History').key;

  it.each([
    { local: localListing([]), remote: [], expected: 'confirmed' },
    { local: localListing([]), remote: null, expected: 'unconfirmed' },
    { local: null, remote: [], expected: 'unconfirmed' },
    { local: null, remote: null, expected: 'outage' },
    { local: localListing(['Root']), remote: [], bindings: {}, expected: 'unconfirmed' },
    { local: localListing(['Root']), remote: [], bindings: { actions: {} }, expected: 'unconfirmed' }
  ])('separates $expected removal permission from strict absence proof', async ({ local, remote, bindings, expected }) => {
    const fetcher = vi.fn<typeof fetch>(async input => response(input === '/REST' ? local
      : String(input).endsWith('/nodeURLs') ? remote : bindings));
    vi.stubGlobal('fetch', fetcher);
    const test = rememberedHarness({ startupRemoval, shouldAttach: false });
    test.storage.resolve(savedMap);
    const scan = test.run.startupRemoval!;
    await advance(100);
    expect(scan.decision(saved)).toBe('waiting');
    expect(scan.guard().signal.aborted).toBe(true);
    test.attach();
    test.draw();
    expect(scan.decision(saved)).toBe(expected);
    expect(scan.guard().check()).toBe(expected !== 'outage');
    expect(scan.permit(saved)?.check() ?? false).toBe(expected === 'confirmed');
    const requests = fetcher.mock.calls.length;
    await advance(180_000);
    expect(fetcher).toHaveBeenCalledTimes(requests);
    test.run.cancel();
  });

  it('protects local, advertised and route-less binding identities using accepted scan membership', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
      if (input === '/REST') return response(localListing(['Root']));
      if (String(input).endsWith('/nodeURLs')) return response([{ node: 'Advertised' }]);
      if (String(input).endsWith('/nodeURLsForNode')) return response([]);
      return response({ ...emptyBindings, actions: { go: { node: 'Referenced', action: 'start' } } });
    }));
    const test = rememberedHarness({ startupRemoval });
    test.storage.resolve(savedMap);
    await advance(500);
    test.draw();
    const scan = test.run.startupRemoval!;
    for (const name of ['Root', 'Advertised', 'Referenced']) {
      const { key } = ownerFromName(name);
      expect(scan.protected(key)).toBe(true);
      expect(scan.decision(key)).toBe('current');
    }
    expect(scan.decision(saved)).toBe('unconfirmed');
    test.run.cancel();
  });

  it('waits for layout publication and revokes guards on visibility changes and cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => response(input === '/REST' ? localListing([]) : [])));
    const queued: Array<() => void> = [];
    let active = true;
    const test = rememberedHarness({ startupRemoval: { active: () => active, afterLayout: apply => { queued.push(apply); } } });
    test.storage.resolve(savedMap);
    await advance(100);
    test.draw();
    const scan = test.run.startupRemoval!;
    const notify = vi.fn();
    const unsubscribe = scan.subscribe(notify);
    expect(queued).toHaveLength(1);
    expect(scan.decision(saved)).toBe('waiting');
    active = false;
    test.run.freeze();
    queued.shift()!();
    expect(scan.decision(saved)).toBe('waiting');
    expect(notify).not.toHaveBeenCalled();
    active = true;
    test.run.resume();
    queued.shift()!();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(scan.decision(saved)).toBe('confirmed');
    const guard = scan.guard();
    expect(guard.check()).toBe(true);
    test.run.freeze();
    expect(guard.signal.aborted).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    test.run.resume();
    expect(guard.check()).toBe(false);
    expect(scan.guard().check()).toBe(true);
    const lastGuard = scan.guard();
    unsubscribe();
    test.run.cancel();
    expect(lastGuard.signal.aborted).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
  });

  it('revokes issued guards and strict permits on a binding save without starting new requests', async () => {
    const fetcher = vi.fn<typeof fetch>(async input => response(input === '/REST' ? localListing([]) : []));
    vi.stubGlobal('fetch', fetcher);
    const changes = new AbortController();
    const test = rememberedHarness({ startupRemoval: { ...startupRemoval, invalidated: changes.signal } });
    test.storage.resolve(savedMap);
    await advance(100);
    test.draw();
    const scan = test.run.startupRemoval!;
    const changed = vi.fn();
    scan.subscribe(changed);
    const guard = scan.guard();
    const permit = scan.permit(saved)!;
    expect(guard.check()).toBe(true);
    expect(permit.check()).toBe(true);

    changes.abort();
    expect(changed).toHaveBeenCalledOnce();
    expect(guard.signal.aborted).toBe(true);
    expect(guard.check()).toBe(false);
    expect(permit.signal?.aborted).toBe(true);
    expect(permit.check()).toBe(false);
    test.run.freeze();
    test.run.resume();
    await advance(180_000);
    expect(scan.stale()).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    expect(scan.guard().signal.aborted).toBe(true);
    expect(scan.permit(saved)).toBeUndefined();
    expect(test.run.scan.hasAbsenceProof).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    test.run.cancel();
  });

  it.each(['before startup', 'before publication'] as const)('does not publish removal after a save %s', async when => {
    const fetcher = vi.fn<typeof fetch>(async input => response(input === '/REST' ? localListing([]) : []));
    vi.stubGlobal('fetch', fetcher);
    const changes = new AbortController();
    const queued: Array<() => void> = [];
    if (when === 'before startup') changes.abort();
    const test = rememberedHarness({ startupRemoval: { ...startupRemoval, invalidated: changes.signal,
      afterLayout: apply => { queued.push(apply); } } });
    test.storage.resolve(savedMap);
    const scan = test.run.startupRemoval!;
    const changed = vi.fn();
    scan.subscribe(changed);
    await advance(100);
    test.draw();
    expect(queued).toHaveLength(1);
    if (when === 'before publication') {
      expect(scan.stale()).toBe(false);
      changes.abort();
      expect(changed).toHaveBeenCalledOnce();
    }
    queued.shift()!();
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false, 'confirmed-empty');
    expect(scan.stale()).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    expect(scan.guard().check()).toBe(false);
    expect(scan.permit(saved)).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
    test.run.cancel();
  });

  it('discards a cancelled publication and waits for acknowledgement of the replacement patch', async () => {
    const fetcher = vi.fn<typeof fetch>(async input => response(input === '/REST' ? localListing([]) : []));
    vi.stubGlobal('fetch', fetcher);
    const queued: Array<() => void> = [];
    const test = rememberedHarness({ startupRemoval: { ...startupRemoval, afterLayout: apply => { queued.push(apply); } } });
    test.storage.resolve(savedMap);
    await advance(100);
    test.draw();
    const scan = test.run.startupRemoval!;
    expect(queued).toHaveLength(1);
    const stale = queued.shift()!;
    expect(test.run.offline()).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    let acknowledge: (() => void) | undefined;
    test.renderer.patch.mockImplementation((batch, options) => {
      if (batch.finish) acknowledge = options?.applied;
    });
    test.run.resume();
    await advance(300);
    expect(acknowledge).toBeTypeOf('function');
    expect(queued).toHaveLength(0);
    expect(scan.guard().check()).toBe(false);
    acknowledge!();
    stale();
    expect(scan.decision(saved)).toBe('waiting');
    queued.shift()!();
    expect(scan.decision(saved)).toBe('confirmed');
    const guard = scan.guard();
    expect(test.run.offline()).toBe(false);
    expect(test.run.offline()).toBe(false);
    test.run.resume();
    await advance(1_500);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(guard.signal.aborted).toBe(true);
    expect(scan.decision(saved)).toBe('waiting');
    expect(scan.permit(saved)).toBeUndefined();
    test.run.cancel();
  });
});

describe('single-generation local preview', () => {
  it('owns a late refresh mount and publishes deferred cache into that same live stage', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async url =>
      response(String(url) === '/REST' ? localListing([]) : [])));
    const test = rememberedHarness();
    await advance(100);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith('confirmed', 'confirmed-empty');
    expect(test.run.mounted).toBe(false);
    const graph = test.callbacks.progress.mock.lastCall![0];
    applyRemoteDiscovery(graph, { owner: ownerFromName('Root'), lookupState: 'found' });
    // Canvas resumes first and may consume a queued batch before the preview.
    test.run.freeze();
    let draw!: () => void;
    expect(test.refreshMount(drawn => { draw = drawn; return true; })).toBe(true);
    expect(test.run.mounted).toBe(true);
    draw();
    test.storage.resolve(savedMap);
    await advance(1);
    expect(test.callbacks.painted).not.toHaveBeenCalled();
    expect(test.renderer.addHistory).not.toHaveBeenCalled();
    test.run.resume();
    expect(test.callbacks.painted).toHaveBeenCalledExactlyOnceWith('live');
    expect(test.renderer.addHistory).toHaveBeenCalledExactlyOnceWith({ observations: savedMap.observations, pendingCards: savedMap.layout.cards });
    expect(test.renderer.mountLive).not.toHaveBeenCalled();
    expect(test.renderer.mountCached).not.toHaveBeenCalled();
    expect(test.renderer.catchUp).not.toHaveBeenCalled();
    expect(test.callbacks.failed).not.toHaveBeenCalled();
    test.run.cancel();
  });

  it('starts GET and POST together and first mounts a local event wire while only POST is held', async () => {
    const http = deferred<Response>();
    const local = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url) === '/REST') return local.promise;
      if (String(url).endsWith('/REST/nodeURLs')) return http.promise;
      if (String(url).endsWith('/REST/remote/schema')) return response({});
      if (String(url).includes('/Subscriber/')) return response({ ...emptyBindings, events: { ready: { node: 'Publisher', event: 'ready' } } });
      return response(emptyBindings);
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness();
    await advance(1);
    expect(test.starts().map(({ operation }) => operation)).toEqual(['local-inventory', 'inventory']);
    expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST']);
    local.resolve(response(localListing(['Subscriber', 'Publisher'])));
    await advance(300); // Both local reads use the last burst tokens; the schema needs the first refill.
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
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/Subscriber/') && String(url).endsWith('/REST/remote'))).toHaveLength(1);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/Subscriber/') && String(url).endsWith('/REST/remote/schema'))).toHaveLength(1);
  });

  it('projects only schema-declared local aliases while drawing declared fault and unknown targets', async () => {
    const configured: NodelRemoteBindings = { actions: {
      declaredFault: { node: 'FaultTarget', action: 'missing' },
      declaredUnknown: { node: 'UnknownTarget', action: 'unknown' },
      omitted: { node: 'OmittedTarget', action: 'hidden' }
    }, events: {} };
    const actionSchema = { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } };
    const schema = { type: 'object', properties: { actions: { type: 'object', properties: {
      declaredFault: actionSchema, declaredUnknown: actionSchema
    } } } };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return response([]);
      if (url.endsWith('/REST/remote/schema')) return response(schema);
      if (url.endsWith('/REST/remote')) return response(configured);
      return response([]);
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness();
    await advance(2_000);
    test.draw();
    expect(test.graph().nodes.has(id('FaultTarget'))).toBe(true);
    expect(test.graph().nodes.has(id('UnknownTarget'))).toBe(true);
    expect(test.graph().nodes.has(id('OmittedTarget'))).toBe(false);
    expect(test.graph().connections.size).toBe(2);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/REST/remote/schema'))).toHaveLength(1);
    test.run.cancel();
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
      return response(emptyBindings);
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
      if (url.endsWith('/REST/remote/schema')) return response({});
      if (url.includes('/Other/')) return pendingLocal.promise;
      return response({ ...emptyBindings, actions: { start: { node: 'Other', action: 'start' } } });
    }));
    const test = harness();
    await advance(300);
    expect(test.callbacks.progress.mock.lastCall?.[0].connections.size).toBe(1);
    expect(test.released).not.toHaveBeenCalled();
    pendingLocal.resolve(response(emptyBindings));
    await advance(40);
    expect(test.released).toHaveBeenCalledExactlyOnceWith('local-connected');
    expect(test.limiter.active).toBe(1);
  });

  it('withholds exact-first host provenance until bulk alternatives are compared', async () => {
    const bulk = deferred<Response>();
    const read = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return bulk.promise;
      if (url.endsWith('/REST/nodeURLsForNode')) return response(listing(['Target']));
      if (url.endsWith('/REST/remote/schema')) return response({});
      if (url.includes('/Root/')) return response({ ...emptyBindings, events: { ready: { node: 'Target', event: 'ready' } } });
      if (url.endsWith('/REST') || url.startsWith('https://second.test')) return response(emptyBindings);
      return read.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(300); // Root's schema uses the last burst token; the exact lookup needs a refill.
    const target = test.graph().nodes.get(id('Target'));
    expect(target).toBeDefined();
    expect(target).not.toHaveProperty('hostEvidence');
    expect(test.measures.filter(({ event, operation, ownerId }) =>
      event === 'settle' && operation === 'lookup' && ownerId === id('Target'))).toHaveLength(1);
    expect(test.starts().filter(({ operation }) => operation === 'remote-read')).toHaveLength(0);

    bulk.resolve(response([{ node: 'Target', address: 'https://second.test/nodes/Target/' }]));
    await advance(900);
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.discoveries)).toContainEqual(expect.objectContaining({ hostEvidence: null }));
    expect(target).not.toHaveProperty('hostEvidence');
    expect(test.starts().filter(({ operation }) => operation === 'remote-read')).toHaveLength(1);

    read.resolve(response(emptyBindings));
    await advance(500);
    expect(target?.hostEvidence).toBe('remote.test');
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.results).filter(({ owner }) => owner.id === id('Target'))).toHaveLength(1);
    expect(test.starts().map(({ operation }) => operation)).toEqual([
      'local-inventory', 'inventory', 'local-read', 'binding-schema', 'lookup', 'host-probe', 'host-probe', 'remote-read', 'remote-read'
    ]);
    expect(fetcher).toHaveBeenCalledTimes(9);
  });

  it.each([false, true])('looks up a direct event owner while POST is held and honors subsequent path conflicts (%s)', async (conflict) => {
    const bulk = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, request) => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root']));
      if (url.endsWith('/REST/nodeURLs')) return bulk.promise;
      if (url.endsWith('/REST/remote/schema')) return response({});
      if (url.includes('/Root/')) return response({ ...emptyBindings, events: { ready: { node: 'Target', event: 'ready' } } });
      if (url.endsWith('/REST/nodeURLsForNode')) {
        expect(JSON.parse(String(request?.body))).toEqual({ name: 'Target' });
        return response(listing(['Target']));
      }
      return response(emptyBindings);
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(300);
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

  it('retains physical reservations and resumes only unaccepted owner work across BFCache', async () => {
    const http = deferred<Response>();
    const bob = deferred<void>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url) === '/REST') return response(localListing(['Alice', 'Bob']));
      if (String(url).endsWith('/REST/nodeURLs')) return http.promise;
      if (String(url).endsWith('/REST/remote/schema')) return response({});
      if (String(url).includes('/Bob/')) {
        await bob.promise;
        return response(emptyBindings); // A retried fetch needs a fresh body after the first is cancelled.
      }
      return response({ ...emptyBindings, actions: { start: { node: 'Bob', action: 'start' } } });
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    await advance(20);
    test.draw();
    const original = test.graph();
    test.run.freeze();
    expect(test.limiter.active).toBe(2);
    expect(fetcher.mock.calls.find(([url]) => String(url).includes('/Bob/'))?.[1]?.signal?.aborted).toBe(true);
    http.resolve(response(listing(['New'])));
    bob.resolve();
    await advance(50);
    expect(test.limiter.active).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(4);
    test.run.resume();
    await advance(1_000); // One refill each for Alice's schema, Bob's retry, and New's read and schema.
    expect(test.starts().slice(4)).toMatchObject([
      { operation: 'binding-schema', ownerId: id('Alice') },
      { operation: 'local-read', ownerId: id('Bob') },
      { operation: 'remote-read', ownerId: id('New') },
      { operation: 'binding-schema', ownerId: id('New') }
    ]);
    expect(test.graph()).toBe(original);
    expect(test.mount).toHaveBeenCalledTimes(1);
    expect(test.callbacks.painted).toHaveBeenCalledTimes(1);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/Alice/') && String(url).endsWith('/REST/remote'))).toHaveLength(1);
    const bobPath = `${window.location.origin}/nodes/Bob/REST/remote`;
    expect(fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.includes('/Bob/') && url.endsWith('/REST/remote'))).toEqual([bobPath, bobPath]);
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.results).filter(({ owner }) => owner.id === id('Bob')))
      .toMatchObject([{ outcome: 'read' }]);
  });

  it('restarts an interrupted scan with fresh local and remote authority on the same stage', async () => {
    const oldRead = deferred<Response>();
    const local = deferred<Response>();
    const bulk = deferred<Response>();
    let reconnected = false;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      const url = String(input);
      if (url === '/REST') return reconnected ? local.promise : response(localListing(['Local']));
      if (url.endsWith('/nodeURLs')) return reconnected ? bulk.promise : response(listing(['Remote']));
      return reconnected ? response(emptyBindings) : oldRead.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness(0);
    const urls = () => fetcher.mock.calls.map(([url]) => String(url));
    await advance(100);
    test.draw();
    const graph = test.graph();
    const destinations = test.callbacks.progress.mock.lastCall![1].uiDestinations!;
    expect(destinations.get(ownerFromName('Remote').key)).toBe(`${origin}/nodes/Remote/`);
    expect(urls().slice(2)).toEqual([`${window.location.origin}/nodes/Local/REST/remote`, `${origin}/nodes/Remote/REST/remote`]);
    test.run.freeze(); // The outage may arrive while already hidden.
    test.run.offline();
    test.run.offline();
    expect(destinations.size).toBe(0);
    expect(test.limiter.active).toBe(2);
    expect(fetcher.mock.calls.slice(2).every(([, init]) => init?.signal?.aborted)).toBe(true);
    await advance(4_000);
    expect(fetcher).toHaveBeenCalledTimes(4);
    reconnected = true;
    test.run.resume();
    await advance(40);
    expect(test.limiter.active).toBe(4);
    expect(urls().slice(4)).toEqual(['/REST', `${window.location.origin}/REST/nodeURLs`]);
    bulk.resolve(response([{ node: 'Remote', address: 'https://fresh.test/nodes/Remote/' }]));
    await advance(100);
    expect(fetcher).toHaveBeenCalledTimes(6);
    local.resolve(response(localListing(['New'])));
    await advance(500);
    expect(urls().slice(6)).toEqual([`${window.location.origin}/nodes/New/REST/remote`, 'https://fresh.test/nodes/Remote/REST/remote']);
    expect(test.callbacks.progress.mock.lastCall![1].uiDestinations?.get(ownerFromName('Remote').key)).toBe('https://fresh.test/nodes/Remote/');
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false);
    expect(test.mount).toHaveBeenCalledTimes(1);
    expect(test.graph()).toBe(graph);
    expect(graph.nodes.has(id('Local'))).toBe(true); // Retained scene, not fresh scan membership.
    const replacementScope = test.callbacks.progress.mock.lastCall![2];
    expect(replacementScope?.members.has(ownerFromName('Local').key)).toBe(false);
    expect(replacementScope?.localMembers).toEqual(new Map([[ownerFromName('New').key, 'New']]));
    expect(replacementScope?.outcomes).toEqual(new Map([[ownerFromName('New').key, 'read'], [ownerFromName('Remote').key, 'read']]));
    expect(test.limiter.active).toBe(2);
    oldRead.resolve(response({ ...emptyBindings, actions: { stale: { node: 'Lost', action: 'start' } } }));
    await test.run.idle;
    expect(test.limiter.active).toBe(0);
    expect(graph.nodes.has(id('Lost'))).toBe(false);
    expect(test.patch.mock.calls.flatMap(([batch]) => batch.results.map(result => [batch.refresh, result.owner.name])))
      .toEqual([[true, 'New'], [true, 'Remote']]);
    test.run.offline();
    test.run.resume();
    await advance(500);
    expect(fetcher).toHaveBeenCalledTimes(8); // Terminal startup is not a rolling refresh.
    test.run.cancel();
  });

  it('revokes unaccepted inventory even when ordinary freeze previously kept it alive', async () => {
    const oldLocal = deferred<Response>();
    const oldBulk = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => oldLocal.promise).mockImplementationOnce(() => oldBulk.promise)
      .mockImplementation(async url => response(url === '/REST' ? localListing([]) : []));
    vi.stubGlobal('fetch', fetcher);
    const test = rememberedHarness();
    test.storage.resolve(savedMap);
    await advance(20);
    test.draw();
    test.run.freeze();
    expect(fetcher.mock.calls.some(([, init]) => init?.signal?.aborted)).toBe(false);
    test.run.offline();
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    oldBulk.resolve(response(listing(['Stale'])));
    oldLocal.resolve(response(localListing(['StaleLocal'])));
    await advance(100);
    test.run.resume();
    await advance(200);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      '/REST', `${window.location.origin}/REST/nodeURLs`, '/REST', `${window.location.origin}/REST/nodeURLs`
    ]);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false, 'confirmed-empty');
    expect(test.graph().nodes.size).toBe(0);
    expect(test.renderer.mountCached).toHaveBeenCalledTimes(1);
    expect(test.read).toHaveBeenCalledTimes(1);
    test.run.cancel();
  });

  it('samples the viewport at each scan dispatch without losing reserved turns or repeating reads', async () => {
    const names = [...'ABCDEFGHIJKL'];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => response(String(url) === '/REST' ? localListing(names)
      : String(url).endsWith('/REST/nodeURLs') ? [] : emptyBindings)));
    const reads: RemoteEnrichmentMeasurement[] = [];
    let visible = new Set(['K', 'L']);
    const run = startLocalPreview(makeLatch().latch, {
      progress: vi.fn(), painted: vi.fn(), settled: vi.fn(), failed: vi.fn()
    }, {
      timing, priority: owner => visible.has(owner.name),
      measure(event) { if (event.event === 'start' && event.operation === 'local-read') reads.push(event); }
    });
    // Inventory and two owner reads use the initial four tokens.
    await advance(100);
    expect(reads.map(row => row.ownerId)).toEqual([id('K'), id('L')]);
    visible = new Set(['I', 'J']);
    await advance(500);
    expect(reads[2]).toMatchObject({ ownerId: id('I'), dispatch: 'viewport' });
    expect(reads[3]).toMatchObject({ ownerId: id('A'), dispatch: 'reserved' });
    visible = new Set(['H']);
    await advance(3_000);
    await run.idle;
    expect(reads[4]?.ownerId).toBe(id('H'));
    expect(reads.map(row => row.ownerId).sort()).toEqual(names.map(id).sort());
    run.cancel();
  });

  it('does not promote a speculative exact lookup over local reads while bulk inventory is pending', async () => {
    const bulk = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>(async input => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['A', 'B', 'C']));
      if (url.endsWith('/REST/nodeURLs')) return bulk.promise;
      if (url.endsWith('/REST/nodeURLsForNode')) return response([]);
      if (url.endsWith('/REST/remote/schema')) return response({});
      if (url.endsWith('/A/REST/remote')) return response({ actions: { Go: { node: 'Peer', action: 'Go' } }, events: {} });
      return response(emptyBindings);
    });
    vi.stubGlobal('fetch', fetcher);
    const run = startLocalPreview(makeLatch().latch, {
      progress: vi.fn(), painted: vi.fn(), settled: vi.fn(), failed: vi.fn()
    }, { timing, priority: owner => owner.name === 'Peer' });
    await advance(550);
    expect(fetcher.mock.calls.map(([input]) => String(input))).toContain(`${window.location.origin}/nodes/C/REST/remote`);
    bulk.resolve(response(listing(['Peer'])));
    await advance(1_000);
    await run.idle;
    const urls = fetcher.mock.calls.map(([input]) => String(input));
    expect(urls.some(url => url.endsWith('/REST/nodeURLsForNode'))).toBe(false);
    expect(urls).toContain(`${origin}/nodes/Peer/REST/remote`);
    run.cancel();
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
      if (url.endsWith('/REST/nodeURLsForNode')) return response([]);
      if (url.endsWith('/REST/remote/schema')) return response({});
      return response({ ...emptyBindings, ...bindings[url.split('/').at(-3)!] });
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness();
    await advance(300); // Allow the first speculative lookup, but not the second, before bulk takes over.
    expect(test.starts().filter(({ operation }) => operation === 'lookup')).toMatchObject([{ ownerId: id('Large') }]);
    http.resolve(response(listing(names)));
    // 2 inventories + 17 reads + 5 schemas + 1 lookup, with four burst tokens.
    await advance(5_250);
    await test.run.idle;
    const reads = test.starts().filter(({ operation }) => operation.endsWith('-read'));
    const ids = reads.map(({ ownerId }) => ownerId);
    expect(ids.slice(0, 4)).toEqual([id('Root'), id('Large'), id('AOld'), id('P1')]);
    expect(test.starts().find(({ ownerId }) => ownerId === id('AOld'))?.dispatch).toBe('reserved');
    expect(ids.indexOf(id('P2'))).toBeLessThan(ids.indexOf(id('P4')));
    expect(new Set(test.starts().filter(({ dispatch }) => dispatch === 'priority').map(({ ownerId }) => ownerId)).size).toBe(8);
    const schemas = test.starts().filter(({ operation }) => operation === 'binding-schema');
    expect(schemas.map(({ ownerId }) => ownerId).sort()).toEqual(Object.keys(bindings).map(id).sort());
    expect(schemas.every(({ dispatch }) => dispatch === undefined)).toBe(true);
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
      if (url.endsWith('/REST/remote/schema')) return response({});
      const name = url.split('/').at(-3)!;
      return name === 'B' ? heldB.promise : response({ ...emptyBindings, ...bindings[name] });
    });
    vi.stubGlobal('fetch', fetcher);
    const test = harness();
    await advance(100);
    http.resolve(response(listing(['A', 'B', 'C'])));
    // Wait for D's published result, not just the configuration GET: its schema
    // must already have projected the outgoing reference before B shortens it.
    const inspectedD = () => test.callbacks.progress.mock.calls.some(([, batch]) =>
      batch.results.some(result => result.owner.id === id('D') && result.outcome === 'read'));
    for (let i = 0; i < 80 && !inspectedD(); i += 1) await advance(25);
    expect(inspectedD()).toBe(true);
    expect(test.starts().find(({ ownerId }) => ownerId === id('D'))).toMatchObject({ operation: 'lookup', referenceDistance: 3 });
    expect(test.starts().some(({ ownerId }) => ownerId === id('E'))).toBe(false);
    heldB.resolve(response({ ...emptyBindings, events: { closer: { node: 'D', event: 'ready' } } }));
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
      return response(emptyBindings);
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
      return response(emptyBindings);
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
  it('honors a same-origin save during the first local read before any frame publishes membership', async () => {
    const here = new URL('https://local.test/nodes/Root/');
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      if (input === '/REST') return response(localListing(['Root']));
      if (String(input).endsWith('/nodeURLs')) return response([]);
      return response({ ...emptyBindings, actions: { stale: { node: 'Root', action: 'start' } } });
    });
    const win = Object.assign(new EventTarget(), {
      location: here, origin: here.origin, document: { baseURI: here.href }, crypto: globalThis.crypto, CustomEvent,
      performance, setTimeout, clearTimeout, fetch: fetcher, localStorage: { getItem: () => 'off' }
    }) as unknown as Window;
    vi.stubGlobal('window', win);
    vi.stubGlobal('fetch', fetcher);
    const refresh = new TopologyRefresh(win, '/topology-canvas.html', false, false, {
      active: () => true, publish: vi.fn(), summary: vi.fn(), addresses: vi.fn()
    });
    const progress = vi.fn<PreviewCallbacks['progress']>((_graph, batch) => refresh.initial(batch));
    const startupLocals = vi.fn<NonNullable<PreviewCallbacks['startupLocals']>>(snapshot => refresh.startupLocals(snapshot));
    const run = startRememberedLocalPreview(makeLatch(0).latch, {
      startupLocals, acceptStartupOwner: key => refresh.acceptStartupOwner(key), progress,
      painted: vi.fn(), settled: vi.fn(), failed: vi.fn()
    }, { timing, readCache: async () => undefined });
    try {
      await advance(10); // Dispatch and response precede the first 16 ms frame.
      expect(progress).not.toHaveBeenCalled();
      expect(fetcher.mock.calls[2]?.[0]).toBe(`${here.origin}/nodes/Root/REST/remote`);
      expect(startupLocals).toHaveBeenCalledTimes(1);
      expect(startupLocals.mock.invocationCallOrder[0]).toBeLessThan(fetcher.mock.invocationCallOrder[2]!);
      captureBindingInvalidation(win)!();
      expect(refresh.acceptStartupOwner(ownerFromName('Root').key)).toBe(false);
      await advance(40);
      const [graph, batch] = progress.mock.lastCall!;
      expect(batch).toMatchObject({ finish: 'complete', results: [], counts: { total: 1, pending: 1, read: 0 } });
      expect(batch.localSnapshot).toBe(startupLocals.mock.calls[0]![0]);
      expect(graph.nodes.get(id('Root'))?.bindingsRead).toBe('unread');
      expect(graph.connections.size).toBe(0);
      expect(run.scan.permit(ownerFromName('Other').key)).toBeUndefined();
    } finally { run.cancel(); refresh.dispose(); }
  });

  it.each([
    { title: 'missing events', body: { actions: { go: { node: 'Root', action: 'go' } } }, outcome: 'partial', connections: 1 },
    { title: 'null events', body: { actions: {}, events: null }, outcome: 'partial', connections: 0 },
    { title: 'unknown envelope', body: {}, outcome: 'unsuccessful', connections: 0 },
    { title: 'explicit empty maps', body: emptyBindings, outcome: 'read', connections: 0 }
  ])('requires complete section coverage before deleting remembered wires: $title', async ({ body, outcome, connections }) => {
    const ownerRead = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async url => {
      if (String(url) === '/REST') return response(localListing(['Root']));
      if (String(url).endsWith('/nodeURLs')) return response([]);
      return ownerRead.promise;
    }));
    const overlay = new RememberedOverlay(savedMap.observations);
    const old = assignmentKey(savedMap.observations.assignments[0]!);
    const staged = vi.fn<(assignments: RememberedOverlayChange['persist']['assignments']) => void>();
    const test = rememberedHarness();
    test.accepted.mockImplementation((_graph, batch) => {
      for (const result of batch.results) staged(overlay.reconcileOwner(rememberedOwnerEvidence(result)).persist.assignments);
    });
    test.storage.resolve(savedMap);
    await advance(35);
    test.draw();
    expect(overlay.displayedWire(old)?.evidence).toBe('historical');
    ownerRead.resolve(response(body));
    await advance(150);
    expect(test.accepted.mock.calls.flatMap(([, batch]) => batch.results)).toMatchObject([{ outcome }]);
    expect(test.graph().connections.size).toBe(connections);
    if (outcome === 'read') {
      expect(overlay.displayedWire(old)).toBeUndefined();
      expect(staged.mock.lastCall?.[0]?.get(old)).toBeNull();
      expect(test.run.scan.permit(ownerFromName('History').key)?.check()).toBe(true);
    } else {
      expect(overlay.displayedWire(old)?.evidence).toBe('historical');
      expect(staged.mock.lastCall?.[0]?.has(old) ?? false).toBe(false);
      expect(test.run.scan.permit(ownerFromName('History').key)).toBeUndefined();
    }
    test.run.cancel();
  });

  it.each([
    { phase: 'before handoff', shouldAttach: false, body: { ...emptyBindings, actions: { stale: { node: 'Peer', action: 'go' } } } },
    { phase: 'after handoff', shouldAttach: true, body: emptyBindings }
  ])('withholds a startup response superseded by a save $phase', async ({ shouldAttach, body }) => {
    const oldRead = deferred<Response>();
    const tail = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      const url = String(input);
      if (url === '/REST') return response(localListing(['Root', 'Peer']));
      if (url.endsWith('/nodeURLs')) return response([]);
      if (url.endsWith('/REST/remote/schema')) return response({});
      return url.includes('/Root/') ? oldRead.promise : tail.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const overlay = new RememberedOverlay(savedMap.observations);
    const root = ownerFromName('Root');
    const peer = ownerFromName('Peer');
    const old = assignmentKey(savedMap.observations.assignments[0]!);
    const dirty = new Set<string>();
    const acceptStartupOwner = vi.fn((key: string) => !dirty.has(key));
    const test = rememberedHarness({ shouldAttach, budget: 0, acceptStartupOwner });
    test.accepted.mockImplementation((_graph, batch) => {
      for (const result of batch.results) overlay.reconcileOwner(rememberedOwnerEvidence(result));
    });
    await advance(40);
    test.draw();
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/Root/'))).toBe(true);
    expect(test.run.mounted).toBe(shouldAttach);
    dirty.add(root.key); // Parent save invalidation arrives while the owner response is held.
    oldRead.resolve(response(body));
    await advance(260); // Publish the nonempty response after its schema attempt at the first refill.
    expect(acceptStartupOwner).toHaveBeenCalledWith(root.key);
    expect(test.callbacks.progress.mock.lastCall?.[1].counts).toMatchObject({ total: 2, pending: 2, read: 0 });
    expect(test.callbacks.progress.mock.lastCall?.[0].nodes.get(root.id)?.origin).toBe('local');
    if (!shouldAttach) { test.attach(); test.draw(); }
    tail.resolve(response(emptyBindings));
    await advance(100);
    const terminal = test.callbacks.progress.mock.lastCall!;
    expect(terminal[1]).toMatchObject({ finish: 'complete', counts: { total: 2, pending: 1, read: 1 } });
    for (const batches of [test.accepted.mock.calls.map(([, batch]) => batch),
      test.callbacks.progress.mock.calls.map(([, batch]) => batch), test.renderer.patch.mock.calls.map(([batch]) => batch)]) {
      expect(batches.flatMap(batch => batch.results.map(result => result.owner.key))).toEqual([peer.key]);
    }
    expect(test.graph().nodes.get(root.id)?.bindingsRead).toBe('unread');
    expect(test.graph().connections.size).toBe(0);
    expect(overlay.displayedWire(old)?.evidence).toBe('historical');
    expect(test.run.scan.eligibility(root.key)).toBe('present');
    expect(test.run.scan.permit(ownerFromName('History').key)).toBeUndefined();
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false, 'incomplete');
    test.run.cancel();
  });

  it.each([true, false])('requires start-to-finish evidence and retains pre-handoff conflict=%s', async (conflict) => {
    const tail = deferred<NodelRemoteBindings>();
    const roots = ['Alpha', 'Beta'].map((name) => ownerFromName(name));
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response(localListing([]))));
    const test = rememberedHarness({ shouldAttach: false, readers: {
      inventory: () => Promise.resolve({ advertisements: roots.map((owner) => ({ owner, advertised: true,
        issues: conflict && owner.name === 'Alpha' ? ['identity-conflict'] : [], routes: [{ url: `${origin}/${owner.name}`, origin }] })), rows: 2, discardedRows: 0 }),
      lookup: () => Promise.resolve({ advertised: false, issues: [], routes: [] }),
      read: (owner) => owner.name === 'Beta' ? tail.promise : Promise.resolve(emptyBindings)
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
    tail.resolve(emptyBindings);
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
  it.each([false, true])('revokes deferred cache handoff and discards its graph across reconnect (terminal: %s)', async terminal => {
    const bulk = deferred<Response>();
    let pass = 0;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
      if (input === '/REST') return response(localListing([++pass === 1 ? 'Obsolete' : 'Current']));
      if (String(input).endsWith('/nodeURLs')) return !terminal && pass === 1 ? bulk.promise : response([]);
      return response(emptyBindings);
    }));
    const test = rememberedHarness();
    // Layout holds both the handoff and any subsequent patches, in order.
    const release: Array<() => void> = [];
    const attach = test.renderer.catchUp.getMockImplementation()!;
    const patch = test.renderer.patch.getMockImplementation()!;
    test.renderer.catchUp.mockImplementation((graph, status, options) => {
      release.push(() => { if (options.isCurrent()) attach(graph, status, options); });
    });
    test.renderer.patch.mockImplementation((...args) => { release.push(() => patch(...args)); });
    test.storage.resolve(savedMap);
    await advance(1);
    test.draw();
    await advance(100);
    const [old, status, stale] = test.renderer.catchUp.mock.calls[0]!;
    expect(old.nodes.has(id('Obsolete'))).toBe(true);
    expect(!!status.finish).toBe(terminal);
    expect(test.callbacks.settled).not.toHaveBeenCalled();
    test.run.freeze();
    expect(stale.isCurrent()).toBe(true);
    expect(test.run.offline()).toBe(true);
    expect(stale.isCurrent()).toBe(false);
    bulk.resolve(response([]));
    test.run.resume();
    await advance(500);
    expect(test.renderer.mountCached).toHaveBeenCalledOnce();
    const [fresh, , current] = test.renderer.catchUp.mock.calls[1]!;
    expect(fresh).not.toBe(old);
    expect([...fresh.nodes.keys()]).toEqual([id('Current')]);
    expect(test.callbacks.progress.mock.lastCall![0]).toBe(fresh);
    expect(stale.isCurrent()).toBe(false);
    stale.applied();
    expect(test.callbacks.settled).not.toHaveBeenCalled();
    expect(current.isCurrent()).toBe(true);
    for (const apply of release) apply();
    expect(test.graph()).toBe(fresh);
    expect(test.trace.filter(entry => entry === 'catch-up')).toHaveLength(1);
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false, 'settled');
    expect(test.run.offline()).toBe(false);
    test.run.cancel();
  });

  it('keeps a terminal cache handoff across visibility suspension and settles only after progress and apply', async () => {
    const fetcher = vi.fn<typeof fetch>(async input => response(input === '/REST' ? localListing([]) : []));
    vi.stubGlobal('fetch', fetcher);
    const test = rememberedHarness();
    test.renderer.catchUp.mockImplementation(() => {});
    test.storage.resolve(savedMap);
    await advance(1);
    test.draw();
    await advance(100);
    expect(test.callbacks.progress.mock.lastCall![1].finish).toBe('complete');
    expect(test.callbacks.settled).not.toHaveBeenCalled();
    const options = test.renderer.catchUp.mock.calls[0]![2];
    test.run.freeze();
    // The canvas replays queued work before preview.resume().
    expect(options.isCurrent()).toBe(true);
    options.applied();
    expect(test.callbacks.settled).not.toHaveBeenCalled();
    test.run.resume();
    expect(test.callbacks.settled).toHaveBeenCalledExactlyOnceWith(false, 'confirmed-empty');
    expect(fetcher).toHaveBeenCalledTimes(2);
    test.run.cancel();
  });

  it('paints cache before either REST response, catches up already accepted wires once, then streams later batches', async () => {
    const local = deferred<Response>();
    const remote = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/REST') return local.promise;
      if (url.endsWith('/REST/nodeURLs')) return remote.promise;
      if (url.endsWith('/REST/remote/schema')) return response({});
      if (url.includes('/Root/')) return response({ ...emptyBindings, actions: { send: { node: 'Peer', action: 'go' } } });
      return response(emptyBindings);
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

    // Refill one token while both inventories are held so the two local
    // reads and the schema all fit before the first live publication.
    await advance(250);
    local.resolve(response(localListing(['Root', 'Peer'])));
    await advance(40);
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
      `${window.location.origin}/nodes/Peer/REST/remote`, `${window.location.origin}/nodes/Root/REST/remote`,
      `${window.location.origin}/nodes/Root/REST/remote/schema`, `${origin}/nodes/Late/REST/remote`]);
  });

  it('mounts and settles live data without waiting for late cache, then delivers history but no camera', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      return response(url === '/REST' ? localListing(['Root']) : url.endsWith('/REST/nodeURLs') ? [] : emptyBindings);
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
      return url === '/REST' ? local.promise : response(url.endsWith('/REST/nodeURLs') ? [] : emptyBindings);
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
      return response(url === '/REST' ? localListing(['Root']) : url.endsWith('/REST/nodeURLs') ? [] : emptyBindings);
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
    }), expect.objectContaining({ isCurrent: expect.any(Function), applied: expect.any(Function) }));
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
    expect(test.renderer.catchUp).toHaveBeenCalledExactlyOnceWith(test.graph(), expect.objectContaining({ finish: 'complete' }),
      expect.objectContaining({ isCurrent: expect.any(Function), applied: expect.any(Function) }));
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
      return response(url === '/REST' ? localListing(['Root']) : url.endsWith('/REST/nodeURLs') ? [] : emptyBindings);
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

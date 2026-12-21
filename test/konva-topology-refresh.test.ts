import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { captureBindingInvalidation } from '../src/data/binding-invalidation';
import { applyUnmountedRefresh } from '../src/experiments/konva-canvas/local-enrichment-projection';
import { buildLocalGraph, localGraphExactAssignment, localGraphNodeId, localNodeKey, prepareRemoteOwnerInspection } from '../src/experiments/konva-canvas/local-graph';
import type { LocalSnapshot } from '../src/experiments/konva-canvas/local-snapshot';
import { OwnerHealth } from '../src/experiments/konva-canvas/owner-health';
import { REFRESH_REQUEST_SPACING_MS } from '../src/experiments/konva-canvas/refresh-queue';
import { RefreshTransport } from '../src/experiments/konva-canvas/refresh-transport';
import { lastKnownAt, RememberedProjection } from '../src/experiments/konva-canvas/remembered-projection';
import { RememberedViewState } from '../src/experiments/konva-canvas/remembered-view-state';
import * as presenceStore from '../src/experiments/konva-canvas/remembered-presence-store';
import { TopologyRefresh } from '../src/experiments/konva-canvas/topology-refresh';

type Output = ConstructorParameters<typeof TopologyRefresh>[4];
type Batch = Parameters<Output['publish']>[0];
const origin = 'https://topology.test';
const startTime = Date.UTC(2026, 11, 20);
const ownerKey = localNodeKey('Owner');
const key = localNodeKey;
const atRest = { actions: {}, events: {} };
const bindings = (name: string, endpoint: string): NodelRemoteBindings => ({
  actions: { Link: { node: name, action: endpoint } }, events: {}
});
const snapshot = (...names: string[]): LocalSnapshot => ({
  inventory: { state: 'complete', discardedRows: 0 },
  owners: names.map(name => ({ name, key: key(name).slice('simple:'.length), localPathName: name, status: 'unread', reason: 'unfinished' }))
});
const inventory = (...names: string[]) => Response.json({ nodes: Object.fromEntries(names.map(name => [name, { name }])) });
const advance = vi.advanceTimersByTimeAsync;

function read(name: string, value: NodelRemoteBindings = atRest) {
  const owner = { name, key: key(name), id: localGraphNodeId(key(name)) };
  return { owner, source: 'local' as const, lookupState: 'pending' as const, issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(owner, value) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let session: TopologyRefresh | undefined;
beforeEach(() => vi.useFakeTimers({ now: startTime, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }));
afterEach(() => {
  session?.dispose();
  session = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function harness({ remember = false, health = false, background = false, savePath = 'Owner',
  fetch = async () => { throw new Error('Unexpected fetch'); } }: {
    remember?: boolean; health?: boolean; background?: boolean; savePath?: string; fetch?: typeof globalThis.fetch;
  } = {}) {
  let active = true;
  let leased = false;
  const pending: Parameters<Output['publish']>[] = [];
  const applied = vi.fn<(batch: Batch) => void>();
  const drain = () => {
    while (active && !leased && pending.length) {
      const [batch, current, done] = pending.shift()!;
      // Match the renderer: a rejected deferred entry does not run `done`.
      if (current()) { applied(batch); done(); }
    }
  };
  const fetcher = vi.fn(fetch);
  const href = `${origin}/nodes/${savePath}/`;
  const win = Object.assign(new EventTarget(), {
    origin, location: new URL(href), document: { baseURI: href }, crypto: globalThis.crypto, CustomEvent,
    fetch: fetcher, setTimeout, clearTimeout, setInterval, clearInterval, performance,
    localStorage: { getItem: () => background ? null : 'off' },
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16),
    cancelAnimationFrame: clearTimeout
  }) as unknown as Window;
  vi.stubGlobal('window', win);
  vi.stubGlobal('fetch', fetcher);
  const publish = vi.fn<Output['publish']>((...entry) => {
    if (!active || !entry[1]()) return;
    pending.push(entry);
    drain();
  });
  const summary = vi.fn<Output['summary']>();
  const addresses = vi.fn<Output['addresses']>();
  const refresh = session = new TopologyRefresh(win, '/topology-canvas.html', remember, health,
    { active: () => active, publish, summary, addresses });
  const changed = vi.fn();
  refresh.subscribe(changed);
  function start(results: Batch['results'], localSnapshot = snapshot(...results.map(result => result.owner.name)),
    state: Batch['inventory']['state'] = 'complete') {
    refresh.initial({ results, localSnapshot, discoveries: [], paused: false, finish: 'complete',
      inventory: { coverage: 'HTTP advertisements only', state, local: 'known', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
      counts: { total: results.length, read: results.length, pending: 0, partial: 0, unsuccessful: 0,
        unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 } });
    refresh.started();
  }
  return { refresh, fetcher, publish, applied, summary, addresses, changed, start,
    owner: (name = 'Owner') => refresh.owners.get(key(name)),
    save: () => captureBindingInvalidation(win)!(),
    holdLayout: () => { leased = true; },
    releaseLayout: () => { leased = false; drain(); },
    freeze: () => { active = false; refresh.suspend(); },
    resume: () => { active = true; refresh.resume(); drain(); } };
}

function endpoints(batches: readonly Batch[], name: string) {
  return batches.flatMap(({ results }) => results.flatMap(result => result.owner.name !== name || !('prepared' in result) ? [] :
    [...result.prepared.connections.values()].map(row => localGraphExactAssignment(row)?.endpoint)));
}

describe('TopologyRefresh session', () => {
  it.each([false, true])('converges across 71 owners and rotates shared retries (persistent inspector: %s)', async inspected => {
    const names = Array.from({ length: 71 }, (_, i) => `Trial${i}`);
    const rows = names.flatMap(node => ['a', 'b'].map(host => ({ node, address: `https://${host}.test/nodes/${node}/` })));
    const dead: number[] = [];
    const healthy: string[] = [];
    const page = harness({ background: true, fetch: async input => {
      if (input === '/REST') return inventory();
      const url = new URL(String(input));
      if (url.pathname.endsWith('/nodeURLs')) return Response.json(rows);
      if (url.hostname === 'b.test') {
        if (url.pathname.endsWith('/remote')) dead.push(performance.now());
        throw new TypeError('unavailable');
      }
      if (url.pathname.endsWith('/remote')) healthy.push(url.pathname);
      return Response.json({ actions: {}, events: {} });
    } });
    page.start([]);
    page.refresh.refresh();
    // Two GETs per owner, 2s rolling slots; allow one extra slot per owner
    // for inventory, hint expiry, cooldown and startup handoff.
    await advance(71 * 6000);
    expect(names.filter(name => page.owner(name)?.address?.state !== 'selected')).toEqual([]);
    expect(dead.length).toBe(71);
    expect(new Set(healthy).size).toBe(71);
    expect(healthy.length).toBeLessThanOrEqual(75); // four initially staged at most
    expect(dead.slice(5).every((at, i) => at - dead[i + 4]! >= 4000)).toBe(true);
    if (inspected) page.refresh.inspect(key('Trial17'));
    const reads = healthy.length;
    await advance(600_000);
    expect(dead).toHaveLength(71);
    expect(healthy).toHaveLength(reads);
    await advance(600_000);
    expect(dead.length).toBe(72); // one retry after the shared 900s cooldown
    expect(healthy.length).toBe(reads + 1);
    for (let window = 2; window <= 4; window++) {
      await advance(900_000);
      expect(dead).toHaveLength(71 + window);
      expect(healthy).toHaveLength(reads + window);
    }
    expect(new Set(healthy.slice(reads)).size).toBe(4);
  });

  it.each(['HTTPS', 'empty', 'HTTPS + HTTP'])('defers a previously read exact-only reference in a dirty full scan (exact: %s)', async reply => {
    let dirty = false;
    const routes = [{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }];
    if (reply === 'HTTPS + HTTP') routes.push({ node: 'Peer', address: 'http://mixed.test/nodes/Peer/' });
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory('Owner');
      const url = new URL(String(input), origin);
      if (url.pathname.endsWith('/nodeURLs')) return Response.json(dirty ? [false] : []);
      if (url.pathname.endsWith('/nodeURLsForNode')) return Response.json(dirty && reply === 'empty' ? [] : routes);
      return Response.json(bindings('Peer', url.hostname === 'peer.test' ? 'Remote' : 'Local'));
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(3000);
    const remote = [...graph.connections.entries()].find(([, row]) => localGraphExactAssignment(row)?.endpoint === 'Remote')![0];
    expect(page.fetcher.mock.calls.some(([url]) => String(url).startsWith('http://'))).toBe(false);
    dirty = true;
    page.fetcher.mockClear();
    page.applied.mockClear();
    page.refresh.refresh();
    await advance(3000);
    expect(page.fetcher.mock.calls.some(([url]) => String(url).endsWith('/nodeURLsForNode'))).toBe(true);
    expect(page.fetcher.mock.calls.some(([url]) => String(url).startsWith('https://peer.test/') || String(url).startsWith('http://'))).toBe(false);
    expect(graph.connections.get(remote)).toBeDefined();
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer')).toEqual([]);
    expect(graph.connections.get(remote)?.historical).not.toBe(true);
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', inventory: { state: 'limited' },
      counts: { pending: 1, noRoute: 0, unsuccessful: 0 } });
  });

  it.each([
    { unsafe: false, expired: false }, { unsafe: true, expired: false },
    { unsafe: false, expired: true }, { unsafe: true, expired: true }
  ])('reconciles a superseded early exact lookup against unscoped inventory (unsafe: $unsafe, expired: $expired)', async ({ unsafe, expired }) => {
    let dirty = false;
    const bulk = deferred<Response>(), exact = deferred<Response>();
    const address = 'https://peer.test/nodes/Peer/';
    const page = harness({ fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory('Owner');
      if (url.endsWith('/nodeURLs')) return dirty ? bulk.promise : Response.json([]);
      if (url.endsWith('/nodeURLsForNode')) return dirty ? exact.promise : Response.json([{ node: 'Peer', address }]);
      if (url.endsWith('/nodes/Owner/REST/remote')) return Response.json(bindings('Peer', 'Local'));
      if (url === `${address}REST/remote`) return Response.json(bindings('Peer', 'Remote'));
      throw new Error('Unexpected synthetic request');
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(1500);
    const remote = [...graph.connections.entries()].find(([, row]) => localGraphExactAssignment(row)?.endpoint === 'Remote')![0];

    dirty = true;
    page.fetcher.mockClear();
    page.applied.mockClear();
    page.refresh.refresh();
    await advance(1500);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toContain(`${origin}/REST/nodeURLsForNode`);
    bulk.resolve(Response.json(unsafe ? [false, { node: 'Peer', address: `${address}?unsafe` }] : [false]));
    await advance(100);
    expect(page.applied.mock.lastCall?.[0].inventory).toMatchObject({ state: 'limited', reason: 'malformed-rows' });
    expect(page.refresh.scanning).toBe(true);
    if (expired) {
      await advance(3001);
      const lookup = page.fetcher.mock.calls.find(([url]) => String(url).endsWith('/nodeURLsForNode'));
      expect(lookup?.[1]?.signal?.aborted).toBe(true);
      expect(page.refresh.scanning).toBe(true); // keep the physical slot until settlement
    }
    exact.resolve(Response.json([]));
    await advance(500);
    expect(page.fetcher.mock.calls.some(([url]) => String(url).startsWith(address))).toBe(false);
    const observations = page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer');
    if (unsafe) {
      expect(observations).toMatchObject([{ outcome: 'unsuccessful', reason: 'policy-blocked', issues: ['identity-conflict', 'unsafe-route'] }]);
      expect(graph.connections.get(remote)?.historical).toBe(true);
    } else {
      expect(observations).toEqual([]);
      expect(graph.connections.get(remote)).toBeDefined();
      expect(graph.connections.get(remote)?.historical).not.toBe(true);
    }
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', counts: { pending: unsafe ? 0 : 1, unsuccessful: unsafe ? 1 : 0, noRoute: 0 } });
  });

  it('reports a real timeout when the exact lookup starts after unscoped inventory settled', async () => {
    const exact = deferred<Response>();
    const page = harness({ fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory('Owner');
      if (url.endsWith('/nodeURLs')) return Response.json([false]);
      if (url.endsWith('/nodes/Owner/REST/remote')) return Response.json(bindings('Peer', 'Local'));
      if (url.endsWith('/nodeURLsForNode')) return exact.promise;
      throw new Error('Unexpected synthetic request');
    } });
    page.start([]);
    page.refresh.refresh();
    await advance(4500);
    exact.resolve(Response.json([]));
    await advance(500);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer'))
      .toMatchObject([{ outcome: 'unsuccessful', reason: 'lookup-timeout' }]);
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', counts: { pending: 0, unsuccessful: 1, lookupFailed: 1 } });
  });

  it.each([false, true])('distinguishes a retained mixed-content warning from a real unsafe block (unsafe: %s)', async unsafe => {
    const a = { node: 'Peer', address: 'https://a.test/nodes/Peer/' };
    const b = { node: 'Peer', address: 'https://b.test/nodes/Peer/' };
    const http = { node: 'Peer', address: 'http://mixed.test/nodes/Peer/' };
    let rows = [a, b, http];
    const page = harness({ fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory();
      if (url.endsWith('/nodeURLs')) return Response.json(rows);
      if (url === 'https://a.test/REST' || url === 'https://b.test/REST') return Response.json({});
      if (url === `${a.address}REST/remote` || url === `${b.address}REST/remote`) return Response.json(bindings('Peer', 'Remote'));
      throw new Error('Unexpected synthetic request');
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(1500);
    const wire = [...graph.connections.keys()][0]!;
    expect(graph.connections.get(wire)).toBeDefined();
    const requested = page.fetcher.mock.calls.map(([url]) => String(url));
    expect(requested.filter(url => url.endsWith('/REST/remote')).sort()).toEqual([`${a.address}REST/remote`, `${b.address}REST/remote`]);
    expect(requested.some(url => url.startsWith('http://'))).toBe(false);
    expect(page.refresh.addressSession.current({ name: 'Peer', key: key('Peer'), id: localGraphNodeId(key('Peer')) })?.issues).toEqual(['mixed-content']);

    const node = unsafe ? 'Peer' : 'Unrelated';
    rows = [a, { node, address: `http://[fe80::1%25eth0]:8085/nodes/${node}/` }];
    page.fetcher.mockClear();
    page.applied.mockClear();
    page.refresh.refresh();
    await advance(500);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${origin}/REST/nodeURLs`]);
    const peerOutcomes = page.applied.mock.calls.flatMap(([batch]) => batch.results).filter(r => r.owner.name === 'Peer');
    if (unsafe) {
      expect(peerOutcomes).toMatchObject([{ outcome: 'unsuccessful', reason: 'policy-blocked', issues: ['mixed-content', 'unsafe-route'] }]);
      expect(graph.connections.get(wire)?.historical).toBe(true);
    } else {
      expect(peerOutcomes).toEqual([]);
      expect(graph.connections.get(wire)?.historical).not.toBe(true);
    }
    expect(page.addresses.mock.lastCall?.[0].has(key('Peer'))).toBe(false);
    expect(page.applied.mock.lastCall?.[0]).toMatchObject({ finish: 'complete', inventory: { state: 'limited' } });
  });

  it('re-publishes the same winner after a new alternative and preserves current wires through a dirty scan', async () => {
    const a = { node: 'Peer', address: 'https://a.test/nodes/Peer/' };
    const b = { node: 'Peer', address: 'https://b.test/nodes/Peer/' };
    let rows: unknown[] = [a];
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory();
      if (String(input).endsWith('/nodeURLs')) return Response.json(rows);
      return Response.json(bindings('Peer', 'same'));
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    for (const ads of [[a], [a, b], [a, false]]) {
      rows = ads;
      page.fetcher.mockClear();
      page.refresh.refresh();
      await advance(2000);
      expect(graph.connections.size).toBe(1);
      expect([...graph.connections.values()][0]?.historical).not.toBe(true);
      if (ads.includes(false)) {
        expect(page.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/remote'))).toHaveLength(0);
        expect(page.addresses.mock.lastCall?.[0].size).toBe(0);
      } else expect(graph.nodes.get(localGraphNodeId(key('Peer')))?.hostEvidence).toBe('a.test');
    }
  });

  it.each([false, true])('preserves omitted wires on a single-route alias collision (remember=%s)', async remember => {
    const target = { node: 'Peer', action: 'Play' };
    let actions: Record<string, typeof target> = { OldLink: target };
    const page = harness({ remember, fetch: async input => {
      if (input === '/REST') return inventory();
      if (String(input).endsWith('/nodeURLs')) return Response.json([{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }]);
      return Response.json({ actions, events: {} });
    } });
    const graph = buildLocalGraph({ locals: [] });
    if (remember) {
      const saved = new RememberedProjection(new RememberedViewState(), () => true);
      saved.attach(graph, [], startTime);
      page.applied.mockImplementation(batch => { saved.patch(batch, Date.now()); });
    } else page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(1000);
    expect(graph.connections.size).toBe(1);
    const old = [...graph.connections.keys()][0]!;
    actions = { NewLink: target, NEWLINK: target };
    page.refresh.refresh();
    await advance(1000);
    expect(page.owner('Peer')?.address?.reason).toBe('partial');
    expect(graph.connections.get(old)?.historical).toBe(true);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results).at(-1)?.outcome).toBe('partial');
    actions = {};
    page.refresh.refresh();
    await advance(1000);
    expect(graph.connections.size).toBe(0);
  });

  it.each(['full', 'rolling'])('clears lost presence for an over-limit advertisement without granting a route (%s)', async mode => {
    let count = 0;
    const page = harness({ background: mode === 'rolling', fetch: async input => {
      if (input === '/REST') return inventory();
      if (!String(input).endsWith('/nodeURLs')) throw new Error('No owner inspection allowed');
      return Response.json(Array.from({ length: count }, (_, i) => ({ node: 'Peer', address: `https://peer${i}.test/nodes/Peer/` })));
    } });
    const scan = async () => {
      if (mode === 'full') page.refresh.refresh();
      await advance(mode === 'full' ? 1000 : 130_000);
    };
    page.start([{ ...read('Peer'), source: 'remote', lookupState: 'found' }], snapshot());
    await scan();
    await scan();
    expect(page.owner('Peer')).toMatchObject({ presence: 'lost', lastConfirmedAt: startTime });
    count = 9;
    await scan();
    expect(page.owner('Peer')?.address?.reason).toBe('address-limit');
    expect(page.owner('Peer')?.lastConfirmedAt).toBeGreaterThan(startTime);
    expect(page.owner('Peer')?.presence).toBeUndefined();
    expect(page.addresses.mock.lastCall?.[0].has(key('Peer'))).toBe(false);
    expect(page.fetcher.mock.calls.every(([url]) => url === '/REST' || String(url).endsWith('/nodeURLs'))).toBe(true);
  });

  it('withdraws navigation on address overflow without downgrading wires from a comparison that never ran', async () => {
    let advertised = 2;
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory();
      const url = new URL(String(input));
      if (url.pathname === '/REST/nodeURLs') return Response.json(Array.from({ length: advertised }, (_, i) =>
        ({ node: 'Peer', address: `https://peer${i}.test/nodes/Peer/` })));
      if (url.pathname === '/REST') return Response.json({});
      return Response.json(bindings('Peer', 'Play'));
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(3000);
    const peer = key('Peer');
    const wire = [...graph.connections.keys()][0]!;
    expect(graph.connections.get(wire)?.historical).not.toBe(true);
    expect(page.addresses.mock.lastCall?.[0].has(peer)).toBe(true);

    advertised = 9;
    page.refresh.refresh();
    await advance(3000);
    expect(page.owner('Peer')?.address).toMatchObject({ reason: 'address-limit', state: 'incomplete' });
    expect(page.addresses.mock.lastCall?.[0].has(peer)).toBe(false);
    expect(graph.nodes.get(localGraphNodeId(peer))?.hostEvidence).toBeUndefined();
    expect(graph.connections.get(wire)).toBeDefined();
    expect(graph.connections.get(wire)?.historical).not.toBe(true);

    const steps = vi.spyOn(RefreshTransport.prototype, 'step');
    page.applied.mockClear();
    page.refresh.refresh(peer);
    await advance(31_000);
    expect(steps).toHaveBeenCalledTimes(1);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.results)).toEqual([]);
    expect(page.owner('Peer')?.address?.reason).toBe('address-limit');
    expect(graph.connections.get(wire)?.historical).not.toBe(true);
    expect(page.fetcher.mock.calls.filter(([input]) => String(input).endsWith('/REST/remote'))).toHaveLength(2);
  });

  it('keeps conflicting claims across full scans and rolling failures; only agreement or withdrawal restores a winner', async () => {
    let peers = ['a', 'b'];
    let mode: 'conflict' | 'failure' | 'agree' = 'conflict';
    const page = harness({ fetch: async input => {
      if (input === '/REST') return inventory();
      const url = new URL(String(input));
      if (url.pathname === '/REST/nodeURLs') return Response.json(peers.map(peer => ({ node: 'Peer', address: `https://${peer}.test/nodes/Peer/` })));
      if (url.pathname === '/REST') return Response.json({});
      if (url.hostname === 'b.test' && mode === 'failure') throw new TypeError();
      return Response.json(bindings('Peer', mode === 'conflict' ? url.host : 'same'));
    } });
    page.start([]);
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    const scan = async (manual = false) => {
      page.refresh.refresh(manual ? key('Peer') : undefined);
      await advance(3000);
      expect(page.refresh.scanning).toBe(false);
      expect(page.owner('Peer')?.presence).toBeUndefined();
      return page.owner('Peer')?.address;
    };
    expect(await scan()).toMatchObject({ state: 'conflict', reason: 'configuration-disagreement' });
    const view = page.addresses.mock.lastCall![0];
    expect(view.size).toBe(0);
    expect(graph.connections.size).toBe(0);
    mode = 'failure';
    expect(await scan(true)).toMatchObject({ state: 'conflict', reason: 'unresolved-disagreement' });
    expect(await scan()).toMatchObject({ state: 'conflict', reason: 'unresolved-disagreement' });
    expect(view.size).toBe(0);
    mode = 'agree';
    expect(await scan(true)).toMatchObject({ state: 'selected', reason: 'agreement', selected: 'https://a.test/nodes/Peer/' });
    expect(view.get(key('Peer'))).toBe('https://a.test/nodes/Peer/');
    expect(graph.connections.size).toBe(1);
    mode = 'conflict';
    expect(await scan()).toMatchObject({ state: 'conflict' });
    expect(view.size).toBe(0);
    expect([...graph.connections.values()][0]?.historical).toBe(true);
    peers = ['b'];
    expect(await scan()).toMatchObject({ state: 'selected', selected: 'https://b.test/nodes/Peer/' });
    expect(graph.nodes.get(localGraphNodeId(key('Peer')))?.hostEvidence).toBe('b.test');
    expect(view.get(key('Peer'))).toBe('https://b.test/nodes/Peer/');
    expect(page.fetcher.mock.calls.filter(([url]) => String(url).endsWith('.test/REST'))).toHaveLength(2);
  });

  it('does not carry peers from interrupted startup into a replacement scan or count reconnect twice', async () => {
    const page = harness({ fetch: async url => String(url) === '/REST' ? inventory('Owner') : Response.json([]) });
    const peer = { name: 'Peer', key: key('Peer'), id: localGraphNodeId(key('Peer')) };
    page.refresh.initial({
      results: [], localSnapshot: snapshot('Owner'), paused: false,
      discoveries: [{ owner: peer, lookupState: 'found' }],
      uiDestinations: new Map([[peer.key, 'https://peer.test/nodes/Peer/']]),
      inventory: { coverage: 'HTTP advertisements only', state: 'complete', local: 'known', rows: 1, discardedRows: 0, advertised: 1, omittedAdmissions: 0 },
      counts: { total: 2, pending: 2, read: 0, partial: 0, unsuccessful: 0,
        unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 }
    });
    await advance(1000);
    page.refresh.offline();
    page.freeze();
    page.resume();
    page.start([read('Owner')]);
    await advance(5000);
    expect(page.fetcher).not.toHaveBeenCalled(); // the replacement scan already revalidated inventory
    expect(page.owner('Peer')).toMatchObject({ presence: 'missing', lastConfirmedAt: startTime });
    expect(page.refresh.complete).toBe(true);
    expect(page.summary.mock.lastCall?.[1].has(peer.key)).toBe(false);
    expect(page.applied.mock.calls.some(([batch]) => batch.retiredKeys?.has(peer.key))).toBe(true);
  });

  it('only advances presence on fresh discovery, not a failed read of a cached route', async () => {
    const page = harness();
    const peer = { name: 'Peer', key: key('Peer'), id: localGraphNodeId(key('Peer')) };
    const failed = { owner: peer, source: 'remote', lookupState: 'found', outcome: 'unsuccessful',
      reason: 'transport', issues: [], attempts: ['transport'] } as const;
    let cached = true;
    vi.spyOn(RefreshTransport.prototype, 'routeIdentity').mockImplementation(k =>
      k === peer.key && cached ? 'https://peer.test/nodes/Peer/' : undefined);
    const fresh = { ...failed, confirmedDiscovery: true as const };
    const reads = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValueOnce(failed).mockResolvedValueOnce(fresh);
    page.start([read('Owner', bindings('Peer', 'Play')), { ...read('Peer'), owner: peer, source: 'remote', lookupState: 'found' }], snapshot('Owner'));
    const confirmed = page.owner('Peer')?.lastConfirmedAt;
    expect(confirmed).toBe(startTime);

    await advance(3000);
    page.refresh.refresh(peer.key);
    await advance(100);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(page.owner('Peer')).toMatchObject({ lastConfirmedAt: confirmed, unavailable: true });
    expect(page.owner('Peer')?.lastAttempt).toBeGreaterThan(startTime);

    // A fresh exact lookup succeeded but the subsequent GET evicted its route.
    cached = false;
    await advance(3000);
    page.refresh.refresh(peer.key);
    await advance(100);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(page.owner('Peer')?.lastConfirmedAt).toBeGreaterThan(startTime + 3000);
    expect(page.owner('Peer')?.unavailable).toBe(true);
  });

  it('accepts save hints between local admission and first progress without authorizing other owners', async () => {
    const page = harness();
    page.refresh.startupLocals(snapshot('Owner'));
    page.save();
    expect(page.refresh.acceptStartupOwner(ownerKey)).toBe(false);
    expect(page.refresh.acceptStartupOwner(key('Elsewhere'))).toBe(true);
    const readOwner = vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(read('Owner'));
    page.start([], snapshot('Owner'));
    await advance(100);
    expect(readOwner).toHaveBeenCalledOnce();
    expect(page.refresh.acceptStartupOwner(ownerKey)).toBe(true);
  });

  it('restarts a manual scan after connectivity loss instead of resuming its old owner routes', async () => {
    const delayed = deferred<Response>();
    let calls = 0;
    const page = harness({ fetch: async url => {
      if (String(url) === '/REST') return ++calls === 1 ? delayed.promise : inventory('Replacement');
      return Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest);
    } });
    page.start([]);
    page.refresh.refresh();
    await advance(50);
    page.refresh.offline();
    page.freeze();
    delayed.resolve(inventory('Old'));
    await advance(500);
    page.resume();
    await advance(2000);
    expect(calls).toBe(2);
    expect(page.fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('/remote')))
      .toEqual([`${origin}/nodes/Replacement/REST/remote`]);
    expect(page.refresh.scanning).toBe(false);
  });

  it('invalidates runtime faults immediately when an inventory failure revokes the validated route', async () => {
    let route: string | undefined = 'confirmed-route';
    const page = harness({ health: true, background: true });
    vi.spyOn(RefreshTransport.prototype, 'routeIdentity').mockImplementation(() => route);
    vi.spyOn(RefreshTransport.prototype, 'status').mockResolvedValue({
      Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'ResolutionFailure', bindingStateSeqNum: 8 }
    });
    vi.spyOn(RefreshTransport.prototype, 'inventory').mockImplementation(async () => {
      route = undefined;
      throw new Error('Inventory unavailable');
    });
    page.start([read('Owner', bindings('Owner', 'Start'))]);
    await advance(100);
    expect(page.owner()?.samples[0]?.fault).toBe(true);
    await advance(60_000);
    expect(page.owner()?.samples).toEqual([]);
  });

  it('remembers remote retirement until the last incoming reference also disappears', async () => {
    let peer = true, assigned = true;
    const page = harness({ fetch: async url => {
      const path = String(url);
      if (path === '/REST') return inventory('Owner');
      if (path.endsWith('/nodeURLs')) return Response.json(peer ? [{ node: 'Peer', address: 'https://peer.test/nodes/Peer/' }] : []);
      if (path.endsWith('/nodeURLsForNode')) return Response.json([]);
      return Response.json(path.includes('/Owner/') && assigned ? bindings('Peer', 'Play') : atRest);
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    const card = () => graph.nodes.get(localGraphNodeId(key('Peer')))!;
    page.start([]);
    for (const step of [1, 2, 3]) {
      peer = step === 1;
      assigned = step !== 3;
      page.refresh.refresh();
      await advance(3000);
      expect(page.refresh.scanning).toBe(false);
      if (step < 3) expect(lastKnownAt(card())).toBeUndefined();
    }
    expect(lastKnownAt(card())).toBeDefined();
  });

  it('does not treat a host cooldown as a failed inventory or a new status observation', async () => {
    const skip = new DOMException('Host cooldown', 'AbortError');
    const original = bindings('Owner', 'Start');
    const wired = { Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'Wired', bindingStateSeqNum: 1 } };
    vi.spyOn(RefreshTransport.prototype, 'read').mockResolvedValue(read('Owner', original));
    const status = vi.spyOn(RefreshTransport.prototype, 'status').mockResolvedValueOnce(wired).mockRejectedValue(skip);
    const inventoryPoll = vi.spyOn(RefreshTransport.prototype, 'inventory').mockRejectedValue(skip);
    const page = harness({ background: true, health: true });
    page.start([read('Owner', original)]);
    await advance(100);
    const first = page.owner()?.samples;
    expect(first).toMatchObject([{ state: 'Wired', fault: false }]);
    await advance(70_000);
    expect(inventoryPoll).toHaveBeenCalled();
    // A skipped admission is rescheduled, not charged as a transport failure.
    expect(status.mock.calls.length).toBeGreaterThan(1);
    expect(page.owner()?.samples).toEqual(first);
    expect(page.summary).not.toHaveBeenCalled();
  });

  it('publishes and checks a peer retained from a limited HTTP poll when the same advertisement becomes complete', async () => {
    const peer = { node: 'Peer', address: 'https://peer.test/nodes/Peer/' };
    let polls = 0, reads = 0;
    const page = harness({ background: true, fetch: async url => {
      if (String(url) === '/REST') return inventory();
      if (String(url).endsWith('/nodeURLs')) return Response.json(++polls === 1 ? [peer, false] : [peer]);
      if (String(url) === `${peer.address}REST/remote`) { reads++; return Response.json(bindings('Peer', 'Play')); }
      throw new Error(`Unexpected request ${String(url)}`);
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    await advance(130_000);
    expect(page.summary.mock.lastCall?.[0].inventory.state).toBe('limited');
    expect(page.summary.mock.lastCall?.[1].has(key('Peer'))).toBe(true);
    await advance(150_000);
    expect(polls).toBe(2);
    expect(page.summary.mock.lastCall?.[0].inventory.state).toBe('complete');
    expect(graph.nodes.get(localGraphNodeId(key('Peer')))).toMatchObject({ hostEvidence: 'peer.test', lookupState: 'found' });
    expect(reads).toBe(1);
    expect(graph.connections.size).toBe(1);
    expect(page.owner('Peer')?.unavailable).toBe(false);
    await advance(125_000);
    expect(page.applied.mock.calls.flatMap(([batch]) => batch.discoveries)).toHaveLength(1);
  });

  it('recovers unrelated single and multi routes from an unscoped scan in an attributable rolling poll, then manually refreshes', async () => {
    const ad = (node: string, host: string) => ({ node, address: `https://${host}.test/nodes/${node}/` });
    const single = ad('Single', 'one');
    const multi = [ad('Multi', 'one'), ad('Multi', 'two')];
    const bad = { node: 'Bad', address: 'http://[fe80::1%25eth0]:8085/nodes/Bad/' };
    const clean = [single, ...multi];
    let rows: unknown[] = [...clean, false];
    let endpoint = 'Initial';
    const page = harness({ background: true, fetch: async input => {
      const url = String(input);
      if (url === '/REST') return inventory();
      if (url.endsWith('/nodeURLs')) return Response.json(rows);
      const node = clean.find(row => url === `${row.address}REST/remote`)?.node;
      if (node) return Response.json(bindings(node, endpoint));
      if (url === 'https://one.test/REST' || url === 'https://two.test/REST') return Response.json({});
      throw new Error('Unexpected synthetic request');
    } });
    const graph = buildLocalGraph({ locals: [] });
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(500);
    const gets = () => page.fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('/REST/remote'));
    expect(gets()).toEqual([]);
    expect(page.addresses.mock.lastCall?.[0].size).toBe(0);
    const lastComplete = page.refresh.lastInventory;

    rows = [...clean, bad, ad('Bad', 'one')];
    await advance(150_000);
    expect(page.summary.mock.lastCall?.[0].inventory).toMatchObject({ state: 'limited', discardedRows: 1 });
    expect(page.refresh.lastInventory).toBe(lastComplete);
    for (const { node, address } of [single, multi[0]!]) {
      expect(graph.nodes.get(localGraphNodeId(key(node)))).toMatchObject({ hostEvidence: 'one.test', lookupState: 'found' });
      expect(page.owner(node)?.address).toMatchObject({ state: 'selected', selected: address });
      expect(page.addresses.mock.lastCall?.[0].get(key(node))).toBe(address);
      expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), node)).toContain('Initial');
    }
    expect(gets().sort()).toEqual(clean.map(row => `${row.address}REST/remote`).sort());
    expect(page.addresses.mock.lastCall?.[0].has(key('Bad'))).toBe(false);

    endpoint = 'Manual';
    page.refresh.refresh(key('Multi'));
    await advance(500);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), 'Multi').at(-1)).toBe('Manual');
    expect(page.addresses.mock.lastCall?.[0].get(key('Multi'))).toBe(multi[0]!.address);
    expect(gets().every(url => clean.some(row => url === `${row.address}REST/remote`))).toBe(true);
  });

  it.each(['poll', 'full scan'])('retains remote wires through a limited %s, retires the host and owned wires on omission, then restores them', async mode => {
    const peer = { node: 'Peer', address: 'https://peer.test/nodes/Peer/' };
    let rows: unknown[] = [peer];
    const page = harness({ background: true, fetch: async url => {
      if (String(url) === '/REST') return inventory();
      if (String(url).endsWith('/nodeURLs')) return Response.json(rows);
      if (String(url).endsWith('/nodeURLsForNode')) return Response.json([peer]);
      if (String(url) === `${peer.address}REST/remote`) return Response.json(bindings('Peer', 'Play'));
      throw new Error(`Unexpected request ${String(url)}`);
    } });
    const graph = buildLocalGraph({ locals: [] });
    const node = () => graph.nodes.get(localGraphNodeId(key('Peer')));
    const wire = () => [...graph.connections.values()][0];
    page.applied.mockImplementation(batch => applyUnmountedRefresh(graph, batch));
    page.start([]);
    page.refresh.refresh();
    await advance(500);
    expect(node()?.hostEvidence).toBe('peer.test');
    expect(wire()).toBeDefined();
    rows = [false];
    if (mode === 'full scan') page.refresh.refresh();
    await advance(mode === 'full scan' ? 500 : 130_000);
    expect(page.summary.mock.lastCall?.[0].inventory.state).toBe('limited');
    expect(node()?.hostEvidence).toBe('peer.test');
    expect(wire()?.historical).not.toBe(true);
    expect(page.owner('Peer')?.presence).toBeUndefined();
    rows = [];
    if (mode === 'full scan') page.refresh.refresh();
    await advance(mode === 'full scan' ? 500 : 150_000);
    expect(page.owner('Peer')?.presence).toBe('missing');
    expect(page.addresses.mock.lastCall?.[0].has(key('Peer'))).toBe(false);
    expect(node()?.hostEvidence).toBeUndefined();
    expect(lastKnownAt(node()!)).toBeDefined();
    expect(node()?.lookupState).toBeUndefined();
    expect(wire()?.historical).toBe(true);
    rows = [peer];
    await advance(125_000);
    expect(page.owner('Peer')?.presence).toBeUndefined();
    expect(node()?.hostEvidence).toBe('peer.test');
    expect(wire()?.historical).not.toBe(true);
  });

  it('coalesces early manual refresh until the empty preview is attached', async () => {
    const page = harness({ fetch: async url => String(url) === '/REST' ? inventory('Owner') :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.refresh.refresh();
    page.refresh.refresh();
    await advance(500);
    expect(page.fetcher).not.toHaveBeenCalled();
    page.start([]);
    await advance(500);
    expect(page.applied.mock.calls.filter(([batch]) => batch.finish)).toHaveLength(1);
    expect(page.owner()?.name).toBe('Owner');
    expect(page.refresh.scanning).toBe(false);
  });

  it('publishes the first complete poll after a limited full scan already omitted the owner', async () => {
    let limited = true;
    const page = harness({ background: true, fetch: async url => String(url) === '/REST'
      ? limited ? Response.json({ nodes: { Invalid: 5 } }) : inventory()
      : Response.json([]) });
    page.start([read('Owner', bindings('Owner', 'Start'))]);
    page.refresh.refresh();
    await advance(500);
    expect(page.refresh.scanning).toBe(false);
    expect(page.summary.mock.lastCall?.[0].inventory.local).toBe('limited');
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(false);
    expect(page.owner()?.presence).toBeUndefined();
    page.applied.mockClear();
    limited = false;
    await advance(65_000);
    expect(page.owner()?.presence).toBe('missing');
    expect(page.applied.mock.calls.map(([batch]) => batch.localSnapshot)).toEqual([snapshot()]);
    await advance(65_000);
    expect(page.applied).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('honors a canonical save for a newly discovered local while a peer is held (layout leased: %s)', async leased => {
    const peer = deferred<Response>();
    const name = 'Front Room';
    let reads = 0;
    const page = harness({ savePath: 'FrontRoom', fetch: async url => {
      switch (String(url)) {
        case '/REST': return inventory(name, 'Peer');
        case `${origin}/REST/nodeURLs`: return Response.json([]);
        case `${origin}/nodes/FrontRoom/REST/remote`: return Response.json(bindings('Peer', ++reads === 1 ? 'Before' : 'Saved'));
        case `${origin}/nodes/Peer/REST/remote`: return peer.promise;
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    page.start([]);
    if (leased) page.holdLayout();
    page.refresh.refresh();
    await advance(500);
    expect(endpoints(page.publish.mock.calls.map(([batch]) => batch), name)).toEqual(['Before']);
    page.applied.mockClear();
    page.save();
    page.save();
    await advance(500);
    expect(reads).toBe(1);
    expect(page.refresh.scanning).toBe(true);
    peer.resolve(Response.json(atRest));
    await advance(500);
    if (leased) expect(reads).toBe(1);
    page.releaseLayout();
    await advance(500);
    expect(page.refresh.scanning).toBe(false);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), name)).toEqual(['Saved']);
    expect(reads).toBe(2);
  });

  it('does not let a queued local save dispatch against a replacement remote member', async () => {
    const local = deferred<Response>();
    const targeted = vi.spyOn(RefreshTransport.prototype, 'read');
    const page = harness({ fetch: async url => {
      if (String(url) === '/REST') return local.promise;
      if (String(url) === 'https://peer.test/nodes/Owner/REST/remote') return Response.json(bindings('Owner', 'Replacement'));
      return Response.json([{ node: 'Owner', address: 'https://peer.test/nodes/Owner/' }]);
    } });
    page.start([read('Owner')]);
    page.save();
    page.refresh.refresh();
    local.resolve(inventory());
    await advance(10_000);
    expect(page.refresh.scanning).toBe(false);
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(true);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), 'Owner')).toEqual(['Replacement']);
    expect(targeted).not.toHaveBeenCalled();
  });

  it.each(['before submission', 'during lease'])('releases a targeted publication superseded by a save %s', async timing => {
    const targeted = vi.spyOn(RefreshTransport.prototype, 'read')
      .mockResolvedValueOnce(read('Owner', bindings('Owner', 'Stale')))
      .mockResolvedValueOnce(read('Owner', bindings('Owner', 'Saved')));
    const page = harness();
    page.start([read('Owner')]);
    page.holdLayout();
    // Re-entrant invalidation can happen before the abort listener is installed.
    if (timing === 'before submission') page.addresses.mockImplementationOnce(page.save);
    page.refresh.refresh(ownerKey);
    await advance(10);
    if (timing === 'during lease') {
      expect(page.publish).toHaveBeenCalledTimes(1);
      page.save();
    }
    await advance(REFRESH_REQUEST_SPACING_MS);
    expect(targeted).toHaveBeenCalledTimes(2);
    expect(page.applied).not.toHaveBeenCalled();
    page.releaseLayout();
    await advance(10);
    expect(endpoints(page.applied.mock.calls.map(([batch]) => batch), 'Owner')).toEqual(['Saved']);
    expect(page.owner()?.checking).toBe(false);
  });

  it.each(['save', 'full reconfiguration'] as const)('rejects late health after %s and accepts fresh health', async cause => {
    const original = bindings('Owner', 'Start');
    const replacement = { ...original, actions: { ...original.actions, Extra: { node: 'Owner', action: 'Stop' } } };
    const late = deferred<unknown>();
    const stale = { Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'ResolutionFailure', bindingStateSeqNum: 10 } };
    const fresh = { Link: { name: 'Link', node: 'Owner', action: 'Start', bindingState: 'Wired', bindingStateSeqNum: 1 } };
    let value = original;
    vi.spyOn(RefreshTransport.prototype, 'read').mockImplementation(async () => read('Owner', value));
    const status = vi.spyOn(RefreshTransport.prototype, 'status').mockReturnValueOnce(late.promise).mockResolvedValue(fresh);
    const observe = vi.spyOn(OwnerHealth.prototype, 'observe');
    const page = harness({ health: true, fetch: async url => String(url) === '/REST' ? inventory('Owner') :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : value) });
    page.start([read('Owner', original)]);
    page.refresh.refresh(ownerKey);
    await advance(REFRESH_REQUEST_SPACING_MS + 10);
    expect(status).toHaveBeenCalledTimes(1);
    const oldSignal = status.mock.calls[0]![2];
    expect(oldSignal.aborted).toBe(false);

    value = replacement;
    if (cause === 'save') {
      page.save();
      expect(page.owner()).toMatchObject({ eligible: 0, samples: [] });
    } else {
      page.refresh.refresh();
      await advance(500);
      expect(page.refresh.scanning).toBe(false);
      expect(page.owner()).toMatchObject({ eligible: 2, samples: [] });
    }
    // Return a matching alias and endpoint despite cancellation, as if the
    // transport's completion was already queued when the old revision retired.
    late.resolve(stale);
    await advance(0);
    expect(observe).not.toHaveBeenCalledWith(ownerKey, 'action', stale, expect.any(Number));
    expect(page.owner()?.samples).toEqual([]);
    await advance(2 * REFRESH_REQUEST_SPACING_MS + 20);
    expect(page.owner()).toMatchObject({ eligible: 2, samples: [{ alias: 'Link', state: 'Wired', fault: false }] });
  });

  it('does not apply a pre-save full result queued behind a layout lease, and still finishes the pass', async () => {
    let endpoint = 'PreSave';
    const page = harness({ fetch: async url => {
      switch (String(url)) {
        case '/REST': return inventory('Owner', 'Other');
        case `${origin}/REST/nodeURLs`: return Response.json([]);
        case `${origin}/nodes/Owner/REST/remote`: return Response.json(bindings('Owner', endpoint));
        case `${origin}/nodes/Other/REST/remote`: return Response.json(bindings('Other', 'Unrelated'));
        default: throw new Error(`Unexpected request ${String(url)}`);
      }
    } });
    page.start([read('Owner', bindings('Owner', 'Startup')), read('Other')]);
    page.holdLayout();
    page.refresh.refresh();
    await advance(500);
    expect(endpoints(page.publish.mock.calls.map(([batch]) => batch), 'Owner')).toEqual(['PreSave']);
    expect(page.applied).not.toHaveBeenCalled();
    expect(page.refresh.scanning).toBe(true);

    endpoint = 'Saved';
    page.save();
    page.releaseLayout();
    await advance(500);
    const batches = page.applied.mock.calls.map(([batch]) => batch);
    expect.soft(endpoints(batches, 'Owner')).toEqual(['Saved']);
    expect.soft(endpoints(batches, 'Other')).toEqual(['Unrelated']);
    expect(page.refresh.scanning).toBe(false);
  });

  it('freezes in-flight full discovery and resumes the same pass without publishing while hidden', async () => {
    const local = deferred<Response>();
    const page = harness({ fetch: async url => String(url) === '/REST' ? local.promise :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.start([]);
    page.refresh.refresh();
    await advance(50);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${origin}/REST/nodeURLs`]);
    page.freeze();
    page.publish.mockClear();
    page.changed.mockClear();
    local.resolve(inventory('Owner'));
    await advance(500);
    expect(page.publish).not.toHaveBeenCalled();
    expect(page.changed).not.toHaveBeenCalled();
    expect(page.fetcher).toHaveBeenCalledTimes(2);
    expect(page.refresh.scanning).toBe(true);

    page.resume();
    await advance(500);
    expect(page.fetcher.mock.calls.map(([url]) => String(url))).toEqual(['/REST', `${origin}/REST/nodeURLs`, `${origin}/nodes/Owner/REST/remote`]);
    expect(page.applied.mock.calls.filter(([batch]) => batch.finish)).toHaveLength(1);
    expect(page.refresh.scanning).toBe(false);
    expect(page.owner()).toMatchObject({ name: 'Owner', presence: undefined, unavailable: false });
  });

  it('keeps an omitted card, marks it lost after two complete local polls, and clears the warning on recovery', async () => {
    let present = false;
    const page = harness({ background: true, fetch: async url => String(url) === '/REST' ? inventory(...(present ? ['Owner'] : [])) :
      Response.json(String(url).endsWith('/nodeURLs') ? [] : atRest) });
    page.start([read('Owner')]);
    await advance(65_000);
    expect(page.owner()).toMatchObject({ presence: 'missing', lastConfirmedAt: startTime });
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(false);
    await advance(60_000);
    expect(page.owner()).toMatchObject({ presence: 'lost', lastConfirmedAt: startTime });

    present = true;
    await advance(65_000);
    expect(page.owner()?.presence).toBeUndefined();
    expect(page.owner()!.lastConfirmedAt).toBeGreaterThan(startTime);
    expect(page.summary.mock.lastCall?.[1].has(ownerKey)).toBe(true);
  });

  it('counts a complete omission even if the remembered presence read settles later', async () => {
    const saved = deferred<ReadonlyMap<string, presenceStore.ConfirmedPresence>>();
    vi.spyOn(presenceStore, 'openRememberedPresenceStore').mockReturnValue({ read: () => saved.promise,
      checkpoint: async rows => rows, remove: async () => new Map() });
    const page = harness({ remember: true, fetch: async url => String(url) === '/REST' ? inventory() : Response.json([]) });
    page.refresh.remember(ownerKey, 'Owner');
    page.start([], snapshot(), 'pending');
    page.refresh.refresh();
    await advance(500);
    expect(page.refresh.scanning).toBe(false);
    expect(page.refresh.complete).toBe(true);
    expect(page.owner()?.lastConfirmedAt).toBeUndefined();

    saved.resolve(new Map([[ownerKey, { source: 'local', lastConfirmedAt: startTime - 1_000 }]]));
    await advance(0);
    expect.soft(page.owner()).toMatchObject({ presence: 'missing', lastConfirmedAt: startTime - 1_000 });
    page.refresh.refresh();
    await advance(500);
    expect(page.owner()?.presence).toBe('lost');
  });

  it('updates freshness for an identical owner read without publishing another graph patch', async () => {
    const input = bindings('Owner', 'Start');
    const rollingRead = vi.spyOn(RefreshTransport.prototype, 'read').mockImplementation(async () => read('Owner', input));
    const page = harness();
    page.start([read('Owner', input)]);
    await advance(100);
    page.changed.mockClear();
    page.refresh.refresh(ownerKey);
    await advance(10);
    expect(rollingRead).toHaveBeenCalledTimes(1);
    expect(page.owner()).toMatchObject({ lastRead: startTime + 100, checking: false, unavailable: false });
    expect(page.changed).toHaveBeenCalledWith(new Set([ownerKey]));
    expect(page.publish).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { getPageEnrichmentLimiter } from '../src/experiments/konva-canvas/enrichment-limiter';
import { maxEnrichmentResponseBytes, ownerFromName } from '../src/experiments/konva-canvas/enrichment-transport';
import type { LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { RefreshQueue } from '../src/experiments/konva-canvas/refresh-queue';
import { RefreshTransport } from '../src/experiments/konva-canvas/refresh-transport';
import type { RemoteEnrichmentBatch } from '../src/experiments/konva-canvas/remote-enrichment';
import { createUiDestinationEvidence } from '../src/experiments/konva-canvas/ui-destination-evidence';

const page = 'https://page.test';
const peer = 'https://peer.test';
const moved = 'https://moved.test';
const alpha = ownerFromName('Alpha');
const beta = ownerFromName('Beta');
const signal = () => new AbortController().signal;
const ad = (node: string, base = peer, path = node) => ({ node, address: `${base}/nodes/${path}/` });
const config = { actions: {}, events: {} };
const emptyLocal = { owners: [], inventory: { state: 'complete', rows: 0, discardedRows: 0 } } as const;

function batch(delta: Partial<RemoteEnrichmentBatch<LocalGraph>>): RemoteEnrichmentBatch<LocalGraph> {
  return {
    discoveries: [], results: [], paused: false,
    inventory: { local: 'known', coverage: 'HTTP advertisements only', state: 'complete', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
    counts: { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 },
    ...delta
  };
}

function fixture(handler: typeof fetch = async () => Response.json(config)) {
  const fetcher = vi.fn<typeof fetch>(handler);
  const win = { location: new URL(page), fetch: fetcher, performance, setTimeout, clearTimeout } as unknown as Window;
  vi.stubGlobal('window', win);
  vi.stubGlobal('fetch', fetcher);
  const transport = new RefreshTransport(win);
  transport.seed(batch({ localSnapshot: emptyLocal }));
  const limiter = getPageEnrichmentLimiter(win);
  const urls = () => fetcher.mock.calls.map(([url]) => String(url));
  return { win, transport, fetcher, limiter, urls };
}

function destinations(...rows: [string, string][]) {
  const claims = createUiDestinationEvidence();
  for (const [key, url] of rows) claims.set(key, 'inventory', () => url);
  claims.confirmInventory();
  return claims;
}

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
};

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('refresh request authority', () => {
  it('compares only freshly reaffirmed alternatives after a scoped poll and an exact reply', async () => {
    const a = ad('Alpha'), b = ad('Alpha', moved);
    const invalid = { node: 'Bad', address: 'http://[fe80::1%25eth0]:8085/nodes/Bad/' };
    let polls = 0;
    const { transport, urls } = fixture(async input => {
      const url = String(input);
      if (url === `${page}/REST/nodeURLs`) return Response.json(++polls === 1 ? [a, b] : [a, invalid]);
      if (url === `${page}/REST/nodeURLsForNode`) return Response.json([b]);
      if (url === `${peer}/REST` || url === `${moved}/REST`) return Response.json({});
      if (url === `${a.address}REST/remote` || url === `${b.address}REST/remote`) return Response.json(config);
      throw new Error('Unexpected synthetic request');
    });
    await transport.inventory('http', signal(), false);
    await expect(transport.inventory('http', signal(), false)).resolves.toMatchObject({
      limited: 'malformed-rows', scoped: true, advertisements: expect.arrayContaining([expect.objectContaining({ owner: alpha, routes: [] })])
    });
    const result = transport.read(alpha, signal(), true);
    await vi.advanceTimersByTimeAsync(12_000);
    await expect(result).resolves.toMatchObject({ outcome: 'read', hostEvidence: 'moved.test', confirmedDiscovery: true });
    expect(transport.destinations().get(alpha.key)).toBe(b.address);
    expect(urls()).toEqual([`${page}/REST/nodeURLs`, `${page}/REST/nodeURLs`, `${page}/REST/nodeURLsForNode`,
      `${moved}/REST`, `${peer}/REST`, `${b.address}REST/remote`, `${a.address}REST/remote`]);
  });

  it('cannot clear disagreement with a narrower exact answer after bulk timeout', async () => {
    const held = deferred<Response>();
    let poll = 0;
    const { transport } = fixture(async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/nodeURLs')) {
        if (++poll === 2) return held.promise;
        return Response.json(poll === 1 ? [ad('Alpha'), ad('Alpha', moved)] : [ad('Alpha')]);
      }
      if (url.pathname.endsWith('/nodeURLsForNode')) return Response.json([ad('Alpha')]);
      return Response.json(url.origin === moved ? { actions: { A: { node: 'Alpha', action: 'Start' } }, events: {} } : config);
    });
    await transport.inventory('http', signal(), false);
    const first = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await first).outcome).toBe('unsuccessful');
    expect(transport.addresses.diagnostics(alpha.key)?.reason).toBe('configuration-disagreement');
    const expired = expect(transport.inventory('http', signal(), false)).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(3001);
    await expired;
    expect((await transport.read(alpha, signal(), false)).outcome).toBe('unsuccessful');
    expect(transport.addresses.diagnostics(alpha.key)?.reason).toBe('unresolved-disagreement');
    expect(transport.destinations().size).toBe(0);
    held.resolve(Response.json([]));
    await transport.inventory('http', signal(), false);
    expect((await transport.read(alpha, signal(), false)).outcome).toBe('read');
  });

  it('discards a staged sleeping body when the operator requests a fresh comparison', async () => {
    let changed = false;
    const { transport, urls } = fixture(async input => {
      if (String(input).endsWith('/nodeURLs')) return Response.json([ad('Alpha'), ad('Alpha', moved)]);
      return Response.json(changed && String(input).startsWith(moved) ? { actions: { B: { node: 'Alpha', action: 'Stop' } }, events: {} } : config);
    });
    await transport.inventory('http', signal(), false);
    transport.addresses.defer(peer, 60_000);
    const sleeping = expect(transport.read(alpha, signal(), true)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(5000);
    await sleeping;
    changed = true;
    const fresh = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await fresh).outcome).toBe('unsuccessful');
    expect(urls().filter(url => url.endsWith('/remote'))).toEqual([moved, moved, peer].map(host => `${host}/nodes/Alpha/REST/remote`));
    expect(transport.addresses.diagnostics(alpha.key)?.state).toBe('conflict');
  });

  it('bounds exact-discovered comparisons at four, yielding sleeping slots to runnable owners', async () => {
    const owners = Array.from({ length: 6 }, (_, i) => ownerFromName(`Peer${i}`));
    const { transport, urls } = fixture(async (input, init) => {
      if (String(input).endsWith('/nodeURLsForNode')) {
        const { name } = JSON.parse(String(init?.body)) as { name: string };
        return Response.json([ad(name, moved), ad(name, peer)]);
      }
      return Response.json(config);
    });
    transport.addresses.defer(peer, 60_000);
    const drive = async (owner: typeof alpha) => {
      for (let i = 0; i < 6; i++) {
        const step = transport.step(owner, signal(), true);
        await vi.advanceTimersByTimeAsync(2000);
        const outcome = await step;
        if (outcome !== 'continue') return outcome;
      }
      throw new Error('Owner failed to yield');
    };
    for (const owner of owners) expect(await drive(owner)).toBe('deferred');
    const successful = () => urls().filter(url => url.startsWith(moved) && url.endsWith('/remote'));
    expect(successful()).toHaveLength(6);
    expect(urls().some(url => url.startsWith(peer))).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    // Resume the newest four first. Only the evicted two must read both
    // candidates again, and nobody should have to pay for a second lookup.
    for (const owner of owners.reverse()) expect(await drive(owner)).toMatchObject({ outcome: 'read', confirmedDiscovery: true });
    expect(successful()).toHaveLength(8);
    expect(urls().filter(url => url.endsWith('/nodeURLsForNode'))).toHaveLength(6);
  });

  it('allows one coalesced subscriber to cancel without aborting its peer', async () => {
    const held = deferred<Response>();
    const { transport, fetcher, limiter } = fixture(async input => String(input).endsWith('/nodeURLs')
      ? Response.json([ad('Alpha')]) : held.promise);
    await transport.inventory('http', signal(), false);
    const controller = new AbortController();
    const cancelled = expect(transport.read(alpha, controller.signal, false)).rejects.toMatchObject({ name: 'AbortError' });
    const joined = transport.read(alpha, signal(), false);
    controller.abort();
    await cancelled;
    expect(limiter.active).toBe(1);
    expect(fetcher.mock.lastCall?.[1]?.signal?.aborted).toBe(false);
    held.resolve(Response.json(config));
    await expect(joined).resolves.toMatchObject({ outcome: 'read', hostEvidence: 'peer.test' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('coalesces a comparison, retains its winner during recheck and revokes outstanding health on failure', async () => {
    const held = deferred<Response>();
    const check = deferred<Response>();
    let recheck = false;
    const { transport, urls } = fixture(async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('nodeURLs')) return Response.json([ad('Alpha'), ad('Alpha', moved)]);
      if (url.pathname.endsWith('remoteActions')) return held.promise;
      if (url.pathname.endsWith('remote') && recheck && url.origin === moved) return check.promise;
      return Response.json(config);
    });
    await transport.inventory('http', signal(), false);
    const view = transport.destinations();
    const first = transport.read(alpha, signal(), false);
    const joined = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(500);
    expect(await joined).toBe(await first);
    expect(urls().filter(url => url.endsWith('/remote'))).toHaveLength(2);
    expect(view.get(alpha.key)).toBe(ad('Alpha', moved).address);
    const status = expect(transport.status(alpha, 'action', signal(), false)).rejects.toMatchObject({ name: 'AbortError' });
    recheck = true;
    const rerun = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(500);
    expect(view.get(alpha.key)).toBe(ad('Alpha', moved).address);
    check.resolve(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(500);
    await expect(rerun).resolves.toMatchObject({ outcome: 'read', hostEvidence: 'peer.test', attempts: ['transport'] });
    expect(view.get(alpha.key)).toBe(ad('Alpha').address);
    held.resolve(Response.json({}));
    await status;
    await transport.status(alpha, 'event', signal(), false);
    expect(urls().at(-1)).toBe(`${peer}/nodes/Alpha/REST/remoteEvents`);
    expect(urls().filter(url => url.endsWith('/REST'))).toHaveLength(2);
  });

  it('meters one physical step at a time and preserves staged evidence through an identical inventory', async () => {
    const times: number[] = [];
    const { transport, urls } = fixture(async input => {
      times.push(performance.now());
      return Response.json(String(input).endsWith('/nodeURLs') ? [ad('Alpha'), ad('Alpha', moved)] : config);
    });
    await transport.inventory('http', signal(), true);
    const step = async () => {
      const promise = transport.step(alpha, signal(), true);
      await vi.advanceTimersByTimeAsync(2000);
      return promise;
    };
    expect(await step()).toBe('continue');
    expect(await step()).toBe('continue');
    expect(await step()).toBe('continue');
    expect(transport.routeIdentity(alpha.key)).toBeUndefined();
    const inventory = transport.inventory('http', signal(), true);
    await vi.advanceTimersByTimeAsync(2000);
    await inventory;
    expect(await step()).toMatchObject({ outcome: 'read' });
    expect(times).toEqual([0, 2000, 4000, 6000, 8000, 10000]);
    expect(urls().filter(url => url.endsWith('remote'))).toEqual([`${moved}/nodes/Alpha/REST/remote`, `${peer}/nodes/Alpha/REST/remote`]);
  });
  it('uses a validated inventory path, not the owner spelling or a peer claim, without an extra lookup', async () => {
    const { transport, fetcher, urls } = fixture(async (url) => String(url) === '/REST'
      ? Response.json({ nodes: { Alpha: { name: 'A lpha (local)' } } }) : Response.json(config));
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address]).view }));
    const local = await transport.inventory('local', signal(), false);
    expect(local.owners).toMatchObject([{ name: 'A lpha (local)', localPathName: 'A lpha (local)', status: 'unread' }]);
    await expect(transport.read(ownerFromName('ALPHA (label)'), signal(), false)).resolves.toMatchObject({ outcome: 'read', source: 'local' });
    await expect(transport.status(alpha, 'event', signal(), false)).resolves.toEqual(config);
    expect(urls()).toEqual(['/REST', `${page}/nodes/Alpha/REST/remote`, `${page}/nodes/Alpha/REST/remoteEvents`]);
    for (const [, init] of fetcher.mock.calls) expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  });

  it('blocks ambiguous local ownership and does not promote a local omission in a limited snapshot to a peer', async () => {
    const { transport, fetcher, urls } = fixture();
    fetcher.mockResolvedValueOnce(Response.json({ nodes: { a: { name: 'Alpha' }, b: { name: 'ALPHA' } } }));
    await transport.inventory('local', signal(), false);
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful', source: 'local', reason: 'policy-blocked' });
    fetcher.mockResolvedValueOnce(Response.json({ nodes: { malformed: 1 } }));
    await expect(transport.inventory('local', signal(), false)).resolves.toMatchObject({ inventory: { state: 'limited' } });
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful', source: 'local', reason: 'policy-blocked' });
    expect(urls()).toEqual(['/REST', '/REST']);
  });

  it('uses current startup routes without lookup, observes revocation, and uses a fresh exact lookup for the new route', async () => {
    const { transport, fetcher, urls } = fixture(async (url) => String(url).endsWith('/nodeURLsForNode')
      ? Response.json([ad('Alpha', moved)]) : Response.json(config));
    const claims = destinations([alpha.key, ad('Alpha').address]);
    transport.seed(batch({ uiDestinations: claims.view }));
    await expect(transport.status(alpha, 'action', signal(), false)).resolves.toEqual(config);
    claims.clear();
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({
      source: 'remote', outcome: 'read', hostEvidence: 'moved.test', confirmedDiscovery: true
    });
    await expect(transport.status(alpha, 'event', signal(), false)).resolves.toEqual(config);
    expect(urls()).toEqual([`${peer}/nodes/Alpha/REST/remoteActions`, `${page}/REST/nodeURLsForNode`,
      `${moved}/nodes/Alpha/REST/remote`, `${moved}/nodes/Alpha/REST/remoteEvents`]);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: '{"name":"Alpha"}', credentials: 'same-origin', redirect: 'error' });
    for (const index of [0, 2, 3]) expect(fetcher.mock.calls[index]?.[1]).toMatchObject({
      method: 'GET', credentials: 'omit', mode: 'cors', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer'
    });
  });

  it('confirms fresh exact discovery even when a failed manual GET forgets the route', async () => {
    const { transport, urls } = fixture(async (url) => String(url).endsWith('/nodeURLsForNode')
      ? Response.json([ad('Alpha')]) : new Response(null, { status: 503 }));
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({
      source: 'remote', outcome: 'unsuccessful', reason: 'transport', lookupState: 'found', confirmedDiscovery: true
    });
    expect(transport.routeIdentity(alpha.key)).toBeUndefined();
    expect(transport.destinations().has(alpha.key)).toBe(false);
    await expect(transport.status(alpha, 'action', signal(), false)).rejects.toThrow('no-route');
    expect(urls()).toEqual([`${page}/REST/nodeURLsForNode`, `${peer}/nodes/Alpha/REST/remote`]);
  });

  it('does not repeat discovery confirmation on a failed GET using a retained exact route', async () => {
    const { transport, fetcher, urls } = fixture();
    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha')]));
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read', confirmedDiscovery: true });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const checking = transport.read(alpha, signal(), true);
    await vi.advanceTimersByTimeAsync(0);
    const result = await checking;
    expect(result).toMatchObject({ outcome: 'unsuccessful', reason: 'transport', lookupState: 'found' });
    expect(result).not.toHaveProperty('confirmedDiscovery');
    expect(transport.routeIdentity(alpha.key)).toBeUndefined();
    expect(urls()).toEqual([`${page}/REST/nodeURLsForNode`, `${peer}/nodes/Alpha/REST/remote`, `${peer}/nodes/Alpha/REST/remote`]);
  });

  it('preserves exact startup host evidence without deriving a host from the URL', async () => {
    const { transport, urls } = fixture();
    const claims = destinations([alpha.key, ad('Alpha').address], [beta.key, ad('Beta').address]);
    transport.seed(batch({ uiDestinations: claims.view, discoveries: [{ owner: alpha, lookupState: 'found', hostEvidence: 'PEER.test:443' }] }));
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read', hostEvidence: 'PEER.test:443' });
    await expect(transport.read(beta, signal(), false)).resolves.toMatchObject({ outcome: 'read', hostEvidence: null });
    transport.seed(batch({ results: [{ owner: alpha, source: 'remote', lookupState: 'found', outcome: 'unsuccessful', reason: 'timeout',
      issues: [], attempts: ['timeout'], hostEvidence: 'Peer.TEST' }] }));
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read', hostEvidence: 'Peer.TEST' });
    // A live view can move without a matching host claim; the old host is not reusable.
    claims.set(alpha.key, 'inventory', () => ad('Alpha', moved).address);
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read', hostEvidence: null });
    expect(urls()).toEqual([`${peer}/nodes/Alpha/REST/remote`, `${peer}/nodes/Beta/REST/remote`,
      `${peer}/nodes/Alpha/REST/remote`, `${moved}/nodes/Alpha/REST/remote`]);
  });

  it('rejects invalid owners and foreign seed paths, and compares every validated exact destination', async () => {
    const { transport, urls } = fixture(async url => String(url).endsWith('/nodeURLsForNode')
      ? Response.json([ad('Alpha'), ad('Alpha', moved)]) : Response.json(config));
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Beta').address]).view }));
    await expect(transport.read({ ...alpha, id: beta.id }, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'invalid-data' });
    const result = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toMatchObject({ outcome: 'read', confirmedDiscovery: true, hostEvidence: 'moved.test' });
    expect(urls()).toEqual([`${page}/REST/nodeURLsForNode`, `${moved}/REST`, `${peer}/REST`,
      `${moved}/nodes/Alpha/REST/remote`, `${peer}/nodes/Alpha/REST/remote`]);
  });

  it.each([
    ['invalid URL', [{ node: 'Alpha', address: `${ad('Alpha').address}?query=1` }], 'policy-blocked'],
    ['mixed-content URL', [ad('Alpha', 'http://peer.test')], 'policy-blocked'],
    ['unsafe owner/path identity', [ad('Alpha', peer, 'Beta')], 'policy-blocked'],
    ['limited exact reply', [ad('Alpha'), false], 'lookup-limited'],
    ['name without a route', [{ node: 'Alpha' }], 'no-route']
  ])('does not confirm discovery or authorize a route from %s', async (_, reply, reason) => {
    const { transport, urls } = fixture(async () => Response.json(reply));
    const result = await transport.read(alpha, signal(), false);
    expect(result).toMatchObject({ outcome: 'unsuccessful', reason });
    expect(result).not.toHaveProperty('confirmedDiscovery');
    expect(transport.routeIdentity(alpha.key)).toBeUndefined();
    expect(urls()).toEqual([`${page}/REST/nodeURLsForNode`]);
  });

  it('uses each HTTP inventory once, swaps authorities, and does not turn limited rows into cached addresses', async () => {
    const { transport, fetcher, urls } = fixture();
    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha')]));
    await expect(transport.inventory('http', signal(), false)).resolves.toMatchObject({ rows: 1 });
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read' });
    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha', moved), false]));
    await expect(transport.inventory('http', signal(), false)).resolves.toMatchObject({ limited: 'malformed-rows' });
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ reason: 'lookup-limited' });
    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha', moved)]));
    await transport.inventory('http', signal(), false);
    const result = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toMatchObject({ outcome: 'read', hostEvidence: 'moved.test' });
    expect(urls()).toEqual([`${page}/REST/nodeURLs`, `${peer}/nodes/Alpha/REST/remote`,
      `${page}/REST/nodeURLs`, `${page}/REST/nodeURLs`, `${moved}/nodes/Alpha/REST/remote`]);
  });

  it('does not let an exact lookup narrow a current bulk conflict, and starts fresh after clear', async () => {
    const { transport, fetcher, urls } = fixture(async (url) => String(url).endsWith('/nodeURLsForNode')
      ? Response.json([ad('Alpha', moved)]) : Response.json(config));
    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha'), ad('ALPHA', moved)]));
    await transport.inventory('http', signal(), false);
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'policy-blocked', hostEvidence: null });
    transport.clear();
    transport.seed(batch({ localSnapshot: emptyLocal }));
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read' });
    expect(urls()).toEqual([`${page}/REST/nodeURLs`, `${page}/REST/nodeURLsForNode`, `${moved}/nodes/Alpha/REST/remote`]);
  });

  it('does not let an older HTTP inventory overwrite a newer accepted authority', async () => {
    const held = deferred<Response>();
    const { transport, fetcher, urls } = fixture();
    fetcher.mockReturnValueOnce(held.promise).mockResolvedValueOnce(Response.json([ad('Alpha', moved)]));
    const old = expect(transport.inventory('http', signal(), false)).rejects.toMatchObject({ name: 'AbortError' });
    await transport.inventory('http', signal(), false);
    held.resolve(Response.json([ad('Alpha')]));
    await old;
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read' });
    expect(urls()).toEqual([`${page}/REST/nodeURLs`, `${page}/REST/nodeURLs`, `${moved}/nodes/Alpha/REST/remote`]);
  });

  it('exposes a live remote destinations view across aborted and accepted inventories', async () => {
    const held = deferred<Response>();
    const { transport, fetcher } = fixture();
    const claims = destinations([alpha.key, ad('Alpha').address], [beta.key, ad('Alpha').address]);
    transport.seed(batch({ uiDestinations: claims.view }));
    const view = transport.destinations();
    expect([...view]).toEqual([[alpha.key, ad('Alpha').address]]);
    fetcher.mockReturnValueOnce(held.promise);
    const controller = new AbortController();
    const polling = expect(transport.inventory('http', controller.signal, false)).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await polling;
    expect(view.get(alpha.key)).toBe(ad('Alpha').address);
    held.resolve(Response.json([ad('Alpha', moved)]));
    await vi.advanceTimersByTimeAsync(0);
    expect([...view]).toEqual([[alpha.key, ad('Alpha').address]]);

    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha', moved), ad('Beta')]));
    await transport.inventory('http', signal(), false);
    expect([...view]).toEqual([[alpha.key, ad('Alpha', moved).address], [beta.key, ad('Beta').address]]);
    fetcher.mockResolvedValueOnce(Response.json({ nodes: { alpha: { name: 'Alpha' } } }));
    await transport.inventory('local', signal(), false);
    expect([...view]).toEqual([[beta.key, ad('Beta').address]]);
    transport.clear();
    expect(view.size).toBe(0);
  });

  it('honors quarantine across exact and inventory routes, including a queued or in-flight read', async () => {
    const held = deferred<Response>();
    const { transport, urls } = fixture(async (url) => {
      if (String(url).endsWith('/nodeURLs')) return Response.json([ad('Alpha')]);
      if (String(url).endsWith('/nodeURLsForNode')) return Response.json([ad('Beta', peer, 'Alpha')]);
      return held.promise;
    });
    await transport.inventory('http', signal(), false);
    const view = transport.destinations();
    expect(view.get(alpha.key)).toBe(ad('Alpha').address);
    const reading = expect(transport.read(alpha, signal(), false)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    await expect(transport.read(beta, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'policy-blocked' });
    expect(view.has(alpha.key)).toBe(false);
    held.resolve(Response.json(config));
    await reading;
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful' });
    expect(urls()).toEqual([`${page}/REST/nodeURLs`, `${peer}/nodes/Alpha/REST/remote`, `${page}/REST/nodeURLsForNode`]);
  });

  it('carries startup conflicts and full-pass unsafe-route results across deltas and limited polls', async () => {
    const { transport, fetcher, urls } = fixture();
    const view = destinations([beta.key, ad('Beta').address]).view;
    transport.seed(batch({ discoveries: [{ owner: alpha, lookupState: 'found', hostEvidence: null }], uiDestinations: view }));
    transport.seed(batch({ results: [{ owner: beta, source: 'remote', outcome: 'unsuccessful', reason: 'transport',
      lookupState: 'found', issues: ['unsafe-route'], attempts: ['transport'] }], finish: 'complete', uiDestinations: view }));
    expect([...transport.destinations()]).toEqual([]);
    for (const owner of [alpha, beta]) {
      await expect(transport.read(owner, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'policy-blocked' });
      await expect(transport.status(owner, 'action', signal(), true)).rejects.toThrow('policy-blocked');
    }
    expect(urls()).toEqual([]);
    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha'), false]));
    await transport.inventory('http', signal(), false);
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ reason: 'policy-blocked' });
    fetcher.mockResolvedValueOnce(Response.json([ad('Alpha')]));
    await transport.inventory('http', signal(), false);
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read' });
    expect(urls()).toEqual([`${page}/REST/nodeURLs`, `${page}/REST/nodeURLs`, `${peer}/nodes/Alpha/REST/remote`]);
  });

  it('does not replace a revoked scan claim or an opaque startup quarantine with an exact reply', async () => {
    const { transport, urls } = fixture();
    const claims = destinations([alpha.key, ad('Alpha').address]);
    transport.seed(batch({ uiDestinations: claims.view, discoveries: [{ owner: alpha, lookupState: 'found' }] }));
    expect(transport.routeIdentity(alpha.key)).toBeDefined();
    claims.set(alpha.key, 'exact', () => ad('Alpha', moved).address);
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ reason: 'policy-blocked' });
    expect(transport.routeIdentity(alpha.key)).toBeUndefined();

    const inventory = { ...batch({}).inventory, state: 'limited' as const, reason: 'malformed-rows' as const, discardedRows: 1 };
    transport.seed(batch({ uiDestinations: claims.view, inventory }));
    await expect(transport.read(beta, signal(), false)).resolves.toMatchObject({ reason: 'policy-blocked' });
    expect(urls()).toEqual([]);
  });

  it('discards an in-flight exact reply when the scan publishes a different trusted route', async () => {
    const held = deferred<Response>();
    const { transport, fetcher, urls } = fixture();
    fetcher.mockReturnValueOnce(held.promise);
    const reading = expect(transport.read(alpha, signal(), false)).rejects.toMatchObject({ name: 'AbortError' });
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha', moved).address]).view,
      discoveries: [{ owner: alpha, lookupState: 'found', hostEvidence: 'moved.test' }] }));
    held.resolve(Response.json([ad('Alpha')]));
    await reading;
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'read', hostEvidence: 'moved.test' });
    expect(urls()).toEqual([`${page}/REST/nodeURLsForNode`, `${moved}/nodes/Alpha/REST/remote`]);
  });

  it('requires complete local ownership evidence before using any remote route or exact lookup', async () => {
    const { transport, fetcher, urls } = fixture();
    transport.clear();
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address]).view }));
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ reason: 'policy-blocked' });
    expect(transport.routeIdentity(alpha.key)).toBeUndefined();
    fetcher.mockResolvedValueOnce(Response.json({ nodes: { bad: false, Beta: { name: 'Beta' } } }));
    await expect(transport.inventory('local', signal(), false)).resolves.toMatchObject({ inventory: { state: 'limited' } });
    await expect(transport.status(alpha, 'event', signal(), false)).rejects.toThrow('policy-blocked');
    await expect(transport.read(beta, signal(), false)).resolves.toMatchObject({ outcome: 'read', source: 'local' });
    await expect(transport.read(ownerFromName('Gamma'), signal(), false)).resolves.toMatchObject({ reason: 'policy-blocked' });
    expect(urls()).toEqual(['/REST', `${page}/nodes/Beta/REST/remote`]);
    transport.seed(batch({ localSnapshot: emptyLocal }));
    expect(transport.routeIdentity(alpha.key)).toBeDefined();
    fetcher.mockRejectedValueOnce(new TypeError('inventory offline'));
    await expect(transport.inventory('local', signal(), false)).rejects.toBeInstanceOf(Error);
    expect(transport.routeIdentity(alpha.key)).toBeUndefined();
  });

  it('tracks same-host remote and local path changes and distinguishes credential scope', async () => {
    const { transport, fetcher } = fixture();
    const claims = destinations([alpha.key, ad('Alpha', page).address]);
    transport.seed(batch({ uiDestinations: claims.view }));
    const remote = transport.routeIdentity(alpha.key);
    expect(remote).toBeDefined();
    claims.set(alpha.key, 'inventory', () => ad('ALPHA', page).address);
    expect(transport.routeIdentity(alpha.key)).not.toBe(remote);
    const changedRemote = transport.routeIdentity(alpha.key);
    fetcher.mockResolvedValueOnce(Response.json({ nodes: { alpha: { name: 'ALPHA' } } }));
    await transport.inventory('local', signal(), false);
    const local = transport.routeIdentity(alpha.key);
    expect(local).toBeDefined();
    expect(local).not.toBe(changedRemote);
    fetcher.mockResolvedValueOnce(Response.json({ nodes: { alpha: { name: 'Alpha' } } }));
    await transport.inventory('local', signal(), false);
    expect(transport.routeIdentity(alpha.key)).not.toBe(local);
  });
});

describe('refresh response coverage and physical budget', () => {
  it.each(['local', 'remote'])('checks the selected %s schema in a separate slot and drops ignored assignments', async source => {
    const base = `${source === 'local' ? page : peer}/nodes/Alpha/REST/remote`;
    const { transport, fetcher, urls } = fixture(async url => {
      if (url === '/REST') return Response.json({ nodes: { Alpha: {} } });
      if (String(url).endsWith('/nodeURLsForNode')) return Response.json([ad('Alpha')]);
      if (url === base) return Response.json({ actions: { Call: { node: 'Beta', action: 'Go' } },
        events: { Listen: { node: 'Hidden', event: 'Status' } } });
      return Response.json({ type: 'object', properties: {} });
    });
    if (source === 'local') await transport.inventory('local', signal(), false);
    else expect(await transport.step(alpha, signal(), false)).toBe('continue');
    expect(await transport.step(alpha, signal(), false)).toBe('continue');
    expect(urls().at(-1)).toBe(base);
    const result = await transport.step(alpha, signal(), false);
    expect(urls().at(-1)).toBe(`${base}/schema`);
    expect(fetcher.mock.lastCall?.[1]).toMatchObject({ method: 'GET', redirect: 'error',
      credentials: source === 'local' ? 'same-origin' : 'omit', mode: source === 'local' ? 'same-origin' : 'cors' });
    expect(result).toMatchObject({ outcome: 'read', source, prepared: { connections: new Map(), ports: new Map() } });
    if (typeof result !== 'string' && result.outcome === 'read') expect(result.prepared.nodes.size).toBe(1);
  });

  it.each(['unavailable', 'ambiguous'])('preserves configured wires on a %s schema and rechecks declarations on the next refresh', async reason => {
    const { transport, fetcher } = fixture();
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address]).view }));
    const saved = { actions: {}, events: { Listen: { node: 'Beta', event: 'Ready' } } };
    const failed = reason === 'unavailable' ? new Response(null, { status: 404 })
      : new Response('{"type":"object","properties":{"events":{}},"propert\\u0069es":{}}');
    fetcher.mockResolvedValueOnce(Response.json(saved)).mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(Response.json(saved)).mockResolvedValueOnce(Response.json({ type: 'object', properties: {} }));
    const unknown = await transport.read(alpha, signal(), false);
    expect(unknown.outcome === 'read' && unknown.prepared.connections.size).toBe(1);
    const inactive = await transport.read(alpha, signal(), false);
    expect(inactive.outcome === 'read' && inactive.prepared.connections.size).toBe(0);
  });

  it('never treats an unknown envelope or one-sided coverage as a complete empty configuration', async () => {
    const { transport, fetcher } = fixture();
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address]).view }));
    fetcher.mockResolvedValueOnce(Response.json({ error: 'not this endpoint' }));
    await expect(transport.read(alpha, signal(), false)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'invalid-data' });
    fetcher.mockResolvedValueOnce(Response.json({ actions: { Call: { node: 'Beta', action: 'Go' } }, events: null }));
    const partial = await transport.read(alpha, signal(), false);
    expect(partial.outcome).toBe('partial');
    if (partial.outcome === 'partial') expect(partial.prepared.connections.size).toBe(1);
    fetcher.mockResolvedValueOnce(Response.json({ actions: { Call: { node: 'Beta', action: 'Go' }, CALL: { node: 'Other', action: 'Go' } }, events: {} }));
    const conflictPending = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(250);
    const conflict = await conflictPending;
    expect(conflict.outcome).toBe('partial');
    if (conflict.outcome === 'partial') expect(conflict.prepared.connections.size).toBe(0);
    fetcher.mockResolvedValueOnce(Response.json({ actions: { Call: {} }, events: {} }));
    const unsetPending = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(500);
    const unset = await unsetPending;
    expect(unset.outcome).toBe('read');
    if (unset.outcome === 'read') expect(unset.prepared.connections.size).toBe(0);
    fetcher.mockResolvedValueOnce(Response.json({ actions: { Run: { action: 'Go' } }, events: {} }));
    const endpointOnlyPending = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(500);
    const endpointOnly = await endpointOnlyPending;
    expect(endpointOnly.outcome).toBe('partial');
    if (endpointOnly.outcome === 'partial') expect(endpointOnly.prepared.connections.size).toBe(0);
    const empty = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(250);
    await expect(empty).resolves.toMatchObject({ outcome: 'read' });
  });

  it('rejects oversized or redirected status responses without a fallback', async () => {
    const { transport, fetcher } = fixture();
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address]).view }));
    fetcher.mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Length': String(maxEnrichmentResponseBytes + 1) } }));
    await expect(transport.status(alpha, 'action', signal(), false)).rejects.toBeInstanceOf(Error);
    const redirected = Response.json({});
    Object.defineProperty(redirected, 'redirected', { value: true });
    fetcher.mockResolvedValueOnce(redirected);
    await expect(transport.status(alpha, 'event', signal(), false)).rejects.toBeInstanceOf(Error);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('shares two-second spacing across instances and across each physical fallback step', async () => {
    const starts: number[] = [];
    const { transport, win, urls } = fixture(async (url) => {
      starts.push(performance.now());
      return String(url).endsWith('/nodeURLsForNode') ? Response.json([ad('Alpha')])
        : String(url) === '/REST' ? Response.json({ nodes: {} }) : Response.json(config);
    });
    const other = new RefreshTransport(win);
    const checking = transport.read(alpha, signal(), true);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(starts).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(checking).resolves.toMatchObject({ outcome: 'read' });
    const inventory = other.inventory('local', signal(), true);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(starts).toEqual([0, 2_000]);
    await vi.advanceTimersByTimeAsync(1);
    await inventory;
    expect(starts).toEqual([0, 2_000, 4_000]);
    expect(urls()).toEqual([`${page}/REST/nodeURLsForNode`, `${peer}/nodes/Alpha/REST/remote`, '/REST']);
  });

  it('keeps the next queue job off the network after an abort-insensitive timeout, without blocking manual admission', async () => {
    const held = deferred<Response>();
    const firstUrl = `${peer}/nodes/Alpha/REST/remote`;
    const secondUrl = `${peer}/nodes/Beta/REST/remote`;
    const { transport, win, fetcher, limiter, urls } = fixture(async (url) => String(url) === firstUrl ? held.promise : Response.json(config));
    const other = new RefreshTransport(win);
    const seed = batch({ localSnapshot: emptyLocal, uiDestinations: destinations([alpha.key, ad('Alpha').address], [beta.key, ad('Beta').address]).view });
    transport.seed(seed);
    other.seed(seed);
    const reports: string[] = [];
    const run = vi.fn<ConstructorParameters<typeof RefreshQueue>[0]['run']>(async (job, queuedSignal) => {
      const result = job.key === alpha.key ? await transport.read(alpha, queuedSignal, job.priority === 'background')
        : await other.read(beta, queuedSignal, job.priority === 'background');
      reports.push(result.outcome === 'unsuccessful' ? result.reason : result.outcome);
      return result.outcome === 'read';
    });
    const queue = new RefreshQueue({ run });
    queue.setOwners(new Map([[alpha.key, new Set()], [beta.key, new Set()]]));
    queue.resume();
    await vi.advanceTimersByTimeAsync(3_001);
    expect(reports).toEqual(['timeout']);
    expect(run).toHaveBeenCalledTimes(2); // B is logically dispatched, but physically queued.
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(limiter.active).toBe(1);
    expect(urls()).toEqual([firstUrl]);

    const statusUrl = `${peer}/nodes/Beta/REST/remoteActions`;
    await expect(other.status(beta, 'action', signal(), false)).resolves.toEqual(config);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(urls()).toEqual([firstUrl, statusUrl]);
    held.resolve(Response.json(config));
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()).toEqual([firstUrl, statusUrl, secondUrl]);
    expect(reports).toEqual(['timeout', 'read']);
    expect(limiter.active).toBe(0);
    queue.dispose();
  });

  it('does not release a timed-out lease through clear or until an unabortable body has settled', async () => {
    const body = deferred<void>();
    const { transport, fetcher, limiter } = fixture(async () => new Response(new ReadableStream({
      async start(controller) { await body.promise; controller.close(); }
    })));
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address]).view }));
    const reading = transport.read(alpha, signal(), false);
    await vi.advanceTimersByTimeAsync(0);
    expect(limiter.active).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(reading).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'timeout' });
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    transport.clear();
    expect(limiter.active).toBe(1);
    body.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(limiter.active).toBe(0);
  });

  it('respects an occupied page limiter and aborts queued and active old-epoch reads without outage results', async () => {
    const held = deferred<Response>();
    const { transport, fetcher, limiter } = fixture(() => held.promise);
    const claims = destinations([alpha.key, ad('Alpha').address]);
    transport.seed(batch({ uiDestinations: claims.view }));
    const reservations = Array.from({ length: 4 }, () => limiter.tryStart()!);
    const controller = new AbortController();
    const queued = expect(transport.read(alpha, controller.signal, false)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await queued;
    expect(fetcher).not.toHaveBeenCalled();
    for (const release of reservations) release();
    const active = expect(transport.read(alpha, signal(), false)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(250);
    expect(limiter.active).toBe(1);
    transport.clear();
    await active;
    expect(limiter.active).toBe(1);
    held.resolve(Response.json(config));
    await vi.advanceTimersByTimeAsync(0);
    expect(limiter.active).toBe(0);
  });
});

describe('shared host outage protection', () => {
  const gamma = ownerFromName('Gamma');
  const delta = ownerFromName('Delta');
  const lost = { outcome: 'unsuccessful', reason: 'transport' };
  const skipped = { name: 'AbortError', message: expect.stringContaining('cooldown') };

  async function rolling(transport: RefreshTransport, owner: ReturnType<typeof ownerFromName>) {
    const result = transport.read(owner, signal(), true);
    await vi.advanceTimersByTimeAsync(2_000);
    return result;
  }

  it('meters optional schema reads without counting them as host outages', async () => {
    const { transport, urls } = fixture(async input => {
      const url = String(input);
      if (url.endsWith('/schema') || url.includes('/Beta/')) return new Response(null, { status: 503 });
      return Response.json(url.includes('/Alpha/') ? { actions: { Run: { node: 'Gamma', action: 'Go' } }, events: {} } : config);
    });
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address], [beta.key, ad('Beta').address],
      [gamma.key, ad('Gamma').address]).view }));
    await expect(rolling(transport, alpha)).resolves.toMatchObject({ outcome: 'read' });
    await expect(rolling(transport, beta)).resolves.toMatchObject(lost);
    await expect(rolling(transport, gamma)).resolves.toMatchObject({ outcome: 'read' });
    expect(urls()).toEqual(['Alpha/REST/remote', 'Alpha/REST/remote/schema', 'Beta/REST/remote', 'Gamma/REST/remote']
      .map(path => `${peer}/nodes/${path}`));
  });

  it('keeps the config if a new host cooldown defers only the schema step', async () => {
    const { transport, urls } = fixture(async input => String(input).includes('/Alpha/')
      ? Response.json({ actions: { Run: { node: 'Gamma', action: 'Go' } }, events: {} })
      : new Response(null, { status: 503 }));
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address], [beta.key, ad('Beta').address],
      [gamma.key, ad('Gamma').address]).view }));
    expect(await transport.step(alpha, signal(), true)).toBe('continue');
    await expect(rolling(transport, beta)).resolves.toMatchObject(lost);
    await expect(rolling(transport, gamma)).resolves.toMatchObject(lost);
    const result = await transport.read(alpha, signal(), true);
    expect(result.outcome === 'read' && result.prepared.connections.size).toBe(1);
    expect(urls()).toHaveLength(3);
  });

  it('combines distinct local and same-origin anonymous failures, not repeated checks of one owner', async () => {
    let available = false;
    const { transport, urls } = fixture(async (url) => {
      if (String(url) === '/REST') return Response.json({ nodes: { Alpha: { name: 'Alpha' } } });
      if (available || new URL(String(url)).port === '8443') return Response.json(config);
      throw new TypeError('network unavailable');
    });
    await transport.inventory('local', signal(), false);
    const claims = destinations([beta.key, ad('Beta', page).address], [gamma.key, ad('Gamma', page).address],
      [delta.key, ad('Delta', `${page}:8443`).address]);
    transport.seed(batch({ uiDestinations: claims.view }));
    await expect(rolling(transport, alpha)).resolves.toMatchObject(lost);
    await expect(rolling(transport, alpha)).resolves.toMatchObject(lost);
    await expect(rolling(transport, beta)).resolves.toMatchObject(lost);
    await expect(transport.read(gamma, signal(), true)).rejects.toMatchObject(skipped);
    await expect(transport.inventory('local', signal(), true)).rejects.toMatchObject(skipped);
    await expect(rolling(transport, delta)).resolves.toMatchObject({ outcome: 'read' });
    expect(urls()).toEqual(['/REST', `${page}/nodes/Alpha/REST/remote`, `${page}/nodes/Alpha/REST/remote`,
      `${page}/nodes/Beta/REST/remote`, `${page}:8443/nodes/Delta/REST/remote`]);

    available = true;
    await expect(transport.read(gamma, signal(), false)).resolves.toMatchObject({ outcome: 'read' });
    await expect(rolling(transport, alpha)).resolves.toMatchObject({ outcome: 'read' });
  });

  it('permits one remote probe per cooldown, doubles on failure, and closes after a successful probe', async () => {
    let available = false;
    const { transport, win, urls } = fixture(async () => available ? Response.json(config) : new Response(null, { status: 503 }));
    const second = new RefreshTransport(win);
    const seed = batch({ localSnapshot: emptyLocal, uiDestinations: destinations([alpha.key, ad('Alpha').address], [beta.key, ad('Beta').address],
      [gamma.key, ad('Gamma').address], [delta.key, ad('Delta').address]).view });
    transport.seed(seed);
    second.seed(seed);
    await expect(rolling(transport, alpha)).resolves.toMatchObject(lost); // at 0
    await expect(rolling(transport, beta)).resolves.toMatchObject(lost); // at 2 s; cooldown until 32 s
    await expect(second.read(gamma, signal(), true)).rejects.toMatchObject(skipped);
    expect(second.destinations().get(gamma.key)).toBe(ad('Gamma').address);
    await vi.advanceTimersByTimeAsync(28_000);
    const trial = second.read(gamma, signal(), true);
    const follower = expect(transport.read(delta, signal(), true)).rejects.toMatchObject(skipped);
    await expect(trial).resolves.toMatchObject(lost);
    await follower;
    expect(urls()).toEqual([`${peer}/nodes/Alpha/REST/remote`, `${peer}/nodes/Beta/REST/remote`, `${peer}/nodes/Gamma/REST/remote`]);
    await vi.advanceTimersByTimeAsync(59_999);
    await expect(transport.status(delta, 'event', signal(), true)).rejects.toMatchObject(skipped);
    available = true;
    await vi.advanceTimersByTimeAsync(1);
    await expect(rolling(transport, delta)).resolves.toMatchObject({ outcome: 'read' });
    await expect(rolling(transport, alpha)).resolves.toMatchObject({ outcome: 'read' });
    expect(urls()).toHaveLength(5);
  });

  it('caps exponential cooldown at fifteen minutes even after continued failures', async () => {
    let lastStart = 0;
    const { transport } = fixture(async () => {
      lastStart = performance.now();
      return new Response(null, { status: 502 });
    });
    transport.seed(batch({ uiDestinations: destinations([alpha.key, ad('Alpha').address], [beta.key, ad('Beta').address]).view }));
    await expect(rolling(transport, alpha)).resolves.toMatchObject(lost);
    await expect(rolling(transport, beta)).resolves.toMatchObject(lost);
    for (const delay of [30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]) {
      const next = lastStart + delay;
      await vi.advanceTimersByTimeAsync(next - performance.now() - 1);
      await expect(transport.read(alpha, signal(), true)).rejects.toMatchObject(skipped);
      await vi.advanceTimersByTimeAsync(1);
      await expect(rolling(transport, alpha)).resolves.toMatchObject(lost);
      expect(lastStart).toBe(next);
    }
  });

  it('does not count invalid configuration, unsupported status, or a cancelled request as owner failure', async () => {
    const { transport, fetcher, urls } = fixture();
    const claims = destinations(...[alpha, beta, gamma, delta].map(owner => [owner.key, ad(owner.name).address] as [string, string]));
    transport.seed(batch({ uiDestinations: claims.view }));
    fetcher.mockRejectedValueOnce(new TypeError('network unavailable'));
    await expect(rolling(transport, alpha)).resolves.toMatchObject(lost);
    fetcher.mockResolvedValueOnce(Response.json({ unexpected: true }));
    await expect(rolling(transport, beta)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'invalid-data' });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const unsupported = expect(transport.status(gamma, 'action', signal(), true)).rejects.not.toMatchObject(skipped);
    await vi.advanceTimersByTimeAsync(2_000);
    await unsupported;
    const hold = deferred<Response>();
    fetcher.mockReturnValueOnce(hold.promise);
    const controller = new AbortController();
    const cancelled = expect(transport.read(gamma, controller.signal, true)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await cancelled;
    hold.resolve(Response.json(config));
    await vi.advanceTimersByTimeAsync(0);
    await expect(rolling(transport, delta)).resolves.toMatchObject({ outcome: 'read' });
    expect(urls()).toHaveLength(5);
  });

  it('advances one probe for a changed trusted route, not an unchanged advertisement', async () => {
    let rows = [ad('Alpha'), ad('Beta')];
    const { transport, urls } = fixture(async (url) => String(url).endsWith('/nodeURLs') ? Response.json(rows) : new Response(null, { status: 500 }));
    await transport.inventory('http', signal(), false);
    await expect(rolling(transport, alpha)).resolves.toMatchObject(lost);
    await expect(rolling(transport, beta)).resolves.toMatchObject(lost);
    await transport.inventory('http', signal(), false);
    await expect(transport.read(alpha, signal(), true)).rejects.toMatchObject(skipped);

    rows = [ad('ALPHA'), ad('Beta')];
    await transport.inventory('http', signal(), false);
    await expect(rolling(transport, alpha)).resolves.toMatchObject(lost);
    await expect(transport.read(beta, signal(), true)).rejects.toMatchObject(skipped);
    expect(urls().filter(url => url.startsWith(peer))).toEqual([`${peer}/nodes/Alpha/REST/remote`,
      `${peer}/nodes/Beta/REST/remote`, `${peer}/nodes/ALPHA/REST/remote`]);
  });

  it('suppresses serving-origin lookup fanout and never starts an exact lookup from missing or revoked status', async () => {
    const { transport, urls } = fixture(async (url) => {
      if (String(url) === '/REST') return Response.json({ nodes: {} });
      if (String(url).endsWith('/nodeURLsForNode')) throw new TypeError('network unavailable');
      return Response.json({});
    });
    const claims = destinations([delta.key, ad('Delta').address]);
    transport.seed(batch({ uiDestinations: claims.view }));
    await expect(transport.status(gamma, 'event', signal(), false)).rejects.toThrow('no-route');
    await expect(transport.status(delta, 'event', signal(), false)).resolves.toEqual({});
    claims.clear();
    await expect(transport.status(delta, 'action', signal(), true)).rejects.toThrow('no-route');
    await expect(rolling(transport, alpha)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'lookup-transport' });
    await expect(rolling(transport, beta)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'lookup-transport' });
    await expect(transport.read(gamma, signal(), true)).rejects.toMatchObject(skipped);
    expect(urls()).toEqual([`${peer}/nodes/Delta/REST/remoteEvents`, `${page}/REST/nodeURLsForNode`, `${page}/REST/nodeURLsForNode`]);
    await expect(transport.inventory('local', signal(), false)).resolves.toMatchObject({ owners: [] });
    await expect(rolling(transport, gamma)).resolves.toMatchObject({ outcome: 'unsuccessful', reason: 'lookup-transport' });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { decodeRemoteBindings } from '../src/api/codecs/nodel-codecs';
import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { createBindingAddressComparison, orderRemoteCandidates, type AddressConflictMemory, type BindingAddressOutcome } from '../src/experiments/konva-canvas/binding-address-comparison';
import {
  createRemoteCandidateReaders, InvalidEnrichmentJson, maxEnrichmentOwners, ownerFromName, routeLimit, type RemoteCandidate, type RemoteCandidateSet
} from '../src/experiments/konva-canvas/enrichment-transport';
import { createOriginHints } from '../src/experiments/konva-canvas/origin-hints';

const page = 'https://topology.test';
const alpha = ownerFromName('Alpha');
const beta = ownerFromName('Beta');
const signal = () => new AbortController().signal;
const remote = (i: number) => `https://route${i}.test`;
const ad = (origin: string, node = 'Alpha', path = node) => ({ node, address: `${origin}/nodes/${path}/` });
const route = (origin: string): RemoteCandidate => ({ url: `${origin}/nodes/Alpha/REST/remote`, origin, host: new URL(origin).host });
const routes = [route(remote(1)), route(remote(2)), route(remote(3))] as const;
const set = (choices: readonly RemoteCandidate[] = routes, authoritative = true): RemoteCandidateSet => ({
  ownerKey: alpha.key, status: { state: choices.length ? 'ready' : 'no-route' }, routes: choices, issues: [], authoritative
});
const read = (bindings: NodelRemoteBindings): BindingAddressOutcome => ({ kind: 'read', bindings });
const empty = { actions: {}, events: {} };
const configured = { actions: { 'Start (UI)': { node: 'Target', action: 'Play' } }, events: {} };
const timeout = { kind: 'timeout' } as const;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

describe('remote candidate capabilities', () => {
  it('carries settled same-scan exact answers into every bulk replacement, never stale ones', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const reader = createRemoteCandidateReaders(page, fetcher);
    for (let pass = 0; pass < 3; pass++) {
      const bulk = deferred<Response>();
      fetcher.mockReturnValueOnce(bulk.promise).mockResolvedValueOnce(Response.json([ad(remote(2))]));
      const scan = reader.inventory(signal());
      await reader.lookup(alpha, signal());
      bulk.resolve(Response.json([ad(remote(1))]));
      await scan;
      expect(reader.current(alpha)?.routes).toEqual(routes.slice(0, 2));
    }
    fetcher.mockResolvedValueOnce(Response.json([ad(remote(1))]));
    await reader.inventory(signal());
    expect(reader.current(alpha)?.routes).toEqual([routes[0]]);
  });

  it('keeps fresh overlap from the old bulk and rejects a previous-dispatch reply settling during the next scan', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([ad(remote(2))]));
    const reader = createRemoteCandidateReaders(page, fetcher);
    await reader.inventory(signal());
    const stale = deferred<Response>(), bulk = deferred<Response>();
    fetcher.mockReturnValueOnce(stale.promise).mockReturnValueOnce(bulk.promise).mockResolvedValueOnce(Response.json([ad(remote(2))]));
    const previous = reader.lookup(beta, signal());
    const scan = reader.inventory(signal());
    stale.resolve(Response.json([ad(remote(3), 'Beta')]));
    expect(await previous).toBeUndefined();
    await reader.lookup(alpha, signal());
    bulk.resolve(Response.json([ad(remote(1))]));
    await scan;
    expect(reader.current(alpha)?.routes).toEqual(routes.slice(0, 2));
    expect(reader.current(beta)?.routes).toEqual([]);
  });
  it('keeps all distinct alternatives, canonicalizes equivalent URLs, and issues only owner-bound capabilities', async () => {
    const rows = [ad(remote(3)), ad(remote(2)), ad(remote(1)), ad('https://ROUTE2.test:443', 'A lpha (note)', '%41lpha')];
    for (const input of [rows, rows.slice().reverse()]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(input)).mockResolvedValueOnce(Response.json(empty));
      const reader = createRemoteCandidateReaders(page, fetcher);
      await expect(reader.inventory(signal())).resolves.toMatchObject({ owners: [expect.objectContaining({ key: alpha.key })] });
      const candidates = reader.current(alpha)!;
      expect(candidates).toMatchObject({ status: { state: 'ready' }, routes, authoritative: true });
      expect(reader.allows(beta, candidates, candidates.routes[0]!)).toBe(false);
      expect(reader.allows(alpha, { ...candidates }, candidates.routes[0]!)).toBe(false);
      expect(reader.allows(alpha, candidates, { ...candidates.routes[0]! })).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1);
      await expect(reader.read(alpha, candidates, candidates.routes[2]!, signal())).resolves.toEqual(empty);
      expect(fetcher.mock.lastCall).toEqual([routes[2].url, expect.objectContaining({ method: 'GET', mode: 'cors',
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' })]);
    }
  });

  it.each([
    [[ad(remote(1)), ad(remote(2), 'ALPHA')], 'identity-conflict'],
    [[ad(remote(1)), ad(remote(1), 'ALPHA')], 'identity-conflict'],
    [[ad(remote(1)), ad(remote(2), 'Alpha', 'ALPHA')], 'identity-conflict'],
    [[ad(remote(1)), { ...ad(remote(2)), name: 'ALPHA' }], 'identity-conflict'],
    [[ad(remote(1)), { ...ad(remote(2)), name: 'Beta' }], 'identity-conflict'],
    [[ad(remote(1)), { ...ad(remote(2)), host: 'elsewhere.test' }], 'unsafe-route'],
    [[ad(remote(1)), { node: 'Alpha', address: 'https://@route2.test/nodes/Alpha/' }], 'unsafe-route'],
    [[ad(remote(1)), { node: 'Alpha', address: 'https://route2.test/wrong/../nodes/Alpha/' }], 'unsafe-route'],
    [[ad(remote(1)), ad(remote(2), 'Alpha', '%2e%2e')], 'unsafe-route'],
    [[ad('http://route1.test')], 'mixed-content']
  ])('blocks explicit policy and inconsistent spelling without an exact override: %j', async (rows, reason) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(rows)).mockResolvedValueOnce(Response.json([ad(remote(1))]));
    const reader = createRemoteCandidateReaders(page, fetcher);
    await reader.inventory(signal());
    expect(reader.current(alpha)).toMatchObject({ status: { state: 'blocked', reason }, routes: [] });
    const exact = await reader.lookup(alpha, signal());
    if (reason !== 'mixed-content') expect(exact).toMatchObject({ candidates: { status: { state: 'blocked', reason }, routes: [] } });
  });

  it('counts before publishing, including the combined exact and bulk candidates', async () => {
    const eight = Array.from({ length: routeLimit }, (_, i) => ad(remote(i)));
    const ninth = ad(remote(routeLimit));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([...eight, ...eight])).mockResolvedValueOnce(Response.json([ninth]))
      .mockResolvedValueOnce(Response.json([...eight, ninth])).mockResolvedValueOnce(Response.json(eight));
    const reader = createRemoteCandidateReaders(page, fetcher);
    await reader.inventory(signal());
    const before = reader.current(alpha)!;
    expect(before.routes).toHaveLength(routeLimit);
    expect(await reader.lookup(alpha, signal())).toMatchObject({ advertised: true,
      candidates: { status: { state: 'incomplete', reason: 'address-limit' }, routes: [] } });
    expect(reader.isCurrent(alpha, before)).toBe(false);
    await reader.inventory(signal());
    expect(reader.current(alpha)).toMatchObject({ status: { state: 'incomplete', reason: 'address-limit' }, routes: [] });
    await reader.inventory(signal());
    expect(reader.current(alpha)?.routes).toHaveLength(routeLimit);
  });

  it.each([false, true])('folds validated equivalent hosts across or within replies (split: %s)', async (split) => {
    const bare = ad('https://route.test');
    const explicit = { ...ad('https://ROUTE.test:443'), host: 'ROUTE.test:443' };
    for (const [first, second] of [[bare, explicit], [explicit, bare]] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(split ? [first] : [first, second]))
        .mockResolvedValueOnce(Response.json([second]));
      const reader = createRemoteCandidateReaders(page, fetcher);
      await reader.inventory(signal());
      if (split) await reader.lookup(alpha, signal());
      expect(reader.current(alpha)).toMatchObject({ status: { state: 'ready' }, issues: [],
        routes: [{ ...route('https://route.test'), host: 'ROUTE.test:443' }] });
    }
  });

  it.each([false, true])('charges the owner cap once for overlapping inventory and exact evidence (early: %s)', async (early) => {
    const origin = 'https://r.test';
    const rows = Array.from({ length: maxEnrichmentOwners }, (_, i) => ad(origin, `N${i}`));
    const owner = ownerFromName('N0');
    const other = ownerFromName('N1');
    const exact = [rows[0]!];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(early ? exact : rows))
      .mockResolvedValueOnce(Response.json(early ? rows : exact))
      .mockResolvedValueOnce(Response.json([...exact, ad(remote(1), owner.name)]))
      .mockResolvedValueOnce(Response.json([ad(origin, 'OneOver')]));
    const reader = createRemoteCandidateReaders(page, fetcher);
    if (early) await reader.lookup(owner, signal());
    await reader.inventory(signal());
    const before = reader.current(owner)!, unaffected = reader.current(other)!;
    expect(before.routes).toHaveLength(1);
    if (!early) expect((await reader.lookup(owner, signal()))?.candidates).toBe(before);
    expect((await reader.lookup(owner, signal()))?.candidates.routes).toHaveLength(2);
    expect(reader.isCurrent(other, unaffected)).toBe(true);
    await reader.lookup(ownerFromName('OneOver'), signal());
    expect(reader.isCurrent(other, unaffected)).toBe(false);
    expect(reader.current(other)?.status).toEqual({ state: 'incomplete', reason: 'retained-limit' });
  });

  it('reconciles a settled early exact reply and rejects stale exact, stale GET and ABA authority', async () => {
    const initial = deferred<Response>(), late = deferred<Response>(), get = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(initial.promise).mockResolvedValueOnce(Response.json([ad(remote(2))]))
      .mockReturnValueOnce(late.promise).mockReturnValueOnce(get.promise).mockResolvedValueOnce(Response.json([ad(remote(1))]))
      .mockResolvedValueOnce(Response.json([ad(remote(1)), ad(remote(2))]));
    const reader = createRemoteCandidateReaders(page, fetcher);
    const first = reader.inventory(signal());
    expect(await reader.lookup(alpha, signal())).toMatchObject({ advertised: true,
      candidates: { status: { state: 'pending', reason: 'inventory-pending' }, routes: [] } });
    initial.resolve(Response.json([ad(remote(1))]));
    await first;
    const before = reader.current(alpha)!;
    expect(before.routes.map(({ origin }) => origin)).toEqual([remote(1), remote(2)]);
    const staleLookup = reader.lookup(alpha, signal());
    const staleRead = reader.read(alpha, before, before.routes[1]!, signal());
    await reader.inventory(signal());
    await reader.inventory(signal()); // read and lookup remain physically outstanding across withdrawal and readvertisement
    late.resolve(Response.json([ad(remote(3), 'Beta', 'Alpha')]));
    get.resolve(Response.json(empty));
    await expect(staleLookup).resolves.toBeUndefined();
    await expect(staleRead).rejects.toThrow('revoked');
    const after = reader.current(alpha)!;
    expect(after.routes).toEqual(before.routes);
    expect(reader.isCurrent(alpha, before)).toBe(false);
    expect(reader.allows(alpha, after, before.routes[0]!)).toBe(false);
  });

  it('preserves an unchanged candidate revision, quarantines late cross-owner claims, and revokes on invalidation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([ad(remote(1)), ad(remote(2))]))
      .mockResolvedValueOnce(Response.json([ad(remote(2)), ad(remote(1))])).mockResolvedValueOnce(Response.json([ad(remote(1), 'Beta', 'Alpha')]))
      .mockResolvedValueOnce(Response.json([ad(remote(1)), ad(remote(2))]));
    const reader = createRemoteCandidateReaders(page, fetcher);
    await reader.inventory(signal());
    const old = reader.current(alpha)!;
    await reader.inventory(signal());
    expect(reader.current(alpha)).toBe(old);
    await reader.lookup(beta, signal());
    expect(reader.current(alpha)).toMatchObject({ status: { state: 'blocked', reason: 'identity-conflict' }, routes: [] });
    await reader.inventory(signal());
    expect(reader.isCurrent(alpha, old)).toBe(false);
    const restored = reader.current(alpha)!;
    reader.invalidate();
    expect(reader.isCurrent(alpha, restored)).toBe(false);
    reader.dispose();
    expect(reader.current(alpha)).toBeUndefined();
  });

  it('revalidates scoped positives without turning missing alternatives or prior quarantine into authority', async () => {
    const bad = { node: 'Bad', address: 'http://[fe80::1%25eth0]:8085/nodes/Bad/' };
    const betaAd = ad(remote(1), 'Beta');
    const clean = ownerFromName('Clean');
    const cleanAd = ad(remote(1), 'Clean');
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([ad(remote(1)), ad(remote(2)), betaAd]))
      .mockResolvedValueOnce(Response.json([false, ad(remote(3), 'Forged', 'Beta'), ad(remote(3), 'Clean')]))
      .mockResolvedValueOnce(Response.json([bad, ad(remote(1)), betaAd, cleanAd, ad(remote(3), 'Beta')]))
      .mockResolvedValueOnce(Response.json([ad(remote(2))]))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([bad, ad(remote(2))]))
      .mockResolvedValueOnce(Response.json([ad(remote(2))]));
    const reader = createRemoteCandidateReaders(page, fetcher);
    await reader.inventory(signal());
    const original = reader.current(alpha)!;
    expect(original.routes).toHaveLength(2);
    await reader.inventory(signal());
    expect(reader.isCurrent(alpha, original)).toBe(false);
    expect(reader.current(clean)?.routes).toEqual([]);
    await expect(reader.inventory(signal())).resolves.toMatchObject({ discardedRows: 1, limited: 'malformed-rows' });
    expect(reader.current(clean)).toMatchObject({ status: { state: 'ready' }, routes: [{ origin: remote(1) }], authoritative: false });
    expect(reader.current(beta)).toMatchObject({ status: { state: 'blocked', reason: 'identity-conflict' }, routes: [] });
    expect(reader.current(alpha)).toMatchObject({ status: { state: 'incomplete', reason: 'discovery-limited' }, routes: [] });
    expect((await reader.lookup(alpha, signal()))?.candidates).toMatchObject({ status: { state: 'ready' }, routes: routes.slice(0, 2), authoritative: false });
    expect((await reader.lookup(alpha, signal()))?.candidates.routes).toEqual([]);
    await reader.inventory(signal());
    // A was reaffirmed by the previous scoped poll, not the current one.
    expect((await reader.lookup(alpha, signal()))?.candidates.routes).toEqual([]);
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'POST')).toBe(true);
  });

  it('separates a name-only exact sighting from no claim, and ignores a superseded malformed exact response', async () => {
    const late = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(late.promise).mockResolvedValueOnce(Response.json([{ node: 'Alpha' }]))
      .mockResolvedValueOnce(Response.json([]));
    const reader = createRemoteCandidateReaders(page, fetcher);
    expect(reader.current(alpha)).toMatchObject({ status: { state: 'pending', reason: 'lookup-required' }, authoritative: false });
    const stale = reader.lookup(alpha, signal());
    const sighting = await reader.lookup(alpha, signal());
    expect(sighting).toMatchObject({ advertised: true, limited: false,
      candidates: { status: { state: 'no-route' }, authoritative: false } });
    late.resolve(new Response('{'));
    await expect(stale).resolves.toBeUndefined();
    expect(reader.isCurrent(alpha, sighting!.candidates)).toBe(true);
    expect(await reader.lookup(beta, signal())).toMatchObject({ advertised: false, limited: false,
      candidates: { status: { state: 'no-route' }, authoritative: false } });
  });

  it('requires exact current authority for anonymous scheme-correct probes and selected navigation', async () => {
    const ipv6 = 'http://[2001:db8::1]:8085';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([ad(remote(1)), ad(ipv6)]))
      .mockResolvedValueOnce(Response.json(empty)).mockResolvedValueOnce(Response.json([ad(ipv6)]));
    const reader = createRemoteCandidateReaders('http://topology.test', fetcher);
    const request = vi.fn(async () => ({ type: 'opaque' }) as Response);
    await reader.inventory(signal());
    const candidates = reader.current(alpha)!;
    const candidate = candidates.routes[0]!;
    const comparison = createBindingAddressComparison({ candidates, pageOrigin: page });
    await expect(reader.probe(alpha, candidates, candidate, signal(), request, 123)).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith(new URL(`${ipv6}/REST`), expect.objectContaining({ mode: 'no-cors', credentials: 'omit',
      redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' }), 123);
    expect(reader.destination(alpha, comparison.decision(), () => true)).toBeUndefined();
    const noGet = createBindingAddressComparison({ candidates, pageOrigin: page });
    noGet.record(candidate, read(empty));
    noGet.record(candidates.routes[1]!, timeout);
    expect(noGet.decision().state).toBe('selected');
    expect(reader.destination(alpha, noGet.decision(), () => true)).toBeUndefined();
    comparison.record(candidate, read(await reader.read(alpha, candidates, candidate, signal())));
    comparison.record(candidates.routes[1]!, timeout);
    let selected = true;
    const destination = reader.destination(alpha, comparison.decision(), () => selected)!;
    expect(destination()).toBe(`${ipv6}/nodes/Alpha/`);
    selected = false;
    expect(destination()).toBeUndefined();
    selected = true;
    await reader.inventory(signal());
    expect(destination()).toBeUndefined();
    const single = reader.current(alpha)!;
    await expect(reader.probe(alpha, single, single.routes[0]!, signal(), request, 123)).rejects.toThrow('not authorised');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('preserves a shared probe after the initiating owner loses authority (caller abort: %s)', async (cancel) => {
    const origin = remote(1);
    const betaRows = [ad(origin, 'Beta'), ad(remote(3), 'Beta')];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([ad(origin), ad(remote(2)), ...betaRows]))
      .mockResolvedValueOnce(Response.json(betaRows));
    const reader = createRemoteCandidateReaders(page, fetcher), hints = createOriginHints();
    const held = deferred<Response>(), request = vi.fn(() => held.promise);
    await reader.inventory(signal());
    const a = reader.current(alpha)!, b = reader.current(beta)!;
    const caller = new AbortController();
    const first = reader.probeWithHints(alpha, a, a.routes[0]!, caller.signal, hints, request, 3000);
    const second = reader.probeWithHints(beta, b, b.routes[0]!, signal(), hints, request, 3000);
    if (first.state !== 'in-flight' || second.state !== 'in-flight') throw new Error('Expected shared in-flight probe');
    const revoked = expect(first.promise).rejects.toThrow(cancel ? /aborted/i : /revoked/i);
    if (cancel) caller.abort();
    await reader.inventory(signal());
    hints.retainAdvertisedOrigins(new Set(b.routes.map(({ origin }) => origin)));
    expect(reader.isCurrent(beta, b)).toBe(true);
    expect(() => reader.probeWithHints(alpha, a, a.routes[0]!, signal(), hints, request, 3000)).toThrow('not authorised');
    held.resolve({ type: 'opaque' } as Response);
    await revoked;
    await expect(second.promise).resolves.toBe(true);
    expect(reader.probeWithHints(beta, b, b.routes[0]!, signal(), hints, request, 3000)).toMatchObject({ state: 'reachable', source: 'probe' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(['{"actions":{"A":{},"\\u0041":{}},"events":{}}', '{"actions":{},"actions":{},"events":{}}',
    '{"actions":{"A":{"node":"First","node":"Second","action":"Play"}},"events":{}}',
    '{"actions":{"Bad":7},"events":{}}'])('rejects malformed or duplicate wire claims: %s', async (body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([ad(remote(1))])).mockResolvedValueOnce(new Response(body));
    const reader = createRemoteCandidateReaders(page, fetcher);
    await reader.inventory(signal());
    const candidates = reader.current(alpha)!;
    await expect(reader.read(alpha, candidates, candidates.routes[0]!, signal())).rejects.toBeInstanceOf(Error);
  });

  it('does not misread quoted metadata as alias keys or accept malformed inventory as withdrawal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([ad(remote(1))]))
      .mockResolvedValueOnce(new Response(String.raw`{"actions":{"x\"y":{}},"events":{"x\"y":{}},"note":{"x":1,"x":2}}`))
      .mockResolvedValueOnce(Response.json({ bad: [] }));
    const reader = createRemoteCandidateReaders(page, fetcher);
    await reader.inventory(signal());
    const before = reader.current(alpha)!;
    await expect(reader.read(alpha, before, before.routes[0]!, signal())).resolves.toMatchObject({ actions: { 'x"y': {} } });
    await expect(reader.inventory(signal())).rejects.toBeInstanceOf(InvalidEnrichmentJson);
    expect(reader.current(alpha)).toMatchObject({ status: { state: 'incomplete' }, authoritative: false });
    expect(reader.isCurrent(alpha, before)).toBe(false);
  });
});

describe('binding address decisions', () => {
  function compare(outcomes: readonly BindingAddressOutcome[], options: { conflict?: AddressConflictMemory; candidates?: RemoteCandidateSet; previousUrl?: string } = {}) {
    const comparison = createBindingAddressComparison({ pageOrigin: page, candidates: set(), ...options });
    for (const outcome of outcomes) expect(comparison.record(comparison.next()!, outcome)).toBe(true);
    return comparison;
  }

  it('walks sequentially to a third-only success; deferral is not a terminal read', () => {
    const comparison = compare([timeout]);
    expect(comparison.decision()).toMatchObject({ state: 'pending' });
    expect(comparison.decision(true)).toMatchObject({ state: 'incomplete', reason: 'unattempted' });
    expect(comparison.record({ ...routes[1] }, timeout)).toBe(false);
    expect(comparison.record(routes[0], timeout)).toBe(false);
    expect(comparison.record(comparison.next()!, { kind: 'unreadable' })).toBe(true);
    expect(comparison.record(comparison.next()!, read(configured))).toBe(true);
    const decision = comparison.decision();
    expect(decision).toMatchObject({ state: 'selected', reason: 'only-complete', route: routes[2], evidence: [
      { outcome: 'timeout' }, { outcome: 'unreadable' }, { outcome: 'complete' }
    ] });
    expect(decision.state === 'selected' && decision.bindings).toBe(configured);
    expect(comparison.next()).toBeUndefined();
  });

  it('uses hinted preference only for agreement, independent of evidence arrival and metadata', () => {
    const matching = { events: {}, actions: { start: { action: 'pLaY', node: 'TARGET (copy)', status: 'fault', seq: 7 } } };
    const options = { candidates: set(), pageOrigin: page, previousUrl: routes[1].url };
    const a = createBindingAddressComparison(options), b = createBindingAddressComparison(options);
    for (const order of [[routes[0], routes[1], routes[2]], [routes[2], routes[1], routes[0]]]) {
      const target = order[0] === routes[0] ? a : b;
      for (const r of order) target.record(r, r === routes[2] ? timeout : read(r === routes[1] ? matching : configured));
    }
    expect(a.decision()).toEqual(b.decision());
    expect(a.decision()).toMatchObject({ state: 'selected', reason: 'agreement', route: routes[1] });
    const decision = a.decision();
    expect(decision.state === 'selected' && decision.bindings).toBe(matching);
    const http = route('http://first.test'), same = route(page);
    expect(orderRemoteCandidates([routes[1], http, routes[0], same], page, http.url, new Set([routes[1].origin])))
      .toEqual([http, routes[1], same, routes[0]]);
    expect(orderRemoteCandidates([http, routes[0]], page, 'https://unadvertised.test')).toEqual([routes[0], http]);
  });

  it.each([
    [empty, { actions: { unset: {} }, events: {} }],
    [configured, { actions: { start: { node: 'Other', action: 'Play' } }, events: {} }],
    [empty, { actions: { start: { node: 'Target', action: 'Play' } } }],
    [{ actions: configured.actions }, { actions: { start: { node: 'Other', action: 'Play' } } }],
    [configured, { actions: {}, events: { start: { node: 'Target', event: 'Play' } } }]
  ])('detects complete changes and contradictory positive partial assignments: %j vs %j', (a, b) => {
    const result = compare([read(a), read(b), timeout]).decision();
    expect(result).toMatchObject({ state: 'conflict', reason: 'configuration-disagreement', conflict: {
      ownerKey: alpha.key, pairs: [[routes[0].url, routes[1].url]]
    } });
    expect(result).not.toHaveProperty('bindings');
  });

  it.each([{ node: 'Target' }, { action: 'Play' }, { node: '', action: 'Play' }])('treats %j as unset, distinct from a full assignment', (row) => {
    const inactive = { actions: { Start: row }, events: {} };
    expect(compare([read(inactive), read({ actions: { Start: {} }, events: {} }), timeout]).decision())
      .toMatchObject({ state: 'selected', reason: 'agreement' });
    expect(compare([read(inactive), read(configured), timeout]).decision()).toMatchObject({
      state: 'conflict', reason: 'configuration-disagreement'
    });
  });

  it.each([
    {},
    { actions: { Start: { action: '---' } }, events: {} },
    { actions: { Start: { node: 'Target', event: 'Changed' } }, events: {} },
    { actions: { Start: { node: 'Target', action: 'Play', event: 'Changed' } }, events: {} },
    { actions: { Start: { node: '---' } }, events: {} },
    { actions: { Start: { node: 'Target' } } }
  ])('keeps genuinely incomplete endpoint or opposite-kind claims partial: %j', (partial) => {
    const decision = compare([read({ actions: { Start: { node: 'Target', action: 'Play' } }, events: {} }),
      read(decodeRemoteBindings(partial, 'test')), timeout]).decision();
    expect(decision).toMatchObject({ state: 'selected', reason: 'only-complete' });
    expect(compare([read(decodeRemoteBindings(partial, 'test')), timeout, timeout]).decision())
      .toMatchObject({ state: 'no-readable-configuration', reason: 'partial' });
  });

  it.each(['Bad\tNode', 'Bad😀Node'])('rejects unusable node-only names as authoritative unsets: %s', (node) => {
    const outcome = read({ actions: { Start: { node } }, events: {} });
    expect(compare([outcome, timeout, timeout]).decision())
      .toMatchObject({ state: 'no-readable-configuration', reason: 'partial' });
  });

  it.each([{}, { actions: {} }, { actions: {}, events: null },
    { actions: { start: { node: 'Other', action: 'Play' }, 'START (duplicate)': { node: 'Different', action: 'Play' },
      'START (third)': { node: 'Other', action: 'Play' } }, events: {} }
  ])('does not infer deletion, or corroborate via incomplete and colliding claims: %j', (partial) => {
    const outcome = read(decodeRemoteBindings(partial, 'test'));
    expect(compare([read(configured), outcome, timeout]).decision()).toMatchObject({ state: 'selected', reason: 'only-complete' });
    expect(compare([timeout, outcome, timeout]).decision()).toMatchObject({ state: 'no-readable-configuration', reason: 'partial' });
  });

  it.each([false, true])('keeps equivalent colliding assignments as contradictory positive partial evidence (reversed: %s)', (reverse) => {
    const drive = { actions: { Drive: { node: 'First', action: 'Run' } }, events: {} };
    const rows = [['Drive', { node: 'Second', action: 'Run' }], ['DRIVE (copy)', { node: 'SECOND', action: 'run' }]] as const;
    const duplicate = { actions: Object.fromEntries(reverse ? [...rows].reverse() : rows) };
    const result = compare(reverse ? [read(duplicate), read(drive), timeout] : [read(drive), read(duplicate), timeout]).decision();
    expect(result).toMatchObject({ state: 'conflict', reason: 'configuration-disagreement' });
    expect(compare([read({ ...duplicate, events: {} }), timeout, timeout]).decision())
      .toMatchObject({ state: 'no-readable-configuration', reason: 'partial' });
  });

  it('preserves disagreement through timeout, incomplete inventory and ambiguous withdrawal until agreement or proven withdrawal', () => {
    const conflict = compare([read(empty), read(configured), timeout]).decision().conflict!;
    expect(compare([read(empty), timeout, timeout], { conflict }).decision()).toMatchObject({ state: 'conflict', reason: 'unresolved-disagreement' });
    expect(compare([read(empty)], { conflict, candidates: set([routes[0]], false) }).decision()).toMatchObject({ state: 'conflict' });
    const limited: RemoteCandidateSet = { ...set([]), status: { state: 'incomplete', reason: 'address-limit' } };
    expect(compare([], { conflict, candidates: limited }).decision()).toMatchObject({ state: 'conflict' });
    expect(compare([read(empty), read(empty), timeout], { conflict }).decision()).toMatchObject({ state: 'selected', reason: 'agreement' });
    const withdrawn = compare([read(empty)], { conflict, candidates: set([routes[0]]) }).decision();
    expect(withdrawn).toMatchObject({ state: 'selected' });
    expect(withdrawn.conflict).toBeUndefined();
  });

  it('accounts for every route without choosing from over-budget comparison evidence', () => {
    const all = Array.from({ length: routeLimit }, (_, index) => route(remote(index)));
    const candidates = set(all);
    const oversized = read({ actions: { ['x'.repeat(550_000)]: {} }, events: {} });
    const evaluate = (order: number[]) => {
      const comparison = createBindingAddressComparison({ candidates, pageOrigin: page });
      for (const index of order) comparison.record(all[index]!, index === 0 ? oversized : read(empty));
      return comparison.decision();
    };
    const forward = evaluate(all.map((_, i) => i));
    expect(forward).toEqual(evaluate(all.map((_, i) => i).reverse()));
    expect(forward).toMatchObject({ state: 'incomplete', reason: 'comparison-limit' });
    expect(forward).not.toHaveProperty('bindings');
  });
});

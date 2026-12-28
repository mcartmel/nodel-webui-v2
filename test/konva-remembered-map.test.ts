import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildLocalGraph, localNodeKey, prepareRemoteOwnerInspection } from '../src/experiments/konva-canvas/local-graph';
import { declaredBindings } from '../src/experiments/konva-canvas/declared-bindings';
import { directCurves } from '../src/experiments/konva-canvas/direct-wires';
import { createIndexedDbRememberedAdapter, createMemoryRememberedAdapter, RememberedAdapterError, rememberedRowBytes } from '../src/experiments/konva-canvas/remembered-map-adapter';
import { rememberedOwnerEvidence, RememberedScanEvidence, rememberedScanWarnings, startRememberedScanStream, type RememberedScanBatch } from '../src/experiments/konva-canvas/remembered-map-evidence';
import { assignmentKey, canonicalRouteIdentity, decodeRememberedRoute, rememberedMapScope, rememberRepresentation, routeFingerprintInput,
  incompleteHistory, REMEMBERED_MAP_LIMITS, type RememberedAssignment, type RememberedLayoutDelta } from '../src/experiments/konva-canvas/remembered-map-model';
import { decodeRememberedRouteGeometry, type RememberedRouteGeometry } from '../src/experiments/konva-canvas/remembered-route-geometry';
import { RememberedOverlay } from '../src/experiments/konva-canvas/remembered-map-overlay';
import { RememberedProjection } from '../src/experiments/konva-canvas/remembered-projection';
import { RememberedViewState } from '../src/experiments/konva-canvas/remembered-view-state';
import { previewCacheFromRead, RememberedMapStore, type RememberedRead } from '../src/experiments/konva-canvas/remembered-map-store';
import { RememberedMapSource, RememberedMapWriter } from '../src/experiments/konva-canvas/remembered-map-writer';
import { fitsRememberedEditJournal, fitsRememberedLayoutJournal, RememberedEditJournal } from '../src/experiments/konva-canvas/remembered-edit-journal';
import { CardFootprint } from '../src/experiments/konva-canvas/card-footprint';
import { createLayoutProposal, layoutRestoreClear, type ArrangementSnapshot } from '../src/experiments/konva-canvas/layout-proposal';
import type { LayoutArea } from '../src/experiments/konva-canvas/layout-area';

const scope = rememberedMapScope('/map/topology.html');
const card = (name: string, lastSeenAt = 7) => ({ name, key: localNodeKey(name), lastSeenAt });
const a = card('Àlpha'), b = card('Beta'), c = card('Charlie'), d = card('Deferred');
const pin = (x: number) => ({ x, y: 20, pinned: true });
const camera = { cx: 4, cy: 8, scale: 0.8 };
const wire = (alias = 'Trigger', targetKey = b.key, kind: RememberedAssignment['kind'] = 'action') =>
  ({ kind, ownerKey: a.key, alias, targetKey, endpoint: 'Endpoint' });
const cards = (...items: ReturnType<typeof card>[]) => new Map(items.map((row) => [row.key, row]));
const assignments = (...rows: RememberedAssignment[]) => new Map(rows.map((row) => [assignmentKey(row), row]));
const preferred = (assignment = wire(), y = -35) => ({ ...canonicalRouteIdentity(assignment)!, geometry: {
  version: 1, family: 'corridor', source: { side: 'right', point: { x: 15, y: 0 } }, target: { side: 'left', point: { x: 155, y: 0 } },
  sourceLead: { x: 25, y: 0 }, targetLead: { x: 145, y: 0 }, bends: [{ x: 25, y }, { x: 145, y }], cornerRadius: 6, elbow: 'spline'
} as const });
const digest = `sha256:${'a'.repeat(64)}`;
const rev = (read: RememberedRead) => {
  if (read.revision === undefined) throw new Error('Expected readable revision');
  return read.revision;
};
const noGraph = () => buildLocalGraph({ locals: [] });

it('keeps exact legacy hints through history changes and removes them only on explicit forget/clear', async () => {
  const adapter = createMemoryRememberedAdapter();
  const store = new RememberedMapStore(scope, adapter), stale = new RememberedMapStore(scope, adapter);
  const baseline = rev(await store.read());
  await stale.read();
  const assignment = wire(), identity = canonicalRouteIdentity(assignment)!, key = routeFingerprintInput(identity);
  const row = rememberRepresentation(identity, 'flag'), route = preferred();
  const change = { positions: new Map([[a.key, pin(1)], [b.key, pin(100)]]), cards: cards(a, b, c), assignments: assignments(assignment),
    representations: new Map([[key, row]]), routes: new Map([[assignmentKey(assignment), route]]) };
  expect(await store.commit(baseline, change)).toMatchObject({ status: 'committed' });
  expect(await stale.commitLayout(baseline, { representations: new Map([[key, { ...row, representation: 'trunk' }]]) })).toEqual({ status: 'conflict' });
  const saved = await store.read();
  expect(saved.layout?.representations?.get(key)).toEqual(row);
  expect(await store.commitLayout(rev(saved), { representations: new Map([[key, { ...row, fingerprint: digest }]]), camera })).toMatchObject({ status: 'failed' });
  expect((await store.read()).layout?.camera).toBeUndefined();
  expect(await store.commit(rev(saved), { assignments: assignments(wire('Trigger', c.key)) })).toMatchObject({ status: 'committed' });
  let changed = await store.read();
  expect(changed.layout?.representations?.get(key)).toEqual(row);
  expect(changed.layout?.routes?.get(assignmentKey(assignment))).toEqual(route);
  const pending = { ownerKey: a.key, targetKey: b.key, representation: 'branch' as const };
  expect(await store.commitLayout(rev(changed), { pendingRepresentations: new Map([[row.fingerprint, pending]]) })).toMatchObject({ status: 'committed' });
  changed = await store.read();
  expect(await store.forget(rev(changed), { key: b.key, check: () => true })).toMatchObject({ status: 'committed' });
  changed = await store.read();
  expect(changed.layout?.pendingRepresentations).toBeUndefined();
  expect(changed.layout?.representations).toBeUndefined();
  expect(changed.layout?.routes).toBeUndefined();
  expect(await store.clear(rev(changed))).toMatchObject({ status: 'committed' });
  expect((await store.read()).layout).toEqual({ cards: new Map() });
});

it('rejects an over-budget pending override merge without publishing its placements', async () => {
  const store = new RememberedMapStore(scope, createMemoryRememberedAdapter());
  const baseline = rev(await store.read()), row = { ownerKey: a.key, targetKey: b.key, representation: 'flag' as const };
  const pendingRepresentations = new Map(Array.from({ length: REMEMBERED_MAP_LIMITS.representations + 1 }, (_, i) =>
    [`sha256:${i.toString(16).padStart(64, '0')}`, row] as const));
  expect(await store.commitLayout(baseline, { positions: new Map([[a.key, pin(1)]]), pendingRepresentations }))
    .toEqual({ status: 'failed', warning: { section: 'pendingRepresentations', code: 'limit' } });
  expect(await store.read()).toMatchObject({ revision: baseline });
  expect((await store.read()).layout).toBeUndefined();
});

it('re-imports exact legacy hints at the combined route byte and representation count limits', async () => {
  const store = new RememberedMapStore(scope, createMemoryRememberedAdapter());
  const assignment = { ...wire(), ownerKey: localNodeKey('a'.repeat(900)), targetKey: localNodeKey('b'.repeat(900)) };
  const route = preferred(assignment), id = assignmentKey(assignment);
  const representation = rememberRepresentation(canonicalRouteIdentity(wire())!, 'flag');
  const routeFingerprint = rememberRepresentation(route, 'individual').fingerprint;
  const pendingRoute = { ownerKey: route.ownerKey, targetKey: route.targetKey, geometry: route.geometry };
  const pendingRepresentation = { ownerKey: representation.ownerKey, targetKey: representation.targetKey, representation: representation.representation };
  const acceptedBytes = rememberedRowBytes(id, JSON.stringify(route));
  const pendingBytes = rememberedRowBytes(routeFingerprint, JSON.stringify(pendingRoute));
  const count = Math.floor((REMEMBERED_MAP_LIMITS.routeBytes - acceptedBytes) / pendingBytes);
  const filler = <T>(count: number, row: T) => new Map(Array.from({ length: count }, (_, i) => [`sha256:${i.toString(16).padStart(64, '0')}`, row] as const));
  const pendingRoutes = filler(count, pendingRoute);
  const pendingRepresentations = filler(REMEMBERED_MAP_LIMITS.representations - 1, pendingRepresentation);
  const cards = new Map([[route.ownerKey, pin(3)], [route.targetKey, pin(4)], [a.key, pin(1)], [b.key, pin(2)]]);
  await store.read();
  expect(await store.commitLayout(0, { positions: cards, routes: new Map([[id, route]]), pendingRoutes,
    representations: new Map([[routeFingerprintInput(representation), representation]]), pendingRepresentations })).toEqual({ status: 'committed', revision: 1 });

  const moved = new Map(cards).set(a.key, pin(9));
  const imported = { cards: moved, pendingRoutes: new Map([[routeFingerprint, pendingRoute]]),
    pendingRepresentations: new Map([[representation.fingerprint, pendingRepresentation]]) };
  expect(await store.mergeLayout(1, imported)).toMatchObject({ status: 'committed', revision: 2 });
  const saved = await store.read();
  expect(saved.warnings).toEqual([]);
  expect(saved.layout?.cards).toEqual(moved);
  expect(saved.layout?.routes?.get(id)).toEqual(route);
  expect(saved.layout?.pendingRoutes?.size).toBe(count);
  expect(saved.layout?.pendingRoutes?.has(routeFingerprint)).toBe(false);
  expect(saved.layout?.representations?.get(routeFingerprintInput(representation))).toEqual(representation);
  expect(saved.layout?.pendingRepresentations?.size).toBe(REMEMBERED_MAP_LIMITS.representations - 1);
  expect(saved.layout?.pendingRepresentations?.has(representation.fingerprint)).toBe(false);
});
const complete: RememberedScanBatch = {
  results: [],
  paused: false, finish: 'complete', inventory: { local: 'known', state: 'complete', coverage: 'HTTP advertisements only', rows: 0,
    discardedRows: 0, omittedAdmissions: 0, advertised: 0 },
  counts: { read: 0, total: 0, pending: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 }
};

afterEach(() => vi.useRealTimers());

it('validates the complete inverse against newly occupied cards and pending reservations', () => {
  const rect = (id: string, x: number, height = 100) => ({ id, x, y: 0, width: 200, height });
  const staged = [rect('a', 0), rect('b', 300)];
  const inverse = new Map([['a', rect('a', 300)], ['b', rect('b', 600, 160)]]);
  expect(layoutRestoreClear(staged, inverse, [])).toBe(true);
  const blocker = { ...rect('new', 650), y: 140 };
  expect(layoutRestoreClear([...staged, blocker], inverse, [])).toBe(false);
  expect(layoutRestoreClear(staged, inverse, [blocker])).toBe(false);
  expect(layoutRestoreClear(staged.slice(0, 1), inverse, [])).toBe(false);
});

it('validates exact replay geometry without moving pins or admitting reservation collisions', () => {
  const footprint = new CardFootprint({ left: 0, right: 0 });
  const expanded = new CardFootprint({ left: 2, right: 1 });
  const snapshot: ArrangementSnapshot = { graph: noGraph(), signature: 'review', generation: 7,
    viewportWidth: 1400, viewportHeight: 800, pinned: new Set(['pin']), modes: new Map(), inspectedPorts: new Map(),
    cards: [{ id: 'pin', name: 'Pinned', x: 0, y: 0, width: 218, ports: [], footprint },
      { id: 'auto', name: 'Auto', x: 800, y: 0, width: 218, ports: [] }],
    reservations: [{ id: 'future', x: 500, y: 500, width: 218, height: 120 }] };
  expect(createLayoutProposal(snapshot, new Map([['pin', { x: 100, y: 0 }]]), new Map())).toBeUndefined();
  expect(createLayoutProposal(snapshot, new Map([['auto', { x: 500, y: 530 }]]), new Map())).toBeUndefined();
  const result = createLayoutProposal(snapshot, new Map([['auto', { x: 400, y: 0 }]]), new Map([['pin', expanded]]));
  expect(result).toMatchObject({ moved: 1, resized: 1, pinned: 1, generation: 7, signature: 'review' });
  expect(result?.replay.before.get('pin')).toMatchObject({ x: 0, pinned: true, rows: { left: 0, right: 0 } });
  expect(result?.replay.after.get('pin')).toMatchObject({ x: 0, pinned: true, rows: { left: 2, right: 1 } });
  expect(result?.replay.after.get('auto')).toMatchObject({ x: 400, pinned: false });
});

it('distinguishes 255/256/257 rows, UTF-8 size, and denied journal storage', () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  const journal = new RememberedEditJournal();
  for (const size of [255, 256, 257, 401]) {
    const cards = new Map(Array.from({ length: size }, (_, i) => [`simple:card${i}`, pin(i)]));
    expect(fitsRememberedEditJournal(1, { cards })).toBe(size <= 256);
    expect(journal.checkpoint(1, { cards })).toBe(size <= 256 ? 'protected' : 'oversized');
  }
  const row = pin(0);
  const fixed = new TextEncoder().encode(JSON.stringify({ revision: 1, time: Date.now(), positions: [['', row]],
    after: { receipt: '0'.repeat(32), skip: { positions: [0] } } })).byteLength;
  const boundary = 128 * 1024 - fixed;
  for (const key of ['a'.repeat(boundary), 'ü'.repeat(Math.floor(boundary / 2)) + 'a'.repeat(boundary % 2)]) {
    expect(fitsRememberedEditJournal(1, { cards: new Map([[key, row]]) })).toBe(true);
    expect(fitsRememberedEditJournal(1, { cards: new Map([[`${key}a`, row]]) })).toBe(false);
  }
  const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
  try { expect(journal.checkpoint(1, { cards: new Map([[a.key, row]]) })).toBe('unavailable'); }
  finally { denied.mockRestore(); }
});

it('validates legacy geometry and exact Java binding identity without constructing a route', () => {
  const original = wire('Trïgger!', b.key, 'event');
  const equivalent = { ...original, alias: 'TRIGGER', endpoint: 'End Point' };
  expect(canonicalRouteIdentity(equivalent)).toEqual(canonicalRouteIdentity(original));
  expect(routeFingerprintInput(canonicalRouteIdentity(original)!)).toBe(JSON.stringify([2, a.key, 'event', 'simple:trigger', b.key, 'simple:endpoint']));
  const id = assignmentKey(original), old = preferred(original);
  expect(decodeRememberedRoute(id, old)).toEqual(old);
  expect(decodeRememberedRoute(assignmentKey({ ...original, alias: 'Different' }), old)).toBeUndefined();
  expect(decodeRememberedRoute(id, { ...old, geometry: { ...old.geometry, renderer: 'curved' } })).toBeUndefined();
  expect(decodeRememberedRouteGeometry({ ...old.geometry, bends: [{ x: 55, y: 25 }] })).toBeUndefined();
  expect(decodeRememberedRouteGeometry({ ...old.geometry, bends: [{ x: 1e10, y: 25 }] })).toBeUndefined();
});

it('keeps legacy fork, lead and cubic validation while preserving the original bend list', () => {
  const base = { version: 1, source: { side: 'right', point: { x: 0, y: 0 } }, target: { side: 'left', point: { x: 100, y: 25 } },
    sourceLead: { x: 8, y: 0 }, targetLead: { x: 92, y: 25 } } as const;
  const fork: RememberedRouteGeometry = { ...base, family: 'corridor', fork: 'source', cornerRadius: 4,
    bends: [{ x: 20, y: 25 }, { x: 20, y: 25 }, { x: 40, y: 25 }] };
  const direct: RememberedRouteGeometry = { ...base, family: 'direct', departure: 60, arrival: 40,
    bends: [{ x: 8, y: 25 }] };
  expect(decodeRememberedRouteGeometry(fork)).toEqual(fork);
  expect(decodeRememberedRouteGeometry(direct)).toEqual(direct);
  expect(decodeRememberedRouteGeometry({ ...fork, fork: 'target' })).toBeUndefined();
  expect(decodeRememberedRouteGeometry({ ...fork, bends: [{ x: 80, y: 25 }] })).toBeUndefined();
  expect(decodeRememberedRouteGeometry({ ...direct, departure: 61 })).toBeUndefined();
  expect(decodeRememberedRouteGeometry({ ...direct, cornerRadius: 6 })).toBeUndefined();
  expect(decodeRememberedRouteGeometry({ ...direct, sourceLead: { x: -8, y: 0 } })).toBeUndefined();
  expect(decodeRememberedRouteGeometry({ ...direct, bends: [{ x: 16, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 25 }] })).toBeUndefined();
});

it('commits all layout tables atomically; quota, retarget, bad rows, and forget do not leak across boundaries', async () => {
  const adapter = createMemoryRememberedAdapter();
  const store = new RememberedMapStore(scope, adapter);
  const stale = new RememberedMapStore(scope, adapter);
  const id = assignmentKey(wire());
  const preference = preferred();
  const pending = { ownerKey: a.key, targetKey: b.key, geometry: preference.geometry };
  const delta: RememberedLayoutDelta = { positions: new Map([[a.key, pin(7)]]), routes: new Map([[id, preference]]),
    pendingRoutes: new Map([[digest, pending]]), sizes: new Map([[a.key, { mode: 'compact', compactRows: { left: 4, right: 7 } }]]) };
  await store.read();
  await stale.read();
  const write = vi.spyOn(adapter, 'write').mockRejectedValueOnce(new RememberedAdapterError('quota'));
  expect(await store.commit(0, delta)).toEqual({ status: 'failed', warning: { section: 'storage', code: 'quota' } });
  expect((await store.read()).layout).toBeUndefined();
  expect(await store.commit(0, { ...delta, cards: cards(a, b, c), assignments: assignments(wire()) })).toEqual({ status: 'committed', revision: 1 });
  expect(new Set(write.mock.lastCall?.[1].rows.map(([table]) => table))).toEqual(new Set(['layout', 'routes', 'pendingRoutes', 'sizes', 'cards', 'assignments']));
  expect(await stale.commit(0, { routes: new Map([[id, null]]) })).toEqual({ status: 'conflict' });
  write.mockRestore();
  const read = adapter.read;
  vi.spyOn(adapter, 'read').mockImplementationOnce(async key => {
    const raw = await read(key);
    return { ...raw, tables: { ...raw.tables, routes: new Map([...(raw.tables.routes ?? []), ['invalid', '{']]) } };
  });
  expect(await store.read()).toMatchObject({ layout: { cards: delta.positions, routes: delta.routes, sizes: delta.sizes }, warnings: [{ section: 'routes', code: 'invalid' }] });
  expect(await store.commit(1, { assignments: assignments(wire('Trigger', c.key)) })).toEqual({ status: 'committed', revision: 2 });
  expect((await store.read()).layout?.routes).toEqual(delta.routes);
  expect((await store.read()).layout?.pendingRoutes?.get(digest)).toEqual(pending);
  expect(await store.forget(2, { key: a.key, check: () => true })).toEqual({ status: 'committed', revision: 3 });
  expect((await store.read()).layout).toEqual({ cards: new Map() });
});

it('preserves newer in-flight Undo edits only on the exact CAS receipt, not a foreign successor or clear', () => {
  const nav = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as PerformanceNavigationTiming]);
  const journal = new RememberedEditJournal();
  const preference = preferred(), id = assignmentKey(wire());
  const receipt = 'c'.repeat(32);
  const edits = { positions: new Map([[a.key, pin(4)], [b.key, pin(9)]]), routes: new Map([[id, null]]),
    sizes: new Map([[a.key, { mode: 'expand' as const }]]) };
  const flight = { receipt, consumed: { positions: new Map([[a.key, pin(4)], [b.key, pin(7)]]), routes: new Map([[id, preference]]), sizes: edits.sizes } };
  try {
    expect(journal.checkpointDelta(12, edits, flight)).toBe('protected');
    expect(new RememberedEditJournal().recoverDelta(12)).toEqual(edits);
    expect(new RememberedEditJournal().recoverDelta(13, receipt)).toEqual({ positions: new Map([[b.key, pin(9)]]), routes: edits.routes, sizes: new Map() });
    expect(new RememberedEditJournal().recoverDelta(13, 'b'.repeat(32))).toBeUndefined();
    expect(journal.checkpointDelta(12, edits, flight)).toBe('protected');
    expect(new RememberedEditJournal().recoverDelta(14, receipt)).toBeUndefined();
  } finally { journal.clear(); nav.mockRestore(); }
});

describe('atomic batch forget', () => {
  const batch = () => new Set([a.key, b.key, a.key]);
  const internal = wire();
  const inbound = { ...wire('Inbound'), ownerKey: c.key };
  const outbound = wire('Outbound', c.key, 'event');
  const survivor = { ...wire('Survivor', d.key), ownerKey: c.key };
  const representationRows = (...edges: RememberedAssignment[]) => new Map(edges.map(edge => {
    const identity = canonicalRouteIdentity(edge)!;
    return [routeFingerprintInput(identity), rememberRepresentation(identity, 'flag')];
  }));
  const hints = (...edges: RememberedAssignment[]) => {
    const representations = representationRows(...edges);
    return {
      pendingRoutes: new Map([...representations.values()].map(({ fingerprint, ownerKey, targetKey }) =>
        [fingerprint, { ownerKey, targetKey, geometry: preferred().geometry }])),
      pendingRepresentations: new Map([...representations.values()].map(({ fingerprint, ownerKey, targetKey }) =>
        [fingerprint, { ownerKey, targetKey, representation: 'branch' as const }]))
    };
  };

  it('removes shared and incident rows once in one CAS and preserves staged survivor layout and history', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter), tab = new RememberedMapStore(scope, adapter);
    await store.read();
    const edges = [internal, inbound, outbound, survivor];
    const area: LayoutArea = { id: 'area-a', label: 'Assembly', colour: 'slate', x: 50, y: -40, width: 80, height: 48 };
    const areas = new Map([[area.id, area]]);
    const sizes = new Map([a, b, c].map(card => [card.key, { mode: 'expand' as const }]));
    const pending = hints(...edges);
    expect(await store.commit(0, { cards: cards(a, b, c, d), assignments: assignments(...edges), camera, sizes, areas,
      positions: new Map([a, b, c].map((card, i) => [card.key, pin(i)])),
      routes: new Map(edges.map(edge => [assignmentKey(edge), preferred(edge)])), representations: representationRows(...edges), ...pending }))
      .toEqual({ status: 'committed', revision: 1 });
    await tab.read();
    const writes = vi.spyOn(adapter, 'write');
    const permit = { keys: batch(), check: () => true };
    expect(await store.forgetMany(1, { ...permit, keys: new Set() })).toEqual({ status: 'obsolete' });
    expect(await store.forgetMany(1, { ...permit, keys: new Set([a.key, localNodeKey('Missing')]) })).toEqual({ status: 'obsolete' });
    expect(writes).not.toHaveBeenCalled();
    const retargeted = { ...inbound, targetKey: d.key };
    const newHint = { ...wire('Late hint', b.key), ownerKey: d.key };
    expect(await store.forgetMany(1, permit, {
      positions: new Map([[a.key, pin(23)], [c.key, pin(29)]]), camera: { ...camera, cx: 17 },
      routes: new Map([[assignmentKey(retargeted), preferred(retargeted)]]), ...hints(newHint)
    })).toEqual({ status: 'committed', revision: 2 });
    expect(writes).toHaveBeenCalledTimes(1);
    const rows = writes.mock.lastCall![1].rows;
    expect(new Set(rows.map(([table, id]) => JSON.stringify([table, id]))).size).toBe(rows.length);
    expect(await tab.forgetMany(1, permit)).toEqual({ status: 'conflict' });
    const saved = await tab.read();
    expect(saved.revision).toBe(2);
    expect(saved.observations).toEqual({ cards: [c, d], assignments: [survivor] });
    expect(saved.layout).toEqual({ cards: new Map([[c.key, pin(29)]]), sizes: new Map([[c.key, sizes.get(c.key)]]),
      camera: { ...camera, cx: 17 }, areas, routes: new Map([survivor, retargeted].map(edge => [assignmentKey(edge), preferred(edge)])),
      representations: representationRows(survivor), ...hints(survivor) });
  });

  it.each(['abort', 'revoke', 'scope change', 'quota'] as const)('leaves queued and view edits intact on %s before commit', async mode => {
    vi.useFakeTimers();
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(rememberedMapScope(location.pathname), adapter);
    const state = new RememberedViewState();
    const cancellation = new AbortController();
    const keys = batch();
    let allowed = true;
    try {
      await store.read();
      const original = new Map([[a.key, pin(1)], [b.key, pin(2)]]);
      await store.commit(0, { cards: cards(a, b, c), positions: original });
      await state.read(new AbortController().signal, adapter);
      const edits = new Map([[a.key, pin(11)], [b.key, pin(12)], [c.key, pin(13)]]);
      expect(state.operatorLayoutSettled({ positions: edits })).toBe(true);
      const version = state.version, epoch = state.captureSource();
      const write = adapter.write;
      const pendingWrite = vi.spyOn(adapter, 'write').mockImplementationOnce((...args) => {
        if (mode === 'abort') {
          const signal = args[2]?.signal;
          const aborted = vi.fn();
          signal?.addEventListener('abort', aborted, { once: true });
          expect(signal?.aborted).toBe(false);
          cancellation.abort();
          expect(aborted).toHaveBeenCalledOnce();
          return Promise.reject(new RememberedAdapterError('aborted'));
        }
        if (mode === 'quota') return Promise.reject(new RememberedAdapterError('quota'));
        if (mode === 'revoke') allowed = false;
        if (mode === 'scope change') { keys.delete(a.key); keys.add(c.key); }
        return write(...args);
      });
      const result = await state.forgetMany({ keys, signal: cancellation.signal, check: () => allowed });
      expect(result).toEqual(mode === 'quota' ? { status: 'failed', warning: { section: 'storage', code: 'quota' } } : { status: 'obsolete' });
      expect(pendingWrite).toHaveBeenCalledTimes(1);
      const first = await store.read();
      expect(first).toMatchObject({ revision: 1, observations: { cards: [a, b, c] }, layout: { cards: original } });
      expect(state.version).toBe(version);
      expect(state.captureSource()).toBe(epoch);
      expect(state.snapshot().cards).toEqual(edits);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await store.read()).toMatchObject({ revision: 2, observations: { cards: [a, b, c] }, layout: { cards: edits } });
    } finally { state.dispose(); sessionStorage.clear(); }
  });

  it('filters late queued edits and exact-receipt crash replay while keeping newer survivor edits', async () => {
    vi.useFakeTimers();
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(rememberedMapScope(location.pathname), adapter);
    const nav = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as PerformanceNavigationTiming]);
    sessionStorage.clear();
    const state = new RememberedViewState();
    const cancellation = new AbortController();
    try {
      await store.read();
      await store.commit(0, { cards: cards(a, b, c, d), assignments: assignments(internal, inbound, outbound, survivor),
        positions: new Map([a, b, c, d].map(card => [card.key, pin(0)])) });
      await state.read(new AbortController().signal, adapter);
      expect(state.operatorLayoutSettled({ positions: new Map([[a.key, pin(1)], [c.key, pin(3)], [d.key, pin(4)]]), camera })).toBe(true);
      const epoch = state.captureSource();
      const lost = { ...wire('Late', a.key), ownerKey: d.key };
      const newer = { ...wire('New', d.key), ownerKey: c.key };
      const late: RememberedLayoutDelta = {
        positions: new Map([[a.key, pin(11)], [b.key, pin(12)], [c.key, pin(13)], [d.key, pin(4)]]),
        sizes: new Map([[b.key, { mode: 'expand' }], [c.key, { mode: 'expand' }]]),
        routes: new Map([[assignmentKey(outbound), null], [assignmentKey(inbound), preferred(inbound)], [assignmentKey(newer), preferred(newer)]]),
        representations: new Map([...representationRows(outbound, newer), [routeFingerprintInput(canonicalRouteIdentity(inbound)!), null]]),
        ...hints(inbound, outbound, newer), camera: { ...camera, cx: 42 }
      };
      const write = adapter.write;
      let crashJournal: RememberedEditJournal | undefined, interruptedJournal: RememberedEditJournal | undefined;
      const writes = vi.spyOn(adapter, 'write').mockImplementationOnce(async (...args) => {
        state.stage({ cards: cards(a, b), assignments: assignments(lost, newer) }, epoch);
        expect(state.operatorLayoutSettled(late)).toBe(true);
        interruptedJournal = new RememberedEditJournal();
        const result = await write(...args);
        cancellation.abort(); // Revocation after durable commit cannot turn success into an obsolete result.
        crashJournal = new RememberedEditJournal();
        return result;
      });
      const version = state.version;
      expect(await state.forgetMany({ keys: batch(), signal: cancellation.signal, check: () => true })).toEqual({ status: 'committed', revision: 2 });
      expect(writes).toHaveBeenCalledTimes(1);
      expect(state.version).toBe(version + 2); // One new operator edit and one forget publication.
      const first = await store.read();
      expect(first).toMatchObject({ revision: 2, layout: { cards: new Map([[c.key, pin(3)], [d.key, pin(4)]]), camera } });
      expect(first.receipt).toBeDefined();
      expect(interruptedJournal?.recoverDelta(1)).toEqual(late);
      const survivorEdits = { camera: late.camera,
        sizes: new Map([[c.key, { mode: 'expand' }]]), routes: new Map([[assignmentKey(newer), preferred(newer)]]),
        representations: representationRows(newer), ...hints(newer) };
      const surviving = { ...survivorEdits, cards: new Map([[c.key, pin(13)], [d.key, pin(4)]]) };
      expect(state.snapshot()).toEqual(surviving);
      expect(crashJournal?.recoverDelta(2, first.receipt)).toEqual({ ...survivorEdits, positions: new Map([[c.key, pin(13)]]) });
      state.stage({ cards: cards(a), assignments: assignments(internal), positions: new Map([[a.key, pin(99)]]) }, epoch);
      await vi.advanceTimersByTimeAsync(1_000);
      const saved = await store.read();
      expect(saved.layout).toEqual(surviving);
      expect(saved.observations).toEqual({ cards: [c, d], assignments: [survivor, newer] });
      const rediscovered = { ...a, lastSeenAt: 100 };
      state.stage({ cards: cards(rediscovered) }, state.captureSource());
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await store.read()).observations?.cards).toEqual([c, d, rediscovered]);
    } finally { state.dispose(); nav.mockRestore(); sessionStorage.clear(); }
  });
});

it('uses combined journal bytes and honors independent durable sizing limits', async () => {
  const routes = new Map(Array.from({ length: 512 }, (_, i) => {
    const assignment = wire(`Alias-${i}`);
    return [assignmentKey(assignment), preferred(assignment)] as const;
  }));
  const delta = { positions: new Map([[a.key, pin(4)]]), routes };
  expect(fitsRememberedLayoutJournal(0, delta)).toBe(false);
  const store = new RememberedMapStore(scope, createMemoryRememberedAdapter());
  await store.read();
  const sizes = new Map(Array.from({ length: 600 }, (_, i) => [`simple:card${i}`, { mode: 'compact' as const }]));
  expect(await store.commitLayout(0, { ...delta, sizes })).toEqual({ status: 'committed', revision: 1 });
  expect((await store.read()).layout?.sizes?.size).toBe(600);
  const beyond = new Map(Array.from({ length: REMEMBERED_MAP_LIMITS.sizes }, (_, i) => [`simple:extra${i}`, { mode: 'expand' as const }]));
  expect(await store.commitLayout(1, { positions: new Map([[a.key, pin(99)]]), sizes: beyond })).toEqual({ status: 'failed', warning: { section: 'sizes', code: 'limit' } });
  expect((await store.read()).layout?.cards.get(a.key)).toEqual(pin(4));
});

it('atomically includes prior positions and camera, retaining newer queued rows and excluding history', async () => {
  const backing = createMemoryRememberedAdapter();
  let release!: () => void;
  let entered!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const store = new RememberedMapStore(scope, {
    ...backing, async write(key, change, guard) {
      entered();
      await hold;
      return backing.write(key, change, guard);
    }
  });
  await store.read();
  const acknowledged = vi.fn();
  const writer = new RememberedMapWriter(store, 0, acknowledged, 10_000, 20_000);
  const stage = (delta: Parameters<RememberedMapWriter['stage']>[1]) => writer.stage(writer.source.capture(), delta);
  stage({ positions: new Map([[a.key, pin(1)], [b.key, pin(0)]]), camera, cards: cards(a, b) });
  const batch = writer.commitPositions(new Map([[b.key, pin(2)]]), () => true);
  await started;
  expect(await writer.clear()).toEqual({ status: 'obsolete' });
  expect(await writer.mergeLayout(0, { cards: new Map() })).toEqual({ status: 'obsolete' });
  expect(await writer.forget({ key: a.key, check: () => true })).toEqual({ status: 'obsolete' });
  stage({ positions: new Map([[a.key, pin(3)]]), camera: { ...camera, cx: 50 } });
  release();
  expect(await batch).toEqual({ status: 'committed', revision: 1 });
  expect(acknowledged).toHaveBeenCalledExactlyOnceWith({ status: 'committed', revision: 1 }, 'batch', { positions: new Map([[b.key, pin(0)]]) });
  const reader = new RememberedMapStore(scope, backing);
  const first = await reader.read();
  expect(first.layout).toEqual({ cards: new Map([[a.key, pin(1)], [b.key, pin(2)]]), camera });
  expect(first.observations?.cards).toEqual([]);
  await writer.flush();
  const settled = await reader.read();
  expect(settled.layout).toEqual({ cards: new Map([[a.key, pin(3)], [b.key, pin(2)]]), camera: { ...camera, cx: 50 } });
  expect(settled.observations?.cards).toHaveLength(2);
  writer.dispose();
});

it('reconciles deferred viewport history before a live handoff; clear never resurrects its tail', () => {
  const make = () => {
    const state = new RememberedViewState();
    state.pending.set(a.key, pin(10));
    const project = new RememberedProjection(state, () => true);
    project.observeFirstHistory({ cards: [a, b, c], assignments: [wire(), { ...wire(), ownerKey: b.key, targetKey: c.key }] }, 1);
    expect(project.take(720, () => pin(0)).cards.map(row => row.logicalKey)).toEqual([a.key]);
    return project;
  };
  const project = make();
  project.attach(noGraph(), [{ ownerKey: a.key, coverage: 'complete', assignments: [] }], 10);
    const remaining = project.take(720, () => pin(0));
    expect(remaining.cards.map(row => row.logicalKey)).toEqual(expect.arrayContaining([b.key, c.key]));
    expect(remaining.cards.find(row => row.logicalKey === b.key)).toMatchObject({ inspectionKey: 'saved-unconfirmed', displayStatus: 'Unconfirmed / last seen', displayQualifier: 'Unconfirmed / last seen' });
  expect(remaining.cards.every(row => row.iconHost === undefined)).toBe(true); // Saved-only history has no current host identity.
  expect(remaining.wires).toHaveLength(1);
  expect(remaining.wires[0]?.edge?.historical).toBe(true);
  expect(project.pending).toBe(false);
  const cleared = make();
  cleared.clearHistory();
  cleared.finishHistory();
  expect(cleared.pending).toBe(false);
  expect(cleared.take(720, () => pin(0))).toEqual({ cards: [], wires: [] });
});

it('slices cached overlay work across an empty scan without losing cross-cut ports or event ownership', () => {
  const state = new RememberedViewState();
  state.pending.set(a.key, pin(10));
  const project = new RememberedProjection(state, () => true);
  project.observeFirstHistory({ cards: [a, b, c], assignments: [wire(), wire('Listen', c.key, 'event')] }, 1);
  expect(project.take(720, () => pin(0)).cards.map(row => row.logicalKey)).toEqual([a.key]);
  project.attach(noGraph(), [], 10);
  expect(project.finishHistory(1)).toBe(false);
  expect(project.finishHistory(2)).toBe(false);
  expect(project.pending).toBe(true);
  expect(project.finishHistory(1)).toBe(true);
  const batch = project.take(720, () => pin(0));
  const owner = batch.cards.find(row => row.logicalKey === a.key)!;
  expect(owner.ports).toHaveLength(2);
  expect(batch.wires).toHaveLength(2);
  for (const { id, edge } of batch.wires) {
    expect(edge).toMatchObject({ id, ownerId: owner.id, historical: true });
    expect(edge?.bindingKind === 'event' ? edge.to.nodeId : edge?.from.nodeId).toBe(owner.id);
  }
  expect(project.pending).toBe(false);
});

it('keeps changed mounted cards in the frame budget, prioritizing near work without losing the tail', () => {
  const state = new RememberedViewState();
  const project = new RememberedProjection(state, point => point.x < 5);
  const original = Array.from({ length: 20 }, (_, i) => card(`Card${i}`));
  for (const [i, row] of original.entries()) state.pending.set(row.key, pin(i));
  project.observeHistory({ cards: original, assignments: original.map((row, i) => ({ ...wire(), ownerKey: row.key,
    targetKey: original[(i + 1) % original.length]!.key })) });
  expect(project.take(720, () => pin(0), 20).cards).toHaveLength(20);
  const added = card('New');
  state.pending.set(added.key, pin(1));
  project.observeHistory({ cards: [added], assignments: [] });
  project.attach(noGraph(), original.map(row => ({ ownerKey: row.key, coverage: 'complete', assignments: [] })), 10);

  const active = (limit: number, far: boolean) => project.take(720, () => pin(0), limit, 0, far).cards.map(row => row.logicalKey);
  expect(active(3, false)).toHaveLength(3);
  const otherNear = active(5, false);
  expect(otherNear).toHaveLength(3);
  expect(otherNear).toContain(added.key);
  const remaining: (string | undefined)[] = [];
  while (remaining.length < 15) {
    const next = active(4, true);
    expect(next.length).toBeGreaterThan(0);
    expect(next.length).toBeLessThanOrEqual(4);
    remaining.push(...next);
  }
  expect(remaining.sort()).toEqual(original.slice(5).map(row => row.key).sort());
  project.take(720, () => pin(0), 0, 32);
  expect(project.pending).toBe(false);
});

it('defers parallel wires until the ninth changed mounted card publishes its endpoints', () => {
  const project = new RememberedProjection(new RememberedViewState(), () => true);
  const original = Array.from({ length: 9 }, (_, i) => card(`Card ${i}`));
  project.observeHistory({ cards: original, assignments: [] });
  const place = () => pin(0);
  const mounted = project.take(720, place, 9).cards;
  const nodes = new Map(mounted.map(row => [row.id, row]));
  const extra = ['First', 'Second'].map(alias => ({ ...wire(alias), ownerKey: original[0]!.key, targetKey: original[8]!.key, endpoint: alias }));
  project.observeHistory({ cards: [], assignments: original.slice(1, 8).map((row, i) => ({ ...wire(`Update ${i}`), ownerKey: row.key, targetKey: original[0]!.key })) });
  project.observeHistory({ cards: [], assignments: extra });
  const first = project.take(720, place);
  expect(first.cards).toHaveLength(8);
  expect(first.cards.some(row => row.logicalKey === original[8]!.key)).toBe(false);
  expect(first.wires).toHaveLength(7);
  expect(project.pending).toBe(true);
  const second = project.take(720, place);
  expect(second.cards.map(row => row.logicalKey)).toEqual([original[8]!.key]);
  expect(second.wires.map(row => row.edge?.bindingAlias)).toEqual(['First', 'Second']);
  for (const batch of [first, second]) {
    for (const row of batch.cards) nodes.set(row.id, row);
    for (const row of batch.wires) expect(directCurves(row.edge!, nodes, 'curved').length).toBeGreaterThan(0);
  }
  expect(project.pending).toBe(false);
});

it('refuses an otherwise complete terminal batch if the tracker missed any part of the stream', () => {
  const next = startRememberedScanStream();
  const interrupted = new RememberedScanEvidence();
  interrupted.update(noGraph(), complete, next());
  const oldPermit = interrupted.permit(a.key)!;
  next(); // accepted by the scheduler, missed by this subscriber
  const terminal = next();
  for (const tracker of [interrupted, new RememberedScanEvidence()]) {
    tracker.update(noGraph(), complete, terminal);
    expect(tracker.permit(a.key)).toBeUndefined();
  }
  expect(oldPermit.check()).toBe(false);
});

describe('remembered store', () => {
  it('uses logical, scope-specific rows and CAS, with no auto-rebase or more than one changed row', async () => {
    const adapter = createMemoryRememberedAdapter();
    const write = vi.spyOn(adapter, 'write');
    const tab = new RememberedMapStore(scope, adapter);
    const stale = new RememberedMapStore(scope, adapter);
    const other = new RememberedMapStore(rememberedMapScope('/other/topology.html'), adapter);
    expect(rev(await tab.read())).toBe(0);
    expect(rev(await stale.read())).toBe(0);
    expect(await tab.commit(0, { positions: new Map([[a.key, pin(1)], [b.key, pin(2)]]), camera, cards: cards(a, b), assignments: assignments(wire()) }))
      .toEqual({ status: 'committed', revision: 1 });
    const aMoved = pin(6);
    expect(await tab.commit(1, { positions: new Map([[a.key, aMoved], [b.key, pin(2)]]) })).toEqual({ status: 'committed', revision: 2 });
    expect(write.mock.lastCall?.[1].rows).toEqual([['layout', a.key, JSON.stringify(aMoved)]]);
    expect(await stale.commit(0, { positions: new Map([[a.key, pin(99)]]) })).toEqual({ status: 'conflict' });
    expect(await stale.commit(2, { positions: new Map([[a.key, pin(99)]]) })).toEqual({ status: 'conflict' });
    expect(await stale.read()).toEqual({ revision: 2, warnings: [], layout: { cards: new Map([[a.key, aMoved], [b.key, pin(2)]]), camera },
      observations: { cards: [a, b], assignments: [wire()] } });
    expect(previewCacheFromRead(await other.read())).toBeUndefined();
    expect(() => rememberedMapScope('/map?synthetic')).toThrow();
  });

  it('keeps durable map scopes restricted to real page paths', () => {
    expect(rememberedMapScope('/topology-canvas.html')).toMatchObject({ source: 'real', pathname: '/topology-canvas.html' });
    expect(() => rememberedMapScope('/topology-canvas.html?source=synthetic')).toThrow();
  });

  it('does not read, migrate or overwrite incompatible metadata', async () => {
    const adapter = createMemoryRememberedAdapter();
    const key = JSON.stringify([scope.pathname, scope.source]);
    const meta = JSON.stringify({ version: 1, revision: 1, hasLayout: true });
    await adapter.write(key, { meta, expectedMeta: undefined, rows: [] });
    const store = new RememberedMapStore(scope, adapter);
    expect(await store.read()).toEqual({ warnings: [{ section: 'storage', code: 'invalid' }] });
    expect(await store.clear(1)).toEqual({ status: 'conflict' });
    expect((await adapter.read(key)).meta).toBe(meta);
  });

  it('preserves prior records on byte/card bounds, invalid payloads and failed import; pending import is layout-only', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    await store.commit(0, { positions: new Map([[a.key, pin(1)]]), camera });
    const tooMany = new Map(Array.from({ length: REMEMBERED_MAP_LIMITS.layoutCards + 1 }, (_, i) => [`simple:id${i}`, pin(i)]));
    expect(await store.mergeLayout(1, { cards: tooMany })).toEqual({ status: 'failed', warning: { section: 'layout', code: 'limit' } });
    const wide = new Map(Array.from({ length: REMEMBERED_MAP_LIMITS.layoutCards - 1 }, (_, i) => [`simple:${'道'.repeat(240)}${i}`, pin(i)]));
    expect(await store.mergeLayout(1, { cards: wide })).toEqual({ status: 'failed', warning: { section: 'layout', code: 'limit' } });
    expect(await store.commit(1, { cards: cards(a), assignments: assignments(wire()) })).toEqual({ status: 'failed', warning: { section: 'observations', code: 'invalid' } });
    expect(await store.commit(1, { cards: new Map([[a.key, { ...a, hostEvidence: 'discard me' }]]) })).toEqual({ status: 'failed', warning: { section: 'observations', code: 'invalid' } });
    const fail = vi.spyOn(adapter, 'write').mockRejectedValueOnce(new RememberedAdapterError('quota'));
    expect(await store.mergeLayout(1, { cards: new Map([[a.key, pin(4)], [c.key, pin(5)]]) })).toEqual({ status: 'failed', warning: { section: 'storage', code: 'quota' } });
    expect(await store.read()).toMatchObject({ revision: 1, layout: { cards: new Map([[a.key, pin(1)]]), camera } });
    fail.mockRestore();
    expect(await store.mergeLayout(1, { cards: new Map([[c.key, pin(5)]]) })).toEqual({ status: 'committed', revision: 2 });
    expect(await store.read()).toMatchObject({ layout: { cards: new Map([[a.key, pin(1)], [c.key, pin(5)]]), camera },
      observations: { cards: [], assignments: [] } });
  });

  it('recovers layout and observations independently and reports unavailable storage', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    await store.commit(0, { positions: new Map([[a.key, pin(1)]]), cards: cards(a, b), assignments: assignments(wire()) });
    const originalRead = adapter.read;
    const corrupt = vi.spyOn(adapter, 'read').mockImplementationOnce(async (key) => {
      const raw = await originalRead(key);
      return { ...raw, tables: { ...raw.tables, cards: new Map([[a.key, JSON.stringify(a)]]) } }; // dangling target
    });
    const layoutOnly = await store.read();
    expect(layoutOnly.observations).toBeUndefined();
    expect(layoutOnly.warnings).toEqual([{ section: 'observations', code: 'invalid' }]);
    expect(await store.mergeLayout(rev(layoutOnly), { cards: new Map([[c.key, pin(5)]]) })).toMatchObject({ status: 'committed' });
    corrupt.mockImplementationOnce(async (key) => {
      const raw = await originalRead(key);
      return { ...raw, tables: { ...raw.tables, layout: new Map([[a.key, JSON.stringify({ ...pin(1), x: null })]]) } };
    });
    const historyOnly = await store.read();
    expect(historyOnly.layout).toBeUndefined();
    expect(historyOnly).toMatchObject({ observations: { cards: [a, b] }, warnings: [{ section: 'layout', code: 'invalid' }] });
    expect(await store.commit(rev(historyOnly), { cards: cards(c) })).toMatchObject({ status: 'committed' });
    const disabled = new RememberedMapStore(scope, createIndexedDbRememberedAdapter({ getFactory: () => undefined }));
    expect(await disabled.read()).toEqual({ warnings: [{ section: 'storage', code: 'unavailable' }] });
  });

  it('binds import inputs at Apply time, before its asynchronous write', async () => {
    const tab = new RememberedMapStore(scope, createMemoryRememberedAdapter());
    const r = rev(await tab.read());
    const position = pin(18);
    const placements = new Map([[a.key, position]]);
    const applying = tab.mergeLayout(r, { cards: placements });
    position.x = 900;
    placements.set(b.key, pin(7));
    expect(await applying).toMatchObject({ status: 'committed' });
    expect((await tab.read()).layout?.cards).toEqual(new Map([[a.key, pin(18)]]));
  });

  it('atomically forgets layout and all incident action/event wires; refuses stale permits and stale writers', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    const incident = wire('Listen', b.key, 'event');
    const unrelated = { ...wire('Leave'), ownerKey: c.key, targetKey: a.key };
    await store.commit(0, { positions: new Map([[b.key, pin(3)], [a.key, pin(2)]]), cards: cards(a, b, c), assignments: assignments(wire(), incident, unrelated) });
    const stale = new RememberedMapStore(scope, adapter);
    await stale.read();
    const evidence = new RememberedScanEvidence();
    const next = startRememberedScanStream();
    expect(evidence.permit(b.key)).toBeUndefined();
    evidence.update(noGraph(), complete, next());
    const oldPermit = evidence.permit(b.key)!;
    evidence.update(buildLocalGraph({ locals: [{ name: b.name, readState: 'read' }] }), complete, next());
    expect(await store.forget(1, oldPermit)).toEqual({ status: 'obsolete' });
    evidence.update(noGraph(), complete, next());
    const permit = evidence.permit(b.key)!;
    expect(await store.forget(1, permit)).toEqual({ status: 'committed', revision: 2 });
    expect(await stale.commit(1, { cards: cards(b) })).toEqual({ status: 'conflict' }); // stale replay writes nothing
    expect(await stale.commit(1, { cards: cards({ ...b, lastSeenAt: 8 }) })).toEqual({ status: 'conflict' });
    expect(await store.read()).toMatchObject({ layout: { cards: new Map([[a.key, pin(2)]]) }, observations: { cards: [a, c], assignments: [unrelated] } });
    expect(await store.commit(2, { cards: cards({ ...b, lastSeenAt: 9 }) })).toMatchObject({ status: 'committed' });
  });
});

describe('live evidence and history overlay', () => {
  it('fences late history for schema-excluded aliases without treating partial coverage as a complete read', () => {
    const kept = wire(), excluded = wire('Old alias'), lateExcluded = wire('Late old alias');
    const overlay = new RememberedOverlay();
    const owner = { id: JSON.stringify(['node', a.key]), key: a.key, name: a.name };
    const common = { owner, lookupState: 'found', issues: [], attempts: [], source: 'remote' } as const;
    const body = { actions: { Trigger: { node: '---', action: 'Endpoint' }, OldAlias: { node: b.name, action: 'Endpoint' } }, events: {} };
    const action = { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } };
    const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties: { actions: { type: 'object', properties } } });
    const evidence = rememberedOwnerEvidence({ ...common, ...prepareRemoteOwnerInspection(owner,
      declaredBindings(body, schema({ 'Trigg-er': action }))) });
    expect(evidence).toMatchObject({ coverage: 'partial', assignments: [] });
    overlay.reconcileOwner(evidence);

    // A later partial read can re-declare an alias, but its unknown assignment
    // cannot supersede the prior exclusion or let a stale cache resurrect it.
    const redeclared = prepareRemoteOwnerInspection(owner, declaredBindings({ actions: { Trigger: body.actions.Trigger }, events: {} },
      schema({ Trigger: action, OldAlias: action })));
    overlay.reconcileOwner(rememberedOwnerEvidence({ ...common, ...redeclared }));
    const replay = overlay.addHistory({ cards: [a, b], assignments: [kept, excluded, lateExcluded] });
    expect(overlay.counts).toEqual({ live: 0, historical: 1 });
    expect(replay.wires).toMatchObject([{ op: 'add', wire: { row: kept, evidence: 'historical' } }]);
    expect(replay.persist.assignments).toEqual(new Map([[assignmentKey(excluded), null], [assignmentKey(lateExcluded), null]]));

    const rebound = rememberedOwnerEvidence({ ...common, ...prepareRemoteOwnerInspection(owner,
      declaredBindings(body, schema({ Trigger: action, OldAlias: action }))) });
    expect(overlay.reconcileOwner(rebound).wires).toMatchObject([{ op: 'add', wire: { row: { alias: 'OldAlias' }, evidence: 'live' } }]);
    expect(overlay.counts).toEqual({ live: 1, historical: 1 });
  });

  it('matches aliases by owner and Java SimpleName, promotes in place and retains shared ports through event retarget', () => {
    const old = wire('Tríggèr -- comment');
    const e1 = wire('Listen', b.key, 'event');
    const e2 = wire('Observe', b.key, 'event');
    const overlay = new RememberedOverlay({ cards: [a, b, c], assignments: [old, e1, e2] });
    expect(overlay.counts).toEqual({ live: 0, historical: 3 });
    const retarget = overlay.reconcileOwner({ ownerKey: a.key, coverage: 'partial', assignments: [wire(), { ...e1, targetKey: c.key }] });
    expect(retarget.wires.map((change) => change.op)).toEqual(['promote', 'replace']);
    expect(retarget.portsRemoved).toEqual([]);
    expect(retarget.portsAdded).toMatchObject([{ cardKey: c.key, kind: 'local-event' }]);
    expect([...overlay.displayedWires].find(({ row }) => row.alias === 'Listen')).toMatchObject({ from: { cardKey: c.key }, to: { cardKey: a.key } });
    expect(overlay.counts).toEqual({ live: 2, historical: 1 });
    const unset = overlay.reconcileOwner({ ownerKey: a.key, coverage: 'complete', assignments: [wire()] });
    expect(unset.wires.map((change) => change.op)).toEqual(['remove', 'remove']);
    expect([...overlay.portsFor(b.key)].map((row) => row.kind)).toEqual(['local-action']);
    expect(overlay.counts).toEqual({ live: 1, historical: 0 });
  });

  it('keeps uncertain remainder dashed, while a confirmed retarget to a deferred card replaces the visible history only', () => {
    const w1 = wire();
    const w2 = wire('Secondary');
    const overlay = new RememberedOverlay({ cards: [a, b], assignments: [w1, w2] });
    expect(overlay.reconcileOwner({ ownerKey: a.key, coverage: 'failed', assignments: [] }).wires).toEqual([]);
    overlay.observeCards([d]);
    const partial = overlay.reconcileOwner({ ownerKey: a.key, coverage: 'partial', assignments: [{ ...w1, targetKey: d.key }] });
    expect(partial.wires.map((row) => row.op)).toEqual(['remove']);
    expect(partial.persist.assignments).toEqual(new Map([[assignmentKey(w1), null]]));
    expect(overlay.counts).toEqual({ live: 0, historical: 1 });
    expect(overlay.markDisplayed([d.key]).persist).toEqual({ cards: cards(d), assignments: assignments({ ...w1, targetKey: d.key }) });
    expect(overlay.counts).toEqual({ live: 1, historical: 1 });
    const conflict = overlay.reconcileOwner({ ownerKey: a.key, coverage: 'complete', assignments: [{ ...w1, targetKey: c.key }, { ...w1, targetKey: d.key }] });
    expect(conflict.wires.map((change) => change.op)).toEqual(['demote']);
    expect(overlay.counts).toEqual({ live: 0, historical: 2 });
  });

  it('does not rewind live-first evidence, resurrect unset/forgotten rows, or store unshown advertisements', () => {
    const overlay = new RememberedOverlay();
    const currentA = card('Alpha (current)', 50);
    expect(overlay.observeCards([currentA, c, d]).persist).toEqual({});
    overlay.markDisplayed([a.key, c.key]);
    overlay.reconcileOwner({ ownerKey: a.key, coverage: 'complete', assignments: [wire('Trigger', c.key)] });
    const late = overlay.addHistory({ cards: [a, b], assignments: [wire(), wire('Old alias')] });
    expect(late.wires).toEqual([]);
    expect(late.persist.assignments).toEqual(new Map([[assignmentKey(wire()), wire('Trigger', c.key)], [assignmentKey(wire('Old alias')), null]]));
    expect([...overlay.displayedCards]).toContainEqual({ card: currentA, evidence: 'live' });
    expect([...overlay.displayedCards].some(({ card }) => card.key === d.key)).toBe(false);
    overlay.forgetCommitted(b.key);
    expect(overlay.addHistory({ cards: [b], assignments: [wire()] }).cards.size).toBe(0);
    expect(overlay.observeCards([{ ...b, lastSeenAt: 100 }]).cards.size).toBe(0);
    expect(overlay.markDisplayed([b.key]).persist.cards).toEqual(cards({ ...b, lastSeenAt: 100 }));
  });

  it('supports evidence after mount and never rewinds a last-seen time on late history', () => {
    const overlay = new RememberedOverlay();
    expect(overlay.markDisplayed([a.key, b.key]).persist).toEqual({});
    expect(overlay.observeCards([a, b, c]).persist.cards).toEqual(cards(a, b));
    expect(overlay.reconcileOwner({ ownerKey: a.key, coverage: 'complete', assignments: [wire()] }).wires.map(({ op }) => op)).toEqual(['add']);
    const late = overlay.addHistory({ cards: [card('Alpha (older identity spelling)', 100)], assignments: [] });
    expect(late.cards.get(a.key)).toEqual({ card: { ...a, lastSeenAt: 100 }, evidence: 'live' });
  });

  it('derives prepared owner evidence and rejects false absence under incomplete or incomplete-owner scans', () => {
    const owner = { id: JSON.stringify(['node', a.key]), key: a.key, name: a.name };
    const prepared = prepareRemoteOwnerInspection(owner, { events: { Listen: { node: b.name, event: 'Endpoint' } } });
    expect(rememberedOwnerEvidence({ owner, lookupState: 'found', issues: [], attempts: [], source: 'remote', ...prepared })).toEqual({
      ownerKey: a.key, coverage: 'complete', assignments: [wire('Listen', b.key, 'event')]
    });
    const evidence = new RememberedScanEvidence();
    const next = startRememberedScanStream();
    expect(evidence.eligibility(c.key)).toBe('incomplete');
    evidence.update(prepared.prepared, { ...complete, counts: { ...complete.counts, read: 1, total: 1 } }, next());
    expect(evidence.eligibility(b.key)).toBe('present');
    expect(evidence.eligibility(c.key)).toBe('incomplete'); // an unread target might itself own a reference
    evidence.update(noGraph(), { ...complete, inventory: { ...complete.inventory, state: 'failed' } }, next());
    expect(evidence.eligibility(c.key)).toBe('incomplete');
    evidence.update(noGraph(), complete, next());
    expect(evidence.eligibility(c.key)).toBe('eligible');
    const permit = evidence.permit(c.key)!;
    evidence.invalidate();
    expect(permit.signal?.aborted).toBe(true);
  });

  it('keeps incomplete-history warnings separate from state messages and deduplicates them', () => {
    const state = new RememberedViewState();
    state.warn(incompleteHistory('scan-limited'));
    state.warn(incompleteHistory('assignment-not-cacheable'));
    state.warn(incompleteHistory('scan-limited'));
    expect(state.message).toBe('');
    expect(state.incompleteHistoryWarnings.map(({ reason }) => reason)).toEqual(['scan-limited', 'assignment-not-cacheable']);
    state.warn({ section: 'layout', code: 'limit' });
    expect(state.message).toContain('Saved layout: limit reached');
    expect(state.incompleteHistoryWarnings).toHaveLength(2);
  });

  it('reports accepted overlength cards and both alias/endpoint omissions without deleting unverified history', () => {
    const longName = 'x'.repeat(REMEMBERED_MAP_LIMITS.nameUnits + 1);
    const owner = { id: JSON.stringify(['node', a.key]), key: a.key, name: a.name };
    const overlay = new RememberedOverlay({ cards: [a, b], assignments: [wire()] });
    const acceptedCard = overlay.observeCards([card(longName), { ...b, lastSeenAt: 80 }]);
    expect(acceptedCard.warnings).toEqual([{ section: 'observations', code: 'incomplete-history', reason: 'card-not-cacheable', count: 1 }]);
    expect(acceptedCard.persist.cards).toEqual(cards({ ...b, lastSeenAt: 80 }));
    const prepared = prepareRemoteOwnerInspection(owner, { actions: {
      [longName]: { node: b.name, action: 'Short' }, Trigger: { node: b.name, action: longName }
    } });
    expect(prepared.outcome).toBe('read'); // Valid live records; only the cache has a tighter cap.
    const evidence = rememberedOwnerEvidence({ owner, lookupState: 'found', issues: [], attempts: [], source: 'remote', ...prepared });
    expect(evidence).toMatchObject({ coverage: 'partial', assignments: [], warnings: [{ reason: 'assignment-not-cacheable', count: 2 }] });
    const projected = overlay.reconcileOwner(evidence);
    expect(projected.warnings).toEqual(evidence.warnings);
    expect(projected.wires.map(change => change.op)).toEqual(['replace', 'add']);
    expect(projected.persist.assignments).toEqual(new Map([[assignmentKey(wire()), null]]));
    expect(overlay.counts).toEqual({ live: 2, historical: 0 });
    expect(overlay.reconcileOwner({ ownerKey: a.key, coverage: 'complete', assignments: [wire(longName)] }).warnings)
      .toMatchObject([{ reason: 'assignment-not-cacheable', count: 1 }]);
    expect(rememberedScanWarnings({ ...complete, inventory: { ...complete.inventory, omittedAdmissions: 2 } })).toMatchObject([{ reason: 'scan-limited' }]);
    expect(rememberedOwnerEvidence({ owner, outcome: 'unsuccessful', reason: 'lookup-limited', source: 'remote', lookupState: 'invalid', attempts: [], issues: [] }).warnings)
      .toMatchObject([{ reason: 'owner-limited' }]);
  });
});

describe('settled writes', () => {
  it('coalesces dirty changes off gestures and does not resurrect pending changes across forget or clear', async () => {
    vi.useFakeTimers();
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    const write = vi.spyOn(adapter, 'write');
    await store.read();
    expect(await store.commit(0, { cards: cards(a, b), assignments: assignments(wire()) })).toMatchObject({ status: 'committed' });
    const writer = new RememberedMapWriter(store, 1, vi.fn(), 10, 30);
    writer.setGestureActive(true);
    const beforeForget = writer.source.capture();
    writer.stage(beforeForget, { positions: new Map([[a.key, pin(1)]]), camera });
    writer.stage(beforeForget, { positions: new Map([[a.key, pin(2)]]) });
    await vi.advanceTimersByTimeAsync(60);
    expect(write).toHaveBeenCalledTimes(1);
    writer.setGestureActive(false);
    await vi.advanceTimersByTimeAsync(11);
    expect(write.mock.lastCall?.[1].rows).toContainEqual(['layout', a.key, JSON.stringify(pin(2))]);
    const delayed = { positions: new Map([[b.key, pin(4)], [c.key, pin(8)]]), cards: cards(b), assignments: assignments(wire()) };
    writer.stage(beforeForget, delayed);
    const scan = new RememberedScanEvidence();
    scan.update(noGraph(), complete, startRememberedScanStream()());
    expect(await writer.forget(scan.permit(b.key)!)).toMatchObject({ status: 'committed' });
    expect(writer.stage(beforeForget, delayed)).toBe(false);
    await writer.flush();
    expect(await store.read()).toMatchObject({ layout: { cards: new Map([[a.key, pin(2)], [c.key, pin(8)]]) },
      observations: { cards: [a], assignments: [] } });
    const beforeClear = writer.source.capture();
    expect(writer.stage(beforeClear, { cards: cards({ ...b, lastSeenAt: 9 }) })).toBe(true);
    await writer.flush();
    expect((await store.read()).observations?.cards).toContainEqual({ ...b, lastSeenAt: 9 });
    writer.stage(beforeClear, { positions: new Map([[a.key, pin(44)]]), cards: cards(b) });
    expect(await writer.clear()).toMatchObject({ status: 'committed' });
    expect(writer.stage(beforeClear, { positions: new Map([[a.key, pin(44)]]), cards: cards(b) })).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(await store.read()).toMatchObject({ layout: { cards: new Map() }, observations: { cards: [], assignments: [] } });
    writer.dispose();
  });

  it('preserves layout despite bad history and never auto-rebases after another tab import', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    const other = new RememberedMapStore(scope, adapter);
    const writer = new RememberedMapWriter(store, rev(await store.read()), vi.fn());
    writer.stage(writer.source.capture(), { positions: new Map([[a.key, pin(2)]]), cards: cards(a), assignments: assignments(wire()) });
    await writer.flush();
    expect(await other.read()).toMatchObject({ revision: 1, layout: { cards: new Map([[a.key, pin(2)]]) }, observations: { cards: [] } });
    expect(await other.mergeLayout(1, { cards: new Map([[a.key, pin(3)]]) })).toMatchObject({ status: 'committed' });
    writer.stage(writer.source.capture(), { positions: new Map([[a.key, pin(5)]]) });
    await writer.flush();
    expect(writer.conflicted).toBe(true);
    writer.retry();
    await writer.flush();
    expect(await other.read()).toMatchObject({ revision: 2, layout: { cards: new Map([[a.key, pin(3)]]) } });
    writer.dispose();
  });

  it('reports history record caps without discarding the last committed history or new pins', async () => {
    const store = new RememberedMapStore(scope, createMemoryRememberedAdapter());
    await store.read();
    await store.commit(0, { cards: cards(a) });
    const results = vi.fn();
    const writer = new RememberedMapWriter(store, 1, results);
    const excess = Array.from({ length: REMEMBERED_MAP_LIMITS.observationCards }, (_, index) => card(`new node ${index}`));
    writer.stage(writer.source.capture(), { positions: new Map([[a.key, pin(25)]]), cards: cards(...excess) });
    await writer.flush();
    expect(results).toHaveBeenCalledWith({ status: 'committed', revision: 2 }, 'layout', { positions: new Map([[a.key, pin(25)]]) });
    expect(results).toHaveBeenLastCalledWith({ status: 'failed', warning: { section: 'observations', code: 'limit' } }, 'history', undefined);
    expect(await store.read()).toMatchObject({ revision: 2, layout: { cards: new Map([[a.key, pin(25)]]) }, observations: { cards: [a] } });
    writer.dispose();
  });

  it('commits only the detached freeze snapshot and still enforces its original CAS revision', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    const other = new RememberedMapStore(scope, adapter);
    const writer = new RememberedMapWriter(store, rev(await store.read()), vi.fn());
    const epoch = writer.source.capture();
    writer.stage(epoch, { camera, cards: cards(a) });
    const saving = writer.flush(() => true);
    writer.setPaused(true);
    writer.stage(epoch, { camera: { ...camera, cx: 77 } });
    await saving;
    await writer.flush(() => true);
    expect(await other.read()).toMatchObject({ revision: 2, layout: { camera }, observations: { cards: [a] } });

    const replacement = { ...camera, cx: 9 };
    expect(await other.commit(2, { camera: replacement })).toMatchObject({ status: 'committed' });
    writer.setPaused(false);
    const stale = writer.flush(() => true);
    writer.setPaused(true);
    await stale;
    expect(writer.conflicted).toBe(true);
    expect(await other.read()).toMatchObject({ revision: 3, layout: { camera: replacement } });
    writer.dispose();
  });

  it.each(['dispose', 'replace generation', 'gesture', 'host pause'])('cancels stale saves on %s', async reason => {
    const store = new RememberedMapStore(scope, createMemoryRememberedAdapter());
    const results = vi.fn();
    const writer = new RememberedMapWriter(store, rev(await store.read()), results);
    let generation = 1;
    writer.stage(writer.source.capture(), { camera, cards: cards(a) });
    const saving = reason === 'host pause' ? writer.flush() : writer.flush(() => generation === 1);
    writer.setPaused(true);
    if (reason === 'dispose') writer.dispose();
    if (reason === 'replace generation') generation++;
    if (reason === 'gesture') writer.setGestureActive(true);
    await saving;
    expect(rev(await store.read())).toBe(0);
    if (reason === 'dispose') expect(results).not.toHaveBeenCalled();
    writer.dispose();
  });

  it('seals the hide snapshot behind an in-flight save, without including edits staged while paused', async () => {
    const store = new RememberedMapStore(scope, createMemoryRememberedAdapter());
    const writer = new RememberedMapWriter(store, rev(await store.read()), vi.fn());
    const epoch = writer.source.capture();
    writer.stage(epoch, { positions: new Map([[a.key, pin(1)]]), camera: { ...camera, cx: 1 } });
    const first = writer.flush();
    writer.stage(epoch, { camera });
    const hiding = writer.flush(() => true);
    writer.setPaused(true);
    writer.stage(epoch, { camera: { ...camera, cx: 70 }, positions: new Map([[a.key, pin(9)]]) });
    await Promise.all([first, hiding]);
    expect((await store.read()).layout).toEqual({ camera, cards: new Map([[a.key, pin(1)]]) });
    writer.dispose();
  });

  it('resumes a frozen writer without rebasing over changes committed by another tab', async () => {
    vi.useFakeTimers();
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    const other = new RememberedMapStore(scope, adapter);
    const writer = new RememberedMapWriter(store, rev(await store.read()), vi.fn(), 10, 30);
    writer.setPaused(true);
    writer.stage(writer.source.capture(), { positions: new Map([[a.key, pin(20)]]) });
    await vi.advanceTimersByTimeAsync(50);
    expect(rev(await other.read())).toBe(0);
    expect(await other.mergeLayout(0, { cards: new Map([[a.key, pin(30)]]) })).toMatchObject({ status: 'committed' });
    writer.setPaused(false);
    await vi.advanceTimersByTimeAsync(11);
    expect(writer.conflicted).toBe(true);
    expect((await other.read()).layout?.cards.get(a.key)).toEqual(pin(30));
    writer.dispose();
  });

  it('drains the pending batch for concurrent flush callers without waiting for later staged batches', async () => {
    vi.useFakeTimers();
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    const writer = new RememberedMapWriter(store, rev(await store.read()), vi.fn());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let startedSecond!: () => void;
    const secondStarted = new Promise<void>((resolve) => { startedSecond = resolve; });
    let finishSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => { finishSecond = resolve; });
    const write = adapter.write;
    const gateWrite = vi.spyOn(adapter, 'write').mockImplementationOnce(async (...args) => { await gate; return write(...args); })
      .mockImplementationOnce(async (...args) => { startedSecond(); await secondGate; return write(...args); });
    const epoch = writer.source.capture();
    writer.stage(epoch, { positions: new Map([[a.key, pin(1)]]) });
    const first = writer.flush();
    writer.stage(epoch, { positions: new Map([[b.key, pin(4)]]) });
    const seen = writer.flush();
    const alsoSeen = writer.flush();
    release();
    await secondStarted;
    writer.stage(epoch, { positions: new Map([[c.key, pin(9)]]) });
    finishSecond();
    await Promise.all([first, seen, alsoSeen]);
    expect(gateWrite).toHaveBeenCalledTimes(2);
    expect((await store.read()).layout?.cards).toEqual(new Map([[a.key, pin(1)], [b.key, pin(4)]]));
    await writer.flush();
    expect((await store.read()).layout?.cards.get(c.key)).toEqual(pin(9));
    writer.dispose();
  });

  it.each(['forget', 'clear', 'import'] as const)('flush waits for %s and saves only surviving pending changes', async (kind) => {
    vi.useFakeTimers(); // A scheduled follow-up write must not rescue an early flush.
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    await store.commit(0, { positions: new Map([[a.key, pin(0)]]), cards: cards(a) });
    const writer = new RememberedMapWriter(store, 1, vi.fn());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const write = adapter.write;
    vi.spyOn(adapter, 'write').mockImplementationOnce(async (...args) => { await gate; return write(...args); });
    const op = kind === 'forget' ? writer.forget({ key: a.key, check: () => true }) : kind === 'clear' ? writer.clear()
      : writer.mergeLayout(1, { cards: new Map([[a.key, pin(2)]]) });
    writer.stage(writer.source.capture(), { positions: new Map([[a.key, pin(8)], [b.key, pin(9)]]) });
    const done = vi.fn();
    const flushed = writer.flush().then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    release();
    await flushed;
    writer.dispose();
    expect(await op).toMatchObject({ status: 'committed' });
    const expected = kind === 'clear' ? new Map() : new Map([[b.key, pin(9)]]);
    if (kind === 'import') expected.set(a.key, pin(2));
    expect((await store.read()).layout?.cards).toEqual(expected);
  });

  it('fences delayed edits only after successful import and preserves unrelated already-staged work', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    const source = new RememberedMapSource();
    const beforeLoad = source.capture();
    const writer = new RememberedMapWriter(store, rev(await store.read()), vi.fn(), 350, 1_000, source);
    const edits = { positions: new Map([[a.key, pin(99)], [b.key, pin(80)]]), camera };
    expect(writer.stage(beforeLoad, edits)).toBe(true);
    const imported = { cards: new Map([[a.key, pin(12)]]), camera: { ...camera, cx: 9 } };
    vi.spyOn(adapter, 'write').mockRejectedValueOnce(new RememberedAdapterError('quota'));
    expect(await writer.mergeLayout(0, imported)).toMatchObject({ status: 'failed' });
    expect(source.capture()).toBe(beforeLoad);
    expect(await writer.mergeLayout(0, imported)).toEqual({ status: 'committed', revision: 1 });
    expect((await store.read()).layout).toEqual({ cards: new Map([[a.key, pin(12)], [b.key, pin(80)]]), camera: imported.camera });
    expect(writer.stage(beforeLoad, edits)).toBe(false);
    await writer.flush();
    expect((await store.read()).layout).toEqual({ cards: new Map([[a.key, pin(12)], [b.key, pin(80)]]), camera: imported.camera });
    expect(writer.stage(source.capture(), { positions: new Map([[a.key, pin(16)]]) })).toBe(true);
    await writer.flush();
    expect((await store.read()).layout?.cards.get(a.key)).toEqual(pin(16));
    writer.dispose();
  });

  it('preserves newer pins and camera staged while the import transaction is open', async () => {
    vi.useFakeTimers();
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    const writer = new RememberedMapWriter(store, rev(await store.read()), vi.fn());
    const epoch = writer.source.capture();
    writer.stage(epoch, { positions: new Map([[a.key, pin(1)], [b.key, pin(2)]]), camera });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const write = adapter.write;
    vi.spyOn(adapter, 'write').mockImplementationOnce(async (...args) => {
      writer.stage(epoch, { positions: new Map([[a.key, pin(4)], [b.key, pin(5)]]), camera: { ...camera, cx: 42 } });
      await gate;
      return write(...args);
    });
    const apply = writer.mergeLayout(0, { cards: new Map([[a.key, pin(3)]]) });
    await vi.advanceTimersByTimeAsync(0);
    release();
    expect(await apply).toEqual({ status: 'committed', revision: 1 });
    expect((await store.read()).layout).toEqual({ cards: new Map([[a.key, pin(3)], [b.key, pin(2)]]), camera });
    await writer.flush();
    expect((await store.read()).layout).toEqual({ cards: new Map([[a.key, pin(4)], [b.key, pin(5)]]), camera: { ...camera, cx: 42 } });
    writer.dispose();
  });

  it('checks the combined import limit before writing, leaving the last slot for the staged operator pin', async () => {
    vi.useFakeTimers();
    const adapter = createMemoryRememberedAdapter();
    const write = vi.spyOn(adapter, 'write');
    const store = new RememberedMapStore(scope, adapter);
    const positions = new Map(Array.from({ length: REMEMBERED_MAP_LIMITS.layoutCards - 1 }, (_, i) => [localNodeKey(`n${i}`), pin(i)]));
    await store.read();
    expect(await store.commit(0, { positions })).toEqual({ status: 'committed', revision: 1 });
    const writer = new RememberedMapWriter(store, 1, vi.fn());
    const epoch = writer.source.capture();
    writer.stage(epoch, { positions: new Map([[a.key, pin(30)]]), camera });
    expect(await writer.mergeLayout(1, { cards: new Map([[b.key, pin(42)]]) })).toEqual({ status: 'failed', warning: { section: 'layout', code: 'limit' } });
    expect(writer.source.isCurrent(epoch)).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    await writer.flush();
    const after = await store.read();
    expect(after.revision).toBe(2);
    expect(after.layout?.cards.size).toBe(REMEMBERED_MAP_LIMITS.layoutCards);
    expect(after.layout?.cards.get(a.key)).toEqual(pin(30));
    expect(after.layout?.cards.has(b.key)).toBe(false);
    expect(after.layout?.camera).toEqual(camera);
    writer.dispose();
  });

  it('checks CAS even for a no-op without creating or advancing metadata', async () => {
    const adapter = createMemoryRememberedAdapter();
    const write = vi.spyOn(adapter, 'write');
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    expect(await store.commit(0, { positions: new Map([[a.key, null]]), camera: null })).toEqual({ status: 'committed', revision: 0 });
    expect(write.mock.lastCall?.[1]).toEqual({ expectedMeta: undefined, rows: [] });
    const stale = new RememberedMapStore(scope, adapter);
    await stale.read();
    expect(await store.clear(0)).toEqual({ status: 'committed', revision: 1 });
    expect(await stale.commit(0, { cards: new Map() })).toEqual({ status: 'conflict' });
    expect(write).toHaveBeenCalledTimes(3);
    expect(await stale.mergeLayout(0, { cards: new Map() })).toEqual({ status: 'conflict' });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildLocalGraph, localNodeKey, prepareRemoteOwnerInspection } from '../src/experiments/konva-canvas/local-graph';
import { localCardId, LocalWirePairs } from '../src/experiments/konva-canvas/local-projection';
import { createIndexedDbRememberedAdapter, createMemoryRememberedAdapter, RememberedAdapterError, type RememberedAdapter } from '../src/experiments/konva-canvas/remembered-map-adapter';
import { rememberedOwnerEvidence, RememberedScanEvidence, rememberedScanWarnings, startRememberedScanStream, type RememberedScanBatch } from '../src/experiments/konva-canvas/remembered-map-evidence';
import { assignmentKey, rememberedMapScope, REMEMBERED_MAP_LIMITS, type RememberedAssignment } from '../src/experiments/konva-canvas/remembered-map-model';
import { RememberedOverlay } from '../src/experiments/konva-canvas/remembered-map-overlay';
import { RememberedProjection } from '../src/experiments/konva-canvas/remembered-projection';
import { RememberedViewState } from '../src/experiments/konva-canvas/remembered-view-state';
import { previewCacheFromRead, RememberedMapStore, type RememberedRead } from '../src/experiments/konva-canvas/remembered-map-store';
import { RememberedMapSource, RememberedMapWriter } from '../src/experiments/konva-canvas/remembered-map-writer';
import { fitsRememberedEditJournal, RememberedEditJournal } from '../src/experiments/konva-canvas/remembered-edit-journal';
import { CardFootprint } from '../src/experiments/konva-canvas/card-footprint';
import { createLayoutProposal, layoutRestoreClear, type ArrangementSnapshot } from '../src/experiments/konva-canvas/layout-proposal';

const scope = rememberedMapScope('/map/topology.html');
const card = (name: string, lastSeenAt = 7) => ({ name, key: localNodeKey(name), lastSeenAt });
const a = card('Àlpha'), b = card('Beta'), c = card('Charlie'), d = card('Deferred');
const pin = (x: number) => ({ x, y: 20, pinned: true });
const camera = { cx: 4, cy: 8, scale: 0.8 };
const wire = (alias = 'Trigger', targetKey = b.key, kind: RememberedAssignment['kind'] = 'action') =>
  ({ kind, ownerKey: a.key, alias, targetKey, endpoint: 'Endpoint' });
const cards = (...items: ReturnType<typeof card>[]) => new Map(items.map((row) => [row.key, row]));
const assignments = (...rows: RememberedAssignment[]) => new Map(rows.map((row) => [assignmentKey(row), row]));
const rev = (read: RememberedRead) => {
  if (read.revision === undefined) throw new Error('Expected readable revision');
  return read.revision;
};
const noGraph = () => buildLocalGraph({ locals: [] });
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
  const fixed = new TextEncoder().encode(JSON.stringify({ revision: 1, time: Date.now(), positions: [['', row]] })).byteLength;
  const boundary = 128 * 1024 - fixed;
  for (const key of ['a'.repeat(boundary), 'ü'.repeat(Math.floor(boundary / 2)) + 'a'.repeat(boundary % 2)]) {
    expect(fitsRememberedEditJournal(1, { cards: new Map([[key, row]]) })).toBe(true);
    expect(fitsRememberedEditJournal(1, { cards: new Map([[`${key}a`, row]]) })).toBe(false);
  }
  const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
  try { expect(journal.checkpoint(1, { cards: new Map([[a.key, row]]) })).toBe('unavailable'); }
  finally { denied.mockRestore(); }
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
  const pairs = new LocalWirePairs();
  for (const batch of [first, second]) {
    for (const row of batch.cards) nodes.set(row.id, row);
    for (const row of batch.wires) pairs.add(row.edge!);
    expect(() => pairs.update(batch.wires.map(({ id }) => id), nodes)).not.toThrow();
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

  it('migrates exact v1 renderer IDs to logical pending placements once and never recreates them after clear', async () => {
    const raw = JSON.stringify({ version: 1, cards: [[localCardId(JSON.stringify(['node', a.key])), 8, 20, true]], camera });
    const readLegacy = vi.fn(() => raw);
    const adapter = createMemoryRememberedAdapter();
    const tab = new RememberedMapStore(scope, adapter, readLegacy);
    expect(await tab.read()).toMatchObject({ revision: 1, layout: { cards: new Map([[a.key, pin(8)]]), camera },
      observations: { cards: [], assignments: [] } });
    expect(await tab.clear(1)).toEqual({ status: 'committed', revision: 2 });
    expect(await new RememberedMapStore(scope, adapter, readLegacy).read()).toMatchObject({ revision: 2, layout: { cards: new Map() } });
    expect(readLegacy).toHaveBeenCalledTimes(1);
  });

  it('never migrates truncated, duplicate or malformed v1 layouts; quota failure leaves legacy available', async () => {
    const id = localCardId(JSON.stringify(['node', a.key]));
    const old = [id, 1, 20, true];
    const adapter = createMemoryRememberedAdapter();
    for (const rows of [[old, old], [old, ['n-empty', 1, 20, true]], [old, [id, 1e8, 20, false]]]) {
      const store = new RememberedMapStore(scope, adapter, () => JSON.stringify({ version: 1, cards: rows }));
      expect(await store.read()).toMatchObject({ revision: 0, warnings: [{ section: 'migration', code: 'invalid' }] });
    }
    const raw = JSON.stringify({ version: 1, cards: [old] });
    const failing: RememberedAdapter = { read: adapter.read, write: vi.fn(adapter.write).mockRejectedValueOnce(new RememberedAdapterError('quota')) };
    const migration = new RememberedMapStore(scope, failing, () => raw);
    const warnings = await migration.read();
    expect(warnings).toMatchObject({ revision: 0, layout: { cards: new Map([[a.key, pin(1)]]) }, warnings: [{ section: 'migration', code: 'quota' }] });
    expect(rev(await new RememberedMapStore(scope, adapter).read())).toBe(0);
    expect(await migration.commit(0, { positions: new Map([[b.key, pin(3)]]) })).toMatchObject({ status: 'committed' });
    expect((await new RememberedMapStore(scope, adapter).read()).layout?.cards).toEqual(new Map([[a.key, pin(1)], [b.key, pin(3)]]));
  });

  it('retries migration only when a CAS winner wrote unrelated observations', async () => {
    const adapter = createMemoryRememberedAdapter();
    const other = new RememberedMapStore(scope, adapter);
    await other.read();
    const racing: RememberedAdapter = { read: adapter.read, write: vi.fn(adapter.write).mockImplementationOnce(async (...args) => {
      expect(await other.commit(0, { cards: cards(b) })).toMatchObject({ status: 'committed' });
      return adapter.write(...args);
    }) };
    const raw = JSON.stringify({ version: 1, cards: [[localCardId(JSON.stringify(['node', a.key])), 5, 20, true]], camera });
    expect(await new RememberedMapStore(scope, racing, () => raw).read()).toMatchObject({ revision: 2, warnings: [],
      layout: { cards: new Map([[a.key, pin(5)]]), camera }, observations: { cards: [b], assignments: [] } });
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
    expect(await stale.commit(1, { cards: cards(b) })).toEqual({ status: 'committed', revision: 1 }); // stale replay writes nothing
    expect(await stale.commit(1, { cards: cards({ ...b, lastSeenAt: 8 }) })).toEqual({ status: 'conflict' });
    expect(await store.read()).toMatchObject({ layout: { cards: new Map([[a.key, pin(2)]]) }, observations: { cards: [a, c], assignments: [unrelated] } });
    expect(await store.commit(2, { cards: cards({ ...b, lastSeenAt: 9 }) })).toMatchObject({ status: 'committed' });
  });
});

describe('live evidence and history overlay', () => {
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

  it('preserves newer unrelated pins and camera staged while the import transaction is open', async () => {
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
    expect((await store.read()).layout).toEqual({ cards: new Map([[a.key, pin(3)], [b.key, pin(5)]]), camera: { ...camera, cx: 42 } });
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

  it('does not create or advance metadata on background no-ops, but explicit operations still check CAS', async () => {
    const adapter = createMemoryRememberedAdapter();
    const write = vi.spyOn(adapter, 'write');
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    expect(await store.commit(0, { positions: new Map([[a.key, null]]), camera: null })).toEqual({ status: 'committed', revision: 0 });
    expect(write).not.toHaveBeenCalled();
    const stale = new RememberedMapStore(scope, adapter);
    await stale.read();
    expect(await store.clear(0)).toEqual({ status: 'committed', revision: 1 });
    expect(await stale.commit(0, { cards: new Map() })).toEqual({ status: 'committed', revision: 0 });
    expect(write).toHaveBeenCalledTimes(1);
    expect(await stale.mergeLayout(0, { cards: new Map() })).toEqual({ status: 'conflict' });
  });
});

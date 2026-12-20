import { afterEach, describe, expect, it, vi } from 'vitest';
import { AREA_COLOURS, decodeLayoutArea, MAX_LAYOUT_AREAS, newAreaId, type LayoutArea } from '../src/experiments/konva-canvas/layout-area';
import { RememberedEditJournal } from '../src/experiments/konva-canvas/remembered-edit-journal';
import * as adapterModule from '../src/experiments/konva-canvas/remembered-map-adapter';
import { createMemoryRememberedAdapter, REMEMBERED_DB_VERSION, RememberedAdapterError, type RememberedRawChange } from '../src/experiments/konva-canvas/remembered-map-adapter';
import { RememberedMapStore, previewCacheFromRead, readExistingRememberedLayout } from '../src/experiments/konva-canvas/remembered-map-store';
import { RememberedMapWriter } from '../src/experiments/konva-canvas/remembered-map-writer';
import { rememberedMapScope, REMEMBERED_MAP_LIMITS, scopeKeyFor } from '../src/experiments/konva-canvas/remembered-storage-schema';
import { RememberedViewState } from '../src/experiments/konva-canvas/remembered-view-state';

const scope = rememberedMapScope('/topology-canvas.html');
const scopeKey = scopeKeyFor(scope);
const a: LayoutArea = { id: 'area-a', label: 'Assembly', colour: 'slate', x: 50, y: -40, width: 80, height: 48 };
const b: LayoutArea = { ...a, id: 'area-b', colour: 'teal' }; // Duplicate labels and overlaps are valid.
const areas = (...rows: LayoutArea[]) => new Map(rows.map(row => [row.id, row]));
const node = { key: 'simple:fixture', name: 'Fixture', lastSeenAt: 17 };
const point = { x: 20, y: 12, pinned: true };
const positions = new Map([[node.key, point]]);
const camera = { cx: 3, cy: -6, scale: 0.5 };
const deletedA = new Map([[a.id, null]]);

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('layout area validation', () => {
  it('accepts exact palette and world boundaries, returns an owned immutable row', () => {
    expect(AREA_COLOURS).toEqual(['slate', 'blue', 'teal', 'green', 'amber', 'red', 'violet', 'rose']);
    for (const colour of AREA_COLOURS) {
      const value = { ...a, colour, label: 'العربية 👩‍🏭 <Area>', x: -1_000_000, y: 999_952, width: 2_000_000 };
      const decoded = decodeLayoutArea(value);
      expect(decoded).toEqual(value);
      expect(decoded).not.toBe(value);
      expect(Object.isFrozen(decoded)).toBe(true);
    }
    for (const patch of [
      { id: '' }, { id: 'a\n' }, { id: 'a/2' }, { id: 'a'.repeat(65) },
      { label: '' }, { label: '  ' }, { label: ' A' }, { label: 'a '.repeat(65) }, { label: '\uD800' },
      { label: 'A\x7fB' }, { label: 'A\nB' }, { label: 'A\u2028B' }, { label: 'A\u202eB' },
      { colour: 'navy' }, { width: 79 }, { height: 47.999 }, { width: NaN }, { height: Infinity },
      { x: -1_000_001 }, { y: NaN }, { x: 999_921 }, { y: 999_953 }, { unknown: true }
    ]) expect(decodeLayoutArea({ ...a, ...patch })).toBeUndefined();
  });

  it('generates a stable-format random ID without secure-context randomUUID', () => {
    const random = vi.spyOn(crypto, 'getRandomValues');
    const ids = Array.from({ length: 10 }, newAreaId);
    expect(random).toHaveBeenCalledTimes(10);
    expect(new Set(ids).size).toBe(10);
    expect(ids.every(id => /^[0-9a-f]{32}$/u.test(id) && decodeLayoutArea({ ...a, id }))).toBe(true);
  });
});

describe('area storage', () => {
  it('preserves a v2 baseline; fences stale tabs when area rows first commit; leaves other scopes and observations alone', async () => {
    const adapter = createMemoryRememberedAdapter();
    const oldMeta = '{"version":2,"revision":7,"hasLayout":true}';
    const baseline: RememberedRawChange = { expectedMeta: undefined, meta: oldMeta, rows: [
      ['layout', node.key, JSON.stringify(point)], ['layout', '', JSON.stringify(camera)], ['cards', node.key, JSON.stringify(node)]
    ] };
    await adapter.write(scopeKey, baseline);
    const otherKey = scopeKeyFor(rememberedMapScope('/other/topology-canvas.html'));
    await adapter.write(otherKey, baseline);
    const store = new RememberedMapStore(scope, adapter);
    expect(await store.read()).toEqual({ revision: 7, warnings: [], layout: { cards: positions, camera }, observations: { cards: [node], assignments: [] } });
    expect(await store.commitLayout(7, { areas: areas(a) })).toEqual({ status: 'committed', revision: 8 });
    // A v2 writer would only Clear known tables and must fail its metadata CAS.
    expect(await adapter.write(scopeKey, { expectedMeta: oldMeta, meta: '{"version":2,"revision":8,"hasLayout":true}', rows: [], reset: ['layout', 'cards'] })).toBe('conflict');
    expect(REMEMBERED_DB_VERSION).toBe(2);
    expect((await adapter.read(scopeKey)).meta).toBe('{"version":3,"revision":8,"hasLayout":true}');
    expect((await adapter.read(otherKey)).meta).toBe(oldMeta);
    expect(await store.forget(8, { key: node.key, check: () => true })).toEqual({ status: 'committed', revision: 9 });
    const saved = await store.read();
    expect(saved.layout).toEqual({ cards: new Map(), camera, areas: areas(a) });
    expect(saved.observations?.cards).toEqual([]);
    expect(await store.clear(9)).toEqual({ status: 'committed', revision: 10 });
    expect((await adapter.read(scopeKey)).meta).toBe('{"version":2,"revision":10,"hasLayout":true}');
    expect((await store.read()).layout).toEqual({ cards: new Map() });
  });

  it('merges by ID, never deletes by omission and keeps the CAS check on a no-op', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter), stale = new RememberedMapStore(scope, adapter);
    await store.read();
    const empty = { cards: new Map(), areas: areas() };
    expect(await store.mergeLayout(0, empty)).toEqual({ status: 'committed', revision: 0 });
    expect((await adapter.read(scopeKey)).meta).toBeUndefined();
    expect(await store.mergeLayout(0, { ...empty, areas: areas(a, b) })).toEqual({ status: 'committed', revision: 1 });
    expect(previewCacheFromRead(await store.read())).toEqual({ layout: { cards: new Map(), areas: areas(a, b) }, observations: { cards: [], assignments: [] } });
    const updated = { ...a, label: 'New label' };
    const imported = { ...empty, areas: areas(updated) };
    await stale.read();
    expect(await store.mergeLayout(1, imported)).toEqual({ status: 'committed', revision: 2 });
    expect(await stale.mergeLayout(1, { ...empty, areas: areas(a) })).toEqual({ status: 'conflict' });
    expect(await store.mergeLayout(2, empty)).toEqual({ status: 'committed', revision: 2 });
    expect(await store.mergeLayout(2, imported)).toEqual({ status: 'committed', revision: 2 });
    expect((await store.read()).layout?.areas).toEqual(areas(updated, b));
    expect(await store.commitLayout(2, { areas: deletedA })).toEqual({ status: 'committed', revision: 3 });
    expect((await store.read()).layout?.areas).toEqual(areas(b));
    expect(await store.commitLayout(3, { areas: new Map([[b.id, null]]) })).toEqual({ status: 'committed', revision: 4 });
    expect((await adapter.read(scopeKey)).meta).toBe('{"version":2,"revision":4,"hasLayout":true}');
  });

  it('rejects invalid keys, count and UTF-8 bytes atomically without changing cards or camera', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    const make = (count: number, label: string, prefix = '') =>
      areas(...Array.from({ length: count }, (_, i) => ({ ...a, id: prefix + i, label })));
    const full = make(MAX_LAYOUT_AREAS, 'Assembly');
    expect(await store.mergeLayout(0, { cards: positions, areas: full })).toEqual({ status: 'committed', revision: 1 });
    const changed = { cards: new Map([[node.key, { ...point, x: 70 }]]), camera };
    expect(await store.mergeLayout(1, { ...changed, areas: areas(a) })).toEqual({ status: 'failed', warning: { section: 'areas', code: 'limit' } });
    expect(await store.mergeLayout(1, { ...changed, areas: new Map([['0', a]]) })).toEqual({ status: 'failed', warning: { section: 'areas', code: 'invalid' } });
    const replacement = new Map<string, LayoutArea | null>([...Array.from(full.keys(), id => [id, null] as const),
      ...make(MAX_LAYOUT_AREAS, '界'.repeat(128), 'w'.repeat(61))]);
    expect(await store.commitLayout(1, { ...changed, positions: changed.cards, areas: replacement })).toEqual({ status: 'failed', warning: { section: 'areas', code: 'limit' } });
    expect(await store.read()).toMatchObject({ revision: 1, layout: { areas: full, cards: positions } });
    expect((await store.read()).layout?.camera).toBeUndefined();
  });

  it('quarantines corrupt area bytes without rewriting or erasing any rows', async () => {
    const adapter = createMemoryRememberedAdapter();
    const meta = '{"version":3,"revision":7,"hasLayout":true}';
    const rawArea = JSON.stringify({ ...b, width: 12 });
    await adapter.write(scopeKey, { expectedMeta: undefined, meta, rows: [
      ['areas', b.id, rawArea], ['areas', a.id, JSON.stringify(a)], ['layout', node.key, JSON.stringify(point)]
    ] });
    const store = new RememberedMapStore(scope, adapter);
    const read = await store.read();
    expect(read.warnings).toEqual([{ section: 'areas', code: 'invalid' }]);
    expect(read.layout).toEqual({ cards: positions });
    expect(await store.commitLayout(7, { areas: areas(b), camera })).toEqual({ status: 'failed', warning: { section: 'areas', code: 'invalid' } });
    expect(await store.commitLayout(7, { camera })).toEqual({ status: 'committed', revision: 8 });
    expect((await adapter.read(scopeKey)).tables.areas).toEqual(new Map([[b.id, rawArea], [a.id, JSON.stringify(a)]]));
    expect((await adapter.read(scopeKey)).meta).toBe('{"version":3,"revision":8,"hasLayout":true}');
  });

  it('recovers the valid saved layout and canonical area peers without writing or clearing quarantine', async () => {
    const adapter = createMemoryRememberedAdapter();
    const meta = '{"version":3,"revision":7,"hasLayout":true}';
    await adapter.write(scopeKey, { expectedMeta: undefined, meta, rows: [
      ['areas', b.id, JSON.stringify({ ...b, width: 12 })], ['areas', a.id, JSON.stringify(a)],
      ['layout', node.key, JSON.stringify(point)], ['layout', '', JSON.stringify(camera)],
      ['sizes', node.key, '{"mode":"expand"}']
    ] });
    const before = await adapter.read(scopeKey);
    const readExistingLayout = vi.fn().mockResolvedValue({ meta: before.meta, rows: before.tables.layout, extras: before.tables });
    const write = vi.spyOn(adapter, 'write');
    vi.spyOn(adapterModule, 'createIndexedDbRememberedAdapter').mockReturnValue({ ...adapter, readExistingLayout });
    const signal = new AbortController().signal;
    expect(await readExistingRememberedLayout(scope.pathname, signal)).toEqual({ cards: positions, camera, areas: areas(a),
      sizes: new Map([[node.key, { mode: 'expand' }]]), partialRecovery: 'invalid-areas' });
    expect(readExistingLayout).toHaveBeenCalledExactlyOnceWith(scopeKey, signal);
    expect(write).not.toHaveBeenCalled();
    expect(await adapter.read(scopeKey)).toEqual(before);
    const reread = await new RememberedMapStore(scope, adapter).read();
    expect(reread.warnings).toEqual([{ section: 'areas', code: 'invalid' }]);
    expect(reread.layout?.areas).toBeUndefined();
  });

  it.each([
    { version: 2, rawAreas: new Map(), partial: false },
    { version: 2, rawAreas: new Map([[a.id, JSON.stringify(a)]]), partial: true },
    { version: 3, rawAreas: null, partial: true }
  ])('exports readable layout with appropriate recovery status for v$version (partial: $partial)', async ({ version, rawAreas, partial }) => {
    const adapter = createMemoryRememberedAdapter();
    const { tables } = await adapter.read(scopeKey);
    const meta = JSON.stringify({ version, revision: 7, hasLayout: true });
    const readExistingLayout = vi.fn().mockResolvedValue({ meta, rows: new Map([[node.key, JSON.stringify(point)]]),
      extras: { ...tables, areas: rawAreas } });
    vi.spyOn(adapterModule, 'createIndexedDbRememberedAdapter').mockReturnValue({ ...adapter, readExistingLayout });
    expect(await readExistingRememberedLayout(scope.pathname)).toEqual({ cards: positions, ...(partial ? { partialRecovery: 'invalid-areas' } : {}) });
  });

  it('keeps current areas on a quota fault, retries, and reloads acknowledged edits immediately', async () => {
    const adapter = createMemoryRememberedAdapter();
    const view = new RememberedViewState();
    const signal = new AbortController().signal;
    const delta = { areas: areas(a), camera };
    expect(view.operatorLayoutSettled(delta)).toBe(false);
    view.publishLayout(delta, true);
    expect(view.areas.size).toBe(0);
    await view.read(signal, adapter);
    expect(view.needsLayoutTransaction(delta)).toBe(true);
    expect(view.operatorLayoutSettled(delta)).toBe(false);
    const write = vi.spyOn(adapter, 'write').mockRejectedValueOnce(new RememberedAdapterError('quota'));
    expect(await view.commitLayout(delta, () => true)).toMatchObject({ status: 'failed', warning: { code: 'quota' } });
    expect(view.areas.size).toBe(0);
    expect(view.camera).toBeUndefined();
    expect(await view.commitLayout(delta, () => false)).toEqual({ status: 'obsolete' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(await view.commitLayout(delta, () => true)).toEqual({ status: 'committed', revision: 1 });
    view.publishLayout(delta, false);
    expect(view.snapshot().areas).toEqual(areas(a));
    view.dispose();
    const remounted = new RememberedViewState();
    await remounted.read(signal, adapter);
    const version = remounted.version;
    expect(await remounted.apply(version, { cards: new Map(), areas: areas(a), camera })).toEqual({ status: 'committed', revision: 1 });
    expect(remounted.version).toBe(version);
    expect(remounted.areas).toEqual(areas(a));
    expect(remounted.camera).toEqual(camera);
    remounted.publishLayout({ areas: deletedA }, true);
    expect(remounted.snapshot().areas).toBeUndefined();
    const verifier = new RememberedMapStore(rememberedMapScope(location.pathname), adapter);
    expect((await verifier.read()).layout?.areas).toEqual(areas(a));
    remounted.dispose();
  });

  it.each(['count', 'UTF-8 byte'] as const)('rejects a temporary area edit over the %s limit without changing the layout', async limit => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(rememberedMapScope(location.pathname), adapter);
    const row = limit === 'count' ? a : { ...a, id: 'x'.repeat(64), label: '界'.repeat(128) };
    const rowBytes = adapterModule.rememberedRowBytes(row.id, JSON.stringify(row));
    const count = limit === 'count' ? MAX_LAYOUT_AREAS : Math.floor(REMEMBERED_MAP_LIMITS.areaBytes / rowBytes);
    if (limit !== 'count') expect(count).toBeLessThan(MAX_LAYOUT_AREAS);
    const full = areas(...Array.from({ length: count }, (_, i) => ({ ...row, id: i.toString().padStart(row.id.length, '0') })));
    await store.read();
    expect(await store.commitLayout(0, { areas: full })).toEqual({ status: 'committed', revision: 1 });
    const view = new RememberedViewState();
    try {
      await view.read(new AbortController().signal, adapter);
      const version = view.version;
      const delta = { areas: areas(row), camera };
      const failure = { status: 'failed', warning: { section: 'areas', code: 'limit' } };
      expect(view.validateTemporaryLayout(delta)).toEqual(failure);
      expect(view.publishLayout(delta, true)).toEqual(failure);
      expect(view.version).toBe(version);
      expect(view.temporaryLayout).toBe(false);
      expect(view.areas).toEqual(full);
      expect(view.camera).toBeUndefined();

      // Free one slot and recover the same valid edit without writing to disk.
      const deleteOne = { areas: new Map([[full.keys().next().value!, null]]) };
      expect(view.publishLayout(deleteOne, true)).toEqual({ status: 'published' });
      expect(view.validateTemporaryLayout(delta)).toEqual({ status: 'temporary' });
      expect(view.publishLayout(delta, true)).toEqual({ status: 'published' });
      expect(view.areas.get(row.id)).toEqual(row);
      expect(view.temporaryLayout).toBe(true);
      expect(await store.read()).toMatchObject({ revision: 1, layout: { areas: full } });
    } finally { view.dispose(); }
  });

  it('replays only unconsumed area intents after reload and does not adopt another tab’s revision', async () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as PerformanceNavigationTiming]);
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(rememberedMapScope(location.pathname), adapter);
    await store.read();
    const captured = { areas: areas(a) };
    const receipt = 'a'.repeat(32);
    const guard = { receipt, check: () => true };
    const pending = { areas: new Map<string, LayoutArea | null>([[a.id, null], [b.id, b]]) };
    const journal = new RememberedEditJournal();
    expect(journal.checkpointDelta(0, pending, { receipt, consumed: captured })).toBe('protected');
    expect(await store.commit(0, captured, guard)).toEqual({ status: 'committed', revision: 1 });
    const view = new RememberedViewState();
    await view.read(new AbortController().signal, adapter);
    expect(view.areas).toEqual(areas(b));
    // The recovered writer handles both deletes and inserts, even when folded into a save-first command.
    expect(await view.commitLayout({ camera }, () => true)).toEqual({ status: 'committed', revision: 2 });
    view.dispose();
    expect((await store.read()).layout).toEqual({ cards: new Map(), camera, areas: areas(b) });
    expect(journal.checkpointDelta(2, pending, { receipt, consumed: pending })).toBe('protected');
    expect(new RememberedEditJournal().recoverDelta(3, 'b'.repeat(32))).toBeUndefined();
  });

  it('keeps unrelated staged areas and does not invalidate scan ownership for an area-only import', async () => {
    const adapter = createMemoryRememberedAdapter();
    const store = new RememberedMapStore(scope, adapter);
    await store.read();
    const writer = new RememberedMapWriter(store, 0, vi.fn());
    const oldEpoch = writer.source.capture();
    expect(writer.stage(oldEpoch, { areas: areas(a, b) })).toBe(true);
    const replacement = { ...a, label: 'Replacement' };
    const imported = { cards: new Map(), areas: areas(replacement) };
    expect(await writer.mergeLayout(0, imported)).toEqual({ status: 'committed', revision: 1 });
    expect(writer.source.capture()).toBe(oldEpoch);
    expect(await writer.mergeLayout(1, imported)).toEqual({ status: 'committed', revision: 1 });
    expect(writer.source.capture()).toBe(oldEpoch);
    writer.dispose();
    expect((await store.read()).layout?.areas).toEqual(areas(replacement, b));
  });
});

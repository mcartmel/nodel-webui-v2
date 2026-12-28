import { expect, it, vi } from 'vitest';
import { declaredBindings } from '../src/experiments/konva-canvas/declared-bindings';
import { buildLocalGraph, localGraphBindingId, localNodeKey, prepareRemoteOwnerInspection, type LocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { rememberedOwnerEvidence } from '../src/experiments/konva-canvas/remembered-map-evidence';
import { assignmentKey, type RememberedAssignment } from '../src/experiments/konva-canvas/remembered-map-model';
import { RememberedOverlay } from '../src/experiments/konva-canvas/remembered-map-overlay';
import { graphIdForKey, rememberedEdgeId, RememberedProjection } from '../src/experiments/konva-canvas/remembered-projection';
import { RememberedViewState } from '../src/experiments/konva-canvas/remembered-view-state';
import type { RemoteEnrichmentBatch } from '../src/experiments/konva-canvas/remote-enrichment';

const card = (name: string, lastSeenAt = 10) => ({ key: localNodeKey(name), name, lastSeenAt });
const a = card('Alpha'), b = card('Beta'), c = card('Charlie'), d = card('Delta');
const wire = (owner: typeof a, target: typeof a, alias: string, kind: RememberedAssignment['kind'] = 'action'): RememberedAssignment =>
  ({ ownerKey: owner.key, targetKey: target.key, alias, kind, endpoint: 'Endpoint' });
const edgeId = (row: RememberedAssignment) => rememberedEdgeId(assignmentKey(row));
const owner = (row: typeof a) => ({ id: graphIdForKey(row.key), key: row.key, name: row.name });
const place = () => ({ x: 0, y: 0 });

function refresh(input: Partial<RemoteEnrichmentBatch<LocalGraph>>): RemoteEnrichmentBatch<LocalGraph> {
  return { refresh: true, discoveries: [], results: [], paused: false,
    inventory: { coverage: 'HTTP advertisements only', state: 'complete', local: 'known', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
    counts: { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 }, ...input };
}

it.each(['startup', 'refresh'] as const)('removes schema-excluded wires from remembered %s while retaining an active unknown', phase => {
  const state = new RememberedViewState();
  const stage = vi.spyOn(state, 'stage');
  const project = new RememberedProjection(state, () => true);
  const active = wire(a, b, 'Active'), inactive = wire(a, b, 'Inactive'), cachedOnly = wire(a, b, 'Cached Only');
  project.observeHistory({ cards: [a, b], assignments: [active, inactive, cachedOnly] });
  expect(project.take(720, place).wires).toHaveLength(3);
  const graph = buildLocalGraph({ locals: [{ name: a.name, readState: 'read', actions: phase === 'refresh'
    ? [active, inactive].map(row => ({ alias: row.alias, node: b.name, endpoint: row.endpoint })) : [] }] });
  const result = { owner: owner(a), lookupState: 'found', source: 'local', issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(owner(a), declaredBindings({
      actions: { Active: { action: active.endpoint }, Inactive: { node: b.name, action: inactive.endpoint } }, events: {}
    }, { type: 'object', properties: { actions: { type: 'object', properties: {
      Active: { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } }
    } } } })) } as const;
  expect(result.outcome).toBe('partial');
  let cut;
  if (phase === 'startup') project.attach(graph, [rememberedOwnerEvidence(result)], 20);
  else {
    project.attach(graph, [], 10);
    project.take(720, place);
    cut = project.patch(refresh({ results: [result] }), 20);
    expect(graph.connections.get(localGraphBindingId(a.key, 'action', active.alias))?.historical).toBe(true);
    expect(graph.connections.has(localGraphBindingId(a.key, 'action', inactive.alias))).toBe(false);
  }
  expect(project.take(720, place, 8, 32, true, cut).wires).toEqual([{ id: edgeId(inactive) }, { id: edgeId(cachedOnly) }]);
  expect([...project.arrangementGraph().connections.values()].map(row => row.alias)).toEqual([active.alias]);
  expect(stage.mock.lastCall?.[0].assignments).toEqual(new Map([[assignmentKey(inactive), null], [assignmentKey(cachedOnly), null]]));
});

it('removes shared incident wires only once and preserves unrelated endpoint ports', () => {
  const forgotten = [wire(a, b, 'Connect'), wire(a, a, 'Loop'), wire(b, c, 'Share'), wire(c, b, 'Receive', 'event')];
  const kept = wire(d, c, 'Stay');
  const history = { cards: [a, b, c, d], assignments: [...forgotten, kept] };
  const overlay = new RememberedOverlay(history);
  const patch = overlay.forgetManyCommitted(new Set([a.key, b.key]));
  expect(patch.cards).toEqual(new Map([[a.key, null], [b.key, null]]));
  expect(patch.wires.map(change => change.op)).toEqual(forgotten.map(() => 'remove'));
  expect(patch.portsRemoved.filter(port => port.cardKey === c.key).map(port => port.kind)).toEqual(['remote-event']);
  expect([...overlay.portsFor(c.key)].map(port => port.kind)).toEqual(['local-action']);
  expect([...overlay.displayedWires].map(row => row.row)).toEqual([kept]);
  expect(patch.persist).toEqual({}); // The durable batch, not the overlay, deleted these rows.
  expect(overlay.addHistory(history).wires).toEqual([]);
});

it('fences a forget before deferred history, and does not restore incident wires on live rediscovery', () => {
  const state = new RememberedViewState();
  state.pending.set(a.key, { ...place(), pinned: false });
  const project = new RememberedProjection(state, () => true);
  const history = { cards: [a, b, c], assignments: [wire(a, b, 'Old'), wire(c, a, 'Listen', 'event'), wire(b, c, 'Second')] };
  project.observeFirstHistory(history, 1);
  expect(project.take(720, place).cards.map(row => row.logicalKey)).toEqual([a.key]);
  project.attach(buildLocalGraph({ locals: [] }), [], 20);

  expect(project.forgetMany(new Set([a.key, b.key]))).toEqual(new Set([a.key, b.key]));
  // Forget must not synchronously consume unrelated pending history.
  expect(project.take(720, place)).toEqual({ cards: [], wires: [] });
  expect(project.finishHistory()).toBe(true);
  expect(project.take(720, place).cards.map(row => row.logicalKey)).toEqual([c.key]);
  const cut = project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState: 'found' }, { owner: owner(b), lookupState: 'found' }] }), 30);
  project.observeHistory(history);
  const live = project.take(720, place, 8, 32, true, cut);
  expect(live.cards.map(row => row.logicalKey)).toEqual([a.key, b.key]);
  expect(live.cards.every(row => row.lastSeenAt === undefined && !row.ports.length)).toBe(true);
  expect(live.wires).toEqual([]);
  expect(project.take(720, place)).toEqual({ cards: [], wires: [] });
});

it('keeps a card promoted after commit, stages its current data once, and drops its old wires', () => {
  const state = new RememberedViewState();
  const stage = vi.spyOn(state, 'stage');
  const project = new RememberedProjection(state, () => true);
  const old = wire(a, b, 'Old'), fresh = wire(a, c, 'New');
  const history = { cards: [a, b, c], assignments: [old] };
  project.observeHistory(history);
  expect(project.take(720, place).wires.map(row => row.id)).toEqual([edgeId(old)]);
  const graph = buildLocalGraph({ locals: [{ name: a.name, readState: 'read' }, { name: c.name, readState: 'read' }] });
  project.attach(graph, [{ ownerKey: a.key, coverage: 'partial', assignments: [fresh] }], 30);
  expect(project.take(720, place).wires.map(row => row.id)).toEqual([edgeId(fresh)]);
  stage.mockClear();

  expect(project.forgetMany(new Set([a.key, b.key]))).toEqual(new Set([b.key]));
  expect(stage).toHaveBeenCalledExactlyOnceWith({ cards: new Map([[a.key, { ...a, lastSeenAt: 30 }]]), assignments: new Map([[assignmentKey(fresh), fresh]]) });
  expect(project.take(720, place).wires).toEqual([{ id: edgeId(old) }]);
  project.observeHistory(history);
  expect(project.take(720, place)).toEqual({ cards: [], wires: [] });
  expect([...project.arrangementGraph().connections.values()].map(row => row.alias)).toEqual(['New']);
});

it.each(['binding removed', 'owner withdrawn after failed inspection'] as const)('rediscovers a forgotten target only while its configured reference survives: %s', withdrawalKind => {
  const project = new RememberedProjection(new RememberedViewState(), () => true);
  project.attach(buildLocalGraph({ locals: [{ name: c.name, readState: 'read' }] }), [], 10);
  project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState: 'found' }] }), 20);
  project.take(720, place);
  project.patch(refresh({ retiredKeys: new Set([a.key]) }), 30);
  expect(project.take(720, place).cards).toMatchObject([{ logicalKey: a.key, lastSeenAt: 20 }]);
  expect(project.forgetMany(new Set([a.key]))).toEqual(new Set([a.key]));
  const cut = project.patch(refresh({ results: [{ owner: owner(c), lookupState: 'found', source: 'local', issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(owner(c), { actions: { Rediscovered: { node: a.name, action: 'Endpoint' } } }) }] }), 40);
  const live = project.take(720, place, 8, 32, true, cut);
  expect(live.cards.find(row => row.logicalKey === a.key)?.lastSeenAt).toBeUndefined();
  expect(live.cards.map(row => row.logicalKey)).toContain(a.key);
  expect(live.wires.map(row => row.edge?.bindingAlias)).toEqual(['Rediscovered']);

  const ownerWithdrawn = withdrawalKind === 'owner withdrawn after failed inspection';
  if (ownerWithdrawn) {
    const failure = project.patch(refresh({ finish: 'complete', results: [{ owner: owner(c), lookupState: 'found', source: 'local', issues: [], attempts: [],
      outcome: 'unsuccessful', reason: 'transport' }] }), 45);
    const failed = project.take(720, place, 8, 32, true, failure);
    expect(failed.wires).toMatchObject([{ id: live.wires[0]!.id, edge: { historical: true } }]);
    expect(failed.cards.find(row => row.logicalKey === a.key)?.lastSeenAt).toBeUndefined();
  }
  const withdrawal = project.patch(refresh(ownerWithdrawn
    ? { finish: 'complete', localSnapshot: { owners: [], inventory: { state: 'complete', discardedRows: 0 } } }
    : { finish: 'complete', results: [{ owner: owner(c), lookupState: 'found', source: 'local', issues: [], attempts: [],
      ...prepareRemoteOwnerInspection(owner(c), { actions: {}, events: {} }) }] }), 50);
  const retired = project.take(720, place, 8, 32, true, withdrawal);
  expect(retired.wires).toEqual(ownerWithdrawn ? [] : [{ id: live.wires[0]!.id }]);
  expect(retired.cards.find(row => row.logicalKey === a.key)).toMatchObject({ lastSeenAt: 40, ...(!ownerWithdrawn ? { ports: [] } : {}) });
  expect(project.forgetMany(new Set([a.key]))).toEqual(new Set([a.key]));
});

it.each(['absent', 'advertised', 'inspected', 'local'] as const)('waits for settled withdrawal and preserves independent evidence: %s', evidence => {
  const project = new RememberedProjection(new RememberedViewState(), () => true);
  const graph = buildLocalGraph({ locals: [{ name: c.name, readState: 'read' }, { name: d.name, readState: 'read' }] });
  project.attach(graph, [], 10);
  project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState: 'found' }] }), 20);
  project.patch(refresh({ retiredKeys: new Set([a.key]) }), 30);
  project.take(720, place);
  project.forget(a.key);
  const read = (source: typeof a, linked: boolean) => ({ owner: owner(source), lookupState: 'found' as const, source: 'local' as const, issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(owner(source), { actions: linked ? { Link: { node: a.name, action: 'Endpoint' } } : {}, events: {} }) });
  project.patch(refresh({ results: [read(c, true), read(d, true)] }), 40);
  project.take(720, place);
  const patch = (input: Partial<RemoteEnrichmentBatch<LocalGraph>>, at: number) => {
    const cut = project.patch(refresh(input), at);
    return project.take(720, place, 8, 32, true, cut).cards.find(row => row.logicalKey === a.key);
  };
  expect(patch({ finish: 'complete', results: [read(c, false)] }, 50)?.lastSeenAt).toBeUndefined();
  expect(patch({ results: [read(d, false)] }, 60)?.lastSeenAt).toBeUndefined();
  expect(patch({ finish: 'complete', inventory: { ...refresh({}).inventory, state: 'limited' } }, 70)).toBeUndefined();
  if (evidence === 'advertised') patch({ discoveries: [{ owner: owner(a), lookupState: 'blocked' }] }, 75);
  if (evidence === 'inspected') patch({ results: [{ ...read(a, false), source: 'remote' }] }, 75);
  if (evidence === 'local') patch({ localSnapshot: { owners: [{ name: a.name, key: 'alpha', localPathName: a.name, status: 'unread', reason: 'unfinished' }] } }, 75);
  const card = patch({ finish: 'complete' }, 80);
  if (evidence === 'absent') expect(card).toMatchObject({ lastSeenAt: 40 });
  else {
    expect(card?.lastSeenAt).toBeUndefined();
    expect(project.forgetMany(new Set([a.key]))).toEqual(new Set());
  }
});

it('releases superseded references in one cut without dropping protected or newly live cards', () => {
  const state = new RememberedViewState();
  const stage = vi.spyOn(state, 'stage');
  const project = new RememberedProjection(state, () => true);
  const history = { cards: [a, b, c, d], assignments: [wire(a, b, 'Old'), wire(c, d, 'Other')] };
  project.observeHistory(history);
  project.attach(buildLocalGraph({ locals: [{ name: c.name, readState: 'read' }] }), [], 20);
  project.take(720, place);
  stage.mockClear();

  const queued = new Set([a.key, b.key, d.key]);
  expect(project.forgetMany(queued, queued, 25)).toEqual(new Set());
  expect(project.take(720, place).wires).toHaveLength(2);
  expect(project.reconcileForgotten(key => queued.has(key))).toEqual(new Map());
  expect(stage).not.toHaveBeenCalled();

  // Only Beta reaches the accepted graph. The coordinator then releases the
  // queued references, including two whose isCurrent() rejected publication.
  const cut = project.patch(refresh({ results: [{ owner: owner(c), lookupState: 'found', source: 'local', issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(owner(c), { actions: { New: { node: b.name, action: 'Endpoint' } } }) }] }), 30);
  queued.clear();
  stage.mockClear();
  expect(project.reconcileForgotten(key => queued.has(key))).toEqual(new Map([[a.key, 25], [d.key, 25]]));
  expect(project.hasProvisionalRemovals).toBe(false);
  project.observeHistory(history);
  const live = project.take(720, place, 8, 32, true, cut);
  expect(live.cards.find(row => row.logicalKey === b.key)?.lastSeenAt).toBeUndefined();
  expect(live.wires.map(row => row.edge?.bindingAlias)).toEqual(['New']);
  expect([...project.arrangementGraph().nodes.keys()].sort()).toEqual([owner(b).id, owner(c).id].sort());
  expect(project.reconcileForgotten(() => false)).toEqual(new Map());
  expect(project.take(720, place)).toEqual({ cards: [], wires: [] });
  expect(stage).not.toHaveBeenCalled();
});

it('does not inherit a forgotten timestamp or remove a new observation retired before release', () => {
  const state = new RememberedViewState();
  const stage = vi.spyOn(state, 'stage');
  const project = new RememberedProjection(state, () => true);
  project.observeHistory({ cards: [card(a.name, 99)], assignments: [] });
  project.attach(buildLocalGraph({ locals: [] }), [], 10);
  project.take(720, place);
  project.forgetMany(new Set([a.key]), new Set([a.key]), 20);
  project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState: 'found' }] }), 30);
  project.patch(refresh({ retiredKeys: new Set([a.key]) }), 40);
  expect(project.reconcileForgotten(() => false)).toEqual(new Map());
  expect(project.take(720, place).cards).toMatchObject([{ logicalKey: a.key, lastSeenAt: 30 }]);
  expect(stage).toHaveBeenCalledExactlyOnceWith({ cards: new Map([[a.key, { ...a, lastSeenAt: 30 }]]), assignments: new Map() });
});

it('drops a retired graph row only after the last pending protection is gone and permits later rediscovery', () => {
  const state = new RememberedViewState();
  const stage = vi.spyOn(state, 'stage');
  const project = new RememberedProjection(state, () => true);
  project.attach(buildLocalGraph({ locals: [] }), [], 10);
  const discover = () => refresh({ discoveries: [{ owner: owner(a), lookupState: 'found' }] });
  project.patch(discover(), 15);
  project.take(720, place);
  project.patch(refresh({ retiredKeys: new Set([a.key]) }), 20);
  project.take(720, place);
  stage.mockClear();
  const held = new Set([a.key]);
  project.forgetMany(held, held, 25);
  expect(project.reconcileForgotten(() => true)).toEqual(new Map());
  expect(project.arrangementGraph().nodes.has(owner(a).id)).toBe(true);
  expect(project.reconcileForgotten(() => false)).toEqual(new Map([[a.key, 25]]));
  project.observeHistory({ cards: [a], assignments: [] });
  expect(project.arrangementGraph().nodes.size).toBe(0);
  expect(project.take(720, place)).toEqual({ cards: [], wires: [] });
  expect(stage).not.toHaveBeenCalled();
  project.patch(discover(), 40);
  expect(project.take(720, place).cards).toMatchObject([{ logicalKey: a.key }]);
  expect(stage).toHaveBeenCalledExactlyOnceWith({ cards: new Map([[a.key, { ...a, lastSeenAt: 40 }]]), assignments: new Map() });
});

it('lets a clean new advertisement republish a forgotten card even when address handling is limited', () => {
  const project = new RememberedProjection(new RememberedViewState(), () => true);
  project.attach(buildLocalGraph({ locals: [] }), [], 10);
  project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState: 'found' }] }), 20);
  project.take(720, place);
  project.patch(refresh({ retiredKeys: new Set([a.key]) }), 30);
  project.take(720, place);
  project.forget(a.key);

  const cut = project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState: 'invalid', addressLimited: true }] }), 40);
  const live = project.take(720, place, 8, 32, true, cut);
  expect(live.cards).toHaveLength(1);
  expect(live.cards[0]?.logicalKey).toBe(a.key);
  expect(live.cards[0]?.lastSeenAt).toBeUndefined();
});

it.each([
  ['found', 'Not inspected'], ['blocked', 'Remote route blocked'], ['invalid', 'Invalid discovery response'], ['no-route', 'No advertised route']
] as const)('preserves a queued %s advertisement without saving stale cards or wires', (lookupState, displayStatus) => {
  const state = new RememberedViewState();
  const stage = vi.spyOn(state, 'stage');
  const project = new RememberedProjection(state, () => true);
  const graph = buildLocalGraph({ locals: [{ name: c.name, readState: 'read' }] });
  const old = wire(a, c, 'Old');
  project.attach(graph, [], 10);
  project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState: 'found' }], results: [{
    owner: owner(a), lookupState: 'found', source: 'remote', issues: [], attempts: [],
    ...prepareRemoteOwnerInspection(owner(a), { actions: { Old: { node: c.name, action: old.endpoint } } })
  }] }), 20);
  expect(project.take(720, place).wires.map(row => row.id)).toEqual([edgeId(old)]);
  project.patch(refresh({ retiredKeys: new Set([a.key]) }), 30);
  expect(project.take(720, place).wires[0]?.edge?.historical).toBe(true);
  stage.mockClear();

  // An already-committed forget sees this pending publication before it is
  // allowed to drain; the mounted identity must survive without its history.
  const publish = () => project.patch(refresh({ discoveries: [{ owner: owner(a), lookupState }] }), 40);
  expect(project.forgetMany(new Set([a.key, b.key]), new Set([a.key]))).toEqual(new Set([b.key]));
  const stale = { cards: [{ ...a, lastSeenAt: 35 }, b, c], assignments: [old] };
  project.observeHistory(stale);
  const pruned = project.take(720, place);
  expect(pruned.cards.find(row => row.logicalKey === a.key)).toMatchObject({ lastSeenAt: 20, ports: [] });
  expect(pruned.wires).toEqual([{ id: edgeId(old) }]);
  expect(stage).not.toHaveBeenCalled();

  const cut = publish();
  expect(project.reconcileForgotten(() => false)).toEqual(new Map());
  expect(project.hasProvisionalRemovals).toBe(false);
  project.observeHistory(stale);
  const live = project.take(720, place, 8, 32, true, cut);
  const card = live.cards.find(row => row.logicalKey === a.key);
  expect(card).toMatchObject({ displayStatus, ports: [], hostKind: 'unknown' });
  expect(card?.lastSeenAt).toBeUndefined();
  expect(live.wires).toEqual([]);
  expect(stage).toHaveBeenCalledExactlyOnceWith({ cards: new Map([[a.key, { ...a, lastSeenAt: 40 }]]), assignments: new Map() });
});

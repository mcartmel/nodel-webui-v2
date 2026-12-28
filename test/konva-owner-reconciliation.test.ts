import type { NodelRemoteBindings } from '../src/api/nodel-types';
import { declaredBindings } from '../src/experiments/konva-canvas/declared-bindings';
import {
  applyRemoteEnrichmentResult, buildLocalGraph, localGraphBindingId, localGraphExactAssignment, localGraphNodeId,
  localGraphPortId, localNodeKey, prepareRemoteOwnerInspection, type LocalGraph, type LocalGraphConnection
} from '../src/experiments/konva-canvas/local-graph';
import { reconcileOwner, resultKey } from '../src/experiments/konva-canvas/owner-reconciliation';
import { applyPreviewOwnerResult } from '../src/experiments/konva-canvas/preview-coordinator';
import { createBindingAddressComparison } from '../src/experiments/konva-canvas/binding-address-comparison';
import type { RemoteCandidateSet } from '../src/experiments/konva-canvas/enrichment-transport';
import type { RemoteEnrichmentFailure, RemoteEnrichmentResult } from '../src/experiments/konva-canvas/remote-enrichment';

type Result = RemoteEnrichmentResult<LocalGraph>;
type Common = Pick<Result, 'hostEvidence' | 'issues' | 'attempts' | 'lookupState'>;
const owner = (name: string) => ({ name, key: localNodeKey(name), id: localGraphNodeId(localNodeKey(name)) });
const node = (graph: LocalGraph, name: string) => graph.nodes.get(owner(name).id)!;
const binding = (name: string, kind: 'action' | 'event', alias: string) => localGraphBindingId(owner(name).key, kind, alias);
const emptyPatch = { nodeIds: [], portIds: [], connectionIds: [], removedPortIds: new Set(), removedConnectionIds: new Set(), geometryChanged: false };

function read(name: string, bindings: NodelRemoteBindings, source: 'local' | 'remote' = 'local', overrides?: Partial<Common>) {
  const identity = owner(name);
  return { owner: identity, source, lookupState: 'found', issues: [], attempts: [], ...overrides,
    ...prepareRemoteOwnerInspection(identity, bindings) } satisfies Result;
}

function failed(name: string, reason: RemoteEnrichmentFailure, source: 'local' | 'remote' = 'local', overrides?: Partial<Common>): Result {
  return { owner: owner(name), outcome: 'unsuccessful', source, reason, lookupState: 'found', issues: [], attempts: [], ...overrides };
}

const seed = () => buildLocalGraph({ locals: [
  { name: 'A', readState: 'read', actions: [
    { alias: 'Start Up', node: 'B', endpoint: 'Run' }, { alias: 'Side', node: 'D', endpoint: 'Do' }
  ], events: [{ alias: 'Start Up', node: 'A', endpoint: 'Changed' }] },
  { name: 'Peer Owner', readState: 'read', actions: [{ alias: 'Own', node: 'B', endpoint: 'Run' }],
    events: [{ alias: 'Hear A', node: 'A', endpoint: 'Changed' }] }
] });

function expectCoherent(graph: LocalGraph) {
  const usedPorts = new Set<string>();
  for (const row of graph.connections.values()) {
    const from = graph.ports.get(row.fromPortId);
    const to = graph.ports.get(row.toPortId);
    expect(from && graph.nodes.has(from.nodeId)).toBe(true);
    expect(to && graph.nodes.has(to.nodeId)).toBe(true);
    expect((row.kind === 'action' ? from : to)?.nodeId).toBe(row.ownerId);
    expect((row.kind === 'action' ? from : to)?.kind).toBe(`remote-${row.kind}`);
    expect((row.kind === 'action' ? to : from)?.kind).toBe(`local-${row.kind}`);
    usedPorts.add(row.fromPortId);
    usedPorts.add(row.toPortId);
  }
  expect(new Set(graph.ports.keys())).toEqual(usedPorts);
}

describe('repeated owner reconciliation', () => {
  it('removes a schema-excluded wire on a partial read without removing declared unknowns', () => {
    const graph = seed();
    const malformed = binding('A', 'action', 'Start Up');
    const omitted = binding('A', 'action', 'Side');
    const inactive = binding('A', 'event', 'Start Up');
    const incoming = binding('Peer Owner', 'event', 'Hear A');
    const body = { actions: { 'Start Up': { node: '---', action: 'Run' } }, events: { Startup: { node: 'A', event: 'Changed' } } };
    const action = { type: 'object', properties: { node: { type: 'string' }, action: { type: 'string' } } };
    const schema = (actions: Record<string, unknown>) => ({ type: 'object', properties: { actions: { type: 'object', properties: actions } } });
    const current = read('A', declaredBindings(body, schema({ 'start-up': action, Side: action })));
    expect(current.outcome).toBe('partial');

    const withoutSchema = read('A', { actions: body.actions, events: {} });
    expect(resultKey(current)).not.toBe(resultKey(withoutSchema));
    expect(resultKey(current)).toBe(resultKey(read('A', declaredBindings(body, schema({ Side: action, Startup: action })))));
    expect(resultKey(current)).not.toBe(resultKey(read('A', declaredBindings(body, schema({ Startup: action })))));

    expect(reconcileOwner(graph, { ...current, issues: ['identity-conflict'] }).removedConnectionIds.size).toBe(0);
    expect(graph.connections.get(inactive)?.historical).toBe(true);
    const { toPortId: inactiveAlias, fromPortId: sharedEndpoint } = graph.connections.get(inactive)!;
    expect(reconcileOwner(graph, current)).toMatchObject({ removedConnectionIds: new Set([inactive]), removedPortIds: new Set([inactiveAlias]) });
    expect(graph.connections.has(inactive)).toBe(false);
    expect(graph.connections.get(malformed)?.historical).toBe(true);
    expect(graph.connections.get(omitted)?.historical).toBe(true);
    expect(graph.connections.get(incoming)?.historical).toBeUndefined();
    expect(graph.ports.has(sharedEndpoint)).toBe(true);
    expect(node(graph, 'A').inspectionState).toBe('partial');
    expectCoherent(graph);
    expect(reconcileOwner(graph, current)).toEqual(emptyPatch);
  });

  it('removes the old wire when a direct refresh leaves only the action name', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'A', readState: 'read', actions: [{ alias: 'Run', node: 'B', endpoint: 'Go' }], events: [] }] });
    const existing = binding('A', 'action', 'Run');
    const result = read('A', { actions: { Run: { action: 'Go' } }, events: {} });
    expect(result.outcome).toBe('read');
    expect(reconcileOwner(graph, result).removedConnectionIds).toEqual(new Set([existing]));
    expect(graph.connections.has(existing)).toBe(false);
    expectCoherent(graph);
  });

  it('marks agreeing canonical duplicates partial while retaining their safe positive assignment', () => {
    const result = read('A', { actions: { Run: { node: 'B', action: 'Go' }, 'R-un': { node: 'B', action: 'Go' } }, events: {} });
    expect(result.outcome).toBe('partial');
    expect(result.prepared.connections.size).toBe(1);
  });

  it.each(['Bad\tNode', 'Bad😀Node'])('marks unusable node-only names partial: %s', (target) => {
    expect(read('A', { actions: { Run: { node: target } }, events: {} }).outcome).toBe('partial');
  });

  it('keeps projection partial when an alias contains a stray opposite-kind endpoint', () => {
    const graph = seed();
    const existing = binding('A', 'action', 'Start Up');
    const result = read('A', { actions: { 'Start Up': { node: 'B', event: 'Changed' } }, events: {} });
    expect(result.outcome).toBe('partial');
    expect(reconcileOwner(graph, result).removedConnectionIds.size).toBe(0);
    expect(graph.connections.get(existing)?.historical).toBe(true);
  });

  it.each(['action', 'event'] as const)('selects an authoritative node-only response and clears only that %s wire', (kind) => {
    const graph = seed();
    const targetAlias = binding('A', kind, 'Start Up');
    const side = binding('A', 'action', 'Side');
    const otherKind = binding('A', kind === 'action' ? 'event' : 'action', 'Start Up');
    const candidates: RemoteCandidateSet = {
      ownerKey: owner('A').key, status: { state: 'ready' }, authoritative: true, issues: [],
      routes: ['https://one.test/nodes/A/REST/remote', 'https://two.test/nodes/A/REST/remote'].map((url) =>
        ({ url, origin: new URL(url).origin, host: new URL(url).host }))
    };
    const bindings: NodelRemoteBindings = kind === 'action'
      ? { actions: { 'Start Up': { node: 'B' }, Side: { node: 'D', action: 'Do' } }, events: { 'Start Up': { node: 'A', event: 'Changed' } } }
      : { actions: { 'Start Up': { node: 'B', action: 'Run' }, Side: { node: 'D', action: 'Do' } }, events: { 'Start Up': { node: 'A' } } };
    const comparison = createBindingAddressComparison({ candidates, pageOrigin: 'https://topology.test' });
    comparison.record(comparison.next()!, { kind: 'read', bindings });
    comparison.record(comparison.next()!, { kind: 'timeout' });
    const decision = comparison.decision();
    expect(decision).toMatchObject({ state: 'selected', reason: 'only-complete' });
    if (decision.state !== 'selected') throw new Error('Expected selected binding response');
    const result = read('A', decision.bindings);
    expect(result.outcome).toBe('read');
    const mutation = reconcileOwner(graph, result);
    expect(mutation.removedConnectionIds).toEqual(new Set([targetAlias]));
    expect(graph.connections.has(targetAlias)).toBe(false);
    expect(graph.connections.has(side)).toBe(true);
    expect(graph.connections.has(otherKind)).toBe(true);
    expectCoherent(graph);
  });

  it('retargets the stable canonical ID, removes unshared rows, and keeps cards and shared ports', () => {
    const graph = seed();
    const originalB = node(graph, 'B');
    const originalD = node(graph, 'D');
    const active = binding('A', 'action', 'Start Up');
    const self = binding('A', 'event', 'Start Up');
    const side = binding('A', 'action', 'Side');
    const oldShared = graph.connections.get(active)!.toPortId;
    const oldExclusive = graph.connections.get(side)!.toPortId;
    const oldSelfEndpoint = graph.connections.get(self)!.fromPortId;
    const result = read('A', { actions: { 'Start-Up': { node: 'C', action: 'Go' }, Side: {} } });
    const delta = reconcileOwner(graph, result);
    expect(delta).toMatchObject({ connectionIds: [active], removedConnectionIds: new Set([side, self]), geometryChanged: true });
    expect(delta.nodeIds).toEqual(expect.arrayContaining(['A', 'B', 'C', 'D'].map((name) => owner(name).id)));
    expect(delta.removedPortIds).toContain(oldExclusive);
    expect(delta.removedPortIds).not.toContain(oldShared);
    expect(delta.removedPortIds).not.toContain(oldSelfEndpoint);
    expect(graph.nodes.get(originalB.id)).toBe(originalB);
    expect(graph.nodes.get(originalD.id)).toBe(originalD);
    expect(graph.ports.get(graph.connections.get(active)!.toPortId)?.nodeId).toBe(owner('C').id);
    expect(node(graph, 'A').bindingCounts).toEqual({ set: 1, total: 2 });
    expectCoherent(graph);
    expect(reconcileOwner(graph, read('A', { actions: { Side: {}, 'Start-Up': { node: 'C', action: 'Go' } } }))).toEqual(emptyPatch);

    const removedFinal = reconcileOwner(graph, read('A', {}));
    expect(removedFinal.removedConnectionIds).toEqual(new Set([active]));
    expect(node(graph, 'C')).toBeDefined();
    expect(node(graph, 'A').bindingCounts).toEqual({ set: 0, total: 0 });
    expectCoherent(graph);
  });

  it('preserves unconfirmed aliases after partial and failed reads, confirms only recovered owners', () => {
    const graph = seed();
    const active = binding('A', 'action', 'Start Up');
    const side = binding('A', 'action', 'Side');
    const self = binding('A', 'event', 'Start Up');
    const incoming = binding('Peer Owner', 'event', 'Hear A');
    const partial = read('A', { actions: {
      'Start Up': { node: 'C', action: 'Go' }, Side: { node: 'D', action: 'Do' }, 'S-ide': { node: 'Other', action: 'No' },
      '---': { node: 'Unknown', action: 'Action' }
    } });
    expect(partial.outcome).toBe('partial');
    const mutation = reconcileOwner(graph, partial);
    expect(mutation.removedConnectionIds.size).toBe(0);
    expect(mutation.connectionIds).toEqual(expect.arrayContaining([active, side, self]));
    expect(graph.connections.get(side)?.historical).toBe(true);
    expect(graph.connections.get(self)?.historical).toBe(true);
    expect(graph.connections.get(active)?.historical).toBeUndefined();
    expect(graph.connections.get(incoming)?.historical).toBeUndefined();
    expect(node(graph, 'A')).toMatchObject({ bindingsRead: 'partial', inspectionState: 'partial', inspectionKey: 'partial' });
    expect(node(graph, 'Other')).toBeUndefined();
    expect(graph.conflicts).toMatchObject([{ ownerId: owner('A').id, rows: 2 }]);
    expect(graph.incompleteAssignments).toBe(1);
    expect(reconcileOwner(graph, partial)).toEqual(emptyPatch);
    expect(graph.incompleteAssignments).toBe(1);

    const outage = failed('A', 'timeout');
    expect(reconcileOwner(graph, outage)).toMatchObject({ connectionIds: [active], geometryChanged: false });
    expect(reconcileOwner(graph, outage)).toEqual(emptyPatch);
    expect(node(graph, 'A')).toMatchObject({ bindingsRead: 'unread', localReadFailure: 'unreachable', inspectionKey: 'unreachable' });
    expect(graph.connections.get(active)?.historical).toBe(true);
    expect(graph.connections.get(incoming)?.historical).toBeUndefined();

    const recovery = read('A', { actions: { 'Start Up': { node: 'C', action: 'Go' } },
      events: { 'Start Up': { node: 'A', event: 'Changed' } } });
    expect(reconcileOwner(graph, recovery)).toMatchObject({ connectionIds: [active, self], removedConnectionIds: new Set([side]) });
    expect(node(graph, 'A')).toMatchObject({ bindingsRead: 'read', inspectionState: 'read' });
    expect(node(graph, 'A').localReadFailure).toBeUndefined();
    expect(node(graph, 'A').inspectionKey).toBeUndefined();
    expect(graph.connections.get(active)?.historical).toBeUndefined();
    expect(graph.connections.get(self)?.historical).toBeUndefined();
    expect(graph.incompleteAssignments).toBe(0);
    expect(graph.conflicts).toEqual([]);
    expectCoherent(graph);
  });

  it('only replaces diagnostics belonging to the renewed owner', () => {
    const invalid = [{ alias: '---', node: 'B', endpoint: 'Run' }];
    const conflict = [{ alias: 'Set Up', node: 'B', endpoint: 'Run' }, { alias: 'Set-Up', node: 'C', endpoint: 'Go' }];
    const graph = buildLocalGraph({ locals: ['A', 'D', 'E'].map(name => ({ name, readState: 'read', actions: [...invalid, ...conflict] })) });
    expect(graph.incompleteAssignments).toBe(3);
    reconcileOwner(graph, read('A', {}));
    expect(graph.incompleteAssignments).toBe(2);
    expect(new Set(graph.conflicts.map(({ ownerId }) => ownerId))).toEqual(new Set([owner('D').id, owner('E').id]));
    reconcileOwner(graph, read('D', {}));
    expect(graph.incompleteAssignments).toBe(1);
    const appendix = read('A', { actions: { 'Set Up': { node: 'B', action: 'Run' }, 'Set-Up': { node: 'C', action: 'Go' } } });
    applyRemoteEnrichmentResult(graph, appendix);
    expect(new Set(graph.conflicts.map(({ ownerId }) => ownerId))).toEqual(new Set([owner('A').id, owner('E').id]));
    reconcileOwner(graph, read('E', {}));
    reconcileOwner(graph, read('A', {}));
    expect(graph.incompleteAssignments).toBe(0);
    expect(graph.conflicts).toEqual([]);
  });

  it('never infers deletion from route conflict, missing prepared owner or invalid references', () => {
    const graph = seed();
    const active = binding('A', 'action', 'Start Up');
    const side = binding('A', 'action', 'Side');
    const conflict = read('A', { actions: { 'Start Up': { node: 'C', action: 'Go' } } }, 'local', { issues: ['identity-conflict'] });
    expect(reconcileOwner(graph, conflict).removedConnectionIds.size).toBe(0);
    expect(graph.connections.get(active)?.historical).toBeUndefined();
    expect(graph.connections.get(side)?.historical).toBe(true);

    const badReferences = read('A', { actions: { 'Start Up': { node: 'D', action: 'Go' } } });
    badReferences.prepared.nodes.delete(owner('D').id);
    expect(reconcileOwner(graph, badReferences).removedConnectionIds.size).toBe(0);
    expect(graph.connections.get(active)?.historical).toBe(true);
    expect(graph.ports.get(graph.connections.get(active)!.toPortId)?.nodeId).toBe(owner('C').id);
    expect(node(graph, 'A').inspectionState).toBe('partial');

    const missing = read('A', {});
    missing.prepared.nodes.delete(owner('A').id);
    expect(reconcileOwner(graph, missing).removedConnectionIds.size).toBe(0);
    expect(node(graph, 'A')).toMatchObject({ inspectionState: 'failed', localReadFailure: 'invalid', inspectionKey: 'invalid-response' });
    expectCoherent(graph);
  });

  it('uses startup failure labels for bounds and remote status, without remote writes to a local owner', () => {
    const graph = seed();
    const before = graph.connections.get(binding('A', 'action', 'Start Up'));
    expect(reconcileOwner(graph, read('A', {}, 'remote'))).toEqual(emptyPatch);
    expect(graph.connections.get(binding('A', 'action', 'Start Up'))).toBe(before);
    const cases = [
      failed('B', 'lookup-interrupted', 'remote'), failed('B', 'lookup-invalid-data', 'remote'),
      failed('B', 'lookup-limited', 'remote'), failed('B', 'lookup-timeout', 'remote'), failed('B', 'lookup-transport', 'remote'),
      failed('B', 'no-route', 'remote', { lookupState: 'no-route', hostEvidence: null }), failed('B', 'prepare-failed', 'remote'),
      failed('B', 'invalid-data', 'remote'), failed('B', 'transport', 'remote'), failed('B', 'timeout', 'remote'),
      failed('B', 'policy-blocked', 'remote', { lookupState: 'blocked', issues: ['identity-conflict'] }),
      failed('B', 'policy-blocked', 'remote', { lookupState: 'blocked' }),
      { owner: owner('B'), outcome: 'cutoff', lookupState: 'pending', issues: [], attempts: [] } satisfies Result
    ];
    for (const result of cases) {
      const startupGraph = seed();
      applyPreviewOwnerResult(startupGraph, result);
      reconcileOwner(graph, result);
      expect(node(graph, 'B')).toEqual(node(startupGraph, 'B'));
      expect(graph.connections.get(binding('A', 'action', 'Start Up'))).toBe(before);
    }

    reconcileOwner(graph, read('B', { events: { Listen: { node: 'B', event: 'Changed' } } }, 'remote', { hostEvidence: 'remote.test:8080' }));
    expect(node(graph, 'B')).toMatchObject({ origin: 'referenced', bindingsRead: 'not-requested', inspectionState: 'read', hostEvidence: 'remote.test:8080' });
    const ownEvent = binding('B', 'event', 'Listen');
    expect(reconcileOwner(graph, failed('B', 'lookup-interrupted', 'remote')).connectionIds).toEqual([]);
    expect(graph.connections.get(ownEvent)?.historical).toBeUndefined();
    expect(reconcileOwner(graph, failed('B', 'no-route', 'remote', { lookupState: 'no-route', hostEvidence: null })).connectionIds).toEqual([ownEvent]);
    expect(graph.connections.get(ownEvent)?.historical).toBe(true);
    expect(node(graph, 'B').hostEvidence).toBeUndefined();
    expectCoherent(graph);
  });

  it('warms the current connection index once and sees append-only writes on both sides of warmup', () => {
    class TrackedConnections extends Map<string, LocalGraphConnection> {
      scans = 0;
      override values() {
        this.scans++;
        return super.values();
      }
      override [Symbol.iterator]() {
        this.scans++;
        return super[Symbol.iterator]();
      }
    }
    const graph = seed();
    const tracking = new TrackedConnections(graph.connections);
    graph.connections = tracking;
    const shared = localGraphPortId(owner('B').key, 'local-action', 'Run');
    applyRemoteEnrichmentResult(graph, read('D', { actions: { D1: { node: 'B', action: 'Run' } } }, 'remote'));
    expect(tracking.scans).toBe(0);
    reconcileOwner(graph, read('Peer Owner', {}));
    expect(tracking.scans).toBe(1);
    applyRemoteEnrichmentResult(graph, read('B', { actions: { B1: { node: 'B', action: 'Run' } } }, 'remote'));
    reconcileOwner(graph, read('A', {}));
    reconcileOwner(graph, read('D', {}, 'remote'));
    expect(graph.ports.has(shared)).toBe(true);
    const patch = reconcileOwner(graph, read('B', {}, 'remote'));
    expect(patch.removedPortIds).toContain(shared);
    expect(tracking.scans).toBe(1);
    expectCoherent(graph);
  });

  it('keys accepted semantic results regardless of row/retry/issue order, including exact shared spellings', () => {
    const a = read('A', { actions: { First: { node: 'B-name', action: 'R-un' }, Second: { node: 'Bname', action: 'Run' } } }, 'local',
      { issues: ['unsafe-route', 'mixed-content'], attempts: ['timeout', 'transport'] });
    const b = read('A', { actions: { Second: { node: 'Bname', action: 'Run' }, First: { node: 'B-name', action: 'R-un' } } }, 'local',
      { issues: ['mixed-content', 'unsafe-route', 'mixed-content'], attempts: ['transport', 'timeout'] });
    expect(resultKey(a)).toBe(resultKey(b));
    const changed = read('A', { actions: { First: { node: 'B-name', action: 'R-un' }, Second: { node: 'B-Name', action: 'R-Un' } } }, 'local',
      { issues: ['unsafe-route', 'mixed-content'] });
    expect(resultKey(changed)).not.toBe(resultKey(a));
    expect(resultKey({ ...a, hostEvidence: null })).not.toBe(resultKey(a));
    expect(resultKey({ ...a, source: 'remote' })).not.toBe(resultKey(a));
    expect(resultKey({ ...a, outcome: 'partial' })).not.toBe(resultKey(a));
    expect(resultKey(failed('A', 'transport'))).not.toBe(resultKey(failed('A', 'invalid-data')));

    const graph = seed();
    reconcileOwner(graph, a);
    const id = binding('A', 'action', 'Second');
    expect(reconcileOwner(graph, changed).connectionIds).toEqual([id]);
    expect(localGraphExactAssignment(graph.connections.get(id)!)).toEqual({ targetName: 'B-Name', endpoint: 'R-Un' });
    expect(reconcileOwner(graph, changed)).toEqual(emptyPatch);
    expectCoherent(graph);
  });
});

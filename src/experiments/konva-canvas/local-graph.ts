import { javaSimpleNameKey } from './local-simple-name';
import type { LocalSnapshot as BoundedLocalSnapshot } from './local-snapshot';
import type { RemoteEnrichmentLookupState, RemoteEnrichmentResult } from './remote-enrichment';
import type { RemoteHostEvidence } from './enrichment-transport';
import type { NodelRemoteBindings } from '../../api/nodel-types';
import { isUsableNodeName } from '../../utils/node-name';
import { projectedDeclaredAliasKeys, type DeclaredAliasKeys } from './declared-bindings';
import type { InspectionKey } from './topology-presentation';

export type LocalReadState = 'read' | 'partial' | 'unread' | 'not-requested';
export type LocalBindingKind = 'action' | 'event';

/** A decoded assignment row. Missing fields are intentional and mean incomplete. */
export interface LocalAssignmentRow {
  alias: string;
  node?: string;
  endpoint?: string;
  malformed?: boolean;
}

export interface LocalOwnerSnapshot {
  name: string;
  readState: LocalReadState;
  readFailure?: 'unreachable' | 'identity-unresolved' | 'invalid' | 'not-inspected' | 'queued';
  /** Safe path name evidenced by the local inventory, or null when it was unaddressable/ambiguous. */
  localPathName?: string | null;
  actions?: readonly LocalAssignmentRow[];
  events?: readonly LocalAssignmentRow[];
}

export interface LocalSnapshot {
  /** Names from the one local inventory response, whether readable or not. */
  locals: readonly LocalOwnerSnapshot[];
}

/** Adapt the bounded GET snapshot without leaking API shapes into the graph model. */
export function graphInputFromLocalSnapshot(snapshot: BoundedLocalSnapshot): LocalSnapshot {
  const stringField = (value: unknown, key: string): string | undefined => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const field = (value as Record<string, unknown>)[key];
    return typeof field === 'string' ? field : undefined;
  };
  return {
    locals: snapshot.owners.map((owner) => {
      const readState: LocalReadState = owner.status === 'read' ? 'read' : 'unread';
      const rows = (section: Readonly<Record<string, unknown>> | undefined, kind: LocalBindingKind): LocalAssignmentRow[] =>
        Object.entries(section ?? {}).map(([alias, value]) => {
          const malformed = value === null || typeof value !== 'object' || Array.isArray(value);
          const node = stringField(value, 'node');
          const endpoint = stringField(value, kind);
          const hasNode = value !== null && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'node');
          const hasEndpoint = value !== null && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, kind);
          return { alias, ...(node === undefined ? {} : { node }), ...(endpoint === undefined ? {} : { endpoint }),
            ...((malformed || (hasNode && node === undefined) || (hasEndpoint && endpoint === undefined)) ? { malformed: true } : {}) };
        });
      return {
        name: owner.name,
        readState,
        ...(owner.status === 'unread' ? { readFailure: owner.reason === 'ambiguous' ? 'identity-unresolved'
          : owner.reason === 'invalid-data' ? 'invalid'
            : owner.reason === 'transport' || owner.reason === 'timed-out' ? 'unreachable'
              : owner.reason === 'unfinished' ? 'queued' : 'not-inspected' } : {}),
        ...(owner.localPathName === undefined ? {} : { localPathName: owner.localPathName }),
        ...(owner.status === 'read' ? {
          actions: rows(owner.bindings.actions, 'action'),
          events: rows(owner.bindings.events, 'event')
        } : {})
      };
    })
  };
}

export type LocalPortKind = 'remote-action' | 'remote-event' | 'local-action' | 'local-event';

export interface LocalGraphNode {
  id: string;
  key: string;
  name: string;
  origin: 'local' | 'referenced';
  /** Exact, uniquely addressable owner name retained from the local snapshot. */
  localPathName?: string;
  bindingsRead: LocalReadState;
  localReadFailure?: LocalOwnerSnapshot['readFailure'];
  /** Known canonical aliases and the subset with usable node+endpoint assignments. */
  bindingCounts?: { readonly set: number; readonly total: number };
  /** Independent remote discovery/inspection state; local reads remain authoritative. */
  lookupState?: RemoteLookupState;
  inspectionState?: RemoteInspectionState;
  inspectionKey?: InspectionKey;
  /** Sanitized URL.host from unambiguous validated advertisements, never a URL. */
  hostEvidence?: string;
}

export type RemoteLookupState = RemoteEnrichmentLookupState;
export type RemoteInspectionState = 'not-inspected' | 'read' | 'partial' | 'failed' | 'cutoff';

/** Structural scheduler contract; deliberately independent of its implementation module. */
export interface RemoteEnrichmentOwner {
  id: string;
  key: string;
  name: string;
}

export type RemoteOwnerInspection =
  | { readonly status: 'read'; readonly bindings?: NodelRemoteBindings }
  | { readonly status: 'partial'; readonly bindings?: NodelRemoteBindings }
  | { readonly status: 'failed' }
  | { readonly status: 'cutoff' };

export interface LocalGraphMutation {
  readonly nodeIds: readonly string[];
  readonly portIds: readonly string[];
  readonly connectionIds: readonly string[];
  readonly geometryChanged: boolean;
}

export interface LocalGraphDiscovery {
  readonly owner: RemoteEnrichmentOwner;
  readonly lookupState: RemoteLookupState;
  readonly hostEvidence?: RemoteHostEvidence;
}

export interface RemoteInspectionCounts {
  readonly eligible: number;
  readonly inspected: number;
  readonly partial: number;
  readonly failed: number;
  readonly cutoff: number;
  readonly notInspected: number;
  readonly lookup: Readonly<Record<RemoteLookupState, number>>;
}

export interface LocalGraphPort {
  id: string;
  nodeId: string;
  kind: LocalPortKind;
  name: string;
  evidence: 'configured-alias' | 'referenced-endpoint';
}

export interface LocalGraphConnection {
  id: string;
  ownerId: string;
  alias: string;
  kind: LocalBindingKind;
  fromPortId: string;
  toPortId: string;
  /** Last known assignment, not confirmed by the owner's latest accepted result. */
  historical?: boolean;
}

export interface LocalGraphConflict {
  ownerId: string;
  alias: string;
  kind: LocalBindingKind;
  rows: number;
}

export interface LocalGraph {
  nodes: Map<string, LocalGraphNode>;
  ports: Map<string, LocalGraphPort>;
  connections: Map<string, LocalGraphConnection>;
  conflicts: LocalGraphConflict[];
  incompleteAssignments: number;
  /** Fixed Stage-A worklist. Any follow-up work is tracked by the scheduler, not here. */
  eligibleRemoteOwners: readonly RemoteEnrichmentOwner[];
}

const conflictIndexes = new WeakMap<LocalGraph, Set<string>>();
const incompleteByOwner = new WeakMap<LocalGraph, Map<string, number>>();
const exactAssignments = new WeakMap<LocalGraphConnection, { readonly targetName: string; readonly endpoint: string }>();
type DisputedTarget = RemoteEnrichmentOwner & { readonly kind: LocalBindingKind; readonly alias: string };
const disputedTargets = new WeakMap<LocalGraph, Map<string, Map<string, DisputedTarget>>>();
const preparedAliasKeys = new WeakMap<LocalGraphNode, DeclaredAliasKeys>();

/** Use schema exclusions only for the same, unambiguous prepared owner. */
export function preparedOwnerDeclaredAliases(result: RemoteEnrichmentResult<LocalGraph>): DeclaredAliasKeys | undefined {
  if ((result.outcome !== 'read' && result.outcome !== 'partial') || result.issues.includes('identity-conflict')) return;
  const { id, key, name } = result.owner;
  const node = result.prepared.nodes.get(id);
  if (node?.id !== id || node.key !== key || localNodeKey(name) !== key || localNodeKey(node.name) !== key ||
    node.origin !== 'local' || (node.bindingsRead !== 'read' && node.bindingsRead !== 'partial')) return;
  return preparedAliasKeys.get(node);
}

const tupleId = (...parts: string[]): string => JSON.stringify(parts);
const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const usableNameKey = (name: string): string | undefined => javaSimpleNameKey(name) || undefined;
const nameIdentity = (name: string): string => {
  const key = usableNameKey(name);
  return key ? `simple:${key}` : `opaque:${name}`;
};
const assignmentValueIdentity = (value: string | undefined): string => {
  if (value === undefined || value.length === 0) return '';
  const key = usableNameKey(value);
  return key ? `simple:${key}` : `invalid:${value}`;
};

function preferredSpelling(values: readonly (string | undefined)[]): string | undefined {
  const present = values.filter((value): value is string => value !== undefined && value.length > 0);
  const usable = present.filter(isUsableNodeName);
  return [...(usable.length ? usable : present)].sort(compareText)[0];
}

function conflictIdentity(conflict: LocalGraphConflict): string {
  return tupleId(conflict.ownerId, conflict.kind, nameIdentity(conflict.alias));
}

export const localGraphNodeId = (key: string): string => tupleId('node', key);
export const localGraphPortId = (key: string, kind: LocalPortKind, name: string): string => tupleId('port', key, kind, nameIdentity(name));
export const localGraphBindingId = (key: string, kind: LocalBindingKind, alias: string): string => tupleId('binding', key, kind, nameIdentity(alias));

/** Exact assignment spellings are independent of shared node/port display labels. */
export const localGraphExactAssignment = (row: LocalGraphConnection) => exactAssignments.get(row);

/** Names in disputed bindings are removal evidence, not graph rows or follow-up work. */
export function localGraphDisputedTargets(graph: LocalGraph, ownerId: string): Iterable<DisputedTarget> {
  return disputedTargets.get(graph)?.get(ownerId)?.values() ?? [];
}

class GraphOwnerIndex {
  readonly connections = new Map<string, Set<string>>();
  readonly portUses = new Map<string, number>();
  private readonly conflictsByOwner = new Map<string, Set<string>>();
  private readonly conflictSlots = new Map<string, number>();

  constructor(private readonly graph: LocalGraph) {
    for (const connection of graph.connections.values()) this.addConnection(connection);
    for (let i = 0; i < graph.conflicts.length; i++) this.addConflict(graph.conflicts[i]!, i);
  }

  addConnection(row: LocalGraphConnection): void {
    GraphOwnerIndex.addMember(this.connections, row.ownerId, row.id);
    for (const id of [row.fromPortId, row.toPortId]) this.portUses.set(id, (this.portUses.get(id) ?? 0) + 1);
  }

  removeConnection(row: LocalGraphConnection): void {
    const owned = this.connections.get(row.ownerId);
    if (owned?.delete(row.id) && !owned.size) this.connections.delete(row.ownerId);
    for (const id of [row.fromPortId, row.toPortId]) {
      const count = this.portUses.get(id) ?? 0;
      if (count <= 1) this.portUses.delete(id);
      else this.portUses.set(id, count - 1);
    }
  }

  addConflict(row: LocalGraphConflict, slot: number): void {
    const key = conflictIdentity(row);
    GraphOwnerIndex.addMember(this.conflictsByOwner, row.ownerId, key);
    this.conflictSlots.set(key, slot);
  }

  replaceConflicts(ownerId: string, rows: readonly LocalGraphConflict[]): boolean {
    const old = this.conflictsByOwner.get(ownerId);
    if ((old?.size ?? 0) === rows.length && rows.every((row) => {
      const slot = this.conflictSlots.get(conflictIdentity(row));
      const prior = slot === undefined ? undefined : this.graph.conflicts[slot];
      return prior?.alias === row.alias && prior.rows === row.rows;
    })) return false;

    // Swap-remove the owner's entries; other owners' conflict slots stay indexed.
    const keys = conflictIndexes.get(this.graph) ?? new Set(this.conflictSlots.keys());
    conflictIndexes.set(this.graph, keys);
    const conflicts = this.graph.conflicts;
    for (const key of old ?? []) {
      const slot = this.conflictSlots.get(key)!;
      const last = conflicts.pop()!;
      if (slot < conflicts.length) {
        conflicts[slot] = last;
        this.conflictSlots.set(conflictIdentity(last), slot);
      }
      this.conflictSlots.delete(key);
      keys.delete(key);
    }
    this.conflictsByOwner.delete(ownerId);
    for (const row of rows) {
      const key = conflictIdentity(row);
      if (keys.has(key)) continue;
      keys.add(key);
      this.addConflict(row, conflicts.push(row) - 1);
    }
    return true;
  }

  private static addMember(index: Map<string, Set<string>>, owner: string, key: string): void {
    let set = index.get(owner);
    if (!set) index.set(owner, set = new Set());
    set.add(key);
  }
}

const ownerIndexes = new WeakMap<LocalGraph, GraphOwnerIndex>();

/** Lazily index the current graph, never an earlier startup snapshot. Startup writes
 * maintain an already warm index but do not pay to create one on the first-paint path. */
export function localGraphOwnerIndex(graph: LocalGraph): GraphOwnerIndex {
  let index = ownerIndexes.get(graph);
  if (!index) ownerIndexes.set(graph, index = new GraphOwnerIndex(graph));
  return index;
}

export function writeLocalGraphConnection(graph: LocalGraph, row: LocalGraphConnection, historical = row.historical): void {
  const { historical: _prior, ...copy } = row;
  const connection = historical ? { ...copy, historical } : copy;
  const exact = exactAssignments.get(row);
  if (exact) exactAssignments.set(connection, exact);
  const prior = graph.connections.get(row.id);
  graph.connections.set(row.id, connection);
  if (prior?.ownerId === row.ownerId && prior.fromPortId === row.fromPortId && prior.toPortId === row.toPortId) return;
  const index = ownerIndexes.get(graph);
  if (prior) index?.removeConnection(prior);
  index?.addConnection(connection);
}

export function removeLocalGraphConnection(graph: LocalGraph, row: LocalGraphConnection): void {
  if (graph.connections.delete(row.id)) ownerIndexes.get(graph)?.removeConnection(row);
}

export function replaceLocalGraphOwnerDiagnostics(graph: LocalGraph, ownerId: string,
  conflicts: readonly LocalGraphConflict[], incomplete: number): boolean {
  const changed = localGraphOwnerIndex(graph).replaceConflicts(ownerId, conflicts);
  const previous = incompleteByOwner.get(graph)?.get(ownerId) ?? 0;
  if (previous === incomplete) return changed;
  recordIncomplete(graph, ownerId, incomplete - previous);
  return true;
}

function recordIncomplete(graph: LocalGraph, ownerId: string, difference: number): void {
  if (!difference) return;
  let counts = incompleteByOwner.get(graph);
  if (!counts) incompleteByOwner.set(graph, counts = new Map<string, number>());
  const count = (counts.get(ownerId) ?? 0) + difference;
  if (count) counts.set(ownerId, count);
  else counts.delete(ownerId);
  graph.incompleteAssignments += difference;
}

/** Java SimpleName matching key, retaining opaque names as exact identities. */
export function localNodeKey(name: string): string {
  const reduced = usableNameKey(name);
  return reduced ? `simple:${reduced}` : `opaque:${name}`;
}

function stableRows(rows: readonly LocalAssignmentRow[] | undefined): LocalAssignmentRow[] {
  return [...(rows ?? [])].sort((a, b) =>
    compareText(a.alias, b.alias) || compareText(a.node ?? '', b.node ?? '') || compareText(a.endpoint ?? '', b.endpoint ?? '')
  );
}

/** Reconstruct configured topology without network access or renderer dependencies. */
export function buildLocalGraph(snapshot: LocalSnapshot): LocalGraph {
  return reconstructLocalGraph(snapshot);
}

function reconstructLocalGraph(snapshot: LocalSnapshot, followUpOwners?: Map<string, RemoteEnrichmentOwner>): LocalGraph {
  const nodes = new Map<string, LocalGraphNode>();
  const ports = new Map<string, LocalGraphPort>();
  const connections = new Map<string, LocalGraphConnection>();
  const conflicts: LocalGraphConflict[] = [];
  const disputed = new Map<string, Map<string, DisputedTarget>>();
  const incomplete = new Map<string, number>();
  const markIncomplete = (id: string) => incomplete.set(id, (incomplete.get(id) ?? 0) + 1);

  const canonicalOwners = new Map<string, { names: Set<string>; owners: LocalOwnerSnapshot[] }>();
  for (const owner of snapshot.locals) {
    const key = localNodeKey(owner.name);
    const group = canonicalOwners.get(key) ?? { names: new Set<string>(), owners: [] };
    group.names.add(owner.name);
    group.owners.push(owner);
    canonicalOwners.set(key, group);
  }
  const ambiguousLocalKeys = new Set([...canonicalOwners].filter(([, group]) => group.names.size > 1).map(([key]) => key));
  // When multiple local spellings reduce to one logical name, choose a stable label.
  for (const [key, group] of [...canonicalOwners].sort(([a], [b]) => compareText(a, b))) {
    const label = [...group.names].sort(compareText)[0]!;
    const readState: LocalReadState = ambiguousLocalKeys.has(key) || group.owners.some((owner) => owner.readState === 'unread') ? 'unread'
      : group.owners.some((owner) => owner.readState === 'partial') ? 'partial'
        : group.owners.some((owner) => owner.readState === 'read') ? 'read' : 'not-requested';
    const id = localGraphNodeId(key);
    const pathEvidence = group.owners.map(({ localPathName }) => localPathName);
    const pathBlocked = pathEvidence.some((pathName) => pathName === null);
    const explicitPathNames = pathEvidence.filter((pathName): pathName is string => typeof pathName === 'string');
    const pathNamesAgree = explicitPathNames.length === 0 || explicitPathNames.every((pathName) => pathName === label);
    const localPathName = group.names.size === 1 && !pathBlocked && pathNamesAgree && isUsableNodeName(label) ? label : undefined;
    const failures = group.owners.map((owner) => owner.readFailure).filter((value): value is NonNullable<LocalOwnerSnapshot['readFailure']> => value !== undefined);
    const localReadFailure = (['identity-unresolved', 'invalid', 'unreachable', 'not-inspected', 'queued'] as const).find((value) => failures.includes(value));
    nodes.set(id, { id, key, name: label, origin: 'local', ...(localPathName ? { localPathName } : {}), ...(localReadFailure ? { localReadFailure } : {}), bindingsRead: readState });
  }

  const ensureReferenced = (name: string): LocalGraphNode => {
    const key = localNodeKey(name);
    const existing = nodes.get(localGraphNodeId(key));
    if (existing) {
      const existingUsable = isUsableNodeName(existing.name);
      const incomingUsable = isUsableNodeName(name);
      if (existing.origin === 'referenced' && incomingUsable && (!existingUsable || compareText(name, existing.name) < 0)) existing.name = name;
      return existing;
    }
    const node: LocalGraphNode = { id: localGraphNodeId(key), key, name, origin: 'referenced', bindingsRead: 'not-requested' };
    nodes.set(node.id, node);
    return node;
  };
  const ensurePort = (node: LocalGraphNode, kind: LocalPortKind, name: string, evidence: LocalGraphPort['evidence']): LocalGraphPort => {
    const id = localGraphPortId(node.key, kind, name);
    const old = ports.get(id);
    if (old) return old;
    const port = { id, nodeId: node.id, kind, name, evidence };
    ports.set(id, port);
    return port;
  };
  const markPartial = (owner: LocalGraphNode): void => {
    if (owner.bindingsRead === 'read') owner.bindingsRead = 'partial';
  };

  const byOwner = [...canonicalOwners].flatMap(([key, group]) => group.owners.map((owner) => ({ key, owner })))
    .sort((a, b) => compareText(a.key, b.key) || compareText(a.owner.name, b.owner.name));
  for (const { key, owner: ownerSnapshot } of byOwner) {
    if (ambiguousLocalKeys.has(key)) continue;
    const owner = nodes.get(localGraphNodeId(key))!;
    for (const [kind, rows] of [['action', ownerSnapshot.actions], ['event', ownerSnapshot.events]] as const) {
      const aliasGroups = new Map<string, LocalAssignmentRow[]>();
      for (const row of stableRows(rows)) {
        if (ownerSnapshot.readState !== 'read' && ownerSnapshot.readState !== 'partial') continue;
        const aliasKey = usableNameKey(row.alias);
        if (!aliasKey) {
          markIncomplete(owner.id);
          markPartial(owner);
          continue;
        }
        const groupKey = tupleId(kind, aliasKey);
        const group = aliasGroups.get(groupKey) ?? [];
        group.push(row);
        aliasGroups.set(groupKey, group);
      }
      for (const group of aliasGroups.values()) {
        const signatures = new Set(group.map((row) => {
          return tupleId(assignmentValueIdentity(row.node), assignmentValueIdentity(row.endpoint), String(Boolean(row.malformed)));
        }));
        // Even agreeing canonical aliases do not prove complete enumeration.
        // Keep their positive row when unambiguous, but retain prior omissions.
        if (group.length > 1) markPartial(owner);
        const alias = preferredSpelling(group.map((row) => row.alias)) ?? group[0]!.alias;
        if (signatures.size > 1) {
          conflicts.push({ ownerId: owner.id, alias, kind, rows: group.length });
          for (const { node: name } of group) {
            if (!name || !isUsableNodeName(name)) continue;
            const key = localNodeKey(name);
            let targets = disputed.get(owner.id);
            if (!targets) disputed.set(owner.id, targets = new Map<string, DisputedTarget>());
            const id = tupleId(kind, nameIdentity(alias), key);
            const previous = targets.get(id);
            if (!previous || name < previous.name) targets.set(id, { id: localGraphNodeId(key), key, name, kind, alias });
          }
          markPartial(owner);
          continue;
        }
        if (group.some((row) => row.malformed)) {
          markIncomplete(owner.id);
          markPartial(owner);
          continue;
        }
        const targetName = preferredSpelling(group.map((row) => row.node));
        const endpoint = preferredSpelling(group.map((row) => row.endpoint));
        const targetKey = targetName === undefined ? undefined : usableNameKey(targetName);
        const endpointKey = endpoint === undefined ? undefined : usableNameKey(endpoint);
        // A configured alias is either set (both values usable) or simply unset.
        // Unset rows are ordinary configuration, not malformed reads, and must
        // not create a provisional target or affect the frozen lookup worklist.
        if (!targetKey && !endpointKey) {
          if ((targetName?.length ?? 0) > 0 || (endpoint?.length ?? 0) > 0) { markIncomplete(owner.id); markPartial(owner); }
          continue;
        }
        if (!targetKey && endpointKey) {
          // Endpoint-only rows are not evidence that an existing alias was
          // explicitly unset; they are incomplete configuration data.
          markIncomplete(owner.id);
          markPartial(owner);
          continue;
        }
        if (targetName !== undefined && targetName.length > 0 && !endpoint && !isUsableNodeName(targetName)) {
          markIncomplete(owner.id);
          markPartial(owner);
          continue;
        }
        if (!targetKey || !targetName || !endpointKey || !endpoint) {
          const invalidNode = targetName !== undefined && targetName.length > 0 && !targetKey;
          const invalidEndpoint = endpoint !== undefined && endpoint.length > 0 && !endpointKey;
          if (invalidNode || invalidEndpoint) { markIncomplete(owner.id); markPartial(owner); }
          continue;
        }

        const target = ensureReferenced(targetName);
        const remoteKind: LocalPortKind = kind === 'action' ? 'remote-action' : 'remote-event';
        const localKind: LocalPortKind = kind === 'action' ? 'local-action' : 'local-event';
        const aliasPort = ensurePort(owner, remoteKind, alias, 'configured-alias');
        const endpointPort = ensurePort(target, localKind, endpoint, 'referenced-endpoint');
        const from = kind === 'action' ? aliasPort : endpointPort;
        const to = kind === 'action' ? endpointPort : aliasPort;
        const id = localGraphBindingId(owner.key, kind, alias);
        const connection = { id, ownerId: owner.id, alias, kind, fromPortId: from.id, toPortId: to.id };
        connections.set(id, connection);
        exactAssignments.set(connection, { targetName, endpoint });
        if (followUpOwners && target.origin === 'referenced') {
          // A single non-conflicting row must disclose all three usable names.
          // Display can merge equivalent spellings, but cannot grant discovery.
          for (const row of group) {
            const name = row.node;
            if (!name || !isUsableNodeName(name) || !isUsableNodeName(row.alias) || !row.endpoint || !isUsableNodeName(row.endpoint)) continue;
            const previous = followUpOwners.get(target.key);
            if (!previous || name < previous.name) followUpOwners.set(target.key, { id: target.id, key: target.key, name });
          }
        }
      }
      const count = owner.bindingCounts ?? { set: 0, total: 0 };
      let total = count.total;
      let set = count.set;
      for (const group of aliasGroups.values()) {
        const signatures = new Set(group.map((row) => tupleId(
          assignmentValueIdentity(row.node), assignmentValueIdentity(row.endpoint), String(Boolean(row.malformed))
        )));
        if (group.some((row) => row.malformed) || signatures.size !== 1) continue;
        total += 1;
        const row = group[0]!;
        if (row.node !== undefined && row.endpoint !== undefined && usableNameKey(row.node) && usableNameKey(row.endpoint)) set += 1;
      }
      owner.bindingCounts = { set, total };
    }
  }
  conflicts.sort((a, b) => compareText(a.ownerId, b.ownerId) || compareText(a.kind, b.kind) || compareText(a.alias, b.alias));
  const eligibleRemoteOwners = Object.freeze([...nodes.values()]
    .filter((node) => node.origin === 'referenced' && Boolean(usableNameKey(node.name)) && isUsableNodeName(node.name))
    .sort((a, b) => compareText(a.key, b.key))
    .map((node) => Object.freeze({ id: node.id, key: node.key, name: node.name })));
  let incompleteAssignments = 0;
  for (const count of incomplete.values()) incompleteAssignments += count;
  const graph = { nodes, ports, connections, conflicts, incompleteAssignments, eligibleRemoteOwners };
  if (incomplete.size) incompleteByOwner.set(graph, incomplete);
  if (disputed.size) disputedTargets.set(graph, disputed);
  conflictIndexes.set(graph, new Set(conflicts.map(conflictIdentity)));
  return graph;
}

/** Decode a successful bindings body into the existing row-reconstruction input. */
export function prepareRemoteOwnerInspection(
  owner: RemoteEnrichmentOwner,
  bindings: NodelRemoteBindings,
  /** Supply the live node index only when collecting follow-ups. */
  inventory?: ReadonlyMap<string, LocalGraphNode>
): { outcome: 'read' | 'partial'; prepared: LocalGraph; followUpOwners?: readonly RemoteEnrichmentOwner[] } {
  const rows = (section: Readonly<Record<string, unknown>> | undefined, kind: LocalBindingKind): LocalAssignmentRow[] =>
    Object.entries(section ?? {}).map(([alias, value]) => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return { alias, malformed: true };
      const record = value as Record<string, unknown>;
      const endpoint = record[kind];
      const opposite = record[kind === 'action' ? 'event' : 'action'];
      return {
        alias,
        ...(typeof record.node === 'string' ? { node: record.node } : {}),
        ...(typeof endpoint === 'string' ? { endpoint } : {}),
        ...((Object.hasOwn(record, 'node') && typeof record.node !== 'string') ||
          (Object.hasOwn(record, kind) && typeof endpoint !== 'string') || (opposite != null && opposite !== '') ? { malformed: true } : {})
      };
    });
  const followUps = inventory ? new Map<string, RemoteEnrichmentOwner>() : undefined;
  const prepared = reconstructLocalGraph({ locals: [{ name: owner.name, readState: 'read', actions: rows(bindings.actions, 'action'), events: rows(bindings.events, 'event') }] }, followUps);
  const localOwner = prepared.nodes.get(owner.id);
  const declared = projectedDeclaredAliasKeys(bindings);
  if (localOwner && declared) preparedAliasKeys.set(localOwner, declared);
  // Inventory wins even if a local owner was unread or unaddressable.
  const followUpOwners = localOwner && inventory && followUps?.size
    ? [...followUps.values()].filter(({ id }) => inventory.get(id)?.origin !== 'local') : undefined;
  return { outcome: localOwner?.bindingsRead === 'partial' ? 'partial' : 'read', prepared,
    ...(followUpOwners?.length ? { followUpOwners } : {}) };
}

/** Set read status without changing connections or local binding state. */
export function setRemoteOwnerState(
  graph: LocalGraph,
  ownerId: string,
  state: { readonly lookup?: RemoteLookupState; readonly inspection?: RemoteInspectionState; readonly hostEvidence?: RemoteHostEvidence | undefined }
): LocalGraphMutation {
  const node = graph.nodes.get(ownerId);
  if (!node) return emptyMutation();
  let changed = false;
  if (state.lookup !== undefined && node.lookupState !== state.lookup) { node.lookupState = state.lookup; changed = true; }
  if (state.inspection !== undefined && node.inspectionState !== state.inspection) { node.inspectionState = state.inspection; changed = true; }
  if (state.hostEvidence === null) {
    if (node.hostEvidence !== undefined) { delete node.hostEvidence; changed = true; }
  } else if (state.hostEvidence !== undefined && node.hostEvidence !== state.hostEvidence) {
    node.hostEvidence = state.hostEvidence;
    changed = true;
  }
  return { nodeIds: changed ? [ownerId] : [], portIds: [], connectionIds: [], geometryChanged: false };
}

/** Add one affirmative HTTP inventory identity without inventing binding data. */
export function applyRemoteDiscovery(graph: LocalGraph, discovery: LocalGraphDiscovery): LocalGraphMutation {
  const { owner } = discovery;
  if (!owner.id || owner.id !== JSON.stringify(['node', owner.key]) || !owner.key || !isUsableNodeName(owner.name) || localNodeKey(owner.name) !== owner.key) return emptyMutation();
  let node = graph.nodes.get(owner.id);
  let changed = false;
  if (!node) {
    node = { id: owner.id, key: owner.key, name: owner.name, origin: 'referenced', bindingsRead: 'not-requested' };
    graph.nodes.set(owner.id, node);
    changed = true;
  } else if (node.origin === 'local') {
    // The local inventory remains the authority for hosting and credential scope.
  } else if (owner.name < node.name) {
    node.name = owner.name;
    changed = true;
  }
  const state = setRemoteOwnerState(graph, owner.id, { lookup: discovery.lookupState, hostEvidence: discovery.hostEvidence });
  changed ||= state.nodeIds.length > 0;
  if (node.origin !== 'local' && !graph.eligibleRemoteOwners.some((candidate) => candidate.id === owner.id)) {
    graph.eligibleRemoteOwners = Object.freeze([...graph.eligibleRemoteOwners, Object.freeze({ ...owner })].sort((a, b) => compareText(a.key, b.key)));
  }
  return { nodeIds: changed ? [owner.id] : [], portIds: [], connectionIds: [], geometryChanged: false };
}

function emptyMutation(): LocalGraphMutation {
  return { nodeIds: [], portIds: [], connectionIds: [], geometryChanged: false };
}

/** Apply one accepted remote-owner result. Failed reads only update state; good siblings in partial results are retained. */
export function applyRemoteOwnerInspection(
  graph: LocalGraph,
  ownerId: string,
  result: RemoteOwnerInspection
): LocalGraphMutation {
  const owner = graph.nodes.get(ownerId);
  if (!owner) return emptyMutation();
  if (result.status === 'failed' || result.status === 'cutoff') {
    const stateChange = setRemoteOwnerState(graph, ownerId, { inspection: result.status });
    return stateChange;
  }

  const prepared = result.bindings !== undefined
    ? prepareRemoteOwnerInspection({ id: owner.id, key: owner.key, name: owner.name }, result.bindings)
    : { outcome: result.status, prepared: buildLocalGraph({ locals: [{ name: owner.name, readState: 'read', actions: [], events: [] }] }) };
  return applyRemoteOwnerDelta(graph, ownerId, prepared.prepared, prepared.outcome);
}

/** Adapt one scheduler result while preserving its explicit lookup evidence. */
export function applyRemoteEnrichmentResult(
  graph: LocalGraph,
  result: RemoteEnrichmentResult<LocalGraph>
): LocalGraphMutation {
  const ownerId = result.owner.id;
  if (!graph.nodes.has(ownerId)) return emptyMutation();
  const lookupMutation = setRemoteOwnerState(graph, ownerId, { lookup: result.lookupState, hostEvidence: result.hostEvidence });
  let resultMutation: LocalGraphMutation;
  if (result.outcome === 'read' || result.outcome === 'partial') {
    resultMutation = applyRemoteOwnerDelta(graph, ownerId, result.prepared, result.outcome, result.source === 'local');
  } else {
    resultMutation = setRemoteOwnerState(graph, ownerId, { inspection: result.outcome === 'cutoff' ? 'cutoff' : 'failed' });
    const owner = graph.nodes.get(ownerId)!;
    if (owner.origin === 'local' && owner.bindingsRead === 'unread') {
      const failure = result.outcome === 'cutoff' || (result.outcome === 'unsuccessful' && result.reason === 'lookup-interrupted')
        ? 'not-inspected'
        : result.outcome === 'unsuccessful' && (result.reason === 'invalid-data' || result.reason === 'prepare-failed')
          ? 'invalid'
          : result.outcome === 'unsuccessful' && (result.reason === 'transport' || result.reason === 'timeout')
            ? 'unreachable' : undefined;
      if (failure && owner.localReadFailure !== failure) {
        owner.localReadFailure = failure;
        resultMutation = { ...resultMutation, nodeIds: [...new Set([...resultMutation.nodeIds, ownerId])].sort(compareText) };
      }
    }
  }
  const nodeIds = [...new Set([...lookupMutation.nodeIds, ...resultMutation.nodeIds])].sort(compareText);
  return {
    nodeIds,
    portIds: resultMutation.portIds,
    connectionIds: resultMutation.connectionIds,
    geometryChanged: resultMutation.geometryChanged
  };
}

/** Apply an already reconstructed result from the scheduler's prepare callback. */
export function applyRemoteOwnerDelta(
  graph: LocalGraph,
  ownerId: string,
  delta: LocalGraph,
  outcome: 'read' | 'partial',
  updateLocalStatus = true
): LocalGraphMutation {
  const owner = graph.nodes.get(ownerId);
  if (!owner) return emptyMutation();
  const changedNodes = new Set<string>();
  const changedPorts = new Set<string>();
  const changedConnections = new Set<string>();

  // Promote the logical owner in place and add only nodes/ports/wires evidenced by this read.
  for (const [id, incoming] of delta.nodes) {
    const existing = graph.nodes.get(id);
    if (!existing) {
      const copy = { ...incoming };
      graph.nodes.set(id, copy);
      changedNodes.add(id);
    } else if (existing.origin === 'referenced' && incoming.origin === 'local') {
      existing.origin = 'referenced';
      changedNodes.add(id);
    }
    const current = graph.nodes.get(id)!;
    if (incoming.origin === 'referenced' && current.origin === 'referenced' && isUsableNodeName(incoming.name) &&
      (!isUsableNodeName(current.name) || compareText(incoming.name, current.name) < 0)) {
      current.name = incoming.name;
      changedNodes.add(id);
    }
    if (incoming.bindingCounts !== undefined && JSON.stringify(current.bindingCounts) !== JSON.stringify(incoming.bindingCounts)) {
      current.bindingCounts = incoming.bindingCounts;
      changedNodes.add(id);
    }
    if (id === ownerId && updateLocalStatus && current.origin === 'local' && incoming.origin === 'local') {
      const status = incoming.bindingsRead;
      if (current.bindingsRead !== status) { current.bindingsRead = status; changedNodes.add(id); }
      if (incoming.localReadFailure === undefined) {
        if (current.localReadFailure !== undefined) { delete current.localReadFailure; changedNodes.add(id); }
      } else if (current.localReadFailure !== incoming.localReadFailure) {
        current.localReadFailure = incoming.localReadFailure;
        changedNodes.add(id);
      }
    }
  }
  for (const [id, incoming] of delta.ports) {
    if (!graph.ports.has(id)) {
      graph.ports.set(id, { ...incoming });
      changedPorts.add(id);
    } else {
      const existing = graph.ports.get(id)!;
      if (incoming.name < existing.name) { existing.name = incoming.name; changedPorts.add(id); }
    }
  }
  for (const portId of changedPorts) {
    const port = graph.ports.get(portId);
    if (port) changedNodes.add(port.nodeId);
  }
  for (const [id, incoming] of delta.connections) {
    if (!graph.connections.has(id)) {
      writeLocalGraphConnection(graph, incoming);
      changedConnections.add(id);
    } else {
      const existing = graph.connections.get(id)!;
      if (incoming.alias < existing.alias) { existing.alias = incoming.alias; changedConnections.add(id); }
    }
  }
  // Keep per-owner diagnostics deterministic and do not erase earlier evidence on a partial read.
  const conflictIndex = conflictIndexes.get(graph) ?? new Set<string>();
  conflictIndexes.set(graph, conflictIndex);
  for (const conflict of delta.conflicts) {
    const key = conflictIdentity(conflict);
    if (conflictIndex.has(key)) continue;
    conflictIndex.add(key);
    const slot = graph.conflicts.push(conflict) - 1;
    ownerIndexes.get(graph)?.addConflict(conflict, slot);
  }
  recordIncomplete(graph, ownerId, delta.incompleteAssignments);
  const stateChange = setRemoteOwnerState(graph, ownerId, { inspection: outcome });
  if (stateChange.nodeIds.length) changedNodes.add(ownerId);
  return {
    nodeIds: [...changedNodes].sort(compareText),
    portIds: [...changedPorts].sort(compareText),
    connectionIds: [...changedConnections].sort(compareText),
    geometryChanged: changedPorts.size > 0 || changedConnections.size > 0 || [...changedNodes].some((id) => id !== ownerId)
  };
}

/** Initial owner IDs are frozen and this summary never counts second-hop targets. */
export function remoteInspectionSummary(graph: LocalGraph): RemoteInspectionCounts {
  let inspected = 0;
  let partial = 0;
  let failed = 0;
  let cutoff = 0;
  let notInspected = 0;
  const lookup: Record<RemoteLookupState, number> = {
    pending: 0, found: 0, 'no-route': 0, failed: 0, blocked: 0, invalid: 0
  };
  for (const owner of graph.eligibleRemoteOwners) {
    const node = graph.nodes.get(owner.id);
    lookup[node?.lookupState ?? 'pending'] += 1;
    switch (node?.inspectionState ?? 'not-inspected') {
      case 'read': inspected += 1; break;
      case 'partial': inspected += 1; partial += 1; break;
      case 'failed': failed += 1; break;
      case 'cutoff': cutoff += 1; break;
      case 'not-inspected': notInspected += 1; break;
    }
  }
  return { eligible: graph.eligibleRemoteOwners.length, inspected, partial, failed, cutoff, notInspected, lookup };
}

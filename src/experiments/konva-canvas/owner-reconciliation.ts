import { isUsableNodeName } from '../../utils/node-name';
import { isUndeclaredAlias } from './declared-bindings';
import {
  localGraphBindingId, localGraphExactAssignment, localGraphNodeId, localGraphOwnerIndex, localGraphPortId, localNodeKey,
  preparedOwnerDeclaredAliases, removeLocalGraphConnection, replaceLocalGraphOwnerDiagnostics, writeLocalGraphConnection,
  type LocalGraph, type LocalGraphConnection, type LocalGraphMutation, type LocalGraphNode, type LocalGraphPort
} from './local-graph';
import { decodeRememberedAssignment } from './remembered-map-model';
import type { RemoteEnrichmentResult } from './remote-enrichment';

type Result = RemoteEnrichmentResult<LocalGraph>;

export interface OwnerGraphMutation extends LocalGraphMutation {
  readonly removedPortIds: Set<string>;
  readonly removedConnectionIds: Set<string>;
}

interface Assignment {
  readonly row: LocalGraphConnection;
  readonly alias: LocalGraphPort;
  readonly endpoint: LocalGraphPort;
  readonly target: LocalGraphNode;
  readonly targetName: string;
  readonly endpointName: string;
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function assignmentNames(graph: LocalGraph, row: LocalGraphConnection) {
  const exact = localGraphExactAssignment(row);
  const port = graph.ports.get(row.kind === 'action' ? row.toPortId : row.fromPortId);
  return { targetName: exact?.targetName ?? (port && graph.nodes.get(port.nodeId)?.name), endpoint: exact?.endpoint ?? port?.name };
}

function inspect(result: Extract<Result, { outcome: 'read' | 'partial' }>) {
  const { owner, prepared } = result;
  const node = prepared.nodes.get(owner.id);
  const validOwner = node?.id === owner.id && node.key === owner.key && localNodeKey(node.name) === owner.key &&
    node.origin === 'local' && (node.bindingsRead === 'read' || node.bindingsRead === 'partial');
  const conflicts = prepared.conflicts.filter(({ ownerId }) => ownerId === owner.id);
  const disputed = new Set(conflicts.map(({ kind, alias }) => localGraphBindingId(owner.key, kind, alias)));
  const assignments = new Map<string, Assignment>();
  // Even a claimed read cannot erase history if its prepared owner/rows are incomplete.
  let partial = !validOwner || node.bindingsRead !== 'read' || result.outcome === 'partial' ||
    prepared.conflicts.length > 0 || prepared.incompleteAssignments !== 0;
  if (validOwner) for (const [id, row] of prepared.connections) {
    const action = row.kind === 'action';
    const alias = prepared.ports.get(action ? row.fromPortId : row.toPortId);
    const endpoint = prepared.ports.get(action ? row.toPortId : row.fromPortId);
    const target = endpoint && prepared.nodes.get(endpoint.nodeId);
    const { targetName, endpoint: endpointName } = assignmentNames(prepared, row);
    if (row.ownerId !== owner.id || row.historical || row.id !== id ||
      id !== localGraphBindingId(owner.key, row.kind, row.alias) || disputed.has(id) ||
      alias?.nodeId !== owner.id || alias.kind !== `remote-${row.kind}` ||
      alias.id !== localGraphPortId(owner.key, alias.kind, row.alias) ||
      alias.id !== (action ? row.fromPortId : row.toPortId) || localNodeKey(alias.name) !== localNodeKey(row.alias) ||
      !target || target.id !== localGraphNodeId(target.key) || localNodeKey(target.name) !== target.key ||
      !targetName || localNodeKey(targetName) !== target.key || !endpointName || endpoint?.kind !== `local-${row.kind}` ||
      endpoint.id !== localGraphPortId(target.key, endpoint.kind, endpointName) || endpoint.id !== (action ? row.toPortId : row.fromPortId) ||
      localNodeKey(endpoint.name) !== localNodeKey(endpointName)) {
      partial = true;
      continue;
    }
    assignments.set(id, { row, alias, endpoint, target, targetName, endpointName });
  }
  if (node?.bindingCounts?.set !== assignments.size) partial = true;
  // Keep live and remembered negative inference equally conservative. A
  // displayable but non-cacheable row is still positive evidence for that row.
  const cacheable = [...assignments.values()].every(({ row, target, endpoint }) => decodeRememberedAssignment({
    ownerKey: owner.key, kind: row.kind, alias: row.alias, targetKey: target.key, endpoint: endpoint.name
  }));
  return { node: validOwner ? node : undefined, conflicts, assignments, partial, incomplete: prepared.incompleteAssignments,
    complete: !partial && cacheable && !result.issues.includes('identity-conflict'), declared: preparedOwnerDeclaredAliases(result) };
}

/** An order-independent semantic key for an accepted attempt, not a freshness key.
 * URLs, runtime arguments, timing and retry history are not needed for graph publication. */
export function resultKey(result: Result): string {
  return semanticKey(result, true);
}

/** Health follows the existing read/assignment identity, not optional schema evidence. */
export function healthScopeKey(result: Result): string {
  return semanticKey(result, false);
}

function semanticKey(result: Result, includeDeclarations: boolean): string {
  const common = [result.owner.id, result.owner.key, result.owner.name, result.outcome, result.lookupState,
    // undefined leaves previous evidence in place; null revokes it.
    result.hostEvidence === undefined ? [] : [result.hostEvidence], [...new Set(result.issues)].sort(compare)];
  if (result.outcome === 'cutoff') return JSON.stringify(common);
  if (result.outcome === 'unsuccessful') return JSON.stringify([...common, result.source, result.reason]);
  const { node, conflicts, assignments, partial, complete, declared } = inspect(result);
  const rows = [...assignments.values()].sort((a, b) => compare(a.row.id, b.row.id)).map(({ row, alias, endpoint, target, targetName, endpointName }) =>
    [row.id, row.alias, row.fromPortId, row.toPortId, alias.name, endpoint.name, target.name, targetName, endpointName]);
  const disputes = conflicts.map(({ kind, alias, rows: count }) => JSON.stringify([kind, alias, count])).sort(compare);
  const aliasKeys = includeDeclarations && declared ? [[...declared.actions].sort(compare), [...declared.events].sort(compare)] : undefined;
  return JSON.stringify([...common, result.source, complete, partial, node?.bindingsRead, node?.localReadFailure,
    node?.bindingCounts?.set, node?.bindingCounts?.total, result.prepared.incompleteAssignments, disputes, rows, aliasKeys]);
}

// Same public status/failure vocabulary as applyPreviewOwnerResult. In contrast
// to startup, a failed local recheck must clear the previous *current* read state.
function updateStatus(node: LocalGraphNode, result: Result, read?: ReturnType<typeof inspect>): boolean {
  const old = [node.lookupState, node.hostEvidence, node.inspectionState, node.displayFailure, node.bindingsRead, node.localReadFailure];
  node.lookupState = result.lookupState;
  if (result.hostEvidence === null) delete node.hostEvidence;
  else if (result.hostEvidence !== undefined) node.hostEvidence = result.hostEvidence;

  let display: string | undefined;
  let localFailure: LocalGraphNode['localReadFailure'];
  if (result.outcome === 'cutoff') {
    node.inspectionState = 'cutoff';
    display = 'Inspection stopped at cutoff';
    localFailure = 'not-inspected';
  } else if (result.outcome === 'unsuccessful') {
    node.inspectionState = 'failed';
    switch (result.reason) {
      case 'lookup-interrupted':
        node.inspectionState = 'not-inspected'; node.lookupState = 'pending'; display = 'Not inspected'; localFailure = 'not-inspected'; break;
      case 'lookup-invalid-data': case 'lookup-limited':
        node.lookupState = 'invalid'; display = 'Invalid discovery response'; break;
      case 'lookup-timeout': case 'lookup-transport':
        node.lookupState = 'failed'; display = 'Lookup failed'; break;
      case 'no-route': display = 'No advertised route'; break;
      case 'prepare-failed': case 'invalid-data': display = 'Invalid response'; localFailure = 'invalid'; break;
      case 'transport': case 'timeout': display = 'Unreachable'; localFailure = 'unreachable'; break;
      case 'policy-blocked':
        display = result.issues.includes('identity-conflict') ? 'Identity unresolved' : 'Remote route blocked'; break;
    }
  } else if (!read?.node) {
    node.inspectionState = 'failed';
    display = 'Invalid response';
    localFailure = 'invalid';
  } else {
    node.inspectionState = read.partial ? 'partial' : 'read';
    display = read.partial ? 'Bindings partially loaded' : undefined;
    localFailure = read.node.localReadFailure;
  }
  if (display === undefined) delete node.displayFailure;
  else node.displayFailure = display;
  if (node.origin === 'local' && (result.outcome === 'cutoff' || result.source === 'local')) {
    node.bindingsRead = read?.node ? read.partial ? 'partial' : 'read' : 'unread';
    if (localFailure === undefined) delete node.localReadFailure;
    else node.localReadFailure = localFailure;
  }
  return [node.lookupState, node.hostEvidence, node.inspectionState, node.displayFailure, node.bindingsRead, node.localReadFailure]
    .some((value, i) => value !== old[i]);
}

/** Apply a single accepted owner result to the graph in place, with no I/O or
 * scene state. Callers must exclude locally aborted/superseded attempts. IDs in
 * `connectionIds` are upserts (including in-place retargets and evidence changes). */
export function reconcileOwner(graph: LocalGraph, result: Result): OwnerGraphMutation {
  const { id: ownerId, key, name } = result.owner;
  const nodeIds = new Set<string>(), portIds = new Set<string>(), connectionIds = new Set<string>();
  const removedPortIds = new Set<string>(), removedConnectionIds = new Set<string>();
  let geometryChanged = false;
  const mutation = (): OwnerGraphMutation => ({
    nodeIds: [...nodeIds].sort(compare), portIds: [...portIds].sort(compare), connectionIds: [...connectionIds].sort(compare),
    removedPortIds, removedConnectionIds, geometryChanged
  });
  const node = graph.nodes.get(ownerId);
  if (!node || node.key !== key || ownerId !== localGraphNodeId(key) || localNodeKey(name) !== key ||
    (node.origin === 'local' && result.outcome !== 'cutoff' && result.source !== 'local')) return mutation();

  const read = result.outcome === 'read' || result.outcome === 'partial' ? inspect(result) : undefined;
  if (updateStatus(node, result, read)) nodeIds.add(ownerId);
  if (read?.node) {
    const { bindingCounts } = read.node;
    if (bindingCounts && (node.bindingCounts?.set !== bindingCounts.set || node.bindingCounts?.total !== bindingCounts.total)) {
      node.bindingCounts = { ...bindingCounts };
      nodeIds.add(ownerId);
    }
    if (replaceLocalGraphOwnerDiagnostics(graph, ownerId, read.conflicts, read.incomplete)) nodeIds.add(ownerId);
  }

  const index = localGraphOwnerIndex(graph);
  const owned = [...(index.connections.get(ownerId) ?? [])].sort(compare);
  const possiblyUnused = new Set<string>();
  const touchEndpoints = (row: LocalGraphConnection, old: boolean) => {
    for (const id of [row.fromPortId, row.toPortId]) {
      if (old) possiblyUnused.add(id);
      const port = graph.ports.get(id);
      if (port) nodeIds.add(port.nodeId);
    }
  };

  for (const id of owned) {
    if (read?.assignments.has(id)) continue;
    const row = graph.connections.get(id)!;
    if (read?.complete || isUndeclaredAlias(read?.declared, row.kind, row.alias)) {
      touchEndpoints(row, true);
      removeLocalGraphConnection(graph, row);
      removedConnectionIds.add(id);
      geometryChanged = true;
    } else if (!row.historical && result.outcome !== 'cutoff' &&
      !(result.outcome === 'unsuccessful' && result.reason === 'lookup-interrupted')) {
      writeLocalGraphConnection(graph, row, true);
      connectionIds.add(id);
      touchEndpoints(row, false);
    }
  }

  for (const { row, alias, endpoint, target, targetName, endpointName } of read?.assignments.values() ?? []) {
    const existingTarget = graph.nodes.get(target.id);
    if (!existingTarget) {
      graph.nodes.set(target.id, { ...target });
      nodeIds.add(target.id);
      geometryChanged = true;
    } else if (existingTarget.origin === 'referenced' && target.origin === 'referenced' && isUsableNodeName(target.name) &&
      (!isUsableNodeName(existingTarget.name) || compare(target.name, existingTarget.name) < 0)) {
      existingTarget.name = target.name;
      nodeIds.add(target.id);
      geometryChanged = true;
    }
    for (const port of [alias, endpoint]) {
      const existing = graph.ports.get(port.id);
      // The alias belongs to one assignment. Endpoint labels can be shared;
      // keep the existing deterministic display rule for equivalent spellings.
      if (!existing || (port === alias ? port.name !== existing.name : port.name < existing.name)) {
        graph.ports.set(port.id, { ...port });
        portIds.add(port.id);
        nodeIds.add(port.nodeId);
        geometryChanged = true;
      }
    }
    const old = graph.connections.get(row.id);
    const names = old ? assignmentNames(graph, old) : undefined;
    const retarget = !old || old.fromPortId !== row.fromPortId || old.toPortId !== row.toPortId;
    if (retarget || old.alias !== row.alias || old.historical || names?.targetName !== targetName || names.endpoint !== endpointName) {
      if (retarget && old) touchEndpoints(old, true);
      writeLocalGraphConnection(graph, row, false);
      connectionIds.add(row.id);
      touchEndpoints(row, false);
      geometryChanged ||= retarget;
    }
  }

  // Test all old sockets against final usage, after new references were installed.
  for (const id of [...possiblyUnused].sort(compare)) {
    if (index.portUses.has(id)) continue;
    if (graph.ports.delete(id)) removedPortIds.add(id);
  }
  return mutation();
}

import { NODE_WIDTH, type FixtureEdge, type FixtureNode, type FixturePort, type Point } from './fixture';
import type { LocalGraph, LocalGraphConnection, LocalGraphNode, LocalGraphPort, LocalPortKind } from './local-graph';
import { indexLocalGraphGeometry, localGraphGeometryForPositions, localPortsForNode, placeLocalGraph, type LocalGraphGeometry } from './local-placement';
import type { RemoteEnrichmentBatch } from './remote-enrichment';
import { createCardFootprint, isFullyInspected } from './card-footprint';
import { projectedFootprintPreference } from './footprint-preferences';

export type LocalStatusKind = NonNullable<FixtureNode['statusKind']>;

export interface ProjectedLocalNode extends Omit<FixtureNode, 'status' | 'displayStatus' | 'statusKind' | 'displayQualifier'> {
  /** Legacy evidence status retained for graph/test consumers, not shown as the subtitle. */
  displayStatus: string;
  /** Plain-text qualifier for configured evidence; empty on clean complete reads. */
  displayQualifier: string;
  statusKind: LocalStatusKind;
  hostKind: NonNullable<FixtureNode['hostKind']>;
  origin: NonNullable<FixtureNode['origin']>;
  localPathName?: string;
  hostDescription: string;
}

export interface ProjectedLocalEdge extends FixtureEdge {
  selfLoop: boolean;
}

export interface LocalGraphProjection {
  nodes: ProjectedLocalNode[];
  edges: ProjectedLocalEdge[];
  /** Renderer socket index; opaque safe IDs, never label-derived. */
  socketIds: ReadonlyMap<string, string>;
  summary: string;
  conflicts: LocalGraph['conflicts'];
  incompleteAssignments: number;
}

const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

// Renderer IDs frequently re-encode tuple punctuation and ASCII logical keys.
// Keep a fixed alphabet, not an unbounded cache of graph names.
const asciiHex = Array.from({ length: 128 }, (_, i) => i.toString(16).padStart(4, '0'));

export function safeRendererId(prefix: string, value: string): string {
  // Encode UTF-16 code units, including unmatched surrogates, with an ASCII-only alphabet.
  let encoded = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    encoded += asciiHex[code] ?? code.toString(16).padStart(4, '0');
  }
  return `${prefix}-${encoded || 'empty'}`;
}

export const localCardId = (id: string): string => safeRendererId('n', id);
export const localWireId = (id: string): string => safeRendererId('e', id);

const portDirection = (kind: LocalPortKind): FixturePort['direction'] =>
  kind === 'remote-action' || kind === 'local-event' ? 'out' : 'in';

export function projectLocalPort(port: LocalGraphPort): FixturePort {
  const direction = portDirection(port.kind);
  return { id: safeRendererId('p', port.id), label: port.name, direction, side: direction === 'out' ? 'right' : 'left', localKind: port.kind };
}

export function projectLocalCardStatus(node: LocalGraphNode): Pick<ProjectedLocalNode, 'displayStatus' | 'displayQualifier' | 'statusKind' | 'hostKind' | 'iconHost' | 'hostDescription' | 'tooltip'> {
  let status: Pick<ProjectedLocalNode, 'displayStatus' | 'displayQualifier' | 'statusKind'>;
  if (node.origin === 'referenced') {
    switch (node.inspectionState) {
      case 'read': status = { displayStatus: '', displayQualifier: '', statusKind: 'referenced' }; break;
      case 'partial': status = { displayStatus: 'Bindings partially loaded', displayQualifier: 'Bindings partially loaded', statusKind: 'partial' }; break;
      case 'failed': {
        const failureText = inspectionDescription(node);
        status = { displayStatus: failureText, displayQualifier: failureText, statusKind: 'partial' };
        break;
      }
      case 'cutoff': status = { displayStatus: 'Inspection stopped at cutoff', displayQualifier: 'Inspection stopped at cutoff', statusKind: 'referenced' }; break;
      default: {
        const description = inspectionDescription(node);
        status = { displayStatus: description, displayQualifier: description, statusKind: 'referenced' };
        break;
      }
    }
  } else if (node.bindingsRead === 'unread' || node.bindingsRead === 'not-requested') {
    const description = inspectionDescription(node);
    status = { displayStatus: description, displayQualifier: description, statusKind: 'partial' };
  }
  else if (node.bindingsRead === 'partial') status = { displayStatus: 'Bindings partially loaded', displayQualifier: 'Bindings partially loaded', statusKind: 'partial' };
  else status = { displayStatus: '', displayQualifier: '', statusKind: 'local' };
  return { ...status, ...hostPresentation(node), tooltip: cardTooltip(node) };
}

function hostPresentation(node: LocalGraphNode): Pick<ProjectedLocalNode, 'hostKind' | 'iconHost' | 'hostDescription'> {
  if (node.origin === 'local') {
    const servingHost = typeof window === 'undefined' ? '' : window.location.host;
    return { hostKind: 'local', ...(servingHost ? { iconHost: servingHost } : {}), hostDescription: 'Hosted on this page’s Nodel server.' };
  }
  if (node.hostEvidence) return { hostKind: 'remote', iconHost: node.hostEvidence, hostDescription: `Advertised host: ${node.hostEvidence}.` };
  return { hostKind: 'unknown', hostDescription: 'Host location is unknown; no unambiguous distinct host was established.' };
}

function cardTooltip(node: LocalGraphNode): string {
  const host = hostPresentation(node).hostDescription;
  const complete = node.origin === 'local' ? node.bindingsRead === 'read' : node.inspectionState === 'read';
  if (!complete) {
    const outcome = inspectionDescription(node);
    const detail = outcome === 'Unreachable' ? 'Unreachable from this view; this does not establish that the node is offline.' : `${outcome}.`;
    return boundTooltip(`${host} ${detail}`);
  }
  if (!node.bindingCounts) return boundTooltip(`${host} Inspection succeeded; binding count is unavailable.`);
  const { set, total } = node.bindingCounts;
  const unassigned = total - set;
  const unassignedText = unassigned === 0 ? 'none unassigned' : `${unassigned} unassigned binding${unassigned === 1 ? '' : 's'}`;
  return boundTooltip(`${host} Inspection succeeded; ${total} configured ${total === 1 ? 'binding' : 'bindings'}, ${unassignedText}.`);
}

function inspectionDescription(node: LocalGraphNode): string {
  if (node.origin === 'local') {
    if (node.bindingsRead === 'partial') return 'Bindings partially loaded';
    switch (node.localReadFailure) {
      case 'unreachable': return 'Unreachable';
      case 'identity-unresolved': return 'Identity unresolved';
      case 'invalid': return 'Invalid response';
      default: return 'Not inspected';
    }
  }
  if (node.lookupState === 'invalid') return 'Invalid discovery response';
  if (node.lookupState === 'failed') return 'Lookup failed';
  if (node.lookupState === 'blocked') return node.displayFailure === 'Identity unresolved' ? 'Identity unresolved' : 'Remote route blocked';
  if (node.lookupState === 'no-route') return 'No advertised route';
  switch (node.inspectionState) {
    case 'read': return 'Inspection succeeded';
    case 'partial': return 'Bindings partially loaded';
    case 'failed': return failureStatus(node);
    case 'cutoff': return 'Inspection stopped at cutoff';
    default:
      return 'Not inspected';
  }
}

function failureStatus(node: LocalGraphNode): string {
  if (node.lookupState === 'blocked' && node.displayFailure?.toLowerCase().includes('identity')) return 'Identity unresolved';
  if (node.lookupState === 'invalid' && node.displayFailure?.includes('lookup')) return 'Invalid discovery response';
  if (node.lookupState === 'failed' && node.displayFailure?.toLowerCase().includes('discovery')) return 'Lookup failed';
  return node.displayFailure ?? 'Remote inspection failed';
}

function boundTooltip(text: string): string {
  const characters = Array.from(text);
  return characters.length <= 320 ? text : `${characters.slice(0, 317).join('')}…`;
}

export function projectLocalCard(node: LocalGraphNode, ports: readonly FixturePort[], point: Point, viewportHeight?: number): ProjectedLocalNode {
  return { id: localCardId(node.id), logicalKey: node.key, name: node.name, x: point.x, y: point.y, width: NODE_WIDTH, ports,
    ...(viewportHeight !== undefined ? { footprint: createCardFootprint(ports, isFullyInspected(node), viewportHeight, projectedFootprintPreference(node.key)) } : {}),
    origin: node.origin, ...(node.localPathName ? { localPathName: node.localPathName } : {}), ...projectLocalCardStatus(node) };
}

export function projectLocalWire(graph: LocalGraph, connection: LocalGraphConnection, portIds: ReadonlyMap<string, string>): ProjectedLocalEdge {
  const from = graph.ports.get(connection.fromPortId)!;
  const to = graph.ports.get(connection.toPortId)!;
  const endpoint = connection.kind === 'event' ? from : to;
  const ownerKey = graph.nodes.get(connection.ownerId)?.key;
  const targetKey = graph.nodes.get(endpoint.nodeId)?.key;
  return {
    id: localWireId(connection.id),
    from: { nodeId: localCardId(from.nodeId), portId: portIds.get(from.id)! },
    to: { nodeId: localCardId(to.nodeId), portId: portIds.get(to.id)! },
    selfLoop: from.nodeId === to.nodeId,
    bindingKind: connection.kind,
    bindingAlias: connection.alias,
    ownerId: localCardId(connection.ownerId),
    ...(ownerKey && targetKey ? { rememberedAssignment: { ownerKey, targetKey, kind: connection.kind, alias: connection.alias, endpoint: endpoint.name } } : {})
  };
}

export function createLocalSummary(graph: LocalGraph): () => string {
  let locals = 0;
  let unread = 0;
  let partial = 0;
  for (const node of graph.nodes.values()) {
    if (node.origin !== 'local') continue;
    locals += 1;
    if (node.bindingsRead === 'unread' || node.bindingsRead === 'not-requested') unread += 1;
    if (node.bindingsRead === 'partial') partial += 1;
  }
  return () => {
    const parts = [`${locals} local`, `${graph.nodes.size - locals} referenced`, `${graph.connections.size} configured`];
    if (unread) parts.push(`${unread} local unread`);
    if (partial) parts.push(`${partial} local partial`);
    if (graph.incompleteAssignments) parts.push(`${graph.incompleteAssignments} incomplete`);
    if (graph.conflicts.length) parts.push(`${graph.conflicts.length} conflicts`);
    return parts.join(' · ');
  };
}

/** A disjoint tally over every logical card currently in the scene. */
export type TopologySchedulerLifecycle = 'pending' | 'running' | 'paused' | 'settled';

export function localTopologyProgressSummary(
  graph: LocalGraph,
  changes: RemoteEnrichmentBatch<LocalGraph>,
  lifecycle?: TopologySchedulerLifecycle
): string {
  const totals = { complete: 0, partial: 0, notInspected: 0, noRoute: 0, unreachable: 0, invalid: 0, lookupFailed: 0, unresolved: 0, blocked: 0 };
  for (const node of graph.nodes.values()) {
    if (node.origin === 'local') {
      if (node.bindingsRead === 'read') totals.complete += 1;
      else if (node.bindingsRead === 'partial') totals.partial += 1;
      else if (node.localReadFailure === 'unreachable') totals.unreachable += 1;
      else if (node.localReadFailure === 'invalid') totals.invalid += 1;
      else if (node.localReadFailure === 'identity-unresolved') totals.unresolved += 1;
      else if (node.localReadFailure === 'not-inspected' ||
        ((node.localReadFailure === 'queued' || node.localReadFailure === undefined) && changes.finish === 'complete' && changes.counts.pending === 0)) totals.notInspected += 1;
      continue;
    }
    if (node.lookupState === 'no-route') { totals.noRoute += 1; continue; }
    if (node.lookupState === 'invalid') { totals.invalid += 1; continue; }
    if (node.lookupState === 'failed') { totals.lookupFailed += 1; continue; }
    if (node.lookupState === 'blocked') {
      if (node.displayFailure === 'Identity unresolved') totals.unresolved += 1;
      else totals.blocked += 1;
      continue;
    }
    if (node.inspectionState === 'read') totals.complete += 1;
    else if (node.inspectionState === 'partial') totals.partial += 1;
    else if (node.inspectionState === 'cutoff' || node.inspectionState === 'not-inspected') totals.notInspected += 1;
    else if (node.inspectionState === 'failed' && node.displayFailure === 'Invalid response') totals.invalid += 1;
    else if (node.inspectionState === 'failed') totals.unreachable += 1;
    else if (changes.finish === 'complete' && changes.counts.pending === 0) totals.notInspected += 1;
  }

  const parts = [`${graph.nodes.size} nodes`, `${totals.complete} complete`, `${totals.partial} partial`, `${changes.counts.pending} queued`, `${totals.notInspected} terminal not inspected`];
  if (totals.noRoute) parts.push(`${totals.noRoute} no-route`);
  if (totals.unreachable) parts.push(`${totals.unreachable} unreachable`);
  if (totals.invalid) parts.push(`${totals.invalid} invalid`);
  if (totals.lookupFailed) parts.push(`${totals.lookupFailed} lookup failed`);
  if (totals.unresolved) parts.push(`${totals.unresolved} identity unresolved`);
  if (totals.blocked) parts.push(`${totals.blocked} route blocked`);

  const localComplete = changes.inventory.local === 'known';
  const httpComplete = changes.inventory.state === 'complete';
  if (changes.inventory.local === 'unknown') parts.push('local inventory unavailable');
  else if (changes.inventory.local === 'limited') parts.push('local inventory limited');
  if (changes.inventory.state === 'pending') parts.push('HTTP inventory pending');
  else if (changes.inventory.state === 'limited') parts.push('HTTP inventory limited');
  else if (changes.inventory.state === 'failed') parts.push('HTTP inventory failed');
  if (!localComplete || !httpComplete) parts.push('coverage limited');
  else parts.push('inventory coverage complete');
  const scheduler = lifecycle ?? (changes.paused ? 'paused' : changes.finish === 'complete' ? 'settled' : 'running');
  parts.push(`scheduler ${scheduler}`);
  return parts.join(' · ');
}

/** Initial projection; enrichment uses the same keyed helpers without visiting the whole graph. */
export function projectLocalGraph(
  graph: LocalGraph,
  positions?: ReadonlyMap<string, Point>,
  geometry?: LocalGraphGeometry,
  viewportHeight?: number
): LocalGraphProjection {
  const indexed = geometry ?? (positions ? localGraphGeometryForPositions(graph, positions) : undefined) ?? indexLocalGraphGeometry(graph, viewportHeight);
  const placed = positions ?? placeLocalGraph(graph, {}, indexed);
  const portIds = new Map<string, string>();
  const nodes = [...graph.nodes.values()].sort((a, b) => compareText(a.key, b.key)).map((node) => {
    const ports = localPortsForNode(graph, node.id, indexed).map((port) => {
      const projected = projectLocalPort(port);
      portIds.set(port.id, projected.id);
      return projected;
    });
    return projectLocalCard(node, ports, placed.get(node.id) ?? { x: 0, y: 0 }, viewportHeight ?? indexed.viewportHeight);
  });
  const edges = [...graph.connections.values()].sort((a, b) => compareText(a.id, b.id)).map((connection) => {
    return projectLocalWire(graph, connection, portIds);
  });
  return { nodes, edges, socketIds: portIds, summary: createLocalSummary(graph)(), conflicts: graph.conflicts, incompleteAssignments: graph.incompleteAssignments };
}

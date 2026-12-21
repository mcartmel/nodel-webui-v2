import { cardHeight, type FixtureNode } from './fixture';
import { placeEnrichedPeer } from './enrichment-placement';
import { applyRemoteDiscovery, applyRemoteEnrichmentResult, localGraphExactAssignment, type LocalGraph, type LocalGraphConnection, type LocalGraphMutation, type LocalGraphNode } from './local-graph';
import type { LocalSnapshot } from './local-snapshot';
import { mergePreviewLocalInventory } from './preview-coordinator';
import { reconcileOwner } from './owner-reconciliation';
import { applyRefreshDiscovery, isOwnerRefreshObservation, lastKnownAt, mergeRefreshLocalInventory, noteLocalObservation, noteNodeObservation, noteRefreshedOwner, retireRemoteOwners } from './remembered-projection';
import { compareLocalPorts, disconnectedInventoryAnchor, placeDisconnectedInventoryCard, placeLocalGraph } from './local-placement';
import {
  localCardId, localWireId, localTopologyProgressSummary, projectLocalCard, projectLocalCardStatus, projectLocalPort, projectLocalWire,
  type LocalGraphProjection, type ProjectedLocalEdge, type ProjectedLocalNode, type TopologySchedulerLifecycle
} from './local-projection';
import type { RemoteEnrichmentBatch, RemoteEnrichmentFailure, RemoteEnrichmentResult, RemoteDiscovery } from './remote-enrichment';

export type LocalCardPatch = Pick<ProjectedLocalNode, 'id' | 'name' | 'displayStatus' | 'displayQualifier' | 'statusKind' | 'hostKind' | 'iconHost' | 'origin' | 'hostDescription' | 'tooltip'> & { localPathName?: ProjectedLocalNode['localPathName']; ports?: ProjectedLocalNode['ports']; lastSeenAt?: number | undefined };

export interface LocalEnrichmentProjectionOptions {
  /** IDs mounted in the initial scene; omitted means the whole initial projection. */
  readonly displayedNodeIds?: Iterable<string>;
  /** Deferred advertised names remain model-only until terminal evidence or Show all. */
  readonly deferredNodeIds?: Iterable<string>;
  readonly frameBatchSize?: number;
  readonly viewportHeight?: number | (() => number);
  readonly viewportWidth?: number | (() => number);
}

export interface LocalProjectionCounts {
  readonly discovered: number;
  readonly shown: number;
  readonly inspected: number;
  readonly deferred: number;
}

/** Filter only the initial renderer projection; the backing LocalGraph remains complete. */
export function restrictLocalGraphProjection(
  graph: LocalGraph,
  projection: LocalGraphProjection,
  shownNodeIds: ReadonlySet<string>
): LocalGraphProjection {
  const shownCardIds = new Set([...shownNodeIds].map(localCardId));
  const nodes = projection.nodes.filter(({ id }) => shownCardIds.has(id));
  const edges = projection.edges.filter(({ from, to }) => shownCardIds.has(from.nodeId) && shownCardIds.has(to.nodeId));
  const socketIds = new Map([...projection.socketIds].filter(([portId]) => shownNodeIds.has(graph.ports.get(portId)?.nodeId ?? '')));
  return { ...projection, nodes, edges, socketIds };
}

interface LiveLocalScene {
  readonly nodes: ReadonlyMap<string, FixtureNode>;
  occupiedNodes?(): Iterable<FixtureNode>;
  /** Return incident wires whose attachment or routing geometry can change. */
  patchCard(card: LocalCardPatch): Iterable<string>;
  addCard(card: ProjectedLocalNode): void;
  addWire(wire: ProjectedLocalEdge): void;
}

interface RefreshLocalScene extends LiveLocalScene {
  removeWire(id: string): void;
  patchWire(wire: ProjectedLocalEdge): void;
}

/** An originally empty scan has no scene owner yet. Populate the accepted
 * graph before that renderer's first mount so initial framing sees real cards. */
export function applyUnmountedRefresh(graph: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>): void {
  const at = Date.now();
  if (batch.localSnapshot) mergeRefreshLocalInventory(graph, batch.localSnapshot, at);
  for (const discovery of batch.discoveries) applyRefreshDiscovery(graph, discovery, at);
  if (batch.retiredKeys?.size) retireRemoteOwners(graph, batch.retiredKeys, at);
  for (const result of batch.results) if (!batch.retiredKeys?.has(result.owner.key) && isOwnerRefreshObservation(graph, result)) {
    reconcileOwner(graph, result);
    noteRefreshedOwner(graph, result, at);
  }
}

const failures: Record<RemoteEnrichmentFailure, [card: string, count: string]> = {
  'lookup-timeout': ['Lookup failed', 'lookup failed'],
  'lookup-transport': ['Lookup failed', 'lookup failed'],
  'lookup-invalid-data': ['Invalid discovery response', 'invalid discovery response'],
  'lookup-limited': ['Invalid discovery response', 'invalid discovery response'],
  'lookup-interrupted': ['Not inspected', 'not inspected'],
  'no-route': ['No advertised route', 'no advertised route'],
  'policy-blocked': ['Remote route blocked', 'route blocked'],
  timeout: ['Unreachable', 'unreachable'],
  transport: ['Unreachable', 'unreachable'],
  'invalid-data': ['Invalid response', 'invalid response'],
  'prepare-failed': ['Invalid response', 'invalid response']
};

/** Index Stage A once; thereafter consume only one owner's model delta at a time. */
export class LocalEnrichmentProjection {
  private readonly portIds: Map<string, string>;
  private readonly portsByNode = new Map<string, Set<string>>();
  private readonly portOwners = new Map<string, string>();
  private readonly knownConnections: Set<string>;
  private readonly waitingConnections = new Map<string, Set<string>>();
  private readonly waitingOwners = new Map<string, Set<string>>();
  private readonly displayOverrides = new Map<string, string>();
  private readonly displayedNodeIds = new Set<string>();
  private readonly deferredNodeIds = new Set<string>();
  private readonly revealQueue = new Set<string>();
  private readonly frameBatchSize: number;
  private readonly viewportHeight: number | (() => number) | undefined;
  private readonly viewportWidth: number | (() => number) | undefined;
  private showAll = false;
  private disconnectedOrdinal = 0;
  private disconnectedAnchor?: { x: number; y: number };

  constructor(private readonly graph: LocalGraph, initial: LocalGraphProjection, options: LocalEnrichmentProjectionOptions = {}) {
    const at = Date.now();
    for (const node of graph.nodes.values()) if (lastKnownAt(node) === undefined) noteNodeObservation(node, at);
    this.portIds = new Map(initial.socketIds);
    const mountedWires = new Set(initial.edges.map(edge => edge.id));
    this.knownConnections = new Set([...graph.connections.keys()].filter(id => mountedWires.has(localWireId(id))));
    for (const id of graph.connections.keys()) if (!this.knownConnections.has(id)) this.deferConnection(id);
    this.frameBatchSize = Math.max(1, Math.floor(options.frameBatchSize ?? 8));
    this.viewportHeight = options.viewportHeight;
    this.viewportWidth = options.viewportWidth;
    const initiallyDisplayed = options.displayedNodeIds ?? initial.nodes.map(({ id }) => this.nodeIdFromCard(id));
    for (const id of initiallyDisplayed) this.displayedNodeIds.add(id);
    for (const id of options.deferredNodeIds ?? []) if (!this.displayedNodeIds.has(id)) this.deferredNodeIds.add(id);
    for (const { id, nodeId } of graph.ports.values()) this.indexPort(nodeId, id);
  }

  /** Enable the session-only Show all override and queue names in stable order. */
  revealAll(): boolean {
    this.showAll = true;
    for (const node of [...this.graph.nodes.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : 1)) {
      if (!this.displayedNodeIds.has(node.id)) this.revealQueue.add(node.id);
    }
    return this.revealQueue.size > 0;
  }

  /** Mount at most one bounded frame batch; caller schedules the next animation frame if true. */
  drainFrame(scene: LiveLocalScene, limit = this.frameBatchSize): boolean {
    const batch = [...this.revealQueue].sort((a, b) => {
      const left = this.graph.nodes.get(a)!;
      const right = this.graph.nodes.get(b)!;
      return left.key < right.key ? -1 : left.key > right.key ? 1 : left.id < right.id ? -1 : 1;
    }).slice(0, Math.max(1, Math.min(this.frameBatchSize, Math.floor(limit))));
    for (const id of batch) {
      this.revealQueue.delete(id);
      this.deferredNodeIds.delete(id);
      const node = this.graph.nodes.get(id);
      if (!node || this.displayedNodeIds.has(id)) continue;
      this.mountCard(this.projectCard(node), scene);
      this.mountWaitingConnections(id, scene);
    }
    return this.revealQueue.size > 0;
  }

  counts(): LocalProjectionCounts {
    let inspected = 0;
    for (const node of this.graph.nodes.values()) {
      if (node.origin === 'local' ? node.bindingsRead === 'read' || node.bindingsRead === 'partial'
        : node.inspectionState === 'read' || node.inspectionState === 'partial') inspected += 1;
    }
    return { discovered: this.graph.nodes.size, shown: this.displayedNodeIds.size, inspected, deferred: this.deferredNodeIds.size };
  }

  shouldOfferShowAll(): boolean { return this.deferredNodeIds.size > 0; }

  private projectPorts(nodeId: string): ProjectedLocalNode['ports'] {
    return [...(this.portsByNode.get(nodeId) ?? [])].map((portId) => this.graph.ports.get(portId)!).sort(compareLocalPorts).map((port) => {
      const projected = projectLocalPort(port);
      this.portIds.set(port.id, projected.id);
      return projected;
    });
  }

  private currentViewportHeight(): number {
    const height = typeof this.viewportHeight === 'function' ? this.viewportHeight() : this.viewportHeight;
    // Zero selects the minimum bounded row budget. Undefined would instead
    // opt out of footprints altogether, leaving early late cards uncapped.
    return height !== undefined && Number.isFinite(height) && height > 0 ? height : 0;
  }

  private currentViewportWidth(): number {
    const width = typeof this.viewportWidth === 'function' ? this.viewportWidth() : this.viewportWidth;
    return width !== undefined && Number.isFinite(width) && width > 0 ? width : 0;
  }

  private placeConnectedBatch(cards: readonly ProjectedLocalNode[], wires: readonly ProjectedLocalEdge[], scene: LiveLocalScene): void {
    if (!cards.length) return;
    const cardsById = new Map(cards.map(card => [card.id, card]));
    const placed = new Set<string>();
    const occupied = [...(scene.occupiedNodes?.() ?? scene.nodes.values())];
    type Peer = { id: string; side: -1 | 1 };
    const neighbors = new Map<string, Peer[]>();
    const link = (id: string, peer: Peer) => {
      const list = neighbors.get(id) ?? [];
      list.push(peer); neighbors.set(id, list);
    };
    for (const { from, to } of wires) {
      link(from.nodeId, { id: to.nodeId, side: 1 });
      link(to.nodeId, { id: from.nodeId, side: -1 });
    }
    const queue = [...neighbors.keys()].sort().flatMap(id => scene.nodes.get(id) ?? []);
    for (let index = 0; index < queue.length; index++) {
      const anchor = queue[index]!;
      for (const side of [1, -1] as const) {
        const peers: ProjectedLocalNode[] = [];
        for (const peer of neighbors.get(anchor.id) ?? []) {
          const card = cardsById.get(peer.id);
          if (peer.side !== side || !card || placed.has(card.id)) continue;
          placed.add(card.id); peers.push(card);
        }
        if (!peers.length) continue;
        peers.sort((a, b) => a.id < b.id ? -1 : 1);
        if (peers.length === 1) Object.assign(peers[0]!, placeEnrichedPeer(peers[0]!, anchor, side, occupied));
        else {
          // Pack siblings into viewport-sized height-balanced columns. Sweep
          // each obstacle once, then reserve the whole group before next seed.
          const gap = 28, width = Math.max(...peers.map(card => card.width));
          const viewHeight = Math.max(320, this.currentViewportHeight() || 768);
          const columns = peers.length > 12 ? Math.max(2, Math.min(8,
            Math.ceil(peers.reduce((sum, card) => sum + cardHeight(card) + gap, 0) / (viewHeight * 1.5)))) : 1;
          let start = 0;
          for (let column = 0; column < columns; column += 1) {
            const remainingColumns = columns - column;
            const maxEnd = peers.length - (remainingColumns - 1);
            const target = peers.slice(start).reduce((sum, card) => sum + cardHeight(card) + gap, 0) / remainingColumns;
            let end = start, columnHeight = 0;
            while (end < maxEnd && (columnHeight < target || end === start)) columnHeight += cardHeight(peers[end++]!) + gap;
            if (column === columns - 1) end = peers.length;
            const group = peers.slice(start, end);
            start = end;
            const x = side === 1 ? anchor.x + anchor.width + 150 + column * (width + 150) : anchor.x - width - 150 - column * (width + 150);
            const obstacles = occupied.filter(card => card.x < x + width + gap && x < card.x + card.width + gap).sort((a, b) => a.y - b.y);
            let cursor = 0, y = anchor.y - columnHeight / 2;
            for (const card of group) {
              const height = cardHeight(card);
              while (cursor < obstacles.length && obstacles[cursor]!.y < y + height + gap) {
                const other = obstacles[cursor++]!;
                y = Math.max(y, other.y + cardHeight(other) + gap);
              }
              Object.assign(card, { x, y }); y += height + gap;
            }
          }
        }
        for (const card of peers) { occupied.push(card); queue.push(card); }
      }
    }

    const unplacedIds = new Set(cards.filter(card => !placed.has(card.id)).map(card => this.nodeIdFromCard(card.id)));
    if (!unplacedIds.size) return;
    const isolated = [...unplacedIds].filter((id) => !(neighbors.get(localCardId(id))?.length)).sort();
    const stagedIsolated: FixtureNode[] = [];
    for (const id of isolated) {
      const card = cardsById.get(localCardId(id))!;
      this.positionDisconnectedCard(card, scene, stagedIsolated);
      stagedIsolated.push(card);
      unplacedIds.delete(id);
    }
    if (!unplacedIds.size) return;
    const subgraph: LocalGraph = {
      ...this.graph,
      nodes: new Map([...this.graph.nodes].filter(([id]) => unplacedIds.has(id))),
      ports: new Map([...this.graph.ports].filter(([, port]) => unplacedIds.has(port.nodeId))),
      connections: new Map([...this.graph.connections].filter(([, connection]) => {
        const from = this.graph.ports.get(connection.fromPortId)?.nodeId;
        const to = this.graph.ports.get(connection.toPortId)?.nodeId;
        return !!from && !!to && unplacedIds.has(from) && unplacedIds.has(to);
      }))
    };
    const positions = placeLocalGraph(subgraph, { viewportHeight: this.currentViewportHeight(), viewportWidth: this.currentViewportWidth() });
    const laidOut = [...positions.values()];
    const minimumX = Math.min(0, ...laidOut.map(({ x }) => x));
    const minimumY = Math.min(0, ...laidOut.map(({ y }) => y));
    const anchor = occupied.length ? disconnectedInventoryAnchor(occupied) : { x: 0, y: 0 };
    for (const nodeId of unplacedIds) {
      const card = cardsById.get(localCardId(nodeId))!;
      const point = positions.get(nodeId) ?? { x: 0, y: 0 };
      card.x = anchor.x + point.x - minimumX;
      card.y = anchor.y + point.y - minimumY;
    }
  }

  private mountCard(card: ProjectedLocalNode, scene: LiveLocalScene): void {
    const nodeId = this.nodeIdFromCard(card.id);
    if (this.displayedNodeIds.has(nodeId)) return;
    this.positionDisconnectedCard(card, scene);
    this.displayedNodeIds.add(nodeId);
    scene.addCard(card);
  }

  private deferConnection(id: string): void {
    const connection = this.graph.connections.get(id);
    if (!connection) return;
    const owners = new Set<string>();
    for (const port of [connection.fromPortId, connection.toPortId]) {
      const node = this.graph.ports.get(port)?.nodeId;
      if (!node) continue;
      owners.add(node);
      let waiting = this.waitingConnections.get(node);
      if (!waiting) this.waitingConnections.set(node, waiting = new Set());
      waiting.add(id);
    }
    if (owners.size) this.waitingOwners.set(id, owners);
  }

  private forgetWaitingConnection(id: string): void {
    for (const nodeId of this.waitingOwners.get(id) ?? []) {
      const waiting = this.waitingConnections.get(nodeId);
      waiting?.delete(id);
      if (!waiting?.size) this.waitingConnections.delete(nodeId);
    }
    this.waitingOwners.delete(id);
  }

  private mountWaitingConnections(id: string, scene: LiveLocalScene, dirty?: Set<string>): void {
    const waiting = this.waitingConnections.get(id);
    if (!waiting) return;
    for (const key of waiting) {
      if (this.knownConnections.has(key)) { this.forgetWaitingConnection(key); continue; }
      const connection = this.graph.connections.get(key);
      if (!connection || !this.portIds.has(connection.fromPortId) || !this.portIds.has(connection.toPortId)) continue;
      const wire = this.projectWire(connection);
      if (!scene.nodes.has(wire.from.nodeId) || !scene.nodes.has(wire.to.nodeId)) continue;
      this.forgetWaitingConnection(key);
      this.knownConnections.add(key); scene.addWire(wire);
      if (dirty) dirty.add(wire.id);
    }
    if (!waiting.size) this.waitingConnections.delete(id);
  }

  private positionDisconnectedCard(card: ProjectedLocalNode, scene: LiveLocalScene, staged: readonly FixtureNode[] = []): void {
    this.disconnectedAnchor ??= disconnectedInventoryAnchor(scene.nodes.values());
    const { position, nextSlot } = placeDisconnectedInventoryCard(card, this.disconnectedOrdinal, this.disconnectedAnchor,
      [...(scene.occupiedNodes?.() ?? scene.nodes.values()), ...staged]);
    this.disconnectedOrdinal = nextSlot;
    card.x = position.x;
    card.y = position.y;
  }

  private nodeIdFromCard(cardId: string): string {
    for (const id of this.graph.nodes.keys()) if (localCardId(id) === cardId) return id;
    return cardId;
  }

  private indexPort(nodeId: string, id: string): void {
    const ports = this.portsByNode.get(nodeId) ?? new Set<string>();
    ports.add(id);
    this.portsByNode.set(nodeId, ports);
    this.portOwners.set(id, nodeId);
  }

  private projectWire(connection: LocalGraphConnection): ProjectedLocalEdge {
    const wire = projectLocalWire(this.graph, connection, this.portIds);
    const exact = localGraphExactAssignment(connection);
    if (wire.rememberedAssignment && exact) wire.rememberedAssignment = { ...wire.rememberedAssignment, endpoint: exact.endpoint };
    if (connection.historical) wire.historical = true;
    return wire;
  }

  private cardStatus(node: LocalGraphNode): ReturnType<typeof projectLocalCardStatus> & Pick<FixtureNode, 'lastSeenAt'> {
    const { iconHost, ...status } = projectLocalCardStatus(node);
    const lastSeenAt = lastKnownAt(node);
    if (lastSeenAt !== undefined) return { ...status, lastSeenAt, displayStatus: 'Unconfirmed / last seen',
      displayQualifier: 'Unconfirmed / last seen', hostKind: 'unknown', hostDescription: 'Last-known node; current host is unconfirmed.',
      tooltip: 'Last-known node; current host and bindings are unconfirmed.' };
    return { ...status, displayStatus: this.displayOverrides.get(node.id) ?? status.displayStatus,
      ...(iconHost === undefined ? {} : { iconHost }) };
  }

  private projectCard(node: LocalGraphNode): ProjectedLocalNode {
    const { iconHost: _iconHost, ...card } = projectLocalCard(node, this.projectPorts(node.id), { x: 0, y: 0 }, this.currentViewportHeight());
    return { ...card, ...this.cardStatus(node) };
  }

  /** Publish inventory evidence independently from binding results. */
  applyDiscoveries(discoveries: readonly RemoteDiscovery[], scene: LiveLocalScene, refresh = false): void {
    const inserted: ProjectedLocalNode[] = [];
    const at = Date.now();
    for (const discovery of discoveries) {
      const changed = refresh ? applyRefreshDiscovery(this.graph, discovery, at) : applyRemoteDiscovery(this.graph, discovery).nodeIds;
      const node = this.graph.nodes.get(discovery.owner.id);
      if (!node) continue;
      if (!refresh && changed.length && discovery.lookupState === 'found') noteNodeObservation(node, at);
      if (!changed.length) continue;
      const cardId = localCardId(node.id);
      const status = this.cardStatus(node);
      if (scene.nodes.has(cardId)) {
        scene.patchCard({ id: cardId, name: node.name, origin: node.origin, localPathName: node.localPathName, ...status,
          ...(refresh ? { lastSeenAt: status.lastSeenAt } : {}) });
      } else {
        const terminal = node.origin === 'local' || node.inspectionState === 'read' || node.inspectionState === 'partial' ||
          node.inspectionState === 'failed' || node.inspectionState === 'cutoff' ||
          node.lookupState === 'no-route' || node.lookupState === 'invalid' || node.lookupState === 'failed' || node.lookupState === 'blocked' ||
          [...this.graph.connections.values()].some((wire) => this.graph.ports.get(wire.fromPortId)?.nodeId === node.id || this.graph.ports.get(wire.toPortId)?.nodeId === node.id);
        if (this.showAll) this.revealQueue.add(node.id);
        else if (this.deferredNodeIds.has(node.id) || (this.graph.nodes.size > 40 && !terminal)) this.deferredNodeIds.add(node.id);
        else inserted.push(this.projectCard(node));
      }
    }
    if (!inserted.length) return;

    // Disconnected inventory cards occupy a deterministic wrapping grid beyond
    // current groups instead of stacking at the origin or moving known cards.
    this.disconnectedAnchor ??= disconnectedInventoryAnchor(scene.nodes.values());
    inserted.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const card of inserted) {
      this.mountCard(card, scene);
      this.mountWaitingConnections(this.nodeIdFromCard(card.id), scene);
    }
  }

  /** Promote inventory-only local names; their later binding result flows through apply(). */
  applyLocalInventory(snapshot: LocalSnapshot, scene: LiveLocalScene): Set<string> {
    const previousConnections = new Set(this.graph.connections.keys());
    const changedNodes = mergePreviewLocalInventory(this.graph, snapshot);
    const at = Date.now();
    for (const node of changedNodes) noteLocalObservation(node, at);
    if (!changedNodes.length) return new Set();
    const changedIds = new Set(changedNodes.map(({ id }) => id));
    for (const port of this.graph.ports.values()) if (changedIds.has(port.nodeId)) this.indexPort(port.nodeId, port.id);

    const newlyConnectedNodeIds = new Set<string>();
    const newConnections = [...this.graph.connections.values()].filter(({ id }) => !previousConnections.has(id));
    for (const connection of newConnections) {
      const from = this.graph.ports.get(connection.fromPortId)?.nodeId;
      const to = this.graph.ports.get(connection.toPortId)?.nodeId;
      if (from) newlyConnectedNodeIds.add(from);
      if (to) newlyConnectedNodeIds.add(to);
    }
    const toMount = new Set([...changedIds, ...newlyConnectedNodeIds]);
    const portList = (nodeId: string) => [...(this.portsByNode.get(nodeId) ?? [])]
      .map((portId) => this.graph.ports.get(portId)!).sort(compareLocalPorts).map((port) => {
        const projected = projectLocalPort(port);
        this.portIds.set(port.id, projected.id);
        return projected;
      });
    const inserted: ProjectedLocalNode[] = [];
    const dirtyWires = new Set<string>();
    for (const id of toMount) {
      const node = this.graph.nodes.get(id);
      if (!node) continue;
      const cardId = localCardId(id);
      if (scene.nodes.has(cardId)) {
        this.displayedNodeIds.add(id);
        const patch = { id: cardId, name: node.name, origin: node.origin, localPathName: node.localPathName, ...projectLocalCardStatus(node), ports: portList(id) };
        for (const wireId of scene.patchCard(patch)) dirtyWires.add(wireId);
      } else inserted.push(projectLocalCard(node, portList(id), { x: 0, y: 0 }, this.currentViewportHeight()));
    }
    const unmountedConnections = newConnections.filter(connection => !this.knownConnections.has(connection.id));
    const newWires = unmountedConnections.map(connection => projectLocalWire(this.graph, connection, this.portIds));
    this.placeConnectedBatch(inserted, newWires, scene);
    for (const card of inserted) {
      const nodeId = this.nodeIdFromCard(card.id);
      this.displayedNodeIds.add(nodeId);
      this.deferredNodeIds.delete(nodeId);
      scene.addCard(card);
    }
    for (const connection of unmountedConnections) this.knownConnections.add(connection.id);
    for (const wire of newWires) {
      scene.addWire(wire);
      dirtyWires.add(wire.id);
    }
    for (const id of toMount) this.mountWaitingConnections(id, scene, dirtyWires);
    return dirtyWires;
  }

  applyRefreshLocalInventory(snapshot: LocalSnapshot, scene: RefreshLocalScene): Set<string> {
    const { changed, historicalWires } = mergeRefreshLocalInventory(this.graph, snapshot, Date.now());
    for (const node of changed) this.displayOverrides.delete(node.id);
    return this.publishResult({ nodeIds: changed.map(({ id }) => id),
      portIds: [], connectionIds: historicalWires, geometryChanged: false }, scene, undefined, undefined, scene);
  }

  retireRemoteOwners(keys: ReadonlySet<string>, scene: RefreshLocalScene): void {
    const { missing, historicalWires } = retireRemoteOwners(this.graph, keys, Date.now());
    for (const node of missing) this.displayOverrides.delete(node.id);
    this.publishResult({ nodeIds: missing.filter(({ id }) => scene.nodes.has(localCardId(id))).map(({ id }) => id), portIds: [],
      connectionIds: historicalWires.filter(id => this.knownConnections.has(id)), geometryChanged: false },
      scene, undefined, undefined, scene);
  }

  apply(result: RemoteEnrichmentResult<LocalGraph>, scene: LiveLocalScene): Set<string> {
    const { graph } = this;
    const ownerId = result.owner.id;
    const delta = applyRemoteEnrichmentResult(graph, result);
    if (result.outcome === 'unsuccessful') {
      const failedNode = graph.nodes.get(ownerId)!;
      failedNode.inspectionState = result.reason === 'lookup-interrupted' ? 'not-inspected' : 'failed';
      const failure = result.reason === 'policy-blocked' && result.issues.includes('identity-conflict')
        ? 'Identity unresolved' : failures[result.reason][0];
      failedNode.displayFailure = failure;
      this.displayOverrides.set(ownerId, failure);
      failedNode.lookupState = result.reason === 'lookup-interrupted' ? 'pending'
        : result.reason === 'lookup-invalid-data' || result.reason === 'lookup-limited' ? 'invalid'
        : result.reason === 'lookup-timeout' || result.reason === 'lookup-transport' ? 'failed' : result.lookupState;
    } else {
      this.displayOverrides.delete(ownerId);
      const owner = graph.nodes.get(ownerId)!;
      delete owner.displayFailure;
      if (result.outcome === 'cutoff') owner.displayFailure = 'Inspection stopped at cutoff';
      else if (result.outcome === 'partial') owner.displayFailure = 'Bindings partially loaded';
      if (result.outcome === 'partial') this.displayOverrides.set(ownerId, 'Bindings partially loaded');
    }
    return this.publishResult(delta, scene, ownerId);
  }

  applyRefresh(result: RemoteEnrichmentResult<LocalGraph>, scene: RefreshLocalScene): Set<string> {
    if (!isOwnerRefreshObservation(this.graph, result)) return new Set();
    const mutation = reconcileOwner(this.graph, result);
    const delta = noteRefreshedOwner(this.graph, result, Date.now()) && !mutation.nodeIds.includes(result.owner.id)
      ? { ...mutation, nodeIds: [...mutation.nodeIds, result.owner.id] } : mutation;
    this.displayOverrides.delete(result.owner.id);
    for (const id of delta.removedConnectionIds) {
      this.forgetWaitingConnection(id);
      if (this.knownConnections.delete(id)) scene.removeWire(localWireId(id));
    }
    const removedFrom = new Set<string>();
    for (const id of delta.removedPortIds) {
      const owner = this.portOwners.get(id);
      if (owner !== undefined) {
        removedFrom.add(owner);
        const ports = this.portsByNode.get(owner);
        ports?.delete(id);
        if (!ports?.size) this.portsByNode.delete(owner);
      }
      this.portIds.delete(id);
      this.portOwners.delete(id);
    }
    return this.publishResult(delta, scene, undefined, removedFrom, scene);
  }

  private publishResult(delta: LocalGraphMutation, scene: LiveLocalScene, terminalOwner?: string,
    rowsChanged = new Set<string>(), refreshScene?: RefreshLocalScene): Set<string> {
    const { graph } = this;
    const dirtyWires = new Set<string>();
    for (const portId of delta.portIds) {
      const port = graph.ports.get(portId)!;
      this.indexPort(port.nodeId, portId);
      rowsChanged.add(port.nodeId);
    }
    const insertions: ProjectedLocalNode[] = [];
    const nodesToProject = new Set([...delta.nodeIds, ...rowsChanged]);
    if (terminalOwner) nodesToProject.add(terminalOwner); // Stage A may settle a deferred name-only owner.
    for (const id of delta.connectionIds) {
      const connection = graph.connections.get(id);
      if (!connection) continue;
      const from = graph.ports.get(connection.fromPortId)?.nodeId;
      const to = graph.ports.get(connection.toPortId)?.nodeId;
      if (from) nodesToProject.add(from);
      if (to) nodesToProject.add(to);
    }
    // Use the mutation's logical-ID order for peers first inserted by this result.
    for (const id of [...nodesToProject].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)) {
      const node = graph.nodes.get(id);
      if (!node) continue;
      const cardId = localCardId(id);
      const status = this.cardStatus(node);
      if (scene.nodes.has(cardId)) {
        this.displayedNodeIds.add(id);
        this.deferredNodeIds.delete(id);
        const patch = { id: cardId, name: node.name, origin: node.origin, localPathName: node.localPathName, ...status,
          ...(refreshScene ? { lastSeenAt: status.lastSeenAt } : {}), ...(rowsChanged.has(id) ? { ports: this.projectPorts(id) } : {}) };
        for (const dirty of scene.patchCard(patch)) dirtyWires.add(dirty);
      } else {
        insertions.push(this.projectCard(node));
      }
    }

    // Scope flow-side decisions to these new wires so later references never move a peer.
    const newWires: ProjectedLocalEdge[] = [];
    const changedWires: ProjectedLocalEdge[] = [];
    for (const id of delta.connectionIds) {
      const connection = graph.connections.get(id);
      if (!connection) continue;
      this.forgetWaitingConnection(id);
      if (this.knownConnections.has(id)) {
        if (refreshScene) changedWires.push(this.projectWire(connection));
        continue;
      }
      const wire = this.projectWire(connection);
      this.knownConnections.add(id);
      newWires.push(wire);
    }
    this.placeConnectedBatch(insertions, refreshScene ? [...newWires, ...changedWires] : newWires, scene);
    for (const card of insertions) {
      const nodeId = this.nodeIdFromCard(card.id);
      this.displayedNodeIds.add(nodeId);
      this.deferredNodeIds.delete(nodeId);
      scene.addCard(card);
    }
    for (const wire of newWires) {
      scene.addWire(wire);
      dirtyWires.add(wire.id);
    }
    for (const wire of changedWires) refreshScene!.patchWire(wire);
    for (const id of nodesToProject) this.mountWaitingConnections(id, scene, dirtyWires);
    return dirtyWires;
  }

  summary(changes: RemoteEnrichmentBatch<LocalGraph>, lifecycle?: TopologySchedulerLifecycle): string {
    const counts = this.counts();
    const shown = `${counts.discovered} discovered · ${counts.shown} shown · ${counts.inspected} inspected`;
    const deferred = counts.deferred ? ` · ${counts.deferred} deferred` : '';
    return `${shown}${deferred} · ${localTopologyProgressSummary(this.graph, changes, lifecycle)}`;
  }
}

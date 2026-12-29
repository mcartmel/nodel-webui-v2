import { createCardFootprint, footprintHeight, FOOTPRINT_GUTTER, MAX_PORT_ROWS, MAX_PHYSICAL_PORT_ROWS, type FootprintPreference } from './card-footprint';
import { ownerFromName } from './enrichment-transport';
import { cardHeight, NODE_WIDTH, type FixtureNode, type Point } from './fixture';
import { applyRemoteDiscovery, buildLocalGraph, localGraphBindingId, localGraphExactAssignment, localGraphNodeId, localGraphOwnerIndex, localGraphPortId, localNodeKey, writeLocalGraphConnection, type LocalGraph, type LocalGraphNode } from './local-graph';
import { assertLocalInventoryMembership, type LocalSnapshot } from './local-snapshot';
import { compareLocalPorts, selectLocalGraphMembership } from './local-placement';
import { localCardId, projectLocalCard, projectLocalPort, safeRendererId, type ProjectedLocalEdge } from './local-projection';
import { reconcileOwner } from './owner-reconciliation';
import { applyPreviewOwnerResult, mergePreviewLocalInventory, type PreviewObservations } from './preview-coordinator';
import { rememberedOwnerEvidence, rememberedScanWarnings, type RememberedOwnerEvidence } from './remembered-map-evidence';
import { RememberedOverlay, type RememberedOverlayChange, type RememberedPort, type RememberedWire } from './remembered-map-overlay';
import type { RememberedAssignment, RememberedCard } from './remembered-map-model';
import type { RememberedViewState } from './remembered-view-state';
import type { RemoteDiscovery, RemoteEnrichmentBatch, RemoteEnrichmentResult } from './remote-enrichment';
import type { SessionCardPosition } from './session-layout';
import { inspectionPresentation } from './topology-presentation';

export const graphIdForKey = (key: string) => ownerFromName('', key).id;
export const rememberedCardId = (key: string) => localCardId(graphIdForKey(key));
export const rememberedEdgeId = (id: string) => safeRendererId('m', id);
const pointForPort = (port: RememberedPort) => ({ nodeId: rememberedCardId(port.cardKey), portId: safeRendererId('p', port.id) });

// A pending pin has no footprint yet. Reserve the largest initial window
// rather than today's viewport budget: the viewport can grow before reveal.
export const REMEMBERED_PIN_RESERVE_HEIGHT = footprintHeight({ left: MAX_PORT_ROWS, right: MAX_PORT_ROWS });

export function rememberedPinHeight(preference?: FootprintPreference, knownRows?: number): number {
  const rows = preference?.mode === 'custom' ? preference.rows
    : preference?.mode === 'compact' && preference.compactRows ? Math.max(preference.compactRows.left, preference.compactRows.right)
      : preference?.mode === 'expand' ? knownRows : undefined;
  return rows === undefined ? REMEMBERED_PIN_RESERVE_HEIGHT : footprintHeight({ left: Math.min(MAX_PHYSICAL_PORT_ROWS, rows), right: 0 });
}

export function projectRememberedWire(wire: RememberedWire): ProjectedLocalEdge {
  const from = pointForPort(wire.from), to = pointForPort(wire.to);
  return { id: rememberedEdgeId(wire.id), from, to, rememberedAssignment: wire.row,
    selfLoop: wire.row.ownerKey === wire.row.targetKey, bindingKind: wire.row.kind,
    bindingAlias: wire.row.alias, ownerId: wire.row.kind === 'action' ? from.nodeId : to.nodeId, historical: wire.evidence === 'historical' };
}

const lastSeen = new WeakMap<LocalGraphNode, number>();
const historicalSince = new WeakMap<LocalGraphNode, number>();
// A configured reference can restore a card without ever restoring its host.
const referenceOnly = new WeakSet<LocalGraphNode>();

export const lastKnownAt = (node: LocalGraphNode) => historicalSince.get(node);

export function noteNodeObservation(node: LocalGraphNode, at: number): boolean {
  referenceOnly.delete(node);
  lastSeen.set(node, at);
  return historicalSince.delete(node);
}

export function noteLocalObservation(node: LocalGraphNode, at: number): void {
  if (node.origin === 'local') noteNodeObservation(node, at);
}

/** Withdrawal of host evidence cannot prove a binding absent. Preserve identity and owned rows. */
function markLastKnown(graph: LocalGraph, node: LocalGraphNode, at: number, historicalWires: string[]): void {
  referenceOnly.delete(node);
  if (!historicalSince.has(node)) historicalSince.set(node, lastSeen.get(node) ?? at);
  node.origin = 'referenced';
  node.bindingsRead = 'not-requested';
  delete node.localPathName;
  delete node.localReadFailure;
  delete node.inspectionState;
  delete node.lookupState;
  delete node.hostEvidence;
  delete node.inspectionKey;
  for (const id of localGraphOwnerIndex(graph).connections.get(node.id) ?? []) {
    const wire = graph.connections.get(id)!;
    if (wire.historical) continue;
    writeLocalGraphConnection(graph, wire, true);
    historicalWires.push(id);
  }
}

/** Only the scan coordinator supplies these keys; a targeted no-route is not retirement. */
export function retireRemoteOwners(graph: LocalGraph, keys: ReadonlySet<string>, at: number) {
  const missing: LocalGraphNode[] = [], historicalWires: string[] = [];
  for (const key of keys) {
    const node = graph.nodes.get(localGraphNodeId(key));
    if (!node || node.key !== key || node.origin !== 'referenced' || historicalSince.has(node)) continue;
    markLastKnown(graph, node, at, historicalWires);
    missing.push(node);
  }
  return { missing, historicalWires };
}

/** A refreshed inventory proves membership/addressability, not a new read.
 * Shared by both projections without loading the live renderer during startup. */
export function mergeRefreshLocalInventory(graph: LocalGraph, snapshot: LocalSnapshot, at: number) {
  assertLocalInventoryMembership(snapshot);
  const changed: LocalGraphNode[] = [];
  const listed = new Set<string>();
  const missing: LocalGraphNode[] = [];
  const historicalWires: string[] = [];
  const newLocals = snapshot.owners.filter(({ name, localPathName }) => {
    const id = localGraphNodeId(localNodeKey(name));
    listed.add(id);
    const node = graph.nodes.get(id);
    if (node?.origin !== 'local') return true;
    noteLocalObservation(node, at);
    const path = localPathName || undefined;
    if (node.name === name && node.localPathName === path) return false;
    node.name = name;
    if (path === undefined) delete node.localPathName;
    else node.localPathName = path;
    changed.push(node);
    return false;
  });
  if (newLocals.length) for (const node of mergePreviewLocalInventory(graph, { ...snapshot, owners: newLocals })) {
    noteLocalObservation(node, at);
    changed.push(node);
  }
  if (snapshot.inventory?.state === 'complete' && !snapshot.inventory.discardedRows) for (const node of graph.nodes.values()) {
    if (node.origin !== 'local' || listed.has(node.id)) continue;
    markLastKnown(graph, node, at, historicalWires);
    missing.push(node);
    changed.push(node);
  }
  return { changed, missing, historicalWires };
}

export function applyRefreshDiscovery(graph: LocalGraph, discovery: RemoteDiscovery, at: number): readonly string[] {
  const { nodeIds } = applyRemoteDiscovery(graph, discovery);
  const { id, key, name } = discovery.owner;
  const node = graph.nodes.get(id);
  // A settled advertisement confirms membership, not a usable route or healthy
  // bindings. Preserve the lookup status set by applyRemoteDiscovery.
  const advertised = discovery.addressLimited || (discovery.lookupState !== 'pending' && discovery.lookupState !== 'failed');
  if (advertised && node?.key === key && id === localGraphNodeId(key) && key === localNodeKey(name) &&
    noteNodeObservation(node, at) && !nodeIds.includes(id)) return [...nodeIds, id];
  return nodeIds;
}

/** Test after publication against the accepted graph, not a scan's temporary graph. */
export function isOwnerRefreshObservation(graph: LocalGraph, result: RemoteEnrichmentResult<LocalGraph>): boolean {
  if (result.outcome === 'cutoff' || (result.outcome === 'unsuccessful' && result.reason === 'lookup-interrupted')) return false;
  const { id, key, name } = result.owner;
  const owner = graph.nodes.get(id);
  return owner?.key === key && id === localGraphNodeId(key) && key === localNodeKey(name) &&
    (owner.origin === 'local' ? result.source === 'local' : result.source === 'remote');
}

export function noteRefreshedOwner(graph: LocalGraph, result: RemoteEnrichmentResult<LocalGraph>, at: number): boolean {
  const node = graph.nodes.get(result.owner.id);
  if (!node) return false;
  if (node.origin === 'local') {
    if (result.outcome === 'read' || result.outcome === 'partial') noteLocalObservation(node, at);
    return false;
  }
  return (result.outcome === 'read' || result.outcome === 'partial' || result.lookupState === 'found') && noteNodeObservation(node, at);
}

/** Match the overlay's positive evidence to rows accepted by the logical cut.
 * Cached-only assignments require complete coverage or a schema exclusion for deletion. */
function refreshEvidence(graph: LocalGraph, result: RemoteEnrichmentResult<LocalGraph>): RememberedOwnerEvidence {
  const { assignments: prepared, liveOnly: preparedLiveOnly, ...evidence } = rememberedOwnerEvidence(result);
  let complete = evidence.coverage === 'complete' && graph.nodes.get(result.owner.id)?.inspectionState === 'read';
  const accept = (rows: readonly RememberedAssignment[]) => rows.flatMap(row => {
    const accepted = graph.connections.get(localGraphBindingId(row.ownerKey, row.kind, row.alias));
    const endpointId = localGraphPortId(row.targetKey, `local-${row.kind}`, row.endpoint);
    if (accepted && !accepted.historical && (row.kind === 'action' ? accepted.toPortId : accepted.fromPortId) === endpointId) {
      const exact = localGraphExactAssignment(accepted);
      return [{ ...row, endpoint: exact?.endpoint ?? row.endpoint }];
    }
    complete = false;
    return [];
  });
  const assignments = accept(prepared), liveOnly = accept(preparedLiveOnly ?? []);
  return { ...evidence, coverage: evidence.coverage === 'complete' && !complete ? 'partial' : evidence.coverage,
    assignments, ...(liveOnly.length ? { liveOnly } : {}) };
}

/** The bounded late-placement search checks nearby card rectangles only. */
export class RememberedOccupancy {
  private readonly cells = new Map<string, Map<string, ReturnType<RememberedOccupancy['box']>>>();
  private readonly byId = new Map<string, string[]>();
  private readonly reservations = new Set<string>();
  private readonly savedOnly = new Set<string>();
  constructor(private readonly obstructionChanged?: (id: string) => void) {}
  bottom = 0;
  private reservedBottom = 0;
  get bottomIncludingPins() { return Math.max(this.bottom, this.reservedBottom); }

  update(card: FixtureNode): void {
    this.put(card.id, this.box(card, cardHeight(card)));
  }

  syncPendingPins(pending: ReadonlyMap<string, SessionCardPosition>, reserveSavedNeighbors = false,
    reservationHeight: (key: string) => number = () => REMEMBERED_PIN_RESERVE_HEIGHT) {
    const retained = new Set<string>();
    this.reservedBottom = 0;
    for (const [key, point] of pending) if (point.pinned || reserveSavedNeighbors) {
      const id = rememberedCardId(key);
      // Mounted positions have already won over any baseline still being reconciled.
      if (this.byId.has(id) && !this.reservations.has(id)) continue;
      retained.add(id);
      this.reserve(id, point, reservationHeight(key), !point.pinned);
    }
    for (const id of this.reservations) if (!retained.has(id)) this.remove(id);
  }

  reserve(id: string, position: Point, height: number, savedOnly = false) {
    this.put(id, this.box({ ...position, width: NODE_WIDTH }, height), true, savedOnly);
  }

  private put(id: string, box: ReturnType<RememberedOccupancy['box']>, reserved = false, savedOnly = false) {
    const cell = this.byId.get(id)?.[0];
    const old = cell === undefined ? undefined : this.cells.get(cell)?.get(id);
    const same = old && old.x === box.x && old.y === box.y && old.right === box.right && old.bottom === box.bottom;
    if (reserved && !savedOnly) this.reservedBottom = Math.max(this.reservedBottom, box.bottom);
    if (same && this.reservations.has(id) === reserved && this.savedOnly.has(id) === savedOnly) return;
    this.remove(id, false);
    if (old && (box.x > old.x || box.y > old.y || box.right < old.right || box.bottom < old.bottom)) this.obstructionChanged?.(id);
    if (reserved) { this.reservations.add(id); if (savedOnly) this.savedOnly.add(id); }
    else this.bottom = Math.max(this.bottom, box.bottom);
    const cells = this.keys(box);
    this.byId.set(id, cells);
    for (const key of cells) {
      const entries = this.cells.get(key) ?? new Map<string, typeof box>();
      entries.set(id, box);
      this.cells.set(key, entries);
    }
  }

  remove(id: string, notify = true): void {
    if (notify && this.byId.has(id)) this.obstructionChanged?.(id);
    for (const key of this.byId.get(id) ?? []) {
      const cell = this.cells.get(key)!;
      cell.delete(id);
      if (!cell.size) this.cells.delete(key);
    }
    this.byId.delete(id);
    this.reservations.delete(id);
    this.savedOnly.delete(id);
  }

  clear(card: FixtureNode, position: Point, gap = 28): boolean {
    return !this.intersects(card.id, this.box({ ...position, width: card.width }, cardHeight(card), gap));
  }

  pendingOverlaps(card: Point & { id: string; width: number }, height: number): boolean {
    const box = this.box(card, height);
    for (const key of this.keys(box)) for (const [id, placed] of this.cells.get(key) ?? []) {
      if (id !== card.id && this.reservations.has(id) && box.x < placed.right && placed.x < box.right && box.y < placed.bottom && placed.y < box.bottom) return true;
    }
    return false;
  }

  /** One query of the new downward strip. The nearest obstacle determines every safe row. */
  growthLimit(card: Point & { id: string; width: number }, oldHeight: number, desiredHeight: number,
    replacing?: ReadonlyMap<string, Point & { width: number; height: number }>) {
    const gap = FOOTPRINT_GUTTER;
    const box = { ...this.box(card, desiredHeight, gap), y: card.y + oldHeight };
    let height = desiredHeight;
    const blockers = new Set<string>();
    const visit = (id: string, other: ReturnType<RememberedOccupancy['box']>) => {
      if (id === card.id || other.right <= box.x || other.x >= box.right || other.bottom + gap <= box.y || other.y >= box.bottom) return;
      const room = Math.max(oldHeight, other.y - card.y - gap);
      if (room > height) return;
      if (room < height) { height = room; blockers.clear(); }
      blockers.add(id);
    };
    for (const key of this.keys(box)) for (const [id, other] of this.cells.get(key) ?? []) if (!replacing?.has(id)) visit(id, other);
    for (const [id, target] of replacing ?? []) visit(id, this.box(target, target.height));
    return { height, blockers };
  }

  private intersects(cardId: string, box: ReturnType<RememberedOccupancy['box']>): boolean {
    for (const key of this.keys(box)) for (const [id, placed] of this.cells.get(key) ?? []) {
      if (id !== cardId && !this.savedOnly.has(id) && box.x < placed.right && placed.x < box.right && box.y < placed.bottom && placed.y < box.bottom) return true;
    }
    return false;
  }

  private box({ x, y, width }: Point & { width: number }, height: number, gap = 0) {
    return { x: x - gap, y: y - gap, right: x + width + gap, bottom: y + height + gap };
  }

  private keys({ x, y, right, bottom }: ReturnType<RememberedOccupancy['box']>): string[] {
    const size = 560;
    const result: string[] = [];
    for (let j = Math.floor(y / size); j <= Math.floor(bottom / size); j++) {
      for (let i = Math.floor(x / size); i <= Math.floor(right / size); i++) result.push(`${i}:${j}`);
    }
    return result;
  }
}

/** A bounded, deduplicated work list. Visible entries are classified once per history read,
 * not by sorting or rescreening all remaining work on each animation frame. */
class Work {
  readonly near = new Set<string>();
  readonly far = new Set<string>();
  get size() { return this.near.size + this.far.size; }
  add(id: string, near: boolean) {
    if (near) { this.far.delete(id); this.near.add(id); }
    else if (!this.near.has(id)) this.far.add(id);
  }
  delete(id: string) { this.near.delete(id); this.far.delete(id); }
  take(limit: number, allowFar = true): string[] {
    const result: string[] = [];
    for (const entries of allowFar ? [this.near, this.far] : [this.near]) for (const id of entries) {
      if (result.length >= limit) return result;
      entries.delete(id);
      result.push(id);
    }
    return result;
  }
}

interface RememberedSceneBatch {
  readonly cards: readonly FixtureNode[];
  readonly wires: readonly { id: string; edge?: ProjectedLocalEdge }[];
}

export interface RememberedRefreshCut {
  readonly cards: Set<string>;
  readonly wires: Set<string>;
}

/** Display projection owns the historical overlay and scene work, not scheduler admission.
 * The live graph transfers exactly once. Unmounted cards/wires stay in the work queue. */
export class RememberedProjection {
  private readonly overlay = new RememberedOverlay();
  private readonly cards = new Work();
  private readonly changedCards = new Work();
  private readonly wires = new Work();
  private readonly deferred = new Set<string>();
  private readonly visible = new Set<string>();
  private readonly publishedPorts = new Map<string, ReadonlySet<string>>();
  private readonly mountedWires = new Set<string>();
  private readonly changedWires = new Set<string>();
  private readonly preferred = new Map<string, Point>();
  private readonly livePromoted = new Set<string>();
  // Only saved mounts held for a queued observation, with the original presence cut.
  private readonly provisional = new Map<string, number>();
  private readonly withdrawnTargets = new Set<string>();
  private readonly unmountedEvidence = new Map<string, RememberedCard>();
  private readonly unmountedAssignments = new Map<string, RememberedAssignment>();
  private showAll = false;
  private graph?: LocalGraph;
  private historyTail: { rows: PreviewObservations; cardIndex: number; wireIndex: number } | undefined;

  constructor(private readonly state: RememberedViewState, private readonly isNear: (point: Point) => boolean,
    private readonly inspected?: (evidence: RememberedOwnerEvidence) => void) {}

  get pending() { return !!this.historyTail || this.changedCards.size + this.cards.size + this.wires.size > 0; }
  get deferredCount() { return this.deferred.size; }
  get hasLiveGraph() { return this.graph !== undefined; }
  get hasProvisionalRemovals() { return this.provisional.size > 0; }

  pendingPinHeight(key: string): number {
    const preference = this.state.footprintPreference(key);
    if (preference.mode !== 'expand') return rememberedPinHeight(preference);
    if (!this.overlay.displayedCard(key)) return REMEMBERED_PIN_RESERVE_HEIGHT;
    const counts = { left: 0, right: 0 };
    for (const port of this.overlay.portsFor(key)) {
      const side = projectLocalPort({ id: port.id, nodeId: graphIdForKey(key), kind: port.kind, name: port.name, evidence: 'referenced-endpoint' }).side;
      counts[side]++;
    }
    return rememberedPinHeight(preference, Math.max(counts.left, counts.right));
  }

  attach(graph: LocalGraph, evidence: Iterable<RememberedOwnerEvidence>, at: number, positions?: ReadonlyMap<string, Point>) {
    // Serialize a live handoff against the complete accepted baseline, even if
    // the network wins the race against the first post-paint hydration frame.
    // An unavailable/empty scan has no evidence to reconcile. Do not force
    // the entire saved map through the overlay on the first paint's stack.
    const owners = [...evidence];
    if (graph.nodes.size || owners.length) this.finishHistory();
    this.graph = graph;
    const membership = selectLocalGraphMembership(graph);
    for (const node of graph.nodes.values()) if (lastKnownAt(node) === undefined) noteNodeObservation(node, at);
    this.observe(graph.nodes.values(), at);
    for (const owner of owners) { this.change(this.overlay.reconcileOwner(owner)); this.inspected?.(owner); }
    for (const id of membership.deferred) {
      const { key } = graph.nodes.get(id)!;
      if (!this.overlay.displayedCard(key)) this.deferred.add(key);
    }
    for (const id of membership.shown) {
      const { key } = graph.nodes.get(id)!;
      const point = positions?.get(id);
      if (point) this.preferred.set(key, point);
      this.show(key);
    }
  }

  observeHistory(history: PreviewObservations) { this.change(this.overlay.addHistory(history)); }

  observeFirstHistory(history: PreviewObservations, limit: number) {
    if (history.cards.length <= limit) { this.observeHistory(history); return; }
    const keys = new Set<string>();
    for (const { key } of history.cards) {
      if (this.nearCard(key)) keys.add(key);
      if (keys.size === limit) break;
    }
    // Without saved viewport anchors, preserve the existing fallback placement.
    if (!keys.size) { this.observeHistory(history); return; }
    const first: RememberedCard[] = [], rest: RememberedCard[] = [];
    const wires: RememberedAssignment[] = [], later: RememberedAssignment[] = [];
    for (const card of history.cards) (keys.has(card.key) ? first : rest).push(card);
    for (const row of history.assignments) (keys.has(row.ownerKey) && keys.has(row.targetKey) ? wires : later).push(row);
    this.observeHistory({ cards: first, assignments: wires });
    this.historyTail = { rows: { cards: rest, assignments: later }, cardIndex: 0, wireIndex: 0 };
  }

  /** Stage cards before their references and complete the overlay before taking
   * another scene cut. This keeps port order, placement and live handoff atomic. */
  finishHistory(limit = Infinity): boolean {
    const tail = this.historyTail;
    if (!tail) return true;
    const cards = tail.rows.cards.slice(tail.cardIndex, tail.cardIndex + limit);
    const assignments = tail.rows.assignments.slice(tail.wireIndex, tail.wireIndex + limit - cards.length);
    tail.cardIndex += cards.length;
    tail.wireIndex += assignments.length;
    this.observeHistory({ cards, assignments });
    if (tail.cardIndex < tail.rows.cards.length || tail.wireIndex < tail.rows.assignments.length) return false;
    this.historyTail = undefined;
    return true;
  }

  patch(batch: RemoteEnrichmentBatch<LocalGraph>, at: number): RememberedRefreshCut | undefined {
    const graph = this.graph;
    if (!graph) return;
    const retiredKeys = batch.refresh ? batch.retiredKeys : undefined;
    if (batch.localSnapshot || batch.discoveries.length || (!batch.refresh && batch.results.length)) this.finishHistory();
    const fresh = new Set<LocalGraphNode>();
    const shown = new Set<string>();
    const evidence: RememberedOwnerEvidence[] = [];
    const refresh = batch.refresh ? { cards: new Set<string>(), wires: new Set<string>() } : undefined;
    const add = (id: string, immediate: boolean) => {
      const node = graph.nodes.get(id);
      if (!node) return;
      fresh.add(node);
      if (immediate || this.showAll || graph.nodes.size <= 40 || this.overlay.displayedCard(node.key)) shown.add(node.key);
      else this.deferred.add(node.key);
    };
    if (batch.localSnapshot) {
      if (refresh) {
        const { changed, missing } = mergeRefreshLocalInventory(graph, batch.localSnapshot, at);
        for (const node of changed) add(node.id, true);
        for (const { key } of missing) evidence.push({ ownerKey: key, assignments: [], coverage: 'pending' });
      } else for (const node of mergePreviewLocalInventory(graph, batch.localSnapshot)) {
        noteLocalObservation(node, at);
        add(node.id, true);
      }
    }
    for (const discovery of batch.discoveries) {
      const changed = refresh ? applyRefreshDiscovery(graph, discovery, at) : applyRemoteDiscovery(graph, discovery).nodeIds;
      for (const id of changed) add(id, discovery.lookupState !== 'pending' && discovery.lookupState !== 'found');
    }
    if (retiredKeys?.size) for (const node of retireRemoteOwners(graph, retiredKeys, at).missing) {
      this.finishHistory();
      if (this.overlay.displayedCard(node.key)) add(node.id, true);
      evidence.push({ ownerKey: node.key, assignments: [], coverage: 'pending' });
    }
    for (const result of batch.results) {
      if (refresh && !isOwnerRefreshObservation(graph, result)) continue;
      if (refresh && retiredKeys?.has(result.owner.key)) continue; // The explicit retirement cut already withdrew this source.
      if (refresh) this.finishHistory(); // Rejected results must not drain unrelated saved history.
      const delta = refresh ? reconcileOwner(graph, result) : applyPreviewOwnerResult(graph, result);
      if (!refresh || noteRefreshedOwner(graph, result, at)) add(result.owner.id, true);
      for (const id of delta.nodeIds) add(id, true);
      for (const id of delta.portIds) {
        const port = graph.ports.get(id);
        if (port) add(port.nodeId, true);
      }
      const owner = refresh ? refreshEvidence(graph, result) : rememberedOwnerEvidence(result);
      if (refresh) for (const row of [...owner.assignments, ...(owner.liveOnly ?? [])]) {
        // A newly accepted current reference can bring back a retained
        // last-known target even when its own host cannot be discovered.
        const target = graph.nodes.get(graphIdForKey(row.targetKey));
        if (target?.key === row.targetKey && target.origin === 'referenced' && !retiredKeys?.has(row.targetKey) &&
          (lastKnownAt(target) !== undefined || !lastSeen.has(target))) {
          noteNodeObservation(target, at);
          referenceOnly.add(target);
          add(target.id, true);
        }
      }
      evidence.push(owner);
    }
    this.observe(refresh ? [...fresh].filter(node => {
      const before = this.overlay.displayedCard(node.key);
      return lastKnownAt(node) === undefined && (before?.evidence !== 'live' || before.card.name !== node.name);
    }) : fresh, at, refresh);
    if (refresh) for (const { key } of fresh) if (this.visible.has(key)) {
      this.changedCards.add(key, this.nearCard(key));
      refresh.cards.add(key);
    }
    for (const owner of evidence) {
      const change = this.overlay.reconcileOwner(owner);
      if (refresh && owner.coverage === 'pending') {
        // Explicit retirement: a failed read may already have demoted the wire,
        // so the overlay emits no second change. Visit only this owner's rows.
        for (const id of localGraphOwnerIndex(graph).connections.get(graphIdForKey(owner.ownerKey)) ?? []) {
          const row = graph.connections.get(id)!;
          const port = graph.ports.get(row.kind === 'action' ? row.toPortId : row.fromPortId);
          const target = port && graph.nodes.get(port.nodeId);
          if (target && referenceOnly.has(target)) this.withdrawnTargets.add(target.key);
        }
      } else if (refresh) for (const wire of change.wires) {
        // A failed/partial read alone is not a withdrawal.
        if (wire.op !== 'remove' && wire.op !== 'replace') continue;
        const key = wire.before.row.targetKey;
        const target = graph.nodes.get(graphIdForKey(key));
        if (target && referenceOnly.has(target)) this.withdrawnTargets.add(key);
      }
      this.change(change, refresh);
      this.inspected?.(owner);
    }
    for (const key of shown) this.show(key, refresh);
    const { inventory } = batch;
    if (refresh && batch.finish === 'complete' && !batch.paused && inventory.local === 'known' && inventory.state === 'complete' &&
      !inventory.discardedRows && !inventory.omittedAdmissions) {
      // Wait for the entire cut: another owner, advertisement or local listing
      // may have superseded the withdrawal, even in a later publication.
      for (const key of this.withdrawnTargets) {
        const node = graph.nodes.get(graphIdForKey(key));
        if (!node || !referenceOnly.has(node) || node.origin === 'local' || this.hasLiveWire(key)) continue;
        markLastKnown(graph, node, at, []);
        if (this.visible.has(key)) {
          this.changedCards.add(key, this.nearCard(key));
          refresh.cards.add(key);
        }
      }
      this.withdrawnTargets.clear();
    }
    for (const warning of rememberedScanWarnings(batch)) this.state.warn(warning);
    return refresh;
  }

  revealAll() {
    this.showAll = true;
    for (const key of this.deferred) this.show(key);
  }

  forget(key: string): void { this.forgetMany(new Set([key])); }

  /** Apply one durable removal and return the logical keys whose scene cards can be removed. */
  forgetMany(keys: ReadonlySet<string>, protectedKeys?: ReadonlySet<string>, cutoff = Date.now()): ReadonlySet<string> {
    const removed = new Set<string>();
    if (!keys.size) return removed;
    const retainedLive = new Set<string>();
    for (const key of keys) {
      this.preferred.delete(key);
      this.provisional.delete(key);
      // A refresh applied between commit and continuation can already have
      // promoted the card. A retained last-known graph row is not live.
      if (this.isLive(key)) {
        retainedLive.add(key);
        continue;
      }
      this.unmountedEvidence.delete(key);
      if (protectedKeys?.has(key)) {
        this.provisional.set(key, cutoff);
        continue;
      }
      removed.add(key);
      this.deferred.delete(key);
      this.livePromoted.delete(key);
    }
    // Fence this cut before any deferred history replay, rather than draining
    // and staging a baseline that may have been read before the removal.
    this.change(this.overlay.forgetManyCommitted(keys, retainedLive, protectedKeys));
    return removed;
  }

  private isLive(key: string): boolean {
    const node = this.graph?.nodes.get(graphIdForKey(key));
    return (node?.key === key && lastKnownAt(node) === undefined) || this.hasLiveWire(key);
  }

  private hasLiveWire(key: string): boolean {
    for (const wire of this.overlay.wiresFor(key)) if (wire.evidence === 'live') return true;
    return false;
  }

  /** A superseded publication never calls applied(). Recheck just its held
   * mounts; never replay the durable forget or re-stage promoted survivors. */
  reconcileForgotten(protectedNow: (key: string) => boolean): ReadonlyMap<string, number> {
    const rejected = new Map<string, number>();
    for (const [key, cutoff] of this.provisional) {
      if (this.isLive(key)) this.provisional.delete(key);
      else if (!protectedNow(key)) rejected.set(key, cutoff);
    }
    if (rejected.size) this.forgetMany(new Set(rejected.keys()));
    return rejected;
  }

  clearHistory(): string[] {
    this.historyTail = undefined;
    this.provisional.clear();
    const removed: string[] = [];
    const apply = (change: RememberedOverlayChange) => {
      for (const [key, row] of change.cards) if (!row && this.visible.has(key)) removed.push(rememberedCardId(key));
      this.change(change);
    };
    // A card retired during this session is saved-only too, even though the
    // overlay originally observed it live. Only this explicit clear removes it.
    for (const node of this.graph?.nodes.values() ?? []) if (lastKnownAt(node) !== undefined) apply(this.overlay.forgetCommitted(node.key));
    apply(this.overlay.clearHistory());
    return removed;
  }

  neighbor(key: string, nodes: ReadonlyMap<string, FixtureNode>): { anchor: FixtureNode; side: -1 | 1 } | undefined {
    for (const edge of this.overlay.wiresFor(key)) {
      const from = edge.from.cardKey, to = edge.to.cardKey;
      if (from === to) continue;
      const anchor = nodes.get(rememberedCardId(key === from ? to : from));
      if (anchor) return { anchor, side: key === from ? -1 : 1 };
    }
    return undefined;
  }

  take(height: number, place: (key: string, card: FixtureNode, preferred?: Point, pinned?: boolean) => Point,
    cardLimit = 8, wireLimit = 32, includeFar = true, refresh?: RememberedRefreshCut): RememberedSceneBatch {
    const cards: FixtureNode[] = [];
    const savedCards = new Map<string, RememberedCard>();
    const savedAssignments = new Map<string, RememberedAssignment>();
    const cardKeys = refresh ? [...refresh.cards] : this.changedCards.take(cardLimit, false);
    if (refresh) {
      for (const key of cardKeys) { this.cards.delete(key); this.changedCards.delete(key); }
    } else {
      cardKeys.push(...this.cards.take(cardLimit - cardKeys.length, false));
      if (includeFar) {
        cardKeys.push(...this.changedCards.take(cardLimit - cardKeys.length));
        cardKeys.push(...this.cards.take(cardLimit - cardKeys.length));
      }
    }
    for (const key of cardKeys) {
      const display = this.overlay.displayedCard(key);
      if (!display) continue;
      const graphId = graphIdForKey(key);
      const node = this.graph?.nodes.get(graphId);
      const historicalAt = node ? lastKnownAt(node) : undefined;
      const live = historicalAt === undefined ? node : undefined;
      const logicalPorts = [...this.overlay.portsFor(key)];
      const ports = logicalPorts.map(port => ({ id: port.id, nodeId: graphId, kind: port.kind,
        name: port.name, evidence: port.kind.startsWith('local') ? 'referenced-endpoint' as const : 'configured-alias' as const }))
        .sort(compareLocalPorts).map(projectLocalPort);
      const card = projectLocalCard(live ?? { id: graphId, key, name: display.card.name, bindingsRead: 'not-requested', origin: 'referenced' },
        ports, { x: 0, y: 0 }, live ? height : undefined);
      card.logicalKey = key;
      if (!live) {
        card.lastSeenAt = Math.max(display.card.lastSeenAt, historicalAt ?? 0);
        card.footprint = createCardFootprint(ports, true, height, this.state.footprintPreference(key));
        card.inspectionKey = 'saved-unconfirmed';
        card.displayStatus = card.displayQualifier = inspectionPresentation(card.inspectionKey).label;
        card.hostDescription = 'Saved map; current host and bindings are unconfirmed.';
        card.tooltip = `Unconfirmed. Last seen ${new Date(Math.min(8.64e15, card.lastSeenAt)).toISOString()}.`;
      }
      if (!this.visible.has(key)) {
        const saved = this.state.pending.get(key);
        Object.assign(card, place(key, card, saved ?? this.preferred.get(key), saved?.pinned));
        this.preferred.delete(key);
        this.visible.add(key);
        const observation = this.unmountedEvidence.get(key);
        if (observation) { savedCards.set(key, observation); this.unmountedEvidence.delete(key); }
        for (const wire of this.overlay.wiresFor(key)) if (this.readyWire(wire)) {
          this.wires.add(wire.id, this.nearWire(wire));
          refresh?.wires.add(wire.id);
          const assignment = this.unmountedAssignments.get(wire.id);
          if (assignment) { savedAssignments.set(wire.id, assignment); this.unmountedAssignments.delete(wire.id); }
        }
      }
      this.publishedPorts.set(key, new Set(logicalPorts.map(port => port.id)));
      cards.push(card);
    }
    const wires: RememberedSceneBatch['wires'][number][] = [];
    const changed = [...(refresh?.wires ?? this.changedWires)];
    for (const id of changed) { this.wires.delete(id); this.changedWires.delete(id); }
    for (const id of refresh ? changed : [...changed, ...this.wires.take(wireLimit, includeFar)]) {
      const wire = this.overlay.displayedWire(id);
      if (wire && this.readyWire(wire)) {
        if (this.publishedPorts.get(wire.from.cardKey)?.has(wire.from.id) && this.publishedPorts.get(wire.to.cardKey)?.has(wire.to.id)) {
          this.mountedWires.add(id);
          const edge = projectRememberedWire(wire);
          wires.push({ id: edge.id, edge });
          continue;
        }
        // A mounted card can still be waiting for its port patch in the next
        // cut. Retry the current wire (and withdraw any superseded version).
        this.wires.add(id, this.nearWire(wire));
      }
      if (this.mountedWires.delete(id)) wires.push({ id: rememberedEdgeId(id) });
    }
    if (savedCards.size || savedAssignments.size) this.state.stage({ cards: savedCards, assignments: savedAssignments });
    return { cards, wires };
  }

  /** Only called on explicit Arrange. Never feed this drawing graph to the scheduler. */
  arrangementGraph(): LocalGraph {
    const graph = buildLocalGraph({ locals: [] });
    for (const key of this.visible) {
      const card = this.overlay.displayedCard(key)?.card;
      const id = graphIdForKey(key);
      if (card) graph.nodes.set(id, { id, key, name: card.name, origin: 'referenced', bindingsRead: 'not-requested' });
    }
    for (const wire of this.overlay.displayedWires) {
      if (!this.readyWire(wire)) continue;
      for (const port of [wire.from, wire.to]) graph.ports.set(port.id, { id: port.id, nodeId: graphIdForKey(port.cardKey), kind: port.kind,
        name: port.name, evidence: port.kind.startsWith('local') ? 'referenced-endpoint' : 'configured-alias' });
      graph.connections.set(wire.id, { id: wire.id, ownerId: graphIdForKey(wire.row.ownerKey), alias: wire.row.alias,
        kind: wire.row.kind, fromPortId: wire.from.id, toPortId: wire.to.id });
    }
    return graph;
  }

  private observe(nodes: Iterable<LocalGraphNode>, at: number, refresh?: RememberedRefreshCut) {
    this.change(this.overlay.observeCards(Array.from(nodes, ({ key, name }) => ({ key, name, lastSeenAt: at })), true), refresh);
  }

  private show(key: string, refresh?: RememberedRefreshCut) {
    this.deferred.delete(key);
    this.livePromoted.add(key);
    this.change(this.overlay.markDisplayed([key]), refresh);
  }

  private readyWire(wire: RememberedWire) { return this.visible.has(wire.row.ownerKey) && this.visible.has(wire.row.targetKey); }
  private nearWire(wire: RememberedWire) { return this.nearCard(wire.row.ownerKey) || this.nearCard(wire.row.targetKey); }
  private nearCard(key: string) {
    const point = this.state.pending.get(key) ?? this.state.positions.get(key) ?? this.preferred.get(key);
    return point ? this.isNear(point) : this.livePromoted.has(key);
  }

  private change(change: RememberedOverlayChange, refresh?: RememberedRefreshCut) {
    for (const warning of change.warnings) this.state.warn(warning);
    const savedCards = new Map<string, RememberedCard | null>();
    const savedAssignments = new Map<string, RememberedAssignment | null>();
    for (const [key, row] of change.persist.cards ?? []) {
      this.unmountedEvidence.delete(key);
      if (row && !this.visible.has(key)) this.unmountedEvidence.set(key, row);
      else savedCards.set(key, row);
    }
    for (const [id, row] of change.persist.assignments ?? []) {
      this.unmountedAssignments.delete(id);
      if (row && (!this.visible.has(row.ownerKey) || !this.visible.has(row.targetKey))) this.unmountedAssignments.set(id, row);
      else savedAssignments.set(id, row);
    }
    if (savedCards.size || savedAssignments.size) this.state.stage({ cards: savedCards, assignments: savedAssignments });
    for (const [key, card] of change.cards) {
      if (card) {
        // A later retirement of this new observation is not part of the old forget.
        if (card.evidence === 'live') this.provisional.delete(key);
        refresh?.cards.add(key);
        this.deferred.delete(key);
        if (this.visible.has(key)) this.changedCards.add(key, this.nearCard(key));
        else this.cards.add(key, card.evidence === 'live' || this.nearCard(key));
      } else {
        this.cards.delete(key); this.changedCards.delete(key); this.visible.delete(key);
        this.publishedPorts.delete(key); this.unmountedEvidence.delete(key);
      }
    }
    for (const port of [...change.portsAdded, ...change.portsRemoved]) if (this.visible.has(port.cardKey)) {
      this.changedCards.add(port.cardKey, this.nearCard(port.cardKey));
      refresh?.cards.add(port.cardKey);
    }
    for (const changeWire of change.wires) {
      const wire = 'wire' in changeWire ? changeWire.wire : changeWire.before;
      refresh?.wires.add(wire.id);
      if (refresh && 'wire' in changeWire) {
        // A replacement can target a card queued by startup. Publish the
        // necessary endpoint rows before publishing the replacement wire.
        for (const key of [wire.from.cardKey, wire.to.cardKey]) {
          if (this.overlay.displayedCard(key) && !this.visible.has(key)) refresh.cards.add(key);
        }
      }
      if (changeWire.op === 'remove') {
        this.unmountedAssignments.delete(wire.id);
        this.wires.delete(wire.id);
        if (!this.mountedWires.has(wire.id)) continue;
      }
      if (this.mountedWires.has(wire.id)) { this.changedWires.add(wire.id); this.wires.add(wire.id, true); }
      else if (this.readyWire(wire)) this.wires.add(wire.id, this.nearWire(wire));
    }
  }
}

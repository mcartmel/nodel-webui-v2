import { createCardFootprint, footprintHeight, FOOTPRINT_GUTTER, MAX_PORT_ROWS, MAX_PHYSICAL_PORT_ROWS, type FootprintPreference } from './card-footprint';
import { ownerFromName } from './enrichment-transport';
import { cardHeight, NODE_WIDTH, type FixtureNode, type Point } from './fixture';
import { applyRemoteDiscovery, buildLocalGraph, type LocalGraph, type LocalGraphNode } from './local-graph';
import { compareLocalPorts, selectLocalGraphMembership } from './local-placement';
import { localCardId, projectLocalCard, projectLocalPort, safeRendererId, type ProjectedLocalEdge } from './local-projection';
import { applyPreviewOwnerResult, mergePreviewLocalInventory, type PreviewObservations } from './preview-coordinator';
import { rememberedOwnerEvidence, rememberedScanWarnings, type RememberedOwnerEvidence } from './remembered-map-evidence';
import { RememberedOverlay, type RememberedOverlayChange, type RememberedPort, type RememberedWire } from './remembered-map-overlay';
import type { RememberedAssignment, RememberedCard } from './remembered-map-model';
import type { RememberedViewState } from './remembered-view-state';
import type { RemoteEnrichmentBatch } from './remote-enrichment';
import type { SessionCardPosition } from './session-layout';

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

  patch(batch: RemoteEnrichmentBatch<LocalGraph>, at: number): void {
    const graph = this.graph;
    if (!graph) return;
    if (batch.localSnapshot || batch.discoveries.length || batch.results.length) this.finishHistory();
    const fresh = new Set<LocalGraphNode>();
    const shown = new Set<string>();
    const add = (id: string, immediate: boolean) => {
      const node = graph.nodes.get(id);
      if (!node) return;
      fresh.add(node);
      if (immediate || this.showAll || graph.nodes.size <= 40 || this.overlay.displayedCard(node.key)) shown.add(node.key);
      else this.deferred.add(node.key);
    };
    if (batch.localSnapshot) for (const node of mergePreviewLocalInventory(graph, batch.localSnapshot)) add(node.id, true);
    for (const discovery of batch.discoveries) {
      for (const id of applyRemoteDiscovery(graph, discovery).nodeIds) add(id, discovery.lookupState !== 'pending' && discovery.lookupState !== 'found');
    }
    const evidence: RememberedOwnerEvidence[] = [];
    for (const result of batch.results) {
      const delta = applyPreviewOwnerResult(graph, result);
      add(result.owner.id, true);
      for (const id of delta.nodeIds) add(id, true);
      for (const id of delta.portIds) {
        const port = graph.ports.get(id);
        if (port) add(port.nodeId, true);
      }
      evidence.push(rememberedOwnerEvidence(result));
    }
    this.observe(fresh, at);
    for (const owner of evidence) { this.change(this.overlay.reconcileOwner(owner)); this.inspected?.(owner); }
    for (const key of shown) this.show(key);
    for (const warning of rememberedScanWarnings(batch)) this.state.warn(warning);
  }

  revealAll() {
    this.showAll = true;
    for (const key of this.deferred) this.show(key);
  }

  forget(key: string) { this.finishHistory(); this.change(this.overlay.forgetCommitted(key)); }

  clearHistory(): string[] {
    this.historyTail = undefined;
    const change = this.overlay.clearHistory();
    const removed: string[] = [];
    // The renderer's historical badge can lag behind live promotion. Only
    // discard mounted cards the overlay actually removed, not pending patches.
    for (const [key, row] of change.cards) if (!row && this.visible.has(key)) removed.push(rememberedCardId(key));
    this.change(change);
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
    cardLimit = 8, wireLimit = 32, includeFar = true): RememberedSceneBatch {
    const cards: FixtureNode[] = [];
    const savedCards = new Map<string, RememberedCard>();
    const savedAssignments = new Map<string, RememberedAssignment>();
    const cardKeys = this.changedCards.take(cardLimit, false);
    cardKeys.push(...this.cards.take(cardLimit - cardKeys.length, false));
    if (includeFar) {
      cardKeys.push(...this.changedCards.take(cardLimit - cardKeys.length));
      cardKeys.push(...this.cards.take(cardLimit - cardKeys.length));
    }
    for (const key of cardKeys) {
      const display = this.overlay.displayedCard(key);
      if (!display) continue;
      const graphId = graphIdForKey(key);
      const live = this.graph?.nodes.get(graphId);
      const logicalPorts = [...this.overlay.portsFor(key)];
      const ports = logicalPorts.map(port => ({ id: port.id, nodeId: graphId, kind: port.kind,
        name: port.name, evidence: port.kind.startsWith('local') ? 'referenced-endpoint' as const : 'configured-alias' as const }))
        .sort(compareLocalPorts).map(projectLocalPort);
      const card = projectLocalCard(live ?? { id: graphId, key, name: display.card.name, bindingsRead: 'not-requested', origin: 'referenced' },
        ports, { x: 0, y: 0 }, live ? height : undefined);
      card.logicalKey = key;
      if (!live) {
        card.lastSeenAt = display.card.lastSeenAt;
        card.footprint = createCardFootprint(ports, true, height, this.state.footprintPreference(key));
        card.displayStatus = card.displayQualifier = 'Unconfirmed / last seen';
        card.hostDescription = 'Saved map; current host and bindings are unconfirmed.';
        card.tooltip = `Unconfirmed. Last seen ${new Date(Math.min(8.64e15, display.card.lastSeenAt)).toISOString()}.`;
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
          const assignment = this.unmountedAssignments.get(wire.id);
          if (assignment) { savedAssignments.set(wire.id, assignment); this.unmountedAssignments.delete(wire.id); }
        }
      }
      this.publishedPorts.set(key, new Set(logicalPorts.map(port => port.id)));
      cards.push(card);
    }
    const wires: RememberedSceneBatch['wires'][number][] = [];
    const changed = [...this.changedWires];
    this.changedWires.clear();
    for (const id of changed) this.wires.delete(id);
    for (const id of [...changed, ...this.wires.take(wireLimit, includeFar)]) {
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
    this.state.stage({ cards: savedCards, assignments: savedAssignments });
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

  private observe(nodes: Iterable<LocalGraphNode>, at: number) {
    this.change(this.overlay.observeCards(Array.from(nodes, ({ key, name }) => ({ key, name, lastSeenAt: at })), true));
  }

  private show(key: string) {
    this.deferred.delete(key);
    this.livePromoted.add(key);
    this.change(this.overlay.markDisplayed([key]));
  }

  private readyWire(wire: RememberedWire) { return this.visible.has(wire.row.ownerKey) && this.visible.has(wire.row.targetKey); }
  private nearWire(wire: RememberedWire) { return this.nearCard(wire.row.ownerKey) || this.nearCard(wire.row.targetKey); }
  private nearCard(key: string) {
    const point = this.state.pending.get(key) ?? this.state.positions.get(key) ?? this.preferred.get(key);
    return point ? this.isNear(point) : this.livePromoted.has(key);
  }

  private change(change: RememberedOverlayChange) {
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
    this.state.stage({ cards: savedCards, assignments: savedAssignments });
    for (const [key, card] of change.cards) {
      if (card) {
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
    }
    for (const changeWire of change.wires) {
      const wire = 'wire' in changeWire ? changeWire.wire : changeWire.before;
      if (changeWire.op === 'remove') this.unmountedAssignments.delete(wire.id);
      if (this.mountedWires.has(wire.id)) { this.changedWires.add(wire.id); this.wires.add(wire.id, true); }
      else if (this.readyWire(wire)) this.wires.add(wire.id, this.nearWire(wire));
    }
  }
}

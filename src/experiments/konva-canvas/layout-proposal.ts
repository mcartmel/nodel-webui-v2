import type { CardFootprint, FootprintMode, FootprintPreference, PortRows } from './card-footprint';
import { cardHeight, portPoint, type FixtureNode, type Point } from './fixture';
import type { LocalGraph } from './local-graph';
import { arrangeDisplayedLocalGraph, indexLocalGraphGeometry, localCardRectanglesOverlap, scoreLocalArrangement,
  type LocalArrangementScore, type LocalCardRectangle } from './local-placement';
import type { RememberedCommit } from './remembered-map-store';
import { RememberedOccupancy } from './remembered-projection';
import { SpatialIndex } from './spatial-index';
import { isSafeLayoutPoint, SESSION_LAYOUT_WORLD_LIMIT, type SessionCardPosition } from './session-layout';
import { arrangePositionChanged } from './arrange-position';

export type LayoutCommandResult = RememberedCommit | { readonly status: 'temporary' | 'unchanged' };

export interface ArrangementSnapshot {
  readonly cards: readonly FixtureNode[];
  readonly pinned: ReadonlySet<string>;
  readonly modes: ReadonlyMap<string, FootprintMode>;
  readonly compactBaselines?: ReadonlyMap<string, PortRows>;
  readonly preferences?: ReadonlyMap<string, FootprintPreference>;
  readonly inspectedPorts: ReadonlyMap<string, readonly string[]>;
  readonly graph: LocalGraph;
  readonly reservations: readonly LocalCardRectangle[];
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly generation: number;
  readonly signature: string;
}

export interface LayoutReplayCard extends SessionCardPosition {
  readonly width: number;
  readonly height: number;
  readonly rows?: { readonly left: number; readonly right: number };
  readonly starts?: { readonly left: number; readonly right: number };
  readonly visible?: { readonly left: readonly string[]; readonly right: readonly string[] };
}

/** Exact layout-only data for preview/replay. No binding or evidence snapshot is stored in a replay. */
export interface LayoutReplay {
  readonly before: ReadonlyMap<string, LayoutReplayCard>;
  readonly after: ReadonlyMap<string, LayoutReplayCard>;
}

export interface LayoutProposal {
  readonly policy: LayoutPolicy;
  readonly effectivePolicy: Exclude<LayoutPolicy, 'automatic'>;
  readonly generation: number;
  readonly signature: string;
  readonly affectedIds: readonly string[];
  readonly moved: number;
  readonly resized: number;
  readonly pinned: number;
  readonly replay: LayoutReplay;
  readonly positions: ReadonlyMap<string, Point>;
  readonly sizes: ReadonlyMap<string, CardFootprint>;
  readonly currentQuality?: LocalArrangementScore;
  readonly proposedQuality?: LocalArrangementScore;
}

export type LayoutPolicy = 'automatic' | 'directional' | 'balanced';

/** Validate an inverse as a single occupancy change, including newly reserved space. */
export function layoutRestoreClear(current: readonly LocalCardRectangle[], targets: ReadonlyMap<string, LocalCardRectangle>,
  reservations: Iterable<LocalCardRectangle>): boolean {
  const occupied = new SpatialIndex<LocalCardRectangle>();
  const positions = new Map(current.map(box => [box.id, box]));
  for (const box of current) {
    const proposed = targets.get(box.id) ?? box;
    occupied.set(proposed, proposed);
  }
  const reserved = new Set(reservations);
  for (const box of reserved) occupied.set(box, box);
  const budget = { remaining: 96_000 };
  for (const box of targets.values()) {
    const from = positions.get(box.id);
    if (!from) return false;
    let blocked = false;
    if (!occupied.query(box, budget, (other): false | undefined => {
      if (other.id === box.id || !localCardRectanglesOverlap(box, other)) return;
      const prior = positions.get(other.id);
      if (reserved.has(other) || !prior || !localCardRectanglesOverlap(from, prior)) {
        blocked = true;
        return false;
      }
      return undefined;
    }) || blocked) return false;
  }
  return true;
}

export function captureLayoutCard(card: FixtureNode, pinned: boolean, point: Point = card, footprint = card.footprint): LayoutReplayCard {
  return { x: point.x, y: point.y, pinned, width: card.width, height: footprint?.height ?? cardHeight(card), ...(footprint ? {
    rows: { ...footprint.rows }, starts: { left: footprint.start('left'), right: footprint.start('right') },
    visible: { left: [...footprint.visible('left')].map(port => port.id), right: [...footprint.visible('right')].map(port => port.id) }
  } : {}) };
}

export function createLayoutProposal(snapshot: ArrangementSnapshot, positions: ReadonlyMap<string, Point>,
  sizes: ReadonlyMap<string, CardFootprint>): LayoutProposal | undefined {
  const candidate = createLayoutCandidate(snapshot, positions, sizes);
  return candidate?.affectedIds.length ? candidate : undefined;
}

function createLayoutCandidate(snapshot: ArrangementSnapshot, positions: ReadonlyMap<string, Point>,
  sizes: ReadonlyMap<string, CardFootprint>): LayoutProposal | undefined {
  const before = new Map<string, LayoutReplayCard>();
  const after = new Map<string, LayoutReplayCard>();
  const changedPositions = new Map<string, Point>();
  const affectedIds: string[] = [];
  for (const card of snapshot.cards) {
    const pinned = snapshot.pinned.has(card.id);
    const point = positions.get(card.id) ?? card;
    const moved = arrangePositionChanged(card, point);
    if (before.has(card.id) || !isSafeLayoutPoint(point.x, point.y) || (pinned && moved)) return;
    const size = sizes.get(card.id);
    before.set(card.id, captureLayoutCard(card, pinned, card));
    after.set(card.id, captureLayoutCard(card, pinned, point, size));
    if (moved) changedPositions.set(card.id, { x: point.x, y: point.y });
    if (moved || size) affectedIds.push(card.id);
  }
  if ([...positions.keys(), ...sizes.keys()].some(id => !before.has(id))) return;
  const candidate = { policy: 'automatic' as const, effectivePolicy: 'directional' as const, generation: snapshot.generation, signature: snapshot.signature, affectedIds,
    moved: changedPositions.size, resized: sizes.size, pinned: snapshot.pinned.size, replay: { before, after }, positions: changedPositions, sizes };
  if (!affectedIds.length) return candidate;
  const index = new SpatialIndex<LocalCardRectangle>();
  const originals = new Map<LocalCardRectangle, LocalCardRectangle>();
  for (const reservation of snapshot.reservations) {
    index.set(reservation, reservation);
    originals.set(reservation, reservation);
  }
  for (const [id, card] of after) {
    const rectangle = { id, ...card };
    index.set(rectangle, rectangle);
    originals.set(rectangle, { id, ...before.get(id)! });
  }
  const budget = { remaining: 96_000 };
  for (const id of affectedIds) {
    const target = { id, ...after.get(id)! };
    const previous = { id, ...before.get(id)! };
    let blocked = false;
    if (!index.query(target, budget, (other) => {
      if (other.id === id || !localCardRectanglesOverlap(target, other) || localCardRectanglesOverlap(previous, originals.get(other)!)) return;
      blocked = true;
      return false;
    }) || blocked) return;
  }
  return candidate;
}

function encodedTopologyId(prefix: string, id: string): string {
  let encoded = '';
  for (let index = 0; index < id.length; index += 1) encoded += id.charCodeAt(index).toString(16).padStart(4, '0');
  return `${prefix}-${encoded || 'empty'}`;
}

function mountedSocketOffsets(graph: LocalGraph, cards: readonly FixtureNode[]): Map<string, number> {
  const cardById = new Map(cards.map(card => [card.id, card]));
  const offsets = new Map<string, number>();
  for (const port of graph.ports.values()) {
    const card = cardById.get(encodedTopologyId('n', port.nodeId));
    if (!card) continue;
    const socketId = encodedTopologyId('p', port.id);
    if (card.ports.some(socket => socket.id === socketId)) offsets.set(port.id, portPoint(card, socketId).y - card.y);
  }
  return offsets;
}

/** All policies share one snapshot, validation, save and replay boundary. */
export function proposeSceneArrangement(snapshot: ArrangementSnapshot, policy: LayoutPolicy = 'automatic', balanceCandidateColumns?: number): LayoutProposal | undefined {
  const candidate = prepareArrangement(snapshot)(policy, balanceCandidateColumns);
  return candidate?.affectedIds.length ? candidate : undefined;
}

function prepareArrangement(snapshot: ArrangementSnapshot) {
  const { cards, pinned, modes, inspectedPorts, graph, reservations, viewportWidth, viewportHeight } = snapshot;
  const current = new Map(cards.map(({ id, x, y }) => [id, { x, y }]));
  const reservedOccupancy = () => {
    const occupancy = new RememberedOccupancy();
    for (const { id, x, y, height } of reservations) occupancy.reserve(id, { x, y }, height);
    return occupancy;
  };
  const ordered = modes.size ? [...cards].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : cards;
  const desiredSizes = new Map<string, CardFootprint>();
  const resize = (card: FixtureNode, limit: number) => {
    const preference = snapshot.preferences?.get(card.id);
    const mode = preference?.mode ?? modes.get(card.id);
    if (!mode || mode === 'custom' && preference?.rows === undefined) return;
    return card.footprint?.sized(mode, viewportHeight, limit, inspectedPorts.get(card.id), true,
      preference?.compactRows ?? snapshot.compactBaselines?.get(card.id), preference?.rows);
  };
  for (const card of ordered) {
    const desired = resize(card, Infinity);
    if (desired) desiredSizes.set(card.id, desired);
  }
  const sizeCard = (card: FixtureNode, occupancy?: RememberedOccupancy) => {
    const desired = desiredSizes.get(card.id);
    if (!desired || !card.footprint) return card.footprint;
    if (desired.height <= card.footprint.height) return desired;
    const room = occupancy?.growthLimit(card, card.footprint.height, desired.height);
    const limit = Math.max(card.footprint.height, Math.min(room?.height ?? Infinity, SESSION_LAYOUT_WORLD_LIMIT - card.y));
    return limit < desired.height ? resize(card, limit) ?? card.footprint : desired;
  };
  const pinOccupancy = reservedOccupancy();
  for (const card of ordered) if (pinned.has(card.id)) pinOccupancy.update(card);
  const sizing = ordered.map(card => {
    const footprint = sizeCard(card, pinned.has(card.id) ? pinOccupancy : undefined);
    if (!footprint || footprint === card.footprint) return card;
    const sized = { ...card, footprint };
    if (pinned.has(card.id)) pinOccupancy.update(sized);
    return sized;
  });
  const footprints = new Map(sizing.map(node => [node.id, { width: node.width, height: cardHeight(node) }]));
  const offsets = mountedSocketOffsets(graph, sizing);
  return (policy: LayoutPolicy, balanceCandidateColumns?: number, onBalanceCandidateLimit?: (columns: number) => void): LayoutProposal | undefined => {
    let balanced = false;
    const positions = arrangeDisplayedLocalGraph(graph, current, pinned, footprints,
      { viewportWidth, viewportHeight, layoutPolicy: policy, onBalanceApplied: () => { balanced = true; },
        ...(onBalanceCandidateLimit ? { onBalanceCandidateLimit } : {}),
        ...(balanceCandidateColumns === undefined ? {} : { balanceCandidateColumns }) }, reservations, offsets);
    const sizes = new Map<string, CardFootprint>();
    // Recheck the placed rectangles: fallback placement may not install desired sizes.
    if (desiredSizes.size) {
      const occupancy = reservedOccupancy();
      for (const card of ordered) occupancy.update({ ...card, ...positions.get(card.id) });
      for (const card of ordered) if (desiredSizes.has(card.id)) {
        const moved = { ...card, ...positions.get(card.id) };
        const next = sizeCard(moved, occupancy);
        if (next && next !== card.footprint) { sizes.set(card.id, next); occupancy.update({ ...moved, footprint: next }); }
      }
    }
    const proposal = createLayoutCandidate(snapshot, positions, sizes);
    return proposal ? { ...proposal, policy, effectivePolicy: balanced ? 'balanced' : 'directional' } : undefined;
  };
}

/** Evaluate a fixed, bounded candidate batch, yielding between layouts so Cancel and graph updates can abort stale work. */
export async function proposeSceneArrangementProgressive(
  snapshot: ArrangementSnapshot, policy: LayoutPolicy, signal: AbortSignal, isCurrent: () => boolean = () => true
): Promise<LayoutProposal | undefined> {
  let best: { proposal: LayoutProposal; score: number } | undefined;
  let limit = 1;
  const discoveredLimit = (columns: number) => { limit = Math.max(limit, columns); };
  let geometry: ReturnType<typeof indexLocalGraphGeometry> | undefined;
  const logicalByCardId = new Map([...snapshot.graph.nodes.keys()].map(id => [encodedTopologyId('n', id), id]));
  let propose: ReturnType<typeof prepareArrangement> | undefined;
  const scoreCards = (cards: ReadonlyMap<string, LayoutReplayCard>, sizes?: LayoutProposal['sizes']): LocalArrangementScore => {
    geometry ??= { ...indexLocalGraphGeometry(snapshot.graph, snapshot.viewportHeight),
      socketOffsetsByPort: mountedSocketOffsets(snapshot.graph, snapshot.cards) };
    const points = new Map([...cards].flatMap(([id, card]) => {
      const logical = logicalByCardId.get(id);
      return logical === undefined ? [] : [[logical, card] as const];
    }));
    if (!sizes?.size) return scoreLocalArrangement(snapshot.graph, points, geometry);
    // Growth limits can change after placement. Score the accepted footprint,
    // not the original rail or a requested size that did not fit.
    const resized = snapshot.cards.map(card => {
      const footprint = sizes.get(card.id);
      return footprint ? { ...card, footprint } : card;
    });
    return scoreLocalArrangement(snapshot.graph, points, {
      ...geometry, socketOffsetsByPort: mountedSocketOffsets(snapshot.graph, resized)
    });
  };
  // The current cut is display evidence, not a candidate. Measuring it in
  // the search loop makes cache hits depend on the previously applied layout.
  const finish = (proposal?: LayoutProposal): LayoutProposal | undefined => {
    if (!proposal?.affectedIds.length || signal.aborted || !isCurrent()) return;
    return { ...proposal, currentQuality: scoreCards(proposal.replay.before),
      proposedQuality: proposal.proposedQuality ?? scoreCards(proposal.replay.after, proposal.sizes) };
  };
  for (let columns = 1; columns <= limit; columns += 1) {
    if (signal.aborted || !isCurrent()) return undefined;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (signal.aborted || !isCurrent()) return undefined;
    // Rank an unchanged winner too. Dropping it here makes repeat Arrange
    // select a worse layout merely because that candidate moves something.
    // The first pass discovers which counts can actually change a rank. Counts
    // above that limit only repeat the same unsplit geometry.
    propose ??= prepareArrangement(snapshot);
    const proposal = propose(policy, policy === 'directional' ? undefined : columns, discoveredLimit);
    if (!proposal) continue;
    const singleCandidate = policy === 'directional' || limit === 1;
    if (singleCandidate && !proposal.affectedIds.length) return undefined;
    if (singleCandidate) return finish(proposal);
    const scoredProposal = { ...proposal, proposedQuality: scoreCards(proposal.replay.after, proposal.sizes) };
    const cards = [...scoredProposal.replay.after.values()];
    const width = cards.length ? Math.max(...cards.map(card => card.x + card.width)) - Math.min(...cards.map(card => card.x)) : 0;
    const height = cards.length ? Math.max(...cards.map(card => card.y + card.height)) - Math.min(...cards.map(card => card.y)) : 0;
    const score = height / Math.max(320, snapshot.viewportHeight) + width / Math.max(320, snapshot.viewportWidth) * .35 +
      scoredProposal.proposedQuality.crossings * .05 + scoredProposal.proposedQuality.span / Math.max(640, snapshot.viewportWidth + snapshot.viewportHeight) * .01 +
      scoredProposal.moved / Math.max(1, cards.length) * .05 + scoredProposal.resized / Math.max(1, cards.length) * .03;
    if (!best || score < best.score) best = { proposal: scoredProposal, score };
  }
  return finish(best?.proposal);
}

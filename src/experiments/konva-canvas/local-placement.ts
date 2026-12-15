import { cardHeight, cardHeightForPortCounts, curvePoint, edgeCurve, NODE_WIDTH, portRowCenter, type Curve, type FixtureNode, type FixturePort, type Point } from './fixture';
import type { LocalGraph, LocalGraphNode, LocalGraphPort } from './local-graph';
import { arrangePositionChanged } from './arrange-position';
import { fittedCameraScale } from './camera-selection';
import { createCardFootprint, footprintHeight, isFullyInspected } from './card-footprint';
import { projectedFootprintPreference } from './footprint-preferences';
import { isSafeLayoutPoint, SESSION_LAYOUT_WORLD_LIMIT, type SessionCardPosition } from './session-layout';

export interface LocalPlacementOptions {
  columnGap?: number;
  rowGap?: number;
  componentGap?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  layoutPolicy?: 'automatic' | 'directional' | 'balanced';
  /** Internal progressive Arrange candidate; initial placement leaves this unset. */
  balanceCandidateColumns?: number;
  /** Report the distinct column counts supported by the ranks in this layout. */
  onBalanceCandidateLimit?: (columns: number) => void;
  /** Report when the candidate actually used the balanced rank treatment. */
  onBalanceApplied?: () => void;
}

const retainedRoutingEnabled = (import.meta as ImportMeta & { env: { VITE_KONVA_ROUTING?: string } }).env.VITE_KONVA_ROUTING !== '0';

export const LOCAL_GRAPH_INITIAL_CARD_LIMIT = 40;
export const LOCAL_GRAPH_FALLBACK_SAMPLE_SIZE = 8;

export interface LocalGraphMembership {
  readonly shown: ReadonlySet<string>;
  readonly deferred: ReadonlySet<string>;
  readonly discovered: number;
  readonly shouldOfferShowAll: boolean;
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

const BYPASS_CLEARANCE = 18;
const BYPASS_SWEEPS = 3;
const BYPASS_PAIR_LIMIT = 4_096;
const BYPASS_CHECK_LIMIT = 50_000;
const ARRANGE_LOCAL_PAIR_LIMIT = 50_000;
const ORDER_SCORE_WORK_LIMIT = 250_000;
const INVENTORY_GRID_COLUMNS = 10;
const INVENTORY_GRID_COLUMN_GAP = 44;
const INVENTORY_GRID_ROW_GAP = 32;
const INVENTORY_GRID_MINIMUM_ROWS = 4;
const INVENTORY_GROWTH_COLUMNS = 3;

function intervalsOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

type Band = { start: number; end: number };
const contains = (band: Band, y: number): boolean => y >= band.start && y <= band.end;

/** Select the closest y outside merged forbidden bands; lower y wins exact ties. */
export function closestFeasibleY(current: number, forbidden: Band[]): number {
  const merged = forbidden.filter((band) => band.end > band.start).sort((a, b) => a.start - b.start || a.end - b.end)
    .reduce<Band[]>((bands, band) => {
      const last = bands[bands.length - 1];
      if (last && band.start <= last.end) last.end = Math.max(last.end, band.end);
      else bands.push({ ...band });
      return bands;
    }, []);
  if (!merged.some((band) => contains(band, current))) return current;
  let closest = current;
  let distance = Infinity;
  const consider = (y: number) => {
    const delta = Math.abs(y - current);
    if (delta < distance || (delta === distance && y < closest)) {
      closest = y;
      distance = delta;
    }
  };
  for (const [i, band] of merged.entries()) {
    const above = band.start - 1;
    const below = band.end + 1;
    if (above > (merged[i - 1]?.end ?? -Infinity)) consider(above);
    if (below < (merged[i + 1]?.start ?? Infinity)) consider(below);
  }
  return closest;
}

/** Start disconnected inventory beyond a few typical peer-expansion columns. */
export function disconnectedInventoryAnchor(occupied: Iterable<FixtureNode>): Point {
  const cards = [...occupied];
  const right = cards.reduce((edge, card) => Math.max(edge, card.x + card.width), 0);
  const top = cards.length ? cards.reduce((edge, card) => Math.min(edge, card.y), cards[0]!.y) : 0;
  return { x: cards.length ? right + INVENTORY_GROWTH_COLUMNS * (NODE_WIDTH + 150) : 180, y: top };
}

/** Stable wrapping inventory grid; occupied cells are skipped, never reflowed. */
export function placeDisconnectedInventoryCard(
  card: FixtureNode,
  startSlot: number,
  anchor: Point,
  occupied: Iterable<FixtureNode>
): { readonly position: Point; readonly nextSlot: number } {
  const cards = [...occupied];
  const height = cardHeight(card);
  const rowPitch = disconnectedInventorySlotPitch(card);
  for (let slot = startSlot; slot < Number.MAX_SAFE_INTEGER; slot += 1) {
    const column = slot % INVENTORY_GRID_COLUMNS;
    const row = Math.floor(slot / INVENTORY_GRID_COLUMNS);
    const position = {
      x: anchor.x + column * (card.width + INVENTORY_GRID_COLUMN_GAP),
      y: anchor.y + row * rowPitch
    };
    const clear = cards.every((other) => {
      const otherHeight = cardHeight(other);
      return position.x + card.width + INVENTORY_GRID_ROW_GAP <= other.x ||
        other.x + other.width + INVENTORY_GRID_ROW_GAP <= position.x ||
        position.y + height + INVENTORY_GRID_ROW_GAP <= other.y ||
        other.y + otherHeight + INVENTORY_GRID_ROW_GAP <= position.y;
    });
    if (clear) return { position, nextSlot: slot + 1 };
  }
  throw new Error('No disconnected inventory grid slot is available.');
}

export function disconnectedInventorySlotPitch(card: FixtureNode): number {
  return Math.max(cardHeight(card), cardHeightForPortCounts(INVENTORY_GRID_MINIMUM_ROWS, INVENTORY_GRID_MINIMUM_ROWS)) + INVENTORY_GRID_ROW_GAP;
}

/** Forward skip cubics are monotone in x. Bracket the padded card's span conservatively. */
function bracketX(curve: Curve, x: number): [number, number] {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 16; step += 1) {
    const mid = (low + high) / 2;
    if (curvePoint(curve, mid).x < x) low = mid;
    else high = mid;
  }
  return [low, high];
}

/** Placement-only refinement: move unrelated cards out of initial direct bypasses. */
function clearInitialBypasses(graph: LocalGraph, positions: Map<string, Point>, geometry: LocalGraphGeometry): void {
  const fixtureNodes = new Map<string, FixtureNode>();
  for (const [id, node] of graph.nodes) {
    const ports: FixturePort[] = (geometry.portsByNode.get(id) ?? []).map((port) => {
      const side = port.kind === 'remote-action' || port.kind === 'local-event' ? 'right' : 'left';
      return { id: port.id, label: port.name, direction: side === 'right' ? 'out' : 'in', side, localKind: port.kind };
    });
    fixtureNodes.set(id, { id, name: node.name, x: positions.get(id)!.x, y: 0, width: localWidth(geometry, id), ports,
      ...(geometry.viewportHeight !== undefined ? { footprint: createCardFootprint(ports, isFullyInspected(node), geometry.viewportHeight, projectedFootprintPreference(node.key)) } : {}) });
  }

  // X and socket rows never change. Index each forward bypass/blocker pair once.
  const trial = new Map(positions);
  type Bypass = { blocker: FixtureNode; band: () => Band };
  const overCard = new Map([...fixtureNodes.keys()].map((id) => [id, [] as Bypass[]]));
  const bypasses: Bypass[] = [];
  let checks = 0;
  for (const connection of graph.connections.values()) {
    const from = graph.ports.get(connection.fromPortId)!;
    const to = graph.ports.get(connection.toPortId)!;
    const fromX = fixtureNodes.get(from.nodeId)!.x;
    const toX = fixtureNodes.get(to.nodeId)!.x;
    if (toX - fromX <= 2 * NODE_WIDTH) continue;
    const curve = edgeCurve({ id: connection.id, from: { nodeId: from.nodeId, portId: from.id },
      to: { nodeId: to.nodeId, portId: to.id } }, fixtureNodes);
    for (const blocker of fixtureNodes.values()) {
      // Decline dense inputs rather than refine against only a partial index.
      if (++checks > BYPASS_CHECK_LIMIT) return;
      if (blocker.x <= curve.start.x || blocker.x + blocker.width >= curve.end.x) continue;
      if (bypasses.length === BYPASS_PAIR_LIMIT) return;
      const [low] = bracketX(curve, blocker.x - BYPASS_CLEARANCE);
      const [, high] = bracketX(curve, blocker.x + blocker.width + BYPASS_CLEARANCE);
      // Horizontal endpoint tangents make y monotone as well. Moving a node
      // changes only its endpoint y, so reuse these two interpolation weights.
      const a = low * low * (3 - 2 * low);
      const b = high * high * (3 - 2 * high);
      const height = geometry.heightsByNode.get(blocker.id)!;
      const bypass: Bypass = { blocker, band: () => {
        const startY = curve.start.y + trial.get(from.nodeId)!.y;
        const endY = curve.end.y + trial.get(to.nodeId)!.y;
        const y1 = startY + (endY - startY) * a;
        const y2 = startY + (endY - startY) * b;
        return { start: Math.min(y1, y2) - BYPASS_CLEARANCE - height, end: Math.max(y1, y2) + BYPASS_CLEARANCE };
      } };
      overCard.get(blocker.id)!.push(bypass);
      bypasses.push(bypass);
    }
  }

  const collisions = () => new Set(bypasses.filter((bypass) => contains(bypass.band(), trial.get(bypass.blocker.id)!.y)));
  const candidates = [...fixtureNodes.values()].filter((card) => overCard.get(card.id)!.length > 0)
    .sort((a, b) => compare(a.id, b.id));
  let accepted = collisions();
  for (let sweep = 0; accepted.size && sweep < BYPASS_SWEEPS; sweep += 1) {
    let moved = false;
    for (const card of candidates) {
      const current = trial.get(card.id)!;
      const forbidden = overCard.get(card.id)!.map((bypass) => bypass.band());
      if (!forbidden.some((band) => contains(band, current.y))) continue;

      const height = geometry.heightsByNode.get(card.id)!;
      const cardRect = { start: card.x, end: card.x + card.width };
      for (const other of fixtureNodes.values()) {
        if (++checks > BYPASS_CHECK_LIMIT) return;
        if (other.id === card.id || !intervalsOverlap(cardRect, { start: other.x, end: other.x + other.width })) continue;
        const otherY = trial.get(other.id)!.y;
        forbidden.push({ start: otherY - height, end: otherY + geometry.heightsByNode.get(other.id)! });
      }

      const y = closestFeasibleY(current.y, forbidden);
      if (y !== current.y) {
        trial.set(card.id, { x: current.x, y });
        moved = true;
      }
    }
    if (!moved) break;
    // Guard the whole tentative sweep: a later endpoint move can swing a
    // curve back over an earlier card. Keep only a strict subset of the last
    // accepted collision set. A rejected sweep can still seed the next trial.
    const remaining = collisions();
    if (remaining.size >= accepted.size || [...remaining].some((bypass) => !accepted.has(bypass))) continue;
    for (const card of candidates) positions.set(card.id, trial.get(card.id)!);
    accepted = remaining;
  }
}

export interface LocalGraphGeometry {
  portsByNode: ReadonlyMap<string, readonly LocalGraphPort[]>;
  heightsByNode: ReadonlyMap<string, number>;
  widthsByNode?: ReadonlyMap<string, number>;
  /** World-relative rendered socket Y offsets keyed by graph port ID. */
  socketOffsetsByPort?: ReadonlyMap<string, number>;
  /** Arrange pins are immutable vertical constraints during the sweep. */
  fixedPositions?: ReadonlyMap<string, Point>;
  viewportHeight?: number;
}

function socketOffset(geometry: LocalGraphGeometry, port: LocalGraphPort, nodeId: string): number {
  const actual = geometry.socketOffsetsByPort?.get(port.id);
  if (actual !== undefined && Number.isFinite(actual)) return actual;
  const rows = geometry.portsByNode.get(nodeId) ?? [];
  const side = port.kind === 'local-action' || port.kind === 'remote-event' ? 'left' : 'right';
  const row = rows.filter(item => (item.kind === 'local-action' || item.kind === 'remote-event' ? 'left' : 'right') === side)
    .findIndex(item => item.id === port.id);
  return row < 0 ? portRowCenter(0) : portRowCenter(row);
}

/** Bounded two-way median ordering for the adjacent-column edges only. */
function medianOrder(
  graph: LocalGraph, buckets: Map<number, string[]>, geometry: LocalGraphGeometry, rowGap: number, splitRanks: ReadonlySet<number>
): void {
  const columns = [...buckets.keys()].sort((a, b) => a - b);
  const edges = [...graph.connections.values()].flatMap(connection => {
    const from = graph.ports.get(connection.fromPortId);
    const to = graph.ports.get(connection.toPortId);
    if (!from || !to) return [];
    const a = from.nodeId, b = to.nodeId;
    return a === b ? [] : [{ a, b, from, to }];
  });
  // Score is quadratic in a single busy corridor. Decline the entire bounded
  // refinement, preserving the deterministic baseline, when its worst-case
  // comparisons would exceed this layout-pass budget.
  if (edges.length * edges.length * Math.max(1, buckets.size) * 4 > ORDER_SCORE_WORK_LIMIT) return;
  const height = (id: string) => geometry.heightsByNode.get(id) ?? 90;
  const yOffsets = (order: readonly string[]) => {
    const map = new Map<string, number>();
    let y = 0;
    for (const id of order) { map.set(id, y); y += height(id) + rowGap; }
    const fixed = order.find(id => geometry.fixedPositions?.has(id));
    const shift = fixed === undefined ? 0 : geometry.fixedPositions!.get(fixed)!.y - map.get(fixed)!;
    for (const id of order) map.set(id, geometry.fixedPositions?.get(id)?.y ?? map.get(id)! + shift);
    return map;
  };
  const score = () => {
    let crossings = 0;
    let span = 0;
    for (let index = 0; index + 1 < columns.length; index += 1) {
      const leftColumn = buckets.get(columns[index]!)!;
      const rightColumn = buckets.get(columns[index + 1]!)!;
      const left = new Set(leftColumn), right = new Set(rightColumn);
      const leftY = yOffsets(leftColumn), rightY = yOffsets(rightColumn);
      const links = edges.flatMap(edge => {
        const forward = left.has(edge.a) && right.has(edge.b);
        const reverse = left.has(edge.b) && right.has(edge.a);
        if (!forward && !reverse) return [];
        const leftId = forward ? edge.a : edge.b;
        const rightId = forward ? edge.b : edge.a;
        // Geometry is consistently left-to-right regardless of wire direction.
        const leftPort = edge.a === leftId ? edge.from : edge.to;
        const rightPort = edge.a === rightId ? edge.from : edge.to;
        return [{ sourceId: leftId, targetId: rightId, takeoff: leftPort.id, y1: leftY.get(leftId)! + socketOffset(geometry, leftPort, leftId),
          y2: rightY.get(rightId)! + socketOffset(geometry, rightPort, rightId) }];
      });
      const ordered = [...links].sort((a, b) => a.y1 - b.y1 || compare(a.sourceId, b.sourceId) || compare(a.takeoff, b.takeoff) || a.y2 - b.y2);
      for (let first = 0; first < ordered.length; first += 1) for (let second = first + 1; second < ordered.length; second += 1) {
        const a = ordered[first]!, b = ordered[second]!;
        if (a.takeoff === b.takeoff) continue;
        if (a.y2 > b.y2) crossings += 1;
      }
      if (links.length) span += Math.max(...links.map(link => link.y1), ...links.map(link => link.y2)) -
        Math.min(...links.map(link => link.y1), ...links.map(link => link.y2));
    }
    return { crossings, span };
  };
  const better = (a: ReturnType<typeof score>, b: ReturnType<typeof score>) => a.crossings < b.crossings || (a.crossings === b.crossings && a.span < b.span);
  const originalScore = score();
  let best = originalScore;
  const bestOrders = new Map(columns.map(column => [column, [...buckets.get(column)!]]));
  const startOrders = new Map(columns.map(column => [column, [...buckets.get(column)!]]));
  for (let sweep = 0; sweep < 2; sweep += 1) {
    for (const column of sweep === 0 ? columns : [...columns].reverse()) {
      if (splitRanks.has(column)) continue; // These subcolumns already preserve port order.
      const peers = columns.filter(other => Math.abs(other - column) === 1);
      const order = buckets.get(column)!;
      const medians = new Map<string, number>();
      for (const id of order) {
        const samples: number[] = [];
        const peerY = new Map<number, Map<string, number>>(peers.map(peer => [peer, yOffsets(buckets.get(peer)!)]));
        for (const edge of edges) {
          if (edge.a === id) {
            const peerColumn = columns.find(candidate => peers.includes(candidate) && buckets.get(candidate)!.includes(edge.b));
            if (peerColumn !== undefined) {
              const targetPort = edge.a === id ? edge.to : edge.from;
              samples.push(peerY.get(peerColumn)!.get(edge.b)! + socketOffset(geometry, targetPort, edge.b));
            }
          } else if (edge.b === id) {
            const peerColumn = columns.find(candidate => peers.includes(candidate) && buckets.get(candidate)!.includes(edge.a));
            if (peerColumn !== undefined) {
              const targetPort = edge.b === id ? edge.from : edge.to;
              samples.push(peerY.get(peerColumn)!.get(edge.a)! + socketOffset(geometry, targetPort, edge.a));
            }
          }
        }
        const currentY = yOffsets(order).get(id) ?? 0;
        medians.set(id, samples.length ? samples.sort((a, b) => a - b)[Math.floor((samples.length - 1) / 2)]! : currentY);
      }
      // Pins constrain coordinates, not ranks. Autos can pass a pin, but
      // multiple pins must still appear in their physical vertical order.
      order.sort((a, b) => medians.get(a)! - medians.get(b)! || compare(a, b));
      const fixed = geometry.fixedPositions;
      if (fixed?.size) {
        const pins = order.filter(id => fixed.has(id)).sort((a, b) => fixed.get(a)!.y - fixed.get(b)!.y || compare(a, b));
        let next = 0;
        order.forEach((id, index) => { if (fixed.has(id)) order[index] = pins[next++]!; });
      }
      const candidate = score();
      if (better(candidate, best)) {
        best = candidate;
        for (const key of columns) bestOrders.set(key, [...buckets.get(key)!]);
      }
    }
  }
  if (better(best, originalScore)) for (const [column, order] of bestOrders) buckets.set(column, order);
  else for (const [column, order] of startOrders) buckets.set(column, order);
}

function columnYOffsets(
  columns: readonly (readonly [number, readonly string[]])[], adjacency: ReadonlyMap<string, ReadonlySet<string>>,
  geometry: LocalGraphGeometry, rowGap: number, splitRanks: ReadonlySet<number>
): Map<string, number> {
  const height = (id: string) => geometry.heightsByNode.get(id) ?? 90;
  const spans = columns.map(([, ids]) => ids.reduce((sum, id) => sum + rowGap + height(id), -rowGap));
  const positions = new Map<string, number>();
  for (const [index, [, ids]] of columns.entries()) {
    let y = 0;
    const hub = ids.length === 1 ? ids[0] : undefined;
    const peers = hub === undefined ? undefined : adjacency.get(hub);
    if (hub !== undefined && peers && peers.size >= 8) {
      // A split fan can have fewer than eight peers in every subcolumn.
      // Its whole block, including the opposite adjacent fan, supplies the height.
      let adjacentSpan = 0, blockSpan = 0, splitFan = false;
      for (const step of [-1, 1]) {
        for (let j = index + step; j >= 0 && j < columns.length; j += step) {
          const [rank, fan] = columns[j]!;
          if (rank - columns[j - step]![0] !== step || !fan.every(id => id !== hub && peers.has(id))) break;
          if (j === index + step && fan.length >= 8) adjacentSpan = Math.max(adjacentSpan, spans[j]!);
          blockSpan = Math.max(blockSpan, spans[j]!);
          splitFan ||= splitRanks.has(rank);
          // Beyond the first neighbouring rank, follow split subcolumns only.
          if (!splitRanks.has(rank)) break;
        }
      }
      y = Math.max(0, ((splitFan ? blockSpan : adjacentSpan) - height(hub)) / 2);
    }
    for (const id of ids) { positions.set(id, y); y += height(id) + rowGap; }
  }
  return positions;
}

function demandedGaps(graph: LocalGraph, columns: readonly (readonly string[])[], geometry: LocalGraphGeometry,
  socketRows: ReadonlyMap<string, number>): number[] {
  if (columns.length < 2) return [];
  const columnById = new Map<string, number>();
  for (const [index, ids] of columns.entries()) for (const id of ids) columnById.set(id, index);
  const intervalsByGap = Array.from({ length: columns.length - 1 }, () => [] as (Band & { takeoff: string })[]);
  for (const connection of graph.connections.values()) {
    const from = graph.ports.get(connection.fromPortId), to = graph.ports.get(connection.toPortId);
    if (!from || !to) continue;
    const fromColumn = columnById.get(from.nodeId), toColumn = columnById.get(to.nodeId);
    if (fromColumn === undefined || toColumn === undefined || Math.abs(fromColumn - toColumn) !== 1) continue;
    const a = socketRows.get(from.nodeId)! + socketOffset(geometry, from, from.nodeId);
    const b = socketRows.get(to.nodeId)! + socketOffset(geometry, to, to.nodeId);
    if (a === b) continue; // Horizontal wires occupy no vertical lane interval.
    intervalsByGap[Math.min(fromColumn, toColumn)]!.push({ start: Math.min(a, b), end: Math.max(a, b), takeoff: (fromColumn < toColumn ? from : to).id });
  }
  return intervalsByGap.map(laneGap);
}

function laneGap(intervals: readonly (Band & { takeoff: string })[]): number {
  const points = intervals.flatMap(interval => [{ y: interval.start, delta: 1, takeoff: interval.takeoff },
    { y: interval.end, delta: -1, takeoff: interval.takeoff }]).sort((a, b) => a.y - b.y || a.delta - b.delta || compare(a.takeoff, b.takeoff));
  const activeByTakeoff = new Map<string, number>();
  let peak = 0;
  for (const point of points) {
    const active = (activeByTakeoff.get(point.takeoff) ?? 0) + point.delta;
    if (active > 0) activeByTakeoff.set(point.takeoff, active); else activeByTakeoff.delete(point.takeoff);
    peak = Math.max(peak, activeByTakeoff.size);
  }
  return Math.max(110, Math.min(250, 150 + Math.max(0, peak - 1) * 12 + (peak > 1 ? 24 : 0)));
}

function arrangementColumnGap(graph: LocalGraph, positions: ReadonlyMap<string, Point>, geometry: LocalGraphGeometry): number {
  const columns = new Map<number, string[]>();
  for (const [id, point] of positions) {
    const ids = columns.get(point.x) ?? [];
    ids.push(id); columns.set(point.x, ids);
  }
  const ordered = [...columns].sort(([a], [b]) => a - b).map(([, ids]) => ids);
  return demandedGaps(graph, ordered, geometry, new Map([...positions].map(([id, point]) => [id, point.y])))
    .reduce((gap, lane) => Math.max(gap, lane), 110);
}

export interface LocalArrangementScore { readonly crossings: number; readonly span: number; readonly complete: boolean }

/** Count strict inversions without inspecting every pair of links. */
function countInversions(values: number[]): number {
  const work = new Array<number>(values.length);
  let inversions = 0;
  for (let width = 1; width < values.length; width *= 2) {
    for (let start = 0; start < values.length; start += width * 2) {
      const middle = Math.min(start + width, values.length);
      const end = Math.min(start + width * 2, values.length);
      let left = start, right = middle;
      for (let i = start; i < end; i += 1) {
        if (left < middle && (right === end || values[left]! <= values[right]!)) work[i] = values[left++]!;
        else { work[i] = values[right++]!; inversions += middle - left; }
      }
    }
    for (let i = 0; i < values.length; i += 1) values[i] = work[i]!;
  }
  return inversions;
}

/** Score post-clearance socket inversions within the same column corridor. */
export function scoreLocalArrangement(
  graph: LocalGraph, positions: ReadonlyMap<string, Point>, geometry: LocalGraphGeometry
): LocalArrangementScore {
  const corridors = new Map<string, { leftY: number; rightY: number }[]>();
  let top = Infinity, bottom = -Infinity;
  for (const connection of graph.connections.values()) {
    const from = graph.ports.get(connection.fromPortId);
    const to = graph.ports.get(connection.toPortId);
    if (!from || !to || from.nodeId === to.nodeId) continue;
    const a = positions.get(from.nodeId), b = positions.get(to.nodeId);
    if (!a || !b) continue;
    const forward = a.x <= b.x;
    const leftPort = forward ? from : to;
    const rightPort = forward ? to : from;
    const leftPoint = forward ? a : b;
    const rightPoint = forward ? b : a;
    const leftY = leftPoint.y + socketOffset(geometry, leftPort, leftPort.nodeId);
    const rightY = rightPoint.y + socketOffset(geometry, rightPort, rightPort.nodeId);
    top = Math.min(top, leftY, rightY);
    bottom = Math.max(bottom, leftY, rightY);
    if (leftPoint.x === rightPoint.x) continue;
    const key = `${leftPoint.x},${rightPoint.x}`;
    let links = corridors.get(key);
    if (!links) { links = []; corridors.set(key, links); }
    links.push({ leftY, rightY });
  }
  let crossings = 0;
  for (const links of corridors.values()) if (links.length > 1) {
    // Break equal takeoff heights by the destination; touching or shared
    // endpoints are not strict inversions. Different corridors cannot be
    // compared by endpoint order alone (bypasses may route out of the way).
    links.sort((a, b) => a.leftY - b.leftY || a.rightY - b.rightY);
    crossings += countInversions(links.map(link => link.rightY));
  }
  return { crossings, span: top === Infinity ? 0 : bottom - top, complete: true };
}

const localWidth = (geometry: LocalGraphGeometry, id: string): number => geometry.widthsByNode?.get(id) ?? NODE_WIDTH;

export function compareLocalPorts(a: LocalGraphPort, b: LocalGraphPort): number {
  return compare(a.kind, b.kind) || compare(a.name, b.name) || compare(a.id, b.id);
}

const geometryByPositions = new WeakMap<ReadonlyMap<string, Point>, { graph: LocalGraph; geometry: LocalGraphGeometry }>();

/** Reuse layout's geometry index when the projection receives its positions. */
export function localGraphGeometryForPositions(graph: LocalGraph, positions: ReadonlyMap<string, Point>): LocalGraphGeometry | undefined {
  const entry = geometryByPositions.get(positions);
  return entry?.graph === graph ? entry.geometry : undefined;
}

/** Build the shared, stable row-order and height index in one port pass. */
export function indexLocalGraphGeometry(graph: LocalGraph, viewportHeight?: number): LocalGraphGeometry {
  const byNode = new Map<string, LocalGraphPort[]>();
  const counts = new Map<string, { left: number; right: number }>();
  for (const nodeId of graph.nodes.keys()) {
    byNode.set(nodeId, []);
    counts.set(nodeId, { left: 0, right: 0 });
  }
  for (const port of graph.ports.values()) {
    const rows = byNode.get(port.nodeId);
    if (!rows) continue;
    rows.push(port);
    const count = counts.get(port.nodeId)!;
    if (port.kind === 'local-action' || port.kind === 'remote-event') count.left += 1;
    else count.right += 1;
  }
  for (const rows of byNode.values()) rows.sort(compareLocalPorts);
  const heightsByNode = new Map<string, number>();
  const socketOffsetsByPort = new Map<string, number>();
  for (const [nodeId, count] of counts) {
    const localPorts = byNode.get(nodeId)!;
    const fixturePorts: FixturePort[] = localPorts.map(port => {
      const side = port.kind === 'local-action' || port.kind === 'remote-event' ? 'left' : 'right';
      return { id: port.id, label: port.name, direction: side === 'right' ? 'out' : 'in', side, localKind: port.kind };
    });
    if (viewportHeight === undefined) {
      heightsByNode.set(nodeId, cardHeightForPortCounts(count.left, count.right));
      fixturePorts.forEach((port, index) => socketOffsetsByPort.set(localPorts[index]!.id,
        portRowCenter(fixturePorts.filter(candidate => candidate.side === port.side).findIndex(candidate => candidate.id === port.id))));
    } else {
      const node = graph.nodes.get(nodeId)!;
      const footprint = createCardFootprint(fixturePorts, isFullyInspected(node), viewportHeight, projectedFootprintPreference(node.key));
      heightsByNode.set(nodeId, footprint.height);
      for (const port of fixturePorts) {
        const attachment = footprint.attachment(port.id)!;
        socketOffsetsByPort.set(port.id, 'role' in attachment
          ? footprint.railTop(attachment.direction) + footprint.overflowSocketOffset(attachment.side, attachment.direction, attachment.role)
          : attachment.compact ? footprint.compactRowCenter() : portRowCenter(attachment.row));
      }
    }
  }
  return { portsByNode: byNode, heightsByNode, socketOffsetsByPort, ...(viewportHeight === undefined ? {} : { viewportHeight }) };
}

/** Select an initial display cut without changing discovery or inspection eligibility. */
export function selectLocalGraphMembership(
  graph: LocalGraph,
  options: { threshold?: number; fallbackSampleSize?: number } = {}
): LocalGraphMembership {
  const nodes = [...graph.nodes.values()].sort((a, b) => compare(a.key, b.key) || compare(a.id, b.id));
  const threshold = Math.max(0, options.threshold ?? LOCAL_GRAPH_INITIAL_CARD_LIMIT);
  const fallbackSampleSize = Math.max(1, options.fallbackSampleSize ?? LOCAL_GRAPH_FALLBACK_SAMPLE_SIZE);
  const terminals = new Set<string>();
  for (const connection of graph.connections.values()) {
    const from = graph.ports.get(connection.fromPortId)?.nodeId;
    const to = graph.ports.get(connection.toPortId)?.nodeId;
    if (from) terminals.add(from);
    if (to) terminals.add(to);
  }
  const isTerminal = (node: LocalGraphNode): boolean => {
    if (node.origin === 'local') return true;
    if (node.inspectionState === 'read' || node.inspectionState === 'partial' || node.inspectionState === 'failed' || node.inspectionState === 'cutoff') return true;
    return node.lookupState === 'no-route' || node.lookupState === 'invalid' || node.lookupState === 'failed' || node.lookupState === 'blocked';
  };
  const shown = new Set<string>();
  if (nodes.length <= threshold) {
    for (const node of nodes) shown.add(node.id);
  } else {
    for (const node of nodes) if (node.origin === 'local' || terminals.has(node.id) || isTerminal(node)) shown.add(node.id);
    // A no-data preview must still have bounded, deterministic content.
    if (!shown.size) for (const node of nodes.slice(0, fallbackSampleSize)) shown.add(node.id);
  }
  const deferred = new Set(nodes.filter(({ id }) => !shown.has(id)).map(({ id }) => id));
  return { shown, deferred, discovered: nodes.length, shouldOfferShowAll: deferred.size > 0 };
}

/** Stable top-to-bottom takeoff order in the original adjacent ranks. */
function rankPortOrder(
  graph: LocalGraph, geometry: LocalGraphGeometry, buckets: ReadonlyMap<number, string[]>, ranksByNode: ReadonlyMap<string, number>
): Map<string, number> {
  const rows = new Map<string, number>();
  for (const ids of buckets.values()) ids.forEach((id, row) => rows.set(id, row));
  const portRows = new Map<string, ReadonlyMap<string, number>>();
  const samples = new Map<string, { inward: number[]; adjacent: number[] }>();
  const collect = (id: string, port: LocalGraphPort) => {
    const rank = ranksByNode.get(id), peerRank = ranksByNode.get(port.nodeId);
    if (rank === undefined || peerRank === undefined || Math.abs(rank - peerRank) !== 1 || buckets.get(rank)!.length <= 12) return;
    let ordinal = portRows.get(port.nodeId);
    if (!ordinal) {
      const ports = geometry.portsByNode.get(port.nodeId) ?? [];
      // Include logical rows sharing one overflow socket; their order should
      // not depend on the page window or the order bindings were discovered.
      ordinal = new Map(ports.map(({ id }, i) => [id, i / (ports.length + 1)]));
      portRows.set(port.nodeId, ordinal);
    }
    const values = samples.get(id) ?? { inward: [], adjacent: [] };
    const value = rows.get(port.nodeId)! + (ordinal.get(port.id) ?? 0);
    (Math.abs(peerRank) < Math.abs(rank) ? values.inward : values.adjacent).push(value);
    samples.set(id, values);
  };
  for (const edge of graph.connections.values()) {
    const from = graph.ports.get(edge.fromPortId), to = graph.ports.get(edge.toPortId);
    if (!from || !to) continue;
    collect(from.nodeId, to);
    collect(to.nodeId, from);
  }
  return new Map([...samples].map(([id, { inward, adjacent }]) => {
    const values = inward.length ? inward : adjacent;
    values.sort((a, b) => a - b);
    return [id, values[Math.floor((values.length - 1) / 2)]!];
  }));
}

/** Split only oversized breadth-first ranks, at contiguous port-order breaks. */
function partitionOversizedRanks(
  buckets: Map<number, string[]>, geometry: LocalGraphGeometry, options: LocalPlacementOptions, rowGap: number,
  graph: LocalGraph, adjacency: ReadonlyMap<string, ReadonlySet<string>>, ranksByNode: ReadonlyMap<string, number>
): ReadonlySet<number> {
  const splitRanks = new Set<number>();
  if (options.layoutPolicy === 'directional' || ![...buckets.values()].some(ids => ids.length > 12)) return splitRanks;
  const ranks = [...buckets.keys()].sort((a, b) => a - b);
  const next = new Map<number, string[]>();
  let addedColumns = 0;
  let order: Map<string, number> | undefined;
  for (const rank of ranks) {
    const ids = buckets.get(rank)!;
    const outputRank = rank + addedColumns;
    if (ids.length <= 12) { next.set(outputRank, ids); continue; }
    const viewportHeight = Math.max(320, geometry.viewportHeight ?? 768);
    const viewportWidth = Math.max(320, options.viewportWidth ?? viewportHeight * 1.78);
    const maxColumns = Math.max(2, Math.min(8, Math.ceil(ids.length / 8)));
    options.onBalanceCandidateLimit?.(maxColumns);
    if (options.balanceCandidateColumns === 1 || (options.balanceCandidateColumns ?? 0) > maxColumns) { next.set(outputRank, ids); continue; }
    order ??= rankPortOrder(graph, geometry, buckets, ranksByNode);
    const fan = [...ids].sort((a, b) => (order!.get(a) ?? Infinity) - (order!.get(b) ?? Infinity) || compare(a, b));
    const heights = fan.map(id => geometry.heightsByNode.get(id) ?? 90);
    const total = heights.reduce((sum, height) => sum + height, 0);
    const candidates: { parts: string[][]; verticalSpan: number }[] = [];
    const fanSet = new Set(fan);
    const crossingCount = (parts: readonly string[][]) => {
      const columnById = new Map(parts.flatMap((part, column) => part.map(id => [id, column] as const)));
      let crossings = 0, wireLength = 0;
      for (const edge of graph.connections.values()) {
        const from = graph.ports.get(edge.fromPortId)?.nodeId;
        const to = graph.ports.get(edge.toPortId)?.nodeId;
        const fromColumn = from ? columnById.get(from) : undefined;
        const toColumn = to ? columnById.get(to) : undefined;
        if (fromColumn !== undefined && toColumn !== undefined && fromColumn !== toColumn) crossings += 1;
        else if (fromColumn !== undefined || toColumn !== undefined) wireLength += 1 + Math.abs((fromColumn ?? toColumn ?? 0));
      }
      return { crossings, wireLength };
    };
    const laneDemand = (parts: readonly string[][]) => Math.max(...parts.map(part =>
      part.reduce((sum, id) => sum + [...(adjacency.get(id) ?? [])].filter(peer => !fanSet.has(peer)).length, 0)));
    const originalSpan = total + rowGap * Math.max(0, fan.length - 1);
    if (originalSpan <= viewportHeight * 1.5) candidates.push({ parts: [ids], verticalSpan: originalSpan });
    const candidateCounts = options.balanceCandidateColumns === undefined
      ? Array.from({ length: maxColumns - 1 }, (_, index) => index + 2)
      : [Math.max(2, options.balanceCandidateColumns)];
    for (const count of candidateCounts) {
      const parts: string[][] = [];
      let start = 0, remainingHeight = total;
      for (let column = 0; column < count; column += 1) {
        const remainingColumns = count - column;
        const maxEnd = fan.length - (remainingColumns - 1);
        let end = start, height = 0;
        const target = remainingHeight / remainingColumns;
        while (end < maxEnd && (height < target || end === start)) height += heights[end++]!;
        if (column === count - 1) end = fan.length;
        parts.push(fan.slice(start, end));
        remainingHeight -= heights.slice(start, end).reduce((sum, item) => sum + item, 0);
        start = end;
      }
      const partHeights = parts.map(part => part.reduce((sum, id) => sum + (geometry.heightsByNode.get(id) ?? 90), 0) + rowGap * Math.max(0, part.length - 1));
      candidates.push({ parts, verticalSpan: Math.max(...partHeights) });
    }
    const feasible = candidates.filter(candidate => candidate.verticalSpan <= viewportHeight * 1.5);
    const score = ({ parts, verticalSpan }: typeof candidates[number]) => {
      const count = parts.length;
      const rankWidth = Math.max(...fan.map(id => localWidth(geometry, id)));
      const widthSpan = count * rankWidth + (count - 1) * (options.columnGap ?? 150);
      const lanes = laneDemand(parts) / 8;
      const wires = crossingCount(parts);
      // Bounded viewport score: scroll span dominates; horizontal span and
      // lane demand discourage trading a tall fan for a very wide one. The
      // measured crossing/wire estimates use only graph edges, never all-pairs.
      // The complexity term is a stable tie-break that prefers fewer columns.
      return verticalSpan / viewportHeight + widthSpan / viewportWidth * .35 + lanes * .05 +
        wires.crossings * .05 + wires.wireLength / fan.length * rankWidth / viewportWidth * .01 + Math.max(0, count - 2) * .45;
    };
    // A forced split that is the only feasible count needs no edge/lane scan.
    const winner = feasible.length > 1 ? feasible.map(candidate => ({ candidate, score: score(candidate) }))
      .sort((a, b) => a.score - b.score)[0]!.candidate : feasible[0] ?? candidates[candidates.length - 1]!;
    if (winner.parts.length > 1) {
      options.onBalanceApplied?.();
      addedColumns += winner.parts.length - 1;
      winner.parts.forEach((_, i) => splitRanks.add(outputRank + i));
    }
    winner.parts.forEach((part, i) => next.set(outputRank + i, part));
  }
  buckets.clear();
  for (const [rank, ids] of next) buckets.set(rank, ids);
  return splitRanks;
}

/** Deterministic one-shot directed placement. Coordinates are world-space top-lefts. */
export function placeLocalGraph(graph: LocalGraph, options: LocalPlacementOptions = {}, geometry = indexLocalGraphGeometry(graph, options.viewportHeight)): Map<string, Point> {
  const columnGap = options.columnGap ?? 150;
  const rowGap = options.rowGap ?? 28;
  const componentGap = options.componentGap ?? 180;
  const nodeIds = [...graph.nodes.keys()].sort(compare);
  const adjacency = new Map(nodeIds.map((id) => [id, new Set<string>()]));
  const outgoing = new Map(nodeIds.map((id) => [id, new Set<string>()]));
  const incoming = new Map(nodeIds.map((id) => [id, new Set<string>()]));
  const portOwner = new Map([...graph.ports].map(([id, port]) => [id, port.nodeId]));
  for (const edge of graph.connections.values()) {
    const from = portOwner.get(edge.fromPortId);
    const to = portOwner.get(edge.toPortId);
    if (!from || !to) continue;
    adjacency.get(from)?.add(to);
    adjacency.get(to)?.add(from);
    outgoing.get(from)?.add(to);
    incoming.get(to)?.add(from);
  }

  const result = new Map<string, Point>();
  const visited = new Set<string>();
  const components: { id: string; local: boolean; width: number; height: number; points: Map<string, Point> }[] = [];
  for (const seed of nodeIds) {
    if ((adjacency.get(seed)?.size ?? 0) === 0) continue;
    if (visited.has(seed)) continue;
    const peers = new Set<string>();
    const queue = [seed];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const id = queue[cursor]!;
      if (peers.has(id)) continue;
      peers.add(id);
      for (const peer of adjacency.get(id) ?? []) if (!peers.has(peer)) queue.push(peer);
    }
    for (const id of peers) visited.add(id);
    const localPeers = [...peers].filter((id) => graph.nodes.get(id)?.origin === 'local');
    const anchorCandidates = localPeers.length ? localPeers : [...peers];
    const anchor = anchorCandidates.sort((a, b) => (adjacency.get(b)?.size ?? 0) - (adjacency.get(a)?.size ?? 0) || compare(a, b))[0]!;
    const columns = new Map<string, number>([[anchor, 0]]);
    const walk = [anchor];
    for (let cursor = 0; cursor < walk.length; cursor += 1) {
      const id = walk[cursor]!;
      const column = columns.get(id)!;
      const neighbors = [...(adjacency.get(id) ?? [])].filter((peer) => peers.has(peer) && !columns.has(peer)).sort(compare);
      const right = neighbors.filter((peer) => outgoing.get(id)?.has(peer));
      const left = neighbors.filter((peer) => incoming.get(id)?.has(peer) && !outgoing.get(id)?.has(peer));
      const other = neighbors.filter((peer) => !right.includes(peer) && !left.includes(peer));
      for (const peer of [...right, ...left, ...other]) {
        columns.set(peer, column + (right.includes(peer) ? 1 : left.includes(peer) ? -1 : 1));
        walk.push(peer);
      }
    }

    const buckets = new Map<number, string[]>();
    for (const id of peers) {
      const column = columns.get(id) ?? 0;
      const items = buckets.get(column) ?? [];
      items.push(id);
      buckets.set(column, items);
    }
    for (const items of buckets.values()) items.sort(compare);
    const splitRanks = partitionOversizedRanks(buckets, geometry, options, rowGap, graph, adjacency, columns);
    // In a large star keep a hosted peer (then the first named peers) near
    // the hub, not a screenful containing only shared overflow takeoffs.
    for (const [column, fan] of buckets) {
      if (fan.length < 8 || splitRanks.has(column)) continue;
      const adjacentHub = [column - 1, column + 1].some(other => {
        const bucket = buckets.get(other);
        return bucket?.length === 1 && fan.every(id => adjacency.get(bucket[0]!)!.has(id));
      });
      if (!adjacentHub) continue;
      const ordered = [...fan].sort((a, b) => Number(graph.nodes.get(b)?.origin === 'local') - Number(graph.nodes.get(a)?.origin === 'local') || compare(a, b));
      const center = Math.floor((fan.length - 1) / 2);
      ordered.forEach((id, i) => { fan[center + (i % 2 ? (i + 1) / 2 : -i / 2)] = id; });
    }
    if (retainedRoutingEnabled) {
      medianOrder(graph, buckets, geometry, rowGap, splitRanks);
    }
    const localPositions = new Map<string, Point>();
    let x = 0;
    let componentWidth = 0;
    let componentHeight = 0;
    const orderedColumns = [...buckets].sort(([a], [b]) => a - b);
    const yOffsets = columnYOffsets(orderedColumns, adjacency, geometry, rowGap, splitRanks);
    const gaps = retainedRoutingEnabled && options.columnGap === undefined
      ? demandedGaps(graph, orderedColumns.map(([, items]) => items), geometry, yOffsets) : [];
    for (let columnIndex = 0; columnIndex < orderedColumns.length; columnIndex += 1) {
      const [, items] = orderedColumns[columnIndex]!;
      let columnWidth = 0;
      for (const id of items) {
        const y = yOffsets.get(id)!;
        localPositions.set(id, { x, y });
        columnWidth = Math.max(columnWidth, localWidth(geometry, id));
        componentWidth = Math.max(componentWidth, x + localWidth(geometry, id));
        const height = geometry.heightsByNode.get(id)!;
        componentHeight = Math.max(componentHeight, y + height);
      }
      x += columnWidth + (gaps[columnIndex] ?? columnGap);
    }
    components.push({ id: [...peers].sort(compare)[0]!, local: localPeers.length > 0, width: componentWidth, height: componentHeight, points: localPositions });
  }

  // Stable shelf packing keeps unrelated groups near one another rather than
  // extending the canvas indefinitely along X. Local groups lead the first shelf.
  components.sort((a, b) => Number(b.local) - Number(a.local) || b.width * b.height - a.width * a.height || compare(a.id, b.id));
  const aspect = Math.max(0.5, Math.min(3, (options.viewportWidth ?? 16) / (options.viewportHeight ?? 9)));
  const totalArea = components.reduce((sum, component) => sum + (component.width + componentGap) * (component.height + componentGap), 0);
  const shelfWidth = Math.max(components[0]?.width ?? 0, Math.sqrt(totalArea * aspect));
  let shelfX = 0;
  let shelfY = 0;
  let shelfHeight = 0;
  let connectedBottom = 0;
  for (const component of components) {
    if (shelfX > 0 && shelfX + component.width > shelfWidth) {
      shelfX = 0;
      shelfY += shelfHeight + componentGap;
      shelfHeight = 0;
    }
    for (const [id, point] of component.points) result.set(id, { x: shelfX + point.x, y: shelfY + point.y });
    shelfX += component.width + componentGap;
    shelfHeight = Math.max(shelfHeight, component.height);
    connectedBottom = Math.max(connectedBottom, shelfY + component.height);
  }

  // Keep isolated local cards compact instead of placing one full card-width per item.
  const isolated = nodeIds.filter((id) => (adjacency.get(id)?.size ?? 0) === 0);
  if (isolated.length) {
    const columns = Math.ceil(Math.sqrt(isolated.length));
    const rowHeights: number[] = [];
    const columnWidths: number[] = [];
    isolated.forEach((id, index) => {
      const row = Math.floor(index / columns);
      const column = index % columns;
      rowHeights[row] = Math.max(rowHeights[row] ?? 0, geometry.heightsByNode.get(id)!);
      columnWidths[column] = Math.max(columnWidths[column] ?? 0, localWidth(geometry, id));
    });
    const rowOffsets: number[] = [];
    let nextY = connectedBottom + (components.length ? componentGap : 0);
    rowHeights.forEach((height, row) => {
      rowOffsets[row] = nextY;
      nextY += height + rowGap;
    });
    let nextX = 0;
    const columnOffsets = columnWidths.map(width => {
      const x = nextX;
      nextX += width + componentGap;
      return x;
    });
    isolated.forEach((id, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      result.set(id, { x: columnOffsets[column]!, y: rowOffsets[row]! });
    });
  }
  // Legacy cubic bypass repair shifts cards based on the obsolete direct-curve
  // renderer. The gated router validates corridors without moving cards late.
  if (!retainedRoutingEnabled) clearInitialBypasses(graph, result, geometry);
  geometryByPositions.set(result, { graph, geometry });
  return result;
}

export interface LocalCardFootprint { readonly width: number; readonly height: number }

export interface LocalCardRectangle extends Point, LocalCardFootprint { readonly id: string }

export function localCardRectangle(card: FixtureNode): LocalCardRectangle {
  return { id: card.id, x: card.x, y: card.y, width: card.width, height: cardHeight(card) };
}

const UNKNOWN_SAVED_HEIGHT = footprintHeight({ left: 0, right: 0 });

/** Geometry only: absent saved anchors never enter the graph or projection. */
export function* pendingLocalCardReservations(
  pending: ReadonlyMap<string, SessionCardPosition>, heights?: ReadonlyMap<string, number>
): IterableIterator<LocalCardRectangle> {
  for (const [id, { x, y }] of pending) {
    if (isSafeLayoutPoint(x, y)) yield { id, x, y, width: NODE_WIDTH, height: heights?.get(id) ?? UNKNOWN_SAVED_HEIGHT };
  }
}

export function localCardRectanglesOverlap(a: LocalCardRectangle, b: LocalCardRectangle): boolean {
  return a.id !== b.id && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Nearest Euclidean top-left outside all expanded obstacles. Touching edges are legal. */
function closestClearPosition(
  card: LocalCardRectangle, target: Point, occupied: readonly LocalCardRectangle[], valid: (point: Point) => boolean = () => true
): Point {
  const { x, y } = isSafeLayoutPoint(target.x, target.y) ? target : { x: 0, y: 0 };
  const candidate = { ...card, x, y };
  if (!occupied.some(other => localCardRectanglesOverlap(candidate, other))) return { x, y };
  const obstacles = occupied.filter(other => other.id !== card.id).map(other => ({
    left: other.x - card.width, right: other.x + other.width, start: other.y - card.height, end: other.y + other.height
  })).sort((a, b) => a.start - b.start);
  const columns = new Set([x, -SESSION_LAYOUT_WORLD_LIMIT, SESSION_LAYOUT_WORLD_LIMIT]);
  for (const { left, right } of obstacles) {
    if (isSafeLayoutPoint(left, y)) columns.add(left);
    if (isSafeLayoutPoint(right, y)) columns.add(right);
  }
  let best: Point | undefined;
  let bestDistance = Infinity;
  const consider = (candidateX: number, candidateY: number) => {
    if (!isSafeLayoutPoint(candidateX, candidateY) || !valid({ x: candidateX, y: candidateY })) return;
    const distance = (candidateX - x) ** 2 + (candidateY - y) ** 2;
    if (!best || distance < bestDistance || (distance === bestDistance &&
      (candidateX < best.x || (candidateX === best.x && candidateY < best.y)))) {
      best = { x: candidateX, y: candidateY };
      bestDistance = distance;
    }
  };
  // With x fixed, merge overlapping bands at that x and find the open
  // interval containing the target. The optimum is on one of its boundaries.
  for (const candidateX of [...columns].sort((a, b) => Math.abs(a - x) - Math.abs(b - x) || a - b)) {
    if ((candidateX - x) ** 2 > bestDistance) break;
    let start = -Infinity;
    let end = -Infinity;
    for (const obstacle of obstacles) {
      if (obstacle.start >= Math.max(y, end)) break;
      if (candidateX <= obstacle.left || candidateX >= obstacle.right) continue;
      if (obstacle.start < end) end = Math.max(end, obstacle.end);
      else { start = obstacle.start; end = obstacle.end; }
    }
    if (start < y && y < end) {
      consider(candidateX, start);
      consider(candidateX, end);
    } else consider(candidateX, y);
  }
  return best ?? { x, y };
}

/** Cold restore reserves unmounted anchors, then uses pins, saved autos, and new positions in that order. */
export function restoreInitialLocalCards(
  cards: FixtureNode[], pending: Map<string, SessionCardPosition>, pinned: Set<string>, heights?: ReadonlyMap<string, number>
): boolean {
  const candidates = cards.flatMap((card) => {
    const saved = pending.get(card.id);
    if (!saved) return [];
    pending.delete(card.id);
    return isSafeLayoutPoint(saved.x, saved.y) ? [{ card, saved }] : [];
  }).sort((a, b) => Number(b.saved.pinned) - Number(a.saved.pinned) || compare(a.card.id, b.card.id));
  if (!candidates.length && !pending.size) return false;
  const occupied = [...pendingLocalCardReservations(pending, heights)];
  const restored = new Set<string>();
  const displaced: typeof candidates = [];
  for (const { card, saved } of candidates) {
    card.x = saved.x;
    card.y = saved.y;
    const rect = localCardRectangle(card);
    if (!saved.pinned && occupied.some(other => localCardRectanglesOverlap(rect, other))) {
      displaced.push({ card, saved });
      continue;
    }
    occupied.push(rect);
    restored.add(card.id);
    if (saved.pinned) pinned.add(card.id);
  }
  for (const { card, saved } of displaced) {
    Object.assign(card, closestClearPosition(localCardRectangle(card), saved, occupied));
    occupied.push(localCardRectangle(card));
    restored.add(card.id);
  }
  for (const card of cards) {
    if (restored.has(card.id)) continue;
    Object.assign(card, closestClearPosition(localCardRectangle(card), card, occupied));
    occupied.push(localCardRectangle(card));
  }
  return true;
}

/** Restore a late pin exactly; a larger than expected footprint may displace only colliding auto cards. */
export function restoreLateLocalCard(
  card: FixtureNode, saved: SessionCardPosition | undefined, occupied: FixtureNode[], pinned: Set<string>,
  reservations: Iterable<LocalCardRectangle> = [], movable: (id: string) => boolean = () => true
): Map<string, Point> | undefined {
  if (saved?.pinned && isSafeLayoutPoint(saved.x, saved.y)) {
    card.x = saved.x;
    card.y = saved.y;
    pinned.add(card.id);
    const placed = localCardRectangle(card);
    const displaced: LocalCardRectangle[] = [];
    const obstacles = [placed];
    for (const node of occupied) {
      const rectangle = localCardRectangle(node);
      if (!pinned.has(node.id) && movable(node.id) && localCardRectanglesOverlap(placed, rectangle)) displaced.push(rectangle);
      else obstacles.push(rectangle);
    }
    if (!displaced.length) return;
    for (const reservation of reservations) obstacles.push(reservation);
    const changes = new Map<string, Point>();
    for (const rectangle of displaced.sort((a, b) => compare(a.id, b.id))) {
      const position = closestClearPosition(rectangle, rectangle, obstacles);
      changes.set(rectangle.id, position);
      obstacles.push({ ...rectangle, ...position });
    }
    return changes;
  } else {
    Object.assign(card, closestClearPosition(localCardRectangle(card), saved ?? card, [...occupied.map(localCardRectangle), ...reservations]));
    return undefined;
  }
}

export interface InitialLocalGroupFrame {
  readonly nodeIds: readonly [string, string];
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly center: Point;
  readonly scale: number;
}

export interface InitialLocalPlacement {
  readonly membership: LocalGraphMembership;
  readonly graph: LocalGraph;
  readonly positions: ReadonlyMap<string, Point>;
  /** The best directly wired pair containing a local owner, sized for the viewport. */
  readonly initialGroup?: InitialLocalGroupFrame;
}

/** Compute the first real membership/layout plus a coherent, legible camera target. */
export function placeInitialLocalGraph(
  graph: LocalGraph,
  viewport: { readonly width: number; readonly height: number },
  minimumScale = 0.35,
  layoutPolicy: LocalPlacementOptions['layoutPolicy'] = 'automatic'
): InitialLocalPlacement {
  const membership = selectLocalGraphMembership(graph);
  const visibleGraph: LocalGraph = {
    ...graph,
    nodes: new Map([...graph.nodes].filter(([id]) => membership.shown.has(id))),
    ports: new Map([...graph.ports].filter(([, port]) => membership.shown.has(port.nodeId))),
    connections: new Map([...graph.connections].filter(([, connection]) => {
      const from = graph.ports.get(connection.fromPortId)?.nodeId;
      const to = graph.ports.get(connection.toPortId)?.nodeId;
      return !!from && !!to && membership.shown.has(from) && membership.shown.has(to);
    }))
  };
  const positions = placeLocalGraph(visibleGraph, { viewportWidth: viewport.width, viewportHeight: viewport.height, layoutPolicy });
  const geometry = localGraphGeometryForPositions(visibleGraph, positions) ?? indexLocalGraphGeometry(visibleGraph, viewport.height);
  const candidates = [...visibleGraph.connections.values()].flatMap((connection) => {
    const from = visibleGraph.ports.get(connection.fromPortId)?.nodeId;
    const to = visibleGraph.ports.get(connection.toPortId)?.nodeId;
    if (!from || !to || from === to || (visibleGraph.nodes.get(from)?.origin !== 'local' && visibleGraph.nodes.get(to)?.origin !== 'local')) return [];
    const a = positions.get(from);
    const b = positions.get(to);
    if (!a || !b) return [];
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const width = Math.max(a.x + NODE_WIDTH, b.x + NODE_WIDTH) - x;
    const height = Math.max(a.y + geometry.heightsByNode.get(from)!, b.y + geometry.heightsByNode.get(to)!) - y;
    const scale = fittedCameraScale(viewport.width, viewport.height, width, height);
    return [{ id: connection.id, frame: { nodeIds: [from, to] as const, bounds: { x, y, width, height },
      center: { x: x + width / 2, y: y + height / 2 }, scale } }];
  }).filter(({ frame }) => frame.scale >= minimumScale).sort((a, b) => b.frame.scale - a.frame.scale || compare(a.id, b.id));
  return { membership, graph: visibleGraph, positions, ...(candidates[0] ? { initialGroup: candidates[0].frame } : {}) };
}

/** Find the nearest point outside open intervals on an axis, allowing touching edges. */
function nearestClearAxis(target: number, min: number, max: number, bands: Band[]): number | undefined {
  let start = -Infinity;
  let end = -Infinity;
  for (const band of bands.sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (band.start < end) {
      end = Math.max(end, band.end);
    } else {
      if (start < target && target < end) break;
      if (band.start >= target) return target;
      start = band.start;
      end = band.end;
    }
  }
  if (!(start < target && target < end)) return target;
  if (start >= min && (end > max || target - start <= end - target)) return start;
  return end <= max ? end : undefined;
}

/** Shift the whole shape, first looking for a nearby gap on either preferred axis. */
function findArrangeShift(
  cards: readonly LocalCardRectangle[], obstacles: readonly LocalCardRectangle[], isClear: (shift: Point) => boolean
): Point {
  const envelope = cards.reduce((box, card) => ({
    left: Math.min(box.left, card.x), top: Math.min(box.top, card.y),
    right: Math.max(box.right, card.x + card.width), bottom: Math.max(box.bottom, card.y + card.height),
    lastX: Math.max(box.lastX, card.x), lastY: Math.max(box.lastY, card.y)
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity, lastX: -Infinity, lastY: -Infinity });
  const origin = { x: envelope.left, y: envelope.top };
  const worldLimit = SESSION_LAYOUT_WORLD_LIMIT;
  const minX = -worldLimit - origin.x;
  const maxX = worldLimit - envelope.lastX;
  const minY = -worldLimit - origin.y;
  const maxY = worldLimit - envelope.lastY;
  if (minX > maxX || minY > maxY) throw new Error('No safe Arrange position is available within the layout world bounds.');
  const x = Math.max(minX, Math.min(maxX, 0));
  const y = Math.max(minY, Math.min(maxY, 0));
  const nearest = (candidates: Point[], clear = isClear) => candidates.filter(clear)
    .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))[0];

  const block = { id: 'arrange-block', ...origin, width: envelope.right - origin.x, height: envelope.bottom - origin.y };
  // Above the pair budget sweep the component's bounding rectangle instead.
  // Reservations outside the swept row/column cannot force a distant escape.
  const sweepCards = cards.length * obstacles.length <= ARRANGE_LOCAL_PAIR_LIMIT ? cards : [block];
  const vertical: Band[] = [];
  const horizontal: Band[] = [];
  for (const card of sweepCards) for (const other of obstacles) {
    const left = other.x - card.width - card.x;
    const right = other.x + other.width - card.x;
    const top = other.y - card.height - card.y;
    const bottom = other.y + other.height - card.y;
    if (left < x && x < right) vertical.push({ start: top, end: bottom });
    if (top < y && y < bottom) horizontal.push({ start: left, end: right });
  }
  const dy = nearestClearAxis(y, minY, maxY, vertical);
  const dx = nearestClearAxis(x, minX, maxX, horizontal);
  const local: Point[] = [];
  if (dy !== undefined) local.push({ x, y: dy });
  if (dx !== undefined) local.push({ x: dx, y });
  // Validate the dense candidate in linear time, adding shifts before extents
  // just as the renderer will, even for fractional anchor coordinates.
  const blockClear = ({ x, y }: Point) => {
    let right = -Infinity;
    let bottom = -Infinity;
    for (const card of cards) {
      if (!isSafeLayoutPoint(card.x + x, card.y + y)) return false;
      right = Math.max(right, card.x + x + card.width);
      bottom = Math.max(bottom, card.y + y + card.height);
    }
    return obstacles.every(other => right <= other.x || other.x + other.width <= origin.x + x ||
      bottom <= other.y || other.y + other.height <= origin.y + y);
  };
  const nearby = nearest(local, sweepCards === cards ? isClear : blockClear); // Original column wins ties.
  if (nearby) return nearby;

  // For blocked axes, retain the escape outside the occupied envelope
  // and the existing rectangle search as a fallback. Validate every result.
  const bounds = obstacles.reduce((box, other) => ({ left: Math.min(box.left, other.x), top: Math.min(box.top, other.y),
    right: Math.max(box.right, other.x + other.width), bottom: Math.max(box.bottom, other.y + other.height) }),
  { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
  const escape = nearest([
    { x: bounds.left - envelope.right, y }, { x: bounds.right - origin.x, y },
    { x, y: bounds.top - envelope.bottom }, { x, y: bounds.bottom - origin.y }
  ]);
  if (escape) return escape;
  const shiftOf = (point: Point) => ({ x: point.x - origin.x, y: point.y - origin.y });
  const closest = closestClearPosition(block, { x: origin.x + x, y: origin.y + y }, obstacles, point => {
    const shift = shiftOf(point);
    return shift.x >= minX && shift.x <= maxX && shift.y >= minY && shift.y <= maxY;
  });
  const shift = shiftOf(closest);
  if (isClear(shift)) return shift;
  const edge = nearest([{ x: minX, y }, { x: maxX, y }, { x, y: minY }, { x, y: maxY }]);
  if (edge) return edge;
  throw new Error('No safe Arrange position is available within the layout world bounds.');
}

/** Arrange without moving dragged anchors; return only auto-card coordinates. */
export function arrangeLocalGraph(
  graph: LocalGraph,
  currentPositions: ReadonlyMap<string, Point>,
  draggedAnchors: ReadonlySet<string>,
  options: LocalPlacementOptions = {},
  geometry = indexLocalGraphGeometry(graph, options.viewportHeight),
  footprints: ReadonlyMap<string, LocalCardFootprint> = new Map(),
  reservations: Iterable<LocalCardRectangle> = []
): Map<string, Point> {
  const heightsByNode = new Map(geometry.heightsByNode);
  const widthsByNode = new Map(geometry.widthsByNode);
  for (const [id, { width, height }] of footprints) {
    heightsByNode.set(id, height);
    widthsByNode.set(id, width);
  }
  const fixedPositions = new Map([...draggedAnchors].flatMap(id => {
    const point = currentPositions.get(id);
    return point ? [[id, point] as const] : [];
  }));
  const actualGeometry: LocalGraphGeometry = { ...geometry, heightsByNode, widthsByNode, fixedPositions };
  const proposed = placeLocalGraph(graph, { ...options, layoutPolicy: options.layoutPolicy ?? 'directional' }, actualGeometry);
  const adjacency = new Map([...graph.nodes.keys()].map((id) => [id, new Set<string>()]));
  for (const connection of graph.connections.values()) {
    const from = graph.ports.get(connection.fromPortId)?.nodeId;
    const to = graph.ports.get(connection.toPortId)?.nodeId;
    if (!from || !to) continue;
    adjacency.get(from)?.add(to);
    adjacency.get(to)?.add(from);
  }
  const componentGap = options.componentGap ?? 180;
  const rowGap = options.rowGap ?? 28;
  // Pin-conflict clearance follows the demanded routed lane gap, not a stale
  // 150-unit default. Explicit caller spacing remains authoritative.
  const columnGap = options.columnGap ?? (retainedRoutingEnabled && fixedPositions.size
    ? arrangementColumnGap(graph, proposed, actualGeometry) : 150);
  const footprint = (id: string): LocalCardFootprint => ({ width: localWidth(actualGeometry, id), height: heightsByNode.get(id) ?? 90 });
  const result = new Map<string, Point>();
  // Match the same undirected components used by the placement pass. Isolated
  // inventory cards are one virtual component: their compact grid spacing is
  // intentional and must not be inflated to the connected-component margin.
  const componentById = new Map<string, string>();
  const groups: string[][] = [];
  const isolated: string[] = [];
  const grouped = new Set<string>();
  for (const seed of [...graph.nodes.keys()].sort(compare)) {
    if (grouped.has(seed)) continue;
    const ids: string[] = [];
    const queue = [seed];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const id = queue[cursor]!;
      if (grouped.has(id)) continue;
      grouped.add(id);
      ids.push(id);
      for (const peer of adjacency.get(id) ?? []) if (!grouped.has(peer)) queue.push(peer);
    }
    ids.sort(compare);
    groups.push(ids);
    for (const id of ids) componentById.set(id, ids[0]!);
    if (!adjacency.get(seed)?.size) {
      isolated.push(seed);
      continue;
    }
    // Translate the reference for pins too, without changing their actual
    // positions. Pins already on that reference are part of the base layout.
    const anchor = ids.find(id => draggedAnchors.has(id) && currentPositions.has(id));
    if (anchor !== undefined) {
      const canonical = proposed.get(anchor)!;
      const pinned = currentPositions.get(anchor)!;
      const dx = pinned.x - canonical.x;
      const dy = pinned.y - canonical.y;
      // Match the sweep's per-column Y reference, even when the component
      // anchor is in another column. Clearance still sees the real pins.
      const columnShifts = new Map<number, { top: number; dy: number }>();
      if (retainedRoutingEnabled) for (const id of ids) {
        const fixed = fixedPositions.get(id);
        const point = proposed.get(id)!;
        if (fixed && point.y < (columnShifts.get(point.x)?.top ?? Infinity)) {
          columnShifts.set(point.x, { top: point.y, dy: fixed.y - point.y });
        }
      }
      for (const id of ids) {
        const point = proposed.get(id)!;
        const shiftY = columnShifts.get(point.x)?.dy ?? dy;
        proposed.set(id, id === anchor && shiftY === dy ? pinned : { x: point.x + dx, y: point.y + shiftY });
      }
    }
  }
  if (isolated.length > 1) {
    for (const id of isolated) componentById.set(id, isolated[0]!);
  }
  type Occupied = LocalCardRectangle & { component?: string; atPreferred?: boolean };
  const occupied: Occupied[] = [];
  for (const id of [...graph.nodes.keys()].sort(compare)) {
    const point = draggedAnchors.has(id) ? currentPositions.get(id) : undefined;
    if (point) {
      const preferred = proposed.get(id)!;
      occupied.push({ id, component: componentById.get(id)!, ...point, ...footprint(id), atPreferred: !arrangePositionChanged(point, preferred) });
    }
  }
  for (const { id, x, y, width, height } of reservations) occupied.push({ id, x, y, width, height });
  const placementGroups = isolated.length > 1 ? [...groups.filter(([id]) => adjacency.get(id!)?.size), isolated] : groups;
  for (const ids of placementGroups) {
    const movable = ids.filter(id => !draggedAnchors.has(id)).map(id => ({ id, ...proposed.get(id)!, ...footprint(id) }));
    if (!movable.length) continue;
    const component = componentById.get(ids[0]!)!;
    const pointIsSafe = (dx: number, dy: number) => movable.every(card => isSafeLayoutPoint(card.x + dx, card.y + dy));
    const obstacles = occupied.map(other => {
      const gapX = component === other.component ? columnGap : componentGap;
      const gapY = component === other.component ? rowGap : componentGap;
      return { id: other.id, x: other.x - gapX, y: other.y - gapY, width: other.width + gapX * 2, height: other.height + gapY * 2,
        inBaseLayout: component === other.component && other.atPreferred };
    });
    const isClear = ({ x: dx, y: dy }: Point) => pointIsSafe(dx, dy) && movable.every(card => {
      const x = card.x + dx;
      const y = card.y + dy;
      return obstacles.every(other => (dx === 0 && dy === 0 && other.inBaseLayout) ||
        x + card.width <= other.x || other.x + other.width <= x || y + card.height <= other.y || other.y + other.height <= y);
    });
    let shift: Point = { x: 0, y: 0 };
    if (!isClear(shift)) {
      shift = findArrangeShift(movable, obstacles, isClear);
    }
    for (const card of movable) {
      const point = { x: card.x + shift.x, y: card.y + shift.y };
      result.set(card.id, point);
      occupied.push({ ...card, ...point, component });
    }
  }
  if (!retainedRoutingEnabled) return result;
  const finalPositions = new Map(currentPositions);
  for (const [id, point] of result) finalPositions.set(id, point);
  // Evaluate the final accepted coordinates, not the canonical ordering that
  // preceded pinned translations and clearance shifts. Keep it observable to
  // tests and downstream diagnostics; all returned coordinates remain bounded.
  const finalScore = scoreLocalArrangement(graph, finalPositions, actualGeometry);
  if (!Number.isFinite(finalScore.span)) throw new Error('Arrange produced non-finite socket bounds.');
  const baselineScore = scoreLocalArrangement(graph, currentPositions, actualGeometry);
  // Reservations and pin clearance run after the column sweep. Reject a
  // candidate if that final adjustment adds crossings to the visible baseline.
  if (baselineScore.complete && finalScore.complete && finalScore.crossings > baselineScore.crossings) {
    // Never roll back to missing, unsafe or overlapping auto cards. Include
    // reservations and pins, but ignore conflicts between immovable objects.
    const baseline: LocalCardRectangle[] = [];
    for (const card of occupied) {
      if (!card.component || !result.has(card.id)) { baseline.push(card); continue; }
      const point = currentPositions.get(card.id);
      if (!point || !isSafeLayoutPoint(point.x, point.y)) return result;
      baseline.push({ ...card, ...point });
    }
    baseline.sort((a, b) => a.x - b.x);
    let budget = ARRANGE_LOCAL_PAIR_LIMIT;
    for (const [index, card] of baseline.entries()) {
      for (let i = index + 1; i < baseline.length && baseline[i]!.x < card.x + card.width; i++) {
        const other = baseline[i]!;
        if (--budget < 0 || ((result.has(card.id) || result.has(other.id)) && localCardRectanglesOverlap(card, other))) return result;
      }
    }
    return new Map();
  }
  return result;
}

function projectedCardId(id: string): string {
  let encoded = '';
  for (let index = 0; index < id.length; index += 1) encoded += id.charCodeAt(index).toString(16).padStart(4, '0');
  return `n-${encoded || 'empty'}`;
}

/** Renderer-ID adapter for Arrange; hidden/deferred graph nodes are excluded. */
export function arrangeDisplayedLocalGraph(
  graph: LocalGraph,
  current: ReadonlyMap<string, Point>,
  pinned: ReadonlySet<string>,
  footprints: ReadonlyMap<string, LocalCardFootprint>,
  options: LocalPlacementOptions = {},
  reservations?: Iterable<LocalCardRectangle>,
  socketOffsetsByPort?: ReadonlyMap<string, number>
): Map<string, Point> {
  const logicalIdByCard = new Map([...graph.nodes.keys()].map((id) => [projectedCardId(id), id]));
  const visibleIds = new Set([...current.keys()].map((id) => logicalIdByCard.get(id)).filter((id): id is string => id !== undefined));
  const visibleNodes = new Map([...graph.nodes].filter(([id]) => visibleIds.has(id)));
  const visiblePorts = new Map([...graph.ports].filter(([, port]) => visibleIds.has(port.nodeId)));
  const visibleConnections = new Map([...graph.connections].filter(([, connection]) => {
    const from = graph.ports.get(connection.fromPortId)?.nodeId;
    const to = graph.ports.get(connection.toPortId)?.nodeId;
    return !!from && !!to && visibleIds.has(from) && visibleIds.has(to);
  }));
  const visibleGraph: LocalGraph = { ...graph, nodes: visibleNodes, ports: visiblePorts, connections: visibleConnections };
  const logicalPositions = new Map<string, Point>();
  for (const [id, point] of current) {
    const logicalId = logicalIdByCard.get(id);
    if (logicalId) logicalPositions.set(logicalId, point);
  }
  const logicalPinned = new Set([...pinned].map((id) => logicalIdByCard.get(id)).filter((id): id is string => id !== undefined));
  const logicalFootprints = new Map<string, LocalCardFootprint>();
  for (const [id, footprint] of footprints) {
    const logicalId = logicalIdByCard.get(id);
    if (logicalId) logicalFootprints.set(logicalId, footprint);
  }
  const geometry = indexLocalGraphGeometry(visibleGraph, options.viewportHeight);
  const arrangeGeometry: LocalGraphGeometry = socketOffsetsByPort ? { ...geometry, socketOffsetsByPort } : geometry;
  const arranged = arrangeLocalGraph(visibleGraph, logicalPositions, logicalPinned, options, arrangeGeometry, logicalFootprints,
    reservations);
  return new Map([...arranged].map(([id, point]) => [projectedCardId(id), point]));
}

/** True when a real local component contains a readable two-card configured link. */
export function hasReadableLocalConnection(
  graph: LocalGraph,
  viewport: { readonly width: number; readonly height: number },
  minimumZoom = 0.35
): boolean {
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) return false;
  const geometry = indexLocalGraphGeometry(graph, viewport.height);
  for (const connection of graph.connections.values()) {
    const from = graph.ports.get(connection.fromPortId);
    const to = graph.ports.get(connection.toPortId);
    if (!from || !to || from.nodeId === to.nodeId) continue;
    if (graph.nodes.get(from.nodeId)?.origin !== 'local' && graph.nodes.get(to.nodeId)?.origin !== 'local') continue;
    // Lanes widen the corridor, not the cards. Budget the widest gap without
    // running a speculative layout or charging each link another row.
    const bounds = { width: NODE_WIDTH * 2 + (retainedRoutingEnabled ? 250 : 150),
      height: geometry.heightsByNode.get(from.nodeId)! + geometry.heightsByNode.get(to.nodeId)! + 28 };
    if (fittedCameraScale(viewport.width, viewport.height, bounds.width, bounds.height) >= minimumZoom) return true;
  }
  return false;
}

/** Row order is stable by endpoint kind and then label, independent of input order. */
export function localPortsForNode(graph: LocalGraph, nodeId: string, geometry = indexLocalGraphGeometry(graph)): LocalGraphPort[] {
  return [...(geometry.portsByNode.get(nodeId) ?? [])];
}

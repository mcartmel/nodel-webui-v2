import { cardHeight, curveArrow, inspectRail, routeSocket, wireAttachmentKey, type Curve, type FixtureEdge, type FixtureNode, type Point } from './fixture';
import { MIXED_SOCKET_LEAD, type OrderedBend } from './ordered-fans';
import { WorldLaneReservations } from './lane-reservations';
import { expandRect, rectsTouch, reservationGridBounds, RouteSpatialIndex } from './route-spatial-index';
import { createWorldRoutePlan, renderCurved, renderCurvedCorridor, renderRouted, simplifyRoutePoints, type RouteReservation, type WorldRect, type WorldRoutePlan } from './world-route';

export type WireStyle = 'routed' | 'curved' | 'automatic';
export type RouteFailure = 'socket-buried' | 'search-budget' | 'lane-congested';
type Nodes = ReadonlyMap<string, FixtureNode>;
export type RenderedWire = { curves: Curve[]; arrow: ReturnType<typeof curveArrow> };
export interface RetainedWire {
  plan: WorldRoutePlan;
  styles: Record<WireStyle, RenderedWire>;
  blockers: ReadonlySet<string>;
  failure?: RouteFailure;
}

const PAD = 8; // contains the 14-unit hit stroke, paint, and arrow half-width
const LEAD = 24;
const PITCH = 12;
const FAN_STEPS = 6;
const DETOUR_LOOKUP_PAD = 120;
export const ROUTE_WORK = { candidates: 44, obstacleVisits: 1800, laneVisits: 600, directVisits: 128, visibilityCards: 8 } as const;
const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const distance = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const pointsRect = (points: readonly Point[]): WorldRect => {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) { x = Math.min(x, p.x); y = Math.min(y, p.y); right = Math.max(right, p.x); bottom = Math.max(bottom, p.y); }
  return { x, y, width: right - x, height: bottom - y };
};
const corners = (r: WorldRect): [Point, Point] => [{ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y + r.height }];
const hull = (c: Curve) => [c.start, c.control1, c.control2, c.end] as const;
const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function renderedWire(curves: Curve[], arrowInset?: number): RenderedWire {
  const socket = curves.at(-1)!.end;
  let arrow: RenderedWire['arrow'];
  for (let i = curves.length - 1; i >= 0 && !arrow; i--) arrow = curveArrow(curves[i]!, socket, arrowInset);
  return { curves, arrow };
}

/** Reject unresolved hulls conservatively. Subdivision finds clear curves whose
 * overall control hull crosses a rectangle without the curve crossing it. */
function curveTouches(rect: WorldRect, c: Curve, depth = 0, shared?: { left: number; right: number }): boolean {
  if (!rectsTouch(rect, pointsRect(hull(c)))) return false;
  // Only monotonic direct cubics pass shared bounds. Split straddling hulls
  // rather than treating a shared endpoint as a collision for the entire arc.
  if (shared && hull(c).every(p => p.x >= shared.left && p.x <= shared.right)) return false;
  if (depth === 6 || (!shared && (rectsTouch(rect, pointsRect([c.start])) || rectsTouch(rect, pointsRect([c.end]))))) return true;
  const a = middle(c.start, c.control1), b = middle(c.control1, c.control2), d = middle(c.control2, c.end);
  const e = middle(a, b), f = middle(b, d), m = middle(e, f);
  return curveTouches(rect, { start: c.start, control1: a, control2: e, end: m }, depth + 1, shared) ||
    curveTouches(rect, { start: m, control1: f, control2: d, end: c.end }, depth + 1, shared);
}

/** Use the allocator's exact owner/side/socket identity, and only the
 * common portion of the two takeoffs. Never exempt an entire related wire. */
function commonTakeoff(direct: WorldRoutePlan, other: WorldRoutePlan) {
  for (const track of direct.reservation?.tracks ?? []) {
    if (!track.sharedTakeoff) continue;
    const peer = other.reservation?.tracks.find(t => t.sharedTakeoff === track.sharedTakeoff);
    if (!peer) continue;
    const socket = samePoint(track.from, direct.sourceLead) || samePoint(track.from, direct.source.point) ? direct.source.point : direct.target.point;
    return {
      left: Math.max(Math.min(socket.x, track.from.x, track.to.x), Math.min(socket.x, peer.from.x, peer.to.x)),
      right: Math.min(Math.max(socket.x, track.from.x, track.to.x), Math.max(socket.x, peer.from.x, peer.to.x))
    };
  }
  return undefined;
}

type Candidate = { waypoints: Point[]; tier: number; natural?: boolean; channel?: boolean; fork?: boolean };
type Sockets = { source: ReturnType<typeof routeSocket>; target: ReturnType<typeof routeSocket> };

/** Visibility over a small local Hanan grid. Obstacles are already inflated;
 * bends sit a further 12 units away to leave room for both renderers. */
function visibilityPath(a: Point, b: Point, rects: readonly WorldRect[]): Point[] | undefined {
  const xs = [...new Set([a.x, b.x, ...rects.flatMap(r => [r.x - PITCH, r.x + r.width + PITCH])])].sort((l, r) => l - r);
  const ys = [...new Set([a.y, b.y, ...rects.flatMap(r => [r.y - PITCH, r.y + r.height + PITCH])])].sort((l, r) => l - r);
  const cols = xs.length;
  const points = ys.flatMap(y => xs.map(x => ({ x, y })));
  const start = points.findIndex(p => samePoint(p, a)), end = points.findIndex(p => samePoint(p, b));
  const cost = new Map([[start, 0]]), prev = new Map<number, number>(), queue = new Set([start]);
  const closed = new Set<number>();
  while (queue.size) {
    let current = -1, best = Infinity;
    for (const id of queue) {
      const total = cost.get(id)! + distance(points[id]!, b);
      if (total < best) { best = total; current = id; }
    }
    queue.delete(current); closed.add(current);
    if (current === end) {
      const path = [b];
      for (let id = end; prev.has(id);) { id = prev.get(id)!; path.push(points[id]!); }
      return simplifyRoutePoints(path.reverse()).slice(1, -1);
    }
    const p = points[current]!;
    for (const next of [current % cols ? current - 1 : -1, (current + 1) % cols ? current + 1 : -1, current - cols, current + cols]) {
      const q = points[next];
      if (!q || closed.has(next) || rects.some(r => rectsTouch(r, pointsRect([p, q])))) continue;
      const value = cost.get(current)! + distance(p, q);
      if (value >= (cost.get(next) ?? Infinity)) continue;
      cost.set(next, value); prev.set(next, current); queue.add(next);
    }
  }
  return undefined;
}

/** Scene lifetime: cards, verified alternatives, reverse dependencies, and the
 * actual accepted tracks are replaced/removed together, never on drag frames. */
export class RetainedRouting {
  private readonly cards = new RouteSpatialIndex<string>();
  private readonly routes = RouteSpatialIndex.reservations<string>();
  // A single offset cubic leaves the orthogonal reservation. Index that
  // additional ink too, so later settlements cannot converge onto it.
  private readonly directInk = RouteSpatialIndex.reservations<string>();
  private readonly footprints = new Map<string, (WorldRect & { cubic?: Curve })[]>();
  private readonly entries = new Map<string, RetainedWire>();
  private readonly owners = new Map<string, readonly [string, string]>();
  private readonly dependents = new Map<string, Set<string>>();
  private readonly lanes = new WorldLaneReservations();
  private maxCardWidth = 0;
  private maxCardHeight = 0;
  private priorityEpoch = 0;
  readonly failures: Record<RouteFailure, number> = { 'socket-buried': 0, 'search-budget': 0, 'lane-congested': 0 };

  constructor(private readonly orderedFans = false) {}

  /** Release stale tracks for the whole affected fan before considering its
   * first branch. Published geometry can stay in place until replacement. */
  releaseTracks(id: string): void { this.lanes.remove(id); this.directInk.remove(id); }

  get(id: string): RetainedWire | undefined { return this.entries.get(id); }
  envelope(id: string): WorldRect | undefined { return this.routes.get(id); }
  peakTracks(): number { return this.lanes.peakTracks(); }
  get influenceVersion(): number { return this.priorityEpoch; }

  /** Bounds all candidate runs, including the exterior/visibility detours,
   * fan ranks and the previous reservation a replan may replace or reuse.
   * Include the shared lane grid's neighboring buckets, not just visible ink. */
  reservationInfluence(edge: FixtureEdge): WorldRect | undefined {
    const from = this.cards.get(edge.from.nodeId)!, to = this.cards.get(edge.to.nodeId)!;
    const old = this.envelope(edge.id);
    const rank = (edge.laneCount ?? 1) + (edge.oppositeLaneCount ?? 0);
    // Local visibility detours extend beyond the socket hull by one whole
    // nearby card. Include route clearance, long-run shifts and legacy rails.
    const extra = DETOUR_LOOKUP_PAD + PITCH * (rank + FAN_STEPS + 2) + 2 * PAD;
    const base = pointsRect([...corners(from), ...corners(to), ...(old ? corners(old) : [])]);
    const dx = Math.max(128 + PAD, this.maxCardWidth + extra);
    const dy = Math.max(128 + PAD, this.maxCardHeight + extra);
    const scope = { x: base.x - dx, y: base.y - dy, width: base.width + 2 * dx, height: base.height + 2 * dy };
    // Include parallel clearance and direct ink. Only a spill beyond the
    // allocator's second scale still requires a global FIFO barrier.
    return reservationGridBounds(expandRect(scope, PITCH));
  }

  takeoffsChanged(edge: FixtureEdge, nodes: Nodes): boolean {
    const old = this.entries.get(edge.id)?.plan;
    if (!old) return true;
    const a = routeSocket(nodes.get(edge.from.nodeId)!, edge.from.portId), b = routeSocket(nodes.get(edge.to.nodeId)!, edge.to.portId);
    return a.side !== old.source.side || b.side !== old.target.side || !samePoint(a.point, old.source.point) || !samePoint(b.point, old.target.point);
  }

  updateCard(node: FixtureNode, dirty: Set<string>): void {
    const rect = expandRect({ x: node.x, y: node.y, width: node.width, height: cardHeight(node) }, PAD);
    const width = Math.ceil(rect.width / 32) * 32, height = Math.ceil(rect.height / 32) * 32;
    if (width > this.maxCardWidth || height > this.maxCardHeight) {
      this.maxCardWidth = Math.max(this.maxCardWidth, width);
      this.maxCardHeight = Math.max(this.maxCardHeight, height);
      this.priorityEpoch++;
    }
    this.changeCard(node.id, rect, dirty);
  }

  removeCard(id: string, dirty: Set<string>): void { this.changeCard(id, undefined, dirty); }

  private changeCard(id: string, next: WorldRect | undefined, dirty: Set<string>): void {
    const before = this.cards.get(id);
    if (before?.x === next?.x && before?.y === next?.y && before?.width === next?.width && before?.height === next?.height) return;
    for (const wire of this.dependents.get(id) ?? []) dirty.add(wire);
    const moved = before && (before.x !== next?.x || before.y !== next?.y);
    const stale: string[] = [];
    for (const rect of [before, next]) if (rect) this.routes.query(rect, { remaining: Infinity }, wire => {
      if (moved && rect === before && this.owners.get(wire)?.includes(id)) stale.push(wire);
      if (this.footprints.get(wire)?.some(run => rectsTouch(run, rect) && (!run.cubic || curveTouches(rect, run.cubic)))) dirty.add(wire);
    });
    // A moved fan's old takeoffs no longer share the new socket identity.
    // Release all incident reservations before settling the first sibling.
    for (const wire of stale) { dirty.add(wire); this.removeWire(wire); }
    if (next) this.cards.set(id, next); else this.cards.remove(id);
  }

  removeWire(id: string): void {
    const old = this.entries.get(id);
    if (old) {
      if (old.failure) this.failures[old.failure]--;
      for (const card of old.blockers) {
        const members = this.dependents.get(card)!;
        members.delete(id);
        if (!members.size) this.dependents.delete(card);
      }
    }
    this.routes.remove(id); this.directInk.remove(id); this.footprints.delete(id); this.lanes.remove(id); this.entries.delete(id); this.owners.delete(id);
  }

  clear(): void {
    this.cards.clear(); this.routes.clear(); this.directInk.clear(); this.footprints.clear(); this.entries.clear(); this.owners.clear(); this.dependents.clear(); this.lanes.clear();
    this.failures['socket-buried'] = this.failures['search-budget'] = 0;
    this.failures['lane-congested'] = 0;
    this.maxCardWidth = this.maxCardHeight = 0;
    this.priorityEpoch++;
  }

  settle(edge: FixtureEdge, nodes: Nodes, reuseTrack = false, order?: OrderedBend): RetainedWire {
    const from = nodes.get(edge.from.nodeId)!, to = nodes.get(edge.to.nodeId)!;
    const sockets: Sockets = { source: routeSocket(from, edge.from.portId), target: routeSocket(to, edge.to.portId) };
    const old = this.get(edge.id);
    const { source, target } = sockets;
    const facing = source.side !== target.side && (target.point.x - source.point.x) * (source.side === 'right' ? 1 : -1) > 0;
    const gap = Math.abs(target.point.x - source.point.x);
    const leadLength = facing ? Math.min(LEAD, gap / 3) : LEAD;
    const planFor = (waypoints: Point[], lead = leadLength) => createWorldRoutePlan({ edgeId: edge.id, ...sockets, waypoints, leadLength: lead, clearance: PAD });
    const { sourceLead: a, targetLead: b } = planFor([]);
    const oldLeadMatch = old && samePoint(old.plan.sourceLead, a) && samePoint(old.plan.targetLead, b);
    const fromRect = this.cards.get(from.id)!, toRect = this.cards.get(to.id)!;
    const union = pointsRect([...corners(fromRect), ...corners(toRect)]);
    const cleanEdge = { ...edge, routeOffset: undefined };
    const legacy = inspectRail(cleanEdge, nodes);
    // Only a forward, monotonic cubic can replace the curved variant.
    // Offset fans still need the independently hittable reserved lanes.
    const direct = !order && facing && (a.y === b.y || ((edge.laneCount ?? 1) === 1 && !edge.oppositeLaneCount && !edge.reciprocal)) &&
      legacy.curves.length === 1 && hull(legacy.curves[0]!).slice(1)
      .every((p, i) => (p.x - hull(legacy.curves[0]!)[i]!.x) * (b.x - a.x) >= 0) ? legacy.curves : undefined;
    const isLoop = from.id === to.id;
    const blockers = new Set<string>();
    const obstacleBudget = { remaining: ROUTE_WORK.obstacleVisits as number }, laneBudget = { remaining: ROUTE_WORK.laneVisits as number };
    const crossingBudget = { remaining: 144 };
    const directBudget = { remaining: ROUTE_WORK.directVisits as number };
    let buried = false;
    // Only the actual socket in a different card is diagnosed as unavoidable.
    for (const [socket, owner] of [[source, from.id], [target, to.id]] as const) {
      this.cards.query(pointsRect([socket.point]), obstacleBudget, (id, r) => {
        if (id !== owner && rectsTouch(expandRect(r, -PAD), pointsRect([socket.point]))) { buried = true; blockers.add(id); }
      });
    }

    function envelope(styles: Record<WireStyle, RenderedWire>, plan: WorldRoutePlan): WorldRect {
      const points = [...corners(plan.clearanceEnvelope)];
      for (const { curves, arrow } of new Set(Object.values(styles))) {
        for (const curve of curves) points.push(...hull(curve));
        if (arrow) points.push(arrow.tip, arrow.left, arrow.right);
      }
      return pointsRect(points);
    }

    const avoidsDirectInk = (styles: Record<WireStyle, RenderedWire>, plan: WorldRoutePlan) => {
      let clear = true;
      const complete = this.directInk.query(envelope(styles, plan), directBudget, id => {
        if (id === edge.id) return;
        const prior = this.entries.get(id)!;
        const cubic = prior.styles.curved.curves[0]!;
        const shared = commonTakeoff(prior.plan, plan);
        for (const { curves } of [styles.routed, styles.curved]) {
          if (curves.some(c => curveTouches(expandRect(pointsRect(hull(c)), PITCH), cubic, 0, shared))) {
            clear = false;
            return false;
          }
        }
        return;
      });
      return complete && clear;
    };

    const validate = (wire: RenderedWire, rect: WorldRect, id: string): boolean => {
      const last = wire.curves.length - 1;
      for (const [i, c] of wire.curves.entries()) {
        const lead = (socket: typeof source) => hull(c).every(p => p.y === socket.point.y &&
          (socket.side === 'right' ? p.x >= socket.point.x : p.x <= socket.point.x));
        if ((i === 0 && id === from.id && lead(source)) || (i === last && id === to.id && lead(target))) continue;
        // Legacy single cubic has horizontal endpoint tangents; constrain its
        // whole hull to the outside half-plane of each socket's own card.
        if (wire.curves === direct &&
          ((i === 0 && id === from.id && hull(c).slice(1).every(p => source.side === 'right' ? p.x >= source.point.x + PAD : p.x <= source.point.x - PAD)) ||
          (i === last && id === to.id && hull(c).slice(0, -1).every(p => target.side === 'left' ? p.x <= target.point.x - PAD : p.x >= target.point.x + PAD)))) continue;
        if (curveTouches(rect, c)) return false;
      }
      // The inset makes a normal arrow clear even at its target. Check its
      // complete triangle hull against the ink padding, not the hit padding.
      return !wire.arrow || !rectsTouch(expandRect(rect, -PAD + 1), pointsRect([wire.arrow.tip, wire.arrow.left, wire.arrow.right]));
    };

    const visible = (wire: RenderedWire, obstacles: ReadonlyMap<string, WorldRect>): boolean => {
      // One witness keeps a rejected alternative blocked. If it moves we
      // revalidate against the current index, not a stale list of witnesses.
      for (const [id, rect] of obstacles) if (!validate(wire, rect, id)) { blockers.add(id); return false; }
      return true;
    };

    const candidates: Candidate[] = [];
    const add = (tier: number, waypoints: Point[], natural = false) => candidates.push({ waypoints, tier, natural });
    const dogleg = (x: number) => a.y === b.y ? [] : [{ x, y: a.y }, { x, y: b.y }];
    const viaY = (y: number, exit = a.x, entry = b.x) =>
      [{ x: exit, y: a.y }, { x: exit, y }, { x: entry, y }, { x: entry, y: b.y }];
    const span = Math.abs(b.x - a.x);
    const aligned = facing && a.y === b.y && !isLoop;
    // Keep two pitches clear in the middle for the hit stroke and elbows.
    // The outermost turn can use the lead itself, so N turns need N-1 steps.
    const takeoff = facing ? Math.min(FAN_STEPS * PITCH, span / 3) : FAN_STEPS * PITCH;
    const sharedLength = aligned ? Math.min(takeoff, Math.max(0, Math.floor(span / 2) - PITCH)) : takeoff;
    const steps = Math.min(FAN_STEPS - 1, Math.floor(sharedLength / PITCH));
    const staggerLimit = aligned ? Math.min(Math.max(1, steps) * PITCH, sharedLength) : 0;
    const direction = Math.sign(b.x - a.x);
    const sourceKey = this.orderedFans ? wireAttachmentKey(edge, from, 'from', source) : JSON.stringify([from.id, source.side, source.point.x, source.point.y]);
    const targetKey = this.orderedFans ? wireAttachmentKey(edge, to, 'to', target) : JSON.stringify([to.id, target.side, target.point.x, target.point.y]);
    const reserveTracks = (path: Point[], ordered = false, fork = false): RouteReservation['tracks'] => {
      if (ordered) path = simplifyRoutePoints([source.point, ...path, target.point]);
      const tracks: RouteReservation['tracks'][number][] = [];
      for (let j = 1; j < path.length; j++) {
        let p = path[j - 1]!, q = path[j]!;
        if (p.x !== q.x && p.y !== q.y) continue;
        const addTrack = (from: Point, to: Point, sharedTakeoff?: string) => {
          if (!samePoint(from, to)) tracks.push({ from, to, clearance: PITCH, ...(sharedTakeoff ? { sharedTakeoff } : {}) });
        };
        if (p.y === q.y && j === 1 && (q.x > p.x ? 'right' : 'left') === source.side) {
          const length = fork ? MIXED_SOCKET_LEAD : ordered ? order?.end === 'from' ? order.share : leadLength : sharedLength;
          const end = { x: p.x + Math.sign(q.x - p.x) * Math.min(length, Math.abs(q.x - p.x)), y: p.y };
          addTrack(p, end, fork && order?.end === 'from' ? order.fork!.stemKey : sourceKey); p = end;
        }
        if (p.y === q.y && j === path.length - 1 && (p.x > q.x ? 'right' : 'left') === target.side) {
          const length = fork ? MIXED_SOCKET_LEAD : ordered ? order?.end === 'to' ? order.share : leadLength : sharedLength;
          const start = { x: q.x + Math.sign(p.x - q.x) * Math.min(length, Math.abs(q.x - p.x)), y: q.y };
          addTrack(start, q, fork && order?.end === 'to' ? order.fork!.stemKey : targetKey); q = start;
        }
        addTrack(p, q);
      }
      return tracks;
    };
    const wrapY = (y: number, extra = 0) => viaY(y,
      source.side === 'right' ? Math.max(a.x, union.x + union.width + PITCH + extra) : Math.min(a.x, union.x - PITCH - extra),
      target.side === 'right' ? Math.max(b.x, union.x + union.width + PITCH + extra) : Math.min(b.x, union.x - PITCH - extra));
    // Preserve projected fan order, including reverse and loop takeoffs. The
    // accepted lane can then make bounded shifts to avoid unrelated wires.
    const rank = edge.laneIndex ?? 0, count = edge.laneCount ?? 1;
    const fanShift = (rank - (count - 1) / 2) * PITCH;
    const above = isLoop || from.id > to.id;
    const xMiddle = (a.x + b.x) / 2;
    const safeMiddle = (x: number) => Math.max(Math.min(a.x, b.x), Math.min(Math.max(a.x, b.x), x));
    const exterior = (up: boolean, extra = 0) => wrapY(up ? union.y - PITCH - extra : union.y + union.height + PITCH + extra, extra);
    const upper = fromRect.y < toRect.y ? fromRect : toRect, lower = upper === fromRect ? toRect : fromRect;
    const between = (upper.y + upper.height + lower.y) / 2;
    if (order && facing && !isLoop && safeMiddle(order.x) === order.x) {
      if (order.fork) {
        const point = order.fork.point;
        const waypoints = [point, { x: order.x, y: point.y }, { x: order.x, y: order.end === 'from' ? b.y : a.y }];
        candidates.push({ waypoints: order.end === 'from' ? waypoints : waypoints.reverse(), tier: -2, natural: true, fork: true });
      } else add(-2, dogleg(order.x), true);
    }
    if (reuseTrack && !order && old && !old.failure && old.plan.waypoints.length && old.plan.sourceLead.x === a.x && old.plan.targetLead.x === b.x) {
      const prior = old.plan.waypoints.map(p => ({ ...p }));
      const first = prior[0]!, last = prior.at(-1)!;
      if (first.y === old.plan.sourceLead.y) first.y = a.y;
      if (last.y === old.plan.targetLead.y) last.y = b.y;
      // Retain the previous corridor's centerlines; only replace its two
      // takeoffs. Discard if paging would make an interior run diagonal.
      const points = [a, ...prior, b];
      if (points.slice(1).every((p, i) => p.x === points[i]!.x || p.y === points[i]!.y)) add(-1, prior, true);
    }
    if (legacy.rail && !isLoop) {
      const r = legacy.rail;
      // Legacy turns can be closer to the socket than the retained lead
      // (e.g. 12 vs 24 at zero gap). Never double back to reach a turn.
      const outside = (x: number, lead: Point, side: typeof source.side) => side === 'right' ? Math.max(x, lead.x) : Math.min(x, lead.x);
      add(0, viaY(r.y, outside(r.exitX, a, source.side), outside(r.entryX, b, target.side)), true);
    } else if (facing && !isLoop) add(0, dogleg(safeMiddle(xMiddle + fanShift)), true);
    else if (isLoop) add(0, exterior(true, 28 + rank * PITCH), true);
    else if (upper.y + upper.height + 2 <= lower.y) add(0, viaY(between + fanShift), true);
    else add(0, exterior(above, rank * PITCH), true);
    if (oldLeadMatch && old && !old.failure) add(0, [...old.plan.waypoints]);
    if (facing && !aligned && !isLoop && a.y !== b.y) {
      // Try short monotone doglegs before the wider horizontal channels.
      for (let step = 1; step <= FAN_STEPS; step++) for (const sign of [1, -1]) {
        add(1, dogleg(safeMiddle(xMiddle + fanShift + sign * step * PITCH)));
      }
    }
    // Before spending visits on small fan adjustments, try the horizontal
    // channels immediately outside each terminal row. Padded rows may be
    // less than two pitches apart. Keep both vertical legs in their socket
    // columns and certify the entire span against the card index below.
    const longRun = span > 2 * Math.max(fromRect.width, toRect.width);
    if (longRun) {
      const channels = [fromRect, toRect].flatMap(r => [r.y - PITCH / 2, r.y + r.height + PITCH / 2]);
      const mid = (a.y + b.y) / 2;
      const ordered = [...new Set(channels)].sort((x, y) => Math.abs(x - mid) - Math.abs(y - mid));
      for (const shift of [0, (FAN_STEPS + 1) * PITCH, PITCH]) for (const y of ordered) {
        candidates.push({ tier: 1, channel: true, waypoints: viaY(y,
          a.x + (source.side === 'right' ? shift : -shift), b.x + (target.side === 'right' ? shift : -shift)) });
      }
    }
    if (facing && !isLoop) {
      for (let step = 1; step <= FAN_STEPS; step++) for (const sign of [1, -1]) {
        // Deeper parallel tracks peel off earlier. Turn legs no longer
        // coincide at the socket lead when the fan needs a second outer lane.
        const stagger = Math.max(0, staggerLimit - (step - 1) * PITCH) * direction;
        add(1, viaY((a.y + b.y) / 2 + sign * step * PITCH, a.x + stagger, b.x - stagger));
      }
    }
    if (upper.y + upper.height + 2 <= lower.y) for (const k of [0, 1, -1, 2, -2]) add(1, viaY(between + fanShift + k * PITCH));
    let winner: RetainedWire | undefined, bestScore = Infinity, fallback: RetainedWire | undefined;
    let crowded: RetainedWire | undefined, fewestConflicts = Infinity, incomplete = false;
    const seen = new Set<string>();
    const checkInk = (wire: RenderedWire): boolean | undefined => {
      // Long diagonal endpoints can enclose most of the graph. Query the
      // narrow runs/elbows, not every card inside that enclosing rectangle.
      const checked = new Set<string>();
      let clear = true;
      const check = (id: string, rect: WorldRect) => {
        if (checked.has(id)) return;
        checked.add(id);
        if (!validate(wire, rect, id)) {
          blockers.add(id);
          clear = false;
          return false as const;
        }
        return;
      };
      for (const curve of wire.curves) {
        if (!this.cards.query(pointsRect(hull(curve)), obstacleBudget, check)) return undefined;
        if (!clear) return false;
      }
      const arrow = wire.arrow;
      if (arrow && !this.cards.query(pointsRect([arrow.tip, arrow.left, arrow.right]), obstacleBudget, check)) return undefined;
      return clear;
    };
    let expanded = false, alignedFan = false;
    for (let i = 0, trials = 0; trials < ROUTE_WORK.candidates; i++) {
      if (i === candidates.length) {
        if (expanded || winner || buried) break;
        expanded = true;
        const local = new Map<string, WorldRect>();
        this.cards.query(expandRect(pointsRect([source.point, target.point]), DETOUR_LOOKUP_PAD), { remaining: 300 }, (id, rect) => { local.set(id, rect); });
        const nearby = [...local].filter(([id]) => id !== from.id && id !== to.id)
          .sort(([id, r], [other, s]) => Number(blockers.has(other)) - Number(blockers.has(id)) ||
            distance(middle(...corners(r)), middle(a, b)) - distance(middle(...corners(s)), middle(a, b)) || (id < other ? -1 : 1))
          .slice(0, ROUTE_WORK.visibilityCards);
        const via = visibilityPath(a, b, [fromRect, toRect, ...nearby.map(([, r]) => r)]);
        if (via) add(2, via);
        const localUnion = pointsRect([...corners(union), ...nearby.flatMap(([, r]) => corners(r))]);
        for (const k of [0, 1, 2, 3, 4, 5]) for (const up of [above, !above]) {
          const extra = (k + rank) * PITCH;
          const y = up ? localUnion.y - PITCH - extra : localUnion.y + localUnion.height + PITCH + extra;
          add(2, viaY(y, a.x + (source.side === 'right' ? extra : -extra), b.x + (target.side === 'right' ? extra : -extra)));
          add(3, exterior(up, extra));
        }
      }
      const { waypoints, tier, natural, channel, fork } = candidates[i]!;
      if (channel && alignedFan) continue;
      const { sourceLead, targetLead } = fork ? planFor([], MIXED_SOCKET_LEAD) : { sourceLead: a, targetLead: b };
      const path = simplifyRoutePoints([sourceLead, ...waypoints, targetLead]);
      const key = JSON.stringify(path);
      if (seen.has(key)) continue;
      seen.add(key); trials++;
      const plan = planFor(path.slice(1, -1), fork ? MIXED_SOCKET_LEAD : leadLength);
      const tracks = reserveTracks(path, tier === -2, fork);
      const reservation: RouteReservation = { edgeId: edge.id, fanId: tier === -2 ? order!.key : JSON.stringify([from.id, to.id].sort()), rank, tracks };
      plan.reservation = reservation;
      const canNest = aligned && staggerLimit < PITCH && tier === 1 && path.length === 4 && path[1]!.x === a.x && path[2]!.x === b.x;
      if (channel && !canNest && fewestConflicts <= 1) {
        // Once we have card-clear fallback ink with at most one conflict,
        // another occupied channel cannot improve it. Reject only confirmed
        // conflicts before the long obstacle probes; save crossing work for clear ink.
        const occupancy = this.lanes.score(reservation, laneBudget, true, { remaining: 0 });
        if (!occupancy) { incomplete = true; break; }
        if (occupancy.parallel) continue;
      }
      const forkTip = fork && order?.end === 'to' ? order.fork!.point : undefined;
      // Draw the arrival arrow on its separated arm, not on the socket stem.
      const arrowInset = forkTip && Math.hypot(forkTip.x - target.point.x + Math.sign(forkTip.x - target.point.x) * 6, forkTip.y - target.point.y);
      const routed = renderedWire(renderRouted(plan, 6), arrowInset);
      const legacyDirect = natural && tier === 0 && aligned ? direct : undefined;
      // An ordered fan's elbows must fit within one pitch; wider smoothing
      // would make adjacent 12-unit bends geometrically cross their siblings.
      let curved = renderedWire(legacyDirect ?? renderCurvedCorridor(plan, tier === -2 ? 6 : 12), arrowInset);
      const autoCurves = natural && (isLoop || (facing && !legacy.rail));
      const automatic = autoCurves ? curved : routed;
      let styles = { routed, curved, automatic };
      if (!fallback) fallback = { plan, styles, blockers };
      if (buried) break;
      if (!obstacleBudget.remaining) { incomplete = true; break; }
      const routedClear = checkInk(routed);
      if (routedClear === undefined) { incomplete = true; break; }
      if (!routedClear) continue;
      const curvedClear = checkInk(curved);
      if (curvedClear === undefined) { incomplete = true; break; }
      if (!curvedClear) {
        // Both variants retain the same straight lane centerlines. Only
        // shorten the elbows if the wider curve cuts into a card's padding.
        curved = renderedWire(renderCurvedCorridor(plan, 4), arrowInset);
        const tight = checkInk(curved);
        if (tight === undefined) { incomplete = true; break; }
        if (!tight) continue;
      }
      styles = { routed, curved, automatic: autoCurves ? curved : routed };
      const clear = { plan, styles, blockers };
      if (aligned && tier === 0) alignedFan = true;
      const laneScore = this.lanes.score(reservation, laneBudget, true, crossingBudget);
      if (!laneScore) { incomplete = true; crowded ??= clear; break; }
      if (laneScore.parallel || !avoidsDirectInk(styles, plan)) {
        if (laneScore.parallel < fewestConflicts) { fewestConflicts = laneScore.parallel; crowded = clear; }
        // When the next nested turn falls inside the nominal lead, shorten
        // both leads instead of backtracking or squeezing the center hit run.
        // Recheck both indexes under the original work budgets.
        if (canNest) {
          const y = path[1]!.y;
          const shorter = leadLength + staggerLimit + PITCH - Math.abs(y - a.y);
          if (shorter >= 2 * PAD && shorter < leadLength && trials < ROUTE_WORK.candidates) {
            trials++;
            const turns = [{ x: source.point.x + direction * shorter, y }, { x: target.point.x - direction * shorter, y }];
            const nested = createWorldRoutePlan({ edgeId: edge.id, ...sockets, waypoints: turns, leadLength: shorter, clearance: PAD });
            nested.reservation = { ...reservation, tracks: reserveTracks([nested.sourceLead, ...turns, nested.targetLead]) };
            const score = this.lanes.score(nested.reservation, laneBudget, true, crossingBudget);
            if (!score) { incomplete = true; break; }
            if (score.parallel || score.crossings) continue;
            const routed = renderedWire(renderRouted(nested, 6));
            const curved = renderedWire(renderCurvedCorridor(nested, 4));
            const styles = { routed, curved, automatic: routed };
            const nearby = new Map<string, WorldRect>();
            if (!this.cards.query(envelope(styles, nested), obstacleBudget, (id, r) => { nearby.set(id, r); })) { incomplete = true; break; }
            if (visible(routed, nearby) && visible(curved, nearby) && avoidsDirectInk(styles, nested)) { winner = { plan: nested, styles, blockers }; break; }
          }
        }
        continue;
      }
      const length = path.slice(1).reduce((n, p, j) => n + distance(p, path[j]!), 0);
      const score = laneScore.crossings * 8 + tier * 22 + (path.length - 2) * 6 + length / 18 - (oldLeadMatch && old && JSON.stringify(old.plan.waypoints) === JSON.stringify(plan.waypoints) ? 1 : 0);
      if (score < bestScore) { bestScore = score; winner = clear; }
      if (winner && facing && !aligned) {
        // No later candidate can beat this route if its score is already at
        // the minimum attainable by every remaining geometry. Lane crossings
        // are nonnegative, path length is at least endpoint Manhattan distance,
        // and any forward offset route needs at least two bends. A matching old
        // route is inserted before these candidates and has already been seen.
        let minimumRemaining = Infinity;
        for (let next = i + 1; next < candidates.length; next++) {
          const candidate = candidates[next]!;
          const endpoints = candidate.fork ? planFor([], MIXED_SOCKET_LEAD) : { sourceLead: a, targetLead: b };
          const candidatePath = simplifyRoutePoints([endpoints.sourceLead, ...candidate.waypoints, endpoints.targetLead]);
          minimumRemaining = Math.min(minimumRemaining,
            candidate.tier * 22 + (candidatePath.length - 2) * 6 + distance(endpoints.sourceLead, endpoints.targetLead) / 18);
        }
        if (bestScore <= minimumRemaining) break;
      }
      // Candidate generation and lane scoring are independently bounded. For
      // offset facing ports, compare the local tier-1 lanes rather than
      // committing to the first clear two-channel alternative. Keep the
      // established first-clear policy for aligned and non-facing routes.
      if (tier === -2 || aligned || !facing || !crossingBudget.remaining || tier < 1 && !laneScore.crossings) break;
    }
    const bestEffort = crowded ?? fallback!;
    const { reservation: _unaccepted, ...unreserved } = bestEffort.plan;
    const result: RetainedWire = winner ?? { ...bestEffort, plan: unreserved,
      failure: buried ? 'socket-buried' : incomplete || !crowded ? 'search-budget' : 'lane-congested' };
    this.removeWire(edge.id);
    // Certify the optional direct variant only after securing a usable rail.
    // Neither a blocked cubic nor an incomplete comparison sacrifices it.
    if (winner && direct && !aligned) {
      const cubic = direct[0]!, ink = renderedWire(direct);
      const bounds = expandRect(pointsRect(hull(cubic)), PITCH);
      let isolated = true;
      if (checkInk(ink) && this.routes.query(bounds, directBudget, id => {
        const shared = commonTakeoff(winner.plan, this.entries.get(id)!.plan);
        if (this.footprints.get(id)!.some(run => curveTouches(expandRect(run, PITCH), cubic, 0, shared))) {
          isolated = false;
          return false;
        }
        return;
      }) && isolated) {
        result.styles.curved = result.styles.automatic = ink;
        this.directInk.set(edge.id, bounds);
      }
    }
    this.entries.set(edge.id, result);
    this.owners.set(edge.id, [from.id, to.id]);
    this.routes.set(edge.id, envelope(result.styles, result.plan));
    this.footprints.set(edge.id, [...new Set(Object.values(result.styles))].flatMap(({ curves, arrow }) => [
      ...curves.map(curve => curves === direct && !aligned ? { ...pointsRect(hull(curve)), cubic: curve } : pointsRect(hull(curve))),
      ...(arrow ? [pointsRect([arrow.tip, arrow.left, arrow.right])] : [])
    ]));
    if (result.failure) this.failures[result.failure]++;
    else this.lanes.replace(result.plan.reservation, edge.id);
    for (const card of blockers) {
      const wires = this.dependents.get(card) ?? new Set();
      wires.add(edge.id); this.dependents.set(card, wires);
    }
    return result;
  }
}

/** Fast style-matched first-paint/drag placeholder; it owns no tracks or blocker dependencies. */
export function temporaryWire(edge: FixtureEdge, nodes: Nodes, style: WireStyle = 'automatic'): Curve[] {
  const sourceNode = nodes.get(edge.from.nodeId)!, targetNode = nodes.get(edge.to.nodeId)!;
  const source = routeSocket(sourceNode, edge.from.portId), target = routeSocket(targetNode, edge.to.portId);
  const direction = source.side === 'right' ? 1 : -1;
  const gap = (target.point.x - source.point.x) * direction;
  const loop = sourceNode.id === targetNode.id;
  const facing = !loop && source.side !== target.side && gap > 0;
  if (facing && style !== 'routed') {
    // No obstacle search while preparing first ink or following a gesture.
    // Keep a forward cubic inside the horizontal gap even at short distances.
    const handle = Math.min(128, gap * 0.42) * direction;
    return [{ start: source.point, end: target.point,
      control1: { x: source.point.x + handle, y: source.point.y },
      control2: { x: target.point.x - handle, y: target.point.y } }];
  }
  const midX = (source.point.x + target.point.x) / 2;
  const exterior = !loop && !facing && source.side !== target.side;
  const above = exterior && edge.reciprocal && sourceNode.id > targetNode.id;
  const margin = LEAD + (exterior ? ((edge.laneIndex ?? 0) + (above ? 1 : 0)) * PITCH : 0);
  const railY = above ? Math.min(sourceNode.y, targetNode.y) - margin
    : Math.max(sourceNode.y + cardHeight(sourceNode), targetNode.y + cardHeight(targetNode)) + margin;
  const left = Math.min(sourceNode.x, targetNode.x) - margin;
  const right = Math.max(sourceNode.x + sourceNode.width, targetNode.x + targetNode.width) + margin;
  // When stacked cards slide across each other, a fixed socket lead can put
  // the vertical leg behind the opposite card. Wrap both legs outside their
  // combined X span using live endpoints only: no index or lane search.
  const exitX = exterior ? source.side === 'right' ? right : left : source.point.x + direction * LEAD;
  const entryX = exterior ? target.side === 'right' ? right : left : target.point.x + (target.side === 'left' ? -LEAD : LEAD);
  const plan = createWorldRoutePlan({ edgeId: edge.id, source, target, leadLength: facing ? Math.min(24, gap / 3) : 24, clearance: 0,
    waypoints: facing ? [{ x: midX, y: source.point.y }, { x: midX, y: target.point.y }] :
      [{ x: exitX, y: source.point.y }, { x: exitX, y: railY }, { x: entryX, y: railY }, { x: entryX, y: target.point.y }] });
  return style === 'curved' || (style === 'automatic' && loop) ? renderCurved(plan) : renderRouted(plan, 6);
}

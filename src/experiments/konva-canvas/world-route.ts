/** Style-neutral, world-space route data and pure renderers for topology wires. */
export interface WorldPoint { x: number; y: number }
export interface WorldRect { x: number; y: number; width: number; height: number }
export type SocketSide = 'left' | 'right' | 'top' | 'bottom';
export interface RouteSocket { point: WorldPoint; side: SocketSide }
export interface RouteReservation {
  /** Stable owner and fan identities are supplied by the reservation allocator. */
  edgeId: string;
  fanId?: string;
  rank?: number;
  /** Exact accepted tracks; renderer-independent world-space segments. */
  tracks: readonly { from: WorldPoint; to: WorldPoint; clearance: number; sharedTakeoff?: string }[];
}
export interface WorldRoutePlan {
  edgeId: string;
  source: RouteSocket;
  target: RouteSocket;
  sourceLead: WorldPoint;
  targetLead: WorldPoint;
  /** Ordered interior waypoints; may contain any number of detour points. */
  waypoints: readonly WorldPoint[];
  clearance: number;
  clearanceEnvelope: WorldRect;
  reservation?: RouteReservation;
}
export interface WorldCurve { start: WorldPoint; control1: WorldPoint; control2: WorldPoint; end: WorldPoint }

const finite = (n: number) => Number.isFinite(n);
const validPoint = (p: WorldPoint) => finite(p.x) && finite(p.y);
const distance = (a: WorldPoint, b: WorldPoint) => Math.hypot(b.x - a.x, b.y - a.y);
const unit = (v: WorldPoint): WorldPoint => { const length = Math.hypot(v.x, v.y); return length ? { x: v.x / length, y: v.y / length } : { x: 0, y: 0 }; };
const add = (a: WorldPoint, b: WorldPoint): WorldPoint => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: WorldPoint, n: number): WorldPoint => ({ x: a.x * n, y: a.y * n });

/** Construct a validated plan from actual socket coordinates and optional detours. */
export function createWorldRoutePlan(input: {
  edgeId: string; source: RouteSocket; target: RouteSocket; leadLength?: number;
  waypoints?: readonly WorldPoint[]; clearance?: number; reservation?: RouteReservation;
}): WorldRoutePlan {
  const { edgeId, source, target } = input;
  const leadLength = input.leadLength ?? 12;
  const clearance = input.clearance ?? 0;
  if (!edgeId.trim() || !validPoint(source.point) || !validPoint(target.point) || !finite(leadLength) || leadLength < 0 || !finite(clearance) || clearance < 0)
    throw new RangeError('Route requires an id, finite sockets, and non-negative finite lead/clearance');
  const waypoints = [...(input.waypoints ?? [])];
  if (waypoints.some((p) => !validPoint(p))) throw new RangeError('Route waypoints must be finite');
  if (input.reservation && (!input.reservation.edgeId.trim() || input.reservation.tracks.some((track) =>
    !validPoint(track.from) || !validPoint(track.to) || !finite(track.clearance) || track.clearance < 0)))
    throw new RangeError('Reservation tracks require finite endpoints and non-negative finite clearance');
  const direction: Record<SocketSide, WorldPoint> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };
  const sourceLead = add(source.point, scale(direction[source.side], leadLength));
  const targetLead = add(target.point, scale(direction[target.side], leadLength));
  const points = [source.point, sourceLead, ...waypoints, targetLead, target.point];
  const xs = points.map(({ x }) => x); const ys = points.map(({ y }) => y);
  const envelope = { x: Math.min(...xs) - clearance, y: Math.min(...ys) - clearance,
    width: Math.max(...xs) - Math.min(...xs) + 2 * clearance, height: Math.max(...ys) - Math.min(...ys) + 2 * clearance };
  return { edgeId, source, target, sourceLead, targetLead, waypoints, clearance, clearanceEnvelope: envelope,
    ...(input.reservation ? { reservation: input.reservation } : {}) };
}

const routePoints = (plan: WorldRoutePlan) => [plan.source.point, plan.sourceLead, ...plan.waypoints, plan.targetLead, plan.target.point];
const samePoint = (a: WorldPoint, b: WorldPoint) => a.x === b.x && a.y === b.y;

export function simplifyRoutePoints(points: readonly WorldPoint[]): WorldPoint[] {
  const result: WorldPoint[] = [];
  for (const point of points) {
    const b = result.at(-1), a = result.at(-2);
    if (b && samePoint(b, point)) continue;
    if (a && b && ((a.x === b.x && b.x === point.x && (b.y - a.y) * (point.y - b.y) > 0) ||
      (a.y === b.y && b.y === point.y && (b.x - a.x) * (point.x - b.x) > 0))) result.pop();
    result.push(point);
  }
  return result;
}
const lineCurve = (a: WorldPoint, b: WorldPoint): WorldCurve => ({ start: a, control1: add(a, scale({ x: b.x - a.x, y: b.y - a.y }, 1 / 3)), control2: add(a, scale({ x: b.x - a.x, y: b.y - a.y }, 2 / 3)), end: b });

/** Routed renderer: orthogonal runs with radius clamped to both adjacent spans. */
function renderCorners(plan: WorldRoutePlan, radius: number, handleRatio: number): WorldCurve[] {
  const points = simplifyRoutePoints(routePoints(plan));
  if (points.length < 2) return [lineCurve(plan.source.point, plan.target.point)];
  const curves: WorldCurve[] = []; let cursor = points[0]!;
  for (let i = 1; i < points.length - 1; i++) {
    const corner = points[i]!; const next = points[i + 1]!;
    const incoming = unit({ x: corner.x - cursor.x, y: corner.y - cursor.y });
    const outgoing = unit({ x: next.x - corner.x, y: next.y - corner.y });
    const turn = Math.abs(incoming.x * outgoing.y - incoming.y * outgoing.x);
    if (!turn || radius === 0) { curves.push(lineCurve(cursor, corner)); cursor = corner; continue; }
    const r = Math.min(radius, distance(points[i - 1]!, corner) / 2, distance(corner, next) / 2);
    const entry = add(corner, scale(incoming, -r)); const exit = add(corner, scale(outgoing, r));
    curves.push(lineCurve(cursor, entry));
    const k = handleRatio * r;
    curves.push({ start: entry, control1: add(entry, scale(incoming, k)), control2: add(exit, scale(outgoing, -k)), end: exit });
    cursor = exit;
  }
  curves.push(lineCurve(cursor, points.at(-1)!));
  return curves;
}

export function renderRouted(plan: WorldRoutePlan, radius = 8): WorldCurve[] {
  if (!finite(radius) || radius < 0) throw new RangeError('Corner radius must be finite and non-negative');
  return renderCorners(plan, radius, 0.5522847498);
}

/** Local G1 smoothing for a narrow corridor; stays inside each elbow's
 * convex hull and retains the exact centerline of the adjacent tracks. */
export function renderCurvedCorridor(plan: WorldRoutePlan, clearance: number): WorldCurve[] {
  if (!finite(clearance) || clearance < 0) throw new RangeError('Clearance must be finite and non-negative');
  return renderCorners(plan, clearance, 0.76);
}

/** Curved renderer: smooth cubic chain through the exact same route plan. */
export function renderCurved(plan: WorldRoutePlan, handleLimit = 48): WorldCurve[] {
  if (!finite(handleLimit) || handleLimit < 0) throw new RangeError('Handle limit must be finite and non-negative');
  const points = routePoints(plan);
  return points.slice(0, -1).map((start, i) => {
    const end = points[i + 1]!;
    const before = points[Math.max(0, i - 1)]!; const after = points[Math.min(points.length - 1, i + 2)]!;
    const tangentA = unit({ x: end.x - before.x, y: end.y - before.y });
    const tangentB = unit({ x: after.x - start.x, y: after.y - start.y });
    const handle = Math.min(handleLimit, distance(start, end) / 3);
    return { start, control1: add(start, scale(tangentA, handle)), control2: add(end, scale(tangentB, -handle)), end };
  });
}

/** Per-wire Automatic keeps a clear direct link curved and renders planned detours as rails. */
export function renderAutomatic(plan: WorldRoutePlan): WorldCurve[] {
  return plan.waypoints.length ? renderRouted(plan) : renderCurved(plan);
}

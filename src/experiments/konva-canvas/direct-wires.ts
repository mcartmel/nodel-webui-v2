import { routeSocket, type Curve, type FixtureEdge, type FixtureNode, type Point } from './fixture';

export type DirectStyle = 'straight' | 'curved' | 'soft';

type Socket = ReturnType<typeof routeSocket>;
const LEAD_LENGTH = 24;
const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const line = (start: Point, end: Point): Curve => ({ start, end, control1: lerp(start, end, 1 / 3), control2: lerp(start, end, 2 / 3) });
const outward = (socket: Socket) => socket.side === 'right' ? 1 : -1;
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function endpointLeads(start: Point, end: Point, source: Socket, target: Socket): [Point, Point] {
  // Keep a third of the socket-to-socket distance for the central run when
  // opposing faces are close. Euclidean distance avoids collapsing vertical
  // leads when dx is zero, and is continuous as endpoints cross.
  const length = source.side !== target.side
    ? Math.min(LEAD_LENGTH, distance(start, end) / 3)
    : LEAD_LENGTH;
  return [
    { x: start.x + outward(source) * length, y: start.y },
    { x: end.x + outward(target) * length, y: end.y }
  ];
}

type Bend = { anchor: Point; direction: number; reach: number; chordScale: number; curve?: Curve };

function endpointBend(lead: Point, otherLead: Point, socket: Socket): Bend {
  const direction = outward(socket);
  const horizontal = (otherLead.x - lead.x) * direction;
  const span = Math.abs(horizontal);
  // A shallow backward run has room for a U; on steeper runs, turn directly
  // into the central span so the wire does not double back across its lead.
  const room = horizontal + 2 * Math.abs(otherLead.y - lead.y);
  const amount = clamp01(-room / 80);
  if (!amount) {
    // Taper to zero both at lead alignment and where the U begins. The same
    // limit applies on either face, including the reversing end of a same-side link.
    const reach = Math.min(span, room);
    return { anchor: lead, direction, reach: reach * 0.45, chordScale: span ? reach / span : 1 };
  }
  const offset = 12 * amount;
  const anchor = { x: lead.x, y: lead.y - 18 * amount };
  return {
    anchor,
    direction,
    reach: -offset,
    chordScale: 0,
    curve: {
      start: lead,
      end: anchor,
      control1: { x: lead.x + direction * offset, y: lead.y },
      control2: { x: anchor.x + direction * offset, y: anchor.y }
    }
  };
}

function selfLoop(start: Point, end: Point, node: FixtureNode, source: Socket, target: Socket): Curve[] {
  const [a, b] = endpointLeads(start, end, source, target);
  if (source.side !== target.side) {
    const top = node.y - 18;
    const acrossA = { ...a, y: top }, acrossB = { ...b, y: top };
    const across = Math.sign(b.x - a.x);
    const leave: Curve = { start: a, end: acrossA,
      control1: { x: a.x + outward(source) * 10, y: a.y },
      control2: { x: acrossA.x - across * 10, y: top } };
    const arrive: Curve = { start: acrossB, end: b,
      control1: { x: acrossB.x + across * 10, y: top },
      control2: { x: b.x + outward(target) * 10, y: b.y } };
    return [line(start, a), leave, line(acrossA, acrossB), arrive, line(b, end)];
  }
  const direction = outward(source), height = Math.max(38, Math.abs(end.y - start.y) * 0.65);
  const x = direction > 0 ? Math.max(start.x, end.x) + 64 : Math.min(start.x, end.x) - 64;
  const loop = { start: a, end: b, control1: { x, y: start.y - height }, control2: { x, y: end.y + height } };
  return [line(start, a), loop, line(b, end)];
}

function centralCurves(a: Bend, b: Bend, style: DirectStyle): Curve[] {
  const start = a.anchor, end = b.anchor;
  const span = distance(start, end);
  const handle = style === 'soft' ? Math.min(48, span * 0.28) : Math.min(128, span * 0.42);
  const control = (bend: Bend, other: Point): Point => style === 'straight' && !bend.curve
    ? lerp(bend.anchor, other, bend.chordScale / 3)
    : { x: bend.anchor.x + bend.direction * Math.min(handle, bend.reach), y: bend.anchor.y };
  const control1 = control(a, end), control2 = control(b, start);
  if (style !== 'soft') return [{ start, end, control1, control2 }];

  const scale = handle / Math.max(1, span);
  const tangent = { x: (end.x - start.x) * scale, y: (end.y - start.y) * scale };
  const middle = lerp(start, end, 0.5);
  // Two central cubics ease between endpoint tangents. Their shared tangent
  // is identical at the join, preserving a smooth soft transition.
  return [
    { start, end: middle, control1, control2: { x: middle.x - tangent.x, y: middle.y - tangent.y } },
    { start: middle, end, control1: { x: middle.x + tangent.x, y: middle.y + tangent.y }, control2 }
  ];
}

/** Endpoint-only direct geometry; it deliberately does not inspect other cards or route state. */
export function directCurves(edge: FixtureEdge, nodes: ReadonlyMap<string, FixtureNode>, style: DirectStyle): Curve[] {
  const sourceNode = nodes.get(edge.from.nodeId), targetNode = nodes.get(edge.to.nodeId);
  if (!sourceNode || !targetNode) throw new Error(`Unknown endpoint for edge ${edge.id}`);
  const source = routeSocket(sourceNode, edge.from.portId), target = routeSocket(targetNode, edge.to.portId);
  const { point: start } = source, { point: end } = target;
  if (sourceNode.id === targetNode.id) return selfLoop(start, end, sourceNode, source, target);
  const [sourceLead, targetLead] = endpointLeads(start, end, source, target);
  const a = endpointBend(sourceLead, targetLead, source);
  const b = endpointBend(targetLead, sourceLead, target);
  const middle = centralCurves(a, b, style);
  const targetReturn = b.curve && {
    start: b.curve.end, end: b.curve.start,
    control1: b.curve.control2, control2: b.curve.control1
  };
  return [line(start, sourceLead), ...(a.curve ? [a.curve] : []), ...middle,
    ...(targetReturn ? [targetReturn] : []), line(targetLead, end)];
}

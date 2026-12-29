import type { CardFootprint, OverflowDirection, PortAttachment, TakeoffRole } from './card-footprint';
import type { RememberedAssignment } from './remembered-map-model';
import type { InspectionKey } from './topology-presentation';

export type PortSide = 'left' | 'right';
export type PortDirection = 'in' | 'out';

export interface FixturePort {
  id: string;
  label: string;
  direction: PortDirection;
  side: PortSide;
  /** Local-graph endpoint role; intentionally absent on synthetic fixtures. */
  localKind?: 'remote-action' | 'remote-event' | 'local-action' | 'local-event';
}

export interface FixtureNode {
  logicalKey?: string;
  lastSeenAt?: number;
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  ports: readonly FixturePort[];
  /** Screen-derived reservation fixed at first real-card placement. */
  footprint?: CardFootprint;
  status?: 'online' | 'standby';
  /** Real-data presentation; intentionally separate from synthetic health. */
  displayStatus?: string;
  /** Typed lookup into the shared presentation table; never persisted. */
  inspectionKey?: InspectionKey;
  /** Compact real-card subtitle; no clean-state counts or redundant locality text. */
  displayQualifier?: string;
  statusKind?: 'local' | 'partial' | 'referenced';
  /** Real-data host evidence only; omitted for synthetic fixtures. */
  hostKind?: 'local' | 'remote' | 'unknown';
  /** Ephemeral display-host key for the host identicon; never persisted. */
  iconHost?: string;
  /** Origin provenance; omitted for synthetic fixtures. */
  origin?: 'local' | 'referenced';
  /** Exact unambiguous hosted-name evidence from the local snapshot. */
  localPathName?: string;
  hostDescription?: string;
  /** Safe host + binding evidence for native/accessibility descriptions. */
  tooltip?: string;
}

export interface FixtureEdge {
  /** Authoritative assignment at projection time, including historical evidence. */
  rememberedAssignment?: RememberedAssignment;
  historical?: boolean;
  id: string;
  from: { nodeId: string; portId: string };
  to: { nodeId: string; portId: string };
  /** Binding identity metadata; intentionally absent on synthetic fixtures. */
  bindingKind?: 'action' | 'event';
  ownerId?: string;
  bindingAlias?: string;
}

export const NODE_WIDTH = 218;
export const CARD_HEADER_HEIGHT = 62;
export const PORT_ROW_HEIGHT = 26;
export const PORTS_TOP = 86;
export const OVERFLOW_RAIL_HEIGHT = 24;
export const OVERFLOW_SOCKET_RADIUS = 4;
export const OVERFLOW_ROLE_HIT_HEIGHT = 10;
export const OVERFLOW_SOCKET_OFFSETS = {
  above: { alias: 18, local: 6 },
  below: { alias: 6, local: 18 }
} as const;
export const ARROW_TIP_INSET = 15;

export function cardHeight(node: FixtureNode): number {
  if (node.footprint) return node.footprint.height;
  const { rowCounts } = portLayout(node.ports);
  return cardHeightForPortCounts(rowCounts.left, rowCounts.right);
}

/** Card height when only the number of rows per side is known. */
export function cardHeightForPortCounts(left: number, right: number): number {
  const rowCount = Math.max(left, right);
  return PORTS_TOP + rowCount * PORT_ROW_HEIGHT + OVERFLOW_RAIL_HEIGHT;
}

export interface Point { x: number; y: number }
export interface Curve { start: Point; control1: Point; control2: Point; end: Point }

interface PortLayoutEntry {
  port: FixturePort;
  row: number;
}

interface PortLayout {
  byId: ReadonlyMap<string, PortLayoutEntry>;
  rowCounts: Readonly<Record<PortSide, number>>;
}

// Port arrays are treated as immutable after node creation, so their row layout
// remains stable while node positions continue to be read live during drags.
const portLayouts = new WeakMap<readonly FixturePort[], PortLayout>();

function portLayout(ports: readonly FixturePort[]): PortLayout {
  const cached = portLayouts.get(ports);
  if (cached) return cached;

  const byId = new Map<string, PortLayoutEntry>();
  const rowCounts: Record<PortSide, number> = { left: 0, right: 0 };
  for (const item of ports) {
    const row = rowCounts[item.side];
    byId.set(item.id, { port: item, row });
    rowCounts[item.side] = row + 1;
  }
  const layout = { byId, rowCounts };
  portLayouts.set(ports, layout);
  return layout;
}

function portEntry(node: FixtureNode, portId: string): PortLayoutEntry | PortAttachment {
  const entry = node.footprint ? node.footprint.attachment(portId) : portLayout(node.ports).byId.get(portId);
  if (!entry) throw new Error(`Unknown port ${portId} on ${node.id}`);
  return entry;
}

const entrySide = (entry: PortLayoutEntry | PortAttachment) => 'port' in entry ? entry.port.side : entry.side;

export const portRowCenter = (row: number): number => PORTS_TOP + (row + 0.5) * PORT_ROW_HEIGHT;

export const overflowSocketOffset = (direction: OverflowDirection, role: TakeoffRole): number => OVERFLOW_SOCKET_OFFSETS[direction][role];

function portPointAt(node: FixtureNode, entry: PortLayoutEntry | PortAttachment, position: Point): Point {
  return {
    x: position.x + (entrySide(entry) === 'left' ? 0 : node.width),
    y: position.y + ('role' in entry
      ? node.footprint!.railTop(entry.direction) + node.footprint!.overflowSocketOffset(entry.side, entry.direction, entry.role)
      : !('port' in entry) && entry.compact ? node.footprint!.compactRowCenter() : portRowCenter(entry.row))
  };
}

export function portPoint(node: FixtureNode, portId: string, position: Point = node): Point {
  return portPointAt(node, portEntry(node, portId), position);
}

export function routeSocket(node: FixtureNode, portId: string): { point: Point; side: PortSide } {
  const entry = portEntry(node, portId);
  return { point: portPointAt(node, entry, node), side: entrySide(entry) };
}

export function hasRouteSocket(node: FixtureNode | undefined, portId: string): boolean {
  return !!(node?.footprint ? node.footprint.attachment(portId) : node && portLayout(node.ports).byId.has(portId));
}

export function curvePoint(curve: Curve, t: number): Point {
  const inverse = 1 - t;
  const a = inverse ** 3;
  const b = 3 * inverse ** 2 * t;
  const c = 3 * inverse * t ** 2;
  const d = t ** 3;
  return {
    x: a * curve.start.x + b * curve.control1.x + c * curve.control2.x + d * curve.end.x,
    y: a * curve.start.y + b * curve.control1.y + c * curve.control2.y + d * curve.end.y
  };
}

export function curveArrow(curve: Curve, socket = curve.end, inset = ARROW_TIP_INSET): { t: number; tip: Point; left: Point; right: Point } | undefined {
  const distanceToSocket = (t: number) => {
    const point = curvePoint(curve, t);
    return Math.hypot(point.x - socket.x, point.y - socket.y);
  };
  // Find the inset on the final approach, not on an extension of the socket tangent.
  // Search backwards first so a bend further up the wire doesn't pick the bracket.
  let near = 1;
  let far = 31 / 32;
  while (far > 0 && distanceToSocket(far) < inset) {
    near = far;
    far -= 1 / 32;
  }
  if (far === 0 && distanceToSocket(far) < inset) return;
  for (let i = 0; i < 12; i += 1) {
    const middle = (near + far) / 2;
    if (distanceToSocket(middle) < inset) near = middle;
    else far = middle;
  }
  const t = (near + far) / 2;
  const tip = curvePoint(curve, t);
  const u = 1 - t;
  const derivative = (start: number, c1: number, c2: number, end: number) =>
    3 * (u * u * (c1 - start) + 2 * u * t * (c2 - c1) + t * t * (end - c2));
  const angle = Math.atan2(
    derivative(curve.start.y, curve.control1.y, curve.control2.y, curve.end.y),
    derivative(curve.start.x, curve.control1.x, curve.control2.x, curve.end.x)
  );
  const baseCorner = (offset: number) => ({ x: tip.x - 7 * Math.cos(angle + offset), y: tip.y - 7 * Math.sin(angle + offset) });
  return { t, tip, left: baseCorner(-Math.PI / 6), right: baseCorner(Math.PI / 6) };
}

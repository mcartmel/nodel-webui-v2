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

const port = (id: string, label: string, direction: PortDirection, side: PortSide): FixturePort => ({ id, label, direction, side });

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

export const fixtureNodes: readonly FixtureNode[] = [
  { id: 'schedule', name: 'Schedule', x: 42, y: 120, width: NODE_WIDTH, status: 'online', ports: [port('scene', 'Scene call', 'out', 'right'), port('clock', 'Clock sync', 'out', 'right'), port('mode', 'Room mode', 'out', 'right')] },
  { id: 'touch-panel', name: 'Touch Panel', x: 640, y: 410, width: NODE_WIDTH, status: 'online', ports: [port('room', 'Room control', 'out', 'left'), port('status', 'Panel status', 'out', 'right')] },
  { id: 'media-player', name: 'Media Player', x: 340, y: 620, width: NODE_WIDTH, status: 'standby', ports: [port('audio', 'Audio feed', 'out', 'right'), port('playback', 'Playback', 'out', 'right')] },
  { id: 'room-controller', name: 'Room Controller', x: 340, y: 220, width: NODE_WIDTH, status: 'online', ports: [port('scene-in', 'Scene call', 'in', 'left'), port('clock-in', 'Clock sync', 'in', 'left'), port('mode-in', 'Room mode', 'in', 'left'), port('projector-a', 'Projector A', 'out', 'right'), port('projector-b', 'Projector B', 'out', 'right'), port('room-in', 'Room control', 'in', 'right'), port('lights', 'Lighting', 'out', 'right'), port('volume-out', 'Volume control', 'out', 'right')] },
  { id: 'audio-dsp', name: 'Audio DSP', x: 640, y: 700, width: NODE_WIDTH, status: 'online', ports: [port('volume', 'Volume control', 'in', 'left'), port('audio-in', 'Audio feed', 'in', 'left'), port('playback-in', 'Playback', 'in', 'left')] },
  { id: 'projector-a', name: 'Projector A', x: 640, y: 100, width: NODE_WIDTH, status: 'online', ports: [port('control', 'Control', 'in', 'left'), port('power', 'Power state', 'out', 'right')] },
  { id: 'projector-b', name: 'Projector B', x: 640, y: 250, width: NODE_WIDTH, status: 'online', ports: [port('control', 'Control', 'in', 'left'), port('power', 'Power state', 'out', 'right')] },
  { id: 'lighting', name: 'Lighting', x: 640, y: 560, width: NODE_WIDTH, status: 'online', ports: [port('control', 'Lighting control', 'in', 'left'), port('scene', 'Scene state', 'out', 'right')] },
  { id: 'room-status', name: 'Room Status', x: 950, y: 400, width: NODE_WIDTH, status: 'online', ports: [port('projector-a', 'Projector A', 'in', 'left'), port('projector-b', 'Projector B', 'in', 'left'), port('panel', 'Panel status', 'in', 'left'), port('lighting', 'Lighting', 'in', 'left')] }
];

export const fixtureEdges: readonly FixtureEdge[] = [
  { id: 'schedule-scene', from: { nodeId: 'schedule', portId: 'scene' }, to: { nodeId: 'room-controller', portId: 'scene-in' } },
  { id: 'schedule-clock', from: { nodeId: 'schedule', portId: 'clock' }, to: { nodeId: 'room-controller', portId: 'clock-in' } },
  { id: 'schedule-mode', from: { nodeId: 'schedule', portId: 'mode' }, to: { nodeId: 'room-controller', portId: 'mode-in' } },
  { id: 'panel-control', from: { nodeId: 'touch-panel', portId: 'room' }, to: { nodeId: 'room-controller', portId: 'room-in' } },
  { id: 'controller-projector-a', from: { nodeId: 'room-controller', portId: 'projector-a' }, to: { nodeId: 'projector-a', portId: 'control' } },
  { id: 'controller-projector-b', from: { nodeId: 'room-controller', portId: 'projector-b' }, to: { nodeId: 'projector-b', portId: 'control' } },
  { id: 'controller-volume', from: { nodeId: 'room-controller', portId: 'volume-out' }, to: { nodeId: 'audio-dsp', portId: 'volume' } },
  { id: 'controller-lighting', from: { nodeId: 'room-controller', portId: 'lights' }, to: { nodeId: 'lighting', portId: 'control' } },
  { id: 'projector-a-status', from: { nodeId: 'projector-a', portId: 'power' }, to: { nodeId: 'room-status', portId: 'projector-a' } },
  { id: 'projector-b-status', from: { nodeId: 'projector-b', portId: 'power' }, to: { nodeId: 'room-status', portId: 'projector-b' } },
  { id: 'lighting-status', from: { nodeId: 'lighting', portId: 'scene' }, to: { nodeId: 'room-status', portId: 'lighting' } },
  { id: 'media-audio', from: { nodeId: 'media-player', portId: 'audio' }, to: { nodeId: 'audio-dsp', portId: 'audio-in' } },
  { id: 'media-playback', from: { nodeId: 'media-player', portId: 'playback' }, to: { nodeId: 'audio-dsp', portId: 'playback-in' } },
  { id: 'panel-status', from: { nodeId: 'touch-panel', portId: 'status' }, to: { nodeId: 'room-status', portId: 'panel' } }
];

export const FIXTURE_NODE_COUNTS = [9, 50, 150, 450] as const;
export type FixtureNodeCount = typeof FIXTURE_NODE_COUNTS[number];

/** Repeats the authored nine-card motif on a deterministic grid; partial motifs retain only fully-connected edges. */
export function createFixture(nodeCount: FixtureNodeCount): { nodes: FixtureNode[]; edges: FixtureEdge[] } {
  const motifCount = Math.ceil(nodeCount / fixtureNodes.length);
  const columns = Math.ceil(Math.sqrt(motifCount));
  const tileWidth = 1320;
  const tileHeight = 1100;
  const nodes: FixtureNode[] = [];
  const edges: FixtureEdge[] = [];

  for (let tile = 0; tile < motifCount; tile += 1) {
    const prefix = tile === 0 ? '' : `tile-${String(tile + 1).padStart(2, '0')}-`;
    const dx = (tile % columns) * tileWidth;
    const dy = Math.floor(tile / columns) * tileHeight;
    const included = Math.min(fixtureNodes.length, nodeCount - nodes.length);
    const nodeIds = new Set(fixtureNodes.slice(0, included).map((node) => node.id));

    for (const node of fixtureNodes.slice(0, included)) {
      nodes.push({ ...node, id: `${prefix}${node.id}`, x: node.x + dx, y: node.y + dy, ports: [...node.ports] });
    }
    for (const edge of fixtureEdges) {
      if (!nodeIds.has(edge.from.nodeId) || !nodeIds.has(edge.to.nodeId)) continue;
      edges.push({
        ...edge,
        id: `${prefix}${edge.id}`,
        from: { ...edge.from, nodeId: `${prefix}${edge.from.nodeId}` },
        to: { ...edge.to, nodeId: `${prefix}${edge.to.nodeId}` }
      });
    }
  }
  return { nodes, edges };
}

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

export function validateFixture(): string[] {
  const issues: string[] = [];
  const nodes = new Map(fixtureNodes.map((node) => [node.id, node]));
  if (nodes.size !== 9) issues.push(`Expected nine unique nodes, got ${nodes.size}`);
  if (fixtureEdges.length !== 14 || new Set(fixtureEdges.map((edge) => edge.id)).size !== fixtureEdges.length) issues.push('Expected fourteen uniquely identified edges');
  for (const node of fixtureNodes) {
    if (new Set(node.ports.map((item) => item.id)).size !== node.ports.length) issues.push(`Duplicate port on ${node.id}`);
    for (const item of node.ports) if (!item.id || !item.label.trim()) issues.push(`Invalid port on ${node.id}`);
  }
  for (const edge of fixtureEdges) {
    const source = nodes.get(edge.from.nodeId);
    const target = nodes.get(edge.to.nodeId);
    if (!source || !target) { issues.push(`Unknown node on ${edge.id}`); continue; }
    const sourcePort = source.ports.find((item) => item.id === edge.from.portId);
    const targetPort = target.ports.find((item) => item.id === edge.to.portId);
    if (!sourcePort || sourcePort.direction !== 'out') issues.push(`Invalid output on ${edge.id}`);
    if (!targetPort || targetPort.direction !== 'in') issues.push(`Invalid input on ${edge.id}`);
  }
  return issues;
}

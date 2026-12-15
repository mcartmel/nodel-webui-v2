import { hasRouteSocket, routeSocket, wireAttachmentKey, type FixtureEdge, type FixtureNode, type Point } from './fixture';

const pitch = 12;
const lead = 24;
const maxBranches = 16;
export const MIXED_SOCKET_LEAD = 16;
const forkLength = 36;
type End = 'from' | 'to';
const ends = ['from', 'to'] as const;
type Socket = ReturnType<typeof routeSocket>;
type Branch = { id: string; end: End; key: string; socketKey: string; socket: Socket; peer: Socket; self: boolean };
export type OrderedBend = { key: string; end: End; x: number; share: number; size: number; fork?: { point: Point; stemKey: string } };
type Fan = { members: Map<string, Branch>; bends: Map<string, OrderedBend> };

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Attachment order is computed from current world geometry only at settlement.
 * Membership is independent of both the legacy node-pair order and route ownership. */
export class OrderedFans {
  private readonly byKey = new Map<string, Fan>();
  private readonly byWire = new Map<string, Branch[]>();
  private readonly changed = new Set<string>();

  get pending(): boolean { return this.changed.size > 0; }

  clear(): void { this.byKey.clear(); this.byWire.clear(); this.changed.clear(); }

  remove(id: string): void {
    for (const branch of this.byWire.get(id) ?? []) {
      this.byKey.get(branch.socketKey)!.members.delete(id);
      this.changed.add(branch.socketKey);
    }
    this.byWire.delete(id);
  }

  update(edges: Iterable<FixtureEdge>, nodes: ReadonlyMap<string, FixtureNode>): Set<string> {
    for (const edge of edges) {
      const from = nodes.get(edge.from.nodeId), to = nodes.get(edge.to.nodeId);
      if (!from || !to || !hasRouteSocket(from, edge.from.portId) || !hasRouteSocket(to, edge.to.portId)) {
        this.remove(edge.id);
        continue;
      }
      const a = routeSocket(from, edge.from.portId), b = routeSocket(to, edge.to.portId);
      const next = ends.map((end, i): Branch => {
        const socket = i ? b : a, peer = i ? a : b;
        const node = i ? to : from;
        const socketKey = JSON.stringify([node.id, socket.side, socket.point.x, socket.point.y]);
        return { id: edge.id, end, socketKey, key: wireAttachmentKey(edge, node, end, socket), socket, peer, self: from === to };
      });
      const old = this.byWire.get(edge.id);
      if (old && next.every((branch, i) => branch.key === old[i]!.key && branch.peer.side === old[i]!.peer.side &&
          samePoint(branch.peer.point, old[i]!.peer.point))) continue;
      this.remove(edge.id);
      this.byWire.set(edge.id, next);
      for (const branch of next) {
        const fan = this.byKey.get(branch.socketKey) ?? { members: new Map(), bends: new Map() };
        this.byKey.set(branch.socketKey, fan);
        fan.members.set(edge.id, branch);
        this.changed.add(branch.socketKey);
      }
    }
    const dirty = new Set<string>();
    for (const key of this.changed) {
      const fan = this.byKey.get(key)!;
      const next = fanBends(fan.members);
      for (const [id, bend] of fan.bends) if (!equalBend(bend, next.get(id))) dirty.add(id);
      for (const [id, bend] of next) if (!equalBend(bend, fan.bends.get(id))) dirty.add(id);
      fan.bends = next;
      if (!fan.members.size) this.byKey.delete(key);
    }
    this.changed.clear();
    return dirty;
  }

  bend(id: string): OrderedBend | undefined {
    const branches = this.byWire.get(id);
    if (!branches) return;
    const from = this.byKey.get(branches[0]!.socketKey)?.bends.get(id);
    const to = this.byKey.get(branches[1]!.socketKey)?.bends.get(id);
    if (!!from?.fork !== !!to?.fork) return from?.fork ? from : to;
    return from && to ? from.size >= to.size ? from : to : from ?? to;
  }

  // A blocker change can change the selected alternative without changing
  // either socket. Include only bounded, actually optimised sibling groups.
  collectSiblings(id: string, into: Set<string>): void {
    for (const branch of this.byWire.get(id) ?? []) {
      const fan = this.byKey.get(branch.socketKey)!;
      if (fan.bends.has(id)) for (const sibling of fan.bends.keys()) into.add(sibling);
    }
  }
}

const equalBend = (a: OrderedBend, b: OrderedBend | undefined) =>
  b && a.key === b.key && a.x === b.x && a.share === b.share && a.size === b.size &&
    a.fork?.point.x === b.fork?.point.x && a.fork?.point.y === b.fork?.point.y;

function fanBends(members: ReadonlyMap<string, Branch>): Map<string, OrderedBend> {
  const bends = new Map<string, OrderedBend>();
  if (members.size < 2 || members.size > maxBranches) return bends;
  const first = members.values().next().value!;
  const { socket } = first;
  const sign = socket.side === 'right' ? 1 : -1;
  const mixed = [...members.values()].some(branch => branch.key !== first.key);
  let gap = Infinity;
  const above: Branch[] = [], below: Branch[] = [], aligned: Branch[] = [];
  for (const branch of members.values()) {
    if (branch.self || branch.peer.side === socket.side || branch.end !== first.end) return bends;
    gap = Math.min(gap, (branch.peer.point.x - socket.point.x) * sign);
    (branch.peer.point.y < socket.point.y ? above : branch.peer.point.y > socket.point.y ? below : aligned).push(branch);
  }
  if (mixed) {
    // Incompatible ink gets independent rails. Only the physical socket stem
    // is shared; do not use the longer homogeneous takeoff reservation.
    const fork = MIXED_SOCKET_LEAD + forkLength;
    const rows = [...members.values()].sort((a, b) => a.peer.point.y - b.peer.point.y || a.peer.point.x - b.peer.point.x || compareId(a.id, b.id));
    const upper: { branch: Branch; y: number }[] = [], lower: typeof upper = [];
    for (const [i, branch] of rows.entries()) {
      const y = socket.point.y + (i - (rows.length - 1) / 2) * pitch;
      (branch.peer.point.y < y ? upper : lower).push({ branch, y });
    }
    if (gap < fork + pitch * Math.max(upper.length, lower.length) + lead + pitch ||
        rows.some((branch, i) => i > 0 && branch.peer.point.y === rows[i - 1]!.peer.point.y)) return bends;
    for (const band of [upper, lower.reverse()]) for (const [rank, { branch, y }] of band.entries()) {
      bends.set(branch.id, { key: branch.key, end: branch.end, x: socket.point.x + sign * (fork + (rank + 1) * pitch),
        share: MIXED_SOCKET_LEAD, size: rows.length, fork: { point: { x: socket.point.x + sign * fork, y }, stemKey: branch.socketKey } });
    }
    return bends;
  }
  // Multiple peers on exactly the same row may occlude one another. The
  // general router can detour and does not need to certify an ordered fan.
  if (aligned.length > 1 || !above.length && !below.length) return bends;
  const share = lead + (Math.max(above.length, below.length) - 1) * pitch;
  if (gap < share + lead + pitch) return bends;
  for (const band of [above, below, aligned]) {
    band.sort((a, b) => Math.abs(b.peer.point.y - socket.point.y) - Math.abs(a.peer.point.y - socket.point.y) ||
      a.peer.point.x - b.peer.point.x || compareId(a.id, b.id));
    band.forEach(({ id, end, key }, rank) => bends.set(id, {
      key, end, x: socket.point.x + sign * (lead + rank * pitch), share, size: members.size,
    }));
  }
  return bends;
}

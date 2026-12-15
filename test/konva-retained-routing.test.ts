import { describe, expect, it, vi } from 'vitest';
import { cardHeight, curvePoint, edgeCurves, type Curve, type FixtureEdge, type FixtureNode } from '../src/experiments/konva-canvas/fixture';
import { RetainedRouting, temporaryWire } from '../src/experiments/konva-canvas/retained-routing';
import { WorldLaneReservations } from '../src/experiments/konva-canvas/lane-reservations';
import { WholeMapWirePolicy } from '../src/experiments/konva-canvas/whole-map-wire-policy';
import { LocalWirePairs } from '../src/experiments/konva-canvas/local-projection';
import { CardFootprint } from '../src/experiments/konva-canvas/card-footprint';

const card = (id: string, x: number, y: number): FixtureNode => ({ id, name: id, x, y, width: 120, ports: [
  { id: 'out', label: 'Out', side: 'right', direction: 'out' }, { id: 'in', label: 'In', side: 'left', direction: 'in' }
] });
const wire = (id: string, from: string, to: string): FixtureEdge => ({ id, from: { nodeId: from, portId: 'out' }, to: { nodeId: to, portId: 'in' }, selfLoop: from === to });
const samples = (curves: Curve[]) => curves.flatMap(curve => Array.from({ length: 65 }, (_, i) => curvePoint(curve, i / 64)));
function runsAt(curves: Curve[], axis: 'x' | 'y', at: number): number[] {
  const points = samples(curves), across = axis === 'x' ? 'y' : 'x';
  return points.slice(1).flatMap((b, i) => {
    const a = points[i]!;
    return (a[axis] <= at && at < b[axis]) || (b[axis] <= at && at < a[axis])
      ? [a[across] + (b[across] - a[across]) * (at - a[axis]) / (b[axis] - a[axis])] : [];
  });
}
function scene(...cards: FixtureNode[]) {
  const routing = new RetainedRouting(), nodes = new Map(cards.map(node => [node.id, node]));
  const add = (node: FixtureNode): Set<string> => { nodes.set(node.id, node); const dirty = new Set<string>(); routing.updateCard(node, dirty); return dirty; };
  for (const node of cards) add(node);
  return { routing, nodes, add };
}

describe('retained canvas routes', () => {
  it.each(['from', 'to'] as const)('orders eight world-space branches sharing the %s attachment in all styles', end => {
    const hub = card('hub', end === 'from' ? 0 : 500, 600);
    const peers = [1000, 400, 0, 1400, 200, 1600, 1200, 800].map((y, i) => card(`p${i}`, end === 'from' ? 500 : 0, y));
    const branches = peers.map(peer => end === 'from' ? wire(peer.id, hub.id, peer.id) : wire(peer.id, peer.id, hub.id));
    const nodes = new Map([hub, ...peers].map(node => [node.id, node]));
    const routing = new RetainedRouting(true), { fans } = new LocalWirePairs();
    for (const node of nodes.values()) routing.updateCard(node, new Set());
    expect(fans.update(branches, nodes)).toEqual(new Set(branches.map(edge => edge.id)));
    const routed = [...branches].reverse().map(edge => routing.settle(edge, nodes, false, fans.bend(edge.id)));
    expect(routed.map(result => result.failure)).toEqual(Array(8).fill(undefined));
    for (const [index, result] of routed.entries()) {
      const edge = branches[7 - index]!;
      expect(result.plan.reservation?.fanId).toBe(fans.bend(edge.id)?.key);
      expect(new Set(result.plan.waypoints.map(point => point.x))).toEqual(new Set([fans.bend(edge.id)?.x]));
      expect(result.plan.reservation?.tracks.some(track => track.sharedTakeoff === fans.bend(edge.id)?.key)).toBe(true);
    }
    for (const style of ['routed', 'curved', 'automatic'] as const) {
      const byPeerY = routed.map((result, i) => ({ result, y: peers[7 - i]!.y })).sort((a, b) => a.y - b.y);
      for (const x of Array.from({ length: 75 }, (_, i) => 121 + i * 5)) {
        const ys = byPeerY.map(({ result }) => runsAt(result.styles[style].curves, 'x', x)[0]!);
        expect(ys.every((y, i) => Number.isFinite(y) && (!i || ys[i - 1]! <= y + 1e-6))).toBe(true);
      }
    }
  });

  it.each(['from', 'to'] as const)('separates two current and two historical paths outside the shared %s socket', end => {
    const hub = card('hub', end === 'from' ? 0 : 500, 850);
    // Interleave evidence by destination height, all on the same approach side.
    const peers = [0, 200, 400, 600].map((y, i) => card(`peer${i}`, end === 'from' ? 500 : 0, y));
    const edges = peers.map((peer, i) => ({ ...(end === 'from' ? wire(peer.id, hub.id, peer.id) : wire(peer.id, peer.id, hub.id)),
      bindingKind: 'action' as const, historical: i % 2 === 1 }));
    const nodes = new Map([hub, ...peers].map(node => [node.id, node]));
    const { fans } = new LocalWirePairs();
    fans.update(edges, nodes);
    for (const order of [[0, 2, 1, 3], [3, 1, 2, 0]]) {
      const routing = new RetainedRouting(true);
      for (const node of nodes.values()) routing.updateCard(node, new Set());
      for (const i of order) {
        const edge = edges[i]!;
        expect(routing.settle(edge, nodes, false, fans.bend(edge.id)).failure).toBeUndefined();
      }
      for (const style of ['routed', 'curved', 'automatic'] as const) {
        const wires = edges.map(edge => routing.get(edge.id)!.styles[style]);
        const socketX = end === 'from' ? 120 : 500, sign = end === 'from' ? 1 : -1;
        for (let dx = 18.25; dx < 380; dx += 2) {
          const ys = wires.map(wire => runsAt(wire.curves, 'x', socketX + sign * dx)[0]!);
          for (const [i, y] of ys.entries()) {
            expect(Number.isFinite(y)).toBe(true);
            // After the short stem no centreline is coincident or inverted.
            // Once splayed onto rails, the curves also leave clear ink between branches.
            if (i) expect(y - ys[i - 1]!).toBeGreaterThan(dx > 56 ? 2 : 0.001);
          }
        }
        if (end === 'to') {
          const tips = wires.map(wire => wire.arrow!.tip.y);
          for (const [i, y] of tips.entries()) if (i) expect(y - tips[i - 1]!).toBeGreaterThanOrEqual(11);
        }
      }
    }
  });

  it('refreshes bounded old/new memberships across paging, evidence, retarget and ID reuse', () => {
    const node = card('hub', 0, 500);
    const ports = ['out', 'out2', 'out3'].map(id => ({ id, label: id, direction: 'out' as const, side: 'right' as const }));
    node.ports = ports;
    node.footprint = new CardFootprint({ left: 0, right: 1 });
    node.footprint.append(ports);
    const nodes = new Map([node, card('a', 500, 0), card('b', 500, 200), card('c', 500, 950), card('other', 500, 1200)].map(card => [card.id, card]));
    const a = { ...wire('a', 'hub', 'a'), bindingKind: 'event' as const, ownerId: 'a', from: { nodeId: 'hub', portId: 'out2' } };
    const b = { ...wire('b', 'hub', 'b'), bindingKind: 'event' as const, ownerId: 'b', from: { nodeId: 'hub', portId: 'out3' } };
    const independent = wire('other', 'hub', 'other');
    const pairs = new LocalWirePairs();
    for (const edge of [a, b, independent]) pairs.add(edge);
    const { fans } = pairs;
    expect(fans.update([a, b, independent], nodes)).toEqual(new Set(['a', 'b']));
    expect(fans.bend('a')?.key).toBe(fans.bend('b')?.key);
    expect(fans.bend('other')).toBeUndefined();
    expect(fans.update([a], nodes).size).toBe(0);
    const siblings = new Set<string>();
    fans.collectSiblings('b', siblings);
    expect(siblings).toEqual(new Set(['a', 'b']));
    node.footprint.move('right', 1);
    expect(fans.update([a, b, independent], nodes)).toEqual(new Set(['a', 'b']));
    expect(fans.bend('a')).toBeUndefined();
    node.footprint.move('right', 0);
    expect(fans.update([a, b, independent], nodes)).toEqual(new Set(['a', 'b']));
    expect(fans.update([{ ...a, historical: true }], nodes)).toEqual(new Set(['a', 'b']));
    expect(fans.bend('a')?.fork).toBeDefined();
    expect(fans.bend('a')?.key).not.toBe(fans.bend('b')?.key);
    expect(fans.update([a], nodes)).toEqual(new Set(['a', 'b']));
    pairs.remove(a);
    const retargeted = { ...a, to: { nodeId: 'c', portId: 'in' }, ownerId: 'c' };
    pairs.add(retargeted);
    expect(fans.update([retargeted], nodes)).toEqual(new Set(['a', 'b']));
    expect(fans.bend('a')!.x).toBe(fans.bend('b')!.x); // Opposite sides of the hub's row.
    pairs.remove(b);
    expect(fans.update([], nodes)).toEqual(new Set(['a', 'b']));
    expect(fans.bend('a')).toBeUndefined();
  });

  it('leaves a narrow fan to bounded general routing and does not move its cards', () => {
    const hub = card('hub', 0, 250), a = card('a', 160, 0), b = card('b', 160, 500);
    const nodes = new Map([hub, a, b].map(node => [node.id, node]));
    const branches = [wire('a', 'hub', 'a'), wire('b', 'hub', 'b')];
    const routing = new RetainedRouting(true), { fans } = new LocalWirePairs();
    for (const node of nodes.values()) routing.updateCard(node, new Set());
    expect(fans.update(branches, nodes).size).toBe(0);
    expect(branches.every(edge => !fans.bend(edge.id) && routing.settle(edge, nodes).styles.routed.curves.length > 0)).toBe(true);
    expect([...nodes.values()].map(({ x, y }) => [x, y])).toEqual([[0, 250], [160, 0], [160, 500]]);
  });

  it('keeps dense overflow fan-in on short monotone lanes with separate branch access', () => {
    const target = card('target', 807, 509);
    const sources = [0, 170, 340, 510, 680, 850, 1020, 1190].map((y, i) => card(`source${i}`, 539, y));
    const nodes = new Map([target, ...sources].map(node => [node.id, node]));
    const branches = sources.map((source, i) => wire(`fan-${i}`, source.id, target.id));
    const routing = new RetainedRouting(true), { fans } = new LocalWirePairs();
    for (const node of nodes.values()) routing.updateCard(node, new Set());
    expect(fans.update(branches, nodes)).toEqual(new Set(branches.map(edge => edge.id)));
    const results = [...branches].reverse().map(edge => routing.settle(edge, nodes, false, fans.bend(edge.id)));
    expect(results.map(result => result.failure)).toEqual(Array(8).fill(undefined));
    const bends = branches.map(edge => fans.bend(edge.id)!);
    expect(new Set(bends.map(bend => bend.x)).size).toBeGreaterThan(1);
    for (const [i, result] of results.entries()) {
      const edge = branches[7 - i]!;
      const bend = fans.bend(edge.id)!;
      const points = [result.plan.sourceLead, ...result.plan.waypoints, result.plan.targetLead];
      expect(points.every((point, j) => !j || points[j - 1]!.x <= point.x), JSON.stringify({ edge: edge.id, points, failure: result.failure })).toBe(true);
      expect(result.plan.reservation?.tracks.some(track => track.sharedTakeoff === bend.key)).toBe(true);
      const length = points.slice(1).reduce((total, point, j) => total + Math.abs(point.x - points[j]!.x) + Math.abs(point.y - points[j]!.y), 0);
      const direct = Math.abs(points.at(-1)!.x - points[0]!.x) + Math.abs(points.at(-1)!.y - points[0]!.y);
      expect(length).toBeLessThanOrEqual(direct + 24);
    }
  });

  it('accepts a short monotone lane before searching wider channels', () => {
    const { routing, nodes } = scene(card('a', 0, 0), card('b', 1000, 100));
    const original = WorldLaneReservations.prototype.score;
    let calls = 0;
    const score = vi.spyOn(WorldLaneReservations.prototype, 'score').mockImplementation(function (this: WorldLaneReservations, ...args) {
      const result = original.apply(this, args);
      if (args[0].edgeId === 'route' && calls++ < 5 && result) return { ...result, parallel: 1 };
      return result;
    });
    try {
      const result = routing.settle(wire('route', 'a', 'b'), nodes);
      expect(result.failure).toBeUndefined();
      expect(calls).toBe(6);
      expect(result.plan.waypoints).toHaveLength(2);
      expect(result.plan.waypoints[0]!.x).toBe(result.plan.waypoints[1]!.x);
    } finally { score.mockRestore(); }
  });

  it('reserves the 18th candidate after the doglegs and four row channels conflict', () => {
    const { routing, nodes } = scene(card('a', 0, 0), card('b', 1000, 200));
    // Occupy each 12-unit dogleg at midspan, plus the source leg shared
    // by the first four channels. These are real allocator conflicts.
    const lanes = routing['lanes'];
    for (const x of [144, ...Array.from({ length: 13 }, (_, i) => 488 + i * 12)]) {
      const edgeId = `occupied-${x}`;
      lanes.replace({ edgeId, tracks: [{ from: { x, y: 88 }, to: { x, y: 110 }, clearance: 12 }] }, edgeId);
    }
    const score = vi.spyOn(lanes, 'score');
    try {
      const result = routing.settle(wire('route', 'a', 'b'), nodes);
      expect(score.mock.results.slice(0, 17)).toMatchObject(Array.from({ length: 17 }, () => ({ value: { parallel: 1 } })));
      expect(score.mock.results[17]?.value?.parallel).toBe(0);
      expect(result.failure).toBeUndefined();
      expect(result.plan.reservation).toEqual(score.mock.calls[17]?.[0]);
    } finally { score.mockRestore(); }
  });

  it('reuses clear row channels across a dense cold-sized grid when tracks overflow', () => {
    // Cold discovery: 218×162 cards, 12 units between inflated rows.
    const cards = Array.from({ length: 450 }, (_, i) => ({ ...card(`n${i}`, i % 22 * 398, Math.floor(i / 22) * 190),
      width: 218, ports: [...card('', 0, 0).ports, { id: 'out2', label: 'Out2', side: 'right' as const, direction: 'out' as const }] }));
    expect(cardHeight(cards[0]!)).toBe(162);
    const { routing, nodes } = scene(...cards);
    const overflow = Array.from({ length: 8 }, (_, i) => routing.settle(wire(`cross-${i}`, 'n220', 'n241'), nodes));
    expect(overflow.some(row => row.failure === 'lane-congested')).toBe(true);
    for (const row of overflow) {
      expect(row.failure).not.toBe('search-budget');
      for (const style of [row.styles.routed, row.styles.curved]) {
        for (const curve of style.curves) {
          const points = [curve.start, curve.control1, curve.control2, curve.end];
          const xs = points.map(p => p.x), ys = points.map(p => p.y);
          expect(cards.some(c => c.id !== 'n220' && c.id !== 'n241' && Math.max(...xs) >= c.x - 8 && Math.min(...xs) <= c.x + c.width + 8 &&
            Math.max(...ys) >= c.y - 8 && Math.min(...ys) <= c.y + cardHeight(c) + 8)).toBe(false);
        }
      }
    }
  });

  it('keeps whole-map choice stable across demand dips and permits one idle upward promotion', () => {
    const policy = new WholeMapWirePolicy();
    const sparse = { connectedCards: 4, wires: 3, peakTracks: 1 };
    const busy = { connectedCards: 4, wires: 3, peakTracks: 4 };
    expect(policy.evaluate(sparse)).toBe('curved');
    expect(policy.promoteWhenBusy(busy)).toBe('routed');
    for (const demand of [sparse, busy, sparse, busy]) expect(policy.promoteWhenBusy(demand)).toBeUndefined();
    expect(policy.evaluate(sparse)).toBe('curved');
    expect(policy.evaluate({ connectedCards: 32, wires: 64, peakTracks: 3 })).toBe('curved');
    expect(policy.evaluate({ connectedCards: 33, wires: 64, peakTracks: 3 })).toBe('routed');
    expect(policy.evaluate({ connectedCards: 32, wires: 65, peakTracks: 3 })).toBe('routed');
    expect(policy.evaluate({ connectedCards: 32, wires: 64, peakTracks: 4 })).toBe('routed');
  });

  it('uses the requested temporary geometry style before settlement and during moves', () => {
    const a = card('a', 0, 0), b = card('b', 420, 80), nodes = new Map([[a.id, a], [b.id, b]]);
    const edge = wire('ab', a.id, b.id);
    const routed = temporaryWire(edge, nodes, 'routed');
    const curved = temporaryWire(edge, nodes, 'curved');
    const automatic = temporaryWire(edge, nodes, 'automatic');
    expect(routed.length).toBeGreaterThan(1);
    expect(curved).not.toEqual(routed);
    expect(automatic).toEqual(curved);
    expect(automatic).toHaveLength(1);
    expect(automatic[0]!.control1.y).toBe(automatic[0]!.start.y);
    expect(automatic[0]!.control2.y).toBe(automatic[0]!.end.y);
    expect(routed).not.toEqual(edgeCurves(edge, nodes));
    b.x = -160;
    expect(temporaryWire(edge, nodes, 'automatic')).toEqual(temporaryWire(edge, nodes, 'routed'));
  });

  it('keeps both temporary reciprocal paths outside stacked cards through socket reversal', () => {
    const a = card('a', 0, 0), b = card('b', 0, cardHeight(a) + 2);
    const nodes = new Map([[a.id, a], [b.id, b]]);
    const inside = (point: { x: number; y: number }, node: FixtureNode) => point.x > node.x && point.x < node.x + node.width &&
      point.y > node.y && point.y < node.y + cardHeight(node);
    for (const x of [160, 120, 119, 0, -119, -120, -160]) {
      b.x = x;
      for (const edge of [wire('ab', a.id, b.id), wire('ba', b.id, a.id)]) {
        for (const style of ['routed', 'curved', 'automatic'] as const) {
          const curves = temporaryWire({ ...edge, reciprocal: true }, nodes, style);
          expect(samples(curves).some(p => inside(p, a) || inside(p, b)), `${edge.id}/${style} at ${x}`).toBe(false);
          expect(curves[0]!.control1.x).toBeGreaterThan(curves[0]!.start.x);
          expect(curves.at(-1)!.control2.x).toBeLessThan(curves.at(-1)!.end.x);
        }
      }
    }
  });

  it('invalidates an unrelated wire on obstruction, Undo, blocker removal and reinsert', () => {
    const a = card('a', 0, 0), b = card('b', 620, 0), c = card('c', 290.5, 220.5);
    const { routing, nodes, add } = scene(a, b, c);
    const edge = wire('ab', a.id, b.id);
    const clear = routing.settle(edge, nodes);
    expect(clear.failure).toBeUndefined();
    expect(clear.styles.automatic.curves).toEqual(edgeCurves(edge, nodes));
    expect(clear.styles.routed.curves).toHaveLength(1);
    const obstruction = { ...c, y: 0.5 };
    expect([...add(obstruction)]).toEqual(['ab']);
    const blocked = routing.settle(edge, nodes);
    expect(blocked.failure).toBeUndefined();
    expect(blocked.blockers.has('c')).toBe(true);
    expect(blocked.styles.automatic).toBe(blocked.styles.routed);
    expect(blocked.styles.curved).not.toEqual(blocked.styles.routed);
    for (const style of Object.values(blocked.styles)) {
      expect(style.arrow).toBeDefined();
      expect(style.curves.some(curve => [0, .25, .5, .75, 1].some(t => {
        const p = curvePoint(curve, t);
        return p.x > obstruction.x && p.x < obstruction.x + obstruction.width && p.y > obstruction.y && p.y < obstruction.y + cardHeight(obstruction);
      }))).toBe(false);
    }
    expect([...add(c)]).toEqual(['ab']);
    expect(routing.settle(edge, nodes).styles.automatic).toEqual(clear.styles.automatic);
    add(obstruction); routing.settle(edge, nodes);
    const dirty = new Set<string>();
    routing.removeCard('c', dirty); nodes.delete('c');
    expect([...dirty]).toEqual(['ab']);
    expect(routing.settle(edge, nodes).styles.automatic).toEqual(clear.styles.automatic);
    routing.removeWire('ab');
    expect([...add(obstruction)]).toEqual([]);
    expect(routing.get('ab')).toBeUndefined();
    expect(routing.peakTracks()).toBe(0);
  });

  it('reserves forward runs and splits shared sockets onto independently hittable 12-unit tracks', () => {
    const { routing, nodes } = scene(card('a', 0, 0), card('b', 620, 0));
    const a = wire('one', 'a', 'b'), b = wire('two', 'a', 'b');
    const first = routing.settle(a, nodes), second = routing.settle(b, nodes);
    expect(first.failure).toBeUndefined(); expect(second.failure).toBeUndefined();
    const refY = first.plan.source.point.y;
    expect(first.plan.reservation?.tracks[0]?.from.y).toBe(refY);
    const alternative = second.plan.reservation?.tracks.find(({ from, to }) => from.y === to.y && Math.abs(from.x - to.x) > 100);
    expect(Math.abs(alternative!.from.y - refY)).toBe(12);
    expect(routing.peakTracks()).toBe(2);
  });

  it.each([80, 81.5, 84, 95.9, 96, 120, 500, 640])('accepts four distinct shared-socket lanes in every rendered style at gap %s', gap => {
    const { routing, nodes } = scene(card('a', 0, 0), card('b', 120 + gap, 0));
    const rows = Array.from({ length: 4 }, (_, laneIndex) => routing.settle({ ...wire(`fan-${laneIndex}`, 'a', 'b'), laneIndex, laneCount: 4 }, nodes));
    expect(rows.map(row => row.failure)).toEqual(Array(4).fill(undefined));
    expect(routing.peakTracks()).toBe(4);
    for (const row of rows) {
      const run = row.plan.reservation!.tracks.find(track => !track.sharedTakeoff && track.from.y === track.to.y);
      expect(Math.abs(run!.to.x - run!.from.x)).toBeGreaterThanOrEqual(24);
    }
    for (const style of ['routed', 'curved', 'automatic'] as const) {
      const centers = rows.map(row => runsAt(row.styles[style].curves, 'x', 120 + gap / 2)[0]!).sort((a, b) => a - b);
      expect(centers.every(Number.isFinite)).toBe(true);
      for (let i = 1; i < centers.length; i++) expect(centers[i]! - centers[i - 1]!).toBeCloseTo(12);
    }
  });

  it('keeps unrelated offset wires on their 160 and 176 vertical reservations in Curved and Automatic', () => {
    const { routing, nodes } = scene(card('a', 0, 0), card('b', 200, 800), card('c', 16, 200), card('d', 216, 1000));
    const routes = [routing.settle(wire('ab', 'a', 'b'), nodes), routing.settle(wire('cd', 'c', 'd'), nodes)];
    expect(routes.map(route => route.failure)).toEqual([undefined, undefined]);
    for (const [i, route] of routes.entries()) for (const style of ['routed', 'curved', 'automatic'] as const) {
      const expected = i === 0 ? 160 : 176;
      expect(route.plan.reservation?.tracks.some(track => track.from.x === expected && track.to.x === expected)).toBe(true);
      expect(runsAt(route.styles[style].curves, 'y', 500)[0]).toBeCloseTo(expected);
    }
  });

  it('keeps a clear offset cubic after settlement and restores it after a curved-only obstruction', () => {
    const a = card('a', 0, 0), b = card('b', 420, 80);
    const { routing, nodes, add } = scene(a, b);
    const edge = wire('ab', 'a', 'b');
    const direct = temporaryWire(edge, nodes, 'automatic');
    expect(direct).toEqual(edgeCurves(edge, nodes));
    for (const settled of [routing.settle(edge, nodes), routing.settle(edge, nodes, true)]) {
      expect(settled.failure).toBeUndefined();
      expect(settled.styles.routed.curves.length).toBeGreaterThan(1);
      expect(settled.styles.curved.curves).toEqual(direct);
      expect(settled.styles.automatic.curves).toEqual(direct);
    }
    expect([...add(card('c', 130, 116))]).toEqual(['ab']);
    const blocked = routing.settle(edge, nodes);
    expect(blocked.failure).toBeUndefined();
    expect(blocked.styles.curved.curves).not.toEqual(direct);
    expect(blocked.styles.automatic.curves).not.toEqual(direct);
    expect(blocked.blockers.has('c')).toBe(true);
    expect([...add(card('c', 130, 320))]).toEqual(['ab']);
    expect(routing.settle(edge, nodes).styles.automatic.curves).toEqual(direct);
  });

  it('does not reverse at either socket lead on a zero-gap stack', () => {
    const { routing, nodes } = scene(card('a', 0, 0), card('b', 120, 240));
    const result = routing.settle(wire('ab', 'a', 'b'), nodes);
    expect(result.failure).toBeUndefined();
    for (const { curves } of Object.values(result.styles)) {
      for (let i = 1; i < curves.length; i++) {
        const prev = curves[i - 1]!, next = curves[i]!;
        expect(prev.end).toEqual(next.start);
        expect((prev.end.x - prev.control2.x) * (next.control1.x - next.start.x) +
          (prev.end.y - prev.control2.y) * (next.control1.y - next.start.y)).toBeGreaterThan(0);
      }
    }
  });

  it.each(['source', 'target'])('reserves cross-pair lanes from a shared %s before and after movement', side => {
    const source = side === 'source';
    const a = card('a', source ? 0 : 420, 0), b = card('b', source ? 420 : 0, 80), c = card('c', b.x, -100);
    const { routing, nodes, add } = scene(a, b, c);
    const pair = (id: string) => source ? wire(id, 'a', id) : wire(id, id, 'a');
    const verify = () => {
      const rows = [routing.get('b')!, routing.get('c')!];
      for (const row of rows) {
        expect(row.failure).toBeUndefined();
        expect(row.plan.reservation?.tracks.some(track => track.sharedTakeoff)).toBe(true);
      }
      for (const style of ['routed', 'curved', 'automatic'] as const) {
        // Beyond the 24-unit lead and at most six shared pitches, the
        // centerlines must stay independently hittable, not merely diverge.
        for (let offset = 97; offset < 300; offset += 8) {
          const ys = rows.map(row => runsAt(row.styles[style].curves, 'x', source ? 120 + offset : 420 - offset)[0]!);
          expect(ys[0]! - ys[1]!).toBeGreaterThanOrEqual(12);
        }
      }
    };
    routing.settle(pair('b'), nodes);
    routing.settle(pair('c'), nodes);
    verify();
    expect(routing.get('b')!.styles.curved.curves).toHaveLength(1);
    expect(routing.get('c')!.styles.curved.curves).toHaveLength(1);
    add({ ...a, y: -10 });
    routing.settle(pair('c'), nodes);
    routing.settle(pair('b'), nodes);
    verify();
    add(a);
    routing.settle(pair('b'), nodes);
    routing.settle(pair('c'), nodes);
    verify();
  });

  it('renders nested automatic loops on the same noncrossing runs as their reservations', () => {
    const { routing, nodes } = scene(card('a', 0, 0));
    const loops = [0, 1].map(laneIndex => routing.settle({ ...wire(`loop-${laneIndex}`, 'a', 'a'), laneIndex, laneCount: 2 }, nodes));
    expect(loops.map(loop => loop.failure)).toEqual([undefined, undefined]);
    for (const [index, loop] of loops.entries()) for (const style of ['routed', 'curved', 'automatic'] as const) {
      const [upper, lower] = loop.plan.reservation!.tracks.filter(track => !track.sharedTakeoff && track.from.y === track.to.y).map(track => track.from.y);
      const run = runsAt(loop.styles[style].curves, 'x', 60);
      expect(lower).toBeUndefined();
      expect(run).toHaveLength(1);
      expect(run[0]).toBeCloseTo(upper!);
      const sourceSide = runsAt(loop.styles[style].curves, 'y', 40).sort((a, b) => a - b);
      expect(sourceSide[0]).toBeCloseTo(-48 - index * 12);
      expect(sourceSide[1]).toBeCloseTo(168 + index * 12);
    }
  });

  it('marks an incomplete lane comparison on a 13th binding as a search-budget fallback', () => {
    const { routing, nodes } = scene(card('a', 0, 0), card('b', 620, 0));
    const original = WorldLaneReservations.prototype.score;
    const score = vi.spyOn(WorldLaneReservations.prototype, 'score').mockImplementation(function (this: WorldLaneReservations, reservation, budget, fast, crossings) {
      if (reservation.edgeId === 'fan-12') budget.remaining = 0;
      return original.call(this, reservation, budget, fast, crossings);
    });
    try {
      const fan = (laneIndex: number) => ({ ...wire(`fan-${laneIndex}`, 'a', 'b'), laneIndex, laneCount: 13 });
      for (let i = 0; i < 12; i++) routing.settle(fan(i), nodes);
      const before = routing.failures['search-budget'];
      const result = routing.settle(fan(12), nodes);
      expect(score.mock.calls.some(([reservation], i) => reservation.edgeId === 'fan-12' && score.mock.results[i]?.value === undefined)).toBe(true);
      expect(result.failure).toBe('search-budget');
      expect(result.plan.reservation).toBeUndefined();
      expect(result.styles.curved.curves).not.toHaveLength(0);
      expect(routing.failures['search-budget']).toBe(before + 1);
    } finally { score.mockRestore(); }
  });

  it('keeps an unavoidable buried binding in both styles, counts it and clears its reverse state on reuse', () => {
    const { routing, nodes, add } = scene(card('a', 0, 0), card('b', 500, 0), card('pin', 110, 15));
    const edge = wire('same-id', 'a', 'b');
    const buried = routing.settle(edge, nodes);
    expect(buried.failure).toBe('socket-buried');
    expect(routing.failures).toEqual({ 'socket-buried': 1, 'search-budget': 0, 'lane-congested': 0 });
    expect(buried.styles.routed.curves.length).toBeGreaterThan(0);
    expect(buried.styles.curved.curves.length).toBeGreaterThan(0);
    routing.removeWire(edge.id);
    expect(routing.failures['socket-buried']).toBe(0);
    expect([...add(card('pin', 315, 200))]).toEqual([]);
    expect(routing.settle(wire('same-id', 'b', 'b'), nodes).failure).toBeUndefined();
  });

  it('tracks demand for unrelated pairs but permits reuse across disjoint intervals', () => {
    const allocator = new WorldLaneReservations();
    const line = (edgeId: string, x: number, y: number) => ({ edgeId, tracks: [{ from: { x, y }, to: { x: x + 200, y }, clearance: 12 }] });
    const budget = () => ({ remaining: 100 });
    allocator.replace(line('first', 0, 0), 'first');
    expect(allocator.score(line('overlap', 40, 8), budget())?.parallel).toBeGreaterThan(0);
    expect(allocator.score(line('pitch', 40, 12), budget())).toEqual({ parallel: 0, crossings: 0 });
    expect(allocator.score(line('disjoint', 250, 0), budget())).toEqual({ parallel: 0, crossings: 0 });
    allocator.replace(line('pitch', 40, 12), 'pitch');
    allocator.replace(line('disjoint', 250, 0), 'disjoint');
    expect(allocator.peakTracks()).toBe(2);
    allocator.remove('first');
    expect(allocator.peakTracks()).toBe(1);
  });

  it('invalidates a touched run, not an empty corner inside its bounding box', () => {
    const { routing, nodes, add } = scene(card('a', 0, 0), card('b', 620, 350));
    expect(routing.settle(wire('ab', 'a', 'b'), nodes).failure).toBeUndefined();
    expect([...add(card('c', 220, 300))]).toEqual([]);
    // The original y=250 corner actually intersects the offset cubic's hit padding.
    expect([...add(card('c', 220, 250))]).toEqual(['ab']);
    add(card('c', 220, 300));
    expect([...add(card('c', 220, 10))]).toEqual(['ab']);
  });

  it('does not lose certified parallel clearance when the crossing preference budget is spent', () => {
    const allocator = new WorldLaneReservations();
    const run = (edgeId: string, x: number, y: number, dx: number, dy: number) => ({ edgeId,
      tracks: [{ from: { x, y }, to: { x: x + dx, y: y + dy }, clearance: 12 }] });
    for (let i = 0; i < 60; i++) allocator.replace(run(`perpendicular-${i}`, i * 12, -10, 0, 20), `perpendicular-${i}`);
    const crossingBudget = { remaining: 1 };
    expect(allocator.score(run('candidate', 0, 0, 720, 0), { remaining: 10 }, true, crossingBudget)?.parallel).toBe(0);
    expect(crossingBudget.remaining).toBe(0);
    allocator.replace(run('conflict', 100, 3, 250, 0), 'conflict');
    expect(allocator.score(run('candidate', 0, 0, 720, 0), { remaining: 10 }, true, crossingBudget)?.parallel).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';
import { directCurves, type DirectStyle } from '../src/experiments/konva-canvas/direct-wires';
import { curveArrow, routeSocket, type FixtureEdge, type FixtureNode, type Point } from '../src/experiments/konva-canvas/fixture';

const card = (id: string, x: number, y: number, ports = [
  { id: 'left', label: 'Left', side: 'left' as const, direction: 'in' as const },
  { id: 'right', label: 'Right', side: 'right' as const, direction: 'out' as const }
]): FixtureNode => ({ id, name: id, x, y, width: 120, ports });
const edge = (id: string, from: string, fromPort: string, to: string, toPort: string): FixtureEdge => ({
  id, from: { nodeId: from, portId: fromPort }, to: { nodeId: to, portId: toPort }
});
const nodes = (...cards: FixtureNode[]) => new Map(cards.map(node => [node.id, node]));
const translated = (point: { x: number; y: number }, dx: number, dy: number) => ({ x: point.x + dx, y: point.y + dy });
const curvesTranslated = (curves: ReturnType<typeof directCurves>, dx: number, dy: number) => curves.map(curve => ({
  start: translated(curve.start, dx, dy), control1: translated(curve.control1, dx, dy),
  control2: translated(curve.control2, dx, dy), end: translated(curve.end, dx, dy)
}));
const pointOn = (curve: ReturnType<typeof directCurves>[number], t: number) => {
  const u = 1 - t, a = u ** 3, b = 3 * u ** 2 * t, c = 3 * u * t ** 2, d = t ** 3;
  return {
    x: a * curve.start.x + b * curve.control1.x + c * curve.control2.x + d * curve.end.x,
    y: a * curve.start.y + b * curve.control1.y + c * curve.control2.y + d * curve.end.y
  };
};
const styles = ['straight', 'curved', 'soft'] as const satisfies readonly DirectStyle[];
type Face = 'left' | 'right';
const wireAtGap = (from: Face, to: Face, dx: number, dy: number, style: DirectStyle) => {
  const a = card('a', 0, 0);
  const start = routeSocket(a, from).point, targetOffset = routeSocket(a, to).point;
  const b = card('b', start.x + dx - targetOffset.x, start.y + dy - targetOffset.y);
  return directCurves(edge('gap', 'a', from, 'b', to), nodes(a, b), style);
};
const samplePath = (curves: ReturnType<typeof directCurves>) => curves.flatMap(curve =>
  Array.from({ length: 33 }, (_, index) => pointOn(curve, index / 32)));

function segmentDistance(p: Point, start: Point, end: Point) {
  const dx = end.x - start.x, dy = end.y - start.y;
  const squaredLength = dx * dx + dy * dy;
  const t = squaredLength ? Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / squaredLength)) : 0;
  return Math.hypot(p.x - (start.x + t * dx), p.y - (start.y + t * dy));
}

function expectNearbyPaths(a: ReturnType<typeof directCurves>, b: ReturnType<typeof directCurves>) {
  // Returns may appear or disappear as tiny extra cubics. Compare visible
  // paths in both directions without requiring equal counts or parameterization.
  const first = samplePath(a), second = samplePath(b);
  const largestGap = (from: typeof first, to: typeof first) => Math.max(...from.map(p =>
    Math.min(...to.slice(1).map((end, index) => segmentDistance(p, to[index]!, end)))));
  expect(Math.max(largestGap(first, second), largestGap(second, first))).toBeLessThan(0.25);
}

describe('direct wire geometry', () => {
  it('keeps straight style linear between uniform horizontal endpoint leads', () => {
    const cards = nodes(card('a', 20, 40), card('b', 380, 170));
    const binding = edge('ab', 'a', 'right', 'b', 'left');
    const curves = directCurves(binding, cards, 'straight');
    const start = routeSocket(cards.get('a')!, 'right').point, end = routeSocket(cards.get('b')!, 'left').point;
    expect(curves[0]!.start).toEqual(start);
    expect(curves[0]!.end.x - start.x).toBe(24);
    expect(curves[0]!.end.y).toBe(start.y);
    expect(curves.at(-1)!.end).toEqual(end);
    expect(curves.at(-1)!.start.x - end.x).toBe(-24);
    expect(curves.at(-1)!.start.y).toBe(end.y);
    expect(curves[1]!.start).toEqual(curves[0]!.end);
    expect(curves[1]!.end).toEqual(curves.at(-1)!.start);
  });

  it('uses horizontal endpoint tangents for a conventional forward curve', () => {
    const cards = nodes(card('a', 20, 40), card('b', 380, 170));
    const curves = directCurves(edge('ab', 'a', 'right', 'b', 'left'), cards, 'curved');
    const curve = curves[1]!;
    expect(curves[0]!.end.x - curves[0]!.start.x).toBe(24);
    expect(curve.control1.y).toBe(curve.start.y);
    expect(curve.control2.y).toBe(curve.end.y);
    expect(curve.control1.x).toBeGreaterThan(curve.start.x);
    expect(curve.control2.x).toBeLessThan(curve.end.x);
  });

  it('keeps ordered direction and recomputes only from endpoint geometry', () => {
    const a = card('a', 10, 20), b = card('b', 320, 90), irrelevant = card('other', 900, 600);
    const binding = edge('ab', 'a', 'right', 'b', 'left');
    for (const style of ['straight', 'curved', 'soft'] satisfies DirectStyle[]) {
      const first = directCurves(binding, nodes(a, b), style);
      expect(first[0]!.start).toEqual(routeSocket(a, 'right').point);
      expect(first.at(-1)!.end).toEqual(routeSocket(b, 'left').point);
      expect(directCurves(binding, nodes(a, b, irrelevant), style)).toEqual(first);
      const movedA = card('a', 41, 57), movedB = card('b', 351, 127);
      expect(directCurves(binding, nodes(movedA, movedB), style)).toEqual(curvesTranslated(first, 31, 37));
      const reversed = directCurves(edge('ba', 'b', 'left', 'a', 'right'), nodes(a, b), style);
      expect(reversed[0]!.start).toEqual(first.at(-1)!.end);
      expect(reversed.at(-1)!.end).toEqual(first[0]!.start);
    }
  });

  it('gives self-links a visible exterior loop even for a socket linked to itself', () => {
    const a = card('a', 40, 80), cards = nodes(a);
    for (const style of ['straight', 'curved', 'soft'] satisfies DirectStyle[]) {
      const curves = directCurves(edge('self', 'a', 'right', 'a', 'right'), cards, style);
      const loop = curves[1]!;
      expect(curves[0]!.start).toEqual(curves.at(-1)!.end);
      expect(loop.start).toEqual(loop.end);
      expect(loop.control1).not.toEqual(loop.start);
      expect(loop.control2).not.toEqual(loop.end);
      expect(curves[0]!.control1.x).toBeGreaterThan(curves[0]!.start.x);
    }
  });

  it('wraps opposite-side self-bindings above the card on both orientations', () => {
    const a = card('a', 40, 80), cards = nodes(a);
    for (const [from, to] of [['left', 'right'], ['right', 'left']] as const) {
      const curves = directCurves(edge('self-cross', 'a', from, 'a', to), cards, 'curved');
      expect(curves).toHaveLength(5);
      const [sourceLead, leave, across, arrive, targetLead] = curves;
      expect(sourceLead!.end.x - sourceLead!.start.x).toBe(from === 'left' ? -24 : 24);
      expect(leave!.end.y).toBe(a.y - 18);
      expect(across!.start.y).toBeLessThan(a.y);
      expect(across!.end.y).toBeLessThan(a.y);
      expect(arrive!.start.y).toBe(a.y - 18);
      expect((targetLead!.start.x - targetLead!.end.x) * (to === 'right' ? 1 : -1)).toBe(24);
      for (let t = 0.01; t < 1; t += 0.01) {
        const sourcePoint = pointOn(leave!, t), targetPoint = pointOn(arrive!, t);
        if (from === 'left') {
          expect(sourcePoint.x).toBeLessThanOrEqual(a.x);
          expect(targetPoint.x).toBeGreaterThanOrEqual(a.x + a.width);
        } else {
          expect(sourcePoint.x).toBeGreaterThanOrEqual(a.x + a.width);
          expect(targetPoint.x).toBeLessThanOrEqual(a.x);
        }
      }
    }
  });

  it('bows back-facing aligned and same-side links away from their cards', () => {
    const cases = [
      { a: card('a', 320, 100), b: card('b', 20, 100), from: 'right', to: 'left' },
      { a: card('a', 20, 100), b: card('b', 320, 100), from: 'right', to: 'right' },
      { a: card('a', 320, 100), b: card('b', 20, 100), from: 'left', to: 'left' }
    ] as const;
    for (const testCase of cases) for (const style of ['curved', 'soft'] satisfies DirectStyle[]) {
      const curves = directCurves(edge('case', 'a', testCase.from, 'b', testCase.to), nodes(testCase.a, testCase.b), style);
      expect(curves.some(curve => Array.from({ length: 9 }, (_, index) => pointOn(curve, (index + 1) / 10))
        .some(point => point.y !== curves[0]!.start.y))).toBe(true);
      expect(curves[0]!.start).toEqual(routeSocket(testCase.a, testCase.from).point);
      expect(curves.at(-1)!.end).toEqual(routeSocket(testCase.b, testCase.to).point);
    }
  });

  it('gives soft routes short horizontal leads and a smooth central transition', () => {
    const cards = nodes(card('a', 0, 0), card('b', 420, 120));
    const curves = directCurves(edge('soft', 'a', 'right', 'b', 'left'), cards, 'soft');
    expect(curves).toHaveLength(4);
    expect(curves[0]!.start.y).toBe(curves[0]!.end.y);
    expect(curves[1]!.start).toEqual(curves[0]!.end);
    expect(curves[1]!.end).toEqual(curves[2]!.start);
    expect(curves[2]!.end).toEqual(curves[3]!.start);
    expect(curves[3]!.start.y).toBe(curves[3]!.end.y);
    expect(Math.abs(curves[0]!.end.x - curves[0]!.start.x)).toBeLessThanOrEqual(24);
  });

  it('keeps back-facing and near-vertical geometry continuous across axis alignment', () => {
    const a = card('a', 0, 0);
    const sample = (x: number, y: number, style: DirectStyle) => directCurves(
      edge('alignment', 'a', 'right', 'b', 'left'), nodes(a, card('b', x, y)), style);
    const close = (left: ReturnType<typeof directCurves>, right: ReturnType<typeof directCurves>) => {
      expect(left).toHaveLength(right.length);
      for (let index = 0; index < left.length; index += 1) {
        const p = left[index]!, q = right[index]!;
        for (const key of ['start', 'control1', 'control2', 'end'] as const) {
          expect(Math.abs(p[key].x - q[key].x)).toBeLessThan(8);
          expect(Math.abs(p[key].y - q[key].y)).toBeLessThan(8);
        }
      }
    };
    for (const style of ['curved', 'soft'] satisfies DirectStyle[]) {
      close(sample(121, 99, style), sample(119, 101, style));
      close(sample(119, 99, style), sample(121, 101, style));
    }
  });

  it.each([
    { from: 'right', to: 'left', threshold: 48 },
    { from: 'left', to: 'right', threshold: -48 },
    { from: 'right', to: 'right', threshold: 0 },
    { from: 'left', to: 'left', threshold: 0 }
  ] as const)('does not jump across the $from → $to lead alignment', ({ from, to, threshold }) => {
    for (const style of styles) for (const dy of [200, -200]) {
      const atAlignment = wireAtGap(from, to, threshold, dy, style);
      expectNearbyPaths(wireAtGap(from, to, threshold - 0.01, dy, style), atAlignment);
      expectNearbyPaths(wireAtGap(from, to, threshold + 0.01, dy, style), atAlignment);
    }
  });

  it('keeps the transition from a rounded return to a steep elbow continuous', () => {
    // Leads are 200 units apart horizontally, so the return fades out at dy=100.
    for (const style of styles) {
      const atTransition = wireAtGap('right', 'left', -152, 100, style);
      expectNearbyPaths(wireAtGap('right', 'left', -152, 99.99, style), atTransition);
      expectNearbyPaths(wireAtGap('right', 'left', -152, 100.01, style), atTransition);
    }
  });

  it('uses elbows that do not double back across the leads on steep backward links', () => {
    const faces = [['right', 'left', -100], ['left', 'right', 100],
      ['right', 'right', 80], ['left', 'left', -80]] as const;
    for (const [from, to, dx] of faces) for (const style of styles) for (const dy of [200, -200]) {
      const points = samplePath(wireAtGap(from, to, dx, dy, style));
      for (let index = 1; index < points.length; index++) {
        expect((points[index]!.y - points[index - 1]!.y) * Math.sign(dy)).toBeGreaterThanOrEqual(-1e-9);
      }
    }
  });

  it('keeps full opposing-face leads for vertically aligned distant sockets', () => {
    const a = card('a', 0, 0), b = card('b', 120, 180);
    for (const style of ['straight', 'curved', 'soft'] satisfies DirectStyle[]) {
      const curves = directCurves(edge('vertical', 'a', 'right', 'b', 'left'), nodes(a, b), style);
      expect(curves[0]!.end.x - curves[0]!.start.x).toBe(24);
      expect(curves.at(-1)!.start.x - curves.at(-1)!.end.x).toBe(-24);
    }
  });

  it('keeps short facing links smooth without adding a bow or return loop', () => {
    const a = card('a', 0, 40), b = card('b', 160, 40); // 40 units between sockets
    for (const style of ['straight', 'curved', 'soft'] satisfies DirectStyle[]) {
      const curves = directCurves(edge('short-forward', 'a', 'right', 'b', 'left'), nodes(a, b), style);
      for (const curve of curves) for (let index = 1; index < 10; index += 1) {
        expect(pointOn(curve, index / 10).y).toBeCloseTo(curve.start.y, 10);
      }
    }
  });

  it('uses mirrored return bends for same-side straight links when the target reverses', () => {
    const a = card('a', 0, 80), b = card('b', 320, 80);
    const curves = directCurves(edge('same-side-reverse', 'a', 'right', 'b', 'right'), nodes(a, b), 'straight');
    expect(curves).toHaveLength(4);
    const targetReturn = curves[2]!;
    expect(targetReturn.start.y).toBeLessThan(targetReturn.end.y);
    expect(targetReturn.control1.x).toBeGreaterThan(targetReturn.start.x);
    expect(targetReturn.control2.x).toBeGreaterThan(targetReturn.end.x);
    const atZero = directCurves(edge('opposing-zero', 'a', 'right', 'b', 'left'),
      nodes(card('a', 0, 80), card('b', 120, 220)), 'straight');
    expect(atZero[0]!.end.x - atZero[0]!.start.x).toBe(24);
    expect(atZero.at(-1)!.start.x - atZero.at(-1)!.end.x).toBe(-24);
  });

  it('uses 24-unit outward leads for every style and both socket faces, with arrow room', () => {
    const source = card('a', 300, 20), target = card('b', 10, 160);
    for (const [from, to] of [['right', 'left'], ['left', 'right'], ['right', 'right'], ['left', 'left']] as const) {
      const binding = edge('faces', 'a', from, 'b', to);
      for (const style of ['straight', 'curved', 'soft'] satisfies DirectStyle[]) {
        const curves = directCurves(binding, nodes(source, target), style);
        const first = curves[0]!, last = curves.at(-1)!;
        const fromDirection = from === 'right' ? 1 : -1;
        const toDirection = to === 'right' ? 1 : -1;
        expect((first.end.x - first.start.x) * fromDirection).toBe(24);
        expect(first.end.y).toBe(first.start.y);
        expect((last.start.x - last.end.x) * toDirection).toBe(24);
        expect(last.start.y).toBe(last.end.y);
        const arrow = curveArrow(last);
        expect(arrow).toBeDefined();
        expect(Math.hypot(arrow!.tip.x - last.end.x, arrow!.tip.y - last.end.y)).toBeCloseTo(15, 0);
      }
    }
  });

  it('shrinks opposing leads by socket distance for short gaps', () => {
    for (const [from, to] of [['right', 'left'], ['left', 'right']] as const) {
      const a = card('a', from === 'right' ? 0 : 132, 0);
      const b = card('b', from === 'right' ? 132 : 0, 0); // 12 world units between faces
      const curves = directCurves(edge('tight', 'a', from, 'b', to), nodes(a, b), 'curved');
      const start = routeSocket(a, from).point, end = routeSocket(b, to).point;
      const first = curves[0]!, last = curves.at(-1)!;
      expect(Math.abs(first.end.x - start.x)).toBeCloseTo(4);
      expect(Math.abs(end.x - last.start.x)).toBeCloseTo(4);
      expect(Math.abs(last.start.x - first.end.x)).toBeCloseTo(4);
      expect(first.end.y).toBe(start.y);
      expect(last.start.y).toBe(end.y);
    }
    const a = card('a', 0, 0), b = card('b', 132, 120);
    const away = directCurves(edge('wide', 'a', 'right', 'b', 'right'), nodes(a, b), 'soft');
    expect(away[0]!.end.x - away[0]!.start.x).toBe(24);
  });

  it.each(styles)('keeps a separate rounded return lane for aligned backward %s runs', style => {
    const curves = wireAtGap('right', 'left', -460, 0, style);
    expect(curves).toHaveLength(style === 'soft' ? 6 : 5);
    const [lead, leave] = curves, [arrive, lastLead] = curves.slice(-2);
    const run = curves.slice(2, -2);
    expect(leave!.start).toEqual(lead!.end);
    expect(arrive!.end).toEqual(lastLead!.start);
    expect(leave!.control1.x).toBeGreaterThan(leave!.start.x);
    expect(arrive!.control2.x).toBeLessThan(arrive!.end.x);
    expect(run[0]!.start).toEqual(leave!.end);
    expect(run.at(-1)!.end).toEqual(arrive!.start);
    expect(run[0]!.control1.x - run[0]!.start.x).toBe(leave!.end.x - leave!.control2.x);
    expect(run.at(-1)!.end.x - run.at(-1)!.control2.x).toBe(arrive!.control1.x - arrive!.start.x);
    for (const p of samplePath(run)) expect(p.y).toBeCloseTo(lead!.start.y - 18, 10);
    if (style === 'soft') {
      const [first, second] = run;
      expect(first!.end).toEqual(second!.start);
      expect(first!.end.x - first!.control2.x).toBe(second!.control1.x - second!.start.x);
    }
  });
});

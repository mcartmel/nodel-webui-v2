import { describe, expect, it } from 'vitest';
import { ProgressiveRouteQueue } from '../src/experiments/konva-canvas/progressive-route-queue';
import { PendingRouteIndex } from '../src/experiments/konva-canvas/pending-route-index';
import { RetainedRouting, renderedWire, temporaryWire } from '../src/experiments/konva-canvas/retained-routing';
import { wireInkBounds } from '../src/experiments/konva-canvas/wire-picking';
import type { FixtureEdge, FixtureNode } from '../src/experiments/konva-canvas/fixture';
import { RouteSpatialIndex } from '../src/experiments/konva-canvas/route-spatial-index';

const view = { x: 0, y: 0, width: 100, height: 100 };
const hidden = { x: 10_000, y: 0, width: 100, height: 10 };
const crossing = { x: -300, y: 40, width: 700, height: 10 };
const paints = () => true;

describe('progressive route batch', () => {
  it('publishes a 13,000-unit crossing first with real reservation bounds and keeps competing lanes camera-independent', () => {
    const run = (camera: typeof view) => {
      const queue = new ProgressiveRouteQueue(), routing = new RetainedRouting();
      const nodes = new Map<string, FixtureNode>(), edges = new Map<string, FixtureEdge>();
      const pair = (id: string, x: number, y: number, gap: number) => {
        const left: FixtureNode = { id, name: id, x, y, width: 120, ports: [
          { id: 'out', label: 'Out', side: 'right', direction: 'out' }, { id: 'in', label: 'In', side: 'left', direction: 'in' }
        ] };
        const right = { ...left, id: `${id}-target`, x: x + left.width + gap };
        for (const card of [left, right]) { nodes.set(card.id, card); routing.updateCard(card, new Set()); }
        return { id, from: { nodeId: id, portId: 'out' }, to: { nodeId: right.id, portId: 'in' } };
      };
      const enqueue = (edge: FixtureEdge) => {
        edges.set(edge.id, edge);
        queue.add(edge.id, wireInkBounds(renderedWire(temporaryWire(edge, nodes))), routing.reservationInfluence(edge));
      };
      for (let i = 0; i < 500; i++) enqueue(pair(`remote-${i}`, 32_000, i * 200, 300));
      const across = pair('across', -6120, -50, 13_000);
      enqueue(across);
      enqueue({ ...across, id: 'parallel' });
      const order: string[] = [];
      while (queue.size) {
        const id = queue.batch(camera, paints).next().value!;
        order.push(id);
        routing.settle(edges.get(id)!, nodes);
      }
      const lanes = ['across', 'parallel'].map(id => routing.get(id)!.plan.reservation?.tracks);
      return { order, lanes };
    };
    const near = run(view), far = run({ ...view, x: 32_200, y: 50 });
    expect(near.order.slice(0, 2)).toEqual(['across', 'parallel']);
    expect(far.order[0]).toBe('remote-0');
    expect(near.lanes.every(Boolean)).toBe(true);
    expect(near.lanes[0]).not.toEqual(near.lanes[1]);
    expect(near.lanes).toEqual(far.lanes);
  });

  it('finds a crossing envelope beyond the head of the FIFO and reserves turns for the backlog', () => {
    const queue = new ProgressiveRouteQueue();
    for (let i = 0; i < 300; i++) queue.add(`remote-${i}`, hidden, hidden);
    // A slow route consumes a whole frame, and visible work keeps arriving.
    for (let i = 0; i < 4; i++) {
      queue.add(`cross-${i}`, crossing, crossing);
      const batch = queue.batch(view, paints);
      expect(batch.next().value).toBe(i < 3 ? `cross-${i}` : 'remote-0');
      batch.return?.();
    }
    expect(queue.batch(view, paints).next().value).toBe('cross-3');
  });

  it('uses the latest camera and replacement envelope, excludes removed work, and stays bounded', () => {
    const queue = new ProgressiveRouteQueue();
    for (let i = 0; i < 90; i++) queue.add(`remote-${i}`, hidden, hidden);
    queue.add('moved', crossing, crossing);
    queue.add('moved', hidden, hidden);
    queue.add('removed', crossing, crossing);
    queue.delete('removed');
    queue.add('still-visible', crossing, crossing);
    expect(queue.batch(view, paints).next().value).toBe('still-visible');
    let inspected = 0;
    const work = [...queue.batch(hidden, id => { inspected++; return id === 'moved'; })];
    expect(work[0]).toBe('remote-0'); // The visible replacement cannot leapfrog its corridor.
    expect(work).toHaveLength(48);
    expect(inspected).toBeLessThanOrEqual(192);
    queue.clear();
    expect([...queue.batch(view, paints)]).toEqual([]);
  });

  it('finds the viewport crossing behind 500 offscreen routes with one-route slices', () => {
    const queue = new ProgressiveRouteQueue();
    const wide = { x: -2000, y: -4000, width: 13_000, height: 8_000 };
    for (let i = 0; i < 500; i++) {
      const offscreen = { x: 32_000, y: -5000 + i * 17, width: 700, height: 8 };
      queue.add(`remote-${i}`, offscreen, offscreen);
    }
    const across = { x: -3000, y: 16, width: 16_000, height: 8 };
    queue.add('across', across, across);
    expect(Array.from({ length: 5 }, () => queue.batch(wide, paints).next().value)).toEqual([
      'across', 'remote-0', 'remote-1', 'remote-2', 'remote-3'
    ]);
  });

  it('keeps the relative allocation order of intersecting scopes when their visible paths differ', () => {
    const run = (camera: typeof view) => {
      const queue = new ProgressiveRouteQueue();
      const shared = { x: -300, y: 0, width: 11_000, height: 200 };
      queue.add('earlier', crossing, shared);
      queue.add('later', hidden, shared);
      return Array.from({ length: 2 }, () => queue.batch(camera, paints).next().value);
    };
    expect(run(view)).toEqual(['earlier', 'later']);
    expect(run(hidden)).toEqual(run(view));
  });

  it('charges wide spatial traversal to a fixed budget even for saturated cells', () => {
    const index = new PendingRouteIndex();
    for (let i = 0; i < 500; i++) index.set(`route-${i}`, crossing);
    const budget = { remaining: 192 };
    let visited = 0;
    expect(index.query({ x: -100_000, y: -100_000, width: 200_000, height: 200_000 }, budget, () => { visited++; })).toBe(false);
    expect(budget.remaining).toBe(0);
    expect(visited).toBeLessThan(192);
  });

  it('localizes fine-grid overflow and shares the budget and stop signal with fine cells', () => {
    const index = RouteSpatialIndex.reservations<string>();
    const wide = { x: 0, y: 0, width: 13_000, height: 300 };
    for (let i = 0; i < 500; i++) index.set(`remote-${i}`, { ...wide, x: 32_000 });
    index.set('local-wide', wide);
    index.set('local-short', view);
    const seen: string[] = [];
    expect(index.query(view, { remaining: 1 }, id => { seen.push(id); return false; })).toBe(true);
    expect(seen).toEqual(['local-wide']);
    expect(index.query(view, { remaining: 1 }, () => undefined)).toBe(false);
    index.set('local-wide', hidden);
    index.remove('local-short');
    expect(index.query(view, { remaining: 0 }, () => undefined)).toBe(true);
    expect(index.query(wide, { remaining: 1 }, id => { seen.push(id); })).toBe(true);
    expect(seen).toEqual(['local-wide', 'local-wide']);
    index.clear();
    index.set('local-short', view);
    expect(index.query(wide, { remaining: 1 }, () => undefined)).toBe(true);
  });

  it('bypasses only before the earliest unsafe allocation and restores priority after its removal', () => {
    const queue = new ProgressiveRouteQueue();
    queue.add('fifo', hidden, hidden);
    queue.add('first-visible', crossing, crossing);
    queue.add('barrier', hidden, undefined);
    queue.add('second-visible', crossing, crossing);
    queue.add('later-barrier', hidden, undefined);
    expect(queue.batch(view, paints).next().value).toBe('first-visible');
    expect(queue.batch(view, paints).next().value).toBe('fifo');
    queue.delete('barrier');
    expect(queue.batch(view, paints).next().value).toBe('second-visible');
    queue.add('new-visible', crossing, crossing);
    expect(queue.batch(view, paints).next().value).toBe('later-barrier');
  });
});

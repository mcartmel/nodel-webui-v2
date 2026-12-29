import { describe, expect, it } from 'vitest';
import { cardHeight } from '../src/experiments/konva-canvas/fixture';
import { createFixture, fixtureEdges, fixtureNodes, validateFixture } from '../src/experiments/konva-canvas/demo';
import { buildLocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { projectLocalGraph } from '../src/experiments/konva-canvas/local-projection';

describe('Konva synthetic fixture', () => {
  it('contains nine named cards and fourteen directed links with valid ports', () => {
    expect(validateFixture()).toEqual([]);
    expect(fixtureNodes.map((node) => node.name)).toEqual([
      'Schedule', 'Touch Panel', 'Media Player', 'Room Controller', 'Audio DSP',
      'Projector A', 'Projector B', 'Lighting', 'Room Status'
    ]);
    expect(fixtureEdges).toHaveLength(14);
  });

  it.each([
    [9, 14], [50, 77], [150, 232], [450, 700]
  ] as const)('builds a deterministic %i-card fixture with %i fully-connected edges', (nodeCount, edgeCount) => {
    const graph = createFixture(nodeCount);
    expect(graph).toEqual(createFixture(nodeCount));
    expect(graph.nodes).toHaveLength(nodeCount);
    expect(graph.edges).toHaveLength(edgeCount);
    expect(graph.nodes.slice(0, 9).map(({ id }) => id)).toEqual(fixtureNodes.map(({ id }) => id));
    expect(graph.edges.slice(0, 14).map(({ id }) => id)).toEqual(fixtureEdges.map(({ id }) => id));
    const ids = new Set(graph.nodes.map(({ id }) => id));
    expect(new Set(graph.nodes.map(({ id }) => id)).size).toBe(nodeCount);
    for (const edge of graph.edges) {
      expect(ids.has(edge.from.nodeId), edge.id).toBe(true);
      expect(ids.has(edge.to.nodeId), edge.id).toBe(true);
    }
    expect(graph.edges.length / nodeCount).toBeGreaterThan(1.5);
  });

  it('keeps authored cards separated in the compact composition', () => {
    const left = Math.min(...fixtureNodes.map((node) => node.x));
    const right = Math.max(...fixtureNodes.map((node) => node.x + node.width));
    expect(right - left).toBeLessThanOrEqual(1250);
    for (let first = 0; first < fixtureNodes.length; first += 1) {
      const a = fixtureNodes[first]!;
      for (let second = first + 1; second < fixtureNodes.length; second += 1) {
        const b = fixtureNodes[second]!;
        const separated = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + cardHeight(a) <= b.y || b.y + cardHeight(b) <= a.y;
        expect(separated, `${a.name} overlaps ${b.name}`).toBe(true);
      }
    }
  });
});

describe('Konva local endpoint projection', () => {
  it('retains endpoint roles and binding kind/owner metadata with invoked and subscriber socket directions', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Local A', readState: 'read', actions: [{ alias: 'Call B', node: 'Local B', endpoint: 'Do' }],
        events: [{ alias: 'Watch B', node: 'Local B', endpoint: 'Changed' }] },
      { name: 'Local B', readState: 'read', actions: [{ alias: 'Call A', node: 'Local A', endpoint: 'Do Local' }],
        events: [{ alias: 'Watch A', node: 'Local A', endpoint: 'Changed Local' }] }
    ] });
    const projection = projectLocalGraph(graph);
    const ports = projection.nodes.flatMap((node) => node.ports);

    expect(new Set(ports.map(({ localKind }) => localKind))).toEqual(new Set([
      'remote-action', 'remote-event', 'local-action', 'local-event'
    ]));
    for (const port of ports) {
      const outgoing = port.localKind === 'remote-action' || port.localKind === 'local-event';
      expect(port.direction).toBe(outgoing ? 'out' : 'in');
      expect(port.side).toBe(outgoing ? 'right' : 'left');
    }
    expect(projection.edges).toHaveLength(4);
    for (const edge of projection.edges) {
      expect(edge.bindingKind).toMatch(/^(action|event)$/);
      expect(projection.nodes.some(({ id }) => id === edge.ownerId)).toBe(true);
      const source = ports.find(({ id }) => id === edge.from.portId)!;
      const target = ports.find(({ id }) => id === edge.to.portId)!;
      if (edge.bindingKind === 'action') {
        expect(edge.ownerId).toBe(edge.from.nodeId);
        expect(source.localKind).toBe('remote-action');
        expect(target.localKind).toBe('local-action');
      } else {
        expect(edge.ownerId).toBe(edge.to.nodeId);
        expect(source.localKind).toBe('local-event');
        expect(target.localKind).toBe('remote-event');
      }
    }
    expect(fixtureNodes.flatMap((node) => node.ports).every(({ localKind }) => localKind === undefined)).toBe(true);
    expect(fixtureEdges.every(({ bindingKind, ownerId }) => bindingKind === undefined && ownerId === undefined)).toBe(true);
  });
});

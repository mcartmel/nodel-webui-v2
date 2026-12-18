import { describe, expect, it } from 'vitest';
import { decideFootprintRows, CardFootprint, canExpandFootprint, createCardFootprint, footprintHeight, initialFootprintRows, MAX_PHYSICAL_PORT_ROWS, visibleRowBudget } from '../src/experiments/konva-canvas/card-footprint';
import { readablePortsEnabled } from '../src/experiments/konva-canvas/footprint-preferences';
import { CARD_HEADER_HEIGHT, NODE_WIDTH, OVERFLOW_RAIL_HEIGHT, OVERFLOW_ROLE_HIT_HEIGHT, PORTS_TOP, PORT_ROW_HEIGHT, cardHeight, cardHeightForPortCounts, overflowSocketOffset, portPoint, type FixtureEdge, type FixtureNode, type FixturePort } from '../src/experiments/konva-canvas/fixture';
import { directCurves } from '../src/experiments/konva-canvas/direct-wires';
import { portWheelStep } from '../src/experiments/konva-canvas/port-wheel';
import { buildLocalGraph } from '../src/experiments/konva-canvas/local-graph';
import { placeLocalGraph } from '../src/experiments/konva-canvas/local-placement';
import { projectLocalGraph } from '../src/experiments/konva-canvas/local-projection';

const port = (id: string, localKind: NonNullable<FixturePort['localKind']> = 'remote-action'): FixturePort => {
  const direction = localKind === 'remote-action' || localKind === 'local-event' ? 'out' : 'in';
  return { id, label: id, side: direction === 'out' ? 'right' : 'left', direction, localKind };
};
const many = (count: number, prefix: string, kind?: FixturePort['localKind']) => Array.from({ length: count }, (_, i) => port(`${prefix}-${i}`, kind));
const card = (id: string, ports: FixturePort[], complete: boolean, x = 0, y = 0): FixtureNode => ({
  id, name: id, x, y, width: NODE_WIDTH, ports, footprint: createCardFootprint(ports, complete, 650)
});
const syntheticCard = (id: string, ports: FixturePort[]): FixtureNode => {
  const node = card(id, ports, true);
  delete node.footprint;
  return node;
};

describe('real Konva card footprint', () => {
  it('restores a physical window by surviving port ID without rewinding enrichment', () => {
    const oldPorts = many(10, 'original');
    const latest = new CardFootprint({ left: 0, right: 6 });
    latest.append([...oldPorts.filter(({ id }) => id !== 'original-0' && id !== 'original-4'), ...many(2, 'late')]);
    const restored = latest.restoreWindow({ left: 0, right: 3 }, { left: 0, right: 4 },
      { left: [], right: ['original-4', 'original-5', 'original-6'] });
    expect(restored.rows.right).toBe(3);
    expect([...restored.visible('right')].map(port => port.id)).toEqual(['original-3', 'original-5', 'original-6']);
    expect(restored.attachment('original-4')).toBeUndefined();
    expect(restored.attachment('late-1')).toBeDefined();
    expect(latest.rows.right).toBe(6);
  });
  it('automatically fills a shorter side before growing the physical card', () => {
    expect(decideFootprintRows({ left: 10, right: 10 }, 1600, 'auto', { left: 10, right: 1 })).toEqual({ left: 10, right: 10 });
    expect(decideFootprintRows({ left: 10, right: 16 }, 1600, 'auto', { left: 10, right: 1 })).toEqual({ left: 10, right: 16 });
    expect(decideFootprintRows({ left: 0, right: 8 }, 1600, 'auto')).toEqual({ left: 0, right: 8 });
    const footprint = new CardFootprint({ left: 10, right: 1 });
    footprint.append([...many(10, 'left', 'local-action'), ...many(10, 'right')]);
    const grown = footprint.autoSize({ left: 10, right: 10 }, 1600)!;
    expect(grown.rows).toEqual({ left: 10, right: 10 });
    expect(grown.height).toBe(footprint.height);
    expect(grown.overflowCount('right')).toBe(0);
  });

  it('bounds downward growth to the largest safe height and retains rows after evidence loss', () => {
    const current = { left: 0, right: 1 };
    const limit = footprintHeight({ left: 0, right: 4 }) + PORT_ROW_HEIGHT - 1;
    expect(decideFootprintRows({ left: 8, right: 1 }, 650, 'auto', current, undefined, limit)).toEqual({ left: 4, right: 1 });
    expect(decideFootprintRows({ left: 0, right: 0 }, 300, 'auto', { left: 10, right: 3 })).toEqual({ left: 10, right: 3 });
    const full = createCardFootprint(many(25, 'port'), true, 650, { mode: 'expand' });
    expect(full.rows.right).toBe(25);
    expect(full.overflowCount('right')).toBe(0);
    expect(full.sized('compact', 650)?.rows.right).toBe(6);
  });

  it('keeps Auto capped, fits all live ports beyond the automatic limit and permits blank Custom rows', () => {
    const ports = many(24, 'fit');
    expect(createCardFootprint(ports, true, 1600).rows.right).toBe(16);
    const fit = createCardFootprint(ports, true, 1600, { mode: 'expand' });
    expect(fit.rows.right).toBe(24);
    const custom = createCardFootprint(ports, true, 1600, { mode: 'custom', rows: 30 });
    expect(custom.rows).toEqual({ left: 30, right: 30 });
    expect(custom.overflowCount('right')).toBe(0);
    expect(custom.height).toBe(footprintHeight({ left: 30, right: 30 }));
    expect(custom.sized('auto', 650)?.rows.right).toBe(11);
    expect(() => createCardFootprint([], true, 650, { mode: 'custom', rows: MAX_PHYSICAL_PORT_ROWS + 1 })).toThrow(RangeError);
  });

  it('packs dense and pending cards using exactly the reservation the first scene projects', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Anchor', readState: 'read', events: ['Dense', 'Pending', 'Sparse'].map(name => ({ alias: name, node: name, endpoint: 'Report' })) },
      { name: 'Dense', readState: 'read', actions: Array.from({ length: 24 }, (_, i) => ({ alias: `Act ${i}`, node: 'Anchor', endpoint: 'Receive' })) },
      { name: 'Pending', readState: 'unread' },
      { name: 'Sparse', readState: 'read' }
    ] });
    const positions = placeLocalGraph(graph, { viewportHeight: 650 });
    const { nodes, edges } = projectLocalGraph(graph, positions);
    const [dense, pending, sparse] = ['Dense', 'Pending', 'Sparse'].map(name => nodes.find(node => node.name === name)!);
    expect(dense!.footprint?.rows.right).toBe(11);
    expect(pending!.footprint?.rows.right).toBe(readablePortsEnabled ? 1 : 3);
    expect(dense!.x).toBe(pending!.x);
    expect(pending!.x).toBe(sparse!.x);
    expect(pending!.y - dense!.y - cardHeight(dense!)).toBe(28);
    expect(sparse!.y - pending!.y - cardHeight(pending!)).toBe(28);
    expect(edges).toHaveLength(27);
  });

  it('uses a side-local row budget, tolerates eleven rows at 650 and reserves a dormant rail even on empty cards', () => {
    expect(visibleRowBudget(300)).toBe(6);
    expect(visibleRowBudget(650)).toBe(11);
    expect(visibleRowBudget(1600)).toBe(16);
    expect(initialFootprintRows({ left: 6, right: 6 }, true, 650)).toEqual({ left: 6, right: 6 });
    expect(initialFootprintRows({ left: 12, right: 1 }, false, 650)).toEqual({ left: 11, right: 3 });
    const empty = card('empty', [], true);
    expect(cardHeight(empty)).toBeGreaterThan(90);
    expect(empty.footprint!.overflowCount('left') + empty.footprint!.overflowCount('right')).toBe(0);
    expect(cardHeight(card('normal', many(12, 'right'), true))).toBe(footprintHeight({ left: 0, right: 11 }));
    const dense = card('dense', many(25, 'right'), true);
    expect(dense.footprint!.overflowCount('right')).toBe(14);
  });

  it('uses equal, stable rail bands and mirrored socket/hit geometry for real footprints', () => {
    const ordinary = card('ordinary', [port('first')], true);
    const manyPorts = many(244, 'port');
    const dense = card('dense', manyPorts, true);
    const footprint = dense.footprint!;
    expect(OVERFLOW_RAIL_HEIGHT).toBe(24);
    expect(CARD_HEADER_HEIGHT + OVERFLOW_RAIL_HEIGHT).toBe(PORTS_TOP);
    expect(footprintHeight({ left: 0, right: 1 })).toBe(cardHeightForPortCounts(0, 1));
    expect(cardHeight(ordinary)).toBe(footprintHeight({ left: 0, right: 1 }));
    const firstRowCenter = portPoint(ordinary, 'first').y - ordinary.y;
    expect(firstRowCenter - CARD_HEADER_HEIGHT).toBe(OVERFLOW_RAIL_HEIGHT + 13);
    expect(cardHeight(ordinary) - firstRowCenter).toBe(firstRowCenter - CARD_HEADER_HEIGHT);
    const synthetic = syntheticCard('synthetic', [port('synthetic-first')]);
    const syntheticFirstRowCenter = portPoint(synthetic, 'synthetic-first').y - synthetic.y;
    expect(cardHeight(synthetic)).toBe(cardHeightForPortCounts(0, 1));
    expect(syntheticFirstRowCenter - CARD_HEADER_HEIGHT).toBe(OVERFLOW_RAIL_HEIGHT + 13);
    expect(cardHeight(synthetic) - syntheticFirstRowCenter).toBe(syntheticFirstRowCenter - CARD_HEADER_HEIGHT);
    const syntheticEmpty = syntheticCard('synthetic-empty', []);
    const syntheticSixteen = syntheticCard('synthetic-sixteen', many(16, 'sixteen'));
    expect(cardHeight(syntheticEmpty)).toBe(CARD_HEADER_HEIGHT + 2 * OVERFLOW_RAIL_HEIGHT);
    expect(cardHeight(syntheticSixteen)).toBe(cardHeightForPortCounts(16, 0));
    const firstOfSixteen = portPoint(syntheticSixteen, 'sixteen-0').y - syntheticSixteen.y;
    const lastOfSixteen = portPoint(syntheticSixteen, 'sixteen-15').y - syntheticSixteen.y;
    expect(firstOfSixteen - CARD_HEADER_HEIGHT).toBe(cardHeight(syntheticSixteen) - lastOfSixteen);
    expect(footprint.railTop('above')).toBe(CARD_HEADER_HEIGHT);
    expect(footprint.railTop('below') + OVERFLOW_RAIL_HEIGHT).toBe(dense.y + cardHeight(dense) - dense.y);
    expect(PORTS_TOP + footprint.rows.right * PORT_ROW_HEIGHT).toBe(footprint.railTop('below'));
    expect(OVERFLOW_ROLE_HIT_HEIGHT).toBe(10);
    expect(overflowSocketOffset('above', 'alias')).toBe(overflowSocketOffset('below', 'local'));
    expect(overflowSocketOffset('above', 'local')).toBe(overflowSocketOffset('below', 'alias'));

    const before = manyPorts.slice(0, 2).map(({ id }) => portPoint(dense, id));
    const originalHeight = cardHeight(dense);
    footprint.append(many(2, 'late'));
    expect(['port-0', 'port-1'].map(id => portPoint(dense, id))).toEqual(before);
    expect(cardHeight(dense)).toBe(originalHeight);
    footprint.move('right', footprint.maxStart('right'));
    expect(portPoint(dense, 'port-0').y).toBe(dense.y + footprint.railTop('above') + footprint.overflowSocketOffset('right', 'above', 'alias'));
    footprint.move('right', 0);
    expect(portPoint(dense, 'port-243').y).toBe(dense.y + footprint.railTop('below') + footprint.overflowSocketOffset('right', 'below', 'alias'));
  });

  it('centres a sole overflow role on each rail and restores mirrored offsets when both roles return', () => {
    const aliasOnly = new CardFootprint({ left: 0, right: 1 });
    aliasOnly.append([port('visible-alias'), port('overflow-alias')]);
    expect(aliasOnly.overflowSocketOffset('right', 'below', 'alias')).toBe(12);
    expect(aliasOnly.overflowSocketOffset('right', 'below', 'local')).toBe(18);
    const localOnly = new CardFootprint({ left: 0, right: 1 });
    localOnly.append([port('visible-local', 'local-event'), port('overflow-local', 'local-event')]);
    expect(localOnly.overflowSocketOffset('right', 'below', 'local')).toBe(12);

    aliasOnly.append([{ ...port('overflow-local-2', 'local-event'), side: 'right' }]);
    expect(aliasOnly.overflowSocketOffset('right', 'below', 'alias')).toBe(6);
    expect(aliasOnly.overflowSocketOffset('right', 'below', 'local')).toBe(18);
    const source: FixtureNode = { id: 'source', name: 'source', x: 10, y: 20, width: NODE_WIDTH,
      ports: [port('visible-alias'), port('overflow-alias'), { ...port('overflow-local-2', 'local-event'), side: 'right' }], footprint: aliasOnly };
    const target = { ...source, id: 'target', x: 500, footprint: new CardFootprint({ left: 0, right: 0 }) };
    const edge: FixtureEdge = { id: 'edge', from: { nodeId: source.id, portId: 'overflow-alias' }, to: { nodeId: target.id, portId: 'target-port' } };
    target.footprint!.append([port('target-port')]);
    const wire = () => directCurves(edge, new Map([[source.id, source], [target.id, target]]), 'curved')[0]!;
    const routeAfterRoleMix = wire();
    expect(routeAfterRoleMix.start.y).toBe(source.y + aliasOnly.railTop('below') + 6);
    expect(routeAfterRoleMix.start.y - (source.y + aliasOnly.railTop('below')))
      .toBe(OVERFLOW_ROLE_HIT_HEIGHT / 2 + 1);
    aliasOnly.move('right', 1);
    expect(aliasOnly.overflowSocketOffset('right', 'above', 'alias')).toBe(12);
    expect(aliasOnly.overflowSocketOffset('right', 'below', 'local')).toBe(12);
    expect(wire().start.y).toBe(source.y + PORTS_TOP + PORT_ROW_HEIGHT / 2);
    aliasOnly.move('right', 0);
    expect(wire().start.y)
      .toBe(source.y + aliasOnly.railTop('below') + 6);
  });

  it('shows a real compact row in the 48-unit rail space without allocating rows or changing card height', () => {
    const footprint = new CardFootprint({ left: 0, right: 0 });
    const first = port('first');
    footprint.append([first]);
    const node: FixtureNode = { id: 'compact', name: 'Compact', x: 20, y: 30, width: NODE_WIDTH, ports: [first], footprint };
    expect(footprint.rows).toEqual({ left: 0, right: 0 });
    expect(footprint.height).toBe(110);
    expect([...footprint.visible('right')].map(({ id }) => id)).toEqual(['first']);
    expect(footprint.attachment('first')).toEqual({ side: 'right', row: 0, compact: true });
    expect(portPoint(node, 'first')).toEqual({ x: node.x + node.width, y: node.y + 86 });
    expect(footprint.overflowCount('right')).toBe(0);
    expect(footprint.overflowCount('right', 'below', 'alias')).toBe(0);

    const oneRow = footprint.sized('auto', 650) ?? footprint;
    expect(oneRow.rows.right).toBe(0);
    footprint.append([port('third')]);
    const normal = footprint.sized('auto', 650)!;
    expect(normal.rows.right).toBeGreaterThan(0);
    expect(normal.visible('right').next().value?.id).toBe('first');
    expect(normal.resize('compact')?.rows.right).toBe(0);

    const blocked = new CardFootprint({ left: 0, right: 0 });
    blocked.append([port('blocked-one')]);
    expect(blocked.sized('auto', 650, 110) ?? blocked).toMatchObject({ rows: { right: 0 } });
    blocked.append([port('blocked-two')]);
    const overflow = blocked.sized('auto', 650, 110) ?? blocked;
    expect(overflow.rows.right).toBe(0);
    expect(overflow.overflowCount('right')).toBe(2);

    footprint.append([port('second')]);
    expect([...footprint.visible('right')].map(({ id }) => id)).toEqual([]);
    expect(footprint.overflowCount('right')).toBe(3);
    expect(footprint.attachment('first')).toMatchObject({ direction: 'below', role: 'alias' });
    expect(footprint.height).toBe(110);

    const sideCompact = new CardFootprint({ left: 0, right: 0 });
    const left = { ...port('input', 'remote-event'), side: 'left' as const };
    sideCompact.append([left]);
    const leftNode = { ...node, ports: [left], footprint: sideCompact };
    expect(portPoint(leftNode, 'input')).toEqual({ x: leftNode.x, y: leftNode.y + 86 });
  });

  it('retains old sockets and size across reordered enrichment, shared takeoffs and drag', () => {
    const source = card('source', [port('old-b'), port('old-c')], false);
    const peer = card('peer', [port('target', 'local-action')], true, 400, 320);
    const occupied = card('neighbour', [], true, 0, cardHeight(source) + 28);
    const reservedHeight = cardHeight(source);
    const startingSockets = ['old-b', 'old-c'].map(id => portPoint(source, id));
    const late = [port('a-fills-first'), port('a-fills-second'), ...many(20, 'late'), port('published', 'local-event')];
    source.ports = [...late, ...source.ports];
    source.footprint!.append(source.ports);
    expect(cardHeight(source)).toBe(reservedHeight);
    expect(occupied.y - cardHeight(source)).toBe(28);
    expect(['old-b', 'old-c'].map(id => portPoint(source, id))).toEqual(startingSockets);
    expect(source.footprint!.overflowCount('left')).toBe(0);
    expect(source.footprint!.overflowCount('right')).toBe(21);
    expect(portPoint(source, 'late-0')).toEqual(portPoint(source, 'late-1'));
    expect(portPoint(source, 'published').y).toBeGreaterThan(portPoint(source, 'late-0').y);
    expect(portPoint(source, 'published').y).toBeLessThan(source.y + cardHeight(source));

    const edges: FixtureEdge[] = ['late-0', 'late-1'].map(id => ({ id, from: { nodeId: source.id, portId: id }, to: { nodeId: peer.id, portId: 'target' } }));
    const drag = { x: 100, y: 150 };
    const nodes = new Map([[source.id, { ...source, ...drag }], [peer.id, peer]]);
    for (const edge of edges) {
      const route = directCurves(edge, nodes, 'curved');
      expect(route[0]?.start).toEqual(portPoint(source, edge.from.portId, drag));
      expect(route.at(-1)?.end).toEqual(portPoint(peer, 'target'));
    }
  });

  it('previews expansion without mutations, checks live/reserved drag rectangles and restores compact slots explicitly', () => {
    const origin = card('origin', [port('first')], false);
    const late = many(23, 'later');
    origin.ports = [...origin.ports, ...late];
    origin.footprint!.append(late);
    const compactHeight = cardHeight(origin);
    const latePoint = portPoint(origin, 'later-4');
    const proposed = origin.footprint!.resize('expand')!;
    expect(proposed.rows.right).toBe(24);
    expect(proposed.overflowCount('right')).toBe(0);
    const dragOrigin = card('drag-origin:peer', [], true, 0, compactHeight + 28);
    const dragLive = card('peer', [], true, 600, 0);
    expect(canExpandFootprint(origin, proposed, [origin, dragOrigin, dragLive])).toBe(false);
    expect(canExpandFootprint(origin, proposed, [origin, dragLive])).toBe(true);
    expect(cardHeight(origin)).toBe(compactHeight);
    expect(portPoint(origin, 'later-4')).toEqual(latePoint);
    origin.footprint = proposed;
    expect(portPoint(origin, 'later-4')).not.toEqual(latePoint);
    origin.footprint = proposed.resize('compact')!;
    expect(cardHeight(origin)).toBe(compactHeight);
    expect(portPoint(origin, 'later-4')).toEqual(latePoint);
  });

  it.each([0, 1, 16, 17, 244])('allocates a capped window for %i ports', count => {
    const footprint = createCardFootprint(many(count, 'port'), true, 1600);
    expect([...footprint.visible('right')]).toHaveLength(Math.min(16, count));
    expect(footprint.overflowCount('right', 'above')).toBe(0);
    expect(footprint.overflowCount('right', 'below')).toBe(Math.max(0, count - 16));
    footprint.move('right', Number.MAX_SAFE_INTEGER);
    expect(footprint.overflowCount('right', 'above')).toBe(Math.max(0, count - 16));
    expect(footprint.overflowCount('right', 'below')).toBe(0);
    expect(footprint.move('right', Number.MAX_SAFE_INTEGER)).toEqual([]);
    footprint.move('right', -100);
    expect(footprint.start('right')).toBe(0);
  });

  it('reports exactly the ports whose seats change, including rail-to-rail jumps, while retaining the other side', () => {
    const right = Array.from({ length: 244 }, (_, i) => port(`out-${i}`, i % 2 ? 'local-event' : 'remote-action'));
    const left = many(17, 'in', 'local-action');
    const footprint = new CardFootprint({ right: 16, left: 8 });
    footprint.append([...right, ...left]);
    footprint.move('left', 4);
    const before = new Map(right.map(({ id }) => [id, footprint.attachment(id)]));
    const leftBefore = [...footprint.visible('left')];
    expect(footprint.move('right', 124)).toEqual(right.filter(({ id, side }, rank) => {
      const prior = before.get(id)!;
      const next = footprint.attachment(id)!;
      expect(next.side).toBe(side);
      if (rank >= 16 && rank < 124) expect(next).toMatchObject({ direction: 'above' });
      return JSON.stringify(prior) !== JSON.stringify(next);
    }).map(({ id }) => id));
    expect([...footprint.visible('left')]).toEqual(leftBefore);
    expect(footprint.overflowCount('right', 'above', 'local')).toBe(62);
    expect(footprint.overflowCount('right', 'above', 'alias')).toBe(62);
    expect(footprint.overflowCount('right', 'below')).toBe(104);
    const source: FixtureNode = { id: 'source', name: '', width: 218, x: 12, y: 35, ports: right, footprint };
    expect(portPoint(source, 'out-1').y).toBe(source.y + footprint.railTop('above') + overflowSocketOffset('above', 'local'));
    expect(portPoint(source, 'out-243').y).toBe(source.y + footprint.railTop('below') + overflowSocketOffset('below', 'local'));
    expect(portPoint(source, 'out-0').y).toBeGreaterThan(portPoint(source, 'out-1').y);
    expect(footprint.move('right', 125)).toHaveLength(17); // 15 retained seats plus the leaving and entering ranks.
    footprint.append([port('late'), { ...right[126]!, label: 'Exact late label' }]);
    expect(footprint.start('right')).toBe(125);
    expect([...footprint.visible('right')][1]?.label).toBe('Exact late label');
    expect(footprint.overflowCount('right', 'below')).toBe(104);
  });

  it('keeps a late zero-row side on chooser fallback until a safe expansion and preserves the revealed port through resize', () => {
    const footprint = new CardFootprint({ right: 0, left: 4 });
    footprint.append([...many(30, 'left', 'local-action'), ...many(24, 'late')]);
    expect(footprint.canScroll('right')).toBe(false);
    expect(footprint.reveal('late-23')).toEqual([]);
    expect(footprint.attachment('late-23')).toEqual({ side: 'right', direction: 'below', role: 'alias' });
    footprint.reveal('left-29');
    const expanded = footprint.resize('expand', ['left-29', 'late-23'])!;
    expect(expanded.attachment('late-23')).toEqual({ side: 'right', row: 23 });
    expect(expanded.start('left')).toBe(0);
    const compact = expanded.resize('compact', ['left-29', 'late-23'])!;
    expect(compact.attachment('left-29')).toEqual({ side: 'left', row: 3 });
    expect(compact.attachment('late-23')).toEqual({ side: 'right', direction: 'below', role: 'alias' });
    expect(compact.height).toBe(footprint.height);
  });

  it('normalizes pixel, line and page deltas for equal travel with B rows and C windows', () => {
    expect(portWheelStep(7, 0, 12, 0, 'B')).toEqual({ rows: 0, remainder: 7 });
    expect(portWheelStep(1, 1, 12, 9, 'B')).toEqual({ rows: 1, remainder: 1 });
    expect(portWheelStep(-5, 0, 12, 7, 'B')).toEqual({ rows: 0, remainder: 2 });
    expect(portWheelStep(-1, 2, 12, 0, 'B')).toEqual({ rows: -12, remainder: 0 });
    expect(portWheelStep(-1, 2, 12, 0, 'C')).toEqual({ rows: -12, remainder: 0 });
    expect(portWheelStep(24, 0, 12, 0, 'C')).toEqual({ rows: 0, remainder: 24 });
    expect(portWheelStep(264, 0, 12, 24, 'C')).toEqual({ rows: 12, remainder: 0 });
    expect(portWheelStep(264, 0, 12, 24, 'D')).toEqual({ rows: 12, remainder: 0 });
  });
});

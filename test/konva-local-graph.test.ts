import { vi } from 'vitest';
import {
  applyRemoteDiscovery,
  applyRemoteOwnerDelta,
  applyRemoteEnrichmentResult,
  applyRemoteOwnerInspection,
  buildLocalGraph,
  graphInputFromLocalSnapshot,
  localNodeKey,
  prepareRemoteOwnerInspection,
  remoteInspectionSummary,
  setRemoteOwnerState,
  type LocalGraphConflict,
  type LocalSnapshot
} from '../src/experiments/konva-canvas/local-graph';
import { arrangeDisplayedLocalGraph, arrangeLocalGraph, closestFeasibleY, hasReadableLocalConnection, indexLocalGraphGeometry, localCardRectanglesOverlap, localGraphGeometryForPositions, localPortsForNode, placeInitialLocalGraph, placeLocalGraph, scoreLocalArrangement } from '../src/experiments/konva-canvas/local-placement';
import { localCardId, projectLocalGraph } from '../src/experiments/konva-canvas/local-projection';
import { LocalEnrichmentProjection } from '../src/experiments/konva-canvas/local-enrichment-projection';
import { cardHeight, curvePoint, edgeCurve, edgeCurves, portPoint } from '../src/experiments/konva-canvas/fixture';
import { createRemoteEnrichmentReaders, startRemoteEnrichment } from '../src/experiments/konva-canvas/remote-enrichment';
import { proposeSceneArrangementProgressive, type ArrangementSnapshot } from '../src/experiments/konva-canvas/layout-proposal';

const retainedRoutingEnabled = (import.meta as ImportMeta & { env: { VITE_KONVA_ROUTING?: string } }).env.VITE_KONVA_ROUTING !== '0';

function sample(): LocalSnapshot {
  return {
    locals: [
      { name: 'Controller', readState: 'read', actions: [
        { alias: 'Power On', node: 'Projector Left', endpoint: 'Power On' },
        { alias: 'Power On duplicate', node: 'Projector Left', endpoint: 'Power On' },
        { alias: 'self', node: 'Controller', endpoint: 'Loop' },
        { alias: 'incomplete', node: 'Spare' },
        { alias: 'conflict', node: 'Projector Left', endpoint: 'A' },
        { alias: 'conflict', node: 'Projector Left', endpoint: 'B' }
      ], events: [{ alias: 'power state', node: 'Projector Left', endpoint: 'Power State' }] },
      { name: 'Projector Left', readState: 'unread' },
      { name: 'Idle Node', readState: 'read', actions: [], events: [] },
      { name: 'Unread Owner', readState: 'unread' }
    ]
  };
}

describe('local topology graph, layout, and renderer projection', () => {
  it('keeps seven incoming and seven outgoing peers on their Directional sides without splitting', () => {
    const bindings = (side: string) => Array.from({ length: 7 }, (_, i) => ({ alias: `${side}-${i}`, node: `${side} ${i}`, endpoint: 'Run' }));
    const graph = buildLocalGraph({ locals: [{ name: 'Hub', readState: 'read', actions: bindings('Outgoing'), events: bindings('Incoming') }] });
    const viewport = { viewportWidth: 1366, viewportHeight: 768 };
    const directional = placeLocalGraph(graph, { ...viewport, layoutPolicy: 'directional' });
    const hub = [...graph.nodes.values()].find(node => node.name === 'Hub')!;
    const hubX = directional.get(hub.id)!.x;
    const peers = [...graph.nodes.values()].filter(node => node !== hub);
    expect(peers.filter(node => directional.get(node.id)!.x < hubX)).toHaveLength(7);
    expect(peers.filter(node => directional.get(node.id)!.x > hubX)).toHaveLength(7);
    for (const layoutPolicy of ['automatic', 'balanced'] as const) {
      const onBalanceApplied = vi.fn();
      expect(placeLocalGraph(graph, { ...viewport, layoutPolicy, onBalanceApplied })).toEqual(directional);
      expect(onBalanceApplied).not.toHaveBeenCalled();
    }
  });

  it('splits a 24-peer rank at contiguous hub-port breaks, not peer-name or insertion order', () => {
    const actions = Array.from({ length: 24 }, (_, i) => ({ alias: `port-${String(i).padStart(2, '0')}`,
      node: `Peer ${String((i * 7 + 5) % 24).padStart(2, '0')}`, endpoint: 'Run' }));
    const graph = buildLocalGraph({ locals: [{ name: 'Hub', readState: 'read', actions: [...actions].reverse() }] });
    const viewport = { viewportWidth: 1366, viewportHeight: 768 };
    const directional = placeLocalGraph(graph, { ...viewport, layoutPolicy: 'directional' });
    const onBalanceApplied = vi.fn();
    expect(placeLocalGraph(graph, { ...viewport, layoutPolicy: 'balanced', balanceCandidateColumns: 1, onBalanceApplied })).toEqual(directional);
    expect(onBalanceApplied).not.toHaveBeenCalled();
    const placement = placeLocalGraph(graph, { ...viewport, layoutPolicy: 'automatic', onBalanceApplied });
    expect(onBalanceApplied).toHaveBeenCalledOnce();
    const peers = [...graph.nodes.values()].filter(node => node.name !== 'Hub');
    const namesByColumn = [...new Set(peers.map(node => placement.get(node.id)!.x))].sort((a, b) => a - b).map(x => peers
      .filter(node => placement.get(node.id)!.x === x).sort((a, b) => placement.get(a.id)!.y - placement.get(b.id)!.y).map(node => node.name));
    const expected = [0, 8, 16].map(start => actions.slice(start, start + 8).map(action => action.node));
    // The legacy cubic bypass repair may move cards vertically, but it must
    // not change their port-ordered subcolumn membership.
    expect(namesByColumn.map(names => new Set(names))).toEqual(expected.map(names => new Set(names)));
    if (retainedRoutingEnabled) expect(namesByColumn).toEqual(expected);
    const reversed = { ...graph, connections: new Map([...graph.connections].reverse()) };
    expect(placeLocalGraph(reversed, { ...viewport, layoutPolicy: 'automatic' })).toEqual(placement);
  });

  it.each([false, true])('splits only the oversized side of a mixed 24-peer star (incoming: %s)', largeIncoming => {
    const peers = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => ({
      alias: `${prefix}-${String(i).padStart(2, '0')}`, node: `${prefix} ${i}`, endpoint: 'Run'
    }));
    const graph = buildLocalGraph({ locals: [{ name: 'Hub', readState: 'read',
      actions: peers('Outgoing', largeIncoming ? 7 : 17), events: peers('Incoming', largeIncoming ? 17 : 7)
    }] });
    const rowGap = 28;
    const placement = placeLocalGraph(graph, { viewportWidth: 1366, viewportHeight: 768, layoutPolicy: 'automatic', rowGap });
    const x = (name: string) => [...graph.nodes.values()].filter(node => node.name.startsWith(name)).map(node => placement.get(node.id)!.x);
    const hub = x('Hub')[0]!, incoming = x('Incoming'), outgoing = x('Outgoing');
    expect(incoming.every(col => col < hub)).toBe(true);
    expect(outgoing.every(col => col > hub)).toBe(true);
    expect(new Set(incoming).size).toBe(largeIncoming ? 3 : 1);
    expect(new Set(outgoing).size).toBe(largeIncoming ? 1 : 3);
    const geometry = indexLocalGraphGeometry(graph, 768);
    const bounds = [...placement].map(([id, point]) => ({ ...point, height: geometry.heightsByNode.get(id)! }));
    const hubBounds = bounds.find(card => card.x === hub)!;
    const fan = bounds.filter(card => card.x !== hub);
    // Legacy bypass repair can shift individual peers; centering uses the
    // original packed fan span, starting at y=0 in this single component.
    const top = retainedRoutingEnabled ? Math.min(...fan.map(card => card.y)) : 0;
    const bottom = retainedRoutingEnabled ? Math.max(...fan.map(card => card.y + card.height)) : Math.max(
      ...[...new Set(fan.map(card => card.x))].map(x => fan.filter(card => card.x === x).reduce((sum, card) => sum + card.height + rowGap, -rowGap))
    );
    expect(hubBounds.y + hubBounds.height / 2).toBeCloseTo((top + bottom) / 2);
  });

  it.each([6, 24, 100])('adaptively balances %i-peer stars with bounded contiguous columns', count => {
    const graph = buildLocalGraph({ locals: [{ name: 'Hub', readState: 'read', actions: Array.from({ length: count }, (_, index) => ({
      alias: `peer-${String(index).padStart(3, '0')}`, node: `Peer ${index}`, endpoint: 'Run'
    })) }] });
    const automatic = placeLocalGraph(graph, { viewportWidth: 1366, viewportHeight: 768, layoutPolicy: 'automatic' });
    const directional = placeLocalGraph(graph, { viewportWidth: 1366, viewportHeight: 768, layoutPolicy: 'directional' });
    const geometry = indexLocalGraphGeometry(graph, 768);
    const peerXs = new Set([...graph.nodes.values()].filter(node => node.name.startsWith('Peer')).map(node => automatic.get(node.id)!.x));
    const peerSpan = (positions: ReadonlyMap<string, { x: number; y: number }>) => {
      const peers = [...graph.nodes.values()].filter(node => node.name.startsWith('Peer'));
      return Math.max(...peers.map(node => positions.get(node.id)!.y + geometry.heightsByNode.get(node.id)!)) -
        Math.min(...peers.map(node => positions.get(node.id)!.y));
    };
    if (count === 6) {
      expect(peerXs.size).toBe(1);
      expect(peerSpan(automatic)).toBe(peerSpan(directional));
    } else {
      expect(peerXs.size).toBe(count === 24 ? 3 : 8);
      expect(peerSpan(automatic)).toBeLessThan(peerSpan(directional) * .5);
      expect(Math.max(...peerXs) - Math.min(...peerXs)).toBeLessThan(3_000);
    }
    expect(placeLocalGraph(graph, { viewportWidth: 1366, viewportHeight: 768, layoutPolicy: 'automatic' })).toEqual(automatic);
    const portrait = placeLocalGraph(graph, { viewportWidth: 390, viewportHeight: 844, layoutPolicy: 'automatic' });
    const portraitXs = new Set([...graph.nodes.values()].filter(node => node.name.startsWith('Peer')).map(node => portrait.get(node.id)!.x));
    expect(portraitXs.size).toBe(count === 6 ? 1 : count === 24 ? 3 : 8);
  });

  it('yields between bounded Arrange candidates and stops stale work after cancellation', async () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Hub', readState: 'read', actions: Array.from({ length: 24 }, (_, index) => ({
      alias: `peer-${index}`, node: `Peer ${index}`, endpoint: 'Run'
    })) }] });
    const positions = placeLocalGraph(graph, { viewportWidth: 1366, viewportHeight: 768 });
    const projection = projectLocalGraph(graph, positions);
    const snapshot: ArrangementSnapshot = { cards: projection.nodes, pinned: new Set(), modes: new Map(), inspectedPorts: new Map(), graph,
      reservations: [], viewportWidth: 1366, viewportHeight: 768, generation: 1, signature: 'progressive-test' };
    const controller = new AbortController();
    let currentChecks = 0;
    const pending = proposeSceneArrangementProgressive(snapshot, 'automatic', controller.signal, () => { currentChecks += 1; return true; });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    controller.abort();
    expect(await pending).toBeUndefined();
    expect(currentChecks).toBeGreaterThan(2);
  });

  it.each([false, true])('balances the committed Directional 24-peer star and is a no-op on repeat (pinned: %s)', async pinHub => {
    const graph = buildLocalGraph({ locals: [{ name: 'Hub', readState: 'read', actions: Array.from({ length: 24 }, (_, index) => ({
      alias: `peer-${String(index).padStart(3, '0')}`, node: `Peer ${String(index).padStart(3, '0')}`, endpoint: 'Run'
    })) }] });
    const viewport = { viewportWidth: 1366, viewportHeight: 768 };
    const projection = projectLocalGraph(graph, placeLocalGraph(graph, { ...viewport, layoutPolicy: 'directional' }));
    const hub = projection.nodes.find(card => card.name === 'Hub')!;
    const pinned = new Set(pinHub ? [hub.id] : []);
    const cards = projection.nodes.map(card => pinHub && card === hub ? { ...card, x: card.x + 32, y: card.y + 19 } : card);
    const snapshot: ArrangementSnapshot = { cards, pinned, modes: new Map(), inspectedPorts: new Map(), graph,
      reservations: [], ...viewport, generation: 1, signature: 'progressive-star' };
    const run = (current = snapshot) => proposeSceneArrangementProgressive(current, 'balanced', new AbortController().signal);
    const first = await run();
    const second = await run();
    expect(first).toBeDefined();
    expect(second?.replay.after).toEqual(first?.replay.after);
    const span = (cards: { y: number; height: number }[]) => {
      return Math.max(...cards.map(card => card.y + card.height)) - Math.min(...cards.map(card => card.y));
    };
    expect(span([...first!.replay.after.values()])).toBeLessThanOrEqual(span([...first!.replay.before.values()]) * .5);
    if (pinHub) {
      expect(first!.positions.has(hub.id)).toBe(false);
      expect(first!.replay.after.get(hub.id)).toEqual(first!.replay.before.get(hub.id));
    }
    const committed = snapshot.cards.map(card => ({ ...card, ...first!.positions.get(card.id) }));
    expect(await run({ ...snapshot, cards: committed })).toBeUndefined();
  });

  it.each([{ viewportWidth: 1366, viewportHeight: 768 }, { viewportWidth: 390, viewportHeight: 844 }])(
    'keeps a pin stable and proves mixed wide/portrait Arrange has no card or reservation occlusion ($viewportWidth×$viewportHeight)', viewport => {
      const branches = Array.from({ length: 18 }, (_, index) => `Branch ${String(index).padStart(2, '0')}`);
      const graph = buildLocalGraph({ locals: [
        { name: 'Hub', readState: 'read', actions: branches.map(name => ({ alias: `to ${name}`, node: name, endpoint: 'In' })) },
        ...branches.flatMap((name, index) => {
          const actions = [{ alias: 'leaf', node: `Leaf ${String(index).padStart(2, '0')}`, endpoint: 'Run' },
            ...(index === 0 ? Array.from({ length: 12 }, (_, port) => ({ alias: `wide-${port}`, node: `Remote ${port}`, endpoint: 'Run' })) : [])];
          return [{ name, readState: 'read' as const, actions }, { name: `Leaf ${String(index).padStart(2, '0')}`, readState: 'read' as const }];
        })
      ] });
      const base = placeLocalGraph(graph, { ...viewport, layoutPolicy: 'directional' });
      const projected = projectLocalGraph(graph, base);
      const current = new Map(projected.nodes.map(card => [card.id, { x: card.x, y: card.y }]));
      const pin = projected.nodes.find(card => card.name === 'Branch 00')!;
      const pinPoint = { x: 5000, y: 4000 };
      current.set(pin.id, pinPoint);
      const footprints = new Map(projected.nodes.map(card => [card.id, { width: card.width, height: cardHeight(card) }]));
      const blocked = projected.nodes.find(card => card.name === 'Leaf 00')!;
      const reservation = { id: 'external-pin-occupancy', x: blocked.x, y: blocked.y, width: blocked.width, height: cardHeight(blocked) };
      const arranged = arrangeDisplayedLocalGraph(graph, current, new Set([pin.id]), footprints,
        { ...viewport, layoutPolicy: 'automatic' }, [reservation]);
      const final = new Map(current);
      for (const [id, point] of arranged) final.set(id, point);
      expect(final.get(pin.id)).toEqual(pinPoint);
      const rectangles = projected.nodes.map(card => ({ id: card.id, ...final.get(card.id)!, ...footprints.get(card.id)! }));
      for (let i = 0; i < rectangles.length; i += 1) for (let j = i + 1; j < rectangles.length; j += 1) {
        expect(localCardRectanglesOverlap(rectangles[i]!, rectangles[j]!)).toBe(false);
      }
      expect(rectangles.every(rectangle => !localCardRectanglesOverlap(rectangle, reservation))).toBe(true);
    });

  it('retains local title path evidence only for unique usable snapshot owners', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Touch Panel', readState: 'read' },
      { name: 'Canonical Owner', readState: 'read' },
      { name: 'Canonical Owner ()', readState: 'read' },
      { name: '!!!', readState: 'read' }
    ] });
    const projection = projectLocalGraph(graph, placeLocalGraph(graph));
    const local = (name: string) => projection.nodes.find((node) => node.origin === 'local' && node.name === name)!;

    expect(local('Touch Panel').localPathName).toBe('Touch Panel');
    expect(local('Canonical Owner').localPathName).toBeUndefined();
    expect(local('!!!').localPathName).toBeUndefined();

    const snapshotGraph = buildLocalGraph(graphInputFromLocalSnapshot({ owners: [
      { key: 'CanonicalOwner', name: 'Canonical Owner', localPathName: null, status: 'unread', reason: 'ambiguous' },
      { key: null, name: '!!!', localPathName: null, status: 'unread', reason: 'unaddressable' }
    ] }));
    expect([...snapshotGraph.nodes.values()].every((node) => node.localPathName === undefined)).toBe(true);
  });

  it('chooses the nearest free gap between occupied wire bands', () => {
    expect(closestFeasibleY(38, [{ start: 0, end: 40 }, { start: 80, end: 120 }])).toBe(41);
  });

  it('shelf-wraps disconnected components and detects a readable local configured pair', () => {
    const graph = buildLocalGraph({ locals: Array.from({ length: 3 }, (_, index) => ({
      name: `Local ${index}`, readState: 'read' as const,
      actions: [{ alias: 'next', node: `Peer ${index}`, endpoint: 'Run' }]
    })) });
    const positions = placeLocalGraph(graph, { viewportWidth: 450, viewportHeight: 900 });
    const groups = Array.from({ length: 3 }, (_, index) => {
      const local = [...graph.nodes.values()].find(({ name }) => name === `Local ${index}`)!;
      const peer = [...graph.nodes.values()].find(({ name }) => name === `Peer ${index}`)!;
      return { local: positions.get(local.id)!, peer: positions.get(peer.id)! };
    });
    expect(groups[0]!.local.y).toBe(0);
    expect(groups.slice(1).some(({ local }) => local.y > 0)).toBe(true);
    expect(hasReadableLocalConnection(graph, { width: 1366, height: 768 })).toBe(true);
    expect(hasReadableLocalConnection(graph, { width: 220, height: 768 })).toBe(false);
    const densePair = buildLocalGraph({ locals: [{ name: 'Owner', readState: 'read', actions: Array.from({ length: 12 }, (_, index) => ({
      alias: `alias-${index}`, node: 'Peer', endpoint: `endpoint-${index}`
    })) }] });
    expect(hasReadableLocalConnection(densePair, { width: 1366, height: 768 })).toBe(true);
    expect(hasReadableLocalConnection(densePair, { width: 960, height: 600 })).toBe(true);
    // Only the legacy 150-unit corridor fits at this width.
    expect(hasReadableLocalConnection(densePair, { width: 250, height: 2000 })).toBe(!retainedRoutingEnabled);
    expect(hasReadableLocalConnection(buildLocalGraph({ locals: [{ name: 'Empty', readState: 'read' }] }), { width: 1366, height: 768 })).toBe(false);
  });

  it.skipIf(!retainedRoutingEnabled)('uses bounded overflow socket rows and honors explicit column gaps', () => {
    const actions = Array.from({ length: 20 }, (_, index) => ({ alias: `action-${String(index).padStart(2, '0')}`,
      node: 'Peer', endpoint: `endpoint-${String(index).padStart(2, '0')}` }));
    const graph = buildLocalGraph({ locals: [{ name: 'Owner', readState: 'read', actions }, { name: 'Peer', readState: 'read' }] });
    const peer = [...graph.nodes.values()].find(node => node.name === 'Peer')!;
    const owner = [...graph.nodes.values()].find(node => node.name === 'Owner')!;
    const geometry = indexLocalGraphGeometry(graph, 768);
    const offsets = (geometry.portsByNode.get(owner.id) ?? []).map(port => geometry.socketOffsetsByPort!.get(port.id)!);
    expect(Math.max(...offsets)).toBe(462);
    const target = peer;
    expect(placeLocalGraph(graph, { columnGap: 80, viewportHeight: 768 }).get(target.id)!.x -
      placeLocalGraph(graph, { columnGap: 80, viewportHeight: 768 }).get(owner.id)!.x - 218).toBe(80);
    expect(placeLocalGraph(graph, { columnGap: 300, viewportHeight: 768 }).get(target.id)!.x -
      placeLocalGraph(graph, { columnGap: 300, viewportHeight: 768 }).get(owner.id)!.x - 218).toBe(300);

    const aligned = buildLocalGraph({ locals: [{ name: 'Source', readState: 'read', actions: ['a', 'b', 'c'].map(alias =>
      ({ alias, node: 'Target', endpoint: alias })) }] });
    const xs = [...placeLocalGraph(aligned, { viewportHeight: 768 }).values()].map(point => point.x);
    expect(Math.max(...xs) - Math.min(...xs) - 218).toBe(150);

    const competing = buildLocalGraph({ locals: [{ name: 'Source', readState: 'read', actions: [
      { alias: 'a', node: 'Target', endpoint: 'z' }, { alias: 'b', node: 'Target', endpoint: 'a' }
    ] }] });
    const source = [...competing.nodes.values()].find(node => node.name === 'Source')!;
    const competingPeer = [...competing.nodes.values()].find(node => node.name === 'Target')!;
    const proposed = placeLocalGraph(competing, { viewportHeight: 768 });
    const demanded = proposed.get(competingPeer.id)!.x - proposed.get(source.id)!.x - 218;
    expect(demanded).toBeGreaterThan(150);
    const current = new Map([...proposed].map(([id, point]) => [id, point]));
    const arranged = arrangeLocalGraph(competing, current, new Set([source.id]), { viewportHeight: 768 });
    expect(arranged.get(competingPeer.id)!.x - current.get(source.id)!.x - 218).toBeGreaterThanOrEqual(demanded);
    // A clear same-column baseline has no crossings and can be retained;
    // an overlapping one has the same score but must be repaired.
    current.set(competingPeer.id, { x: 0, y: 400 });
    expect(arrangeLocalGraph(competing, current, new Set([source.id]), { viewportHeight: 768 }).size).toBe(0);
    current.set(competingPeer.id, current.get(source.id)!);
    const repaired = arrangeLocalGraph(competing, current, new Set([source.id]), { viewportHeight: 768 });
    expect(repaired.get(competingPeer.id)).toEqual(proposed.get(competingPeer.id));
  });

  it.skipIf(!retainedRoutingEnabled)('moves an auto peer past a pinned peer without moving either pin', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'A', readState: 'read', actions: [
      { alias: 'first', node: 'C', endpoint: 'Run' }, { alias: 'second', node: 'B', endpoint: 'Run' }
    ] }] });
    const ids = new Map([...graph.nodes.values()].map(node => [node.name, node.id]));
    const a = ids.get('A')!, b = ids.get('B')!, c = ids.get('C')!;
    const current = new Map([[a, { x: 0, y: 0 }], [b, { x: 404, y: 0 }], [c, { x: 404, y: 164 }]]);
    const geometry = indexLocalGraphGeometry(graph, 768);
    expect(scoreLocalArrangement(graph, current, geometry).crossings).toBe(1);
    const arranged = arrangeLocalGraph(graph, current, new Set([a, c]), { viewportHeight: 768 }, geometry);
    expect([...arranged.keys()]).toEqual([b]);
    expect(arranged.get(b)!.y).toBeGreaterThan(164);
    expect(scoreLocalArrangement(graph, new Map([...current, ...arranged]), geometry).crossings).toBe(0);
  });

  it.skipIf(!retainedRoutingEnabled)('settles the inverted three-card link order and keeps an eight-peer fan crossing-free', () => {
    const three = buildLocalGraph({ locals: [
      { name: 'A source', readState: 'read', actions: [{ alias: 'first', node: 'B hub', endpoint: 'z-last' }] },
      { name: 'C source', readState: 'read', actions: [{ alias: 'second', node: 'B hub', endpoint: 'a-first' }] },
      { name: 'B hub', readState: 'read' }
    ] });
    const threeGeometry = indexLocalGraphGeometry(three, 768);
    const threePoints = placeLocalGraph(three, { viewportHeight: 768 });
    const threeScore = scoreLocalArrangement(three, threePoints, threeGeometry);
    expect(threeScore.crossings).toBe(0);
    const reversed = { ...three, connections: new Map([...three.connections].map(([id, connection]) =>
      [id, { ...connection, fromPortId: connection.toPortId, toPortId: connection.fromPortId }])) };
    expect(scoreLocalArrangement(reversed, threePoints, threeGeometry).crossings).toBe(threeScore.crossings);

    const star = buildLocalGraph({ locals: [{ name: 'Hub', readState: 'read', actions: Array.from({ length: 8 }, (_, index) => ({
      alias: `action-${String(index).padStart(2, '0')}`, node: `Peer ${index}`, endpoint: 'Run'
    })) }] });
    const starGeometry = indexLocalGraphGeometry(star, 768);
    const starPoints = placeLocalGraph(star, { viewportHeight: 768 });
    expect(scoreLocalArrangement(star, starPoints, starGeometry).crossings).toBe(0);
  });

  it.skipIf(!retainedRoutingEnabled)('keeps the baseline crossing score when outer A/C cards are pinned around B', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'A source', readState: 'read', actions: [{ alias: 'first', node: 'B hub', endpoint: 'a-first' }] },
      { name: 'C source', readState: 'read', actions: [{ alias: 'second', node: 'B hub', endpoint: 'z-last' }] },
      { name: 'B hub', readState: 'read' }
    ] });
    const byName = new Map([...graph.nodes.values()].map(node => [node.name, node.id]));
    const a = byName.get('A source')!, b = byName.get('B hub')!, c = byName.get('C source')!;
    const current = new Map([[a, { x: 0, y: 0 }], [b, { x: 800, y: 100 }], [c, { x: 0, y: 300 }]]);
    const geometry = indexLocalGraphGeometry(graph, 768);
    const before = scoreLocalArrangement(graph, current, geometry);
    const arranged = arrangeLocalGraph(graph, current, new Set([a, c]), { viewportWidth: 1366, viewportHeight: 768 }, geometry);
    const final = new Map([...current, ...arranged]);
    expect(arranged.get(a)).toBeUndefined();
    expect(arranged.get(c)).toBeUndefined();
    expect(final.get(a)).toEqual(current.get(a));
    expect(final.get(c)).toEqual(current.get(c));
    expect(scoreLocalArrangement(graph, final, geometry).crossings).toBeLessThanOrEqual(before.crossings);
  });

  it('returns one coherent fitted local-group target with the initial membership and positions', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Readable owner', readState: 'read', actions: [{ alias: 'next', node: 'Readable peer', endpoint: 'Run' }] },
      { name: 'Disconnected owner', readState: 'read' }
    ] });
    const initial = placeInitialLocalGraph(graph, { width: 1366, height: 768 });
    expect(initial.membership.shown.size).toBe(graph.nodes.size);
    expect(initial.graph.nodes.size).toBe(graph.nodes.size);
    expect(initial.initialGroup?.nodeIds.map((id) => initial.graph.nodes.get(id)?.origin)).toContain('local');
    expect(initial.initialGroup?.scale).toBeGreaterThanOrEqual(0.35);
    expect(initial.initialGroup?.center.x).toBeGreaterThan(0);
    expect(initial.initialGroup?.bounds.width).toBeGreaterThan(0);
  });

  it('keeps 180 clearance between independently connected components around a pin', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner A', readState: 'read', actions: [{ alias: 'next', node: 'Peer A', endpoint: 'Run' }] },
      { name: 'Owner B', readState: 'read', actions: [{ alias: 'next', node: 'Peer B', endpoint: 'Run' }] }
    ] });
    const ids = [...graph.nodes.keys()].sort();
    const fixed = ids[0]!;
    const current = new Map(ids.map((id) => [id, { x: 0, y: 0 }]));
    current.set(fixed, { x: 100, y: 100 });
    const proposed = arrangeLocalGraph(graph, current, new Set([fixed]), {}, indexLocalGraphGeometry(graph), new Map([[fixed, { width: 460, height: 520 }]]));
    expect(proposed).not.toHaveProperty(fixed);
    const point = proposed.get(ids[1]!)!;
    expect(point.x >= 100 + 460 + 180 || point.x + 120 + 180 <= 100 || point.y >= 100 + 520 + 180 || point.y + 90 + 180 <= 100).toBe(true);
  });

  it('preserves component column alignment and uses 150-unit same-component clearance with actual footprints', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner', readState: 'read', actions: [{ alias: 'next', node: 'Peer', endpoint: 'Run' }] },
      { name: 'Peer', readState: 'read' }
    ] });
    const ids = new Map([...graph.nodes.keys()].map((id) => [localCardId(id), id]));
    const owner = localCardId([...graph.nodes.values()].find(({ name }) => name === 'Owner')!.id);
    const peer = localCardId([...graph.nodes.values()].find(({ name }) => name === 'Peer')!.id);
    const footprint = { width: 218, height: 520 };
    const current = new Map([[owner, { x: 10_000, y: 700 }], [peer, { x: 0, y: 0 }]]);
    const footprints = new Map([...ids.keys()].map((id) => [id, footprint]));
    const arrange = (positions: ReadonlyMap<string, { x: number; y: number }>) => arrangeDisplayedLocalGraph(
      graph, positions, new Set([owner]), footprints, { viewportWidth: 1366, viewportHeight: 768 });
    const first = arrange(current);
    expect(first.get(owner)).toBeUndefined();
    expect(first.get(peer)).toEqual({ x: 10_368, y: 700 });
    expect(first.get(peer)!.x - current.get(owner)!.x - footprint.width).toBe(150);
    const repeated = arrange(new Map([...current, ...first]));
    expect(repeated).toEqual(first);
  });

  it('scores the final arranged socket coordinates after pin clearance using mounted offsets', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner', readState: 'read', actions: [{ alias: 'next', node: 'Peer', endpoint: 'Run' }] },
      { name: 'Peer', readState: 'read' }
    ] });
    const connection = [...graph.connections.values()][0]!;
    const from = graph.ports.get(connection.fromPortId)!;
    const to = graph.ports.get(connection.toPortId)!;
    const geometry = indexLocalGraphGeometry(graph);
    const actualOffsets = new Map([[from.id, 137.25], [to.id, 91.5]]);
    const current = new Map([...graph.nodes.keys()].map(id => [id, { x: 0, y: 0 }]));
    const owner = graph.nodes.get(from.nodeId)!;
    current.set(owner.id, { x: 10_000, y: 300 });
    const footprints = new Map([...graph.nodes.keys()].map(id => [id, { width: 218, height: 112 }]));
    const arranged = arrangeLocalGraph(graph, current, new Set([owner.id]), {}, { ...geometry, socketOffsetsByPort: actualOffsets }, footprints);
    const finalPositions = new Map([...current, ...arranged]);
    const score = scoreLocalArrangement(graph, finalPositions, { ...geometry, socketOffsetsByPort: actualOffsets });
    expect(arranged.get(to.nodeId)).toBeDefined();
    expect(finalPositions.get(owner.id)).toEqual({ x: 10_000, y: 300 });
    expect(score.span).toBe(45.75);
  });

  it('keeps 180 clearance from saved reservations belonging to other components', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner', readState: 'read', actions: [{ alias: 'next', node: 'Peer', endpoint: 'Run' }] },
      { name: 'Peer', readState: 'read' }
    ] });
    const ids = new Map([...graph.nodes.keys()].map((id) => [localCardId(id), id]));
    const owner = localCardId([...graph.nodes.values()].find(({ name }) => name === 'Owner')!.id);
    const peer = localCardId([...graph.nodes.values()].find(({ name }) => name === 'Peer')!.id);
    const footprint = { width: 218, height: 520 };
    const current = new Map([[owner, { x: 10_000, y: 700 }], [peer, { x: 0, y: 0 }]]);
    const arranged = arrangeDisplayedLocalGraph(graph, current, new Set([owner]),
      new Map([...ids.keys()].map((id) => [id, footprint])), { viewportWidth: 1366, viewportHeight: 768 },
      [{ id: 'reserved-component-card', x: 10_368, y: 700, ...footprint }]);
    const point = arranged.get(peer)!;
    expect(point.x >= 10_368 + footprint.width + 180 || point.x + footprint.width + 180 <= 10_368 ||
      point.y >= 700 + footprint.height + 180 || point.y + footprint.height + 180 <= 700).toBe(true);
  });

  it('clears a reservation in the preferred column without escaping past distant reservations', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner', readState: 'read', actions: [{ alias: 'next', node: 'Peer', endpoint: 'Run' }] },
      { name: 'Peer', readState: 'read' }
    ] });
    const [owner, peer] = [...graph.nodes.keys()].sort();
    const footprint = { width: 218, height: 112 };
    const footprints = new Map([...graph.nodes.keys()].map(id => [id, footprint]));
    const current = new Map([[owner!, { x: 0, y: 0 }], [peer!, { x: 368, y: 0 }]]);
    const reservations = [[368, 0], [-10_000, 0], [10_000, 0], [0, -10_000], [0, 10_000]]
      .map(([x, y], index) => ({ id: `saved-${index}`, x: x!, y: y!, ...footprint }));
    const arrange = (obstacles: typeof reservations, positions = current) =>
      arrangeLocalGraph(graph, positions, new Set([owner!]), {}, indexLocalGraphGeometry(graph), footprints, obstacles);
    const arranged = arrange(reservations);
    expect(arranged.has(owner!)).toBe(false);
    expect(arranged.get(peer!)?.x).toBe(368);
    expect(Math.abs(arranged.get(peer!)!.y)).toBe(112 + 180);
    expect(arrange([...reservations].reverse(), new Map([...current, ...arranged]))).toEqual(arranged);
  });

  it('uses the actual widths of automatic cards to lay out a three-column chain', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'A', readState: 'read', actions: [{ alias: 'next', node: 'B', endpoint: 'Run' }] },
      { name: 'B', readState: 'read', actions: [{ alias: 'next', node: 'C', endpoint: 'Run' }] },
      { name: 'C', readState: 'read' }
    ] });
    const ids = [...graph.nodes.keys()].sort();
    const footprints = new Map(ids.map(id => [id, { width: 500, height: 112 }]));
    const arranged = arrangeLocalGraph(graph, placeLocalGraph(graph), new Set(), {}, indexLocalGraphGeometry(graph), footprints);
    expect(ids.map(id => arranged.get(id))).toEqual([{ x: 0, y: 0 }, { x: 650, y: 0 }, { x: 1_300, y: 0 }]);
  });

  it('clears an off-layout pin without moving either of two overlapping pins', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'A', readState: 'read', actions: [{ alias: 'next', node: 'B', endpoint: 'Run' }] },
      { name: 'B', readState: 'read', actions: [{ alias: 'next', node: 'C', endpoint: 'Run' }] },
      { name: 'C', readState: 'read' }
    ] });
    const [a, b, c] = [...graph.nodes.keys()].sort();
    const pin = { x: 0, y: 0 };
    const current = new Map([[a!, pin], [b!, { x: 368, y: 0 }], [c!, pin]]);
    const footprints = new Map([[a!, { width: 218, height: 112 }], [b!, { width: 218, height: 112 }], [c!, { width: 400, height: 112 }]]);
    const arranged = arrangeLocalGraph(graph, current, new Set([a!, c!]), {}, indexLocalGraphGeometry(graph), footprints);
    expect(arranged).toEqual(new Map([[b!, { x: 368, y: -140 }]]));
    expect([current.get(a!), current.get(c!)]).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }]);
  });

  it('moves a large isolated inventory grid as one block around a reservation', () => {
    const graph = buildLocalGraph({ locals: Array.from({ length: 4 }, (_, index) => ({ name: `Idle ${index}`, readState: 'read' as const })) });
    const geometry = indexLocalGraphGeometry(graph);
    const actualGeometry = { ...geometry, heightsByNode: new Map([...geometry.heightsByNode.keys()].map(id => [id, 112])) };
    const logical = placeLocalGraph(graph, {}, actualGeometry);
    const current = new Map([...logical].map(([id, point]) => [localCardId(id), point]));
    const first = [...current.entries()][0]!;
    const reservation = { id: 'reserved-isolated', x: first[1].x, y: first[1].y, width: 218, height: 112 };
    const footprints = new Map([...current.keys()].map(id => [id, { width: 218, height: 112 }]));
    const arranged = arrangeDisplayedLocalGraph(graph, current, new Set(), footprints, {}, [reservation]);
    const deltas = [...arranged].map(([id, point]) => {
      const before = current.get(id)!;
      return [point.x - before.x, point.y - before.y];
    });
    expect(new Set(deltas.map(([x, y]) => `${x},${y}`)).size).toBe(1);
    for (const [id, point] of arranged) {
      const width = footprints.get(id)!.width;
      const height = footprints.get(id)!.height;
      expect(point.x + width <= reservation.x - 180 || reservation.x + reservation.width + 180 <= point.x ||
        point.y + height <= reservation.y - 180 || reservation.y + reservation.height + 180 <= point.y).toBe(true);
    }
  });

  it.each([[9, 150_000], [42, 150_000], [42, 0]] as const)('moves a %i-peer hub fan pinned at y=%i clear of 1,200 saved reservations as a block', (count, hubY) => {
    const graph = buildLocalGraph({ locals: [
      { name: 'ZHub', readState: 'read', actions: Array.from({ length: count }, (_, index) => ({ alias: `A${index}`, node: `A${String(index).padStart(2, '0')}`, endpoint: 'Run' })) },
      ...Array.from({ length: count }, (_, index) => ({ name: `A${String(index).padStart(2, '0')}`, readState: 'read' as const }))
    ] });
    const cards = new Map([...graph.nodes.keys()].map(id => [localCardId(id), id]));
    const hub = localCardId([...graph.nodes.values()].find(({ name }) => name === 'ZHub')!.id);
    const canonical = placeLocalGraph(graph);
    const current = new Map([...cards].map(([card, logical]) => [card, canonical.get(logical)!]));
    current.set(hub, { x: 0, y: hubY });
    const reservations = Array.from({ length: 1_200 }, (_, index) => {
      const position = hubY === 0 && index > 0 ? { x: index % 2 ? 10_000 : -10_000, y: 250 * (index - 600) }
        : { x: 368, y: hubY - 250 * index };
      return { id: `saved-${index}`, ...position, width: 218, height: 112 };
    });
    const footprints = new Map([...cards.keys()].map(id => [id, { width: 218, height: 112 }]));
    const arranged = arrangeDisplayedLocalGraph(graph, current, new Set([hub]), footprints, {}, reservations);
    expect(arranged.size).toBe(count);
    expect(arranged.has(hub)).toBe(false);
    expect([...arranged.values()].every(point => Math.abs(point.x) <= 1_000_000 && Math.abs(point.y) <= 1_000_000)).toBe(true);
    expect(new Set([...arranged.values()].map(point => point.x)).size).toBe(1);
    if (hubY === 0) expect([...arranged.values()][0]!.x).toBe(766);
    const rows = [...arranged.values()].map(point => point.y).sort((a, b) => a - b);
    expect(rows.slice(1).every((y, index) => y - rows[index]! === 112 + 28)).toBe(true);
    for (const [id, point] of arranged) {
      const footprint = footprints.get(id)!;
      expect(reservations.every(other => point.x + footprint.width + 180 <= other.x || other.x + other.width + 180 <= point.x ||
        point.y + footprint.height + 180 <= other.y || other.y + other.height + 180 <= point.y)).toBe(true);
    }
  });

  function bypassGraph() {
    const target = (...names: string[]) => names.map((node, index) => ({ alias: `to ${node} ${index}`, node, endpoint: 'Run' }));
    return buildLocalGraph({ locals: [
      { name: 'N1', readState: 'read', actions: target('N2', 'N8') },
      { name: 'N2', readState: 'read', actions: target('N6') },
      { name: 'N3', readState: 'read', actions: target('N4', 'N1', 'N6') },
      { name: 'N5', readState: 'read', actions: target('N6') },
      { name: 'N7', readState: 'read', actions: target('N0', 'N1', 'N5') },
      ...['N0', 'N4', 'N6', 'N8'].map(name => ({ name, readState: 'read' as const }))
    ] });
  }

  it.skipIf(retainedRoutingEnabled)('keeps the bypass layout settled when a second card is pinned in place after a fractional Arrange', () => {
    const graph = bypassGraph();
    const options = { viewportWidth: 1366, viewportHeight: 768 };
    const current = placeLocalGraph(graph, options);
    const nodeId = (name: string) => [...graph.nodes.values()].find(node => node.name === name)!.id;
    const n7 = nodeId('N7');
    const n6 = nodeId('N6');
    current.set(n7, { x: 0.1, y: 0.2 });
    const first = arrangeLocalGraph(graph, current, new Set([n7]), options);
    const settled = new Map([...current, ...first]);
    // N6 sorts before N7, so it now defines the translation back to the base layout.
    const again = arrangeLocalGraph(graph, settled, new Set([n7, n6]), options);
    expect(again.size).toBe(7);
    expect(again.has(n6) || again.has(n7)).toBe(false);
    for (const [id, point] of again) {
      expect(Math.abs(point.x - settled.get(id)!.x)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(point.y - settled.get(id)!.y)).toBeLessThanOrEqual(1e-9);
    }
  });

  it.skipIf(retainedRoutingEnabled).each([{ x: 0, y: 0 }, { x: 10_000, y: 700 }])('keeps the preferred N1-N8 bypass layout unchanged with N2 pinned and offset $x,$y', (offset) => {
    const graph = bypassGraph();
    const ids = new Map([...graph.nodes.values()].map(node => [localCardId(node.id), node.id]));
    const geometry = indexLocalGraphGeometry(graph);
    const preferred = placeLocalGraph(graph, {}, { ...geometry, heightsByNode: new Map([...geometry.heightsByNode.keys()].map(id => [id, 112])) });
    const current = new Map([...ids].map(([card, logical]) => {
      const point = preferred.get(logical)!;
      return [card, { x: point.x + offset.x, y: point.y + offset.y }];
    }));
    const n2 = localCardId([...graph.nodes.values()].find(({ name }) => name === 'N2')!.id);
    const arranged = arrangeDisplayedLocalGraph(graph, current, new Set([n2]),
      new Map([...current.keys()].map(id => [id, { width: 218, height: 112 }])), {});
    expect(arranged).toEqual(new Map([...current].filter(([id]) => id !== n2)));
  });

  it('keeps translated automatic cards inside world limits around a pin near the positive edge', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner', readState: 'read', actions: [{ alias: 'next', node: 'Peer', endpoint: 'Run' }] },
      { name: 'Peer', readState: 'read' }
    ] });
    const cardByName = (name: string) => localCardId([...graph.nodes.values()].find(node => node.name === name)!.id);
    const owner = cardByName('Owner');
    const peer = cardByName('Peer');
    const current = new Map([[owner, { x: 999_900, y: 300 }], [peer, { x: 0, y: 0 }]]);
    const arranged = arrangeDisplayedLocalGraph(graph, current, new Set([owner]),
      new Map([[owner, { width: 218, height: 112 }], [peer, { width: 218, height: 112 }]]), {});
    const point = arranged.get(peer)!;
    expect(Math.abs(point.x)).toBeLessThanOrEqual(1_000_000);
    expect(Math.abs(point.y)).toBeLessThanOrEqual(1_000_000);
    expect(point.x + 218 <= 999_900 - 150 || point.x >= 999_900 + 218 + 150 ||
      point.y + 112 <= 300 - 28 || point.y >= 300 + 112 + 28).toBe(true);
  });

  it('keeps a pinned peer at 10000 fixed and arranges its related cards nearby without overlap', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner', readState: 'read', actions: [{ alias: 'next', node: 'Pinned peer', endpoint: 'Run' }] },
      { name: 'Pinned peer', readState: 'read', actions: [{ alias: 'next', node: 'Related child', endpoint: 'Run' }] }
    ] });
    const ids = new Map([...graph.nodes.keys()].map((id) => [localCardId(id), id]));
    const pinId = [...graph.nodes.values()].find(({ name }) => name === 'Pinned peer')!.id;
    const pinnedCard = localCardId(pinId);
    const current = new Map([...ids.keys()].map((id) => [id, { x: 0, y: 0 }]));
    current.set(pinnedCard, { x: 10_000, y: 700 });
    const footprint = { width: 240, height: 150 };
    const arranged = arrangeDisplayedLocalGraph(graph, current, new Set([pinnedCard]),
      new Map([...ids.keys()].map((id) => [id, footprint])), { viewportWidth: 1366, viewportHeight: 768 });
    expect(arranged.has(pinnedCard)).toBe(false);
    expect(current.get(pinnedCard)).toEqual({ x: 10_000, y: 700 });
    const neighbors = [...arranged].filter(([id]) => id !== pinnedCard).map(([, point]) => point);
    expect(neighbors.length).toBe(2);
    expect(neighbors.every(({ x, y }) => Math.abs(x - 10_000) < 1_200 && Math.abs(y - 700) < 1_200)).toBe(true);
    for (let first = 0; first < neighbors.length; first += 1) {
      const a = neighbors[first]!;
      for (let second = first + 1; second < neighbors.length; second += 1) {
        const b = neighbors[second]!;
        expect(a.x + footprint.width <= b.x || b.x + footprint.width <= a.x ||
          a.y + footprint.height <= b.y || b.y + footprint.height <= a.y).toBe(true);
      }
      expect(a.x + footprint.width <= 10_000 || 10_000 + footprint.width <= a.x ||
        a.y + footprint.height <= 700 || 700 + footprint.height <= a.y).toBe(true);
    }
  });

  it('moves only an unrelated intermediate card out of all initial bypass paths', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Example 1', readState: 'read', events: [{ alias: 'Gate2Input1', node: 'Example 2', endpoint: 'LogLevel' }] },
      { name: 'Example Frontend', readState: 'read', events: [
        { alias: 'Preset', node: 'Example 2', endpoint: 'LogLevel' },
        { alias: 'Switch', node: 'Example 1', endpoint: 'Gate1Output' }
      ] },
      { name: 'Example 2', readState: 'read' }
    ] });
    const positions = placeLocalGraph(graph);
    const projection = projectLocalGraph(graph, positions);
    const byName = (name: string) => [...graph.nodes.values()].find((node) => node.name === name)!;
    const point = (name: string) => positions.get(byName(name).id)!;
    expect(point('Example 1').x).toBe(368);
    if (retainedRoutingEnabled) {
      expect(point('Example 1').y).toBe(0);
      expect(point('Example Frontend').y).toBe(0);
    } else {
      expect(point('Example 1').y).toBeCloseTo(12 - cardHeight(projection.nodes.find((node) => node.name === 'Example 1')!) / 2);
    }
    expect(point('Example 2')).toEqual({ x: 0, y: 0 });
    expect(point('Example Frontend')).toEqual({ x: 736, y: 0 });
    if (retainedRoutingEnabled) return;

    const nodeById = new Map(projection.nodes.map((node) => [node.id, node]));
    // Identify each subscription by its semantic owner/alias and referenced event.
    const subscription = (owner: string, alias: string, endpoint: string) => projection.edges.find((edge) => {
      const from = nodeById.get(edge.from.nodeId)!;
      const to = nodeById.get(edge.to.nodeId)!;
      return edge.ownerId === projection.nodes.find((node) => node.name === owner)!.id && from.name !== owner && to.name === owner &&
        from.ports.some((port) => port.id === edge.from.portId && port.label === endpoint) &&
        to.ports.some((port) => port.id === edge.to.portId && port.label === alias);
    })!;
    const upstream = subscription('Example 1', 'Gate2Input1', 'LogLevel');
    const skip = subscription('Example Frontend', 'Preset', 'LogLevel');
    const adjacent = subscription('Example Frontend', 'Switch', 'Gate1Output');
    expect(skip.from).toMatchObject({ nodeId: projection.nodes.find((node) => node.name === 'Example 2')!.id });
    expect(skip.to).toMatchObject({ nodeId: projection.nodes.find((node) => node.name === 'Example Frontend')!.id });
    expect(projection.edges).toHaveLength(3);
    expect(projection.edges.every((edge) => edge.bindingKind === 'event')).toBe(true);

    const obstruction = projection.nodes.find((node) => node.name === 'Example 1')!;
    const routed = edgeCurves(skip, nodeById);
    for (const curve of edgeCurves(skip, nodeById)) for (let step = 1; step < 96; step += 1) {
      const sample = curvePoint(curve, step / 96);
      expect(sample.x < obstruction.x - 18 || sample.x > obstruction.x + obstruction.width + 18 ||
        sample.y < obstruction.y - 18 || sample.y > obstruction.y + cardHeight(obstruction) + 18).toBe(true);
    }
    expect(edgeCurves(skip, nodeById)[0]?.start).toEqual(portPoint(nodeById.get(skip.from.nodeId)!, skip.from.portId));
    expect(edgeCurves(skip, nodeById)[0]?.end).toEqual(portPoint(nodeById.get(skip.to.nodeId)!, skip.to.portId));
    expect(edgeCurves(upstream, nodeById)[0]?.end).toEqual(portPoint(nodeById.get(upstream.to.nodeId)!, upstream.to.portId));
    expect(routed).toEqual([edgeCurve(skip, nodeById)]);
    expect(edgeCurves(upstream, nodeById)).toEqual([edgeCurve(upstream, nodeById)]);
    expect(edgeCurves(adjacent, nodeById)).toEqual([edgeCurve(adjacent, nodeById)]);
    expect(point('Example Frontend')).toEqual({ x: 736, y: 0 });
  });

  it.skipIf(retainedRoutingEnabled)('keeps intersecting bypass dependencies clear when an intermediate card is also a wire endpoint', () => {
    const actions = (...bindings: [alias: string, node: string][]) =>
      bindings.map(([alias, node]) => ({ alias, node, endpoint: `p${alias}` }));
    const locals: LocalSnapshot['locals'] = [
      { name: 'A', readState: 'read', actions: actions(['a12', 'F']) },
      { name: 'B', readState: 'read', actions: actions(['a2', 'D'], ['a3', 'E'], ['a5', 'D']) },
      { name: 'C', readState: 'read', actions: actions(['a11', 'F'], ['a14', 'D'], ['a16', 'G']) },
      { name: 'D', readState: 'read' },
      { name: 'E', readState: 'read', actions: actions(['a4', 'F']) },
      { name: 'F', readState: 'read', actions: actions(['a8', 'G']) },
      { name: 'G', readState: 'read' }
    ];
    const graph = buildLocalGraph({ locals });
    const positions = placeLocalGraph(graph);
    const { nodes, edges } = projectLocalGraph(graph, positions);
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const a = nodes.find((node) => node.name === 'A')!;
    const bypass = edges.find((edge) => nodeById.get(edge.from.nodeId)!.name === 'B' &&
      nodeById.get(edge.to.nodeId)!.name === 'D' &&
      nodeById.get(edge.from.nodeId)!.ports.some((port) => port.id === edge.from.portId && port.label === 'a2'))!;

    // The old single pass moved A first, then moved D and swung this midpoint back inside A.
    const midpoint = curvePoint(edgeCurve(bypass, nodeById), 0.5);
    expect(midpoint.x).toBeGreaterThan(a.x);
    expect(midpoint.x).toBeLessThan(a.x + a.width);
    expect(midpoint.y < a.y || midpoint.y > a.y + cardHeight(a)).toBe(true);

    const checked: string[] = [];
    for (const edge of edges) {
      const direct = edgeCurve(edge, nodeById);
      const blockers = nodes.filter((node) => node.x > direct.start.x && node.x + node.width < direct.end.x);
      if (!blockers.length) continue;
      expect(edgeCurves(edge, nodeById)).toEqual([direct]);
      const alias = nodeById.get(edge.from.nodeId)!.ports.find((port) => port.id === edge.from.portId)!.label;
      checked.push(alias);
      for (const card of blockers) {
        const hit = Array.from({ length: 191 }, (_, index) => curvePoint(direct, (index + 1) / 192)).some((point) =>
          point.x >= card.x - 18 && point.x <= card.x + card.width + 18 &&
          point.y >= card.y - 18 && point.y <= card.y + cardHeight(card) + 18);
        expect(hit, `${alias} crosses ${card.name}`).toBe(false);
      }
    }
    expect(checked.sort()).toEqual(['a16', 'a2', 'a5']);
    const reordered = [...locals].reverse().map((node) => node.actions ? { ...node, actions: [...node.actions].reverse() } : node);
    expect(placeLocalGraph(buildLocalGraph({ locals: reordered }))).toEqual(positions);
  });

  it('preserves local nodes, emits correctly directed action and event wires, and shares targets', () => {
    const graph = buildLocalGraph(sample());
    const projector = [...graph.nodes.values()].find((node) => node.name === 'Projector Left')!;
    const controller = [...graph.nodes.values()].find((node) => node.name === 'Controller')!;
    expect(graph.nodes.size).toBe(4); // A target-only unset alias does not create a referenced block.
    expect([...graph.nodes.values()].some((node) => node.name === 'Idle Node')).toBe(true);
    expect(projector.origin).toBe('local');
    expect(projector.bindingsRead).toBe('unread');
    const action = [...graph.connections.values()].find((edge) => edge.alias === 'Power On')!;
    const event = [...graph.connections.values()].find((edge) => edge.alias === 'power state')!;
    expect(graph.ports.get(action.fromPortId)).toMatchObject({ nodeId: controller.id, kind: 'remote-action' });
    expect(graph.ports.get(action.toPortId)).toMatchObject({ nodeId: projector.id, kind: 'local-action' });
    expect(graph.ports.get(event.fromPortId)).toMatchObject({ nodeId: projector.id, kind: 'local-event' });
    expect(graph.ports.get(event.toPortId)).toMatchObject({ nodeId: controller.id, kind: 'remote-event' });
    expect([...graph.ports.values()].filter((port) => port.nodeId === projector.id && port.name === 'Power On')).toHaveLength(1);
    expect(graph.conflicts).toEqual([{ ownerId: controller.id, alias: 'conflict', kind: 'action', rows: 2 }]);
    expect(graph.incompleteAssignments).toBe(0);
  });

  it('models the two reciprocal Example Frontend and Example 2 bindings with distinct endpoint kinds', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Example Frontend', readState: 'read', actions: [{ alias: 'Preset', node: 'Example 2', endpoint: 'power' }], events: [{ alias: 'Preset', node: 'Example 2', endpoint: 'LogLevel' }] },
      { name: 'Example 2', readState: 'read' }
    ] });
    const nodes = new Map([...graph.nodes.values()].map((node) => [node.name, node]));
    const ports = [...graph.ports.values()];
    const binding = (kind: 'action' | 'event') => [...graph.connections.values()].find((connection) => connection.kind === kind)!;
    const action = binding('action');
    const event = binding('event');
    expect(ports.find((port) => port.id === action.fromPortId)).toMatchObject({ nodeId: nodes.get('Example Frontend')!.id, kind: 'remote-action', name: 'Preset' });
    expect(ports.find((port) => port.id === action.toPortId)).toMatchObject({ nodeId: nodes.get('Example 2')!.id, kind: 'local-action', name: 'power' });
    expect(ports.find((port) => port.id === event.fromPortId)).toMatchObject({ nodeId: nodes.get('Example 2')!.id, kind: 'local-event', name: 'LogLevel' });
    expect(ports.find((port) => port.id === event.toPortId)).toMatchObject({ nodeId: nodes.get('Example Frontend')!.id, kind: 'remote-event', name: 'Preset' });
    const projection = projectLocalGraph(graph);
    expect(projection.edges).toHaveLength(2);
    expect(projection.nodes.find((node) => node.name === 'Example Frontend')?.ports.map((port) => [port.label, port.direction, port.side]))
      .toEqual([['Preset', 'out', 'right'], ['Preset', 'in', 'left']]);
  });

  it('assigns stable lanes by destination row even when source and destination orders disagree', () => {
    const owners: LocalSnapshot['locals'] = [
      { name: 'Owner', readState: 'read', actions: [
        { alias: 'Second', node: 'Peer', endpoint: 'Set A' },
        { alias: 'First', node: 'Peer', endpoint: 'Set B' }
      ] },
      { name: 'Peer', readState: 'read' }
    ];
    const make = (reverse = false) => buildLocalGraph({ locals: (reverse ? [...owners].reverse() : owners).map((owner) => ({
      ...owner,
      ...(owner.actions ? { actions: reverse ? [...owner.actions].reverse() : owner.actions } : {})
    })) });
    const first = projectLocalGraph(make());
    const reordered = projectLocalGraph(make(true));
    const owner = first.nodes.find((node) => node.name === 'Owner')!;
    const peer = first.nodes.find((node) => node.name === 'Peer')!;
    const pair = first.edges.filter((edge) => edge.from.nodeId === owner.id && edge.to.nodeId === peer.id);

    expect(pair).toHaveLength(2);
    expect(new Set(pair.map((edge) => edge.id)).size).toBe(2);
    expect(pair.map(({ laneIndex, laneCount }) => [laneIndex, laneCount])).toEqual([[1, 2], [0, 2]]);
    expect(portPoint(owner, pair[0]!.from.portId).y).toBeLessThan(portPoint(owner, pair[1]!.from.portId).y);
    expect(portPoint(peer, pair[0]!.to.portId).y).toBeGreaterThan(portPoint(peer, pair[1]!.to.portId).y);
    expect(reordered.edges.map(({ id, laneIndex, laneCount }) => [id, laneIndex, laneCount]))
      .toEqual(first.edges.map(({ id, laneIndex, laneCount }) => [id, laneIndex, laneCount]));
    const positions = new Map([[owner.id, { x: 300, y: 0 }], [peer.id, { x: 0, y: 0 }]]);
    const nodeMap = new Map(first.nodes.map((node) => [node.id, node]));
    const routeRails = pair.map((edge) => edgeCurves(edge, nodeMap, positions)
      .filter((curve) => curve.start.y === curve.end.y && curve.start.x !== curve.end.x)
      .sort((a, b) => Math.abs(b.end.x - b.start.x) - Math.abs(a.end.x - a.start.x))[0]!.start.y);
    expect(Math.abs(routeRails[0]! - routeRails[1]!)).toBeCloseTo(12);
  });

  it('gives opposed multi-binding groups stable row ranks and reserves space for both bands', () => {
    const owners: LocalSnapshot['locals'] = [{
      name: 'A', readState: 'read',
      actions: Array.from({ length: 4 }, (_, index) => ({ alias: `Action ${index}`, node: 'Z', endpoint: `Set ${index}` })),
      events: Array.from({ length: 3 }, (_, index) => ({ alias: `Event ${index}`, node: 'Z', endpoint: `Changed ${index}` }))
    }, { name: 'Z', readState: 'read' }];
    const make = (reverse = false) => buildLocalGraph({ locals: (reverse ? [...owners].reverse() : owners).map((owner) => ({
      ...owner,
      ...(reverse && owner.actions ? { actions: [...owner.actions].reverse() } : {}),
      ...(reverse && owner.events ? { events: [...owner.events].reverse() } : {})
    })) });
    const projection = projectLocalGraph(make());
    const reordered = projectLocalGraph(make(true));
    const laneAssignments = projection.edges.map(({ id, laneIndex, laneCount, oppositeLaneCount }) => [id, laneIndex, laneCount, oppositeLaneCount]);
    expect(projection.edges).toHaveLength(7);
    for (const source of projection.nodes) {
      const group = projection.edges.filter((edge) => edge.from.nodeId === source.id);
      expect(group.map((edge) => edge.laneIndex).sort((a, b) => a! - b!)).toEqual(group.map((_, index) => index));
      expect(group.every((edge) => edge.laneCount === group.length && edge.oppositeLaneCount === 7 - group.length)).toBe(true);
    }
    expect(reordered.edges.map(({ id, laneIndex, laneCount, oppositeLaneCount }) => [id, laneIndex, laneCount, oppositeLaneCount])).toEqual(laneAssignments);
  });

  it('produces order-independent placement and projection with collision-safe IDs', () => {
    const first = buildLocalGraph(sample());
    const shuffled: LocalSnapshot = { locals: [...sample().locals].reverse().map((owner) => ({
      ...owner,
      ...(owner.actions ? { actions: [...owner.actions].reverse() } : {}),
      ...(owner.events ? { events: [...owner.events].reverse() } : {})
    })) };
    const second = buildLocalGraph(shuffled);
    expect([...placeLocalGraph(first)]).toEqual([...placeLocalGraph(second)]);
    const projected = projectLocalGraph(first);
    expect(projected.nodes.map(({ id, x, y }) => [id, x, y])).toEqual(projectLocalGraph(second).nodes.map(({ id, x, y }) => [id, x, y]));
    expect(new Set(projected.nodes.map((node) => node.id)).size).toBe(projected.nodes.length);
    expect(new Set(projected.edges.map((edge) => edge.id)).size).toBe(projected.edges.length);
    expect([...projected.nodes.map((node) => node.id), ...projected.socketIds.values()]
      .every((id) => /^[a-z0-9-]+$/.test(id))).toBe(true);
    expect(projected.edges.some((edge) => edge.selfLoop)).toBe(true);
    expect(projected.nodes.find((node) => node.name === 'Projector Left')?.displayStatus).toBe('Not inspected');
    expect(projected.nodes.find((node) => node.name === 'Controller')?.displayStatus).toBe('Bindings partially loaded');
    expect(projected.nodes.some((node) => node.name === 'Spare')).toBe(false);
    const positions = placeLocalGraph(first);
    for (const point of positions.values()) expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    for (let i = 0; i < projected.nodes.length; i += 1) {
      const left = projected.nodes[i]!;
      const leftGraphNode = [...first.nodes.values()].find((node) => node.name === left.name)!;
      const leftPoint = positions.get(leftGraphNode.id)!;
      const leftBounds = { x: leftPoint.x, y: leftPoint.y, width: left.width, height: cardHeight({ ...left, status: 'online' }) };
      for (let j = i + 1; j < projected.nodes.length; j += 1) {
        const right = projected.nodes[j]!;
        const rightGraphNode = [...first.nodes.values()].find((node) => node.name === right.name)!;
        const rightPoint = positions.get(rightGraphNode.id)!;
        const rightBounds = { x: rightPoint.x, y: rightPoint.y, width: right.width, height: cardHeight({ ...right, status: 'online' }) };
        expect(leftBounds.x + leftBounds.width <= rightBounds.x || rightBounds.x + rightBounds.width <= leftBounds.x
          || leftBounds.y + leftBounds.height <= rightBounds.y || rightBounds.y + rightBounds.height <= leftBounds.y).toBe(true);
      }
    }
  });

  it('retains unread and successful-empty owners as different statuses', () => {
    const projection = projectLocalGraph(buildLocalGraph(sample()));
    expect(projection.nodes.find((node) => node.name === 'Unread Owner')?.displayStatus).toBe('Not inspected');
    expect(projection.nodes.find((node) => node.name === 'Idle Node')?.displayStatus).toBe('');
    expect(projection.nodes.find((node) => node.name === 'Idle Node')?.displayQualifier).toBe('');
    expect(projection.nodes.find((node) => node.name === 'Idle Node')?.tooltip).toContain('Inspection succeeded; 0 configured bindings, none unassigned.');
    expect(projection.summary).toContain('2 local unread');
  });

  it('keeps advertised no-route, lookup failure, invalid reply, and binding failure distinct', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', actions: [
      { alias: 'No route', node: 'No Route Peer', endpoint: 'Run' },
      { alias: 'Lookup failure', node: 'Lookup Peer', endpoint: 'Run' },
      { alias: 'Invalid reply', node: 'Invalid Peer', endpoint: 'Run' },
      { alias: 'Binding failure', node: 'Read Peer', endpoint: 'Run' }
    ] }] });
    const set = (name: string, lookup: 'no-route' | 'failed' | 'invalid' | 'found', inspection: 'failed' | 'not-inspected', displayFailure?: string) => {
      const node = [...graph.nodes.values()].find((candidate) => candidate.name === name)!;
      setRemoteOwnerState(graph, node.id, { lookup, inspection });
      if (displayFailure) node.displayFailure = displayFailure;
    };
    set('No Route Peer', 'no-route', 'failed');
    set('Lookup Peer', 'failed', 'failed', 'Discovery failed');
    set('Invalid Peer', 'invalid', 'not-inspected', 'Invalid discovery response');
    set('Read Peer', 'found', 'failed', 'Remote binding read failed');

    const statuses = new Map(projectLocalGraph(graph).nodes.map(({ name, displayStatus }) => [name, displayStatus]));
    expect(statuses.get('No Route Peer')).toBe('No advertised route');
    expect(statuses.get('Lookup Peer')).toBe('Lookup failed');
    expect(statuses.get('Invalid Peer')).toBe('Invalid discovery response');
    expect(statuses.get('Read Peer')).toBe('Remote binding read failed');
  });

  it('adds isolated advertisements once without fabricating bindings or a route', () => {
    const graph = buildLocalGraph({ locals: [] });
    const owner = { id: JSON.stringify(['node', localNodeKey('Isolated Peer')]), key: localNodeKey('Isolated Peer'), name: 'Isolated Peer' };
    const discovery = { owner, lookupState: 'no-route' as const };
    expect(applyRemoteDiscovery(graph, discovery).nodeIds).toEqual([owner.id]);
    expect(applyRemoteDiscovery(graph, discovery).nodeIds).toEqual([]);
    expect(graph.nodes.size).toBe(1);
    expect(graph.ports.size).toBe(0);
    expect(graph.connections.size).toBe(0);
    expect(graph.eligibleRemoteOwners).toEqual([owner]);
    expect(projectLocalGraph(graph).nodes[0]).toMatchObject({ name: owner.name, displayStatus: 'No advertised route' });
  });

  it('adapts the bounded-read contract while preserving incomplete rows and unread state', () => {
    const input = graphInputFromLocalSnapshot({ owners: [
      { key: 'owner', name: 'Owner', status: 'read', bindings: {
        actions: { Good: { node: 'Peer', action: 'A' }, TargetOnly: { node: 'Other' }, EndpointOnly: { action: 'B' }, Unbound: {} },
        events: { Listen: { node: 'Peer', event: 'Changed' } }
      } },
      { key: 'failed', name: 'Failed Owner', status: 'unread', reason: 'transport' },
      { key: 'invalid', name: 'Invalid Owner', status: 'unread', reason: 'invalid-data' },
      { key: 'ambiguous', name: 'Ambiguous Owner', status: 'unread', reason: 'ambiguous', localPathName: null },
      { key: 'late', name: 'Timed Out Owner', status: 'unread', reason: 'timed-out' },
      { key: 'unfinished', name: 'Unfinished Owner', status: 'unread', reason: 'unfinished' }
    ] });
    const graph = buildLocalGraph(input);
    expect([...graph.nodes.values()].some((node) => node.name === 'Failed Owner' && node.bindingsRead === 'unread')).toBe(true);
    expect([...graph.nodes.values()].some((node) => node.name === 'Other')).toBe(false);
    expect(graph.connections.size).toBe(2);
    expect(graph.incompleteAssignments).toBe(0);
    expect(graph.nodes.get(JSON.stringify(['node', localNodeKey('Owner')]))?.bindingCounts).toEqual({ set: 2, total: 5 });
    expect(projectLocalGraph(graph).summary).not.toContain('incomplete');
    const cards = new Map(projectLocalGraph(graph).nodes.map(({ name, displayStatus }) => [name, displayStatus]));
    expect(cards.get('Failed Owner')).toBe('Unreachable');
    expect(cards.get('Invalid Owner')).toBe('Invalid response');
    expect(cards.get('Timed Out Owner')).toBe('Unreachable');
    expect(cards.get('Ambiguous Owner')).toBe('Identity unresolved');
    expect(cards.get('Unfinished Owner')).toBe('Not inspected');
    expect(projectLocalGraph(graph).nodes.find(({ name }) => name === 'Failed Owner')?.tooltip).toContain('does not establish that the node is offline');
  });

  it('updates deferred local read fields for successful, invalid and unreachable outcomes', () => {
    const makeLocal = (name: string) => {
      const graph = buildLocalGraph({ locals: [{ name, readState: 'unread', readFailure: 'not-inspected' }] });
      const node = [...graph.nodes.values()][0]!;
      return { graph, node, owner: { id: node.id, key: node.key, name: node.name } };
    };

    const successful = makeLocal('Deferred success');
    const prepared = prepareRemoteOwnerInspection(successful.owner, { actions: { Run: { node: 'Device', action: 'Go' } } });
    applyRemoteEnrichmentResult(successful.graph, {
      owner: successful.owner, lookupState: 'found', source: 'local', issues: [], attempts: [],
      outcome: prepared.outcome, prepared: prepared.prepared
    });
    expect(successful.node.bindingsRead).toBe('read');
    expect(successful.node.localReadFailure).toBeUndefined();
    expect([...successful.graph.connections.values()].some(({ ownerId }) => ownerId === successful.node.id)).toBe(true);

    for (const [name, reason, expected] of [
      ['Deferred invalid', 'invalid-data', 'invalid'],
      ['Deferred unreachable', 'transport', 'unreachable']
    ] as const) {
      const failed = makeLocal(name);
      applyRemoteEnrichmentResult(failed.graph, {
        owner: failed.owner, lookupState: 'found', source: 'local', outcome: 'unsuccessful', reason,
        issues: [], attempts: [reason]
      });
      expect(failed.node.bindingsRead).toBe('unread');
      expect(failed.node.localReadFailure).toBe(expected);
      expect(projectLocalGraph(failed.graph).nodes[0]?.displayStatus).toBe(expected === 'invalid' ? 'Invalid response' : 'Unreachable');
    }
  });

  it('keeps terminal categories disjoint and reports coverage limited after local inventory loss', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Empty local config', readState: 'read', actions: [], events: [] }, {
      name: 'Configured refs', readState: 'read', actions: [
        { alias: 'no route', node: 'No Route', endpoint: 'Run' },
        { alias: 'lookup failed', node: 'Lookup Failed', endpoint: 'Run' },
        { alias: 'invalid lookup', node: 'Invalid Lookup', endpoint: 'Run' },
        { alias: 'unreachable read', node: 'Unreachable Read', endpoint: 'Run' },
        { alias: 'invalid read', node: 'Invalid Read', endpoint: 'Run' }
      ] }] });
    const state = (name: string, lookup: 'found' | 'no-route' | 'failed' | 'invalid', inspection?: 'failed') => {
      const node = [...graph.nodes.values()].find((candidate) => candidate.name === name)!;
      setRemoteOwnerState(graph, node.id, { lookup, ...(inspection ? { inspection } : {}) });
      return node;
    };
    state('No Route', 'no-route', 'failed');
    state('Lookup Failed', 'failed', 'failed');
    state('Invalid Lookup', 'invalid', 'failed');
    state('Unreachable Read', 'found', 'failed').displayFailure = 'Unreachable';
    state('Invalid Read', 'found', 'failed').displayFailure = 'Invalid response';

    const nodes = projectLocalGraph(graph);
    const cards = new Map(nodes.nodes.map((card) => [card.name, card]));
    expect(cards.get('No Route')?.displayStatus).toBe('No advertised route');
    expect(cards.get('Lookup Failed')?.displayStatus).toBe('Lookup failed');
    expect(cards.get('Invalid Lookup')?.displayStatus).toBe('Invalid discovery response');
    expect(cards.get('Unreachable Read')?.displayStatus).toBe('Unreachable');
    expect(cards.get('Invalid Read')?.displayStatus).toBe('Invalid response');
    expect(cards.get('No Route')?.tooltip).toContain('No advertised route.');
    expect(cards.get('Lookup Failed')?.tooltip).toContain('Lookup failed.');
    expect(cards.get('Invalid Lookup')?.tooltip).toContain('Invalid discovery response.');
    expect(cards.get('Unreachable Read')?.tooltip).toContain('does not establish that the node is offline');
    expect(cards.get('Invalid Read')?.tooltip).toContain('Invalid response.');
    expect(cards.get('Empty local config')?.displayQualifier).toBe('');

    const progress = new LocalEnrichmentProjection(graph, nodes).summary({
      discoveries: [], results: [], paused: false, finish: 'complete',
      inventory: { coverage: 'HTTP advertisements only', state: 'complete', local: 'limited', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
      counts: { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 }
    });
    expect(progress).toContain('2 complete');
    expect(progress).toContain('1 no-route');
    expect(progress).toContain('1 lookup failed');
    expect(progress).toContain('2 invalid');
    expect(progress).toContain('1 unreachable');
    expect(progress).toContain('local inventory limited');
    expect(progress).toContain('coverage limited');
    expect(progress).toContain('scheduler settled');
    expect(progress).toContain('0 queued');
    expect(progress).toContain('0 terminal not inspected');
  });

  it('separates scheduler-queued work from terminal not-inspected nodes', () => {
    const makeSummary = (name: string, readFailure: 'queued' | 'not-inspected', finish?: 'complete') => {
      const graph = buildLocalGraph({ locals: [{ name, readState: 'unread', readFailure }] });
      return new LocalEnrichmentProjection(graph, projectLocalGraph(graph)).summary({
        discoveries: [], results: [], paused: false, ...(finish ? { finish } : {}),
        inventory: { coverage: 'HTTP advertisements only', state: finish ? 'complete' : 'pending', local: 'known', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 },
        counts: { total: 1, pending: finish ? 0 : 1, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 }
      });
    };
    const queued = makeSummary('Queued local', 'queued');
    expect(queued).toContain('1 queued');
    expect(queued).toContain('0 terminal not inspected');
    expect(queued).toContain('scheduler running');

    const terminal = makeSummary('Terminal local', 'not-inspected', 'complete');
    expect(terminal).toContain('0 queued');
    expect(terminal).toContain('1 terminal not inspected');
    expect(terminal).toContain('scheduler settled');
    expect(terminal).not.toContain('pending');
  });

  it('keeps opaque delimiter and Unicode strings out of renderer IDs', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Ａ💡/name--(test)', readState: 'read', actions: [
      { alias: 'x/ y--(z)', node: 'other|node', endpoint: 'p::q' }
    ] }] });
    const projection = projectLocalGraph(graph);
    expect(projection.nodes.some((node) => node.name === 'other|node')).toBe(true);
    expect([...projection.nodes.map((node) => node.id), ...projection.edges.map((edge) => edge.id)]
      .every((id) => /^[a-z0-9-]+$/.test(id))).toBe(true);
    expect(projection.edges).toHaveLength(1);
  });

  it('rejects incompatible assignments sharing a Java-canonical alias', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Owner', readState: 'read', actions: [
      { alias: 'Power-On', node: 'Peer', endpoint: 'Switch On' },
      { alias: 'Power On', node: 'Peer', endpoint: 'Switch-On' },
      { alias: 'Power On', node: 'Other Peer', endpoint: 'Switch-On' }
    ] }] });
    expect(graph.connections.size).toBe(0);
    expect(graph.conflicts).toEqual([{ ownerId: JSON.stringify(['node', 'simple:owner']), alias: 'Power On', kind: 'action', rows: 3 }]);
    expect(graph.ports.size).toBe(0);
  });

  it('matches configured target spelling to its local inventory by Java simple name', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Crème Brûlée', readState: 'read', actions: [] },
      { name: 'Owner', readState: 'read', actions: [{ alias: 'dessert', node: 'CremeBrulee', endpoint: 'Serve' }] }
    ] });
    const target = [...graph.nodes.values()].find((node) => node.name === 'Crème Brûlée');
    expect(target?.origin).toBe('local');
    expect([...graph.nodes.values()].filter((node) => node.key === target?.key)).toHaveLength(1);
    expect(graph.connections.size).toBe(1);
  });

  it('keeps configured binding identity stable when only its target changes', () => {
    const make = (node: string) => buildLocalGraph({ locals: [{
      name: 'Owner', readState: 'read', actions: [{ alias: 'Power On', node, endpoint: 'Switch' }]
    }] });
    const first = projectLocalGraph(make('Peer A'));
    const reassigned = projectLocalGraph(make('Peer B'));
    expect(reassigned.edges[0]?.id).toBe(first.edges[0]?.id);
    expect(reassigned.edges[0]?.to.nodeId).not.toBe(first.edges[0]?.to.nodeId);
  });

  it('does not choose one response when local spellings collide by Java identity', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Projector Left', readState: 'read', actions: [{ alias: 'Power', node: 'Other', endpoint: 'On' }] },
      { name: 'Projector-Left', readState: 'read', actions: [{ alias: 'Power', node: 'Other', endpoint: 'Off' }] },
      { name: 'Owner', readState: 'read', actions: [{ alias: 'Target', node: 'Projector Left', endpoint: 'Power' }] }
    ] });
    const projector = [...graph.nodes.values()].find((node) => node.key === 'simple:projectorleft')!;
    expect(projector.origin).toBe('local');
    expect(projector.bindingsRead).toBe('unread');
    expect([...graph.ports.values()].filter((port) => port.nodeId === projector.id).map((port) => port.name)).toEqual(['Power']);
    expect([...graph.connections.values()]).toHaveLength(1); // Incoming owner reference remains intact.
  });

  it('does not use empty Java reductions as aliases, targets, or endpoints', () => {
    const graph = buildLocalGraph({ locals: [
      { name: '---', readState: 'read' },
      { name: 'Owner', readState: 'read', actions: [
      { alias: '---', node: 'Target', endpoint: 'Run' },
      { alias: 'Alias', node: '---', endpoint: 'Run' },
      { alias: 'Alias 2', node: 'Target 2', endpoint: '---' }
    ] }
    ] });
    expect(graph.connections.size).toBe(0);
    expect(graph.ports.size).toBe(0);
    expect([...graph.nodes.values()].map((node) => node.name).sort()).toEqual(['---', 'Owner']);
    expect([...graph.nodes.values()].filter((node) => node.name === '---')).toHaveLength(1);
    expect(graph.incompleteAssignments).toBe(3);
  });

  it('preserves FEFF because Java identity does not consider it an empty key or trim-space', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Owner', readState: 'read', actions: [
      { alias: '\ufeff', node: '\ufeff', endpoint: '\ufeff' }
    ] }] });
    expect(graph.connections.size).toBe(1);
    expect([...graph.ports.values()].map((port) => port.name)).toEqual(['\ufeff', '\ufeff']);
  });

  it('anchors a multi-owner component on a local node even when a referenced hub has higher degree', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'A Local', readState: 'read', events: [{ alias: 'Listen', node: 'Referenced Hub', endpoint: 'State' }] },
      { name: 'B Local', readState: 'read', actions: [{ alias: 'Set', node: 'Referenced Hub', endpoint: 'Set' }] },
      { name: 'Isolated', readState: 'read' }
    ] });
    const positions = placeLocalGraph(graph);
    const node = (name: string) => [...graph.nodes.values()].find((item) => item.name === name)!;
    expect(positions.get(node('Referenced Hub').id)!.x).toBeLessThan(positions.get(node('A Local').id)!.x);
    expect(positions.get(node('B Local').id)!.x).toBeLessThan(positions.get(node('Referenced Hub').id)!.x);
  });

  it('deduplicates a shared endpoint through multiple owners and retains a directed cycle/evidence', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'A', readState: 'read', actions: [
        { alias: 'to B', node: 'B', endpoint: 'Power' },
        { alias: 'also B', node: 'B', endpoint: 'Power' }
      ] },
      { name: 'B', readState: 'read', actions: [{ alias: 'to C', node: 'C', endpoint: 'Power' }] },
      { name: 'C', readState: 'read', actions: [{ alias: 'to A', node: 'A', endpoint: 'Power' }] },
      { name: 'Idle', readState: 'read' }
    ] });
    expect(graph.connections.size).toBe(4);
    const b = [...graph.nodes.values()].find((node) => node.name === 'B')!;
    expect([...graph.ports.values()].filter((port) => port.nodeId === b.id && port.kind === 'local-action' && port.name === 'Power')).toHaveLength(1);
    expect([...graph.ports.values()].find((port) => port.kind === 'remote-action')?.evidence).toBe('configured-alias');
    expect([...graph.ports.values()].find((port) => port.nodeId === b.id && port.name === 'Power')?.evidence).toBe('referenced-endpoint');
    expect(placeLocalGraph(graph).size).toBe(graph.nodes.size);
  });

  it('packs one hundred isolated inventory nodes into a deterministic non-overlapping grid', () => {
    const snapshot: LocalSnapshot = { locals: Array.from({ length: 100 }, (_, index) => ({
      name: `Idle ${String(index).padStart(3, '0')}`, readState: 'read' as const
    })) };
    const graph = buildLocalGraph(snapshot);
    const positions = placeLocalGraph(graph);
    expect(placeLocalGraph(graph)).toEqual(positions);
    expect(positions.size).toBe(100);
    const points = [...positions.values()];
    expect(Math.max(...points.map((point) => point.x))).toBeLessThan(10 * (218 + 180));
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        expect(Math.abs(points[i]!.x - points[j]!.x) >= 218 || Math.abs(points[i]!.y - points[j]!.y) >= 90).toBe(true);
      }
    }
  });

  it('indexes large inventories and port-heavy owners once for matching layout and projection geometry', () => {
    const workCount = 180;
    const graph = buildLocalGraph({ locals: [
      {
        name: 'Large Owner', readState: 'read',
        actions: Array.from({ length: workCount }, (_, index) => ({ alias: `Action ${index}`, node: 'Large Peer', endpoint: `Set ${index}` })),
        events: Array.from({ length: workCount - 60 }, (_, index) => ({ alias: `Event ${index}`, node: 'Large Peer', endpoint: `Changed ${index}` }))
      },
      { name: 'Large Peer', readState: 'read' },
      ...Array.from({ length: 80 }, (_, index) => ({ name: `Idle ${index}`, readState: 'read' as const }))
    ] });
    const geometry = indexLocalGraphGeometry(graph);
    const positions = placeLocalGraph(graph, {}, geometry);
    expect(localGraphGeometryForPositions(graph, positions)).toBe(geometry);
    const projection = projectLocalGraph(graph, positions);
    const owner = [...graph.nodes.values()].find((node) => node.name === 'Large Owner')!;
    const peer = [...graph.nodes.values()].find((node) => node.name === 'Large Peer')!;
    const projectedOwner = projection.nodes.find((node) => node.name === 'Large Owner')!;
    const projectedPeer = projection.nodes.find((node) => node.name === 'Large Peer')!;
    expect(graph.nodes.size).toBe(82);
    expect(graph.connections.size).toBe(workCount * 2 - 60);
    expect(geometry.portsByNode.get(owner.id)).toHaveLength(workCount * 2 - 60);
    expect(geometry.heightsByNode.get(owner.id)).toBe(cardHeight({ ...projectedOwner, status: 'online' }));
    expect(geometry.heightsByNode.get(peer.id)).toBe(cardHeight({ ...projectedPeer, status: 'online' }));
    expect(projectedOwner.ports.map((port) => port.label)).toEqual(localPortsForNode(graph, owner.id, geometry).map((port) => port.name));
    expect(projectedOwner.ports).toHaveLength(workCount * 2 - 60);
    expect(projectedPeer.ports).toHaveLength(workCount * 2 - 60);
  });

  it('reuses the default placement port index when projecting its positions', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Owner', readState: 'read', actions: [{ alias: 'A', node: 'Peer', endpoint: 'Set' }] },
      { name: 'Peer', readState: 'read' }
    ] });
    const ports = graph.ports;
    let traversals = 0;
    graph.ports = new Proxy(ports, {
      get(target, property) {
        if (property === Symbol.iterator) {
          return function* () {
            traversals += 1;
            yield* target;
          };
        }
        if (property === 'values') return target.values.bind(target);
        if (property === 'size') return target.size;
        if (property === 'get') return target.get.bind(target);
        if (property === 'has') return target.has.bind(target);
        if (property === 'keys') return target.keys.bind(target);
        if (property === 'entries') return target.entries.bind(target);
        if (property === 'forEach') return target.forEach.bind(target);
        return undefined;
      }
    });

    const positions = placeLocalGraph(graph);
    expect(traversals).toBe(1);
    const projection = projectLocalGraph(graph, positions);

    expect(traversals).toBe(1);
    expect(projection.edges).toHaveLength(1);
  });

  it('freezes only complete unique eligible logical owners from accepted local rows', () => {
    const snapshot: LocalSnapshot = { locals: [
      { name: 'Room', readState: 'read', actions: [
        { alias: 'Alpha', node: 'Alpha', endpoint: 'Run' },
        { alias: 'Alpha again', node: 'A-lpha', endpoint: 'Hold' },
        { alias: 'Beta target-only', node: 'Beta' },
        { alias: 'bad', node: 'Disputed', endpoint: 'On' },
        { alias: 'bad', node: 'Other', endpoint: 'Off' },
        { alias: 'invalid', node: '---', endpoint: 'Run' }
      ] },
      { name: 'Alpha local inventory', readState: 'unread' },
      { name: 'A-lpha', readState: 'read' }
    ] };
    const graph = buildLocalGraph(snapshot);
    expect(graph.eligibleRemoteOwners).toEqual([]);
    expect(Object.isFrozen(graph.eligibleRemoteOwners)).toBe(true);
    expect(graph.eligibleRemoteOwners.every(Object.isFrozen)).toBe(true);
    expect(graph.nodes.get(JSON.stringify(['node', localNodeKey('Disputed')]))).toBeUndefined();
  });

  it('classifies complete-empty, partial reconstruction, and failed inspection distinctly', () => {
    const graph = buildLocalGraph({ locals: [
      { name: 'Room', readState: 'read', actions: [{ alias: 'A', node: 'Alpha', endpoint: 'Set' }, { alias: 'B', node: 'Beta', endpoint: 'Set' }] }
    ] });
    const [alpha, beta] = graph.eligibleRemoteOwners;
    expect(alpha).toBeDefined();
    expect(beta).toBeDefined();
    const empty = prepareRemoteOwnerInspection(alpha!, {});
    expect(empty.outcome).toBe('read');
    expect([...empty.prepared.connections]).toHaveLength(0);
    applyRemoteOwnerDelta(graph, alpha!.id, empty.prepared, empty.outcome);
    expect(graph.nodes.get(alpha!.id)?.inspectionState).toBe('read');

    const partial = prepareRemoteOwnerInspection(beta!, { actions: {
      Good: { node: 'Gamma', action: 'Set' },
      Invalid: { node: '---', action: '---' },
      Unbound: {}
    } });
    expect(partial.outcome).toBe('partial');
    expect(partial.prepared.connections.size).toBe(1);
    const mutation = applyRemoteOwnerDelta(graph, beta!.id, partial.prepared, partial.outcome);
    expect(graph.nodes.get(beta!.id)?.inspectionState).toBe('partial');
    expect(mutation.connectionIds).toHaveLength(1);
    expect(graph.connections.has(mutation.connectionIds[0]!)).toBe(true);
    expect(mutation.geometryChanged).toBe(true);
    expect(remoteInspectionSummary(graph)).toMatchObject({ eligible: 2, inspected: 2, partial: 1, notInspected: 0 });

    const before = [...graph.connections.keys()];
    const failed = applyRemoteOwnerInspection(graph, beta!.id, { status: 'failed' });
    expect(failed.connectionIds).toEqual([]);
    expect(failed.geometryChanged).toBe(false);
    expect(graph.nodes.get(beta!.id)?.inspectionState).toBe('failed');
    expect([...graph.connections.keys()]).toEqual(before);
    const cutoff = setRemoteOwnerState(graph, alpha!.id, { lookup: 'no-route', inspection: 'cutoff' });
    expect(cutoff).toMatchObject({ nodeIds: [alpha!.id], geometryChanged: false });
    expect(remoteInspectionSummary(graph)).toEqual({
      eligible: 2, inspected: 0, partial: 0, failed: 1, cutoff: 1, notInspected: 0,
      lookup: { pending: 1, found: 0, 'no-route': 1, failed: 0, blocked: 0, invalid: 0 }
    });
  });

  it('merges new shared targets non-destructively and deterministically by accepted owner order', () => {
    const initial = () => buildLocalGraph({ locals: [
      { name: 'Room', readState: 'read', actions: [
        { alias: 'Alpha ref', node: 'Alpha', endpoint: 'Incoming' },
        { alias: 'Beta ref', node: 'Beta', endpoint: 'Incoming' }
      ] }
    ] });
    const seed = initial();
    const [alpha, beta] = seed.eligibleRemoteOwners;
    const alphaDelta = prepareRemoteOwnerInspection(alpha!, { actions: { ToGamma: { node: 'Gamma', action: 'Power' } } });
    const betaDelta = prepareRemoteOwnerInspection(beta!, { events: { Listen: { node: 'G-amma', event: 'Changed' } } });
    const make = (reverse: boolean) => {
      const graph = initial();
      const originalLocalConnections = [...graph.connections.keys()];
      const results = [
        [alpha!.id, alphaDelta] as const,
        [beta!.id, betaDelta] as const
      ];
      for (const [ownerId, delta] of reverse ? [...results].reverse() : results) {
        applyRemoteOwnerDelta(graph, ownerId, delta.prepared, delta.outcome);
      }
      return { graph, originalLocalConnections };
    };
    const left = make(false);
    const right = make(true);
    const canonical = (graph: typeof left.graph) => JSON.stringify({
      nodes: [...graph.nodes].map(([id, node]) => [id, node.key, node.name, node.origin]).sort(([a], [b]) => String(a).localeCompare(String(b))),
      ports: [...graph.ports].map(([id, port]) => [id, port.nodeId, port.kind, port.name]).sort(([a], [b]) => String(a).localeCompare(String(b))),
      connections: [...graph.connections].map(([id, edge]) => [id, edge.ownerId, edge.alias, edge.kind, edge.fromPortId, edge.toPortId]).sort(([a], [b]) => String(a).localeCompare(String(b)))
    });
    expect(canonical(left.graph)).toBe(canonical(right.graph));
    expect([...left.graph.nodes.values()].filter((node) => node.key === localNodeKey('Gamma'))).toHaveLength(1);
    expect([...left.graph.nodes.values()].find((node) => node.key === localNodeKey('Gamma'))?.name).toBe('G-amma');
    expect(left.graph.eligibleRemoteOwners).toEqual(seed.eligibleRemoteOwners);
    expect(left.graph.eligibleRemoteOwners.map(({ id }) => id)).toEqual([alpha!.id, beta!.id]);
    expect(left.originalLocalConnections.every((id) => left.graph.connections.has(id))).toBe(true);
    expect(remoteInspectionSummary(left.graph)).toMatchObject({ eligible: 2, inspected: 2, notInspected: 0 });
    expect(remoteInspectionSummary(left.graph).lookup.pending).toBe(2);
    expect(setRemoteOwnerState(left.graph, alpha!.id, { lookup: 'found' }).nodeIds).toEqual([alpha!.id]);
  });

  it('treats half-configured aliases as unset without diagnostics, nodes, or lookup eligibility', () => {
    const owner = { id: JSON.stringify(['node', localNodeKey('Alpha')]), key: localNodeKey('Alpha'), name: 'Alpha' };
    const graph = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', actions: [{ alias: 'Alpha', node: 'Alpha', endpoint: 'Use' }] }] });
    const alpha = graph.eligibleRemoteOwners[0]!;
    const halfConfigured = { actions: {
      TargetOnly: { node: 'Unresolved Target' },
      EndpointOnly: { action: 'Unresolved Endpoint' },
      Unbound: {}
    } };
    const remote = prepareRemoteOwnerInspection(owner, halfConfigured);
    expect(remote.outcome).toBe('read');
    expect(remote.prepared.incompleteAssignments).toBe(0);
    expect(remote.prepared.conflicts).toEqual([]);
    expect(remote.prepared.connections.size).toBe(0);
    expect([...remote.prepared.nodes.values()].map(({ name }) => name)).toEqual(['Alpha']);
    expect(remote.prepared.eligibleRemoteOwners).toEqual([]);
    expect(remote.prepared.nodes.get(owner.id)?.bindingCounts).toEqual({ set: 0, total: 3 });
    applyRemoteOwnerInspection(graph, alpha.id, { status: 'read', bindings: halfConfigured });
    const projection = projectLocalGraph(graph);
    expect(projection.nodes.find(({ name }) => name === 'Alpha')?.displayStatus).toBe('');
    expect(projection.nodes.find(({ name }) => name === 'Alpha')?.tooltip).toContain('Inspection succeeded; 3 configured bindings, 3 unassigned bindings.');
    expect(projection.summary).not.toContain('incomplete');
  });

  it('keeps malformed assignment values partial instead of treating them as unset', () => {
    const owner = { id: JSON.stringify(['node', localNodeKey('Alpha')]), key: localNodeKey('Alpha'), name: 'Alpha' };
    const malformed = prepareRemoteOwnerInspection(owner, { actions: {
      Broken: 'not an assignment' as unknown as { node: string; action: string },
      Half: { node: 'Peer' }
    } });
    expect(malformed.outcome).toBe('partial');
    expect(malformed.prepared.incompleteAssignments).toBe(1);
    expect(malformed.prepared.connections.size).toBe(0);
    expect(malformed.prepared.nodes.get(owner.id)?.bindingCounts).toEqual({ set: 0, total: 1 });
    expect(malformed.prepared.eligibleRemoteOwners).toEqual([]);
  });

  it('deduplicates canonical aliases and reports the configured set count', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', actions: [
      { alias: 'Power-On', node: 'Peer', endpoint: 'Set' },
      { alias: 'Power On', node: 'Peer', endpoint: 'Set' },
      { alias: 'Unset', node: 'Peer' }
    ] }] });
    const room = [...graph.nodes.values()].find(({ name }) => name === 'Room')!;
    expect(room.bindingCounts).toEqual({ set: 1, total: 2 });
    expect(projectLocalGraph(graph).nodes.find(({ name }) => name === 'Room')?.displayStatus).toBe('');
    expect(projectLocalGraph(graph).nodes.find(({ name }) => name === 'Room')?.tooltip).toContain('Inspection succeeded; 2 configured bindings, 1 unassigned binding.');

    const allSet = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', events: [
      { alias: 'First', node: 'Peer', endpoint: 'Changed' },
      { alias: 'Second', node: 'Peer', endpoint: 'Changed' }
    ] }] });
    expect(projectLocalGraph(allSet).nodes.find(({ name }) => name === 'Room')?.displayStatus).toBe('');
    expect(projectLocalGraph(allSet).nodes.find(({ name }) => name === 'Room')?.tooltip).toContain('Inspection succeeded; 2 configured bindings, none unassigned.');
  });

  it('marks nonempty unusable assignment rows partial while leaving genuinely unbound aliases empty', () => {
    const owner = { id: JSON.stringify(['node', localNodeKey('Alpha')]), key: localNodeKey('Alpha'), name: 'Alpha' };
    const partial = prepareRemoteOwnerInspection(owner, { actions: {
      Unbound: {},
      InvalidTarget: { node: '---', action: '---' },
      '---': { node: 'Gamma', action: 'Run' }
    } });
    expect(partial.outcome).toBe('partial');
    expect(partial.prepared.incompleteAssignments).toBeGreaterThanOrEqual(1);
    expect(partial.prepared.connections.size).toBe(0);
    const empty = prepareRemoteOwnerInspection(owner, { actions: { Unbound: {} }, events: {} });
    expect(empty.outcome).toBe('read');
    expect(empty.prepared.incompleteAssignments).toBe(0);
  });

  it('prefers a usable discovery spelling and excludes unusable logical names consistently', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', actions: [
      { alias: 'Unsafe spelling', node: 'Alpha\n', endpoint: 'Set' },
      { alias: 'Usable spelling', node: 'Alpha', endpoint: 'Hold' },
      { alias: 'Unusable only', node: 'Beta💡', endpoint: 'Set' }
    ] }] });
    expect(graph.eligibleRemoteOwners.map(({ name, key }) => [name, key])).toEqual([['Alpha', localNodeKey('Alpha')]]);
    expect([...graph.nodes.values()].find((node) => node.key === localNodeKey('Alpha'))?.name).toBe('Alpha');
    expect(graph.nodes.has(JSON.stringify(['node', localNodeKey('Beta💡')]))).toBe(true);
  });

  it('includes the owning card in keyed mutation sets whenever its port rows change', () => {
    const graph = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', actions: [{ alias: 'Alpha', node: 'Alpha', endpoint: 'Set' }] }] });
    const alpha = graph.eligibleRemoteOwners[0]!;
    const delta = prepareRemoteOwnerInspection(alpha, { actions: { Existing: { node: 'Gamma', action: 'New' } } });
    const mutation = applyRemoteOwnerDelta(graph, alpha.id, delta.prepared, delta.outcome);
    expect(mutation.portIds.length).toBeGreaterThan(0);
    expect(mutation.nodeIds).toContain(alpha.id);
    expect(mutation.geometryChanged).toBe(true);
    for (const portId of mutation.portIds) {
      const port = graph.ports.get(portId)!;
      expect(mutation.nodeIds).toContain(port.nodeId);
    }
  });

  it('accounts for invalid nonempty siblings when deciding whether aliases agree', () => {
    const graphFor = (actions: NonNullable<LocalSnapshot['locals'][number]['actions']>) => buildLocalGraph({ locals: [
      { name: 'Room', readState: 'read', actions }
    ] });
    const invalidVsUsable = graphFor([
      { alias: 'Bind', node: '\t', endpoint: 'Run' },
      { alias: 'Bind', node: 'Gamma', endpoint: 'Run' }
    ]);
    expect(invalidVsUsable.conflicts).toEqual([
      { ownerId: JSON.stringify(['node', localNodeKey('Room')]), alias: 'Bind', kind: 'action', rows: 2 }
    ]);
    expect(invalidVsUsable.connections.size).toBe(0);
    expect(invalidVsUsable.nodes.has(JSON.stringify(['node', localNodeKey('Gamma')]))).toBe(false);
    expect(invalidVsUsable.nodes.get(JSON.stringify(['node', localNodeKey('Room')]))?.bindingsRead).toBe('partial');

    const invalidVsUnbound = graphFor([
      { alias: 'Bind', node: '\t' },
      { alias: 'Bind' }
    ]);
    expect(invalidVsUnbound.conflicts).toEqual([
      { ownerId: JSON.stringify(['node', localNodeKey('Room')]), alias: 'Bind', kind: 'action', rows: 2 }
    ]);
    expect(invalidVsUnbound.connections.size).toBe(0);
    expect(invalidVsUnbound.nodes.get(JSON.stringify(['node', localNodeKey('Room')]))?.bindingsRead).toBe('partial');
  });

  it.each([
    ['Gamma', 'G-amma', 'G-amma', true],
    ['Gamma💡', 'G-amma💡', 'G-amma💡', false]
  ] as const)('chooses deterministic referenced spellings for equivalent target names %s/%s', (first, second, expected, eligible) => {
    const build = (targets: string[]) => buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', actions: targets.map((node) => ({
      alias: 'Shared', node, endpoint: 'Run'
    })) }] });
    const forward = build([first, second]);
    const reverse = build([second, first]);
    const targetKey = localNodeKey(first);
    const describe = (graph: ReturnType<typeof buildLocalGraph>) => ({
      node: [...graph.nodes.values()].find(({ key }) => key === targetKey),
      eligible: graph.eligibleRemoteOwners.filter(({ key }) => key === targetKey)
    });
    expect(describe(forward)).toEqual(describe(reverse));
    expect(describe(forward).node?.name).toBe(expected);
    expect(describe(forward).eligible.length).toBe(eligible ? 1 : 0);
    expect(forward.connections.size).toBe(1);
  });

  it('keeps graph maps in place and does not scan them on an empty successful inspection', () => {
    class IterationTrackedMap<K, V> extends Map<K, V> {
      iterations = 0;
      override [Symbol.iterator](): MapIterator<[K, V]> {
        this.iterations += 1;
        return super[Symbol.iterator]();
      }
    }
    class IterationTrackedConflicts extends Array<LocalGraphConflict> {
      iterations = 0;
      override [Symbol.iterator](): ArrayIterator<LocalGraphConflict> {
        this.iterations += 1;
        return super[Symbol.iterator]();
      }
    }
    const graph = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read', actions: [
      { alias: 'A', node: 'Alpha', endpoint: 'Run' },
      { alias: 'B', node: 'Beta', endpoint: 'Run' },
      { alias: 'Collision', node: 'Disputed', endpoint: 'On' },
      { alias: 'Collision', node: 'Another', endpoint: 'Off' }
    ] }] });
    expect(graph.conflicts).toHaveLength(1);
    const nodes = new IterationTrackedMap(graph.nodes);
    const ports = new IterationTrackedMap(graph.ports);
    const connections = new IterationTrackedMap(graph.connections);
    nodes.iterations = ports.iterations = connections.iterations = 0;
    graph.nodes = nodes;
    graph.ports = ports;
    graph.connections = connections;
    const conflicts = new IterationTrackedConflicts(...graph.conflicts);
    conflicts.iterations = 0;
    graph.conflicts = conflicts;
    const originalMapReferences = { nodes: graph.nodes, ports: graph.ports, connections: graph.connections, conflicts: graph.conflicts };
    const owner = graph.eligibleRemoteOwners[0]!;
    const empty = prepareRemoteOwnerInspection(owner, {});
    const mutation = applyRemoteOwnerDelta(graph, owner.id, empty.prepared, empty.outcome);

    expect(mutation.geometryChanged).toBe(false);
    expect(graph.nodes.get(owner.id)?.inspectionState).toBe('read');
    expect(graph.nodes).toBe(originalMapReferences.nodes);
    expect(graph.ports).toBe(originalMapReferences.ports);
    expect(graph.connections).toBe(originalMapReferences.connections);
    expect(graph.conflicts).toBe(originalMapReferences.conflicts);
    expect([nodes.iterations, ports.iterations, connections.iterations, conflicts.iterations]).toEqual([0, 0, 0, 0]);
  });

  it('hands recursive inventory and binding results into the graph once', async () => {
    const origin = 'https://topology.test';
    const local = buildLocalGraph({ locals: [{ name: 'Room', readState: 'read',
      actions: [
        { alias: 'Configure Alpha', node: 'Alpha', endpoint: 'Set' },
        { alias: 'Configure Beta', node: 'Beta', endpoint: 'Set' }
      ],
      events: [{ alias: 'Hear Beta', node: 'Beta', endpoint: 'Changed' }]
    }] });
    const frozenOwners = local.eligibleRemoteOwners;
    expect(frozenOwners.map(({ name }) => name)).toEqual(['Alpha', 'Beta']);
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${origin}/REST/nodeURLs` && init?.method === 'POST') return Response.json([]);
      if (url === `${origin}/REST/nodeURLsForNode`) {
        const { name } = JSON.parse(String(init?.body)) as { name: string };
        return new Response(JSON.stringify([{ node: name, address: `${origin}/nodes/${name}/` }]), { headers: { 'Content-Type': 'application/json' } });
      }
      if (url === `${origin}/nodes/Alpha/REST/remote`) return new Response(JSON.stringify({ actions: {
        'To Beta': { node: 'Beta', action: 'Power' },
        'To Gamma': { node: 'Gamma', action: 'Run' },
        'Gamma only': { node: 'Gamma' }
      } }), { headers: { 'Content-Type': 'application/json' } });
      if (url === `${origin}/nodes/Beta/REST/remote`) return new Response(JSON.stringify({ events: {
        'Gamma changed': { node: 'Gamma', event: 'Changed' }
      } }), { headers: { 'Content-Type': 'application/json' } });
      if (url === `${origin}/nodes/Gamma/REST/remote`) return Response.json({});
      throw new Error(`Unexpected request ${url}`);
    });
    const readResults: string[] = [];
    const handle = startRemoteEnrichment({
      owners: frozenOwners,
      readers: createRemoteEnrichmentReaders(origin, fetcher),
      prepare: (owner, bindings, collectFollowUps) => prepareRemoteOwnerInspection(owner, bindings, collectFollowUps ? local.nodes : undefined),
      apply: (batch) => {
        for (const result of batch.results) {
          readResults.push(`${result.owner.name}:${result.outcome}`);
          applyRemoteEnrichmentResult(local, result);
        }
      }
    });
    await handle.idle;

    expect(readResults.sort()).toEqual(['Alpha:read', 'Beta:read', 'Gamma:read']);
    const requests = fetcher.mock.calls.map(([input, init]) => [init?.method, String(input)]);
    expect(requests).toContainEqual(['POST', `${origin}/REST/nodeURLs`]);
    expect(requests).toContainEqual(['POST', `${origin}/REST/nodeURLsForNode`]);
    expect(requests).toContainEqual(['GET', `${origin}/nodes/Gamma/REST/remote`]);
    expect(frozenOwners).toBe(local.eligibleRemoteOwners);
    expect(frozenOwners.map(({ name }) => name)).toEqual(['Alpha', 'Beta']);
    expect(local.nodes.has(JSON.stringify(['node', localNodeKey('Gamma')]))).toBe(true);
    expect([...local.nodes.values()].filter((node) => node.key === localNodeKey('Gamma'))).toHaveLength(1);
    expect(local.eligibleRemoteOwners.some(({ key }) => key === localNodeKey('Gamma'))).toBe(false); // Stage-A seed remains immutable.
    expect([...local.connections.values()]).toHaveLength(6); // Three local + two Alpha + one Beta binding.
    expect([...local.connections.values()].some((edge) => edge.ownerId === JSON.stringify(['node', localNodeKey('Alpha')]) && edge.alias === 'Gamma only')).toBe(false);
    const summary = remoteInspectionSummary(local);
    expect(summary).toMatchObject({ eligible: 2, inspected: 2, partial: 0, failed: 0, cutoff: 0, notInspected: 0 });
    expect(summary.lookup.found).toBe(2);
    expect(summary.lookup.pending).toBe(0);
    const gamma = [...local.nodes.values()].find((node) => node.key === localNodeKey('Gamma'))!;
    const beta = [...local.nodes.values()].find((node) => node.key === localNodeKey('Beta'))!;
    const gammaEvent = [...local.connections.values()].find((edge) => edge.alias === 'Gamma changed')!;
    expect(local.ports.get(gammaEvent.fromPortId)?.nodeId).toBe(gamma.id);
    expect(local.ports.get(gammaEvent.toPortId)?.nodeId).toBe(beta.id);
    const alphaAction = [...local.connections.values()].find((edge) => edge.alias === 'To Beta')!;
    expect(local.ports.get(alphaAction.fromPortId)?.nodeId).toBe(JSON.stringify(['node', localNodeKey('Alpha')]));
    expect(local.ports.get(alphaAction.toPortId)?.nodeId).toBe(beta.id);
  });
});

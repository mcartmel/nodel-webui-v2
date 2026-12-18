import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FixtureEdge, FixtureNode } from '../src/experiments/konva-canvas/fixture';
import { clampMovementDelta, incidentMovementEdges, movementRange } from '../src/experiments/konva-canvas/selection-move';
import { SESSION_LAYOUT_WORLD_LIMIT } from '../src/experiments/konva-canvas/session-layout';

const mainSource = readFileSync(resolve(process.cwd(), 'src/experiments/konva-canvas/main.ts'), 'utf8');
const handler = (name: 'dragstart' | 'dragmove' | 'dragend') => {
  const start = mainSource.indexOf(`group.on('${name}'`);
  const next = name === 'dragstart' ? 'group.on(\'dragmove\'' : name === 'dragmove' ? 'group.on(\'dragend\'' : 'return group;';
  const end = mainSource.indexOf(next, start + 1);
  return mainSource.slice(start, end < 0 ? undefined : end);
};

const node: FixtureNode = { id: 'moving', name: 'Moving', x: 0, y: 0, width: 218,
  ports: [{ id: 'out', label: 'out', direction: 'out', side: 'right' }] };
const peer: FixtureNode = { id: 'peer', name: 'Peer', x: 100, y: 220, width: 218,
  ports: [{ id: 'in', label: 'in', direction: 'in', side: 'left' }] };
const edge: FixtureEdge = { id: 'incident', from: { nodeId: node.id, portId: 'out' }, to: { nodeId: peer.id, portId: 'in' } };

describe('Konva direct wire lifecycle integration', () => {
  it('shares one movement lifetime between native Pan and Select; camera paths never settle wires', () => {
    const start = handler('dragstart');
    const move = handler('dragmove');
    const end = handler('dragend');
    expect(mainSource.indexOf("group.on('dragstart'")).toBeLessThan(mainSource.indexOf("group.on('dragmove'"));
    expect(mainSource.indexOf("group.on('dragmove'")).toBeLessThan(mainSource.indexOf("group.on('dragend'"));
    expect(start).toContain('const selected = moveSelection.snapshot.selected');
    expect(start).toContain('selected.has(node.id) ? [...selected].filter(id => cardGroups.get(id)?.isVisible()) : [node.id]');
    expect(start).toContain('beginSceneMovement(node.id, memberIds, true)');
    expect(mainSource).toContain('beginSceneMovement(anchorId, memberIds, false)');
    expect(move).toContain('movement.update(');
    expect(end).toContain('if (event.evt instanceof Event) cancelCanvasInput()');
    const panZoomAndReset = mainSource.slice(mainSource.indexOf('function setZoom'), mainSource.indexOf('function initialize'));
    expect(panZoomAndReset).not.toContain('updateWireGeometry');
  });

  it('unions incident wires once for both endpoints of a moved group', () => {
    const union = incidentMovementEdges([node.id, peer.id], new Map([[node.id, new Set([edge.id])], [peer.id, new Set([edge.id, 'other'])]]));
    expect([...union]).toEqual([edge.id, 'other']);
  });

  it('clips the common delta rather than flattening members against the world limits', () => {
    const limit = SESSION_LAYOUT_WORLD_LIMIT;
    const origins = [{ x: limit - 18, y: 30 }, { x: limit - 60, y: -limit + 12 }];
    const range = movementRange(origins);
    expect(clampMovementDelta({ x: 400, y: -220 }, range)).toEqual({ x: 18, y: -12 });
    expect(clampMovementDelta({ x: 0, y: 0 }, range)).toEqual({ x: 0, y: 0 });
    expect(clampMovementDelta({ x: -6, y: 60 }, range)).toEqual({ x: -6, y: 60 });
  });

  it('uses direct geometry independent of query string router flags', () => {
    expect(mainSource).toContain('renderedWire(directCurves(edge, nodeById, directStyle))');
    expect(mainSource).not.toContain("query.get('router')");
  });
});

describe('Konva layout save integration', () => {
  it('schedules for settled interactions only; the resize observer never schedules a write', () => {
    expect(mainSource).toContain('localMode ? new SessionLayoutWriter(persistSessionLayout) : undefined');
    const begin = mainSource.slice(mainSource.indexOf('function beginSceneMovement'), mainSource.indexOf('const beginSelectionMove:'));
    expect(begin).toContain('setPersistenceGesture(true)');
    expect(begin).not.toContain('sessionLayoutWriter?.schedule()');
    expect(handler('dragmove')).not.toContain('sessionLayoutWriter');
    expect(begin).toContain('settleMovedCards(mounted, after)');
    const persist = mainSource.slice(mainSource.indexOf('function settleMovedCards'), mainSource.indexOf('function beginSceneMovement'));
    expect(persist).toContain('rememberedState.operatorLayoutSettled({ positions: durable },');
    expect(begin).toContain('state.operatorLayoutSettled(deltaToSave)');
    expect(begin).toContain('state.commitLayout(deltaToSave, ownsMove)');
    expect(persist).toMatch(/pendingSessionMoveIds\.add\(id\);\s*sessionLayoutWriter\.schedule\(\)/u);
    const gestureWriter = mainSource.slice(mainSource.indexOf('function setPersistenceGesture'), mainSource.indexOf('\n}', mainSource.indexOf('function setPersistenceGesture')));
    expect(gestureWriter).toContain('sessionLayoutWriter?.setGestureActive(active)');
    expect(gestureWriter).toContain('rememberedState?.setGesture(active)');
    const panStart = mainSource.indexOf("stage.on('dragstart.sessionLayout'");
    const panEnd = mainSource.indexOf("stage.on('dragend.sessionLayout'");
    const resize = mainSource.indexOf('const observer = new ResizeObserver');
    expect(panStart).toBeGreaterThan(0);
    expect(panEnd).toBeGreaterThan(panStart);
    expect(mainSource.slice(panStart, panEnd)).toContain('setPersistenceGesture(true)');
    expect(mainSource.slice(panStart, panEnd)).not.toContain('sessionLayoutWriter?.schedule()');
    expect(mainSource.slice(panEnd, resize)).toContain('saveCamera()');
    const saveCamera = mainSource.slice(mainSource.indexOf('function saveCamera'), mainSource.indexOf('\n}', mainSource.indexOf('function saveCamera')));
    expect(saveCamera).toContain('sessionLayoutWriter?.schedule()');
    expect(mainSource.slice(resize, mainSource.indexOf('observer.observe(stageHost)', resize))).not.toContain('sessionLayoutWriter');
  });

  it('updates placement occupancy for cards moved by Arrange', () => {
    const start = mainSource.indexOf('function arrangeScene(');
    const arrange = mainSource.slice(start, mainSource.indexOf('\n}', start));
    expect(arrange).toMatch(/group\.position\(point\);\s*localFraming\.updateCard\(node\);\s*if \(rememberedOccupancy\) syncEdgeCardGeometry\(node\);/u);
    expect(mainSource).toContain('if (node) rememberedOccupancy?.update(origin ? { ...node, ...origin } : node)');
  });

  it('flushes before the BFCache branch, retains the frozen stage, and does not restore it again on pageshow', () => {
    const hide = mainSource.indexOf('const onPageHide = (event: PageTransitionEvent)');
    const flush = mainSource.indexOf('sessionLayoutWriter?.flush()', hide);
    const cacheReturn = mainSource.indexOf('if (event.persisted) return', hide);
    const destroy = mainSource.indexOf('stage?.destroy()', hide);
    expect(flush).toBeGreaterThan(hide);
    expect(cacheReturn).toBeGreaterThan(flush);
    expect(destroy).toBeGreaterThan(cacheReturn);
    const restore = mainSource.indexOf('const saved = localMode ? readSessionLayout(getSessionStorage) : undefined;');
    const backupSnapshot = mainSource.indexOf('const unmountedLayout = stage ? undefined : readSessionLayout(getSessionStorage);');
    const pageshow = mainSource.indexOf('const onPageShow = (event: PageTransitionEvent)');
    expect(restore).toBeGreaterThan(0);
    expect(mainSource.slice(backupSnapshot, mainSource.indexOf('const progress:', backupSnapshot)))
      .toContain('stage ? undefined : readSessionLayout(getSessionStorage)');
    const mount = mainSource.slice(mainSource.indexOf('mount(graph, drawn)'), mainSource.indexOf('const visibleGraph', mainSource.indexOf('mount(graph, drawn)')));
    expect(mount.match(/readSessionLayout\(getSessionStorage\)/g)).toHaveLength(1);
    expect(mainSource.slice(pageshow, hide)).not.toContain('readSessionLayout');
  });

  it('restores placements before adding cards and permits off-screen restored cameras to finish startup', () => {
    const mount = mainSource.slice(mainSource.indexOf('mount(graph, drawn)'));
    expect(mount.indexOf('placement.restoreInitialLocalCards')).toBeGreaterThan(mount.indexOf('projection.projectLocalGraph'));
    expect(mount.indexOf('placement.restoreInitialLocalCards')).toBeLessThan(mount.indexOf('installGraph(first.nodes, first.edges, active)'));
    const add = mainSource.slice(mainSource.indexOf('addCard(node: FixtureNode)'), mainSource.indexOf('addWire(edge: FixtureEdge)'));
    expect(add.indexOf('restoreLateCard?.(node)')).toBeGreaterThan(0);
    expect(add.indexOf('restoreLateCard?.(node)')).toBeLessThan(add.indexOf('nodeById.set(node.id, node)'));
    const firstDraw = mainSource.slice(mainSource.indexOf('function afterInitialTopologyDraw'), mainSource.indexOf('\n function initialConnectedBounds'));
    expect(firstDraw).toContain('if (!restoredLayout && !cardInk) return');
    // Thin-wire ink is best-effort diagnostic evidence only; a downsampled
    // sample must not hold startup after visible cards have painted.
    expect(firstDraw).toContain('if (cardInk && (!needsWire || hasInk(wires))) performance.mark(\'topology:first-populated-draw\')');
    expect(firstDraw).toMatch(/detach\(\);\s*performance\.mark\('topology:first-map-painted'\);\s*drawn\(\);/u);
    expect(mount).toContain('afterInitialTopologyDraw(drawn, restoredCards || initialSessionCamera !== undefined)');
  });
});

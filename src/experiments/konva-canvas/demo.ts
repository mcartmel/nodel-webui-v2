import { NODE_WIDTH, type FixtureEdge, type FixtureNode, type FixturePort, type PortDirection, type PortSide } from './fixture';

const port = (id: string, label: string, direction: PortDirection, side: PortSide): FixturePort => ({ id, label, direction, side });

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
  const nodes: FixtureNode[] = [];
  const edges: FixtureEdge[] = [];
  for (let tile = 0; tile < motifCount; tile += 1) {
    const prefix = tile === 0 ? '' : `tile-${String(tile + 1).padStart(2, '0')}-`;
    const dx = (tile % columns) * 1320;
    const dy = Math.floor(tile / columns) * 1100;
    const included = Math.min(fixtureNodes.length, nodeCount - nodes.length);
    const nodeIds = new Set(fixtureNodes.slice(0, included).map(node => node.id));
    for (const node of fixtureNodes.slice(0, included)) nodes.push({ ...node, id: `${prefix}${node.id}`, x: node.x + dx, y: node.y + dy, ports: [...node.ports] });
    for (const edge of fixtureEdges) {
      if (!nodeIds.has(edge.from.nodeId) || !nodeIds.has(edge.to.nodeId)) continue;
      edges.push({ ...edge, id: `${prefix}${edge.id}`, from: { ...edge.from, nodeId: `${prefix}${edge.from.nodeId}` }, to: { ...edge.to, nodeId: `${prefix}${edge.to.nodeId}` } });
    }
  }
  return { nodes, edges };
}

export function validateFixture(): string[] {
  const issues: string[] = [];
  const nodes = new Map(fixtureNodes.map(node => [node.id, node]));
  if (nodes.size !== 9) issues.push(`Expected nine unique nodes, got ${nodes.size}`);
  if (fixtureEdges.length !== 14 || new Set(fixtureEdges.map(edge => edge.id)).size !== fixtureEdges.length) issues.push('Expected fourteen uniquely identified edges');
  for (const node of fixtureNodes) {
    if (new Set(node.ports.map(item => item.id)).size !== node.ports.length) issues.push(`Duplicate port on ${node.id}`);
    for (const item of node.ports) if (!item.id || !item.label.trim()) issues.push(`Invalid port on ${node.id}`);
  }
  for (const edge of fixtureEdges) {
    const source = nodes.get(edge.from.nodeId), target = nodes.get(edge.to.nodeId);
    if (!source || !target) { issues.push(`Unknown node on ${edge.id}`); continue; }
    if (source.ports.find(item => item.id === edge.from.portId)?.direction !== 'out') issues.push(`Invalid output on ${edge.id}`);
    if (target.ports.find(item => item.id === edge.to.portId)?.direction !== 'in') issues.push(`Invalid input on ${edge.id}`);
  }
  return issues;
}

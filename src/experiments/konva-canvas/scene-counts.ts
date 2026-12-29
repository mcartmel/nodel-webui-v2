/** Published materialised scene totals, excluding cards and wires not yet projected. */
export type SceneCounts = Readonly<{
  nodes: Readonly<{ current: number; lastKnown: number; total: number }>;
  connections: Readonly<{ current: number; lastKnown: number; total: number }>;
}>;

export const sceneCountsEvent = 'canvas-scene-counts';

export function splitSceneCount(total: number, lastKnown: number): SceneCounts['nodes'] {
  return { current: total - lastKnown, lastKnown, total };
}

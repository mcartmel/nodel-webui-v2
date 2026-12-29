import { expect, test } from 'vitest';
import { cacheChecks, hydratedWithin20s, verifyRollout } from './konva-rollout';

function reports(): Parameters<typeof verifyRollout> {
  const repeats = [1, 2, 3, 4, 5];
  const scenarios = ['synthetic-compat', 'local-compat', 'local-small-group', 'local-dense-group'];
  const bounded = { status: 'complete', baseline: { root: 'frozen' }, repeats: 5, errors: [],
    runs: scenarios.flatMap(scenario => ['baseline', 'candidate'].flatMap(root => repeats.map(repeat => {
      const frameGapP95Ms = (root === 'baseline' ? 50 : 60) + repeat - 3;
      const result = scenario.endsWith('compat') ? {
        drag: { frameGapP95Ms }, pan: { frameGapP95Ms }, zoom: { frameGapP95Ms }, firstUsablePaint: frameGapP95Ms
      } : { frameGapP95Ms };
      return { scenario, root, repeat, result };
    }))),
    pairedComparisons: scenarios.map(scenario => Object.fromEntries((scenario.endsWith('compat')
      ? ['drag', 'pan', 'zoom', ...(scenario === 'local-compat' ? ['firstUsablePaint'] : [])] : ['groupMove'])
      .map(name => [`${scenario}.${name}`, { baselineMedianMs: 50, candidateMedianMs: 60, exceedsProvisionalTolerance: false }]))) };
  const remembered = { status: 'complete', section6PerformanceExtension: { passed: true },
    defaultGate: { enabled: true, failedChecks: [], checks: Object.fromEntries(cacheChecks.map(key => [key, true])),
      coldCacheOffGestureP95Ms: 59, warmWireGestureP95Ms: 49 },
    runs: [
      ...repeats.map(i => ({ run: `warm-node-plus-wire-r${i}`, dataHydration: { atMs: 20_000 }, styleToRedraw: {
        actualStyle: true, wireLayerDrawSceneObserved: true, idleWindowDisjoint: true,
         before: { ready: true, style: 'straight', revision: 1 }, after: { ready: true, style: 'curved', revision: 2, lastRouteDrawAtMs: 305 },
        drawAt: 300, styleSelectionStartMs: 200, latencyMs: 100 } })),
      ...['node-only', 'sparse-900', 'dashed-700', 'muted-700'].map(name => ({ run: `warm-${name}-r1`, dataHydration: { atMs: 500 } })),
      ...repeats.flatMap(i => ['on', 'off'].map(mode => ({ run: `cold-live-${mode}-r${i}`, dataHydration: { atMs: 112_000 } })))
    ] };
  return [bounded, remembered];
}

test('accepts inclusive warm and style limits without applying the warm deadline to cold runs', () => {
  expect(hydratedWithin20s(112_000)).toBe(false);
  expect(verifyRollout(...reports()).rollout).toBe(true);
});

test('a cache pass cannot replace missing peers or excuse a version regression', () => {
  const [bounded, remembered] = reports();
  bounded.runs.pop();
  expect(verifyRollout(bounded, remembered).rollout).toBe(false);
  const [other] = reports();
  other.pairedComparisons[0]!['synthetic-compat.drag']!.candidateMedianMs = 70;
  expect(verifyRollout(other, remembered).rollout).toBe(false);
});

test('rejects even one empty raw candidate despite passing summaries', () => {
  const [bounded, remembered] = reports();
  bounded.runs.find(run => run.root === 'candidate')!.result = {};
  expect(verifyRollout(bounded, remembered)).toMatchObject({ matched: false, rollout: false });
});

test.each([
  ['synthetic-compat', { drag: { frameGapP95Ms: 10_000 } }],
  ['local-compat', { firstUsablePaint: 10_000 }],
  ['local-dense-group', { frameGapP95Ms: 10_000 }]
] as const)('rejects raw %s regression with unchanged summary', (scenario, change) => {
  const [bounded, remembered] = reports();
  for (const run of bounded.runs) {
    if (run.root === 'candidate' && run.scenario === scenario && run.repeat <= 3) Object.assign(run.result!, change);
  }
  expect(verifyRollout(bounded, remembered)).toMatchObject({ matched: false, rollout: false });
});

test('every cache check independently blocks rollout', () => {
  for (const check of cacheChecks) {
    const [bounded, remembered] = reports();
    remembered.defaultGate.checks[check] = false;
    expect(verifyRollout(bounded, remembered).rollout, check).toBe(false);
  }
});

test('rejects a completed but late warm run even in a legacy passing report', () => {
  const [bounded, remembered] = reports();
  remembered.runs[0]!.dataHydration.atMs = 20_001;
  expect(verifyRollout(bounded, remembered).rollout).toBe(false);
});

test('requires all five confirmed draws and independently checks actual median latency', () => {
  const [bounded, remembered] = reports();
  remembered.runs[0]!.styleToRedraw!.wireLayerDrawSceneObserved = false;
  expect(verifyRollout(bounded, remembered).rollout).toBe(false);
  const [, slow] = reports();
  for (const run of slow.runs.slice(0, 3)) Object.assign(run.styleToRedraw!, { latencyMs: 101, drawAt: 301 });
  expect(verifyRollout(bounded, slow)).toMatchObject({ rollout: false, styleMedianMs: 101 });
});

test('does not count a style draw without a newer geometry revision', () => {
  const [bounded, remembered] = reports();
  const draw = remembered.runs[0]!.styleToRedraw!;
  draw.after.revision = draw.before.revision;
  expect(verifyRollout(bounded, remembered)).toMatchObject({ matched: true, cache: true, style: false, rollout: false });
});

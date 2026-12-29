// Node 24: node test/konva-rollout.ts <bounded measurements.json> <remembered-map-perf.json>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const hydratedWithin20s = (navigationElapsedMs: number) =>
  Number.isFinite(navigationElapsedMs) && navigationElapsedMs >= 0 && navigationElapsedMs <= 20_000;

export const cacheChecks = [
  'minimumFivePairedRuns', 'trulyEmptyColdOffOn', 'firstPaintProvesVisibleCardsAndInk',
  'warmWireFirstPaintProvesVisibleWireInk', 'visibleCardAndInkDuringGesture', 'coldFirstPaintNoRegression',
  'noAdditionalColdRestStarts', 'warmWireGestureNoRegression', 'warmMapPaintBeforeFirstRestResponse',
  'zeroWarmPostHydrationDrawOps', 'boundedRequestConcurrency', 'requestStartRateWithinFourTokenBucket',
  'warmNoRemoteOwnerRequestStarts', 'idbReadUnder120ms', 'fullWarmHydration', 'estimatedPayloadUnder8MiB', 'scenarioAssertionsPass'
];
const fields = ['synthetic-compat.drag', 'synthetic-compat.pan', 'synthetic-compat.zoom', 'local-compat.drag',
  'local-compat.pan', 'local-compat.zoom', 'local-compat.firstUsablePaint', 'local-small-group.groupMove', 'local-dense-group.groupMove'];
type Comparison = { baselineMedianMs: number; candidateMedianMs: number; exceedsProvisionalTolerance: boolean };
type Bounded = { status: string; baseline: { root: string }; repeats: number; errors: unknown[];
  pairedComparisons: Record<string, Comparison>[]; runs: { root: string; scenario: string; repeat: number; result: unknown }[] };
type Style = { actualStyle: boolean; wireLayerDrawSceneObserved: boolean; idleWindowDisjoint: boolean;
  before: { ready: boolean; style: string; revision: number }; after: { ready: boolean; style: string; revision: number; lastRouteDrawAtMs: number };
  drawAt: number; styleSelectionStartMs: number; latencyMs: number };
type Remembered = { status: string; defaultGate: { enabled: boolean; checks: Record<string, boolean>; failedChecks: string[];
  coldCacheOffGestureP95Ms: number; warmWireGestureP95Ms: number }; section6PerformanceExtension: { passed: boolean };
  runs: { run: string; dataHydration: { atMs: number }; styleToRedraw?: Style }[] };

function rawMedian(runs: Bounded['runs'], root: string, field: string) {
  const [scenario, measure] = field.split('.');
  const values = new Map<number, number>();
  for (const run of runs) {
    if (run.root !== root || run.scenario !== scenario) continue;
    const { repeat, result } = run;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5 || values.has(repeat) ||
        !result || typeof result !== 'object' || !measure) return null;
    const data = result as Record<string, unknown>;
    const gesture = measure === 'groupMove' ? data : data[measure];
    const value = measure === 'firstUsablePaint' ? data.firstUsablePaint :
      (gesture as { frameGapP95Ms?: unknown } | null)?.frameGapP95Ms;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
    values.set(repeat, value);
  }
  return values.size === 5 ? [...values.values()].sort((a, b) => a - b)[2]! : null;
}

export function verifyRollout(bounded: Bounded, remembered: Remembered) {
  const comparisons = new Map(bounded.pairedComparisons.flatMap(group => Object.entries(group)));
  const matched = bounded.status === 'complete' && bounded.errors.length === 0 && !!bounded.baseline?.root &&
    bounded.repeats === 5 && fields.every(field => {
      const metric = comparisons.get(field);
      if (!metric || metric.exceedsProvisionalTolerance !== false) return false;
      const base = rawMedian(bounded.runs, 'baseline', field);
      const current = rawMedian(bounded.runs, 'candidate', field);
      return base !== null && current !== null && base === metric.baselineMedianMs && current === metric.candidateMedianMs &&
        current - base <= Math.max(base * .1, 16.7);
    });
  const gate = remembered.defaultGate;
  const warm = remembered.runs.filter(r => r.run.startsWith('warm-'));
  // Old reports recorded completion, not the deadline. Recheck navigation-relative timestamps.
  const cache = remembered.status === 'complete' && remembered.runs.length === 19 && gate.enabled === true &&
    gate.failedChecks.length === 0 && cacheChecks.every(name => gate.checks[name] === true) &&
    Object.values(gate.checks).every(value => value === true) && warm.length === 9 && warm.every(r => hydratedWithin20s(r.dataHydration?.atMs));
  const samples = warm.filter(r => /^warm-node-plus-wire-r[1-5]$/.test(r.run));
  const times = samples.flatMap(({ styleToRedraw: s }) => {
    if (s?.actualStyle !== true || s.wireLayerDrawSceneObserved !== true || s.idleWindowDisjoint !== true ||
        s.before?.ready !== true || s.after?.ready !== true || s.before.style !== 'straight' || s.after.style !== 'curved' ||
        !Number.isInteger(s.before.revision) || !Number.isInteger(s.after.revision) || s.after.revision <= s.before.revision ||
        !Number.isFinite(s.after.lastRouteDrawAtMs) || s.after.lastRouteDrawAtMs < s.drawAt || !Number.isFinite(s.styleSelectionStartMs) || !Number.isFinite(s.drawAt) ||
        !Number.isFinite(s.latencyMs) || s.latencyMs < 0 || Math.abs(s.drawAt - s.styleSelectionStartMs - s.latencyMs) > .001) return [];
    return [s.latencyMs];
  });
  const styleMedianMs = times.length === 5 && new Set(samples.map(s => s.run)).size === 5 ? times.sort((a,b) => a-b)[2]! : null;
  const style = remembered.section6PerformanceExtension?.passed === true && styleMedianMs !== null && styleMedianMs <= 100;
  return { rollout: matched && cache && style, matched, cache, style, styleMedianMs,
    cacheOnlyGestureP95Ms: { coldOff: gate.coldCacheOffGestureP95Ms, warmWire: gate.warmWireGestureP95Ms } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const verdict = verifyRollout(JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Bounded,
    JSON.parse(readFileSync(process.argv[3]!, 'utf8')) as Remembered);
  process.stdout.write(`${JSON.stringify(verdict)}\n`);
  if (!verdict.rollout) process.exitCode = 1;
}

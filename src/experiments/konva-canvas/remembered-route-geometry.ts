import { isSafeLayoutPoint } from './session-layout';

type Point = Readonly<{ x: number; y: number }>;
type Anchor = Readonly<{ side: 'left' | 'right'; point: Point }>;
type Fork = 'source' | 'target';
interface Corridor {
  readonly version: 1;
  readonly source: Anchor;
  readonly target: Anchor;
  readonly sourceLead: Point;
  readonly targetLead: Point;
  readonly bends: readonly Point[];
  readonly fork?: Fork;
  readonly cornerRadius?: 4 | 6 | 12;
}

/** Legacy persisted geometry. Never interpreted by the direct renderer. */
export type RememberedRouteGeometry = Corridor & ({ readonly family: 'corridor'; readonly elbow?: 'spline' } |
  { readonly family: 'direct'; readonly departure: number; readonly arrival: number });

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (row: Record<string, unknown>, keys: readonly string[]) => Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
function point(row: unknown): Point | undefined {
  if (record(row) && exact(row, ['x', 'y']) && typeof row.x === 'number' && typeof row.y === 'number' && isSafeLayoutPoint(row.x, row.y)) {
    return { x: row.x, y: row.y };
  }
  return undefined;
}
function anchor(row: unknown): Anchor | undefined {
  if (!record(row) || !exact(row, ['side', 'point']) || (row.side !== 'left' && row.side !== 'right')) return;
  const p = point(row.point);
  return p && { side: row.side, point: p };
}
const sign = (socket: Anchor) => socket.side === 'right' ? 1 : -1;
const validLead = (s: Anchor, lead: Point) => s.point.y === lead.y && (lead.x - s.point.x) * sign(s) > 0;
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

// The v1 hint schema checked runs after ignoring duplicates and points on a
// continuing straight segment. Keep that validation, without normalizing the
// persisted bends: the original data must survive export and re-import.
function legacyValidationRuns(points: readonly Point[]): Point[] {
  const runs: Point[] = [];
  for (const point of points) {
    const b = runs.at(-1), a = runs.at(-2);
    if (b && same(b, point)) continue;
    if (a && b && ((a.x === b.x && b.x === point.x && (b.y - a.y) * (point.y - b.y) > 0) ||
      (a.y === b.y && b.y === point.y && (b.x - a.x) * (point.x - b.x) > 0))) runs.pop();
    runs.push(point);
  }
  return runs;
}

export function decodeRememberedRouteGeometry(value: unknown): RememberedRouteGeometry | undefined {
  if (!record(value) || value.version !== 1 || (value.family !== 'corridor' && value.family !== 'direct')) return;
  const { family, fork, cornerRadius, elbow, departure, arrival } = value;
  if (!exact(value, ['version', 'family', 'source', 'target', 'sourceLead', 'targetLead', 'bends',
    ...(elbow === undefined ? [] : ['elbow']),
    ...(fork === undefined ? [] : ['fork']), ...(cornerRadius === undefined ? [] : ['cornerRadius']), ...(family === 'direct' ? ['departure', 'arrival'] : [])])) return;
  if (fork !== undefined && fork !== 'source' && fork !== 'target') return;
  if (elbow !== undefined && (family !== 'corridor' || elbow !== 'spline')) return;
  if (cornerRadius !== undefined && (family !== 'corridor' || (cornerRadius !== 4 && cornerRadius !== 6 && cornerRadius !== 12))) return;
  const source = anchor(value.source), target = anchor(value.target);
  const sourceLead = point(value.sourceLead), targetLead = point(value.targetLead);
  if (!source || !target || !sourceLead || !targetLead || !validLead(source, sourceLead) || !validLead(target, targetLead) ||
    !Array.isArray(value.bends) || value.bends.length > 32) return;
  const bends: Point[] = [];
  for (const raw of value.bends as unknown[]) {
    const bend = point(raw);
    if (!bend) return;
    bends.push(bend);
  }
  const runs = legacyValidationRuns([source.point, sourceLead, ...bends, targetLead, target.point]);
  if (runs.length < 2) return;
  let hasFork = false;
  for (let i = 1; i < runs.length; ++i) {
    const a = runs[i - 1]!, b = runs[i]!, previous = runs[i - 2];
    if (a.x !== b.x && a.y !== b.y) {
      // A legacy fork permits one short oblique segment next to a socket stem.
      const local = fork === 'source' ? i === 2 && same(a, sourceLead) && (b.x - a.x) * sign(source) > 0 :
        fork === 'target' && i === runs.length - 2 && same(b, targetLead) && (a.x - b.x) * sign(target) > 0;
      if (!local || hasFork || Math.abs(a.x - b.x) > 64 || Math.abs(a.y - b.y) > 128) return;
      hasFork = true;
    }
    if (previous && ((previous.x === a.x && a.x === b.x) || (previous.y === a.y && a.y === b.y))) return;
  }
  if (hasFork !== (fork !== undefined)) return;
  const base: Corridor & { family: typeof family } = { version: 1, family, source, target, sourceLead, targetLead, bends,
    ...(fork ? { fork } : {}), ...(cornerRadius === undefined ? {} : { cornerRadius }) };
  if (family === 'corridor') return { ...base, family, ...(elbow ? { elbow } : {}) };
  const gap = (target.point.x - source.point.x) * sign(source);
  if (!hasFork && source.side !== target.side && gap > 0 && typeof departure === 'number' && typeof arrival === 'number' &&
    departure >= 0 && arrival >= 0 && departure + arrival <= gap + 1e-7) return { ...base, family, departure, arrival };
  return undefined;
}

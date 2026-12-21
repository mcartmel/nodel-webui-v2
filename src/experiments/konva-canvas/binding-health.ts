import { normalizeBindingStatus } from '../../features/bindings-model';
import { isWellFormedUtf16 } from '../../utils/node-name';
import { isRecord } from '../../utils/records';
import { localNodeKey } from './local-graph';
import { javaSimpleNameKey } from './local-simple-name';

export type BindingHealthKind = 'action' | 'event';

export interface BindingHealthSample {
  readonly node: string;
  readonly endpoint: string;
  readonly state: string;
  readonly seq?: number;
  readonly timestamp?: string;
}

const bindingFields = {
  action: { endpoint: 'action', seq: 'bindingStateSeqNum', timestamp: 'bindingStateTimestamp' },
  event: { endpoint: 'eventPoint', seq: 'statusSeq', timestamp: 'statusTimestamp' }
} as const;

const maxAliases = 8192;
const unbound = localNodeKey('unbound');
// These names are compared, never used as URL path segments.
const controlNameCharacters = /\p{Cc}/u;
const wireTimestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}(?:Z|[+-]\d\d:\d\d)$/;

const own = (row: Record<string, unknown>, key: string): unknown => Object.hasOwn(row, key) ? row[key] : undefined;
const usableName = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 1024 && isWellFormedUtf16(value)
  && !controlNameCharacters.test(value) && javaSimpleNameKey(value) !== '';
const validSequence = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const validTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && wireTimestamp.test(value) && Number.isFinite(Date.parse(value));

/**
 * Pinned Java 1975607: GET the caller's remoteActions or the subscriber's remoteEvents.
 * One collection per needed kind, with no alias-only activity fallback. The transport
 * must enforce its own response-byte limit; this decoder bounds retained rows/strings.
 * An absent map entry means no usable evidence, not a healthy or failed binding.
 * Consume only the alias entry from the current owner's request for this kind.
 */
export function decodeBindingHealth(raw: unknown, kind: BindingHealthKind): ReadonlyMap<string, BindingHealthSample> {
  const result = new Map<string, BindingHealthSample>();
  if (!isRecord(raw)) return result;
  const seen = new Set<string>();
  const fields = bindingFields[kind];
  let count = 0;
  for (const alias in raw) {
    if (!Object.hasOwn(raw, alias)) continue;
    if (++count > maxAliases) return new Map();
    if (!usableName(alias)) continue;
    const key = localNodeKey(alias);
    if (seen.has(key)) {
      result.delete(key);
      continue;
    }
    seen.add(key);
    const row = raw[alias];
    if (!isRecord(row)) continue;
    const name = own(row, 'name');
    const node = own(row, 'node');
    const endpoint = own(row, fields.endpoint);
    const state = own(row, 'bindingState');
    if (name !== alias || !usableName(node) || !usableName(endpoint)
      || typeof state !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(state)) continue;
    if ((Object.hasOwn(row, 'closed') && row.closed !== false)
      || (Object.hasOwn(row, 'isUnbound') && row.isUnbound !== false)) continue;
    if (kind === 'event') {
      // Java emits both spellings today. Neither legacy field on its own proves state/target.
      if ((Object.hasOwn(row, 'event') && row.event !== endpoint)
        || (Object.hasOwn(row, 'status') && row.status !== state)) continue;
      // Events omit isUnbound and use this sentinel for each unset field. An
      // Empty sample with that spelling cannot distinguish a literal assignment.
      if (state === 'Empty' && (localNodeKey(node) === unbound || localNodeKey(endpoint) === unbound)) continue;
    }
    const seq = own(row, fields.seq);
    const timestamp = own(row, fields.timestamp);
    if ((seq !== undefined && !validSequence(seq)) || (timestamp !== undefined && !validTimestamp(timestamp))) continue;
    result.set(key, { node, endpoint, state, ...(seq === undefined ? {} : { seq }), ...(timestamp === undefined ? {} : { timestamp }) });
  }
  return result;
}

export type BindingHealthState = 'unknown' | 'wired' | 'transitional' | 'fault';

export function classifyBindingHealthState(state: unknown, kind: BindingHealthKind): BindingHealthState {
  const normalized = normalizeBindingStatus(state);
  if (normalized === 'Wired') return 'wired';
  if (normalized !== 'Unwired') return 'unknown';
  if (state === 'Empty' || state === 'Resolved') return 'transitional';
  return state === 'ResolutionFailure' || state === (kind === 'action' ? 'MissingActionPoint' : 'MissingEventPoint') ? 'fault' : 'unknown';
}

/** The coordinator supplies one scope per current, unambiguous configured wire. */
export interface BindingHealthScope {
  readonly ownerKey: string;
  readonly kind: BindingHealthKind;
  readonly alias: string;
  readonly node: string;
  readonly endpoint: string;
  /** Identifies the trusted route and known runtime incarnation. Rotate on a verified reset. */
  readonly routeKey: string;
  /** Invalidate on retarget, save, removal or alias reuse, even for identical names. */
  readonly configurationRevision: number;
}

export interface BindingHealthRequest {
  readonly scope: BindingHealthScope;
  /** Independent network-read generation. Capture at request start; use the latest as current. */
  readonly generation: number;
}

export interface BindingHealthObservation extends BindingHealthRequest {
  /** Local monotonic observation time, not the runtime's transition timestamp. */
  readonly observedAt: number;
  /** Undefined for unsuccessful, partial/untrusted or missing evidence for this binding. */
  readonly sample?: BindingHealthSample;
}

export interface BindingHealthPolicy {
  /** Bound repeat confirmation by the coordinator's grace period and actual sweep cadence. */
  readonly graceMs: number;
  readonly maxAgeMs: number;
}

type Watermark = Pick<BindingHealthSample, 'seq' | 'timestamp' | 'state'>;

export interface BindingHealthEvidence extends BindingHealthObservation {
  readonly status: BindingHealthState;
  readonly watermark?: Watermark;
  readonly requiresAdvance?: true;
  readonly transitionalSince?: number;
}

function sameScope(a: BindingHealthScope, b: BindingHealthScope): boolean {
  return a.ownerKey === b.ownerKey && a.kind === b.kind && a.routeKey === b.routeKey
    && a.configurationRevision === b.configurationRevision && localNodeKey(a.alias) === localNodeKey(b.alias)
    && localNodeKey(a.node) === localNodeKey(b.node) && localNodeKey(a.endpoint) === localNodeKey(b.endpoint);
}

function compareWatermark(previous: Watermark | undefined, sample: BindingHealthSample): 'same' | 'advanced' | 'invalid' | 'unavailable' {
  if (!previous) return 'unavailable';
  const { seq, timestamp } = sample;
  const time = timestamp === undefined ? undefined : Date.parse(timestamp);
  const oldTime = previous.timestamp === undefined ? undefined : Date.parse(previous.timestamp);
  if (previous.seq !== undefined && (seq === undefined || seq < previous.seq)) return 'invalid';
  if (oldTime !== undefined && (time === undefined || time < oldTime)) return 'invalid';
  if (previous.seq !== undefined && previous.seq === seq) {
    return time === oldTime && sample.state === previous.state ? 'same' : 'invalid';
  }
  if (seq !== undefined || time !== oldTime) return 'advanced';
  if (time !== undefined) return sample.state === previous.state ? 'same' : 'invalid';
  return 'unavailable';
}

function isFresh(observedAt: number, now: number, maxAgeMs: number): boolean {
  const age = now - observedAt;
  return Number.isFinite(maxAgeMs) && age >= 0 && age <= maxAgeMs;
}

/** Use on render/inspection; advancing local time alone does not confirm a transitional fault. */
export function bindingHealthAt(evidence: BindingHealthEvidence | undefined, scope: BindingHealthScope, now: number, maxAgeMs: number): BindingHealthState {
  return evidence && sameScope(evidence.scope, scope) && isFresh(evidence.observedAt, now, maxAgeMs) ? evidence.status : 'unknown';
}

/** Reduce one independently fetched, decoded alias against the current request and exact assignment. */
export function reduceBindingHealth(
  previous: BindingHealthEvidence | undefined,
  current: BindingHealthRequest,
  observation: BindingHealthObservation,
  policy: BindingHealthPolicy
): BindingHealthEvidence | undefined {
  const { scope, generation } = current;
  const prior = previous && sameScope(previous.scope, scope) ? previous : undefined;
  const { sample, observedAt } = observation;
  if (!sameScope(scope, observation.scope) || observation.generation !== generation || !validSequence(generation)
    || !Number.isFinite(observedAt) || (prior && (generation <= prior.generation || observedAt < prior.observedAt))) return prior;

  const unavailable: BindingHealthEvidence = {
    scope, generation, observedAt, status: 'unknown',
    ...(prior?.watermark && { watermark: prior.watermark }),
    ...(prior?.requiresAdvance && { requiresAdvance: true })
  };
  if (!sample || !usableName(scope.alias) || !usableName(scope.node) || !usableName(scope.endpoint)
    || localNodeKey(scope.node) !== localNodeKey(sample.node) || localNodeKey(scope.endpoint) !== localNodeKey(sample.endpoint)) return unavailable;

  const order = compareWatermark(prior?.watermark, sample);
  // A lower sequence (including back to zero) may be a replay or a reset. Do not
  // replace the watermark or revive it until it advances or the route epoch rotates.
  if (order === 'invalid' || (prior?.requiresAdvance && order !== 'advanced')) return { ...unavailable, requiresAdvance: true };

  const { seq, timestamp, state } = sample;
  const watermark: Watermark = { state, ...(seq === undefined ? {} : { seq }), ...(timestamp === undefined ? {} : { timestamp }) };
  const status = classifyBindingHealthState(state, scope.kind);
  const accepted = { scope, generation, observedAt, sample, watermark };
  if (status !== 'transitional') return { ...accepted, status };

  const repeatedSince = prior?.sample?.state === state && order !== 'advanced'
    && isFresh(prior.observedAt, observedAt, policy.maxAgeMs) ? prior.transitionalSince : undefined;
  const persistent = repeatedSince !== undefined && Number.isFinite(policy.graceMs) && policy.graceMs > 0
    && observedAt - repeatedSince >= policy.graceMs;
  return { ...accepted, status: persistent ? 'fault' : 'transitional', transitionalSince: repeatedSince ?? observedAt };
}

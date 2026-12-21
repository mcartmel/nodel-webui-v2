import { MAX_API_COLLECTION_ITEMS } from '../../api/codecs/nodel-codecs';
import type { NodelRemoteBindings } from '../../api/nodel-types';
import { isRecord } from '../../utils/records';
import { isUsableNodeName } from '../../utils/node-name';
import { maxEnrichmentResponseBytes, routeLimit, type RemoteCandidate, type RemoteCandidateSet } from './enrichment-transport';
import { localNodeKey } from './local-graph';
import { decodeRememberedAssignment } from './remembered-map-model';
import { isRememberedText } from './remembered-storage-schema';

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Order only; neither a previous URL nor a host probe grants authority. */
export function orderRemoteCandidates(routes: readonly RemoteCandidate[], pageOrigin: string, previousUrl?: string,
  reachableOrigins: ReadonlySet<string> = new Set()): RemoteCandidate[] {
  const rank = (route: RemoteCandidate) => Number(route.url !== previousUrl) * 8 + Number(!reachableOrigins.has(route.origin)) * 4 +
    Number(route.origin !== pageOrigin) * 2 + Number(!route.origin.startsWith('https://'));
  return [...routes].sort((a, b) => rank(a) - rank(b) || compare(a.url, b.url));
}

type Pair = readonly [string, string];
/** Session-only handoff. Retain only disagreeing route pairs, never prior payloads. */
export interface AddressConflictMemory {
  readonly ownerKey: string;
  readonly pairs: readonly Pair[];
  readonly overflow?: true;
}

type Failure = 'timeout' | 'transport' | 'invalid-data' | 'unreadable';
export type BindingAddressOutcome = { readonly kind: 'read'; readonly bindings: NodelRemoteBindings } |
  { readonly kind: Failure };
type Observation = Failure | 'complete' | 'partial' | 'comparison-limit';
type Evidence = { readonly route: RemoteCandidate; readonly outcome: Observation | 'unattempted' };
type Common = { readonly candidates: RemoteCandidateSet; readonly evidence: readonly Evidence[]; readonly conflict?: AddressConflictMemory };
export type AddressDecision = Common & (
  | { readonly state: 'pending'; readonly reason: 'inventory-pending' | 'lookup-required' | 'unattempted' }
  | { readonly state: 'selected'; readonly reason: 'only-complete' | 'agreement'; readonly route: RemoteCandidate; readonly bindings: NodelRemoteBindings }
  | { readonly state: 'no-readable-configuration'; readonly reason: 'no-route' | 'partial' | 'read-failed' }
  | { readonly state: 'incomplete'; readonly reason: 'unsafe-route' | 'mixed-content' | 'address-limit' | 'retained-limit' |
      'discovery-limited' | 'unattempted' | 'comparison-limit' }
  | { readonly state: 'conflict'; readonly reason: 'identity-conflict' | 'configuration-disagreement' | 'unresolved-disagreement' }
);

// unset = null; missing has no record. Only full, undisputed assignments in a
// partial response make positive claims. Its missing and unset rows cannot
// establish deletion or contradict a different route's positive assignment.
type Assignment = readonly [string, string] | null;
type Records = Map<string, Assignment>;
type Normalized = { records: Records; complete: boolean };

function normalize(ownerKey: string, bindings: NodelRemoteBindings, budget: number): Normalized | undefined {
  let complete = true, units = 0, count = 0;
  const records: Records = new Map();
  for (const [section, kind] of [['actions', 'action'], ['events', 'event']] as const) {
    const aliases = Object.hasOwn(bindings, section) ? bindings[section] : undefined;
    if (!isRecord(aliases)) { complete = false; continue; }
    const seen = new Set<string>();
    for (const [alias, row] of Object.entries(aliases)) {
      if (++count > MAX_API_COLLECTION_ITEMS) return;
      const aliasKey = localNodeKey(alias);
      if (!aliasKey.startsWith('simple:')) { complete = false; continue; }
      if (!isRememberedText(alias)) complete = false;
      const key = `${kind}:${aliasKey}`;
      units += key.length + 32;
      if (units > budget) return;
      let assignment: Assignment | undefined;
      if (isRecord(row)) {
        const hasNode = Object.hasOwn(row, 'node'), hasEndpoint = Object.hasOwn(row, kind);
        const node: unknown = hasNode ? row.node : undefined;
        const endpoint: unknown = hasEndpoint ? row[kind] : undefined;
        const opposite: unknown = row[kind === 'action' ? 'event' : 'action'];
        const noOpposite = opposite == null || opposite === '';
        const nodeUnset = node == null || node === '';
        const endpointUnset = endpoint == null || endpoint === '';
        // A valid node with no endpoint is an authoritative explicit unset in
        // Nodel. Opposite-kind endpoint data, however, cannot establish this
        // kind's assignment or be silently discarded.
        if (noOpposite && nodeUnset && endpointUnset) assignment = null;
        else if (noOpposite && typeof node === 'string' && node !== '' && endpointUnset) {
          const targetKey = localNodeKey(node);
          if (targetKey.startsWith('simple:') && isUsableNodeName(node)) assignment = null;
        } else if (noOpposite && typeof node === 'string' && typeof endpoint === 'string') {
          const targetKey = localNodeKey(node), endpointKey = localNodeKey(endpoint);
          if (targetKey.startsWith('simple:') && endpointKey.startsWith('simple:')) {
            // As in owner-reconciliation, non-cacheable rows are positive only.
            if (!decodeRememberedAssignment({ ownerKey, kind, alias, targetKey, endpoint })) complete = false;
            assignment = [targetKey, endpointKey];
            units += targetKey.length + endpointKey.length;
          }
        }
      }
      if (units > budget) return;
      if (assignment === undefined) complete = false;
      if (seen.has(key)) {
        // Duplicates cannot corroborate completeness. An agreeing group still
        // makes one positive claim; a disputed group cannot be restored later.
        complete = false;
        if (!equal(records.get(key), assignment)) records.delete(key);
      } else {
        seen.add(key);
        if (assignment !== undefined) records.set(key, assignment);
      }
    }
  }
  return { records, complete };
}

const equal = (a: Assignment | undefined, b: Assignment | undefined) =>
  a === b || (a != null && b != null && a[0] === b[0] && a[1] === b[1]);

function contradict(a: Normalized, b: Normalized) {
  if (a.complete && b.complete) {
    if (a.records.size !== b.records.size) return true;
    for (const [key, value] of a.records) if (!equal(value, b.records.get(key))) return true;
    return false;
  }
  const contradicts = (left: Normalized, right: Normalized) => {
    for (const [key, value] of left.records) {
      if (value == null) continue;
      const other = right.records.get(key);
      if ((right.complete || other != null) && !equal(value, other)) return true;
    }
    return false;
  };
  return (!a.complete && contradicts(a, b)) || (!b.complete && contradicts(b, a));
}

const maxPairs = routeLimit * (routeLimit - 1) / 2;
const pairId = (pair: Pair) => JSON.stringify(pair);

/** Deterministic, resumable, I/O-free evaluation. The scheduler owns leases,
 * generation and abort checks; the reader must revalidate this exact candidate
 * revision before starting a read, recording it, and publishing selection. */
export function createBindingAddressComparison(options: {
  readonly candidates: RemoteCandidateSet;
  readonly pageOrigin: string;
  readonly previousUrl?: string;
  readonly reachableOrigins?: ReadonlySet<string>;
  readonly conflict?: AddressConflictMemory;
}) {
  const { candidates } = options;
  const prior = options.conflict?.ownerKey === candidates.ownerKey ? options.conflict : undefined;
  const order = orderRemoteCandidates(candidates.routes, options.pageOrigin, options.previousUrl, options.reachableOrigins);
  const revisions = new Map(order.map((route, index) => [route, index]));
  const byUrl = new Map(order.map((route) => [route.url, route]));
  const observed = new Map<RemoteCandidate, { outcome: Observation; normalized?: Normalized }>();
  const detected = new Map<string, Pair>();
  const eligible = candidates.status.state === 'ready' && order.length <= routeLimit;
  // Fixed per-route shares keep bounded evidence independent of reply order.
  const comparisonBudget = Math.floor(maxEnrichmentResponseBytes / Math.max(1, order.length));
  let comparisonLimited = false;
  let best: { route: RemoteCandidate; bindings: NodelRemoteBindings } | undefined;

  function record(route: RemoteCandidate, outcome: BindingAddressOutcome): boolean {
    const rank = revisions.get(route);
    if (!eligible || rank === undefined || observed.has(route)) return false;
    if (outcome.kind !== 'read') { observed.set(route, { outcome: outcome.kind }); return true; }
    const normalized = normalize(candidates.ownerKey, outcome.bindings, comparisonBudget);
    if (!normalized) {
      observed.set(route, { outcome: 'comparison-limit' });
      comparisonLimited = true;
      best = undefined;
      return true;
    }
    for (const [other, priorRead] of observed) {
      if (!priorRead.normalized || !contradict(normalized, priorRead.normalized)) continue;
      const pair = Object.freeze(route.url < other.url ? [route.url, other.url] as const : [other.url, route.url] as const);
      detected.set(pairId(pair), pair);
    }
    observed.set(route, { outcome: normalized.complete ? 'complete' : 'partial', normalized });
    if (detected.size) best = undefined;
    else if (!comparisonLimited && normalized.complete && (!best || rank < revisions.get(best.route)!)) best = { route, bindings: outcome.bindings };
    return true;
  }

  function decision(closed = false): AddressDecision {
    const evidence = order.map((route): Evidence => ({ route, outcome: observed.get(route)?.outcome ?? 'unattempted' }));
    const pairs = new Map(detected);
    // Only a usable candidate set or confirmed absence can prove withdrawal;
    // blocked or truncated sets intentionally expose no eligible route list.
    const canWithdraw = candidates.authoritative && (eligible || candidates.status.state === 'no-route');
    for (const pair of prior?.pairs ?? []) {
      const left = byUrl.get(pair[0]), right = byUrl.get(pair[1]);
      if (canWithdraw && (!left || !right)) continue;
      // When both sides return complete, current pairwise comparison either
      // records their disagreement or proves that this particular pair agrees.
      if (left && right && observed.get(left)?.outcome === 'complete' && observed.get(right)?.outcome === 'complete') continue;
      pairs.set(pairId(pair), pair);
    }
    const completeCoverage = canWithdraw && order.every((route) => observed.get(route)?.outcome === 'complete');
    let overflow = Boolean(prior?.overflow && !completeCoverage), units = 0;
    const retained: Pair[] = [];
    for (const [, pair] of [...pairs].sort(([a], [b]) => compare(a, b))) {
      units += pair[0].length + pair[1].length;
      if (retained.length >= maxPairs || units > maxEnrichmentResponseBytes) { overflow = true; break; }
      retained.push(pair);
    }
    const conflict: AddressConflictMemory | undefined = retained.length || overflow ? Object.freeze({ ownerKey: candidates.ownerKey,
      pairs: Object.freeze(retained),
      ...(overflow ? { overflow: true as const } : {}) }) : undefined;
    const common = { candidates, evidence, ...(conflict ? { conflict } : {}) };
    const status = candidates.status;
    if (status.state === 'blocked' && status.reason === 'identity-conflict') return { ...common, state: 'conflict', reason: status.reason };
    if (conflict) return { ...common, state: 'conflict', reason: detected.size ? 'configuration-disagreement' : 'unresolved-disagreement' };
    if (status.state === 'blocked' && status.reason !== 'identity-conflict') return { ...common, state: 'incomplete', reason: status.reason };
    if (status.state === 'incomplete') return { ...common, state: 'incomplete', reason: status.reason };
    if (status.state === 'pending') return { ...common, state: 'pending', reason: status.reason };
    if (order.length > routeLimit) return { ...common, state: 'incomplete', reason: 'address-limit' };
    if (status.state === 'no-route' || !order.length) return { ...common, state: 'no-readable-configuration', reason: 'no-route' };
    if (evidence.some(({ outcome }) => outcome === 'comparison-limit')) return { ...common, state: 'incomplete', reason: 'comparison-limit' };
    if (observed.size < order.length) return { ...common, state: closed ? 'incomplete' : 'pending', reason: 'unattempted' };
    if (best) return { ...common, state: 'selected', ...best,
      reason: evidence.filter(({ outcome }) => outcome === 'complete').length > 1 ? 'agreement' : 'only-complete' };
    return { ...common, state: 'no-readable-configuration', reason: evidence.some(({ outcome }) => outcome === 'partial') ? 'partial' : 'read-failed' };
  }

  return { next: () => eligible ? order.find((route) => !observed.has(route)) : undefined, record, decision };
}

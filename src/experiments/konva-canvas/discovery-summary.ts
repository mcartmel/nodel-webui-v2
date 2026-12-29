import type { LocalGraph } from './local-graph';
import type { RemoteEnrichmentCounts, RemoteEnrichmentResult } from './remote-enrichment';
import type { ScanMembershipDisplayOutcome } from './scan-membership';
import type { OwnerDiagnostics, WiringSample } from './topology-diagnostics';
import { bindingRuntimeFault } from './topology-presentation';
export { formatDiscoveryCount } from './discovery-count';

export type ScanOutcome = ScanMembershipDisplayOutcome;
export interface ScanCounts {
  readonly admitted: number;
  readonly local: number;
  readonly read: number;
  readonly partial: number;
  readonly unreachable: number;
  readonly noRoute: number;
  readonly invalid: number;
  readonly unresolved: number;
  readonly lookupFailed: number;
  readonly pending: number;
}
export interface ScanIssue {
  readonly key: string;
  readonly name: string;
  readonly reason: string;
}
export interface HealthCounts {
  readonly mode: 'available' | 'loading' | 'paused' | 'refresh-disabled' | 'health-disabled' | 'unavailable' | 'no-eligible-bindings';
  readonly eligible: number;
  readonly wired: number;
  readonly faults: number;
  readonly unconfirmed: number;
}
export interface IssueOwner {
  readonly key: string;
  readonly name: string;
  readonly discovery: boolean;
  readonly faults: number;
}
export interface DiscoverySummary {
  readonly scan: ScanCounts;
  readonly health: HealthCounts;
  readonly coverage: { readonly checked: number; readonly lost: number };
  /** Unordered owner snapshot. The issue view owns presentation ordering. */
  readonly issues: readonly IssueOwner[];
}

const emptyScan = (): ScanCounts => ({ admitted: 0, local: 0, read: 0, partial: 0, unreachable: 0, noRoute: 0, invalid: 0, unresolved: 0, lookupFailed: 0, pending: 0 });

/** Match the startup scheduler's buckets, except deferred/interrupted work stays pending. */
export function scanOutcome<T>(result: RemoteEnrichmentResult<T>): ScanOutcome {
  if (result.outcome === 'read') return 'read';
  if (result.outcome === 'partial') return 'partial';
  if (result.outcome === 'cutoff') return 'pending';
  if (result.outcome !== 'unsuccessful') return 'unresolved';
  switch (result.reason) {
    case 'lookup-interrupted': return 'pending';
    case 'timeout': case 'transport': return 'unreachable';
    case 'no-route': return 'noRoute';
    case 'policy-blocked': return 'unresolved';
    case 'invalid-data': case 'prepare-failed': return 'invalid';
    default: return 'lookupFailed';
  }
}

export function scanIssue<T>(result: RemoteEnrichmentResult<T>, labels: Readonly<Record<string, string>>): ScanIssue | undefined {
  const outcome = scanOutcome(result);
  if (outcome === 'read' || outcome === 'pending') return undefined;
  const label = result.outcome === 'unsuccessful'
    ? (result.reason === 'no-route' ? labels['no-route'] : result.reason === 'policy-blocked' ? labels['route-blocked']
      : outcome === 'unreachable' ? labels.unreachable : outcome === 'invalid' ? labels.invalid
        : outcome === 'lookupFailed' ? labels['lookup-failed'] : labels.failed)
    : labels[result.outcome];
  return { key: result.owner.key, name: result.owner.name, reason: label ?? labels.failed ?? outcome };
}

/** Existing display arithmetic, kept independent of cards and scene totals. */
export function countScan(input: {
  readonly graph: LocalGraph;
  readonly membership?: ReadonlySet<string> | ReadonlyMap<string, unknown> | undefined;
  readonly localMembers?: { has(key: string): boolean } | undefined;
  readonly outcomes: ReadonlyMap<string, ScanOutcome>;
  readonly localResultKeys: ReadonlySet<string>;
  readonly interruptedLookups?: number;
  readonly batch: RemoteEnrichmentCounts;
}): ScanCounts {
  const { graph, membership, outcomes, localResultKeys, batch } = input;
  const counts = { ...emptyScan(), admitted: membership?.size ?? graph.nodes.size };
  if (membership) {
    // Neither origin nor inspection state on a retained card is ledger evidence.
    for (const key of membership.keys()) {
      if (input.localMembers?.has(key)) counts.local += 1;
      counts[outcomes.get(key) ?? 'pending'] += 1;
    }
    return counts;
  }

  let referenced = 0;
  let scheduledLocal = 0;
  for (const node of graph.nodes.values()) {
    if (node.origin === 'local') counts.local += 1;
    else if (node.origin === 'referenced') referenced += 1;
    if (node.origin === 'local' && (node.bindingsRead === 'unread' || localResultKeys.has(node.key))) scheduledLocal += 1;
  }
  // The startup scheduler includes interrupted lookups in cumulative lookupFailed.
  // Move only those known typed outcomes for display; don't change the queue.
  const interrupted = Math.min(input.interruptedLookups ?? 0, batch.lookupFailed);
  counts.read = batch.read; counts.partial = batch.partial; counts.unreachable = batch.unreachable;
  counts.noRoute = batch.noRoute; counts.invalid = batch.invalid; counts.unresolved = batch.unresolved;
  counts.lookupFailed = batch.lookupFailed - interrupted;
  counts.pending = batch.pending + interrupted + Math.max(0, referenced + scheduledLocal - batch.total);
  return counts;
}

export function summarizeHealth(owners: Iterable<OwnerDiagnostics>, options: {
  readonly refreshEnabled: boolean;
  readonly enabled: boolean;
  readonly scanning: boolean;
  readonly paused: boolean;
  readonly available: boolean;
}): HealthCounts {
  let eligible = 0; let wired = 0; let faults = 0;
  for (const owner of owners) {
    eligible += Math.max(0, owner.eligible);
    for (const sample of owner.samples) {
      if (sample.status === 'wired') wired += 1;
      else if (bindingRuntimeFault(sample)) faults += 1;
    }
  }
  return healthCounts(eligible, wired, faults, options);
}

function healthCounts(eligible: number, wired: number, faults: number, options: {
  readonly refreshEnabled: boolean;
  readonly enabled: boolean;
  readonly scanning: boolean;
  readonly paused: boolean;
  readonly available: boolean;
}): HealthCounts {
  const mode: HealthCounts['mode'] = !options.refreshEnabled ? 'refresh-disabled' : !options.enabled ? 'health-disabled'
    : options.scanning && eligible === 0 ? 'loading' : !options.available ? 'unavailable'
      : options.paused ? 'paused' : eligible === 0 ? 'no-eligible-bindings' : 'available';
  return { mode, eligible, wired, faults, unconfirmed: Math.max(0, eligible - wired - faults) };
}

/** Build one issue per canonical owner, never joining owners by their display names. */
export function summarizeIssues(scan: Iterable<ScanIssue>, owners: ReadonlyMap<string, OwnerDiagnostics>, membership?: ReadonlySet<string>): readonly IssueOwner[] {
  const rows = new Map<string, IssueOwner>();
  for (const issue of scan) rows.set(issue.key, { key: issue.key, name: issue.name, discovery: true, faults: 0 });
  for (const [key, owner] of owners) {
    const discovery = diagnosticDiscoveryIssue(owner);
    const faults = membership && !membership.has(key) ? 0 : countFaults(owner.samples);
    if (!discovery && !faults) continue;
    const previous = rows.get(key);
    rows.set(key, { key, name: owner.name, discovery: discovery || !!previous?.discovery, faults });
  }
  return [...rows.values()];
}

const countFaults = (samples: readonly WiringSample[]) => samples.reduce((total, sample) => total + Number(bindingRuntimeFault(sample)), 0);

/** Pending work may accompany explicit alerts, not an inferred inspection failure. */
export function diagnosticDiscoveryIssue(owner: OwnerDiagnostics, pending = false): boolean {
  const address = owner.address;
  return !!owner.presence || address?.state === 'conflict' ||
    (address?.state === 'incomplete' && (address.reason === 'unsafe-route' || address.reason === 'mixed-content')) ||
    (!pending && (!!owner.unavailable || address?.state === 'no-readable-configuration'));
}

interface SummaryInput {
  readonly scan: ScanCounts;
  readonly membership?: ReadonlySet<string> | undefined;
  readonly changedKeys?: ReadonlySet<string> | undefined;
  /** False for a diagnostics-only notification or a change to global controls. */
  readonly scanChanged?: boolean;
  readonly outcomes?: ReadonlyMap<string, ScanOutcome> | undefined;
  readonly owners: ReadonlyMap<string, OwnerDiagnostics>;
  readonly scanIssues: Iterable<ScanIssue>;
  readonly health: { readonly refreshEnabled: boolean; readonly enabled: boolean; readonly scanning: boolean; readonly paused: boolean; readonly available: boolean };
}

const emptyOwnerHealth = { eligible: 0, wired: 0, faults: 0, checked: 0, lost: 0 };
type OwnerHealth = typeof emptyOwnerHealth;

function sameIssue(row: IssueOwner, other: IssueOwner | undefined): boolean {
  return !!other && row.name === other.name && row.discovery === other.discovery && row.faults === other.faults;
}

/**
 * Session adapter for a stable owner map. Owner summaries update only for
 * changed keys; membership replacement rebuilds the cache and removes stale
 * owners. Callers may pass an empty changed-key set for age/global-only updates.
 */
export class DiscoverySummaryModel {
  #ownerIssues = new Map<string, { row: IssueOwner; discoveryWhilePending: boolean }>();
  #healthRows = new Map<string, OwnerHealth>();
  #totals = { ...emptyOwnerHealth };
  #issues: readonly IssueOwner[] = [];
  #membership: ReadonlySet<string> | undefined;
  #initialized = false;

  update(input: SummaryInput): DiscoverySummary {
    const rebuild = !this.#initialized || input.membership !== this.#membership || !input.changedKeys;
    let issuesChanged = rebuild;
    if (rebuild) {
      this.#ownerIssues.clear();
      this.#healthRows.clear();
      this.#totals = { ...emptyOwnerHealth };
      for (const [key, owner] of input.owners) this.#updateOwner(key, owner, input.membership);
      this.#membership = input.membership;
      this.#initialized = true;
    } else {
      for (const key of input.changedKeys ?? []) {
        if (this.#updateOwner(key, input.owners.get(key), input.membership)) issuesChanged = true;
      }
    }
    if (issuesChanged || input.scanChanged !== false) {
      const next = this.#buildIssues(input);
      // Rebinds/replacements publish a fresh baseline. Otherwise preserve the
      // view's ordering cache when a replay or delta leaves the rows equivalent.
      if (rebuild || next.size !== this.#issues.length || this.#issues.some(row => !sameIssue(row, next.get(row.key)))) {
        this.#issues = [...next.values()];
      }
    }
    const { eligible, wired, faults, checked, lost } = this.#totals;
    return { scan: input.scan, health: healthCounts(eligible, wired, faults, input.health), coverage: { checked, lost }, issues: this.#issues };
  }

  #buildIssues(input: SummaryInput) {
    const issueMap = new Map<string, IssueOwner>();
    const outcome = (key: string) => input.outcomes?.get(key) ?? (input.outcomes && input.membership?.has(key) ? 'pending' : undefined);
    for (const [key, { row, discoveryWhilePending }] of this.#ownerIssues) {
      const discovery = outcome(key) === 'pending' ? discoveryWhilePending : row.discovery;
      if (discovery || row.faults) issueMap.set(key, discovery === row.discovery ? row : { ...row, discovery });
    }
    for (const issue of input.scanIssues) {
      if (input.membership && !input.membership.has(issue.key)) continue;
      const category = outcome(issue.key);
      if (category === 'read' || category === 'pending') continue;
      const prior = issueMap.get(issue.key);
      issueMap.set(issue.key, { key: issue.key, name: issue.name, discovery: true, faults: prior?.faults ?? 0 });
    }
    return issueMap;
  }

  #updateOwner(key: string, owner: OwnerDiagnostics | undefined, membership: ReadonlySet<string> | undefined): boolean {
    if (!owner) {
      this.#setHealth(key);
      return this.#ownerIssues.delete(key);
    }
    const current = !membership || membership.has(key);
    let wired = 0; let faults = 0;
    if (current) for (const sample of owner.samples) {
      if (sample.status === 'wired') wired += 1;
      else if (bindingRuntimeFault(sample)) faults += 1;
    }
    this.#setHealth(key, { eligible: current ? Math.max(0, owner.eligible) : 0, wired, faults,
      checked: current ? owner.samples.length : 0, lost: Number(owner.presence === 'lost') });
    const discovery = diagnosticDiscoveryIssue(owner);
    if (!discovery && !faults) return this.#ownerIssues.delete(key);
    const row = { key, name: owner.name, discovery, faults };
    const discoveryWhilePending = diagnosticDiscoveryIssue(owner, true);
    const previous = this.#ownerIssues.get(key);
    if (sameIssue(row, previous?.row) && discoveryWhilePending === previous?.discoveryWhilePending) return false;
    // Reasons and exact assignments remain live in diagnostics; changedKeys
    // still reconciles the affected visible row even if this projection is unchanged.
    this.#ownerIssues.set(key, { row, discoveryWhilePending });
    return true;
  }

  #setHealth(key: string, row?: OwnerHealth) {
    const previous = this.#healthRows.get(key) ?? emptyOwnerHealth;
    const next = row ?? emptyOwnerHealth;
    if (row) this.#healthRows.set(key, row); else this.#healthRows.delete(key);
    this.#totals.eligible += next.eligible - previous.eligible;
    this.#totals.wired += next.wired - previous.wired;
    this.#totals.faults += next.faults - previous.faults;
    this.#totals.checked += next.checked - previous.checked;
    this.#totals.lost += next.lost - previous.lost;
  }
}

export function summarizeDiscovery(input: SummaryInput): DiscoverySummary {
  return new DiscoverySummaryModel().update(input);
}

import type { NodelRemoteBindings } from '../../api/nodel-types';
import { createBindingAddressComparison, orderRemoteCandidates, type AddressConflictMemory, type AddressDecision,
  type BindingAddressOutcome } from './binding-address-comparison';
import { createRemoteCandidateReaders, maxEnrichmentOwners, maxEnrichmentResponseBytes, type RemoteCandidate,
  type RemoteCandidateSet, type RemoteEnrichmentOwner, type RemoteInventory, type RemoteLookup } from './enrichment-transport';
import { createOriginHints } from './origin-hints';
import type { RemoteEnrichmentFailure } from './remote-enrichment';
import type { AddressDiagnostics } from './topology-diagnostics';
import { createUiDestinationEvidence } from './ui-destination-evidence';

export const addressSession = Symbol('scan address authority');
export type AddressStep = { kind: 'probe' | 'read'; route: RemoteCandidate };
type Owner = RemoteEnrichmentOwner;
type Attempt = 'timeout' | 'transport' | 'invalid-data';
export interface Evaluation {
  readonly owner: Owner;
  readonly set: RemoteCandidateSet;
  readonly probed: Set<string>;
  readonly attempts: Attempt[];
  observedAt?: number;
  readAt?: number;
  comparison?: ReturnType<typeof createBindingAddressComparison>;
}

const cancelled = () => new DOMException('Address evidence superseded', 'AbortError');

export class SupersededAddressLookup extends DOMException {
  constructor() { super('Exact lookup superseded by newer address evidence', 'AbortError'); }
}

export function addressFailure(decision: AddressDecision, attempts: readonly Attempt[]): RemoteEnrichmentFailure {
  if (decision.state === 'conflict') return 'policy-blocked';
  if (decision.state === 'incomplete') return decision.reason === 'discovery-limited' || decision.reason === 'address-limit' ||
    decision.reason === 'retained-limit' ? 'lookup-limited' : 'policy-blocked';
  if (decision.reason === 'no-route') return 'no-route';
  if (attempts.includes('invalid-data') || decision.reason === 'partial') return 'invalid-data';
  return attempts.at(-1) ?? 'policy-blocked';
}

/** Shared by discovery and rolling work. Only the caller's scheduler starts I/O.
 * No payload survives a completed evaluation; even a selected URL is a live reader grant. */
export class AddressSession {
  readonly #reader;
  readonly #hints;
  readonly #navigation = createUiDestinationEvidence();
  readonly #selection = new Map<string, RemoteCandidate>();
  readonly #grants = new Map<string, object>();
  readonly #previous = new Map<string, string>();
  readonly #conflicts = new Map<string, AddressConflictMemory>();
  readonly #diagnostics = new Map<string, { owner: Owner; set: RemoteCandidateSet; value: AddressDiagnostics }>();
  readonly #changes = new Set<string>();
  readonly #revokedHosts = new Set<string>();
  readonly #cooldowns = new Map<string, number>();
  readonly #outages = new Set<string>();
  readonly #completed = new WeakSet<RemoteCandidateSet>();
  // Match the selected response by identity without retaining discarded bodies.
  readonly #readReceipts = new WeakMap<NodelRemoteBindings, number>();
  readonly #results = new WeakMap<object, { owner: Owner; set: RemoteCandidateSet }>();
  #conflictUnits = 0;
  #overflow = false;

  constructor(readonly origin: string, private readonly fetcher: typeof fetch, now: () => number) {
    this.#reader = createRemoteCandidateReaders(origin, fetcher);
    this.#hints = createOriginHints(now);
    this.#navigation.confirmInventory();
  }

  get destinations() { return this.#navigation.view; }
  defer(origin: string, until: number, transportFailure = false) {
    if (this.#cooldowns.size >= 512 && !this.#cooldowns.has(origin)) return;
    this.#cooldowns.set(origin, until);
    if (transportFailure) this.#outages.add(origin);
  }
  completed(set: RemoteCandidateSet) { return this.#completed.has(set); }
  outageUntil(origin: string) { return this.#outages.has(origin) ? this.#cooldowns.get(origin) ?? 0 : 0; }
  cooling(origin: string, now: number) {
    if ((this.#cooldowns.get(origin) ?? 0) > now) return true;
    this.#cooldowns.delete(origin);
    this.#outages.delete(origin);
    return false;
  }
  stamp(result: object, owner: Owner, set: RemoteCandidateSet) { this.#results.set(result, { owner, set }); }
  accepts(result: object) {
    const stamp = this.#results.get(result);
    return !stamp || this.valid(stamp.owner, stamp.set);
  }
  revisions() { return new Map([...this.#diagnostics].map(([key, entry]) => [key, entry.set])); }
  current(owner: Owner) { return this.#reader.current(owner); }
  canLookupLimited() { return this.#reader.canLookupLimited(); }
  valid(owner: Owner, set: RemoteCandidateSet) { return this.#reader.isCurrent(owner, set); }
  selected(key: string) { return this.destinations.has(key) ? this.#selection.get(key) : undefined; }
  grant(key: string) { return this.selected(key) && this.#grants.get(key); }
  host(key: string) {
    const route = this.selected(key);
    return route && route.origin !== this.origin ? route.host : null;
  }
  diagnostics(key: string) {
    const entry = this.#diagnostics.get(key);
    return entry && this.valid(entry.owner, entry.set) ? entry.value : undefined;
  }
  takeChanges() {
    const keys = new Set(this.#changes);
    this.#changes.clear();
    return keys;
  }
  takeRevokedHosts() {
    const keys = new Set(this.#revokedHosts);
    this.#revokedHosts.clear();
    return keys;
  }

  #revoke(key: string) {
    if (this.#selection.has(key) && this.#revokedHosts.size < maxEnrichmentOwners) this.#revokedHosts.add(key);
    this.#navigation.forget(key);
    this.#selection.delete(key);
    this.#grants.delete(key);
  }

  #remember(key: string, memory?: AddressConflictMemory) {
    const cost = (value?: AddressConflictMemory) => value ? key.length + value.pairs.reduce((n, [a, b]) => n + a.length + b.length, 0) : 0;
    const next = this.#conflictUnits - cost(this.#conflicts.get(key)) + cost(memory);
    if (next > maxEnrichmentResponseBytes || (memory && !this.#conflicts.has(key) && this.#conflicts.size >= maxEnrichmentOwners)) {
      // Never trade a forgotten disagreement for a winner.
      this.#overflow = true;
      for (const selected of this.#selection.keys()) this.#revoke(selected);
      return;
    }
    this.#conflictUnits = next;
    if (memory) this.#conflicts.set(key, memory);
    else this.#conflicts.delete(key);
  }

  #comparison(set: RemoteCandidateSet) {
    const previousUrl = this.#previous.get(set.ownerKey);
    const conflict = this.#conflicts.get(set.ownerKey);
    const reachableOrigins = new Set(set.routes.filter(r => this.#hints.get(r.origin).state === 'reachable').map(r => r.origin));
    return createBindingAddressComparison({ candidates: set, pageOrigin: this.origin, reachableOrigins,
      ...(previousUrl ? { previousUrl } : {}), ...(conflict ? { conflict } : {}) });
  }

  #report(owner: Owner, decision: AddressDecision, done: boolean) {
    const { key } = owner;
    if (!this.#diagnostics.has(key) && this.#diagnostics.size >= maxEnrichmentOwners) return;
    const selected = this.selected(key) && this.destinations.get(key);
    const value: AddressDiagnostics = { state: decision.state, reason: decision.reason,
      ...(selected ? { selected } : {}), ...(done ? { checkedAt: Date.now() } : {}),
      alternatives: decision.evidence.map(({ route, outcome }) => {
        const hint = this.#hints.get(route.origin);
        return { address: new URL('..', route.url).href, configuration: outcome,
          ...('source' in hint ? { host: hint.state, source: hint.source } : { host: hint.state === 'in-flight' ? 'checking' : 'unknown' }) };
      }) };
    this.#diagnostics.set(key, { value, set: decision.candidates, owner });
    if (this.#changes.size < maxEnrichmentOwners) this.#changes.add(key);
  }

  #reconcile(owner: Owner, set: RemoteCandidateSet) {
    const { key } = owner;
    if (this.#diagnostics.get(key)?.set === set) return;
    const fresh = !this.#diagnostics.has(key) && !this.#conflicts.has(key);
    this.#revoke(key);
    const decision = this.#comparison(set).decision();
    this.#remember(key, decision.conflict);
    if (set.authoritative && !set.routes.some(r => r.url === this.#previous.get(key))) this.#previous.delete(key);
    const single = fresh && !this.#overflow && this.#reader.singleDestination(owner, set);
    if (single) this.#navigation.set(key, 'inventory', single);
    this.#report(owner, decision, false);
  }

  #evidence(owner: Owner, advertised: boolean, cleanInventory = false): RemoteLookup {
    const set = this.current(owner);
    if (!set) throw cancelled();
    this.#reconcile(owner, set);
    return { routes: set.routes, advertised, issues: set.issues,
      ...(cleanInventory && set.status.state === 'incomplete' && set.status.reason === 'address-limit' ? { addressLimited: true } : {}),
      ...(set.status.state === 'no-route' ? {} : { hostEvidence: this.host(owner.key) }),
      ...(set.status.state === 'incomplete' ? { limited: true } : {}) };
  }

  async inventory(signal: AbortSignal): Promise<RemoteInventory> {
    try {
      const result = await this.#reader.inventory(signal);
      if (!result) throw cancelled();
      const { rows, discardedRows, owners, limited } = result;
      if (!limited) {
        const origins = this.#reader.advertisedOrigins();
        this.#hints.retainAdvertisedOrigins(origins);
        for (const origin of this.#cooldowns.keys()) if (!origins.has(origin)) {
          this.#cooldowns.delete(origin);
          this.#outages.delete(origin);
        }
        const keys = new Set(owners.map(o => o.key));
        for (const key of this.#conflicts.keys()) if (!keys.has(key) && !this.#diagnostics.has(key)) this.#remember(key);
        for (const key of this.#diagnostics.keys()) if (!keys.has(key)) {
          const old = this.#diagnostics.get(key)!;
          if (this.current(old.owner)?.status.state !== 'no-route') continue;
          this.#revoke(key);
          this.#diagnostics.delete(key);
          this.#previous.delete(key);
          this.#remember(key);
          this.#changes.add(key);
        }
      }
      return { rows, discardedRows, ...(limited ? { limited } : {}), ...(this.canLookupLimited() ? { scoped: true } : {}), advertisements: owners.map(owner =>
        ({ owner, ...this.#evidence(owner, true, !limited) })) };
    } finally {
      if (!signal.aborted) this.#recheck();
    }
  }

  invalidateHints() { this.#hints.invalidate(); this.#cooldowns.clear(); this.#outages.clear(); }

  needsProbe(origin: string) { return this.#hints.get(origin).state === 'unknown'; }

  #recheck() {
    for (const { owner, set } of this.#diagnostics.values()) {
      if (this.valid(owner, set)) continue;
      const live = this.current(owner);
      if (live) this.#reconcile(owner, live);
    }
  }

  async lookup(owner: Owner, signal: AbortSignal): Promise<RemoteLookup> {
    const reply = await this.#reader.lookup(owner, signal);
    if (!reply) throw new SupersededAddressLookup();
    if (reply.limited) this.#recheck(); // an exact reply can quarantine another owner
    if (reply.noClaim && !reply.exactOmission && !this.canLookupLimited() &&
      reply.candidates.status.state === 'incomplete' && reply.candidates.status.reason === 'discovery-limited') {
      return { routes: [], issues: [], advertised: reply.advertised };
    }
    const evidence = this.#evidence(owner, reply.advertised);
    if (reply.exactRoute) return { ...evidence, exactRoute: true };
    return reply.exactOmission ? { ...evidence, exactOmission: true } : evidence;
  }

  begin(owner: Owner): Evaluation {
    const set = this.current(owner);
    if (!set) throw cancelled();
    this.#reconcile(owner, set);
    return { owner, set, probed: new Set(), attempts: [] };
  }

  /** Undefined means finished. Wait for a shared flight without charging a second lease. */
  next(job: Evaluation, skip: (origin: string) => boolean = () => false): AddressStep | 'waiting' | 'deferred' | undefined {
    const { owner, set } = job;
    if (!this.valid(owner, set)) throw cancelled();
    if (!job.comparison) {
      let waiting = false;
      if (set.routes.length > 1) for (const route of orderRemoteCandidates(set.routes, this.origin, this.#previous.get(owner.key))) {
        if (job.probed.has(route.origin) || skip(route.origin)) continue;
        const hint = this.#hints.get(route.origin);
        if (hint.state === 'unknown') return { kind: 'probe', route };
        if (hint.state === 'in-flight') waiting = true;
      }
      if (waiting) return 'waiting';
      job.comparison = this.#comparison(set);
      this.#report(owner, job.comparison.decision(), false);
    }
    const first = job.comparison.next();
    if (!first) return;
    if (!skip(first.origin)) return { kind: 'read', route: first };
    const other = job.comparison.decision().evidence.find(row => row.outcome === 'unattempted' && !skip(row.route.origin));
    return other ? { kind: 'read', route: other.route } : 'deferred';
  }

  async probe(job: Evaluation, route: RemoteCandidate, signal: AbortSignal) {
    const result = this.#reader.probeWithHints(job.owner, job.set, route, signal, this.#hints, async (url, init) => {
      const combined = init.signal ? AbortSignal.any([signal, init.signal]) : signal;
      // Fetch forbids redirect:error with no-cors (Chromium rejects before
      // sending). Keep redirect protection: an unreadable probe only affects order.
      const fetcher = this.fetcher;
      const response = await fetcher(url, { ...init, method: 'GET', mode: 'cors', signal: combined });
      await response.body?.cancel();
      combined.throwIfAborted();
      return response;
    }, 3_000);
    if ('promise' in result) await result.promise;
  }

  read(job: Evaluation, route: RemoteCandidate, signal: AbortSignal): Promise<NodelRemoteBindings> {
    return this.#reader.read(job.owner, job.set, route, signal);
  }

  record(job: Evaluation, route: RemoteCandidate, outcome: BindingAddressOutcome, observedAt = Date.now()) {
    if (!this.valid(job.owner, job.set) || !job.comparison?.record(route, outcome)) throw cancelled();
    job.observedAt = observedAt;
    const { owner } = job;
    if (outcome.kind === 'read') {
      if (job.set.routes.length > 1) this.#readReceipts.set(outcome.bindings, observedAt);
      this.#hints.recordGetSuccess(route.origin);
      this.#cooldowns.delete(route.origin);
      this.#outages.delete(route.origin);
    }
    else job.attempts.push(outcome.kind === 'unreadable' ? 'transport' : outcome.kind);
    const decision = job.comparison.decision();
    if (decision.state === 'conflict' || (this.#selection.get(owner.key) === route &&
      decision.evidence.find(row => row.route === route)?.outcome !== 'complete')) this.#revoke(owner.key);
    this.#remember(owner.key, decision.conflict);
    if (job.comparison.next()) this.#report(owner, decision, false);
  }

  finish(job: Evaluation): AddressDecision {
    const { owner, set } = job;
    if (!this.valid(owner, set)) throw cancelled();
    const { key } = owner;
    let decision = (job.comparison ?? this.#comparison(set)).decision(true);
    if (set.routes.length && decision.evidence.every(row => row.outcome !== 'unattempted')) this.#completed.add(set);
    if (this.#overflow) decision = { state: 'incomplete', reason: 'retained-limit', candidates: set, evidence: decision.evidence };
    if (decision.state === 'selected') {
      const route = decision.route;
      if (this.#selection.get(key) !== route) this.#grants.set(key, {});
      this.#selection.set(key, route);
      const destination = this.#reader.destination(owner, decision, () => this.#selection.get(key) === route);
      if (!destination) { this.#revoke(key); throw cancelled(); }
      const readAt = this.#readReceipts.get(decision.bindings);
      if (readAt !== undefined && readAt !== job.observedAt) job.readAt = readAt;
      this.#navigation.set(key, 'inventory', destination);
      this.#previous.set(key, route.url);
    } else if (!(decision.reason === 'partial' && set.routes.length === 1) &&
      (decision.state !== 'incomplete' || decision.reason !== 'unattempted')) this.#revoke(key);
    this.#report(owner, decision, true);
    return decision;
  }

  reset() {
    this.#reader.invalidate();
    this.invalidateHints();
    this.#selection.clear();
    this.#grants.clear();
    this.#previous.clear();
    this.#navigation.clear();
    this.#navigation.confirmInventory();
    this.#diagnostics.clear();
    this.#changes.clear();
    this.#revokedHosts.clear();
    // Connectivity loss alone is not evidence of withdrawal or agreement.
  }

  dispose() {
    this.reset();
    this.#reader.dispose();
    this.#hints.dispose();
    this.#conflicts.clear();
  }
}

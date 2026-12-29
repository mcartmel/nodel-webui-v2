import { subscribeBindingInvalidations } from '../../data/binding-invalidation';
import { localNodeKey, type LocalGraph } from './local-graph';
import { maxEnrichmentOwners } from './enrichment-transport';
import { startFullRefresh } from './full-refresh';
import { ScanMembership } from './scan-membership';
import { NodePresence } from './node-presence';
import type { LocalSnapshot } from './local-snapshot';
import { OwnerHealth } from './owner-health';
import { healthScopeKey, resultKey } from './owner-reconciliation';
import { RefreshTransport } from './refresh-transport';
import { RefreshQueue, type RefreshJob, type RefreshStatusKind, type RefreshOutcome } from './refresh-queue';
import { RememberedScanEvidence } from './remembered-map-evidence';
import type { RemoteDiscovery, RemoteEnrichmentBatch, RemoteEnrichmentOwner, RemoteEnrichmentResult } from './remote-enrichment';
import type { OwnerDiagnostics, TopologyDiagnostics } from './topology-diagnostics';
export { isOwnerRefreshObservation as acceptedByScene } from './remembered-projection';

type Batch = RemoteEnrichmentBatch<LocalGraph>;
type Result = RemoteEnrichmentResult<LocalGraph>;
type PendingReferences = ReturnType<ScanMembership['referencedKeys']>;
type Evidence = Pick<RememberedScanEvidence, 'eligibility' | 'permit' | 'invalidate' | 'hasAbsenceProof'>;
export type SavedRemovalDecision = 'confirmed' | 'unconfirmed' | 'current' | 'waiting' | 'outage';
export interface SavedRemovalGuard {
  readonly signal: AbortSignal;
  check(): boolean;
}
/** Discovery evidence only. The caller must also check saved card identity,
 * current non-historical incident wires and storage, including at commit. */
export interface SavedRemovalScan {
  /** Include new identities held behind a pending canvas publication. */
  protected(key: string): boolean;
  decision(key: string): SavedRemovalDecision;
  guard(): SavedRemovalGuard;
}
interface Output {
  active(): boolean;
  inView?: (key: string) => boolean;
  accepted?(result: Result): boolean;
  publish(batch: Batch, current: () => boolean, applied: () => void): void;
  summary(batch: Batch, members: ReadonlyMap<string, RemoteEnrichmentOwner>): void;
  addresses(value: ReadonlyMap<string, string>): void;
}

/** One page lifetime. Scan membership is independent of the renderer, which
 * deliberately keeps cards absent from the latest accepted inventory. */
export class TopologyRefresh implements TopologyDiagnostics {
  readonly owners = new Map<string, OwnerDiagnostics>();
  readonly #listeners = new Set<(keys: ReadonlySet<string>) => void>();
  readonly #transport: RefreshTransport;
  readonly #presence: NodePresence;
  readonly #health = new OwnerHealth(() => Math.max(180_000, this.#work.size * 12_000));
  readonly #work = new Map<string, ReadonlySet<RefreshStatusKind>>();
  readonly #queue = new RefreshQueue({ run: (job, signal) => this.#run(job, signal), retryAt: key => this.#transport.retryAt(key),
    inView: key => this.output.inView?.(key) ?? false });
  readonly #config = new Map<string, { publication: string; health: string }>();
  // Dirty owners are still due for configuration retries. Removal waits only
  // for the first settled attempt covering the latest save, not all retries.
  readonly #dirty = new Map<string, number>();
  readonly #pendingSaves = new Set<string>();
  #saveRevision = 0;
  readonly #manual = new Set<string>();
  readonly #routes = new Map<string, string | undefined>();
  readonly #versions = new Map<string, number>();
  // Retain only the last two qualifying checks. A stored positive may arrive
  // after the first live pass, or before the matching saved card is mounted.
  readonly #checks = { local: [] as number[], http: [] as number[] };
  readonly #shutdown = new AbortController();
  readonly #unsubscribe: () => void;
  readonly #preference: string;
  #ledger = new ScanMembership();
  // Full scans stage membership until the final scene patch commits. Early
  // status reads must use the new membership, never the preceding pass.
  #pendingLedger: ScanMembership | undefined;
  readonly #scanRechecks = new Set<string>();
  // Membership retains positives from limited polls. Those identities need
  // not have reached the scene yet; compare only with committed discoveries.
  readonly #publishedRemote = new Map<string, RemoteDiscovery>();
  #pendingLocals: ReadonlyMap<string, string> | undefined;
  #tracker: Evidence = new RememberedScanEvidence();
  #pass: ReturnType<typeof startFullRefresh> | undefined;
  #epoch = Date.now();
  #generation = 0;
  #initial = true;
  #startupFinished = false;
  #replacementStartup = false;
  #paused = false;
  #rerun = false;
  #expiry: number | undefined;
  #scanStart = Date.now();
  #outage = false;
  #reconnect = false;
  #restartFull = false;
  #recovering: AbortController | undefined;
  #removalValidity = new AbortController();
  #removalSignature = '';
  #removalMembers: ReadonlySet<string> | undefined;
  readonly #removalPublications = new Set<symbol>();
  readonly #pendingReferences = new Map<symbol, PendingReferences>();
  background = true;
  scanning = true;
  lastInventory: number | undefined;
  lastPass: number | undefined;
  complete = false;

  readonly scan: SavedRemovalScan & Pick<Evidence, 'eligibility' | 'permit'> = {
    protected: key => {
      if (this.#ledger.protectsRemoval(key) || this.#pendingLedger?.protectsRemoval(key)) return true;
      for (const keys of this.#pendingReferences.values()) if (keys === 'overflow' || keys.has(key)) return true;
      return false;
    },
    eligibility: (key: string) => this.#tracker.eligibility(key),
    permit: (key: string) => this.#tracker.permit(key),
    decision: key => {
      const stage = this.#removalStage();
      if (stage === 'waiting') return stage;
      if (this.#ledger.removalMembers.has(key)) return 'current';
      if (stage === 'outage') return stage;
      return this.#tracker.eligibility(key) === 'eligible' ? 'confirmed' : 'unconfirmed';
    },
    guard: () => {
      const signal = this.#removalStage() === 'ready' ? this.#removalValidity.signal : AbortSignal.abort();
      return { signal, check: () => !signal.aborted && this.#removalStage() === 'ready' };
    }
  };

  #removalStage(): 'waiting' | 'outage' | 'ready' {
    if (this.#initial || this.scanning || this.#paused || this.#reconnect || this.#restartFull || this.#removalPublications.size || this.#pendingSaves.size ||
      !this.output.active() || this.#shutdown.signal.aborted) return 'waiting';
    const { local, state } = this.#ledger.inventory;
    if (local === 'unknown' && state === 'failed') return 'outage';
    if (this.#ledger.removalOverflow) return 'waiting';
    if (local === 'unknown' && state === 'pending') return 'waiting';
    return 'ready';
  }

  #updateRemoval() {
    const stage = this.#removalStage();
    const { local, state } = this.#ledger.inventory;
    const signature = stage === 'waiting' ? stage : `${stage}:${local}:${state}:${this.#tracker.hasAbsenceProof}`;
    const members = stage === 'waiting' ? undefined : this.#ledger.removalMembers;
    if (signature === this.#removalSignature && members === this.#removalMembers) return false;
    this.#removalSignature = signature;
    this.#removalMembers = members;
    const previous = this.#removalValidity;
    this.#removalValidity = new AbortController();
    previous.abort();
    this.#notify(new Set(this.owners.keys()));
    return true;
  }

  #beginRemovalPublication(references?: PendingReferences) {
    const token = Symbol();
    if (references) this.#pendingReferences.set(token, references);
    this.#removalPublications.add(token);
    if (!this.#updateRemoval() && references) {
      if (references === 'overflow') this.#notify(new Set(this.owners.keys()));
      else if (references.size) this.#notify(references);
    }
    return () => {
      this.#pendingReferences.delete(token);
      if (this.#removalPublications.delete(token)) this.#updateRemoval();
    };
  }

  constructor(private readonly win: Window, pathname: string, remember: boolean,
    private readonly checkHealth: boolean, private readonly output: Output) {
    this.#preference = `nodel.topology.background:${pathname}`;
    try { this.background = win.localStorage.getItem(this.#preference) !== 'off'; } catch { /* private browsing */ }
    this.#queue.setBackground(this.background);
    this.#queue.beginScan();
    this.#transport = new RefreshTransport(win);
    const connection = (win.navigator as (Navigator & { connection?: EventTarget }) | undefined)?.connection;
    connection?.addEventListener('change', () => this.addressSession.invalidateHints(), { signal: this.#shutdown.signal });
    this.#presence = new NodePresence(win, pathname, remember, keys => {
      const registered = new Set<string>();
      for (const key of keys) if (this.owners.has(key)) {
        registered.add(key);
        this.#replayMisses(key);
        this.#sync(key);
      }
      // Explicit removal already notified these keys synchronously. Only
      // refresh them again if newer evidence registered an owner in the meantime.
      if (registered.size) this.#notify(registered);
    });
    this.#unsubscribe = subscribeBindingInvalidations(win, name => {
      const key = localNodeKey(name);
      // A full scan can discover a new local well before its final patch
      // commits. A hint invalidates by canonical key, never by a supplied URL.
      if (!(this.#pendingLocals ?? this.#ledger.locals).has(key)) return;
      this.#dirty.set(key, ++this.#saveRevision);
      this.#pendingSaves.add(key);
      this.#invalidate(key);
      this.#tracker.invalidate();
      // A save can introduce a reference even if strict proof was already
      // incomplete. Neither an old nor a fresh review can race the reread.
      this.#updateRemoval();
      this.#notify(new Set([key]));
      if (!this.scanning) this.#queue.request(key, 'save');
    });
  }
  get healthEnabled() { return this.checkHealth; }
  get presentationOutcomes() { return this.#ledger.presentationOutcomes; }
  get presentationLocalMembers() { return this.#ledger.localMembers; }

  track(initial: Evidence) { this.#tracker = initial; }
  get addressSession() { return this.#transport.addresses; }
  startupLocals(snapshot: LocalSnapshot) {
    if (!this.#initial) return;
    // Admission precedes the next frame's progress publication. Only accept
    // hints for addressable owners even in that small window.
    const admitted = new ScanMembership();
    admitted.local(snapshot);
    this.#pendingLocals = admitted.locals;
  }
  acceptStartupOwner(key: string) { return !this.#dirty.has(key); }
  subscribe(fn: (keys: ReadonlySet<string>) => void) {
    this.#listeners.add(fn);
    return () => { this.#listeners.delete(fn); };
  }

  #notify(keys: ReadonlySet<string> = new Set()) {
    if (!this.output.active() || this.#shutdown.signal.aborted) return;
    for (const listener of this.#listeners) listener(keys);
  }

  remember(key: string, name: string) {
    if (!this.owners.has(key)) {
      this.#replayMisses(key);
      this.#sync(key, { name });
    }
  }

  forgetPresence(key: string) {
    void this.forgetPresenceMany(new Set([key]));
  }

  forgetPresenceMany(keys: ReadonlySet<string>, cutoff?: number): Promise<boolean> {
    const removed = new Set<string>();
    for (const key of keys) {
      if (this.scan.protected(key)) continue;
      removed.add(key);
      this.owners.delete(key);
      this.#invalidate(key);
      this.#work.delete(key);
    }
    const stored = this.#presence.forgetMany(removed, cutoff);
    if (removed.size) this.#notify(removed);
    return stored;
  }

  clearPresence(): Promise<boolean> {
    const stored = this.#presence.clear();
    const removed = new Set<string>();
    for (const key of this.owners.keys()) if (!this.#work.has(key)) {
      this.owners.delete(key);
      removed.add(key);
    }
    if (removed.size) this.#notify(removed);
    return stored;
  }

  #sync(key: string, patch: Partial<OwnerDiagnostics> = {}) {
    const old = this.owners.get(key);
    const name = patch.name ?? old?.name;
    if (!name) return;
    const state = this.#presence.get(key);
    const address = (this.#pendingLocals ?? this.#ledger.localMembers).has(key) ? undefined : this.addressSession.diagnostics(key);
    this.owners.set(key, { name, ...old, ...patch, address, presence: state?.presence,
      lastConfirmedAt: state?.lastConfirmedAt, ...this.#health.diagnostics(key, Date.now()) });
  }

  #addressChanges(completed?: string) {
    const changes = this.addressSession.takeChanges();
    const revoked: RemoteDiscovery[] = [];
    for (const key of this.addressSession.takeRevokedHosts()) {
      const old = this.#publishedRemote.get(key);
      const status = this.addressSession.diagnostics(key);
      if (key === completed || !old?.hostEvidence || !status || status.selected || status.reason === 'discovery-limited' ||
        this.#ledger.localMembers.has(key)) continue;
      revoked.push({ ...old, hostEvidence: null });
    }
    if (revoked.length) {
      const generation = this.#generation;
      const patch = this.#batch([], revoked);
      this.output.publish(patch, () => generation === this.#generation && !this.#shutdown.signal.aborted &&
        revoked.every(row => !this.#transport.routeIdentity(row.owner.key)), () => {
        this.#recordRoutes(revoked, this.#ledger.localMembers, []);
      });
    }
    for (const key of changes) {
      if (this.#routes.has(key) && this.#routes.get(key) !== this.#transport.routeIdentity(key)) {
        // During failover, revoke status authority without downgrading wires
        // or superseding the still-running owner comparison itself.
        this.#revokeHealth(key);
      }
      this.#sync(key);
    }
    if (changes.size) this.#notify(changes);
    return changes;
  }

  #revokeHealth(key: string) {
    this.#routes.delete(key);
    this.#health.invalidate(key);
    this.#scanRechecks.delete(key);
    if (this.#work.has(key)) {
      const empty = new Set<RefreshStatusKind>();
      this.#work.set(key, empty);
      if (this.scanning) this.#queue.scanOwner(key, empty);
    }
  }

  #invalidate(key: string) {
    this.#transport.discardSchema(key);
    this.#versions.set(key, (this.#versions.get(key) ?? 0) + 1);
    this.#config.delete(key);
    this.#revokeHealth(key);
    this.#sync(key, { checking: false });
  }

  #observe(result: Result, receivedAt: number, newPass = false): boolean {
    const { key, name } = result.owner;
    const observedAt = result.observedAt ?? receivedAt;
    const readAt = result.readAt ?? observedAt;
    const read = result.outcome === 'read' || result.outcome === 'partial';
    if (result.outcome === 'cutoff') return false;
    if (this.scanning && result.outcome === 'read') this.#manual.delete(key);
    // A cached route authorizes a request, but a failed GET on it is not a
    // sighting. Only a fresh lookup can confirm presence without a read.
    const found = result.source === 'remote' && result.lookupState === 'found' &&
      'confirmedDiscovery' in result && result.confirmedDiscovery === true;
    if ((read || found) && !result.issues.includes('identity-conflict') && !result.issues.includes('unsafe-route')) {
      this.#presence.confirm(key, result.source === 'local' ? 'local' : 'http', read ? readAt : result.discoveryAt ?? observedAt);
      if (result.source === 'remote' && result.lookupState === 'found' &&
        (this.#publishedRemote.has(key) || this.#publishedRemote.size < maxEnrichmentOwners)) {
        this.#publishedRemote.set(key, { owner: result.owner, lookupState: 'found',
          ...(result.hostEvidence === undefined ? {} : { hostEvidence: result.hostEvidence }) });
      }
    } else if (result.outcome === 'unsuccessful' && result.reason === 'no-route') this.#presence.unresolved(key);
    const health = healthScopeKey(result);
    const membership = this.#pendingLedger ?? this.#ledger;
    // Until local ownership is established a remote result cannot inherit a
    // previous scan's same-name local route (or its credential scope).
    const route = this.scanning && result.source === 'remote' && membership.inventory.local !== 'known'
      ? undefined : this.#transport.routeIdentity(key);
    const changed = this.#config.get(key)?.health !== health || !this.#routes.has(key) || this.#routes.get(key) !== route;
    this.#config.set(key, { publication: resultKey(result), health });
    // Only a new, authoritative configuration read in a freshly resolved
    // transport epoch may establish a new baseline for a reset sequence.
    const reset = changed || (newPass && result.outcome === 'read' && this.#health.needsRevalidation(key));
    if (reset) {
      this.#routes.set(key, route);
      this.#work.set(key, this.checkHealth && route ? this.#health.configure(key, result) : new Set());
    }
    this.#sync(key, { name, checking: false, lastAttempt: observedAt, unavailable: !read, ...(read ? { lastRead: readAt } : {}) });
    if (this.scanning && this.checkHealth) {
      const kinds = this.#work.get(key);
      if (kinds?.size && read && route && membership.members.has(key) && this.#transport.isCurrent(result)) {
        this.#queue.scanOwner(key, kinds, reset);
        if (!this.#paused && !this.#reconnect && this.output.active()) this.#queue.resume();
      }
    }
    return changed;
  }

  #confirmInventory(localAt: number | undefined, discoveries: Iterable<RemoteDiscovery>, httpFallbackAt?: number) {
    if (localAt !== undefined) for (const [key, name] of this.#ledger.localMembers) {
      this.#presence.confirm(key, 'local', localAt);
      this.#sync(key, { name });
    }
    for (const item of discoveries) {
      if (this.#ledger.localMembers.has(item.owner.key) || (item.lookupState !== 'found' && !item.addressLimited)) continue;
      const observedAt = item.observedAt === undefined ? httpFallbackAt : item.observedAt;
      if (observedAt != null) this.#presence.confirm(item.owner.key, 'http', observedAt);
      this.#sync(item.owner.key, { name: item.owner.name });
    }
  }

  #replayMisses(key: string) {
    const { localMembers: locals, advertised } = this.#ledger;
    if (locals.has(key) || advertised.has(key)) return;
    const previous = this.#presence.get(key);
    if (previous?.source) for (const time of this.#checks[previous.source]) this.#presence.miss(key, previous.source, time);
  }

  /** Only a completed source check is evidence of absence. References alone
   * never count as sightings, and a newer positive wins over a miss. */
  #absences(epoch: number, source?: 'local' | 'http') {
    const { inventory, advertised, localMembers: locals } = this.#ledger;
    if (inventory.local !== 'known' || inventory.state !== 'complete' || inventory.omittedAdmissions || inventory.discardedRows) return;
    this.lastInventory = Date.now();
    for (const kind of ['local', 'http'] as const) {
      if (source && kind !== source) continue;
      const checks = this.#checks[kind];
      checks.push(epoch);
      if (checks.length > 2) checks.shift();
    }
    for (const key of this.owners.keys()) {
      if (locals.has(key) || advertised.has(key)) continue;
      const previous = this.#presence.get(key);
      if (previous?.source && (!source || previous.source === source)) this.#presence.miss(key, previous.source, epoch);
    }
  }

  #syncQueue(invalidated = new Set<string>()) {
    const { members } = this.#ledger;
    for (const key of this.#work.keys()) if (!members.has(key)) {
      this.#invalidate(key);
      // Queue eviction can invalidate evidence for wires the scene still retains.
      invalidated.add(key);
      this.#work.delete(key);
      this.#dirty.delete(key);
      this.#pendingSaves.delete(key);
    }
    for (const [key, owner] of members) if (!this.#work.has(key)) {
      this.#work.set(key, new Set());
      this.remember(key, owner.name);
    }
    this.#queue.setOwners(this.#work);
    return invalidated;
  }

  #dropUnaddressableSaves() {
    for (const key of this.#dirty.keys()) if (!this.#ledger.locals.has(key)) {
      this.#dirty.delete(key);
      this.#pendingSaves.delete(key);
    }
  }

  #settleSave(key: string, revision: number | undefined, read: boolean) {
    if (revision === undefined || this.#dirty.get(key) !== revision) return;
    this.#pendingSaves.delete(key);
    if (read) this.#dirty.delete(key);
  }

  // Never let the exact route change silently underneath a cached sample.
  // This includes a different node path on the same displayed host.
  #revokeChangedRoutes(changed: Set<string>) {
    for (const [key, route] of this.#routes) {
      if (route !== this.#transport.routeIdentity(key)) changed.add(key);
    }
    for (const key of changed) this.#invalidate(key);
  }

  initial(batch: Batch) {
    if (!this.#initial) return;
    if (this.#reconnect) {
      // A real batch after an interrupted startup belongs to fresh readers.
      // Preserve the old cards as evidence for retirement, not as members or
      // polling candidates. An ordinary visibility resume does not come here.
      this.#recordRoutes(this.#ledger.advertised.values(), this.#ledger.localMembers, []);
      this.#ledger.reset();
      this.#startupFinished = false;
      this.#queue.beginScan();
      this.#scanRechecks.clear();
      this.#scanStart = this.#epoch = Math.max(Date.now(), this.#epoch + 1);
      this.#replacementStartup = true;
      this.#reconnect = false;
    }
    this.#transport.seed(batch);
    this.#ledger.accept(batch);
    if (batch.finish && !batch.paused) this.#startupFinished = true;
    const revoked = new Set<string>();
    if (batch.finish) this.#revokeChangedRoutes(revoked);
    const appliedAt = Date.now();
    this.#confirmInventory(batch.localSnapshot ? batch.localSnapshotObservedAt ?? appliedAt : undefined, batch.discoveries, appliedAt);
    this.#addressChanges();
    for (const result of batch.results) if (!this.#dirty.has(result.owner.key)) this.#observe(result, appliedAt);
    if (revoked.size) this.#notify(revoked);
  }

  started() {
    if (!this.#initial || !this.#startupFinished) return;
    this.#initial = false;
    this.#pendingLocals = undefined;
    this.#finish();
    if (this.#replacementStartup) this.#report();
  }

  #finish() {
    this.#absences(this.#scanStart);
    this.#snapshotScanRoutes();
    this.lastPass = Date.now();
    const { inventory, counts } = this.#ledger;
    this.complete = inventory.local === 'known' && inventory.state === 'complete' && !counts.unsuccessful && !counts.partial && !counts.pending;
    this.#outage = inventory.local === 'unknown' && inventory.state === 'failed';
    this.#dropUnaddressableSaves();
    this.#syncQueue();
    this.#queue.seedChecks([...this.#config.keys()].filter(key => this.addressSession.diagnostics(key)?.reason !== 'unattempted'));
    // A failed early status read may already have requested route failover.
    // Don't let the full pass's binding credit postpone that recheck.
    if (this.#scanRechecks.size) this.#queue.recheck(this.#scanRechecks);
    this.#scanRechecks.clear();
    this.#queue.endScan();
    for (const key of this.#manual) if (this.#work.has(key)) this.#queue.request(key, 'manual');
    this.#manual.clear();
    for (const key of this.#dirty.keys()) this.#queue.request(key, 'save');
    if (this.#dirty.size) this.#tracker.invalidate();
    this.scanning = false;
    if (this.#rerun) { this.#rerun = false; this.refresh(); }
    else this.resume();
    this.#updateRemoval();
    this.#notify(new Set(this.owners.keys()));
  }

  #batch(results: readonly Result[] = [], discoveries: Batch['discoveries'] = []): Batch {
    return { refresh: true, results, discoveries, counts: this.#ledger.counts,
      inventory: this.#ledger.inventory, paused: false, finish: 'complete' };
  }

  #report() {
    this.output.summary(this.#batch(this.#ledger.issues), this.#ledger.members);
  }

  #publish(batch: Batch, generation: number, after: () => void, releaseRemoval?: () => void) {
    const valid = () => !this.#shutdown.signal.aborted && generation === this.#generation;
    if (!valid()) return;
    this.output.publish(batch, valid, () => {
      if (!valid()) return;
      after();
      releaseRemoval?.();
    });
  }

  refresh(key?: string) {
    if (!this.output.active() || this.#shutdown.signal.aborted) return;
    if (key) {
      if (this.scanning) {
        if (this.#manual.size < maxEnrichmentOwners) this.#manual.add(key);
        return;
      }
      if (this.#ledger.members.has(key)) this.#queue.request(key, 'manual');
      // A missing card cannot authorize a lookup by itself. Recheck the
      // trusted inventories rather than constructing an address from history.
      else if (this.owners.has(key) && !this.scanning) this.refresh();
      return;
    }
    if (this.scanning) { if (this.#initial) this.#rerun = true; return; }
    this.scanning = true;
    this.#removalPublications.clear();
    this.#updateRemoval();
    this.#recovering?.abort();
    this.#queue.beginScan();
    this.#scanRechecks.clear();
    this.#tracker.invalidate();
    this.#pass?.cancel();
    const addresses = this.#transport.beginScan();
    this.output.addresses(this.#transport.destinations());
    this.#epoch = this.#scanStart = Math.max(this.#epoch + 1, Date.now());
    const generation = ++this.#generation;
    const next = this.#pendingLedger = new ScanMembership();
    const savesAtStart = this.#saveRevision;
    const canApply = (result: Result) => (this.#dirty.get(result.owner.key) ?? 0) <= savesAtStart ||
      (result.outcome !== 'cutoff' && result.source === 'remote' && !next.localMembers.has(result.owner.key));
    const clearedHosts = new Set<string>();
    const withheld = new Set<string>();
    let localInventoryAt: number | undefined;
    this.#notify();
    this.#pass = startFullRefresh(this.win, this.#shutdown.signal, (_graph, batch, tracker) => {
      if (generation !== this.#generation || this.#shutdown.signal.aborted) return;
      const receivedAt = Date.now();
      next.accept(batch);
      if (batch.localSnapshot) {
        localInventoryAt = batch.localSnapshotObservedAt;
        this.#pendingLocals = next.locals;
      }
      this.#transport.seed(batch);
      this.#addressChanges();
      this.output.addresses(this.#transport.destinations());
      const results = batch.results.filter(canApply);
      // Discovery may already have cleared the previous glyph (even in
      // this very batch). An identical winning result must restore it.
      for (const row of batch.discoveries) if (row.hostEvidence === null) clearedHosts.add(row.owner.key);
      const changed = results.filter(result => this.#config.get(result.owner.key)?.publication !== resultKey(result) ||
        (result.hostEvidence && clearedHosts.has(result.owner.key)));
      // The renderer can defer reading a batch until drag/save completion.
      // Revalidate just the affected owners, not the whole pass: skipping the
      // final batch would otherwise strand the scan in its running state.
      const patch = { ...batch, refresh: true, results: changed };
      this.output.publish(patch, () => {
        if (generation !== this.#generation || this.#shutdown.signal.aborted) return false;
        patch.results = changed.filter(r => canApply(r) && this.#transport.isCurrent(r));
        return true;
      }, () => {
        if (generation !== this.#generation || this.#shutdown.signal.aborted) return;
        const keys = new Set<string>();
        for (const result of batch.results) {
          const key = result.owner.key;
          if (!canApply(result) || !this.#transport.isCurrent(result)) { withheld.add(key); continue; }
          const revision = this.#dirty.get(key);
          const accepted = this.output.accepted?.(result) !== false;
          if (result.outcome !== 'cutoff' && result.source === 'local') this.#settleSave(key, revision, accepted && result.outcome === 'read');
          if (!accepted) { withheld.add(key); this.#invalidate(key); }
          else {
            next.stageRemovalExclusions(this.#ledger, result);
            this.#observe(result, receivedAt, true);
          }
          keys.add(key);
        }
        if (batch.finish) {
          // This whole pass started after these saves. Its bounded coverage
          // now supersedes the wait, even if a particular read missed cutoff.
          for (const key of this.#pendingSaves) if ((this.#dirty.get(key) ?? 0) <= savesAtStart) this.#pendingSaves.delete(key);
          this.#tracker = tracker;
          if (withheld.size) this.#tracker.invalidate();
          next.inheritRemoval(this.#ledger, withheld);
          this.#ledger = next;
          this.#pendingLedger = undefined;
          this.#pendingLocals = undefined;
          this.#confirmInventory(localInventoryAt, next.advertised.values());
          this.#finish();
          this.#report();
        } else this.#notify(keys);
      });
    }, addresses, this.output.inView);
  }

  #snapshotScanRoutes() {
    // Startup/full scans already published positive deltas, even if limited.
    // Keep omitted entries until a qualifying inventory can retire them.
    const { advertised, localMembers: locals } = this.#ledger;
    const retired = this.#retiredRoutes();
    if (!retired.length) { this.#recordRoutes(advertised.values(), locals, retired); return; }
    const keys = new Set(retired.map(result => result.owner.key));
    for (const key of keys) this.#invalidate(key);
    const retiredKeys = new Set([...keys].filter(key => !this.#ledger.members.has(key)));
    const releaseRemoval = this.#beginRemovalPublication();
    this.#publish({ ...this.#batch(retired), retiredKeys }, this.#generation, () => {
      this.#recordRoutes(advertised.values(), locals, retired);
      this.#notify(keys);
    }, releaseRemoval);
  }

  #recordRoutes(discoveries: Iterable<RemoteDiscovery>, locals: ReadonlyMap<string, string>, retired: readonly Result[]) {
    // A peer can disappear from advertising before the last reference is
    // removed. Keep only its identity until a scan can retire the card too.
    for (const { owner } of retired) {
      if (this.#ledger.members.has(owner.key)) this.#publishedRemote.set(owner.key, { owner, lookupState: 'no-route' });
      else this.#publishedRemote.delete(owner.key);
    }
    for (const key of locals.keys()) this.#publishedRemote.delete(key);
    for (const discovery of discoveries) {
      const key = discovery.owner.key;
      if (!locals.has(key) && (this.#publishedRemote.has(key) || this.#publishedRemote.size < maxEnrichmentOwners)) {
        this.#publishedRemote.set(key, discovery);
      }
    }
  }

  #retiredRoutes(): Result[] {
    const { inventory, advertised, localMembers: locals } = this.#ledger;
    if (inventory.state !== 'complete' || inventory.local !== 'known' || inventory.discardedRows || inventory.omittedAdmissions) return [];
    const retired: Result[] = [];
    for (const [key, { owner, lookupState }] of this.#publishedRemote) {
      if (locals.has(key) || advertised.has(key)) continue;
      if (lookupState === 'no-route' && this.#ledger.members.has(key)) continue;
      const presence = this.#presence.get(key);
      if (presence?.source !== 'http' || (presence.presence !== 'missing' && presence.presence !== 'lost')) continue;
      // Presentation only: revoke the host and downgrade (never erase) owned
      // assignments. An omission is not an attempted read or a new member.
      retired.push({ owner, source: 'remote', outcome: 'unsuccessful', reason: 'no-route', lookupState: 'no-route',
        hostEvidence: null, issues: [], attempts: [] });
    }
    return retired;
  }

  async #poll(kind: 'local' | 'http', signal: AbortSignal): Promise<RefreshOutcome> {
    const generation = this.#generation;
    const epoch = Math.max(this.#epoch + 1, Date.now());
    this.#epoch = epoch;
    const before = this.#ledger.members;
    const previousRemoval = this.#ledger.removalMembers;
    const previousOverflow = this.#ledger.removalOverflow;
    const previousCoverage = this.#ledger.inventory;
    const previousLocal = this.#ledger.locals;
    let snapshot: Batch['localSnapshot'];
    let discoveries: readonly RemoteDiscovery[] = [];
    let observedAt: number;
    try {
      const data = await this.#transport.inventory(kind, signal, true);
      if (signal.aborted) return false;
      observedAt = Date.now();
      if ('owners' in data) { this.#ledger.local(data); snapshot = data; }
      else {
        const incoming = [...this.#ledger.http(data)];
        if (this.#ledger.inventory.state === 'complete') discoveries = incoming;
        else if (data.scoped) discoveries = incoming.filter(item => item.lookupState === 'found' || item.lookupState === 'blocked');
      }
    } catch (error) {
      // An origin cooldown can skip admission before a request was made.
      // It is neither an inventory failure nor a new wiring observation.
      if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return 'deferred';
      this.#ledger.failed(kind);
      this.#tracker.invalidate();
      this.#outage = this.#ledger.inventory.local === 'unknown' && this.#ledger.inventory.state === 'failed';
      this.#updateRemoval();
      const revoked = new Set<string>();
      this.#revokeChangedRoutes(revoked);
      this.#addressChanges();
      if (revoked.size) this.#notify(this.#syncQueue(revoked));
      this.output.addresses(this.#transport.destinations());
      this.#report();
      return false;
    }
    const { inventory, locals, localMembers } = this.#ledger;
    this.#outage = false;
    const complete = kind === 'http' ? inventory.state === 'complete' : inventory.local === 'known';
    if (complete || discoveries.length) {
      this.#confirmInventory(snapshot ? observedAt : undefined, discoveries, observedAt);
    }
    if (complete) this.#absences(epoch, kind);
    const changes = discoveries.filter(d => {
      if (locals.has(d.owner.key)) return false;
      const old = this.#publishedRemote.get(d.owner.key);
      return !old || old.owner.name !== d.owner.name || d.hostEvidence !== old.hostEvidence || old.lookupState !== d.lookupState;
    });
    const retired = kind === 'http' ? this.#retiredRoutes() : [];
    const changed = new Set(changes.map(d => d.owner.key));
    const retiredKeys = new Set(retired.map(r => r.owner.key).filter(key => !this.#ledger.members.has(key)));
    for (const result of retired) changed.add(result.owner.key);
    for (const key of new Set([...previousLocal.keys(), ...locals.keys()])) if (previousLocal.get(key) !== locals.get(key)) changed.add(key);
    if (!complete || changed.size || before !== this.#ledger.members) this.#tracker.invalidate();
    const recovered = complete && (kind === 'http' ? previousCoverage.state !== 'complete' : previousCoverage.local !== 'known');
    // Diagnostics have consumed the inventory, but its material additions,
    // removals and retirement patches still need to reach the scene.
    const membershipChanged = previousRemoval !== this.#ledger.removalMembers || previousOverflow !== this.#ledger.removalOverflow;
    const releaseRemoval = membershipChanged || retired.length || (snapshot && (recovered || changed.size)) ? this.#beginRemovalPublication() : undefined;
    if (snapshot) this.#dropUnaddressableSaves();
    if (!releaseRemoval) this.#updateRemoval();
    this.output.addresses(this.#transport.destinations());
    this.#revokeChangedRoutes(changed);
    const revisions = this.#addressChanges();
    for (const key of revisions) if (!localMembers.has(key)) changed.add(key);
    const evicted = changed.size || recovered || (complete && before !== this.#ledger.members) ? this.#syncQueue() : undefined;
    if (complete || discoveries.length) this.#queue.recheck(changed);
    if (evicted?.size) this.#notify(evicted);
    // A limited full pass may already have omitted an owner from membership,
    // but only a complete snapshot can demote its retained card and wires.
    if (changed.size || releaseRemoval) {
      this.#publish({ ...this.#batch(retired, changes), retiredKeys, ...(snapshot ? { localSnapshot: snapshot } : {}) }, generation, () => {
        this.#recordRoutes(changes, localMembers, retired);
        this.#notify(changed);
      }, releaseRemoval);
    }
    this.#report();
    return complete;
  }

  async #run(job: RefreshJob, signal: AbortSignal): Promise<RefreshOutcome> {
    const { key, kind, priority } = job;
    if (!this.output.active() || signal.aborted) return false;
    if (kind === 'local' || kind === 'http') return this.#poll(kind, signal);
    const owner = (this.#pendingLedger ?? this.#ledger).members.get(key);
    // Queued intents survive a full scan, including a change of authority.
    if (priority === 'save' && !this.#ledger.locals.has(key)) return false;
    // A fresh full pass may already have answered the queued save. Credit
    // the comparison without repeating it; queued health checks can still run.
    if (priority === 'save' && kind === 'bindings' && !this.#dirty.has(key)) return true;
    const background = priority === 'background' || priority === 'inspector';
    if (!owner || (background && this.#outage && !this.scanning)) return false;
    const generation = this.#generation;
    const scope = kind === 'bindings' ? 'publication' : 'health';
    const signature = this.#config.get(key)?.[scope];
    const version = this.#versions.get(key);
    const saveRevision = this.#dirty.get(key);
    const current = () => !signal.aborted && generation === this.#generation && this.output.active() &&
      version === this.#versions.get(key) && signature === this.#config.get(key)?.[scope];
    const keys = new Set([key]);
    if (kind !== 'bindings') {
      if (!signature || !this.checkHealth || !this.#work.get(key)?.has(kind) ||
        !this.#routes.get(key) || this.#routes.get(key) !== this.#transport.routeIdentity(key)) return false;
      let raw: unknown;
      try { raw = await this.#transport.status(owner, kind, signal, background); }
      catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return 'deferred';
        // A real failed read makes the sample unknown, never a fault.
      }
      if (!current() || this.#routes.get(key) !== this.#transport.routeIdentity(key)) return false;
      if (this.#health.observe(key, kind, raw, Date.now())) { this.#sync(key); this.#notify(keys); }
      if (raw === undefined && this.addressSession.diagnostics(key)?.alternatives.length) {
        if (this.scanning) this.#scanRechecks.add(key);
        else this.#queue.recheck(keys);
      }
      return raw !== undefined;
    }
    if (!background) { this.#sync(key, { checking: true }); this.#notify(keys); }
    let releaseRemoval: (() => void) | undefined;
    try {
      const result = await this.#transport.read(owner, signal, background, true);
      if (!current()) return false;
      // Rolling reads can also wait behind a layout lease. Keep the original
      // result object for transport revision checks and retain its receipt here.
      const receivedAt = Date.now();
      const revisions = this.#addressChanges(typeof result === 'string' ? undefined : key);
      this.output.addresses(this.#transport.destinations());
      if (revisions.size) this.#queue.setOwners(this.#work);
      if (typeof result === 'string') {
        if (result === 'incomplete' && current()) { this.#settleSave(key, saveRevision, false); this.#updateRemoval(); }
        return result;
      }
      if (this.addressSession.diagnostics(key)?.reason === 'discovery-limited' && this.#ledger.inventory.state !== 'complete') {
        // A partial poll cannot attest a withdrawal or an attempted inspection.
        return 'deferred';
      }
      if (!current() || !this.#transport.isCurrent(result)) return 'deferred';
      const referencesChanged = this.#ledger.changesReferences(result);
      const changed = referencesChanged || signature !== resultKey(result);
      // A terminal failed comparison adds no positive references. Its status
      // patch may still be queued, but optional retries must not keep waiting.
      if (result.outcome === 'unsuccessful' || result.outcome === 'cutoff') {
        this.#settleSave(key, saveRevision, false);
        if (changed) this.#tracker.invalidate();
        this.#updateRemoval();
      }
      if (changed) {
        this.#tracker.invalidate();
        if (referencesChanged) releaseRemoval = this.#beginRemovalPublication(this.#ledger.referencedKeys(result));
        else this.#updateRemoval();
        if (!current() || !this.#transport.isCurrent(result)) return false;
        const applied = await new Promise<boolean>(resolve => {
          const finish = (accepted: boolean) => { signal.removeEventListener('abort', cancel); resolve(accepted); };
          const cancel = () => finish(false);
          signal.addEventListener('abort', cancel, { once: true });
          this.output.publish(this.#batch([result]), () => {
            if (current() && this.#transport.isCurrent(result)) return true;
            // The renderer skips applied() for rejected deferred entries.
            cancel();
            return false;
          }, () => finish(true));
        });
        if (!applied || !current() || !this.#transport.isCurrent(result)) return false;
      }
      if (this.output.accepted?.(result) === false) {
        this.#settleSave(key, saveRevision, false);
        this.#updateRemoval();
        this.#invalidate(key);
        this.#notify(keys);
        return false;
      }
      this.#ledger.observations([result]);
      this.#settleSave(key, saveRevision, result.outcome === 'read' && result.source === 'local');
      this.#updateRemoval();
      const reconfigured = this.#observe(result, receivedAt);
      if (changed || reconfigured) {
        const affected = this.#syncQueue(new Set(keys));
        this.#report();
        this.#notify(affected);
      } else this.#notify(keys);
      return result.outcome === 'read';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'deferred';
      if (current()) { this.#settleSave(key, saveRevision, false); this.#updateRemoval(); }
      throw error;
    } finally {
      releaseRemoval?.();
      if (this.owners.get(key)?.checking) { this.#sync(key, { checking: false }); this.#notify(keys); }
    }
  }

  inspect(subject?: string, owner?: string) { this.#queue.inspect(subject, owner); }
  setBackground(value: boolean) {
    this.background = value;
    this.#queue.setBackground(value);
    try { this.win.localStorage.setItem(this.#preference, value ? 'on' : 'off'); } catch { /* session only */ }
    this.#notify();
  }

  offline() {
    this.#reconnect = true;
    this.#updateRemoval();
    if (this.#pass && this.scanning) {
      // Frozen work can reuse addresses on a normal tab switch, but never
      // after connectivity loss. Replace the entire transport epoch.
      this.#generation++;
      this.#removalPublications.clear();
      this.#pass.cancel();
      this.#pass = undefined;
      this.#pendingLedger = undefined;
      this.#pendingLocals = undefined;
      this.scanning = false;
      this.#restartFull = true;
    }
    this.#tracker.invalidate();
    this.#transport.clear();
    const revoked = new Set<string>();
    this.#revokeChangedRoutes(revoked);
    this.#notify(revoked);
    this.output.addresses(this.#transport.destinations());
    this.suspend();
  }

  suspend() {
    this.#recovering?.abort();
    this.#paused = true;
    this.#updateRemoval();
    this.#queue.suspend();
    this.#pass?.freeze();
    if (this.#expiry !== undefined) this.win.clearInterval(this.#expiry);
    this.#expiry = undefined;
  }

  resume() {
    if (!this.output.active() || this.#shutdown.signal.aborted) return;
    if (this.#restartFull) {
      this.#restartFull = this.#paused = this.#reconnect = false;
      this.refresh();
      return;
    }
    if (this.#paused) this.#pass?.resume();
    this.#paused = false;
    if (!this.scanning && this.#reconnect) {
      if (this.#recovering && !this.#recovering.signal.aborted) return;
      const controller = this.#recovering = new AbortController();
      void this.#revalidate(controller);
    } else if (!this.#reconnect) this.#queue.resume();
    this.#updateRemoval();
    if (this.#expiry === undefined && this.checkHealth) {
      const expire = () => {
        const keys = this.#health.expire(Date.now());
        for (const key of keys) this.#sync(key);
        if (keys.size) this.#notify(keys);
      };
      expire();
      this.#expiry = this.win.setInterval(expire, 30_000);
    }
  }

  async #revalidate(controller: AbortController) {
    const { signal } = controller;
    // No queued save or manual retry may use a pre-outage peer capability.
    // Start with inventory, not a second, aggressive binding pass.
    for (const kind of ['local', 'http'] as const) {
      if (signal.aborted || !this.output.active()) return;
      await this.#poll(kind, signal);
    }
    if (signal.aborted || !this.output.active()) return;
    this.#reconnect = false;
    this.#updateRemoval();
    this.#queue.resume();
  }

  dispose() {
    this.#recovering?.abort();
    this.#shutdown.abort();
    this.#removalValidity.abort();
    this.#queue.dispose();
    this.#transport.clear();
    this.addressSession.dispose();
    this.#unsubscribe();
    this.#presence.dispose();
    this.#listeners.clear();
    if (this.#expiry !== undefined) this.win.clearInterval(this.#expiry);
  }
}

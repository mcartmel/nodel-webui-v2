import type { NodelRemoteBindings } from '../../api/nodel-types';
import { AddressSession, addressSession, addressFailure, SupersededAddressLookup, type Evaluation } from './address-session';
import { createEnrichmentLimiter, enrichmentClock, type EnrichmentClock, type EnrichmentLimiter } from './enrichment-limiter';
import { declaredBindings } from './declared-bindings';
import {
  createRemoteEnrichmentReaders, enrichmentReadFailure, EnrichmentResponseLimit, maxEnrichmentOwners,
  ownerFromName, routeLimit, schemaReadFor, validOwner, type PolicyIssue, type RemoteAdvertisement,
  type RemoteEnrichmentOwner, type RemoteEnrichmentReaders, type RemoteHostEvidence, type RemoteInventory, type RemoteLookup, type SchemaRead
} from './enrichment-transport';
import { localSnapshotBudgetMs, unfinishedLocalReader, type LocalSnapshot, type LocalSnapshotOwner } from './local-snapshot';
import { createUiDestinationEvidence } from './ui-destination-evidence';

export { createEnrichmentLimiter, createRemoteEnrichmentReaders };
export type { EnrichmentLimiter, RemoteEnrichmentOwner, RemoteEnrichmentReaders };

type AttemptFailure = 'timeout' | 'transport' | 'invalid-data';
export type RemoteEnrichmentFailure =
  | 'lookup-timeout' | 'lookup-transport' | 'lookup-invalid-data' | 'lookup-limited' | 'lookup-interrupted'
  | 'no-route' | 'policy-blocked' | AttemptFailure | 'prepare-failed';
export type RemoteEnrichmentLookupState = 'pending' | 'found' | 'no-route' | 'failed' | 'blocked' | 'invalid';

export interface RemoteEnrichmentTiming extends EnrichmentClock {
  requestFrame(callback: () => void): number;
  cancelFrame(handle: number): void;
}

export interface PreparedEnrichment<T> {
  readonly outcome: 'read' | 'partial';
  readonly prepared: T;
}

type OwnerOutcome<T> = PreparedEnrichment<T> | { readonly outcome: 'unsuccessful'; readonly reason: RemoteEnrichmentFailure };
export type RemoteEnrichmentResult<T> = {
  readonly owner: RemoteEnrichmentOwner;
  /** Unix milliseconds when the latest owner attempt settled, before deferred publication. */
  readonly observedAt?: number;
  /** Receipt of the selected config when it predates the final attempt. */
  readonly readAt?: number;
  /** Receipt of a fresh exact lookup; does not itself grant presence or a route. */
  readonly discoveryAt?: number;
  readonly lookupState: RemoteEnrichmentLookupState;
  readonly issues: readonly PolicyIssue[];
  readonly attempts: readonly AttemptFailure[];
  readonly hostEvidence?: RemoteHostEvidence;
} & ((OwnerOutcome<T> & { readonly source: 'local' | 'remote' }) | { readonly outcome: 'cutoff' });

export interface RemoteDiscovery {
  readonly owner: RemoteEnrichmentOwner;
  readonly lookupState: RemoteEnrichmentLookupState;
  /** Unix milliseconds at receipt, or null for a metadata-only update without a sighting. */
  readonly observedAt?: number | null;
  /** A clean HTTP sighting even though the per-owner address cap prevents inspection. */
  readonly addressLimited?: true;
  readonly hostEvidence?: RemoteHostEvidence;
}

export interface RemoteInventoryProgress {
  readonly coverage: 'HTTP advertisements only';
  readonly state: 'pending' | 'complete' | 'limited' | 'failed';
  readonly local: 'known' | 'limited' | 'unknown';
  readonly rows: number;
  readonly discardedRows: number;
  readonly advertised: number;
  /** Rejected admissions, not a count of distinct otherwise invisible owners. */
  readonly omittedAdmissions: number;
  readonly reason?: 'rows' | 'bytes' | 'malformed-rows' | 'capacity' | 'interrupted' | AttemptFailure;
}

export interface RemoteEnrichmentCounts {
  readonly total: number;
  readonly pending: number;
  readonly read: number;
  readonly partial: number;
  readonly unsuccessful: number;
  readonly unreachable: number;
  readonly unresolved: number;
  readonly invalid: number;
  readonly lookupFailed: number;
  readonly noRoute: number;
}

export interface RemoteEnrichmentBatch<T> {
  readonly [addressSession]?: AddressSession;
  /** Post-startup owner replacement, not additive initial evidence. */
  readonly refresh?: boolean;
  /** Confirmed remote retirements, not attempted inspections or new members. */
  readonly retiredKeys?: ReadonlySet<string>;
  /** Apply discoveries first. They can introduce isolated owners before their results. */
  readonly discoveries: readonly RemoteDiscovery[];
  /** Valid HTTP identities omitted by the combined owner cap; no projection or request authority. */
  readonly unadmittedAdvertisements?: readonly RemoteEnrichmentOwner[];
  readonly results: readonly RemoteEnrichmentResult<T>[];
  readonly inventory: RemoteInventoryProgress;
  readonly counts: RemoteEnrichmentCounts;
  readonly paused: boolean;
  /** Inventory names from the serving origin, published once before owner outcomes. */
  readonly localSnapshot?: LocalSnapshot;
  /** Unix milliseconds when the local inventory settled, not when its delta was published. */
  readonly localSnapshotObservedAt?: number;
  /** Live, scan-owned navigation evidence by canonical owner key. Do not copy or persist. */
  readonly uiDestinations?: ReadonlyMap<string, string>;
  readonly preview?: {
    readonly localSettled: boolean;
    readonly localPrioritySettled: boolean;
    readonly prioritySettled: boolean;
  };
  readonly finish?: 'complete';
}

type OperationKind = 'local-inventory' | 'inventory' | 'lookup' | 'remote-read' | 'local-read' | 'host-probe' | 'binding-schema';
export type RemoteEnrichmentMeasurement = {
  readonly event: 'start' | 'settle';
  readonly operation: OperationKind;
  readonly at: number;
  readonly physical: number;
  readonly ownerId?: string;
  readonly eligibleAgeMs?: number;
  readonly ownerAgeMs?: number;
  readonly referenceDistance?: number;
  readonly dispatch?: 'priority' | 'oldest' | 'reserved' | 'viewport';
};

interface RemoteEnrichmentOptions<T> {
  owners: readonly RemoteEnrichmentOwner[];
  localSnapshot?: LocalSnapshot;
  /** Opt in to the shared initial discovery pass rather than a terminal snapshot handoff. */
  readLocalInventory?(this: void, signal: AbortSignal): Promise<LocalSnapshot>;
  /** Synchronous membership admission, before the first owner dispatch or frame publication. */
  localInventoryAccepted?(this: void, snapshot: LocalSnapshot): void;
  prepare(this: void, owner: RemoteEnrichmentOwner, bindings: NodelRemoteBindings, collectFollowUps: boolean): PreparedEnrichment<T> & {
    followUpOwners?: readonly RemoteEnrichmentOwner[];
  };
  apply(this: void, batch: RemoteEnrichmentBatch<T>): void;
  /** Read current priority cheaply; never inspects an unvalidated URL or name. */
  priority?(this: void, owner: RemoteEnrichmentOwner): boolean;
  measure?(this: void, event: RemoteEnrichmentMeasurement): void;
  signal?: AbortSignal;
  limiter?: EnrichmentLimiter;
  readers?: RemoteEnrichmentReaders;
  addresses?: AddressSession;
  timing?: RemoteEnrichmentTiming;
}

const requestBudget = 3_000;
const previewOwners = 8;
const previewHops = 3;
const sliceItems = 64;
const sliceMs = 4;
const browserTiming: RemoteEnrichmentTiming = {
  ...enrichmentClock,
  requestFrame: (callback) => window.requestAnimationFrame(callback),
  cancelFrame: (handle) => window.cancelAnimationFrame(handle)
};
let browserLimiter: EnrichmentLimiter | undefined;

interface Work {
  owner: RemoteEnrichmentOwner;
  local?: (signal: AbortSignal) => Promise<NodelRemoteBindings>;
  readonly admittedAt: number;
  eligibleAt: number;
  direct: boolean;
  distance: number;
  references?: Set<Work>;
  referenced: boolean;
  discovery?: RemoteLookup;
  lastHttpSightingAt?: number;
  observedAt?: number;
  lookupState: RemoteEnrichmentLookupState;
  lookupStarted: boolean;
  earlyLookupFailure?: RemoteEnrichmentFailure;
  bulkAdvertised?: true;
  lookupSuperseded?: true;
  routeIndex: number;
  evaluation?: Evaluation;
  revision?: Evaluation['set'];
  terminal: boolean;
  attempts: AttemptFailure[];
}

interface Operation {
  readonly kind: OperationKind;
  readonly controller: AbortController;
  readonly item?: Work;
  abandon(): boolean;
  pauseDeadline(): void;
  resumeDeadline(): void;
}

function localIdentity(owner: LocalSnapshotOwner) {
  return owner.key ? `simple:${owner.key}` : `opaque:${owner.name}`;
}

/** A single expanding pass. Logical deadlines never release physical request leases. */
export function startRemoteEnrichment<T>(options: RemoteEnrichmentOptions<T>) {
  const { signal, prepare, apply, priority, measure, readLocalInventory, timing = browserTiming } = options;
  const concurrent = readLocalInventory !== undefined;
  const limiter = options.limiter ?? (timing === browserTiming ? browserLimiter ??= createEnrichmentLimiter() : createEnrichmentLimiter(timing));
  const source = options.readers?.candidateSource;
  const addresses = options.addresses ?? (options.readers && !source ? undefined :
    new AddressSession(source?.origin ?? window.location.origin, source?.fetcher ?? fetch, () => timing.now()));
  const readers = options.readers;
  const evaluating = new Set<Work>();
  const strikes = new Map<string, { key: string; until: number }>();
  const cooling = (origin: string) => (strikes.get(origin)?.until ?? 0) > timing.now();
  const locals = new Set(options.localSnapshot?.owners.map(localIdentity));
  const work = new Map<string, Work>();
  const ready = new Set<Work>();
  const schemas = new Map<Work, { bindings: NodelRemoteBindings; partial: boolean; request: SchemaRead }>();
  // These already have discovery evidence but may become uncovered references
  // before the rest of the queue settles. Publish just one terminal outcome.
  const withoutRoute = new Set<Work>();
  const active = new Set<Operation>();
  const busy = new Set<Work>();
  const discoveries = new Map<string, RemoteDiscovery>();
  const unadmittedAdvertisements = new Map<string, RemoteEnrichmentOwner>();
  const results = new Map<string, RemoteEnrichmentResult<T>>();
  const navigation = createUiDestinationEvidence();
  const intake: Array<{ item: Work; prepared: PreparedEnrichment<T>; candidates: readonly RemoteEnrichmentOwner[]; next: number }> = [];
  const priorityStarted = new Set<Work>();
  const promotions = new Map<Work, Iterator<Work>>();
  const counts = { total: 0, pending: 0, read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 };
  let inventory: RemoteInventoryProgress = {
    state: 'pending', coverage: 'HTTP advertisements only',
    local: options.localSnapshot ? options.localSnapshot.inventory?.state === 'limited' ? 'limited' : 'known' : 'unknown',
    rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0
  };
  let incoming: RemoteInventory['advertisements'] = [];
  // Admission can wait for resume and span multiple slices, but all rows share one receipt time.
  let inventoryObservedAt = 0;
  let cursor = 0;
  let inventoryStarted = false;
  let localInventoryStarted = false;
  let localAccepted = !concurrent;
  // The scheduler can continue after an unavailable inventory, but a remote
  // link requires positive evidence that its key is not owned locally.
  let localOwnershipComplete = !concurrent && options.localSnapshot?.inventory?.state === 'complete';
  let localInventoryDelta: { localSnapshot: LocalSnapshot; localSnapshotObservedAt: number } | undefined;
  let localDeadline = Infinity;
  let localPending = 0;
  let inventoryAccepted = false;
  let inventoryRowsLimited = false;
  let inventoryScopeKnown = false;
  let seedCursor: Iterator<Work> | undefined;
  let dispatches = 0;
  let deferred = 0;
  let state: 'running' | 'paused' | 'retired' = 'running';
  let pausedAt: number | undefined;
  let task: { handle: number } | undefined;
  let frame: { handle: number } | undefined;
  let unsubscribe: (() => void) | undefined;
  let resolveIdle!: () => void;
  const idle = new Promise<void>((resolve) => { resolveIdle = resolve; });

  function observe(event: RemoteEnrichmentMeasurement) {
    try { measure?.(event); } catch { /* Measurements cannot interrupt work. */ }
  }

  function reportOmission() {
    inventory = { ...inventory, omittedAdmissions: inventory.omittedAdmissions + 1 };
    if (inventory.state === 'complete') inventory = { ...inventory, state: 'limited', reason: 'capacity' };
    publish();
  }

  function admit(candidate: RemoteEnrichmentOwner, direct: boolean, referenced: boolean, local?: Work['local']) {
    if ((!local && !validOwner(candidate)) || (!local && locals.has(candidate.key))) return;
    const current = work.get(candidate.key);
    if (current) {
      current.referenced ||= referenced;
      if (local && !current.local) {
        current.local = local;
        current.owner = Object.freeze({ ...candidate });
        delete current.discovery;
        current.lookupState = 'pending';
        withoutRoute.delete(current);
        discoveries.delete(candidate.key);
      }
      return current;
    }
    if (work.size + locals.size - localWork >= maxEnrichmentOwners && !local) { reportOmission(); return; }
    const now = timing.now();
    const item: Work = {
      owner: Object.freeze({ ...candidate }), ...(local ? { local } : {}), admittedAt: now, eligibleAt: now,
      direct, referenced, distance: local ? 0 : direct ? 1 : Infinity,
      lookupState: 'pending', lookupStarted: false, routeIndex: 0, terminal: false, attempts: []
    };
    work.set(candidate.key, item);
    counts.total += 1;
    counts.pending += 1;
    return item;
  }

  function promote(item: Work, distance: number) {
    if (distance > previewHops || distance >= item.distance) return;
    item.distance = distance;
    // A shorter route can traverse already-inspected owners without re-reading them.
    if (item.references?.size) promotions.set(item, item.references.values());
  }

  function preferred(item: Work) {
    return concurrent ? item.distance <= previewHops && (priorityStarted.has(item) || priorityStarted.size < previewOwners)
      : item.local || item.direct || priority?.(item.owner);
  }

  function finishLocal(snapshot?: LocalSnapshot) {
    localAccepted = true;
    localOwnershipComplete = snapshot?.inventory?.state === 'complete';
    if (snapshot) {
      localInventoryDelta = { localSnapshot: snapshot, localSnapshotObservedAt: Date.now() };
      inventory = { ...inventory, local: snapshot.inventory?.state === 'limited' ? 'limited' : 'known' };
      for (const local of snapshot.owners) locals.add(localIdentity(local));
      for (const local of snapshot.owners) {
        const key = localIdentity(local);
        navigation.forget(key);
        const reader = unfinishedLocalReader(snapshot, local);
        if (reader) {
          const item = admit(ownerFromName(local.name, key), true, false, reader);
          if (item) {
            localWork += 1;
            localPending += 1;
            promote(item, 0);
            enqueue(item);
          }
        } else {
          // A local identity still wins even if ambiguous or unreadable.
          const item = work.get(key);
          if (item) {
            work.delete(key);
            ready.delete(item);
            withoutRoute.delete(item);
            counts.total -= 1;
            counts.pending -= 1;
          }
          discoveries.delete(key);
        }
      }
      options.localInventoryAccepted?.(snapshot);
    }
    publish();
  }

  function enqueue(item: Work) {
    if (item.terminal || ready.has(item)) return;
    if (!item.local && !item.referenced && !item.discovery?.routes.length && !(addresses && item.discovery?.addressLimited)) {
      withoutRoute.add(item);
      return;
    }
    withoutRoute.delete(item);
    item.eligibleAt = timing.now();
    ready.add(item);
  }

  function applyDiscovery(item: Work, observedAt: number) {
    const evidence = item.discovery;
    if (!evidence?.advertised) return;
    const advertised = evidence.advertisedName ? ownerFromName(evidence.advertisedName, item.owner.key) : item.owner;
    // Bulk rows can be admitted after a more recent exact response for this owner.
    if (item.lookupState === 'found' || evidence.addressLimited) {
      item.lastHttpSightingAt = Math.max(item.lastHttpSightingAt ?? observedAt, observedAt);
    }
    discoveries.set(item.owner.key, { owner: validOwner(advertised) ? advertised : item.owner, lookupState: item.lookupState,
      observedAt: item.lastHttpSightingAt ?? null,
      ...(evidence.addressLimited ? { addressLimited: true } : {}),
      ...(evidence.hostEvidence !== undefined ? { hostEvidence: evidence.hostEvidence } : {}) });
    publish();
  }

  function acceptAdvertisement(advertisement: RemoteAdvertisement) {
    const { owner } = advertisement;
    const item = admit(owner, false, false);
    if (!item) {
      if (advertisement.advertised && !locals.has(owner.key) && validOwner(owner)) {
        unadmittedAdvertisements.set(owner.key, ownerFromName(owner.name, owner.key));
        publish();
      }
      return;
    }
    item.bulkAdvertised = true;
    item.observedAt ??= inventoryObservedAt;
    const destination = addresses ? () => addresses.destinations.get(item.owner.key) : advertisement.limited ? null : advertisement.uiDestination;
    if (destination !== undefined) navigation.set(item.owner.key, 'inventory', destination);
    item.discovery = !addresses && concurrent && item.lookupStarted ? combineEvidence(advertisement, item.discovery) : advertisement;
    if (!item.terminal) item.lookupState = routeState(item.discovery.routes.length, item.discovery.issues, advertisement.limited || (!addresses && inventoryRowsLimited));
    applyDiscovery(item, inventoryObservedAt);
    enqueue(item);
  }

  function record(item: Work, outcome: OwnerOutcome<T>) {
    if (state === 'retired' || item.terminal) return;
    const readAt = item.evaluation?.readAt;
    evaluating.delete(item);
    delete item.evaluation;
    if (item.revision && !addresses?.valid(item.owner, item.revision)) {
      item.lookupState = 'blocked';
      outcome = { outcome: 'unsuccessful', reason: 'policy-blocked' };
    }
    item.terminal = true;
    if (concurrent && item.local) localPending -= 1;
    counts.pending -= 1;
    counts[outcome.outcome] += 1;
    if (outcome.outcome === 'unsuccessful') {
      switch (outcome.reason) {
        case 'transport': case 'timeout': counts.unreachable += 1; break;
        case 'invalid-data': case 'prepare-failed': counts.invalid += 1; break;
        case 'no-route': counts.noRoute += 1; break;
        case 'policy-blocked': counts.unresolved += 1; break;
        default: counts.lookupFailed += 1;
      }
    }
    const hostEvidence = addresses && !item.local ? addresses.host(item.owner.key) : item.discovery?.hostEvidence;
    const result: RemoteEnrichmentResult<T> = { owner: item.owner, observedAt: item.observedAt ?? Date.now(),
      ...(outcome.outcome !== 'unsuccessful' && readAt !== undefined ? { readAt } : {}),
      source: item.local ? 'local' : 'remote', lookupState: item.lookupState,
      issues: item.discovery?.issues ?? [], attempts: [...item.attempts],
      ...(hostEvidence !== undefined ? { hostEvidence } : {}), ...outcome };
    if (item.revision && outcome.outcome !== 'unsuccessful') addresses?.stamp(result, item.owner, item.revision);
    results.set(item.owner.key, result);
    publish();
  }

  function unsuccessful(item: Work, reason: RemoteEnrichmentFailure) { record(item, { outcome: 'unsuccessful', reason }); }

  function routeState(routeCount: number, issues?: readonly PolicyIssue[], limited?: boolean): RemoteEnrichmentLookupState {
    if (routeCount) return 'found';
    // AddressSession has already distinguished a blocked owner from one with
    // incomplete route evidence and a retained warning.
    if (addresses && limited) return 'invalid';
    return issues?.length ? 'blocked' : limited ? 'invalid' : 'no-route';
  }

  function settleWithoutRoute(item: Work) {
    const live = addresses?.current(item.owner);
    if (live?.status.state === 'blocked') {
      item.lookupState = 'blocked';
      item.discovery = { ...item.discovery, advertised: item.discovery?.advertised ?? false, routes: [], issues: live.issues };
    } else if (item.lookupSuperseded && live?.status.state === 'no-route') item.lookupState = 'no-route';
    const withheld = item.lookupSuperseded || item.discovery?.exactOmission ||
      (inventoryRowsLimited && (item.bulkAdvertised || item.discovery?.exactRoute || addresses?.canLookupLimited()));
    if (withheld && live?.status.state === 'incomplete') {
      // Incomplete coverage can withhold route capability without proving an
      // omission or a failed owner inspection.
      deferOwner(item);
      return;
    }
    unsuccessful(item, item.lookupState === 'blocked' ? 'policy-blocked' : item.earlyLookupFailure ??
      (item.lookupState === 'invalid' ? 'lookup-limited' : 'no-route'));
  }

  function deferOwner(item: Work) {
    deferred += 1;
    item.terminal = true;
    evaluating.delete(item);
    delete item.evaluation;
    publish();
  }

  function combineEvidence(primary: RemoteLookup, other?: RemoteLookup): RemoteLookup {
    if (!other) return primary;
    const routes = new Map(primary.routes.map((route) => [route.url, route]));
    for (const route of other.routes) if (!routes.has(route.url)) routes.set(route.url, route);
    const hosts = new Set([...routes.values()].map((route) => new URL(route.url).host));
    const { hostEvidence: _host, ...fields } = primary;
    const host = hosts.size > 1 || primary.hostEvidence === null || other.hostEvidence === null ? null
      : hosts.size === 1 ? primary.hostEvidence ?? other.hostEvidence : undefined;
    return { ...fields, routes: [...routes.values()], issues: [...new Set([...primary.issues, ...other.issues])].sort(),
      ...(host !== undefined ? { hostEvidence: host } : {}) };
  }

  function settleLookup(item: Work, evidence: RemoteLookup) {
    if (addresses) {
      navigation.set(item.owner.key, 'exact', () => addresses.destinations.get(item.owner.key));
      const first = !item.discovery?.advertised;
      if (evidence.advertised || (!item.discovery && evidence.exactOmission)) item.discovery = evidence;
      item.lookupState = routeState(evidence.routes.length, evidence.issues, evidence.limited);
      // Startup and full refresh need a sighting even after a name-only bulk
      // row. Require the exact reply's own usable route, not a retained one.
      const sighting = concurrent && evidence.exactRoute && item.lookupState === 'found';
      if (evidence.advertised && (first || sighting)) applyDiscovery(item, Date.now());
      enqueue(item);
      publish();
      return;
    }
    navigation.set(item.owner.key, 'exact', evidence.advertised && !evidence.limited ? evidence.uiDestination ?? null : null);
    // A lookup can revoke navigation without changing any reported owner or
    // host, including when it quarantines a different owner's address.
    publish();
    const previous = item.discovery;
    if (concurrent && item.distance === 1) {
      if (evidence.advertised) item.discovery = previous ? combineEvidence(previous, evidence) : evidence;
      const routes = item.discovery?.routes ?? [];
      item.lookupState = routeState(routes.length, item.discovery?.issues, evidence.limited);
      if (evidence.advertised && (!previous || previous.hostEvidence !== item.discovery?.hostEvidence)) applyDiscovery(item, Date.now());
      // The exact request can start early, but the bulk response can still
      // supply fallback routes or quarantine the exact route before any GET.
      enqueue(item);
      return;
    }
    if (evidence.advertised) item.discovery = {
      ...evidence, issues: [...new Set([...(previous?.issues ?? []), ...evidence.issues])].sort()
    };
    item.lookupState = routeState(evidence.routes.length, item.discovery?.issues, evidence.limited);
    if (evidence.advertised && !previous) applyDiscovery(item, Date.now());
    if (evidence.routes.length) enqueue(item);
    else settleWithoutRoute(item);
  }

  function settleBindings(item: Work, bindings: NodelRemoteBindings, partial = false) {
    const request = schemaReadFor(bindings);
    if (!request) return projectBindings(item, bindings, partial);
    schemas.set(item, { bindings, partial, request });
    enqueue(item);
    schedule();
  }

  function projectBindings(item: Work, bindings: NodelRemoteBindings, partial: boolean) {
    let prepared: ReturnType<RemoteEnrichmentOptions<T>['prepare']>;
    try { prepared = prepare(item.owner, bindings, true); }
    catch { unsuccessful(item, 'prepare-failed'); return; }
    if (state === 'retired') return;
    const { followUpOwners = [], ...result } = prepared;
    // Projection can recover affirmative assignments but cannot promote the
    // evaluator's partial coverage to permission to delete omitted wires.
    if (partial) result.outcome = 'partial';
    if (followUpOwners.length) intake.push({ item, prepared: result, candidates: followUpOwners, next: 0 });
    else record(item, result);
  }

  function finishInventory(result?: RemoteInventory, failure?: RemoteInventoryProgress['reason']) {
    inventoryAccepted = true;
    if (failure === 'timeout') addresses?.reset();
    if (result) {
      inventoryObservedAt = Date.now();
      incoming = result.advertisements;
      const responseLimit = result.limited ?? (result.discardedRows ? 'malformed-rows' : undefined);
      inventoryRowsLimited = Boolean(responseLimit);
      inventoryScopeKnown = addresses !== undefined && result.scoped === true;
      const reason = responseLimit ?? (inventory.omittedAdmissions ? 'capacity' : undefined);
      inventory = { ...inventory, rows: result.rows, discardedRows: result.discardedRows, advertised: result.advertisements.length,
        state: reason ? 'limited' : 'complete', ...(reason ? { reason } : {}) };
    } else {
      inventory = { ...inventory, state: failure === 'bytes' ? 'limited' : 'failed', ...(failure ? { reason: failure } : {}) };
    }
    publish();
  }

  function alive() { return state !== 'retired' && !signal?.aborted; }
  function runnable() { return state === 'running' && !signal?.aborted; }

  function start<V>(kind: OperationKind, release: () => void, run: (signal: AbortSignal) => Promise<V>, success: (value: V) => void,
    failure: (reason: AttemptFailure | 'bytes') => void, item?: Work, dispatch?: RemoteEnrichmentMeasurement['dispatch']) {
    const controller = new AbortController();
    const startedAt = timing.now();
    // Keep the original local I/O guard for inspections already underway near
    // the boundary. Unstarted local work continues in the same background queue.
    const budget = kind === 'local-read' && startedAt < localDeadline ? Math.min(requestBudget, localDeadline - startedAt) : requestBudget;
    let expires = startedAt + budget;
    let handled = false;
    let remaining: number | undefined;
    let timer: number | undefined;
    const operation: Operation = {
      controller, kind, ...(item ? { item } : {}),
      abandon() {
        if (handled) return false;
        handled = true;
        clearDeadline();
        return true;
      },
      pauseDeadline() {
        if (handled || remaining !== undefined) return;
        remaining = Math.max(0, expires - timing.now());
        clearDeadline();
      },
      resumeDeadline() {
        if (handled || remaining === undefined) return;
        const delay = remaining;
        expires = timing.now() + delay;
        remaining = undefined;
        timer = timing.setTimer(expire, Math.ceil(delay));
      }
    };
    timer = timing.setTimer(expire, budget);
    active.add(operation);
    if (item) busy.add(item);

    function clearDeadline() {
      if (timer !== undefined) timing.clearTimer(timer);
      timer = undefined;
    }

    function settleAttempt() {
      handled = true;
      // Optional schema reads, follow-up admission and frame delivery can all
      // wait for resume. None of them is a fresher owner observation.
      if (item && (kind === 'local-read' || kind === 'remote-read' || kind === 'lookup')) item.observedAt = Date.now();
    }

    function expire() {
      if (handled || remaining !== undefined || !alive()) return;
      settleAttempt();
      controller.abort();
      if (state !== 'retired' && !signal?.aborted) failure('timeout');
      schedule();
    }

    async function execute() {
      try {
        observe({ event: 'start', operation: kind, at: startedAt, physical: limiter.active,
          ...(item ? { ownerId: item.owner.id, eligibleAgeMs: startedAt - item.eligibleAt, ownerAgeMs: startedAt - item.admittedAt } : {}),
          ...(concurrent && item && Number.isFinite(item.distance) ? { referenceDistance: item.distance } : {}),
          ...(dispatch ? { dispatch } : {}) });
        if (!alive() || controller.signal.aborted) return;
        const value = await run(controller.signal);
        if (handled || !alive()) return;
        if (remaining === undefined && timing.now() >= expires) { expire(); return; }
        settleAttempt();
        success(value);
      } catch (error) {
        if (handled || !alive()) return;
        if (remaining === undefined && timing.now() >= expires) { expire(); return; }
        settleAttempt();
        failure(error instanceof EnrichmentResponseLimit && (kind === 'inventory' || kind === 'lookup') ? 'bytes' : enrichmentReadFailure(error));
      } finally {
        clearDeadline();
        active.delete(operation);
        if (item) busy.delete(item);
        release();
        observe({ event: 'settle', operation: kind, at: timing.now(), physical: limiter.active, ...(item ? { ownerId: item.owner.id } : {}) });
        if (state === 'retired' && !active.size) resolveIdle();
        schedule();
      }
    }
    void execute();
  }

  function nextRoute(item: Work) {
    const routes = item.discovery?.routes ?? [];
    while (item.routeIndex < Math.min(routeLimit, routes.length)) {
      const route = routes[item.routeIndex]!;
      if (readers?.allows?.(item.owner, route) !== false) {
        item.lookupState = 'found';
        return route;
      }
      item.routeIndex += 1;
      item.lookupState = 'blocked';
      if (item.discovery) item.discovery = { ...item.discovery, issues: [...new Set<PolicyIssue>([...item.discovery.issues, 'identity-conflict'])] };
    }
    return undefined;
  }

  function step(item: Work) {
    if (!addresses || item.local || !inventoryAccepted || cursor < incoming.length) return;
    if (item.evaluation && !addresses.valid(item.owner, item.evaluation.set)) {
      delete item.evaluation;
      evaluating.delete(item);
    }
    if (!item.evaluation) {
      const set = addresses.current(item.owner);
      if (!set?.routes.length && !(item.discovery?.addressLimited && set?.status.state === 'incomplete' && set.status.reason === 'address-limit')) {
        if (set && item.discovery?.routes.length) {
          item.lookupState = routeState(0, set.issues, set.status.state === 'incomplete');
          item.discovery = { ...item.discovery, routes: [], issues: set.issues, hostEvidence: null };
        }
        return;
      }
      if (set.routes.length > 1 && evaluating.size >= 4) return 'waiting';
      item.evaluation = addresses.begin(item.owner);
      item.revision = set;
      if (set.routes.length > 1) evaluating.add(item);
    }
    const { set, comparison } = item.evaluation;
    // Do not fetch and discard a healthy body for every waiting owner. The
    // rolling lane reserves real first trials for these revisions instead.
    if (set.routes.length > 1 && !comparison && set.routes.some(route => cooling(route.origin))) return 'deferred';
    return addresses.next(item.evaluation, set.routes.length > 1 ? cooling : undefined);
  }

  function pick() {
    type Lane = { oldest?: Work; preferred?: Work; oldestNormal?: Work; visible?: Work; schema?: Work };
    const reserve = dispatches % 4 === 3;
    const bulkPending = !inventoryAccepted || cursor < incoming.length;
    const open: Lane = {};
    const capped: Lane = {};
    let cappedOrigin: string | undefined;
    let contested = false;
    for (const item of ready) {
      if (busy.has(item)) continue;
      if (concurrent && !item.local) {
        if (!localAccepted) continue;
        if (bulkPending) {
          if (!item.referenced || item.distance !== 1 || item.lookupStarted || item.discovery?.routes.length) continue;
        }
      }
      const schema = schemas.get(item);
      const multiple = (item.discovery?.routes.length ?? 0) > 1;
      if (addresses && multiple && !item.evaluation && evaluating.size >= 4) continue;
      const pending = !schema && addresses && (multiple || item.evaluation) ? step(item) : undefined;
      if (pending === 'waiting') continue;
      const origin = schema ? (item.local ? undefined : schema.request.origin) : addresses
        ? (pending && pending !== 'deferred' ? pending.route.origin : item.discovery?.routes[0]?.origin) : nextRoute(item)?.origin;
      let lane = open;
      if (origin && limiter.remoteActive(origin) >= 2) {
        if (cappedOrigin && cappedOrigin !== origin) contested = true;
        cappedOrigin ??= origin;
        lane = capped;
      }
      lane.oldest ??= item;
      // Finish admitted configurations before retaining more bodies, but
      // only in a lane eligible under the same per-origin policy as reads.
      if (schema) {
        lane.schema ??= item;
        if (lane === open) break;
        continue;
      }
      // Only reorder eligible work within its origin lane. Keep the preview
      // eligibility rules and the every-fourth reservation independent of view.
      // Don't promote an early exact lookup that bulk discovery could avoid.
      if (concurrent && !reserve && !lane.visible && (item.local || !bulkPending) && priority?.(item.owner)) lane.visible = item;
      const prioritized = preferred(item);
      if (reserve && !prioritized) lane.oldestNormal ??= item;
      if (prioritized && (!lane.preferred || (concurrent && (item.distance < lane.preferred.distance ||
        (item.distance === lane.preferred.distance && item.owner.key < lane.preferred.owner.key))))) {
        lane.preferred = item;
      }
      if (!schemas.size && (reserve ? open.oldestNormal : !concurrent && open.preferred)) break;
    }
    // A sole busy origin may use spare physical slots, but only after applying
    // the same priority and every-fourth oldest-normal reservation to its jobs.
    const lane = open.oldest ? open : !contested ? capped : undefined;
    if (lane?.schema) return { item: lane.schema, dispatch: undefined };
    // Keep shortest-hop preview order when the usual winner is visible too.
    if (lane?.visible && (!lane.preferred || !priority?.(lane.preferred.owner))) {
      return { item: lane.visible, dispatch: 'viewport' as const };
    }
    const item = lane?.oldestNormal ?? lane?.preferred ?? lane?.oldest;
    return item ? { item, dispatch: reserve ? 'reserved' as const : lane?.preferred ? 'priority' as const : 'oldest' as const } : undefined;
  }

  function dispatch(item: Work, lane: RemoteEnrichmentMeasurement['dispatch']) {
    const schema = schemas.get(item);
    if (schema) {
      const { bindings, partial, request } = schema;
      const finish = (value?: unknown) => {
        schemas.delete(item);
        if (!request.current()) unsuccessful(item, 'policy-blocked');
        else projectBindings(item, declaredBindings(bindings, value), partial);
      };
      if (!request.current()) { ready.delete(item); finish(); return true; }
      const release = limiter.tryStart(item.local ? undefined : request.origin);
      if (!release) return false;
      ready.delete(item);
      start('binding-schema', release, request.read, finish, () => finish(), item);
      return true;
    }
    const pending = step(item);
    if (pending === 'waiting') return false;
    if (addresses && item.evaluation && (!pending || pending === 'deferred')) {
      ready.delete(item);
      const decision = addresses.finish(item.evaluation);
      item.attempts = item.evaluation.attempts;
      if ((pending === 'deferred' && decision.state !== 'conflict') ||
        (decision.state === 'incomplete' && decision.reason === 'address-limit')) {
        // Keep this owner pending for the rolling queue, not an unsuccessful
        // observation. In particular do not downgrade all its existing wires.
        deferOwner(item);
      } else if (decision.state === 'selected') settleBindings(item, decision.bindings);
      else unsuccessful(item, addressFailure(decision, item.attempts));
      return true;
    }
    const route = addresses ? (pending && pending !== 'deferred' ? pending.route : undefined) : nextRoute(item);
    const lookup = !item.local && !route && item.referenced && !item.lookupStarted && !item.attempts.length;
    if (!item.local && !route && !lookup) {
      ready.delete(item);
      if (!item.referenced && !item.lookupStarted) withoutRoute.add(item);
      else settleWithoutRoute(item);
      return true;
    }
    const release = limiter.tryStart(route?.origin);
    if (!release) return false;
    ready.delete(item);
    dispatches += 1;
    if (concurrent && preferred(item)) priorityStarted.add(item);
    if (lookup) {
      item.lookupStarted = true;
      if (!addresses) navigation.set(item.owner.key, 'exact', null);
      publish();
      const beforeInventory = !inventoryAccepted;
      const superseded = () => {
        // Re-check the accepted bulk evidence rather than treating the
        // superseded reply as a transport failure or an exact absence.
        item.lookupSuperseded = true;
        enqueue(item);
      };
      start('lookup', release, async (signal) => {
        try { return await (addresses ?? readers!).lookup(item.owner, signal); }
        catch (error) { if (!(error instanceof SupersededAddressLookup)) throw error; }
        return undefined;
      }, result => {
        if (result) settleLookup(item, result);
        else superseded();
      }, (reason) => {
        // Even a limited bulk reply invalidates earlier candidate lookups.
        // The deadline can win before the reader signals supersession.
        if (reason === 'timeout' && addresses && beforeInventory && inventoryRowsLimited) return superseded();
        item.lookupState = reason === 'invalid-data' || reason === 'bytes' ? 'invalid' : 'failed';
        const outcome = reason === 'bytes' ? 'lookup-limited' : `lookup-${reason}` as const;
        if (concurrent && item.distance === 1) {
          item.earlyLookupFailure = outcome;
          enqueue(item);
        } else unsuccessful(item, outcome);
      }, item, lane);
    } else if (addresses && item.evaluation && pending && pending !== 'deferred') {
      const job = item.evaluation;
      const candidate = pending.route;
      const current = () => addresses.valid(item.owner, job.set);
      const resume = () => {
        if (!current()) {
          const live = addresses.current(item.owner);
          item.lookupState = 'blocked';
          item.discovery = { advertised: true, routes: [], issues: live?.issues ?? [], hostEvidence: null };
          unsuccessful(item, 'policy-blocked');
        } else { enqueue(item); publish(); }
      };
      item.lookupState = 'found';
      if (pending.kind === 'probe') {
        const complete = () => { job.probed.add(candidate.origin); resume(); };
        start('host-probe', release, signal => addresses.probe(job, candidate, signal), complete, complete, item, lane);
      } else {
        start('remote-read', release, signal => addresses.read(job, candidate, signal), bindings => {
          if (current()) {
            strikes.delete(candidate.origin);
            addresses.record(job, candidate, { kind: 'read', bindings }, item.observedAt);
            if (!job.comparison?.next()) {
              const decision = addresses.finish(job);
              item.attempts = job.attempts;
              if (decision.state === 'selected') settleBindings(item, decision.bindings);
              else if (job.set.routes.length === 1 && decision.reason === 'partial') settleBindings(item, bindings, true);
              else unsuccessful(item, addressFailure(decision, item.attempts));
              return;
            }
          }
          resume();
        }, failure => {
          if (current()) {
            const kind = failure === 'bytes' ? 'invalid-data' : failure;
            addresses.record(job, candidate, { kind }, item.observedAt);
            if (kind !== 'invalid-data' && job.set.routes.length > 1 && strikes.size < 512) {
              const old = strikes.get(candidate.origin);
              const until = old && old.key !== item.owner.key ? timing.now() + 30_000 : 0;
              strikes.set(candidate.origin, { key: item.owner.key, until });
              if (until) addresses.defer(candidate.origin, until, true);
            }
          }
          resume();
        }, item, lane);
      }
    } else {
      const revoked = () => route !== undefined && readers?.allows?.(item.owner, route) === false;
      const failed = (failure: AttemptFailure | 'bytes') => {
        const reason = failure === 'bytes' ? 'invalid-data' : failure;
        const routeRevoked = revoked();
        if (!routeRevoked) {
          item.attempts.push(reason);
          if (route) item.routeIndex += 1;
        }
        // Recheck queued/active route authority after an exact reply quarantines a path.
        if (nextRoute(item) || (routeRevoked && item.referenced && !item.lookupStarted && !item.attempts.length)) enqueue(item);
        else unsuccessful(item, item.attempts.includes('invalid-data') ? 'invalid-data' : routeRevoked ? 'policy-blocked' : reason);
      };
      start(item.local ? 'local-read' : 'remote-read', release, (signal) => item.local ? item.local(signal) : readers!.read(item.owner, route!, signal),
        (bindings) => {
          // The reader may have settled one microtask before a conflicting reply.
          if (revoked()) failed('transport');
          else settleBindings(item, bindings);
        }, failed, item, lane);
    }
    return true;
  }

  function pump() {
    if (!runnable()) return;
    if (readLocalInventory && !localInventoryStarted) {
      const release = limiter.tryStart();
      if (!release) return;
      localInventoryStarted = true;
      localDeadline = timing.now() + localSnapshotBudgetMs;
      start('local-inventory', release, readLocalInventory, finishLocal, () => finishLocal());
      if (!runnable()) return;
    }
    if (!inventoryStarted) {
      const release = limiter.tryStart();
      if (!release) return;
      inventoryStarted = true;
      start('inventory', release, (signal) => (addresses ?? readers!).inventory(signal), (result) => finishInventory(result), (reason) => finishInventory(undefined, reason));
      if (!runnable()) return;
    }
    if (!concurrent && !inventoryAccepted) return;
    const expires = timing.now() + sliceMs;
    let left = sliceItems;
    // Starting local inspections never depends on a held POST or the size of
    // its ready-to-admit advertisement payload.
    if (concurrent && (!inventoryAccepted || cursor < incoming.length) && localPending) {
      while (runnable() && limiter.active < 4 && left > 0 && timing.now() < expires) {
        const next = pick();
        if (!next || !dispatch(next.item, next.dispatch)) break;
        left -= 1;
      }
    }
    const discoveryBatchSize = () => discoveries.size + unadmittedAdvertisements.size;
    while (cursor < incoming.length && left > 0 && timing.now() < expires && discoveryBatchSize() < sliceItems) {
      acceptAdvertisement(incoming[cursor++]!);
      left -= 1;
    }
    if (cursor < incoming.length && discoveryBatchSize() < sliceItems) schedule();
    if (incoming.length && cursor === incoming.length) { incoming = []; cursor = 0; }
    // An early exact result must not get ahead of bulk claims for that key or
    // confirmation of the identities owned by the serving runtime.
    if (localOwnershipComplete && !incoming.length && (inventory.state === 'complete' || inventory.reason === 'capacity' || inventoryScopeKnown) &&
      navigation.confirmInventory()) publish();
    if (seedCursor) {
      while (left > 0 && timing.now() < expires) {
        const next = seedCursor.next();
        if (next.done) { seedCursor = undefined; break; }
        enqueue(next.value);
        left -= 1;
      }
      if (seedCursor) { schedule(); return; }
    }
    while (promotions.size && left > 0 && timing.now() < expires) {
      const [item, linked] = promotions.entries().next().value!;
      const next = linked.next();
      if (next.done) promotions.delete(item);
      else promote(next.value, item.distance + 1);
      left -= 1;
    }
    // Resume large positive binding deltas without holding up a single event-loop turn.
    // Publish the prepared owner only after all its known follow-ups have been admitted.
    while (intake.length && left > 0 && timing.now() < expires && results.size < sliceItems) {
      const entry = intake[0]!;
      if (entry.item.revision && !addresses?.valid(entry.item.owner, entry.item.revision)) {
        intake.shift();
        unsuccessful(entry.item, 'policy-blocked');
        left -= 1;
        continue;
      }
      const candidate = entry.candidates[entry.next++];
      if (candidate) {
        const existing = work.get(candidate.key);
        const target = admit(candidate, false, true);
        if (target) {
          if (concurrent) {
            (entry.item.references ??= new Set()).add(target);
            promote(target, entry.item.distance + 1);
          }
          if (!existing || withoutRoute.delete(target)) enqueue(target);
        }
      }
      if (entry.next >= entry.candidates.length) {
        intake.shift();
        record(entry.item, entry.prepared);
      }
      left -= 1;
    }
    if (intake.length || promotions.size) { if (results.size < sliceItems) schedule(); return; }
    while (left > 0 && timing.now() < expires && runnable() && limiter.active < 4 && results.size < sliceItems && discoveryBatchSize() < sliceItems) {
      const next = pick();
      if (!next || !dispatch(next.item, next.dispatch)) break;
      left -= 1;
    }
    if (inventoryAccepted && localAccepted && cursor >= incoming.length && !ready.size && !active.size && !schemas.size) {
      for (const item of withoutRoute) {
        if (!runnable() || left <= 0 || timing.now() >= expires || results.size >= sliceItems) break;
        withoutRoute.delete(item);
        settleWithoutRoute(item);
        left -= 1;
      }
    }
    if (left === 0 || timing.now() >= expires) schedule();
  }

  function schedule() {
    if (!runnable() || task) return;
    const token = { handle: timing.setTimer(() => {
      if (task !== token) return;
      task = undefined;
      pump();
      if (isComplete()) publish();
    }, 0) };
    task = token;
  }

  function isComplete() { return inventoryAccepted && localAccepted && cursor >= incoming.length && !seedCursor && counts.pending === deferred && !active.size; }

  function prioritySettled() {
    if (!localAccepted || !inventoryAccepted) return false;
    if (priorityStarted.size === previewOwners) return [...priorityStarted].every(({ terminal }) => terminal);
    if (cursor < incoming.length || promotions.size) return false;
    for (const item of work.values()) if (!item.terminal && preferred(item)) return false;
    return true;
  }

  function retire() {
    state = 'retired';
    if (task) timing.clearTimer(task.handle);
    if (frame) timing.cancelFrame(frame.handle);
    task = undefined;
    frame = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
    signal?.removeEventListener('abort', cancel);
    discoveries.clear();
    unadmittedAdvertisements.clear();
    results.clear();
    intake.length = 0;
    ready.clear();
    schemas.clear();
    evaluating.clear();
    withoutRoute.clear();
    promotions.clear();
    priorityStarted.clear();
    work.clear();
    locals.clear();
    incoming = [];
    localInventoryDelta = undefined;
    seedCursor = undefined;
    if (!active.size) resolveIdle();
  }

  function flush() {
    if (state === 'retired' || signal?.aborted) return;
    // An exact response may quarantine another owner after its read has
    // already been painted. Revoke metadata, never issue a second outcome.
    if (addresses) for (const key of addresses.takeRevokedHosts()) {
      const item = work.get(key);
      if (!item?.discovery?.advertised || item.local || addresses.selected(key) || results.has(key)) continue;
      const status = addresses.current(item.owner)?.status;
      if (status?.state === 'no-route' || status?.state === 'incomplete') continue;
      discoveries.set(key, { owner: item.owner, lookupState: status?.state === 'blocked' ? 'blocked' : 'found', hostEvidence: null,
        observedAt: item.lastHttpSightingAt ?? null });
    }
    const settled = state === 'running' && isComplete();
    if (addresses) for (const [key, result] of results) {
      const revision = work.get(key)?.revision;
      if (!revision || addresses.valid(result.owner, revision) || (result.outcome !== 'read' && result.outcome !== 'partial')) continue;
      counts[result.outcome] -= 1;
      counts.unsuccessful += 1;
      counts.unresolved += 1;
      results.set(key, { owner: result.owner, source: 'remote', lookupState: 'blocked', outcome: 'unsuccessful', reason: 'policy-blocked',
        observedAt: result.observedAt ?? Date.now(), issues: addresses.current(result.owner)?.issues ?? [], attempts: [], hostEvidence: null });
    }
    const batch: RemoteEnrichmentBatch<T> = {
      discoveries: [...discoveries.values()], results: [...results.values()], inventory: { ...inventory },
      ...(unadmittedAdvertisements.size ? { unadmittedAdvertisements: [...unadmittedAdvertisements.values()] } : {}),
      uiDestinations: navigation.view,
      ...(addresses ? { [addressSession]: addresses } : {}),
      ...localInventoryDelta,
      ...(concurrent ? { preview: { localSettled: localAccepted,
        localPrioritySettled: localAccepted && (!localPending || (priorityStarted.size === previewOwners &&
          [...priorityStarted].every((item) => !item.local || item.terminal))),
        prioritySettled: prioritySettled() } } : {}),
      counts: { ...counts }, paused: state === 'paused', ...(settled ? { finish: 'complete' } : {})
    };
    localInventoryDelta = undefined;
    discoveries.clear();
    unadmittedAdvertisements.clear();
    results.clear();
    if (settled) retire();
    try { apply(batch); }
    catch (error) { cancel(); throw error; }
    schedule();
  }

  function publish() {
    if (!runnable() || frame) return;
    const token = { handle: timing.requestFrame(() => {
      if (frame !== token || !runnable()) return;
      frame = undefined;
      flush();
    }) };
    frame = token;
  }

  function cancel() {
    navigation.clear();
    if (!options.addresses) addresses?.dispose();
    signal?.removeEventListener('abort', navigation.clear);
    if (state === 'retired') return;
    retire();
    for (const operation of active) { operation.abandon(); operation.controller.abort(); }
  }

  function freeze() {
    if (!runnable()) return;
    state = 'paused';
    unsubscribe?.();
    unsubscribe = undefined;
    if (task) timing.clearTimer(task.handle);
    if (frame) timing.cancelFrame(frame.handle);
    task = undefined;
    frame = undefined;
    if (concurrent) {
      pausedAt = timing.now();
      for (const operation of active) {
        const { item, kind, controller } = operation;
        // Inventories can complete without publishing while frozen. In
        // particular, the bulk reader is one-shot and owns route authority.
        if (!item) { operation.pauseDeadline(); continue; }
        if (!operation.abandon()) continue;
        // Retry the same read/lookup without counting a failure or switching
        // routes. The busy marker and lease survive until actual settlement.
        if (kind === 'lookup') item.lookupStarted = false;
        enqueue(item);
        controller.abort();
        if (!alive()) return;
      }
      return;
    }
    for (const operation of active) {
      const { item, kind, controller } = operation;
      // Do not undo an already accepted timeout or put an exact POST back on the wire.
      if (!operation.abandon()) continue;
      controller.abort();
      if (signal?.aborted) return;
      if (item && kind === 'lookup') {
        item.lookupState = 'failed';
        unsuccessful(item, 'lookup-interrupted');
      } else if (item) enqueue(item);
      else finishInventory(undefined, 'interrupted');
    }
    flush();
  }

  function resume() {
    if (state !== 'paused' || signal?.aborted) return;
    state = 'running';
    if (pausedAt !== undefined) {
      localDeadline += timing.now() - pausedAt;
      pausedAt = undefined;
      for (const operation of active) operation.resumeDeadline();
    }
    unsubscribe = limiter.subscribe(schedule);
    publish();
    schedule();
  }

  let localWork = 0;
  if (signal?.aborted) cancel();
  else {
    for (const local of options.localSnapshot?.owners ?? []) {
      const reader = unfinishedLocalReader(options.localSnapshot!, local);
      if (reader && admit(ownerFromName(local.name, localIdentity(local)), true, false, reader)) localWork += 1;
    }
    for (const owner of options.owners) admit(owner, true, true);
    seedCursor = work.values();
    // Normal completion retires the work loop, not the current scan's links.
    // The caller's lifetime signal still owns the view after completion.
    signal?.addEventListener('abort', navigation.clear, { once: true });
    if (addresses && !options.addresses) signal?.addEventListener('abort', () => addresses.dispose(), { once: true });
    signal?.addEventListener('abort', cancel, { once: true });
    unsubscribe = limiter.subscribe(schedule);
    publish();
    schedule();
  }
  return { cancel, freeze, resume, idle };
}

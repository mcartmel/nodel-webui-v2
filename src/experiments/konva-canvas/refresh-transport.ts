import { decodeRemoteBindings } from '../../api/codecs/nodel-codecs';
import type { NodelRemoteBindings } from '../../api/nodel-types';
import { getVerySimpleName } from '../../utils/node-name';
import { isRecord } from '../../utils/records';
import { hostMatchesRemoteNodeUrl, localNodeUrl, remoteNodeEndpoint } from '../../utils/urls';
import { getPageEnrichmentLimiter } from './enrichment-limiter';
import { declaredBindings } from './declared-bindings';
import { AddressSession, addressSession, addressFailure, type Evaluation } from './address-session';
import {
  enrichmentReadFailure, EnrichmentResponseLimit, fetchEnrichmentJson, InvalidEnrichmentJson,
  maxEnrichmentOwners, maxEnrichmentResponseBytes, schemaReadFor, usableOwnerKey, validOwner, withSchemaRead,
  type RemoteEnrichmentOwner, type RemoteInventory
} from './enrichment-transport';
import { localNodeKey, prepareRemoteOwnerInspection, type LocalGraph } from './local-graph';
import { readLocalInventory, type LocalSnapshot } from './local-snapshot';
import type {
  RemoteEnrichmentBatch, RemoteEnrichmentFailure, RemoteEnrichmentLookupState, RemoteEnrichmentResult
} from './remote-enrichment';

const requestMs = 3_000;
const backgroundSpacingMs = 2_000;
const maxRetainedUnits = maxEnrichmentResponseBytes;
const firstHostCooldownMs = 30_000;
const maxHostCooldownMs = 900_000;
const failureWindowMs = 120_000;
const maxTrackedOrigins = 512;
const pageBackground = new WeakMap<Window, { active: boolean; lastStart: number; hosts: Map<string, HostFailure> }>();
const acceptJson = { Accept: 'application/json' };

type HostFailure = { readonly key: string; readonly at: number } | { readonly cooldown: number; readonly until: number };
type FetchEvidence = 'server-unavailable' | 'ignored' | 'network';
interface Dispatch {
  readonly origin: string;
  readonly ownerKey?: string;
  readonly anonymous?: boolean;
  readonly probe?: boolean;
  readonly optional?: boolean;
  readonly firstTrial?: boolean;
  readonly current: () => boolean;
}

type Result = RemoteEnrichmentResult<LocalGraph> & DiscoveryConfirmation;
type Step = Result | 'continue' | 'deferred' | 'incomplete';
type StatusKind = 'action' | 'event';
type Endpoint = 'remote' | 'remoteActions' | 'remoteEvents';
type Source = 'local' | 'remote';
type DiscoveryConfirmation = { readonly confirmedDiscovery?: true };
type ResultFields = Pick<RemoteEnrichmentResult<LocalGraph>, 'lookupState' | 'issues' | 'hostEvidence' | 'discoveryAt'> & DiscoveryConfirmation;
interface Address {
  readonly base: string;
  readonly source: Source;
  readonly current: () => boolean;
  readonly fields: ResultFields;
}
interface RemoteContext {
  readonly blocks: Map<string, ResultFields>;
  readonly seedClaims: Set<string>;
  readonly seedHosts: Map<string, string | null>;
  opaqueQuarantine: boolean;
  blockOverflow: boolean;
  retainedUnits: number;
  seedView?: ReadonlyMap<string, string>;
}

const emptyFields = (lookupState: RemoteEnrichmentLookupState): ResultFields => ({ lookupState, issues: [] });
const cancel = () => new DOMException('Refresh request cancelled or superseded', 'AbortError');
const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

function rememberHostFailure(hosts: Map<string, HostFailure>, origin: string, key: string | undefined, now: number, previous: HostFailure | undefined) {
  if (hosts.get(origin) !== previous) return; // Superseded by recovery or a new route.
  if (previous && 'cooldown' in previous) {
    const cooldown = Math.min(maxHostCooldownMs, previous.cooldown * 2);
    hosts.set(origin, { cooldown, until: now + cooldown });
    return;
  }
  // An inventory job or an unusually large identity cannot be an owner strike.
  if (!key || key.length > 1_024 || origin.length > 512) return;
  if (previous && previous.key !== key && now - previous.at <= failureWindowMs) {
    hosts.set(origin, { cooldown: firstHostCooldownMs, until: now + firstHostCooldownMs });
    return;
  }
  if (!previous && hosts.size >= maxTrackedOrigins) {
    // Prefer eviction of a single strike. Do not remove an active cooldown
    // merely because another origin was encountered.
    let discard: string | undefined;
    for (const [other, evidence] of hosts) {
      if ('key' in evidence) { discard = other; break; }
      if (evidence.until <= now) discard ??= other;
    }
    if (discard === undefined) return;
    hosts.delete(discard);
  }
  hosts.set(origin, { key, at: now });
}

class RouteFailure extends Error {
  constructor(readonly source: Source, readonly reason: RemoteEnrichmentFailure, readonly fields: ResultFields) {
    super(`Owner route unavailable: ${reason}`);
  }
}

class RequestTimeout extends Error {
  override name = 'TimeoutError';
  constructor() { super('Topology refresh request timed out'); }
}

function active(signal: AbortSignal, epoch: AbortSignal, current?: () => boolean) {
  if (signal.aborted || epoch.aborted || current?.() === false) throw cancel();
}

/** The view only grants its canonical node base, never a caller-provided endpoint. */
function currentRemoteBase(value: string | undefined, key: string, page: URL): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    const match = /^\/nodes\/([^/]+)\/$/.exec(url.pathname);
    if (!match || url.href !== value || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || (page.protocol === 'https:' && url.protocol !== 'https:')) return;
    const path = decodeURIComponent(match[1]!);
    if (getVerySimpleName(path) === path && usableOwnerKey(path) === key &&
      url.pathname === `/nodes/${encodeURIComponent(path)}/`) return url.href;
  } catch { /* An invalid URL grants no authority. */ }
  return undefined;
}

/**
 * Request driver only: caller owns membership, coalescing, status correlation,
 * priorities, backoff and publication. No result or raw payload is retained here.
 */
export class RefreshTransport {
  readonly #page: URL;
  readonly #fetch: typeof fetch;
  readonly #fetchEvidence = new WeakMap<AbortSignal, FetchEvidence>();
  readonly #limiter;
  readonly #win: Window;
  readonly #background;
  readonly #destinations: ReadonlyMap<string, string>;
  #epoch = new AbortController();
  #locals = new Map<string, string | null>();
  #localComplete = false;
  #localOverflow = false;
  #remote: RemoteContext;
  #localRequest = 0;
  #httpRequest = 0;
  #seedAllowed = true;
  #addresses: AddressSession;
  readonly #pending = new Map<string, Evaluation>();
  readonly #schemas = new Map<string, {
    background: boolean; current: () => boolean; finish: (signal: AbortSignal) => Promise<Result>;
  }>();
  readonly #rolling = new WeakSet<Evaluation>();
  readonly #lastTrial = new Map<string, number>();
  // A sighting belongs to the exact candidate revision, not to a staged body.
  #freshExact = new WeakMap<Evaluation['set'], number>();
  readonly #sleeping = new Set<string>();
  readonly #running = new Map<string, { controller: AbortController; promise: Promise<Step>; subscribers: number }>();
  readonly #revisions = new WeakMap<Result, () => boolean>();

  constructor(win: Window) {
    this.#win = win;
    this.#page = new URL(win.location.origin);
    const fetcher = win.fetch.bind(win);
    this.#fetch = async (input, init) => {
      const signal = init?.signal;
      try {
        const response = await fetcher(input, init);
        if (signal && !response.ok) {
          const unavailable = !response.redirected && [500, 502, 503, 504].includes(response.status);
          this.#fetchEvidence.set(signal, unavailable ? 'server-unavailable' : 'ignored');
        } else if (signal && (response.redirected || response.type === 'opaque' || response.type === 'opaqueredirect')) {
          this.#fetchEvidence.set(signal, 'ignored');
        }
        return response;
      } catch (error) {
        if (signal && !signal.aborted && !isAbort(error)) this.#fetchEvidence.set(signal, 'network');
        throw error;
      }
    };
    this.#limiter = getPageEnrichmentLimiter(win);
    this.#background = pageBackground.get(win) ?? { active: false, lastStart: -Infinity, hosts: new Map<string, HostFailure>() };
    pageBackground.set(win, this.#background);
    this.#remote = this.#newRemoteContext();
    this.#addresses = new AddressSession(this.#page.origin, this.#fetch, () => win.performance.now());
    const get = (key: string) => this.#destination(key);
    const entries = () => this.#destinationEntries();
    this.#destinations = Object.freeze({
      get, entries, [Symbol.iterator]: entries,
      has: (key: string) => get(key) !== undefined,
      get size() { let count = 0; for (const _ of entries()) count += 1; return count; },
      *keys(): Generator<string, undefined> { for (const [key] of entries()) yield key; return undefined; },
      *values(): Generator<string, undefined> { for (const [, base] of entries()) yield base; return undefined; },
      forEach: (callback: (value: string, key: string, map: ReadonlyMap<string, string>) => void, thisArg?: unknown) => {
        for (const [key, base] of entries()) callback.call(thisArg, base, key, this.#destinations);
      }
    });
  }

  #newRemoteContext(): RemoteContext {
    return { blocks: new Map(), seedClaims: new Set(), seedHosts: new Map(), retainedUnits: 0, opaqueQuarantine: false, blockOverflow: false };
  }

  get addresses() { return this.#addresses; }
  isCurrent(result: Result) { return this.#addresses.accepts(result) && (this.#revisions.get(result)?.() ?? true); }

  /** Feed trusted startup batches only. Keep the revocable view, not copies of its URLs. */
  seed(batch: RemoteEnrichmentBatch<LocalGraph>): void {
    if (batch.localSnapshot) this.#acceptLocal(batch.localSnapshot);
    if (!this.#seedAllowed) return;
    const session = batch[addressSession];
    if (session) {
      if (session.origin !== this.#page.origin) return;
      if (this.#addresses !== session) {
        this.#addresses.dispose();
        this.#addresses = session;
        this.#remote = this.#newRemoteContext();
      }
      if (batch.finish && batch.inventory.local === 'unknown') this.#localComplete = false;
      return;
    }
    const context = this.#remote;
    // The scan's view deliberately omits revoked claims, and does not expose
    // its reader's raw quarantine. A discarded row may have named a different
    // owner while claiming this owner's address.
    context.opaqueQuarantine ||= batch.inventory.discardedRows > 0 || batch.inventory.reason === 'malformed-rows';
    if (batch.uiDestinations) {
      if (context.seedView && context.seedView !== batch.uiDestinations) context.seedHosts.clear();
      context.seedView = batch.uiDestinations;
    }
    for (const { owner, lookupState, hostEvidence } of batch.discoveries) {
      if (!validOwner(owner)) continue;
      if (lookupState === 'blocked') this.#block(context, owner.key);
      else if (lookupState === 'found') this.#rememberClaim(context, owner.key);
      remember(owner.key, hostEvidence);
    }
    for (const result of batch.results) {
      if (result.outcome === 'cutoff' || result.source !== 'remote' || !validOwner(result.owner)) continue;
      const { owner: { key }, lookupState, hostEvidence, issues } = result;
      if (lookupState === 'blocked' || issues.includes('identity-conflict') || issues.includes('unsafe-route') ||
        (result.outcome === 'unsuccessful' && result.reason === 'policy-blocked')) this.#block(context, key, issues);
      else if (lookupState === 'found') this.#rememberClaim(context, key);
      if (result.outcome === 'unsuccessful' && (result.reason === 'lookup-invalid-data' || result.reason === 'lookup-limited')) {
        context.opaqueQuarantine = true;
      }
      remember(key, hostEvidence);
    }
    // Include any final positive claim not emitted in a discovery delta; keep
    // only the key, so later view revocation cannot be mistaken for no claim.
    if (batch.finish) for (const key of context.seedView?.keys() ?? []) this.#rememberClaim(context, key);

    function remember(key: string, host: string | null | undefined) {
      if (host === undefined || context.seedHosts.get(key) === host) return;
      const units = key.length + (host?.length ?? 0);
      // Prevent a newer explicit claim that will not fit from leaving an older one in force.
      const existed = context.seedHosts.delete(key);
      if ((existed || context.seedHosts.size < maxEnrichmentOwners) && context.retainedUnits + units <= maxRetainedUnits) {
        context.seedHosts.set(key, host);
        context.retainedUnits += units;
      }
    }
  }

  /** Revocable remote navigation evidence, safe to retain across inventory polls. */
  destinations(): ReadonlyMap<string, string> { return this.#destinations; }

  /** Session-only comparison key for the current validated route and credential scope. */
  routeIdentity(key: string): string | undefined {
    const local = this.#locals.get(key);
    if (local) return JSON.stringify(['local', localNodeUrl(local, this.#page)]);
    const remote = this.#destination(key);
    return remote ? JSON.stringify(['remote', remote]) : undefined;
  }

  #rememberClaim(context: RemoteContext, key: string) {
    if (context.seedClaims.has(key) || context.blocks.has(key) || context.blockOverflow) return;
    if (context.seedClaims.size + context.blocks.size >= maxEnrichmentOwners || context.retainedUnits + key.length > maxRetainedUnits) {
      context.blockOverflow = true;
      return;
    }
    context.seedClaims.add(key);
    context.retainedUnits += key.length;
  }

  #block(context: RemoteContext, key: string, issues: ResultFields['issues'] = []) {
    if (context.blocks.has(key) || context.blockOverflow) return;
    if (!context.seedClaims.delete(key)) {
      if (context.seedClaims.size + context.blocks.size >= maxEnrichmentOwners || context.retainedUnits + key.length > maxRetainedUnits) {
        context.blockOverflow = true;
        return;
      }
      context.retainedUnits += key.length;
    }
    context.blocks.set(key, { lookupState: 'blocked', issues, hostEvidence: null });
  }

  #allowedRemote(context: RemoteContext, key: string) {
    return this.#remote === context && this.#localComplete && !this.#locals.has(key) && !this.#localOverflow &&
      !context.blockOverflow && !context.blocks.has(key);
  }

  #seedBase(context: RemoteContext, key: string) {
    return currentRemoteBase(context.seedView?.get(key), key, this.#page);
  }

  #destination(key: string) {
    const context = this.#remote;
    if (!this.#allowedRemote(context, key)) return;
    if (this.#seedClaimRevoked(context, key)) return;
    return this.#seedBase(context, key) ?? this.#addresses.destinations.get(key);
  }

  #seedClaimRevoked(context: RemoteContext, key: string) {
    return context.seedClaims.has(key) && !currentRemoteBase(context.seedView?.get(key), key, this.#page);
  }

  #carryQuarantine(next: RemoteContext) {
    const previous = this.#remote;
    next.opaqueQuarantine ||= previous.opaqueQuarantine;
    next.blockOverflow ||= previous.blockOverflow;
    for (const [key, block] of previous.blocks) this.#block(next, key, block.issues);
    for (const key of previous.seedClaims) if (this.#seedClaimRevoked(previous, key)) this.#block(next, key);
  }

  *#destinationEntries(): Generator<[string, string], undefined> {
    const context = this.#remote;
    for (const key of this.#addresses.destinations.keys()) {
      if (this.#remote !== context) return undefined;
      const base = this.#destination(key);
      if (base) yield [key, base];
    }
    for (const key of context.seedView?.keys() ?? []) {
      if (this.#remote !== context) return undefined;
      if (this.#addresses.destinations.has(key)) continue;
      const base = this.#destination(key);
      if (base) yield [key, base];
    }
    return undefined;
  }

  #revokeSeed(context: RemoteContext) {
    this.#seedAllowed = false;
    delete context.seedView;
    context.seedHosts.clear();
  }

  /** Stop rolling work, but keep grants until the full scan actually changes the claims. */
  beginScan(): AddressSession {
    this.#epoch.abort();
    this.#epoch = new AbortController();
    this.#running.clear();
    this.#pending.clear();
    this.#schemas.clear();
    this.#freshExact = new WeakMap();
    this.#sleeping.clear();
    this.#localRequest = this.#httpRequest = 0;
    this.#seedAllowed = true;
    this.#remote = this.#newRemoteContext();
    return this.#addresses;
  }

  clear(): void {
    this.beginScan().reset();
    this.#locals = new Map();
    this.#localComplete = false;
    this.#localOverflow = false;
    this.#background.hosts.clear();
    this.#lastTrial.clear();
  }

  #acceptLocal(snapshot: LocalSnapshot) {
    const next = new Map<string, string | null>();
    let overflow = snapshot.owners.length > maxEnrichmentOwners;
    let retainedUnits = 0;
    for (const row of snapshot.owners.slice(0, maxEnrichmentOwners)) {
      const key = localNodeKey(row.name);
      const name = row.key != null && key === `simple:${row.key}` && usableOwnerKey(row.name) === key &&
        row.localPathName === row.name ? row.name : null;
      next.set(key, !next.has(key) || next.get(key) === name ? name : null);
      retainedUnits += key.length + (name?.length ?? 0);
    }
    if (snapshot.inventory?.state !== 'complete') {
      // Omission in a limited list cannot move a formerly local name to a peer.
      overflow ||= this.#localOverflow;
      for (const key of this.#locals.keys()) {
        if (next.has(key)) continue;
        if (next.size >= maxEnrichmentOwners || retainedUnits + key.length > maxRetainedUnits) { overflow = true; break; }
        next.set(key, null);
        retainedUnits += key.length;
      }
    }
    this.#locals = next;
    for (const key of next.keys()) { this.#pending.delete(key); this.#sleeping.delete(key); }
    this.#localOverflow = overflow;
    this.#localComplete = !overflow && snapshot.inventory?.state === 'complete';
  }

  inventory(kind: 'local', signal: AbortSignal, background: boolean): Promise<LocalSnapshot>;
  inventory(kind: 'http', signal: AbortSignal, background: boolean): Promise<RemoteInventory>;
  inventory(kind: 'local' | 'http', signal: AbortSignal, background: boolean): Promise<LocalSnapshot | RemoteInventory>;
  async inventory(kind: 'local' | 'http', signal: AbortSignal, background: boolean): Promise<LocalSnapshot | RemoteInventory> {
    const epoch = this.#epoch.signal;
    active(signal, epoch);
    if (kind === 'local') {
      // readLocalInventory uses the serving realm's relative /REST endpoint.
      if (window.location.origin !== this.#page.origin) throw new Error('Local inventory belongs to a different page origin');
      const revision = ++this.#localRequest;
      const current = () => revision === this.#localRequest;
      try {
        const snapshot = await this.#physical(signal, epoch, background, readLocalInventory, { origin: this.#page.origin, current });
        active(signal, epoch, current);
        this.#acceptLocal(snapshot);
        return snapshot;
      } catch (error) {
        active(signal, epoch, current);
        if (!isAbort(error)) this.#localComplete = false;
        throw error;
      }
    }
    if (kind !== 'http') throw new InvalidEnrichmentJson();
    const revision = ++this.#httpRequest;
    const current = () => revision === this.#httpRequest;
    const context = this.#newRemoteContext();
    const prior = this.#addresses.revisions();
    try {
      const inventory = await this.#physical(signal, epoch, background, (inner) => this.#addresses.inventory(inner), { origin: this.#page.origin, current });
      active(signal, epoch, current);
      if (inventory.limited) this.#carryQuarantine(context);
      for (const advertisement of inventory.advertisements) {
        const old = prior.get(advertisement.owner.key);
        if (old && !this.#addresses.valid(advertisement.owner, old)) {
          for (const route of advertisement.routes) this.#offerProbe(route.origin);
        }
      }
      for (const [key, job] of this.#pending) if (!this.#addresses.valid(job.owner, job.set)) {
        this.#pending.delete(key);
        this.#sleeping.delete(key);
      }
      this.#remote = context;
      this.#seedAllowed = false;
      return inventory;
    } catch (error) {
      // Keep neither stale navigation nor old remote capabilities after a
      // real failed inventory; cancellation, however, says nothing about them.
      active(signal, epoch, current);
      if (isAbort(error)) throw error;
      if (error instanceof RequestTimeout) this.#addresses.reset();
      this.#carryQuarantine(context);
      this.#remote = context;
      this.#seedAllowed = false;
      throw error;
    }
  }

  /** Standalone transport clients drive the same bounded state machine as the queue. */
  read(owner: RemoteEnrichmentOwner, signal: AbortSignal, background: boolean, singleStep: true): Promise<Step>;
  read(owner: RemoteEnrichmentOwner, signal: AbortSignal, background: boolean): Promise<Result>;
  async read(owner: RemoteEnrichmentOwner, signal: AbortSignal, background: boolean, singleStep = false): Promise<Step> {
    if (singleStep) return this.step(owner, signal, background);
    let result: Step;
    do { result = await this.step(owner, signal, background); } while (result === 'continue');
    if (result === 'deferred') throw new DOMException('Topology refresh deferred during host cooldown', 'AbortError');
    if (result === 'incomplete') throw new DOMException('Topology address limit exceeded', 'AbortError');
    return result;
  }

  /** At most one physical operation per dispatch, including discovery and host checks. */
  async step(owner: RemoteEnrichmentOwner, signal: AbortSignal, background: boolean): Promise<Step> {
    const epoch = this.#epoch.signal;
    active(signal, epoch);
    if (!validOwner(owner)) return { owner, outcome: 'unsuccessful', source: 'remote', reason: 'invalid-data', ...emptyFields('invalid'), attempts: [] };
    const key = owner.key;
    let flight = this.#running.get(key);
    if (!flight || flight.controller.signal.aborted) {
      const controller = new AbortController();
      const promise = this.#step(Object.freeze({ ...owner }), controller.signal, epoch, background);
      flight = { controller, promise, subscribers: 0 };
      this.#running.set(key, flight);
    }
    const joined = flight;
    joined.subscribers += 1;
    return new Promise<Step>((resolve, reject) => {
      const abort = () => {
        if (--joined.subscribers === 0) joined.controller.abort();
        reject(cancel());
      };
      const finish = () => {
        signal.removeEventListener('abort', abort);
        if (this.#running.get(key) === joined) this.#running.delete(key);
      };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      void joined.promise.then(result => {
        finish();
        if (epoch.aborted || signal.aborted) reject(cancel());
        else resolve(result);
      }, (error: unknown) => { finish(); reject(error instanceof Error || error instanceof DOMException ? error : cancel()); });
    });
  }

  async #step(owner: RemoteEnrichmentOwner, signal: AbortSignal, epoch: AbortSignal, background: boolean): Promise<Step> {
    const session = this.#addresses;
    const { key } = owner;
    const context = this.#remote;
    const pending = this.#schemas.get(key);
    if (pending) {
      this.#schemas.delete(key);
      if (pending.background === background && pending.current()) return pending.finish(signal);
    }
    if (this.#locals.has(key) || this.#seedBase(context, key) || !this.#allowedRemote(context, key) || this.#seedClaimRevoked(context, key)) {
      return this.#direct(owner, signal, background);
    }
    const allowed = () => session === this.#addresses && this.#localComplete && !this.#locals.has(key) &&
      !this.#seedBase(this.#remote, key) && !this.#remote.blocks.has(key);
    let job = this.#pending.get(key);
    if (job && (!session.valid(owner, job.set) || (!background && this.#rolling.has(job)))) {
      // A click starts a fresh comparison, not just the missing half of a
      // sleeping sweep. Subsequent targeted steps still share the new job.
      this.#pending.delete(key);
      this.#sleeping.delete(key);
      job = undefined;
    }
    const set = session.current(owner);
    if (!set) throw cancel();
    if (!job && (set.status.state === 'no-route' || set.status.state === 'pending' ||
      (set.status.state === 'incomplete' && set.status.reason === 'discovery-limited' && session.canLookupLimited()))) {
      if (context.opaqueQuarantine) return { owner, outcome: 'unsuccessful', source: 'remote', reason: 'policy-blocked', ...emptyFields('blocked'), attempts: [] };
      const current = () => allowed() && this.#remote === context;
      try {
        const lookup = await this.#physical(signal, epoch, background, inner => session.lookup(owner, inner),
          { origin: this.#page.origin, ownerKey: key, current });
        const discoveryAt = Date.now();
        active(signal, epoch, current);
        if (lookup.limited) this.#revokeSeed(context);
        job = session.begin(owner);
        if (job.set.routes.length) {
          if (lookup.advertised && !lookup.limited) this.#freshExact.set(job.set, discoveryAt);
          // Admit at the same point as bulk candidates, only when runnable.
          return 'continue';
        }
      } catch (error) {
        active(signal, epoch, current);
        if (isAbort(error)) throw error;
        const failure = enrichmentReadFailure(error);
        if (failure === 'invalid-data') this.#revokeSeed(context);
        const reason = error instanceof RequestTimeout ? 'lookup-timeout' : error instanceof EnrichmentResponseLimit ? 'lookup-limited'
          : `lookup-${failure}` as const;
        return { owner, outcome: 'unsuccessful', source: 'remote', reason, ...emptyFields(failure === 'invalid-data' ? 'invalid' : 'failed'), attempts: [] };
      }
    }
    job ??= session.begin(owner);
    const evaluation = job;
    const revision = evaluation.set;
    const current = () => allowed() && session.valid(owner, revision);
    const cooling = (origin: string) => {
      const state = this.#background.hosts.get(origin);
      const now = this.#win.performance.now();
      return background && (session.cooling(origin, now) || !!(state && 'cooldown' in state && state.until > now));
    };
    const firstTrial = background && revision.routes.length > 1 && !session.completed(revision);
    // Do not rotate and evict healthy payloads throughout exponential
    // backoff. Completed owners wait *before* starting another evaluation.
    if (background && !firstTrial && !job.comparison && revision.routes.some(route => cooling(route.origin))) return 'deferred';
    let next = session.next(job, cooling);
    if (next === 'deferred' && firstTrial) {
      // A real failed origin, not a probe hint, may be tried once for each
      // uncompleted owner revision. Charge an actual GET, never a synthetic
      // failure. No re-probe or unmetered retry during the cooldown.
      next = session.next(job, origin => cooling(origin) && !this.#retryAt(origin));
    }
    if (next === 'waiting') return 'deferred';
    if (next === 'deferred') {
      if (job.set.routes.length > 1) {
        session.finish(job);
        if (this.#pending.has(key)) this.#sleeping.add(key);
      }
      return 'deferred';
    }
    const discoveryAt = this.#freshExact.get(revision);
    const fields: ResultFields = {
      lookupState: job.set.routes.length ? 'found' : job.set.issues.length ? 'blocked' : job.set.status.state === 'incomplete' ? 'invalid' : 'no-route',
      issues: job.set.issues, ...(discoveryAt !== undefined ? { confirmedDiscovery: true, discoveryAt } : {})
    };
    let partial: NodelRemoteBindings | undefined;
    if (next) {
      // Bound staged comparison bodies even if hundreds of owners are due.
      this.#sleeping.delete(key);
      if (!this.#pending.has(key) && job.set.routes.length > 1 && this.#pending.size >= (background ? 4 : 5)) {
        // Prefer runnable owners to retaining an unbounded number of large
        // bodies over a long cooldown. Eviction never drops conflict memory.
        const sleeping = this.#sleeping.keys().next().value;
        if (!sleeping) return 'deferred';
        this.#pending.delete(sleeping);
        this.#sleeping.delete(sleeping);
      }
      if (job.set.routes.length > 1) {
        this.#pending.set(key, job);
        if (background) this.#rolling.add(job);
      }
      const { route } = next;
      const dispatch = { origin: route.origin, ownerKey: key, anonymous: true, current };
      try {
        if (next.kind === 'probe') {
          await this.#physical(signal, epoch, background, inner => session.probe(evaluation, route, inner), { ...dispatch, probe: true });
          job.probed.add(route.origin);
          return 'continue';
        }
        const bindings = await this.#physical(signal, epoch, background, inner => session.read(evaluation, route, inner),
          { ...dispatch, firstTrial });
        active(signal, epoch, current);
        session.record(job, route, { kind: 'read', bindings });
        if (job.set.routes.length === 1 && (isRecord(bindings.actions) || isRecord(bindings.events))) partial = bindings;
      } catch (error) {
        active(signal, epoch, current);
        if (isAbort(error)) throw error;
        if (next.kind === 'probe') { job.probed.add(route.origin); return 'continue'; }
        session.record(job, route, { kind: error instanceof RequestTimeout ? 'timeout' : enrichmentReadFailure(error) });
      }
      if (job.comparison?.next()) return 'continue';
    }
    active(signal, epoch, current);
    this.#freshExact.delete(revision);
    this.#pending.delete(key);
    this.#sleeping.delete(key);
    const decision = session.finish(job);
    // The candidate limit keeps route authority revoked, but no bindings read
    // happened. Do not publish a failed owner observation for it.
    if (decision.state === 'incomplete' && decision.reason === 'address-limit') return 'incomplete';
    const common = { owner, source: 'remote' as const, ...fields, attempts: job.attempts, hostEvidence: session.host(key),
      ...(job.observedAt !== undefined ? { observedAt: job.observedAt } : {}),
      ...(job.readAt !== undefined ? { readAt: job.readAt } : {}) };
    const bindings = decision.state === 'selected' ? decision.bindings : decision.reason === 'partial' ? partial : undefined;
    if (bindings) return this.#project(key, bindings, background, epoch, current, filtered => {
      const prepared = prepareRemoteOwnerInspection(owner, filtered);
      const result: Result = { ...common, ...prepared, outcome: decision.state === 'selected' ? prepared.outcome : 'partial' };
      this.#revisions.set(result, current);
      return result;
    });
    const result: Result = { ...common, outcome: 'unsuccessful', reason: addressFailure(decision, job.attempts) };
    this.#revisions.set(result, current);
    return result;
  }

  discardSchema(key: string) { this.#schemas.delete(key); }

  // One physical GET per queue turn. Never carry a configuration across a
  // save, a change of route, or a foreground request superseding a sweep.
  #project(key: string, bindings: NodelRemoteBindings, background: boolean, epoch: AbortSignal,
    valid: () => boolean, project: (bindings: NodelRemoteBindings) => Result): Step {
    const request = schemaReadFor(bindings);
    if (!request) return project(bindings);
    const current = () => valid() && request.current();
    // Limit retained bodies if many owners are interrupted between dispatches.
    if (this.#schemas.size >= 5) this.#schemas.delete(this.#schemas.keys().next().value!);
    this.#schemas.set(key, { background, current, finish: async signal => {
      let schema: unknown;
      try {
        schema = await this.#physical(signal, epoch, background, request.read,
          { origin: request.origin, ownerKey: key, anonymous: !this.#locals.has(key), optional: true, current });
      } catch {
        // An unavailable schema (including a cooldown deferral) does not
        // invalidate the config. Check actual cancellation and route loss below.
      }
      active(signal, epoch, current);
      return project(declaredBindings(bindings, schema));
    } });
    return 'continue';
  }

  /** Only real transport strikes contribute a shared backoff deadline. */
  #retryAt(origin: string) {
    const host = this.#background.hosts.get(origin);
    return Math.max(this.#addresses.outageUntil(origin), host && 'cooldown' in host ? host.until : 0);
  }

  retryAt(key: string) {
    let until = 0;
    for (const row of this.#addresses.diagnostics(key)?.alternatives ?? []) {
      const origin = new URL(row.address).origin;
      until = Math.max(until, this.#retryAt(origin));
    }
    return until;
  }

  async #direct(owner: RemoteEnrichmentOwner, signal: AbortSignal, background: boolean): Promise<Step> {
    const epoch = this.#epoch.signal;
    owner = Object.freeze({ ...owner });
    let address: Address | undefined;
    let preparation = false;
    try {
      address = this.#address(owner, signal, epoch);
      const bindings = await this.#get(address, owner.key, 'remote', signal, epoch, background);
      const observedAt = Date.now();
      const actions = isRecord(bindings.actions);
      const events = isRecord(bindings.events);
      preparation = true;
      const { source, fields, current } = address;
      return this.#project(owner.key, bindings, background, epoch, current, filtered => {
        const result = prepareRemoteOwnerInspection(owner, filtered);
        const outcome = actions && events ? result.outcome : 'partial';
        return { owner, source, observedAt, ...fields, attempts: [], ...result, outcome };
      });
    } catch (error) {
      active(signal, epoch, address?.current);
      if (isAbort(error)) throw error;
      if (error instanceof RouteFailure) {
        return { owner, outcome: 'unsuccessful', source: error.source, reason: error.reason, ...error.fields, attempts: [] };
      }
      const attempt = error instanceof RequestTimeout ? 'timeout' : enrichmentReadFailure(error);
      return { owner, outcome: 'unsuccessful', source: address?.source ?? 'remote',
        reason: preparation ? 'prepare-failed' : attempt, ...(address?.fields ?? emptyFields('invalid')), attempts: preparation ? [] : [attempt] };
    }
  }

  /** Raw bounded JSON for the status reducer; never treat a missing read as a runtime fault. */
  async status(owner: RemoteEnrichmentOwner, kind: StatusKind, signal: AbortSignal, background: boolean): Promise<unknown> {
    const epoch = this.#epoch.signal;
    if (kind !== 'action' && kind !== 'event') throw new InvalidEnrichmentJson();
    const address = this.#address(Object.freeze({ ...owner }), signal, epoch);
    return this.#get(address, owner.key, kind === 'action' ? 'remoteActions' : 'remoteEvents', signal, epoch, background);
  }

  #offerProbe(origin: string) {
    const previous = this.#background.hosts.get(origin);
    const now = this.#win.performance.now();
    // A genuinely changed route can advance one probe. Repeated identical
    // advertisements are discovery, not proof that the peer is reachable.
    if (previous && 'cooldown' in previous && previous.until > now) {
      this.#background.hosts.set(origin, { ...previous, until: now });
    }
  }

  #address(owner: RemoteEnrichmentOwner, signal: AbortSignal, epoch: AbortSignal): Address {
    active(signal, epoch);
    if (typeof owner.name !== 'string' || typeof owner.key !== 'string' || !validOwner(owner)) {
      throw new RouteFailure('remote', 'invalid-data', emptyFields('invalid'));
    }
    const local = this.#locals.get(owner.key);
    if (local !== undefined) {
      if (!local) throw new RouteFailure('local', 'policy-blocked', emptyFields('blocked'));
      return { base: localNodeUrl(local, this.#page), source: 'local', fields: emptyFields('pending'),
        current: () => this.#locals.get(owner.key) === local };
    }
    const context = this.#remote;
    const current = () => this.#allowedRemote(context, owner.key) && !this.#seedClaimRevoked(context, owner.key);
    const blocked = context.blocks.get(owner.key);
    if (blocked) throw new RouteFailure('remote', 'policy-blocked', blocked);
    if (!current()) throw new RouteFailure('remote', 'policy-blocked', emptyFields('blocked'));

    const seedView = context.seedView;
    const seed = this.#seedBase(context, owner.key);
    if (seed) {
      const exact = context.seedHosts.get(owner.key);
      const hostEvidence = exact && hostMatchesRemoteNodeUrl(exact, seed) ? exact : null;
      return { base: seed, source: 'remote', fields: { ...emptyFields('found'), hostEvidence },
        current: () => current() && context.seedView === seedView && this.#seedBase(context, owner.key) === seed };
    }
    const grant = this.#addresses.grant(owner.key);
    const base = this.#destination(owner.key);
    if (grant && base) return { base, source: 'remote', fields: emptyFields('found'),
      current: () => current() && this.#addresses.grant(owner.key) === grant };
    throw new RouteFailure('remote', 'no-route', emptyFields('no-route'));
  }

  #get(address: Address, key: string, endpoint: 'remote', signal: AbortSignal, epoch: AbortSignal, background: boolean): Promise<NodelRemoteBindings>;
  #get(address: Address, key: string, endpoint: 'remoteActions' | 'remoteEvents', signal: AbortSignal, epoch: AbortSignal, background: boolean): Promise<unknown>;
  async #get(address: Address, key: string, endpoint: Endpoint, signal: AbortSignal, epoch: AbortSignal, background: boolean): Promise<unknown> {
    const url = remoteNodeEndpoint(address.base, `REST/${endpoint}`);
    const local = address.source === 'local';
    const body = await this.#physical(signal, epoch, background, async (inner) => {
      const value = await fetchEnrichmentJson(this.#fetch, url, {
        method: 'GET', mode: local ? 'same-origin' : 'cors', credentials: local ? 'same-origin' : 'omit',
        redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', headers: acceptJson, signal: inner
      });
      if (endpoint !== 'remote') {
        if (!isRecord(value)) throw new InvalidEnrichmentJson();
        return value;
      }
      const bindings = decodeRemoteBindings(value, 'GET refresh REST/remote');
      if (!isRecord(bindings.actions) && !isRecord(bindings.events)) throw new InvalidEnrichmentJson();
      return withSchemaRead(bindings, this.#fetch, url, local, address.current);
    }, { origin: new URL(url).origin, ownerKey: key, anonymous: !local, current: address.current });
    active(signal, epoch, address.current);
    return body;
  }

  #physical<T>(signal: AbortSignal, epoch: AbortSignal, background: boolean, run: (inner: AbortSignal) => Promise<T>,
    { origin, ownerKey, anonymous, current, probe, firstTrial, optional }: Dispatch): Promise<T> {
    const win = this.#win;
    const hosts = this.#background.hosts;
    const remoteOrigin = anonymous ? origin : undefined;
    return new Promise((resolve, reject) => {
      let wake: number | undefined;
      let deadline: number | undefined;
      let unsubscribe: (() => void) | undefined;
      const controller = new AbortController();
      let done = false;

      const disposeWait = () => {
        if (wake !== undefined) win.clearTimeout(wake);
        wake = undefined;
        unsubscribe?.();
        unsubscribe = undefined;
      };
      const finish = () => {
        if (done) return false;
        done = true;
        disposeWait();
        if (deadline !== undefined) win.clearTimeout(deadline);
        signal.removeEventListener('abort', abort);
        epoch.removeEventListener('abort', abort);
        return true;
      };
      const fail = (error: unknown) => {
        if (!finish()) return;
        controller.abort();
        reject(error instanceof Error || error instanceof DOMException ? error : new Error('Topology refresh transport failed'));
      };
      const abort = () => fail(cancel());
      const admit = () => {
        if (done) return;
        try { active(signal, epoch, current); } catch (error) { fail(error); return; }
        const now = win.performance.now();
        if (probe && !this.#addresses.needsProbe(origin)) {
          // A different owner started or completed a probe while this one
          // waited for capacity. Yield without consuming a token or lane.
          fail(cancel());
          return;
        }
        const previous = hosts.get(origin);
        if (background && !firstTrial && previous && 'cooldown' in previous && previous.until > now) {
          fail(new DOMException('Topology refresh deferred during host cooldown', 'AbortError'));
          return;
        }
        if (background && this.#background.active) return;
        // Even a permanently failed alternate gets at most one first-trial
        // GET per two rolling slots, and none after the finite first sweep.
        const retrying = firstTrial && ((previous && 'cooldown' in previous) || this.#addresses.outageUntil(origin) > now);
        const trialDue = retrying ? (this.#lastTrial.get(origin) ?? -Infinity) + 2 * backgroundSpacingMs : -Infinity;
        const delay = background ? Math.max(trialDue, this.#background.lastStart + backgroundSpacingMs) - now : 0;
        if (delay > 0) {
          if (wake === undefined) wake = win.setTimeout(() => { wake = undefined; admit(); }, Math.ceil(delay));
          return;
        }
        if (remoteOrigin && this.#limiter.remoteActive(remoteOrigin) >= 2) return;
        const release = this.#limiter.tryStart(remoteOrigin);
        if (!release) return;
        disposeWait();
        if (background) {
          if (retrying) {
            if (this.#lastTrial.size >= maxTrackedOrigins) this.#lastTrial.delete(this.#lastTrial.keys().next().value!);
            this.#lastTrial.set(origin, now);
          }
          this.#background.active = true;
          this.#background.lastStart = now;
        }
        const expires = now + requestMs;
        const unavailable = (error: unknown) => {
          if (done) return;
          if (signal.aborted || epoch.aborted || !current() || isAbort(error)) { abort(); return; }
          const evidence = this.#fetchEvidence.get(controller.signal);
          if (!probe && !optional && background && evidence !== 'ignored' && enrichmentReadFailure(error) === 'transport' &&
            (evidence === 'network' || evidence === 'server-unavailable' || error instanceof RequestTimeout || error instanceof TypeError)) {
            rememberHostFailure(hosts, origin, ownerKey, win.performance.now(), previous);
          } else if (!probe && !optional && background && previous && 'cooldown' in previous && hosts.get(origin) === previous) {
            // An unsupported/invalid probe neither strengthens nor clears the
            // suspicion. Keep one trial per window instead of fanning out.
            hosts.set(origin, { ...previous, until: win.performance.now() + previous.cooldown });
          }
          fail(error);
        };
        const timeout = () => unavailable(new RequestTimeout());
        deadline = win.setTimeout(timeout, requestMs);
        const execute = async () => {
          try {
            const value = await run(controller.signal);
            active(signal, epoch, current);
            if (win.performance.now() >= expires) timeout();
            else if (finish()) {
              if (!probe && !optional) hosts.delete(origin);
              resolve(value);
            }
          } catch (error) {
            if (isAbort(error)) unavailable(error);
            else if (win.performance.now() >= expires) timeout();
            else unavailable(error);
          } finally {
            // Even a fetch/body implementation that ignores abort owns its
            // physical slot and the background lane until it actually settles.
            // Release the lane first: the page limiter notifies waiters synchronously.
            if (background) this.#background.active = false;
            release();
          }
        };
        void execute();
      };
      signal.addEventListener('abort', abort, { once: true });
      epoch.addEventListener('abort', abort, { once: true });
      unsubscribe = this.#limiter.subscribe(admit);
      admit();
    });
  }
}

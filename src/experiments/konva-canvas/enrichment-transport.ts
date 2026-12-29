import { decodeRemoteBindings, MAX_API_COLLECTION_ITEMS, NodelApiDecodeError } from '../../api/codecs/nodel-codecs';
import { probeHostReachable, type ReachabilityRequestExecutor } from '../../api/host-reachability';
import type { NodelRemoteBindings } from '../../api/nodel-types';
import { getVerySimpleName, isUsableNodeName } from '../../utils/node-name';
import { isRecord } from '../../utils/records';
import { hostMatchesRemoteNodeUrl, remoteNodeEndpoint, safeJavaAbsoluteHttpUrl, safeRemoteNodeUrl } from '../../utils/urls';
import type { AddressDecision } from './binding-address-comparison';
import { hasConfiguredAliases } from './declared-bindings';
import { javaSimpleNameKey } from './local-simple-name';
import type { createOriginHints } from './origin-hints';

export interface RemoteEnrichmentOwner {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export type PolicyIssue = 'unsafe-route' | 'identity-conflict' | 'mixed-content';
export interface RemoteRoute {
  readonly url: string;
  readonly origin: string;
}

/** Null explicitly revokes a previously unambiguous advertised host. */
export type RemoteHostEvidence = string | null;

/** A validated base URL whose route key can still be quarantined by a later reply. */
export type RemoteUiDestination = () => string | undefined;

export interface RemoteLookup {
  /** Valid route in this exact reply, independent of combined inventory authority. */
  readonly exactRoute?: true;
  /** Clean empty exact reply that could not withdraw a previously known route. */
  readonly exactOmission?: true;
  /** Only the per-owner route cap was hit, not a malformed or incomplete inventory. */
  readonly addressLimited?: true;
  readonly routes: readonly RemoteRoute[];
  readonly hostEvidence?: RemoteHostEvidence;
  readonly issues: readonly PolicyIssue[];
  readonly advertised: boolean;
  readonly advertisedName?: string;
  /** The response cannot establish a negative result. */
  readonly limited?: boolean;
  /** Undefined: no claim. Null: an incomplete, blocked or ambiguous claim. */
  readonly uiDestination?: RemoteUiDestination | null;
}

export interface RemoteAdvertisement extends RemoteLookup {
  readonly owner: RemoteEnrichmentOwner;
}

export interface RemoteInventory {
  readonly advertisements: readonly RemoteAdvertisement[];
  readonly rows: number;
  readonly discardedRows: number;
  readonly limited?: 'rows' | 'malformed-rows' | 'capacity';
  /** Attributable discarded rows leave positive, revocable routes usable. */
  readonly scoped?: true;
}

/** Reader promises represent physical settlement, even after an abort. */
export interface RemoteEnrichmentReaders {
  /** Allows the scheduler to use the same injected executor with revisioned readers. */
  readonly candidateSource?: { readonly origin: string; readonly fetcher: typeof fetch };
  inventory(signal: AbortSignal): Promise<RemoteInventory>;
  lookup(owner: RemoteEnrichmentOwner, signal: AbortSignal): Promise<RemoteLookup>;
  read(owner: RemoteEnrichmentOwner, route: RemoteRoute, signal: AbortSignal): Promise<NodelRemoteBindings>;
  /** Optional on fake readers. The real transport can revoke an owner/route before dispatch. */
  allows?(owner: RemoteEnrichmentOwner, route: RemoteRoute): boolean;
}

export const maxEnrichmentOwners = MAX_API_COLLECTION_ITEMS;
export const maxEnrichmentResponseBytes = 4 * 1024 * 1024;
export const routeLimit = 8;
export class InvalidEnrichmentJson extends Error {}
export class EnrichmentResponseLimit extends Error {}

// Keep the optional schema GET tied to the exact config response. Compare raw
// configurations first: a projection must never grant a route or mask a conflict.
export interface SchemaRead {
  readonly origin: string;
  readonly current: () => boolean;
  readonly read: (signal: AbortSignal) => Promise<unknown>;
}
const schemaReads = new WeakMap<NodelRemoteBindings, SchemaRead>();

export function withSchemaRead(bindings: NodelRemoteBindings, fetcher: typeof fetch, url: string,
  local: boolean, current: () => boolean): NodelRemoteBindings {
  if (hasConfiguredAliases(bindings)) schemaReads.set(bindings, {
    origin: new URL(url).origin, current,
    read: signal => fetchEnrichmentJson(fetcher, `${url}/schema`, {
      method: 'GET', mode: local ? 'same-origin' : 'cors', credentials: local ? 'same-origin' : 'omit',
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' }, signal
    }, verifySchemaKeys)
  });
  return bindings;
}

export function schemaReadFor(bindings: NodelRemoteBindings) { return schemaReads.get(bindings); }

export function enrichmentReadFailure(error: unknown): 'invalid-data' | 'transport' {
  return error instanceof NodelApiDecodeError || error instanceof InvalidEnrichmentJson || error instanceof EnrichmentResponseLimit
    ? 'invalid-data' : 'transport';
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function usableOwnerKey(name: string) {
  const key = isUsableNodeName(name) ? javaSimpleNameKey(name) : '';
  return key ? `simple:${key}` : '';
}

export function ownerFromName(name: string, key = usableOwnerKey(name)): RemoteEnrichmentOwner {
  return Object.freeze({ id: JSON.stringify(['node', key]), key, name });
}

export function validOwner(owner: RemoteEnrichmentOwner) {
  return Boolean(owner.key && owner.key === usableOwnerKey(owner.name) && owner.id === JSON.stringify(['node', owner.key]));
}

// No connectivity probes, and keep the physical slot through body consumption/cancellation.
export async function fetchEnrichmentJson(fetcher: typeof fetch, url: string, init: RequestInit,
  verifyText?: (text: string) => void): Promise<unknown> {
  init.signal?.throwIfAborted();
  const response = await fetcher(url, init);
  const body = response.body;
  if (!response.ok || response.redirected || response.type === 'opaque' || response.type === 'opaqueredirect' || init.signal?.aborted) {
    await body?.cancel();
    throw new Error('The response is not readable');
  }
  if (Number(response.headers.get('Content-Length')) > maxEnrichmentResponseBytes) {
    await body?.cancel();
    throw new EnrichmentResponseLimit();
  }
  if (!body) throw new InvalidEnrichmentJson();
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  const chunks: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (init.signal?.aborted) {
        await reader.cancel();
        init.signal.throwIfAborted();
      }
      if (done) break;
      size += value.byteLength;
      if (size > maxEnrichmentResponseBytes) {
        await reader.cancel();
        throw new EnrichmentResponseLimit();
      }
      try { chunks.push(decoder.decode(value, { stream: true })); }
      catch {
        await reader.cancel();
        throw new InvalidEnrichmentJson();
      }
    }
  } finally {
    reader.releaseLock();
  }
  try {
    chunks.push(decoder.decode());
    const text = chunks.join('');
    const value = JSON.parse(text) as unknown;
    verifyText?.(text);
    return value;
  }
  catch { throw new InvalidEnrichmentJson(); }
}

/** Check the wire spelling before WHATWG parsing can erase traversal or empty userinfo. */
function advertisedPath(address: string): string | undefined {
  // eslint-disable-next-line no-control-regex -- URL parsing can otherwise strip raw control bytes.
  if (/[\\?#\u0000-\u0020\u007f]/.test(address)) return;
  const path = /^https?:\/\/([^/]+)\/nodes\/([^/]+)\/?$/i.exec(address);
  if (!path || path[1]!.includes('@')) return;
  try {
    const segment = decodeURIComponent(path[2]!);
    // eslint-disable-next-line no-control-regex -- This also disallows encoded control bytes.
    if (segment !== '.' && segment !== '..' && !/[%/\\?#\u0000-\u0020\u007f-\u009f]/.test(segment)) return segment;
  } catch {
    // Invalid percent escape, or an invalid UTF-8 sequence.
  }
  return undefined;
}

interface Candidate extends RemoteRoute {
  readonly key: string; readonly priority: number; readonly host: string; readonly base: string;
  /** Epoch of the scoped bulk reply that actually advertised this route. */
  readonly bulkEpoch?: number | undefined;
  /** Undefined: implicit only. Null: several equivalent explicit spellings. */
  readonly displayHost?: string | null | undefined;
}

const candidateHost = (candidate: Candidate) => candidate.displayHost ?? candidate.host;

function foldCandidate(a: Candidate, b: Candidate): Candidate {
  const first = a.url <= b.url ? a : b;
  if (a.base !== b.base) return first;
  // Both explicit spellings were independently validated against this origin.
  // Use exact spelling when unambiguous, otherwise the canonical host.
  const displayHost = a.displayHost === undefined ? b.displayHost : b.displayHost === undefined ? a.displayHost :
    a.displayHost === b.displayHost ? a.displayHost : null;
  const bulkEpoch = b.bulkEpoch ?? a.bulkEpoch;
  return first.displayHost === displayHost && first.bulkEpoch === bulkEpoch ? first : { ...first, displayHost, bulkEpoch };
}

interface Claims {
  name: string;
  choices: Map<string, Candidate>;
  issues: Set<PolicyIssue>;
  pathName?: string;
  spellingConflict?: boolean;
  uiBase?: { key: string; href: string } | null;
}

/** Recover a canonical key for revocation only; never grant a URL from this parse. */
function implicatedRoute(address: string): string | undefined {
  let base: URL | null;
  try { base = new URL(address); }
  catch { base = safeJavaAbsoluteHttpUrl(address); }
  if (!base) return;
  const name = advertisedPath(`${base.origin}${base.pathname}`);
  const key = name && javaSimpleNameKey(name);
  return key ? `${base.origin}/${key}` : undefined;
}

/** Partition the whole raw envelope before any route is exposed to a reader. */
function partition(value: unknown, page: URL, expectedKey?: string) {
  if (!Array.isArray(value)) throw new InvalidEnrichmentJson();
  const rows = value.length;
  const groups = new Map<string, Claims>();
  const conflicts = new Set<string>();
  let discardedRows = 0, unscopedRows = 0;
  if (rows > MAX_API_COLLECTION_ITEMS) return { rows, discardedRows: rows, unscopedRows, groups, conflicts, overLimit: true };

  for (const row of value as unknown[]) {
    if (!isRecord(row)) { discardedRows += 1; unscopedRows += 1; continue; }
    const primary = Object.hasOwn(row, 'node') ? row.node : row.name;
    const name = typeof primary === 'string' ? primary : '';
    const nameKey = usableOwnerKey(name);
    let group: Claims | undefined;
    if (nameKey && (expectedKey === undefined || nameKey === expectedKey)) {
      group = groups.get(nameKey);
      if (!group) groups.set(nameKey, group = { name, choices: new Map(), issues: new Set() });
      else if (name < group.name) group.name = name;
    }
    const aliasConflict = Object.hasOwn(row, 'node') && Object.hasOwn(row, 'name') && row.name != null &&
      (typeof row.name !== 'string' || usableOwnerKey(row.name) !== nameKey);
    const address = typeof row.address === 'string' ? row.address : '';
    const pathName = advertisedPath(address);
    const base = pathName ? safeRemoteNodeUrl(address) : null;
    const pathKey = pathName ? javaSimpleNameKey(pathName) : '';
    const key = base && pathKey ? `${base.origin}/${pathKey}` : '';
    if (!group || aliasConflict || (base && (getVerySimpleName(name) !== pathName || nameKey !== `simple:${pathKey}`))) {
      const implicated = key || implicatedRoute(address);
      if (implicated) conflicts.add(implicated);
      group?.issues.add('identity-conflict');
      if (!nameKey) unscopedRows += 1;
      discardedRows += 1;
    } else if (row.address == null || row.address === '') {
      // The logical name is still positive; there is no asserted route.
      if (row.host != null && row.host !== '') { group.issues.add('unsafe-route'); discardedRows += 1; }
    } else if (!pathName || !base || !key || !/^\/nodes\/[^/]+\/$/.test(base.pathname) ||
      (row.host != null && row.host !== '' && (typeof row.host !== 'string' || !hostMatchesRemoteNodeUrl(row.host, base.href)))) {
      const implicated = key || implicatedRoute(address);
      if (implicated) conflicts.add(implicated);
      group.issues.add('unsafe-route');
      discardedRows += 1;
    } else {
      if (group.pathName !== undefined && group.pathName !== pathName) group.spellingConflict = true;
      if (Object.hasOwn(row, 'node') && typeof row.name === 'string' && getVerySimpleName(row.name) !== pathName) {
        group.spellingConflict = true;
      }
      group.pathName = pathName;
      if (page.protocol === 'https:' && base.protocol === 'http:') {
        // A valid advertisement blocked by browser policy is not a malformed
        // row and does not taint otherwise complete route evidence.
        group.issues.add('mixed-content');
        continue;
      }
      const url = remoteNodeEndpoint(base.href, 'REST/remote');
      const old = group.choices.get(key);
      const priority = base.origin === page.origin ? 0 : base.protocol === 'https:' ? 1 : 2;
      // Network displays the validated supplied host when present. Keep that
      // exact spelling for the icon, but only after matching it to this route.
      // Normalize equivalent escape spellings of the validated segment, not
      // different spellings of the logical name. REST may prefer one route;
      // navigation must not silently choose between different destinations.
      const href = new URL(`/nodes/${encodeURIComponent(pathName)}/`, base).href;
      const choice = { key, url, origin: base.origin, host: base.host, priority, base: href,
        displayHost: typeof row.host === 'string' && row.host !== '' ? row.host : undefined };
      group.choices.set(key, old ? foldCandidate(old, choice) : choice);
      if (group.uiBase === undefined) group.uiBase = { key, href };
      else if (group.uiBase?.href !== href) group.uiBase = null;
    }
  }
  return { rows, discardedRows, unscopedRows, groups, conflicts, overLimit: false };
}

function postDiscovery(fetcher: typeof fetch, page: URL, operation: 'nodeURLs' | 'nodeURLsForNode',
  payload: { filter: '' } | { name: string }, signal: AbortSignal) {
  return fetchEnrichmentJson(fetcher, new URL(`/REST/${operation}`, page.origin).href, {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
}

function getBindings(fetcher: typeof fetch, route: RemoteRoute, signal: AbortSignal, verifyText?: (text: string) => void) {
  return fetchEnrichmentJson(fetcher, route.url, {
    method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json' }
  }, verifyText);
}

/** Only serving-host discovery POSTs and owner-authorised anonymous bindings GETs. */
export function createRemoteEnrichmentReaders(origin: string, fetcher: typeof fetch = fetch): RemoteEnrichmentReaders {
  const page = new URL(origin);
  const quarantined = new Set<string>();
  const authority = new WeakMap<RemoteRoute, { ownerKey: string; routeKey: string }>();
  let quarantineUnits = 0;
  let quarantineOverflow = false;
  let inventoryRequested = false;

  const post = (operation: 'nodeURLs' | 'nodeURLsForNode', payload: { filter: '' } | { name: string }, signal: AbortSignal) =>
    postDiscovery(fetcher, page, operation, payload, signal);

  function retainConflicts(conflicts: ReadonlySet<string>) {
    if (quarantineOverflow) return;
    for (const key of conflicts) {
      if (quarantined.has(key)) continue;
      if (quarantined.size >= MAX_API_COLLECTION_ITEMS || quarantineUnits + key.length > maxEnrichmentResponseBytes) {
        // Do not forget a conflict or allow a key that could not be retained.
        // Disable every remote capability, including ones already in flight.
        quarantineOverflow = true;
        quarantined.clear();
        return;
      }
      quarantined.add(key);
      quarantineUnits += key.length;
    }
  }

  const routeBlocked = (key: string) => quarantineOverflow || quarantined.has(key);

  function allows(owner: RemoteEnrichmentOwner, route: RemoteRoute) {
    const authorization = authority.get(route);
    return authorization?.ownerKey === owner.key && validOwner(owner) && !routeBlocked(authorization.routeKey);
  }

  function allowGroup(ownerKey: string, group: Claims, limited: boolean): RemoteLookup {
    const choices = [...group.choices.values()].filter(({ key }) => {
      if (!routeBlocked(key)) return true;
      group.issues.add('identity-conflict');
      return false;
    });
    const hosts = new Set(choices.map(candidateHost));
    const host = hosts.size === 1 ? hosts.values().next().value : undefined;
    const untrustedClaim = group.issues.has('identity-conflict') || group.issues.has('unsafe-route');
    // A blocked claim with no validated route revokes earlier host evidence;
    // a name-only advertisement with no route claim says nothing about it.
    const hostEvidence = hosts.size > 1 || (choices.length === 0 && untrustedClaim)
      ? null : host && host !== page.host ? host : undefined;
    const uiBase = group.uiBase;
    const overLimit = choices.length > routeLimit;
    const uiDestination = limited || overLimit || untrustedClaim || uiBase === null
      ? null : uiBase ? () => routeBlocked(uiBase.key) ? undefined : uiBase.href : group.issues.size ? null : undefined;
    const routes = (overLimit ? [] : choices.sort((a, b) => a.priority - b.priority || compare(a.url, b.url))).map((choice) => {
      const route = Object.freeze({ url: choice.url, origin: choice.origin });
      authority.set(route, { ownerKey, routeKey: choice.key });
      return route;
    });
    return { advertised: true, advertisedName: group.name, routes, issues: [...group.issues].sort(compare),
      ...(uiDestination !== undefined ? { uiDestination } : {}),
      ...(hostEvidence !== undefined ? { hostEvidence } : {}), ...(overLimit ? { limited: true } : {}) };
  }

  return {
    candidateSource: { origin: page.origin, fetcher },
    async inventory(signal) {
      signal.throwIfAborted();
      if (inventoryRequested) throw new Error('Inventory was already requested');
      inventoryRequested = true;
      const value = await post('nodeURLs', { filter: '' }, signal);
      signal.throwIfAborted();
      const { groups, conflicts, rows, discardedRows, unscopedRows, overLimit } = partition(value, page);
      retainConflicts(conflicts);
      const limited = overLimit ? 'rows' : discardedRows || quarantineOverflow ? 'malformed-rows' : undefined;
      const advertisements = [...groups].sort(([a], [b]) => compare(a, b)).map(([key, group]) => ({
        owner: ownerFromName(group.name, key), ...allowGroup(key, group, overLimit || unscopedRows > 0 || quarantineOverflow)
      }));
      return { advertisements, rows, discardedRows, ...(limited ? { limited } : {}) };
    },
    async lookup(owner, signal) {
      if (!validOwner(owner)) throw new InvalidEnrichmentJson();
      const value = await post('nodeURLsForNode', { name: owner.name }, signal);
      signal.throwIfAborted();
      const { groups, conflicts, overLimit, discardedRows } = partition(value, page, owner.key);
      // Retain conflicts even if the owner has not received its positive reply yet.
      retainConflicts(conflicts);
      const group = groups.get(owner.key);
      if (!overLimit && discardedRows > 0 && !group) throw new InvalidEnrichmentJson();
      const limited = overLimit || discardedRows > 0 || quarantineOverflow;
      const lookup = group ? allowGroup(owner.key, group, limited) : { advertised: false, routes: [], issues: [] };
      return { ...lookup, ...(limited ? { limited: true } : {}) };
    },
    async read(owner, route, signal) {
      if (!allows(owner, route)) throw new Error('Remote route was not authorised for this owner');
      const value = await getBindings(fetcher, route, signal);
      signal.throwIfAborted();
      if (!allows(owner, route)) throw new Error('Remote route authority was revoked');
      return withSchemaRead(decodeRemoteBindings(value, 'GET remote REST/remote'), fetcher, route.url, false, () => allows(owner, route));
    },
    allows
  };
}

export interface RemoteCandidate extends RemoteRoute {
  /** Canonical, exact-path read URL is also the session-only comparison ID. */
  readonly host: string;
}

export type CandidateStatus =
  | { readonly state: 'ready' | 'no-route' }
  | { readonly state: 'pending'; readonly reason: 'inventory-pending' | 'lookup-required' }
  | { readonly state: 'blocked'; readonly reason: PolicyIssue }
  | { readonly state: 'incomplete'; readonly reason: 'address-limit' | 'discovery-limited' | 'retained-limit' };

/** Object identity is the route revision. This is internal, not publication evidence. */
export interface RemoteCandidateSet {
  readonly ownerKey: string;
  readonly status: CandidateStatus;
  readonly routes: readonly RemoteCandidate[];
  readonly issues: readonly PolicyIssue[];
  /** A missing URL is known to be withdrawn, not just missing from a partial reply. */
  readonly authoritative: boolean;
}

interface CandidateClaims {
  readonly choices: readonly Candidate[];
  readonly issues: readonly PolicyIssue[];
  readonly pathName?: string | undefined;
  readonly overflow: boolean;
  readonly limited: boolean;
}

function compactClaims(group: Claims, limited: boolean, bulkEpoch?: number): CandidateClaims {
  const overflow = group.choices.size > routeLimit;
  const choices = overflow ? [] : [...group.choices.values()];
  return {
    choices: bulkEpoch === undefined ? choices : choices.map(choice => ({ ...choice, bulkEpoch })),
    issues: [...group.issues, ...(group.spellingConflict ? ['identity-conflict' as const] : [])],
    pathName: group.pathName, overflow, limited
  };
}

function combineClaims(a: CandidateClaims | undefined, b: CandidateClaims | undefined): CandidateClaims | undefined {
  if (!a || !b) return a ?? b;
  const issues = new Set([...a.issues, ...b.issues]);
  if (a.pathName && b.pathName && a.pathName !== b.pathName) issues.add('identity-conflict');
  const choices = new Map(a.choices.map((choice) => [choice.key, choice]));
  for (const choice of b.choices) {
    const old = choices.get(choice.key);
    if (old && old.base !== choice.base) issues.add('identity-conflict');
    choices.set(choice.key, old ? foldCandidate(old, choice) : choice);
  }
  const overflow = a.overflow || b.overflow || choices.size > routeLimit;
  return { choices: overflow ? [] : [...choices.values()], issues: [...issues], overflow,
    pathName: a.pathName ?? b.pathName, limited: a.limited || b.limited };
}

/** While a bulk claim is retained, keep only supplemental exact evidence. */
function exactSupplement(base: CandidateClaims | undefined, claim: CandidateClaims): CandidateClaims | undefined {
  if (!base) return claim;
  const choices = claim.choices.filter((item) => {
    const overlap = base.choices.find((route) => route.key === item.key);
    return !overlap || item.base !== overlap.base || foldCandidate(overlap, item).displayHost !== overlap.displayHost;
  });
  const issues = claim.issues.filter((issue) => !base.issues.includes(issue));
  const pathName = claim.pathName !== base.pathName ? claim.pathName : undefined;
  const overflow = claim.overflow && !base.overflow, limited = claim.limited && !base.limited;
  if (choices.length || issues.length || pathName || overflow || limited) return { choices, issues, pathName, overflow, limited };
  return undefined;
}

// A repeated `properties` or section key can make a non-empty schema look
// empty after JSON.parse. Do not accept ambiguous evidence for removal.
function verifySchemaKeys(text: string) {
  const keys: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      if (keys.length >= 64) throw new InvalidEnrichmentJson();
      keys.push(new Set());
    } else if (text[i] === '}') keys.pop();
    else if (text[i] === '"') {
      const start = i++;
      while (text[i] !== '"') { if (text[i++] === '\\') i++; }
      let next = i + 1;
      while (text[next] === ' ' || text[next] === '\r' || text[next] === '\n' || text[next] === '\t') next++;
      if (text[next] !== ':') continue;
      const key = JSON.parse(text.slice(start, i + 1)) as string;
      const current = keys.at(-1)!;
      if (current.size >= MAX_API_COLLECTION_ITEMS || current.has(key)) throw new InvalidEnrichmentJson();
      current.add(key);
    }
  }
}

// JSON.parse erases repeated wire keys. Check the already valid text only at the
// binding sections, their alias keys and assignment fields, not display metadata.
function verifyBindingKeys(text: string): void {
  let depth = 0, rootBinding = false;
  const sections = new Set<string>();
  let aliases: Set<string> | undefined;
  let fields: Set<string> | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '{' || char === '[') {
      depth += 1;
      if (depth === 2) aliases = char === '{' && rootBinding ? new Set() : undefined;
      if (depth === 3) fields = char === '{' && aliases ? new Set() : undefined;
    } else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 1) aliases = undefined;
      if (depth === 2) fields = undefined;
    } else if (char === '"') {
      const start = i++;
      while (text[i] !== '"') { if (text[i++] === '\\') i += 1; }
      if (depth !== 1 && !(depth === 2 && aliases) && !(depth === 3 && fields)) continue;
      let next = i + 1;
      while (text[next] === ' ' || text[next] === '\r' || text[next] === '\n' || text[next] === '\t') next += 1;
      if (text[next] !== ':') continue;
      const key = JSON.parse(text.slice(start, i + 1)) as string;
      if (depth === 1) rootBinding = key === 'actions' || key === 'events';
      const keys = depth === 1 ? rootBinding ? sections : undefined : depth === 2 ? aliases :
        key === 'node' || key === 'action' || key === 'event' ? fields : undefined;
      if (keys?.has(key) || (keys?.size ?? 0) >= MAX_API_COLLECTION_ITEMS) throw new InvalidEnrichmentJson();
      keys?.add(key);
    }
  }
}

/** Reader for comparison consumers. Use one instance per session, and retain
 * its capabilities (not copied URL strings) through startup → rolling handoff. */
export function createRemoteCandidateReaders(origin: string, fetcher: typeof fetch = fetch) {
  const page = new URL(origin);
  const bulk = new Map<string, CandidateClaims>();
  const exact = new Map<string, CandidateClaims>();
  // On partial coverage, only current positive evidence can enable a GET.
  // Retained claims still fence ambiguous owners and missing alternatives.
  const reaffirmed = new Set<string>();
  const quarantine = new Set<string>();
  const views = new Map<string, RemoteCandidateSet>();
  const pendingExact = new Map<string, object>();
  // A refresh can overlap exact lookups. Keep their *raw* claims separately:
  // subtracting overlap against the previous bulk would lose a fresh claim
  // if the replacement omits that address. Only settled, same-dispatch
  // evidence may supplement the replacement.
  const supplements = new Map<string, CandidateClaims>();
  const disputes = new Set<string>();
  let supplementUnits = 0, supplementOverflow = false;
  function clearSupplements() {
    supplements.clear(); disputes.clear();
    supplementUnits = 0;
    supplementOverflow = false;
  }
  const issued = new WeakMap<RemoteCandidateSet, { absentEpoch?: number }>();
  const readable = new WeakMap<NodelRemoteBindings, { set: RemoteCandidateSet; route: RemoteCandidate }>();
  let epoch = 0, bulkDispatch = 0, bulkPending = false, hasBulk = false, cleanBulk = false, bulkBlocked = false, disposed = false;
  let retainedUnits = 0, retainedOwners = 0, capacityExceeded = false;

  const units = (key: string, claim: CandidateClaims) => key.length + (claim.pathName?.length ?? 0) +
    claim.choices.reduce((sum, item) => sum + item.base.length + item.key.length + item.host.length + item.url.length +
      (item.displayHost?.length ?? 0), 0);

  function overflow() {
    capacityExceeded = true;
    views.clear();
  }

  function retain(map: Map<string, CandidateClaims>, key: string, claim: CandidateClaims | undefined) {
    const old = map.get(key);
    const claimedElsewhere = (map === bulk ? exact : bulk).has(key);
    const owners = retainedOwners + (claimedElsewhere ? 0 : Number(Boolean(claim)) - Number(Boolean(old)));
    const cost = (claim ? units(key, claim) : 0) - (old ? units(key, old) : 0);
    if (owners > maxEnrichmentOwners || retainedUnits + cost > maxEnrichmentResponseBytes) {
      overflow();
      return;
    }
    if (claim) map.set(key, claim);
    else map.delete(key);
    retainedOwners = owners;
    retainedUnits += cost;
  }

  function clear(map: Map<string, CandidateClaims>) {
    for (const key of map.keys()) retain(map, key, undefined);
  }

  function retainExact(key: string, claim: CandidateClaims) {
    retain(exact, key, exactSupplement(bulk.get(key), claim));
  }

  function stage(key: string, claim: CandidateClaims, conflicts: ReadonlySet<string>) {
    const old = supplements.get(key);
    const next = claim.limited ? combineClaims(old, claim)! : claim;
    supplementUnits += units(key, next) - (old ? units(key, old) : 0);
    for (const conflict of conflicts) if (!disputes.has(conflict)) {
      supplementUnits += conflict.length;
      if (disputes.size >= maxEnrichmentOwners || supplementUnits > maxEnrichmentResponseBytes) {
        supplementOverflow = true;
        return;
      }
      disputes.add(conflict);
    }
    if ((!old && supplements.size >= maxEnrichmentOwners) || supplementUnits > maxEnrichmentResponseBytes) {
      supplementOverflow = true;
      return;
    }
    supplements.set(key, next);
  }

  function quarantineClaims(keys: ReadonlySet<string>) {
    for (const key of keys) {
      if (quarantine.has(key)) continue;
      if (quarantine.size >= maxEnrichmentOwners || retainedUnits + key.length > maxEnrichmentResponseBytes) { overflow(); return; }
      retainedUnits += key.length;
      quarantine.add(key);
    }
  }

  function reaffirm(key: string, ...evidence: (CandidateClaims | undefined)[]) {
    const claims = combineClaims(bulk.get(key), exact.get(key));
    // A partial bulk reply may reaffirm just one of several retained routes.
    // Check each route against this bulk epoch or the current exact evidence.
    if (claims?.choices.length && claims.choices.every(item => item.bulkEpoch === epoch || evidence.some(claim =>
      claim && !claim.limited && claim.choices.some(choice => choice.key === item.key && choice.base === item.base)))) reaffirmed.add(key);
    else reaffirmed.delete(key);
  }

  function currentKey(key: string): RemoteCandidateSet {
    const localExact = exact.get(key);
    const claims = combineClaims(bulk.get(key), localExact);
    const issues = new Set(claims?.issues);
    if (claims?.choices.some((item) => quarantine.has(item.key))) issues.add('identity-conflict');
    const issueList = [...issues].sort(compare);
    let status: CandidateStatus;
    if (claims?.issues.includes('identity-conflict')) status = { state: 'blocked', reason: 'identity-conflict' };
    else if (issues.has('unsafe-route')) status = { state: 'blocked', reason: 'unsafe-route' };
    else if (issues.has('identity-conflict')) status = { state: 'blocked', reason: 'identity-conflict' };
    else if (capacityExceeded) status = { state: 'incomplete', reason: 'retained-limit' };
    else if (claims?.overflow) status = { state: 'incomplete', reason: 'address-limit' };
    else if (bulkPending && !hasBulk) status = { state: 'pending', reason: 'inventory-pending' };
    // Mixed content blocks an owner only if there are no eligible routes to
    // reaffirm. An HTTP warning must not turn incomplete HTTPS evidence into a block.
    else if (!claims?.choices.length && issues.has('mixed-content')) status = { state: 'blocked', reason: 'mixed-content' };
    else if (claims?.limited || bulkBlocked || (hasBulk && !cleanBulk && !reaffirmed.has(key))) {
      status = { state: 'incomplete', reason: 'discovery-limited' };
    }
    else if (claims?.choices.length) status = { state: 'ready' };
    else if (!hasBulk && !localExact) status = { state: 'pending', reason: 'lookup-required' };
    else status = { state: 'no-route' };
    // An exact answer can grant a GET, but cannot certify withdrawal of
    // another interface after a timeout, reconnect or other authority reset.
    const authoritative = (status.state === 'ready' || status.state === 'no-route') && cleanBulk;
    const choices = status.state === 'ready' ? claims!.choices.map((choice) => ({
      url: remoteNodeEndpoint(choice.base, 'REST/remote'), origin: choice.origin, host: candidateHost(choice)
    })).sort((a, b) => compare(a.url, b.url)) : [];
    const previous = views.get(key);
    if (previous && previous.authoritative === authoritative && previous.status.state === status.state &&
      ('reason' in previous.status ? previous.status.reason : undefined) === ('reason' in status ? status.reason : undefined) &&
      previous.issues.join() === issueList.join() && previous.routes.length === choices.length &&
      previous.routes.every((route, i) => route.url === choices[i]!.url && route.host === choices[i]!.host)) return previous;
    const set: RemoteCandidateSet = Object.freeze({ ownerKey: key, status: Object.freeze(status), authoritative,
      routes: Object.freeze(choices.map((choice) => Object.freeze(choice))), issues: Object.freeze(issueList) });
    // Don't accumulate views for arbitrary absent owner names. Non-route views
    // need no persisted capability; isCurrent compares their current evidence.
    if (claims && !capacityExceeded) views.set(key, set);
    else views.delete(key);
    issued.set(set, { ...(!claims || capacityExceeded ? { absentEpoch: epoch } : {}) });
    return set;
  }

  const current = (owner: RemoteEnrichmentOwner) => !disposed && validOwner(owner) ? currentKey(owner.key) : undefined;

  function isCurrent(owner: RemoteEnrichmentOwner, set: RemoteCandidateSet) {
    const token = issued.get(set);
    if (!token || set.ownerKey !== owner.key) return false;
    const live = current(owner);
    return live === set || (token.absentEpoch === epoch && live !== undefined && !views.has(owner.key) && live.status.state === set.status.state &&
      !set.routes.length && live.issues.join() === set.issues.join() && live.authoritative === set.authoritative &&
      ('reason' in live.status ? live.status.reason : undefined) === ('reason' in set.status ? set.status.reason : undefined));
  }

  function updateViews() {
    for (const key of views.keys()) currentKey(key);
  }

  function allows(owner: RemoteEnrichmentOwner, set: RemoteCandidateSet, route: RemoteCandidate) {
    return isCurrent(owner, set) && set.routes.includes(route);
  }

  function assertProbeAuthority(owner: RemoteEnrichmentOwner, set: RemoteCandidateSet, route: RemoteCandidate, signal: AbortSignal) {
    signal.throwIfAborted();
    if (set.routes.length < 2 || !allows(owner, set, route)) throw new Error('Remote probe was not authorised for this owner');
  }

  function probeOrigin(route: RemoteCandidate, signal: AbortSignal, request: ReachabilityRequestExecutor, timeoutMs: number) {
    const baseUrl = new URL(route.origin);
    return probeHostReachable(baseUrl.host, { baseUrl, pageOrigin: page.origin, signal, timeoutMs,
      request: (input, init, timeout) => request(input, { ...init, credentials: 'omit' }, timeout) });
  }

  function invalidate() {
    epoch += 1;
    bulkDispatch += 1;
    bulkPending = false;
    hasBulk = false;
    cleanBulk = false;
    bulkBlocked = false;
    capacityExceeded = false;
    retainedUnits = retainedOwners = 0;
    bulk.clear(); exact.clear(); reaffirmed.clear(); views.clear(); quarantine.clear(); pendingExact.clear();
    clearSupplements();
  }

  return {
    current, isCurrent, allows,
    canLookupLimited: () => hasBulk && !cleanBulk && !bulkBlocked && !capacityExceeded,
    /** Preserve the unambiguous, single-advertisement navigation path. This
     * is not a grant to inspect status or to select among alternatives. */
    singleDestination(owner: RemoteEnrichmentOwner, set: RemoteCandidateSet): RemoteUiDestination | undefined {
      const route = set.routes[0];
      if (!route || set.routes.length !== 1 || !allows(owner, set, route)) return;
      const base = new URL('..', route.url).href;
      return () => allows(owner, set, route) ? base : undefined;
    },
    advertisedOrigins() {
      const origins = new Set<string>();
      for (const claims of [bulk, exact]) for (const claim of claims.values()) {
        for (const choice of claim.choices) origins.add(choice.origin);
      }
      return origins;
    },
    async inventory(signal: AbortSignal) {
      if (disposed) return;
      const dispatch = ++bulkDispatch;
      clearSupplements();
      bulkPending = true;
      if (!hasBulk) updateViews();
      try {
        const value = await postDiscovery(fetcher, page, 'nodeURLs', { filter: '' }, signal);
        signal.throwIfAborted();
        if (disposed || dispatch !== bulkDispatch) return;
        const { groups, conflicts, rows, discardedRows, unscopedRows, overLimit } = partition(value, page);
        const limited: RemoteInventory['limited'] = overLimit ? 'rows' : discardedRows ? 'malformed-rows' : undefined;
        epoch += 1;
        pendingExact.clear();
        bulkPending = false;
        reaffirmed.clear();
        bulkBlocked = overLimit || unscopedRows > 0;
        if (!limited) {
          clear(bulk);
          if (hasBulk || capacityExceeded) {
            clear(exact);
            for (const key of quarantine) retainedUnits -= key.length;
            quarantine.clear();
          }
          capacityExceeded = supplementOverflow;
          for (const [key, claim] of supplements) retainExact(key, claim);
          quarantineClaims(disputes);
        }
        if (supplementOverflow) overflow();
        for (const [key, group] of groups) {
          const claim = compactClaims(group, false, limited && !bulkBlocked ? epoch : undefined);
          if (bulkBlocked) {
            // An unscoped envelope can add fences, never positive routes that
            // a later partial refresh might mistake for trusted alternatives.
            if (claim.issues.length || claim.overflow) retain(bulk, key, combineClaims(bulk.get(key), { ...claim, choices: [] }));
            continue;
          }
          const replacement = limited ? combineClaims(bulk.get(key), claim)! : claim;
          const supplemental = exact.get(key);
          if (supplemental) retain(exact, key, exactSupplement(replacement, supplemental));
          retain(bulk, key, replacement);
          if (limited) reaffirm(key, supplements.get(key), !hasBulk ? supplemental : undefined);
        }
        if (limited && !bulkBlocked) for (const [key, claim] of hasBulk ? supplements : exact) {
          if (!groups.has(key)) reaffirm(key, supplements.get(key) ?? claim);
        }
        quarantineClaims(conflicts);
        hasBulk = true;
        cleanBulk = !limited && !capacityExceeded;
        // Revoke on withdrawal even if nobody inspects the intermediate view.
        updateViews();
        return { rows, discardedRows, limited: limited ?? (capacityExceeded ? 'capacity' as const : undefined), owners: [...groups].sort(([a], [b]) => compare(a, b))
          .map(([key, group]) => ownerFromName(group.name, key)) };
      } catch (error) {
        if (disposed || dispatch !== bulkDispatch) return;
        if (!signal.aborted) {
          epoch += 1;
          pendingExact.clear();
          hasBulk = true;
          cleanBulk = false;
          bulkBlocked = true;
          reaffirmed.clear();
          updateViews();
        }
        throw error;
      } finally {
        if (dispatch === bulkDispatch) clearSupplements();
        if (dispatch === bulkDispatch && bulkPending) {
          bulkPending = false;
          if (!hasBulk) updateViews();
        }
      }
    },
    async lookup(owner: RemoteEnrichmentOwner, signal: AbortSignal) {
      if (!validOwner(owner)) throw new InvalidEnrichmentJson();
      if (disposed) return;
      const { key, name } = owner;
      if (!pendingExact.has(key) && pendingExact.size >= maxEnrichmentOwners) throw new EnrichmentResponseLimit();
      const request = {};
      const started = epoch;
      const dispatch = bulkDispatch;
      const live = () => !disposed && started === epoch && dispatch === bulkDispatch && pendingExact.get(key) === request;
      pendingExact.set(key, request);
      try {
        const value = await postDiscovery(fetcher, page, 'nodeURLsForNode', { name }, signal);
        signal.throwIfAborted();
        if (!live()) return;
        const { groups, conflicts, overLimit, discardedRows } = partition(value, page, key);
        const limited = overLimit || discardedRows > 0;
        quarantineClaims(conflicts);
        for (const conflict of conflicts) {
          const affected = `simple:${conflict.slice(conflict.lastIndexOf('/') + 1)}`;
          if (affected !== key && views.has(affected)) currentKey(affected);
        }
        const group = groups.get(key);
        // An exact reply is about just this owner. A different owner in the
        // envelope makes the exact lookup unreliable, even if its route key
        // can be retained for quarantine.
        const claim = group ? compactClaims(group, limited) : { choices: [], issues: [], overflow: false, limited };
        // Don't let an unscoped exact reply plant otherwise untrusted routes.
        const evidence = limited ? { ...claim, choices: [] } : claim;
        const noClaim = !limited && !claim.overflow && !claim.issues.length && !claim.choices.length;
        const exactOmission = noClaim && !group && (bulkPending || (hasBulk && !cleanBulk)) &&
          Boolean(bulk.get(key)?.choices.length || exact.get(key)?.choices.length);
        if (bulkPending) stage(key, evidence, conflicts);
        // An early exact answer cannot withdraw a previous claim before
        // the bulk response arrives, nor can an empty answer after incomplete
        // inventory erase a known route. Retention is not reaffirmation.
        retainExact(key, limited || bulkPending || exactOmission ? combineClaims(exact.get(key), evidence)! : evidence);
        if (!bulkBlocked && hasBulk && !cleanBulk) reaffirm(key, evidence);
        return { candidates: currentKey(key), advertised: group !== undefined, limited,
          exactRoute: !limited && !claim.overflow && claim.choices.length > 0 && claim.issues.every(issue => issue === 'mixed-content'),
          noClaim, exactOmission };
      } catch (error) {
        if (!live()) return;
        if (!signal.aborted && enrichmentReadFailure(error) === 'invalid-data') {
          if (bulkPending) stage(key, { choices: [], issues: [], overflow: false, limited: true }, new Set());
          retainExact(key, combineClaims(exact.get(key), { choices: [], issues: [], overflow: false, limited: true })!);
          currentKey(key);
        }
        throw error;
      } finally {
        if (pendingExact.get(key) === request) pendingExact.delete(key);
      }
    },
    async read(owner: RemoteEnrichmentOwner, set: RemoteCandidateSet, route: RemoteCandidate, signal: AbortSignal) {
      if (!allows(owner, set, route)) throw new Error('Remote route was not authorised for this owner');
      const value = await getBindings(fetcher, route, signal, verifyBindingKeys);
      signal.throwIfAborted();
      if (!allows(owner, set, route)) throw new Error('Remote route authority was revoked');
      const bindings = decodeRemoteBindings(value, 'GET remote REST/remote');
      readable.set(bindings, { set, route });
      return withSchemaRead(bindings, fetcher, route.url, false, () => allows(owner, set, route));
    },
    async probe(owner: RemoteEnrichmentOwner, set: RemoteCandidateSet, route: RemoteCandidate, signal: AbortSignal,
      request: ReachabilityRequestExecutor, timeoutMs: number) {
      assertProbeAuthority(owner, set, route, signal);
      const reachable = await probeOrigin(route, signal, request, timeoutMs);
      signal.throwIfAborted();
      if (!allows(owner, set, route)) throw new Error('Remote route authority was revoked');
      return reachable;
    },
    /** The physical probe belongs to the origin cache, but every subscriber
     * must independently hold current owner/route authority. Meter only the
     * executor, and cancel shared work with the cache's session/union methods. */
    probeWithHints(owner: RemoteEnrichmentOwner, set: RemoteCandidateSet, route: RemoteCandidate, signal: AbortSignal,
      hints: ReturnType<typeof createOriginHints>, request: ReachabilityRequestExecutor, timeoutMs: number) {
      assertProbeAuthority(owner, set, route, signal);
      const result = hints.startProbe(route.origin, (sharedSignal) => {
        assertProbeAuthority(owner, set, route, signal);
        return probeOrigin(route, sharedSignal, request, timeoutMs);
      });
      if (result.state !== 'in-flight' && result.state !== 'draining') return result;
      return { state: result.state, promise: result.promise.finally(() => {
        signal.throwIfAborted();
        if (!allows(owner, set, route)) throw new Error('Remote route authority was revoked');
      }) };
    },
    destination(owner: RemoteEnrichmentOwner, decision: AddressDecision, stillSelected: () => boolean): RemoteUiDestination | undefined {
      if (decision.state !== 'selected') return;
      const { candidates: set, route } = decision;
      const get = readable.get(decision.bindings);
      if (get?.set !== set || get.route !== route || !stillSelected() || !allows(owner, set, route)) return;
      const base = new URL('..', route.url).href;
      return () => stillSelected() && allows(owner, set, route) ? base : undefined;
    },
    invalidate,
    dispose() {
      disposed = true;
      invalidate();
    }
  };
}

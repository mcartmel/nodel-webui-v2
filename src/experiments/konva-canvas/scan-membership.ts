import { ownerFromName, maxEnrichmentOwners, maxEnrichmentResponseBytes, validOwner, type RemoteEnrichmentOwner, type RemoteInventory } from './enrichment-transport';
import { localGraphBindingId, localGraphExactAssignment, localGraphPortId, localNodeKey, type LocalGraph } from './local-graph';
import type { LocalSnapshot } from './local-snapshot';
import type { RemoteDiscovery, RemoteEnrichmentBatch, RemoteEnrichmentCounts, RemoteEnrichmentResult, RemoteInventoryProgress } from './remote-enrichment';
import { isUsableNodeName } from '../../utils/node-name';

type Owner = RemoteEnrichmentOwner;
type Result = RemoteEnrichmentResult<LocalGraph>;
type Local = { readonly owner: Owner; readonly path?: string };
type Bucket = keyof Omit<RemoteEnrichmentCounts, 'total' | 'pending'>;

const emptyInventory = (): RemoteInventoryProgress => ({
  coverage: 'HTTP advertisements only', state: 'pending', local: 'unknown', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0
});
const emptyCounts = () => ({ read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 });
// Partial reads can accumulate positive assignments over time. Bound the compact
// evidence independently of the per-response and distinct-owner limits.
const maxRetainedAssignments = 10 * maxEnrichmentOwners;
const maxRetainedUnits = 4 * maxEnrichmentResponseBytes;
const emptyRefs: ReadonlyMap<string, Owner> = new Map();
const issueGraph: LocalGraph = { nodes: new Map(), ports: new Map(), connections: new Map(), conflicts: [], incompleteAssignments: 0, eligibleRemoteOwners: [] };

function sameOwners<T extends Owner>(a: ReadonlyMap<string, T>, b: ReadonlyMap<string, T>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, { name }] of a) if (b.get(key)?.name !== name) return false;
  return true;
}

function readReferences(result: Extract<Result, { outcome: 'read' | 'partial' }>) {
  const { owner, prepared } = result;
  const root = prepared.nodes.get(owner.id);
  let complete = result.outcome === 'read' && !prepared.incompleteAssignments && !prepared.conflicts.length &&
    !result.issues.includes('identity-conflict');
  const references = new Map<string, Owner>();
  if (root?.origin !== 'local' || root.id !== owner.id || root.key !== owner.key || localNodeKey(root.name) !== owner.key ||
    (root.bindingsRead !== 'read' && root.bindingsRead !== 'partial') || prepared.connections.size > maxEnrichmentOwners) {
    return { complete: false, references, limited: prepared.connections.size > maxEnrichmentOwners };
  }
  complete &&= root.bindingsRead === 'read';
  const disputed = new Set(prepared.conflicts.filter(row => row.ownerId === owner.id)
    .map(row => localGraphBindingId(owner.key, row.kind, row.alias)));
  for (const [id, row] of prepared.connections) {
    const action = row.kind === 'action';
    const alias = prepared.ports.get(action ? row.fromPortId : row.toPortId);
    const endpoint = prepared.ports.get(action ? row.toPortId : row.fromPortId);
    const target = endpoint && prepared.nodes.get(endpoint.nodeId);
    const exact = localGraphExactAssignment(row);
    const targetName = exact?.targetName ?? target?.name;
    const endpointName = exact?.endpoint ?? endpoint?.name;
    if (row.ownerId !== owner.id || row.historical || (!action && row.kind !== 'event') ||
      id !== row.id || id !== localGraphBindingId(owner.key, row.kind, row.alias) || disputed.has(id) ||
      !isUsableNodeName(row.alias) || alias?.nodeId !== owner.id || alias.kind !== `remote-${row.kind}` ||
      alias.id !== localGraphPortId(owner.key, alias.kind, row.alias) || alias.id !== (action ? row.fromPortId : row.toPortId) ||
      localNodeKey(alias.name) !== localNodeKey(row.alias) || !target || !endpoint || !targetName || !endpointName ||
      endpoint.kind !== `local-${row.kind}` || !isUsableNodeName(endpointName) ||
      endpoint.id !== localGraphPortId(target.key, endpoint.kind, endpointName) || endpoint.id !== (action ? row.toPortId : row.fromPortId) ||
      localNodeKey(endpoint.name) !== localNodeKey(endpointName)) {
      complete = false;
      continue;
    }
    const candidate = { id: target.id, key: target.key, name: targetName };
    if (!validOwner(candidate) || localNodeKey(target.name) !== candidate.key || target.id !== endpoint.nodeId) {
      complete = false;
      continue;
    }
    references.set(id, ownerFromName(candidate.name, candidate.key));
  }
  complete &&= root.bindingCounts?.set === references.size;
  return { complete, references, limited: false };
}

function buckets(result: Result): readonly Bucket[] {
  if (result.outcome !== 'unsuccessful') return [result.outcome === 'cutoff' ? 'unsuccessful' : result.outcome];
  switch (result.reason) {
    case 'timeout': case 'transport': return ['unsuccessful', 'unreachable'];
    case 'invalid-data': case 'prepare-failed': return ['unsuccessful', 'invalid'];
    case 'no-route': return ['unsuccessful', 'noRoute'];
    case 'policy-blocked': return ['unsuccessful', 'unresolved'];
    default: return ['unsuccessful', 'lookupFailed'];
  }
}

/** Current scan evidence, independent of scene cards, saved history and request authority. */
export class ScanMembership {
  #inventory = emptyInventory();
  #localRoots = new Map<string, Local>();
  #localMembers = new Map<string, string>();
  #locals = new Map<string, string>();
  #advertised = new Map<string, RemoteDiscovery>();
  #members = new Map<string, Owner>();
  #memberLocals = new Set<string>();
  #refs = new Map<string, ReadonlyMap<string, Owner>>();
  #referenceUnits = new Map<string, number>();
  #retainedUnits = 0;
  #retainedAssignments = 0;
  #limitedRefs = new Set<string>();
  #memberOmissions = 0;
  #status = new Map<string, readonly Bucket[]>();
  #counts = emptyCounts();
  #issues = new Map<string, Result>();
  #issueView: readonly Result[] | undefined;
  #dirty = false;

  constructor() { }

  /** Startup publishes positive discovery and read deltas, not inventory snapshots. */
  accept(batch: RemoteEnrichmentBatch<LocalGraph>): void {
    this.#inventory = { ...batch.inventory };
    if (batch.localSnapshot) this.local(batch.localSnapshot);
    let omitted = 0;
    for (const discovery of batch.discoveries.slice(0, maxEnrichmentOwners)) {
      const { owner, lookupState, hostEvidence, addressLimited } = discovery;
      if (!validOwner(owner)) continue;
      if (!this.#advertised.has(owner.key) && this.#advertised.size >= maxEnrichmentOwners) { omitted += 1; continue; }
      if (this.#advertised.get(owner.key)?.owner.name !== owner.name) this.#dirty = true;
      this.#advertised.set(owner.key, { owner: ownerFromName(owner.name, owner.key), lookupState,
        ...(addressLimited ? { addressLimited } : {}),
        ...(hostEvidence === undefined ? {} : { hostEvidence }) });
    }
    omitted += Math.max(0, batch.discoveries.length - maxEnrichmentOwners);
    if (omitted) this.#inventory = { ...this.#inventory, state: 'limited', reason: 'capacity', omittedAdmissions: this.#inventory.omittedAdmissions + omitted };
    this.observations(batch.results);
  }

  local(snapshot: LocalSnapshot): void {
    let limited = snapshot.inventory?.state !== 'complete' || Boolean(snapshot.inventory.discardedRows) || snapshot.owners.length > maxEnrichmentOwners;
    const next = new Map<string, Local>();
    for (const { name, key: supplied, localPathName } of snapshot.owners.slice(0, maxEnrichmentOwners)) {
      const key = localNodeKey(name);
      if (key !== (supplied ? `simple:${supplied}` : `opaque:${name}`)) { limited = true; continue; }
      const previous = next.get(key);
      const owner = previous && previous.owner.name < name ? previous.owner : ownerFromName(name, key);
      const path = localPathName === name && isUsableNodeName(name) && validOwner(owner) &&
        owner.name === name && (!previous || previous.path === name) ? name : undefined;
      next.set(key, { owner, ...(path === undefined ? {} : { path }) });
    }
    if (limited) {
      // No changed route authority or negative membership evidence arises from
      // omitted rows. Remember the local claim, but do not publish its path.
      const extras = [...next.keys()].filter(key => !this.#localRoots.has(key));
      for (const [key, { owner }] of this.#localRoots) {
        if (next.has(key)) continue;
        if (next.size >= maxEnrichmentOwners) next.delete(extras.pop()!);
        next.set(key, { owner });
      }
    }
    for (const [key, { owner, path }] of this.#localRoots) {
      const incoming = next.get(key);
      if (incoming?.owner.name !== owner.name) this.#dirty = true;
      if (path !== undefined && incoming?.path !== undefined && incoming.path !== path) this.#forget(key);
    }
    this.#dirty ||= next.size !== this.#localRoots.size;
    this.#localRoots = next;
    this.#localMembers = new Map();
    this.#locals = new Map();
    for (const [key, { owner, path }] of next) {
      this.#localMembers.set(key, owner.name);
      if (path !== undefined) this.#locals.set(key, path);
    }
    this.#inventory = { ...this.#inventory, local: limited ? 'limited' : 'known' };
  }

  http(inventory: RemoteInventory): Iterable<RemoteDiscovery> {
    const { rows, discardedRows } = inventory;
    let reason: RemoteInventoryProgress['reason'] = inventory.limited ?? (discardedRows ? 'malformed-rows' : undefined);
    let omittedAdmissions = Math.max(0, inventory.advertisements.length - maxEnrichmentOwners);
    if (omittedAdmissions || rows > maxEnrichmentOwners || inventory.limited === 'rows') reason = 'rows';
    const incoming = new Map<string, RemoteDiscovery>();
    for (const { owner, routes, issues, advertised, limited, hostEvidence, addressLimited } of inventory.advertisements.slice(0, maxEnrichmentOwners)) {
      if (!advertised || !validOwner(owner)) { reason ??= 'malformed-rows'; continue; }
      const lookupState = routes.length ? 'found' : issues.length ? 'blocked' : limited || reason ? 'invalid' : 'no-route';
      incoming.set(owner.key, { owner: ownerFromName(owner.name, owner.key), lookupState,
        ...(addressLimited ? { addressLimited } : {}),
        ...(hostEvidence === undefined ? {} : { hostEvidence }) });
    }
    const current = reason ? new Map(this.#advertised) : incoming;
    // If a malformed identity was detected locally, the whole reply lacks
    // negative coverage, including any route-less rows visited before it.
    if (reason) for (const [key, discovery] of incoming) {
      if (discovery.lookupState === 'no-route') incoming.set(key, { ...discovery, lookupState: 'invalid' });
    }
    if (reason) for (const [key, discovery] of incoming) {
      if (current.has(key) || current.size < maxEnrichmentOwners) current.set(key, discovery);
      else omittedAdmissions += 1;
    }
    if (current.size !== this.#advertised.size) this.#dirty = true;
    else for (const [key, item] of current) if (item.owner.name !== this.#advertised.get(key)?.owner.name) { this.#dirty = true; break; }
    this.#advertised = current;
    this.#inventory = { coverage: 'HTTP advertisements only', local: this.#inventory.local, rows, discardedRows, advertised: incoming.size, omittedAdmissions,
      state: reason ? 'limited' : 'complete', ...(reason ? { reason } : {}) };
    return incoming.values();
  }

  failed(kind: 'local' | 'http'): void {
    this.#inventory = kind === 'local' ? { ...this.#inventory, local: 'unknown' } :
      { ...this.#inventory, state: 'failed', reason: 'transport', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0 };
  }

  observations(results: readonly Result[]): void {
    if (!results.length) return;
    this.#syncMembers();
    const remaining = new Map<string, Result>();
    for (const result of results.slice(0, maxEnrichmentOwners)) {
      const { owner } = result;
      const local = this.#localRoots.get(owner.key);
      if (validOwner(owner) && (!local || local.path === owner.name) &&
        (result.outcome === 'cutoff' || result.source === (local ? 'local' : 'remote'))) remaining.set(owner.key, result);
    }
    // A newly reachable child can already have settled in the same batch. Do
    // not retain detached observations for a hypothetical later admission.
    for (const [key, result] of remaining) {
      if (!this.#members.has(key)) continue;
      remaining.delete(key);
      this.#observe(result);
    }
    if (remaining.size) this.#syncMembers(remaining);
  }

  #observe(result: Result): void {
    const { owner, outcome } = result;
    const key = owner.key;
    const ad = this.#advertised.get(key);
    if (ad && result.outcome !== 'cutoff' && result.source === 'remote' && result.hostEvidence !== undefined) {
      this.#advertised.set(key, { ...ad, hostEvidence: result.hostEvidence });
    }
    let issue: Result | undefined;
    let latest = buckets(result);
    if (outcome === 'read' || outcome === 'partial') {
      const { references, complete, limited } = readReferences(result);
      const previous = this.#refs.get(key);
      const next = complete ? references : new Map(previous);
      let overflow = limited;
      if (!complete) for (const [id, target] of references) {
        if (!next.has(id) && next.size >= maxEnrichmentOwners) { overflow = true; continue; }
        next.set(id, target);
      }
      if (this.#retainedAssignments - (previous?.size ?? 0) + next.size > maxRetainedAssignments) overflow = true;
      if (!overflow && !sameOwners(previous ?? emptyRefs, next)) {
        let units = 0;
        for (const [id, owner] of next) units += id.length + owner.id.length + owner.key.length + owner.name.length;
        const difference = units - (this.#referenceUnits.get(key) ?? 0);
        if (this.#retainedUnits + difference > maxRetainedUnits) overflow = true;
        else {
          this.#retainedUnits += difference;
          this.#retainedAssignments += next.size - (previous?.size ?? 0);
          if (next.size) { this.#refs.set(key, next); this.#referenceUnits.set(key, units); }
          else { this.#refs.delete(key); this.#referenceUnits.delete(key); }
          this.#dirty = true;
        }
      }
      if (overflow) this.#limitedRefs.add(key);
      else if (complete) this.#limitedRefs.delete(key);
      if (outcome === 'partial' || overflow || (!complete && !result.issues.includes('identity-conflict'))) {
        latest = ['partial'];
        issue = { ...result, outcome: 'partial', prepared: issueGraph };
      }
    } else {
      issue = result;
    }
    this.#setStatus(key, latest);
    const oldIssue = this.#issues.get(key);
    if (issue && (!oldIssue || oldIssue.owner.name !== issue.owner.name || oldIssue.outcome !== issue.outcome ||
      (oldIssue.outcome === 'unsuccessful' && issue.outcome === 'unsuccessful' && oldIssue.reason !== issue.reason) ||
      oldIssue.lookupState !== issue.lookupState)) {
      const fields = { owner: ownerFromName(owner.name, key), lookupState: issue.lookupState, issues: [], attempts: [] };
      this.#issues.set(key, issue.outcome === 'cutoff' ? { ...fields, outcome: 'cutoff' } :
        issue.outcome === 'unsuccessful' ? { ...fields, outcome: issue.outcome, source: issue.source, reason: issue.reason } :
          { ...fields, outcome: 'partial', source: issue.source, prepared: issueGraph });
      this.#issueView = undefined;
    } else if (!issue && this.#issues.delete(key)) this.#issueView = undefined;
  }

  #setStatus(key: string, latest?: readonly Bucket[]): void {
    const old = this.#status.get(key);
    if (old?.length === latest?.length && (!old || old.every((bucket, index) => bucket === latest?.[index]))) return;
    for (const bucket of old ?? []) this.#counts[bucket] -= 1;
    for (const bucket of latest ?? []) this.#counts[bucket] += 1;
    if (latest) this.#status.set(key, latest);
    else this.#status.delete(key);
  }

  #forget(key: string): void {
    const refs = this.#refs.get(key);
    if (refs) {
      this.#retainedAssignments -= refs.size;
      this.#retainedUnits -= this.#referenceUnits.get(key) ?? 0;
      this.#referenceUnits.delete(key);
      this.#refs.delete(key);
      this.#dirty = true;
    }
    this.#limitedRefs.delete(key);
    this.#setStatus(key);
    if (this.#issues.delete(key)) this.#issueView = undefined;
  }

  #syncMembers(remaining?: ReadonlyMap<string, Result>): void {
    if (!this.#dirty) return;
    const prior = this.#members;
    const next = new Map<string, Owner>();
    let omissions = 0;
    const admit = (owner: Owner) => {
      if (next.has(owner.key)) return;
      if (next.size >= maxEnrichmentOwners) omissions += 1;
      else next.set(owner.key, owner);
    };
    for (const key of prior.keys()) {
      if (this.#memberLocals.has(key) !== this.#localRoots.has(key)) this.#forget(key);
    }
    for (const { owner } of this.#localRoots.values()) admit(owner);
    for (const { owner } of this.#advertised.values()) admit(owner);
    // Map iteration visits new insertions once. Starting with roots prevents
    // disconnected cycles (or stale saved cards) from keeping themselves alive.
    for (const key of next.keys()) {
      const result = remaining?.get(key);
      if (result) this.#observe(result);
      for (const owner of this.#refs.get(key)?.values() ?? []) admit(owner);
    }
    for (const key of prior.keys()) if (!next.has(key)) this.#forget(key);
    if (!sameOwners(prior, next)) this.#members = next;
    this.#memberLocals = new Set(this.#localRoots.keys());
    this.#memberOmissions = omissions;
    this.#dirty = false;
  }

  reset(): void {
    this.#inventory = emptyInventory();
    this.#localRoots = new Map();
    this.#localMembers = new Map();
    this.#locals = new Map();
    this.#advertised = new Map();
    this.#members = new Map();
    this.#memberLocals.clear();
    this.#refs.clear();
    this.#referenceUnits.clear();
    this.#retainedUnits = 0;
    this.#retainedAssignments = 0;
    this.#limitedRefs.clear();
    this.#memberOmissions = 0;
    this.#status.clear();
    this.#counts = emptyCounts();
    this.#issues.clear();
    this.#issueView = undefined;
    this.#dirty = false;
  }

  get inventory(): RemoteInventoryProgress {
    this.#syncMembers();
    const omittedAdmissions = Math.max(this.#inventory.omittedAdmissions, this.#memberOmissions + this.#limitedRefs.size);
    if (omittedAdmissions === this.#inventory.omittedAdmissions) return this.#inventory;
    return { ...this.#inventory, omittedAdmissions, ...(this.#inventory.state === 'complete' ? { state: 'limited', reason: 'capacity' } : {}) };
  }

  /** Positive local inventory identities, including ambiguous or unaddressable ones. Not route authority or proof of freshness. */
  get localMembers(): ReadonlyMap<string, string> { return this.#localMembers; }
  /** Addressable locals only; use these names for requests and save notices. */
  get locals(): ReadonlyMap<string, string> { return this.#locals; }
  /** Positive identities retained on incomplete checks, not a route or freshness guarantee. */
  get advertised(): ReadonlyMap<string, RemoteDiscovery> { return this.#advertised; }
  get members(): ReadonlyMap<string, Owner> { this.#syncMembers(); return this.#members; }
  get counts(): RemoteEnrichmentCounts {
    this.#syncMembers();
    const total = this.#members.size;
    return { total, pending: total - this.#status.size, ...this.#counts };
  }
  get issues(): readonly Result[] { this.#syncMembers(); return this.#issueView ??= [...this.#issues.values()]; }
}

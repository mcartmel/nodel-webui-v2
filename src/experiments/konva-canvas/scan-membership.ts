import { ownerFromName, maxEnrichmentOwners, maxEnrichmentResponseBytes, validOwner, type RemoteEnrichmentOwner, type RemoteInventory } from './enrichment-transport';
import { isUndeclaredAliasKey, type DeclaredAliasKeys } from './declared-bindings';
import { localGraphBindingId, localGraphDisputedTargets, localGraphExactAssignment, localGraphPortId, localNodeKey,
  preparedOwnerDeclaredAliases, type LocalBindingKind, type LocalGraph } from './local-graph';
import { javaSimpleNameKey } from './local-simple-name';
import type { LocalSnapshot } from './local-snapshot';
import type { RemoteDiscovery, RemoteEnrichmentBatch, RemoteEnrichmentCounts, RemoteEnrichmentResult, RemoteInventoryProgress } from './remote-enrichment';
import { isUsableNodeName } from '../../utils/node-name';

type Owner = RemoteEnrichmentOwner;
type HeldReference = { readonly key: string; readonly binding?: { readonly kind: LocalBindingKind; readonly aliasKey: string } };
type Reference = Owner & HeldReference & { readonly protectionOnly?: true };
type Result = RemoteEnrichmentResult<LocalGraph>;
type Local = { readonly owner: Owner; readonly path?: string; readonly sharedRead?: true };
type Bucket = keyof Omit<RemoteEnrichmentCounts, 'total' | 'pending'>;
export type ScanMembershipDisplayOutcome = 'read' | 'partial' | 'unreachable' | 'noRoute' | 'invalid' | 'unresolved' | 'lookupFailed' | 'pending';

const emptyInventory = (): RemoteInventoryProgress => ({
  coverage: 'HTTP advertisements only', state: 'pending', local: 'unknown', rows: 0, discardedRows: 0, advertised: 0, omittedAdmissions: 0
});
const emptyCounts = () => ({ read: 0, partial: 0, unsuccessful: 0, unreachable: 0, unresolved: 0, invalid: 0, lookupFailed: 0, noRoute: 0 });
// Partial reads can accumulate positive assignments over time. Bound the compact
// evidence independently of the per-response and distinct-owner limits.
const maxRetainedAssignments = 10 * maxEnrichmentOwners;
const maxRetainedUnits = 4 * maxEnrichmentResponseBytes;
const emptyRefs: ReadonlyMap<string, Reference> = new Map();
const issueGraph: LocalGraph = { nodes: new Map(), ports: new Map(), connections: new Map(), conflicts: [], incompleteAssignments: 0, eligibleRemoteOwners: [] };

function sameOwners<T extends Owner>(a: ReadonlyMap<string, T>, b: ReadonlyMap<string, T>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, { name }] of a) if (b.get(key)?.name !== name) return false;
  return true;
}

function excludes(declared: DeclaredAliasKeys | undefined, ref: HeldReference): boolean {
  return !!declared && !!ref.binding && isUndeclaredAliasKey(declared, ref.binding.kind, ref.binding.aliasKey);
}

function heldId({ binding, key }: HeldReference): string {
  return binding ? JSON.stringify([binding.kind, binding.aliasKey, key]) : key;
}

function readReferences(result: Extract<Result, { outcome: 'read' | 'partial' }>) {
  const { owner, prepared } = result;
  const root = prepared.nodes.get(owner.id);
  let complete = result.outcome === 'read' && !prepared.incompleteAssignments && !prepared.conflicts.length &&
    !result.issues.includes('identity-conflict');
  const references = new Map<string, Reference>();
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
    references.set(id, { ...ownerFromName(candidate.name, candidate.key), binding: { kind: row.kind, aliasKey: javaSimpleNameKey(row.alias) } });
  }
  complete &&= root.bindingCounts?.set === references.size;
  for (const target of localGraphDisputedTargets(prepared, owner.id)) {
    if (!validOwner(target)) continue;
    if (references.size >= maxEnrichmentOwners) return { complete: false, references, limited: true };
    // Only an undisputed binding may put a target on the discovery worklist.
    const reference = { ...ownerFromName(target.name, target.key), binding: { kind: target.kind, aliasKey: javaSimpleNameKey(target.alias) }, protectionOnly: true } as const;
    references.set(heldId(reference), reference);
  }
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
  // Keep at most one inventory's worth of additional positive identities.
  #unadmittedAdvertisements = new Set<string>();
  #unadmittedUnits = 0;
  // Unlike an incomplete read, losing an observed key makes even a negative
  // membership lookup unsafe. Only a complete replacement can clear that loss.
  #advertisementOverflow = false;
  #localOverflow = false;
  #members = new Map<string, Owner>();
  #removalMembers = new Set<string>();
  #memberLocals = new Set<string>();
  #refs = new Map<string, ReadonlyMap<string, Reference>>();
  #referenceUnits = new Map<string, number>();
  #retainedUnits = 0;
  #retainedAssignments = 0;
  #limitedRefs = new Set<string>();
  #completeReads = new Set<string>();
  // A replacement must not inherit inspection authority. Keep only canonical
  // target and alias keys, never paths, owner results or the old worklist.
  #heldLocals = new Set<string>();
  #heldRefs = new Map<string, readonly HeldReference[]>();
  #inheritExclusions = new Map<string, ReadonlySet<HeldReference>>();
  #heldOverflow = new Set<string>();
  // Only for loss without an identifiable source to reread.
  #untrackedReferences = false;
  #memberOmissions = 0;
  #status = new Map<string, readonly Bucket[]>();
  #counts = emptyCounts();
  #issues = new Map<string, Result>();
  #issueView: readonly Result[] | undefined;
  #dirty = false;

  constructor() { }

  /** Stage only committed replacement evidence against the bounded previous ledger, not entire schemas. */
  stageRemovalExclusions(previous: ScanMembership, result: Result): void {
    const { key, name } = result.owner;
    const local = this.#localRoots.get(key);
    if (!validOwner(result.owner) || !this.members.has(key) ||
      (local && (local.sharedRead || local.path !== name)) || result.outcome === 'cutoff' ||
      result.source !== (local ? 'local' : 'remote')) return;
    this.#inheritExclusions.delete(key);
    const declared = preparedOwnerDeclaredAliases(result);
    if (!declared) return;
    const excluded = new Set<HeldReference>();
    for (const ref of previous.#retainedReferences(key)) if (excludes(declared, ref)) excluded.add(ref);
    if (excluded.size) this.#inheritExclusions.set(key, excluded);
  }

  *#retainedReferences(key: string): Iterable<HeldReference> {
    yield* this.#heldRefs.get(key) ?? [];
    yield* this.#refs.get(key)?.values() ?? [];
  }

  /** Reconcile once at publication, after all discovery deltas have arrived. */
  inheritRemoval(previous: ScanMembership, withheld: ReadonlySet<string>): void {
    previous.#syncMembers();
    this.#syncMembers();
    if (this.#inventory.local !== 'known') {
      this.#localOverflow ||= previous.#localOverflow;
      let units = 0;
      for (const key of [...previous.#localRoots.keys(), ...previous.#heldLocals]) {
        if (this.#localRoots.has(key) || this.#heldLocals.has(key)) continue;
        units += key.length;
        if (this.#heldLocals.size >= maxEnrichmentOwners || units > maxEnrichmentResponseBytes) {
          this.#localOverflow = true;
          break;
        }
        this.#heldLocals.add(key);
      }
    }
    if (this.#inventory.state !== 'complete' || this.#inventory.discardedRows || this.#inventory.omittedAdmissions) {
      this.#advertisementOverflow ||= previous.#advertisementOverflow;
      for (const key of [...previous.#advertised.keys(), ...previous.#unadmittedAdvertisements]) {
        if (!this.#advertised.has(key)) this.#protectAdvertisement(key);
      }
    }
    // Follow old positives only from still possible roots. A complete read
    // cuts the old branch; a trusted schema cuts only undeclared aliases.
    const reachable = new Set(this.#removalMembers);
    for (const key of this.#heldLocals) reachable.add(key);
    for (const key of this.#unadmittedAdvertisements) reachable.add(key);
    let units = 0;
    let assignments = 0;
    for (const key of reachable) {
      if (this.#completeReads.has(key) && !withheld.has(key) && !this.#heldLocals.has(key)) continue;
      if (previous.#heldOverflow.has(key) || previous.#limitedRefs.has(key)) this.#heldOverflow.add(key);
      const excluded = !withheld.has(key) && !this.#heldLocals.has(key) ? this.#inheritExclusions.get(key) : undefined;
      const targets = new Map<string, HeldReference>();
      for (const ref of previous.#retainedReferences(key)) if (!excluded?.has(ref)) {
        const { key, binding } = ref;
        targets.set(heldId(ref), binding ? { key, binding } : { key });
      }
      if (!targets.size) continue;
      let cost = key.length;
      for (const [id, target] of targets) cost += id.length + target.key.length;
      if (targets.size > maxEnrichmentOwners || assignments + targets.size > maxRetainedAssignments || units + cost > maxRetainedUnits) {
        this.#heldOverflow.add(key);
        continue;
      }
      units += cost;
      assignments += targets.size;
      this.#heldRefs.set(key, [...targets.values()]);
      for (const target of targets.values()) reachable.add(target.key);
    }
    this.#inheritExclusions.clear();
    this.#untrackedReferences ||= previous.#untrackedReferences && (this.#inventory.local !== 'known' ||
      this.#inventory.state !== 'complete' || this.#memberOmissions > 0 || withheld.size > 0 || this.#completeReads.size !== this.#members.size);
    this.#dirty = true;
  }

  /** Startup publishes positive discovery and read deltas, not inventory snapshots. */
  accept(batch: RemoteEnrichmentBatch<LocalGraph>): void {
    this.#inventory = { ...batch.inventory };
    if (batch.localSnapshot) this.local(batch.localSnapshot);
    let omitted = 0;
    for (const discovery of batch.discoveries.slice(0, maxEnrichmentOwners)) {
      const { owner, lookupState, observedAt, hostEvidence, addressLimited } = discovery;
      if (!validOwner(owner)) continue;
      if (!this.#advertised.has(owner.key) && this.#advertised.size >= maxEnrichmentOwners) {
        this.#protectAdvertisement(owner.key);
        omitted += 1;
        continue;
      }
      if (this.#advertised.get(owner.key)?.owner.name !== owner.name) this.#dirty = true;
      this.#advertised.set(owner.key, { owner: ownerFromName(owner.name, owner.key), lookupState,
        ...(observedAt === undefined ? {} : { observedAt }),
        ...(addressLimited ? { addressLimited } : {}),
        ...(hostEvidence === undefined ? {} : { hostEvidence }) });
      if (this.#unadmittedAdvertisements.delete(owner.key)) this.#unadmittedUnits -= owner.key.length;
    }
    for (const owner of batch.unadmittedAdvertisements?.slice(0, maxEnrichmentOwners) ?? []) {
      if (validOwner(owner) && !this.#advertised.has(owner.key)) this.#protectAdvertisement(owner.key);
    }
    omitted += Math.max(0, batch.discoveries.length - maxEnrichmentOwners);
    this.#advertisementOverflow ||= batch.discoveries.length > maxEnrichmentOwners ||
      (batch.unadmittedAdvertisements?.length ?? 0) > maxEnrichmentOwners;
    if (omitted) this.#inventory = { ...this.#inventory, state: 'limited', reason: 'capacity', omittedAdmissions: this.#inventory.omittedAdmissions + omitted };
    this.observations(batch.results);
  }

  #protectAdvertisement(key: string): void {
    if (this.#unadmittedAdvertisements.has(key)) return;
    if (this.#unadmittedAdvertisements.size >= maxEnrichmentOwners || this.#unadmittedUnits + key.length > maxEnrichmentResponseBytes) {
      this.#advertisementOverflow = true;
      return;
    }
    this.#unadmittedAdvertisements.add(key);
    this.#unadmittedUnits += key.length;
    this.#dirty = true;
  }

  local(snapshot: LocalSnapshot): void {
    let limited = snapshot.inventory?.state !== 'complete' || Boolean(snapshot.inventory.discardedRows) || snapshot.owners.length > maxEnrichmentOwners;
    const next = new Map<string, Local>();
    for (const row of snapshot.owners.slice(0, maxEnrichmentOwners)) {
      const { name, key: supplied, localPathName } = row;
      const key = localNodeKey(name);
      if (key !== (supplied ? `simple:${supplied}` : `opaque:${name}`)) { limited = true; continue; }
      const previous = next.get(key);
      const owner = previous && previous.owner.name < name ? previous.owner : ownerFromName(name, key);
      const path = localPathName === name && isUsableNodeName(name) && validOwner(owner) &&
        owner.name === name && (!previous || previous.path === name) ? name : undefined;
      // Coalesced inventory spellings can have a single readable URL but no
      // unique local path. Accept only the scheduler's matching positive read.
      const sharedRead = !previous && localPathName === null && (row.status === 'read' || row.reason === 'unfinished');
      next.set(key, { owner, ...(path === undefined ? {} : { path }), ...(sharedRead ? { sharedRead: true } : {}) });
    }
    if (limited) {
      // No changed route authority or negative membership evidence arises from
      // omitted rows. Remember the local claim, but do not publish its path.
      const extras = [...next.keys()].filter(key => !this.#localRoots.has(key));
      this.#localOverflow ||= snapshot.owners.length > maxEnrichmentOwners || this.#localRoots.size + extras.length > maxEnrichmentOwners;
      for (const [key, { owner }] of this.#localRoots) {
        if (next.has(key)) continue;
        if (next.size >= maxEnrichmentOwners) next.delete(extras.pop()!);
        next.set(key, { owner });
      }
    } else {
      this.#localOverflow = false;
      this.#dirty ||= this.#heldLocals.size > 0;
      this.#heldLocals.clear();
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
    const previous = this.#unadmittedAdvertisements;
    this.#unadmittedAdvertisements = new Set();
    this.#unadmittedUnits = 0;
    if (!reason) this.#advertisementOverflow = false;
    else if (omittedAdmissions) this.#advertisementOverflow = true;
    if (reason) for (const [key, discovery] of incoming) {
      if (current.has(key) || current.size < maxEnrichmentOwners) current.set(key, discovery);
      else { this.#protectAdvertisement(key); omittedAdmissions += 1; }
    }
    // A limited reply cannot withdraw earlier positive evidence. Check even
    // when full: duplicates fit, but a single lost key must latch overflow.
    if (reason) for (const key of previous) {
      if (!current.has(key)) this.#protectAdvertisement(key);
    }
    this.#dirty ||= previous.size !== this.#unadmittedAdvertisements.size;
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
    this.#untrackedReferences ||= results.length > maxEnrichmentOwners;
    this.#syncMembers();
    const remaining = new Map<string, Result>();
    for (const result of results.slice(0, maxEnrichmentOwners)) {
      const { owner } = result;
      const local = this.#localRoots.get(owner.key);
      const shared = local?.sharedRead && local.owner.name === owner.name && (result.outcome === 'read' || result.outcome === 'partial');
      if (validOwner(owner) && (!local || local.path === owner.name || shared) &&
        (result.outcome === 'cutoff' || result.source === (local ? 'local' : 'remote'))) remaining.set(owner.key, result);
    }
    // A newly reachable child can already have settled in the same batch. Do
    // not retain detached observations for a hypothetical later admission.
    for (const [key, result] of remaining) {
      if (!this.#members.has(key)) continue;
      remaining.delete(key);
      this.#observe(result);
    }
    if (!remaining.size) return;
    this.#syncMembers(remaining);
    // A read can finish after inventory growth displaced its still-current
    // owner. As with eviction of stored references, never lose its positives.
    for (const [key, result] of remaining) {
      if (this.#members.has(key) || !this.#removalMembers.has(key) ||
        (!this.#memberOmissions && !this.#unadmittedAdvertisements.has(key))) continue;
      if (result.outcome !== 'read' && result.outcome !== 'partial') continue;
      const { references, limited } = readReferences(result);
      if (limited || references.size) this.#heldOverflow.add(key);
    }
  }

  /** An unsuccessful read cannot add or withdraw a current configured reference. */
  referencedKeys(result: Result): ReadonlySet<string> | 'overflow' {
    if (result.outcome !== 'read' && result.outcome !== 'partial') return new Set();
    const { references, limited } = readReferences(result);
    return limited ? 'overflow' : new Set(Array.from(references.values(), owner => owner.key));
  }

  changesReferences(result: Result): boolean {
    if (result.outcome !== 'read' && result.outcome !== 'partial') return false;
    const { references, complete, limited } = readReferences(result);
    const { key } = result.owner;
    const prior = this.#refs.get(key) ?? emptyRefs;
    const declared = this.#localRoots.get(key)?.sharedRead ? undefined : preparedOwnerDeclaredAliases(result);
    return limited || (complete && (prior.size !== references.size || this.#limitedRefs.has(key) || this.#heldOverflow.has(key) || this.#heldRefs.has(key))) ||
      (declared !== undefined && ([...prior.values()].some(ref => excludes(declared, ref)) ||
        ((result.source === 'local' || !this.#heldLocals.has(key)) && this.#heldRefs.get(key)?.some(ref => excludes(declared, ref)) === true))) ||
      [...references].some(([id, owner]) => prior.get(id)?.key !== owner.key);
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
    this.#completeReads.delete(key);
    if (outcome === 'read' || outcome === 'partial') {
      const { references, complete, limited } = readReferences(result);
      const previous = this.#refs.get(key);
      const shared = result.source === 'local' && this.#localRoots.get(key)?.sharedRead;
      const replace = complete && !shared;
      const declared = shared ? undefined : preparedOwnerDeclaredAliases(result);
      const retained = declared && previous ? new Map([...previous].filter(([, ref]) => !excludes(declared, ref))) : previous;
      const next = replace ? references : new Map(retained);
      let overflow = limited;
      if (!replace) for (const [binding, target] of references) {
        const id = shared ? target.key : binding;
        if (!next.has(id) && next.size >= maxEnrichmentOwners) { overflow = true; continue; }
        next.set(id, shared ? { ...ownerFromName(target.name, target.key), protectionOnly: true } : target);
      }
      if (!overflow) overflow = !this.#writeRefs(key, next);
      if (overflow && retained !== previous && retained) this.#writeRefs(key, retained);
      if (declared && (result.source === 'local' || !this.#heldLocals.has(key))) {
        const held = this.#heldRefs.get(key);
        const remaining = held?.filter(ref => !excludes(declared, ref));
        if (remaining && remaining.length !== held?.length) {
          if (remaining.length) this.#heldRefs.set(key, remaining);
          else this.#heldRefs.delete(key);
          this.#dirty = true;
        }
      }
      if (overflow) this.#limitedRefs.add(key);
      else if (replace) {
        this.#completeReads.add(key);
        this.#limitedRefs.delete(key);
        // A remote read while local ownership is unresolved cannot disprove
        // an earlier local assignment with the same canonical owner key.
        if (result.source === 'local' || !this.#heldLocals.has(key)) {
          this.#heldOverflow.delete(key);
          if (this.#heldRefs.delete(key)) this.#dirty = true;
        }
      }
      if (shared) return; // Not inspection authority, status or negative evidence.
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

  #writeRefs(key: string, next: ReadonlyMap<string, Reference>): boolean {
    const previous = this.#refs.get(key) ?? emptyRefs;
    const assignments = this.#retainedAssignments - previous.size + next.size;
    if (assignments > maxRetainedAssignments) return false;
    if (sameOwners(previous, next)) return true;
    let units = 0;
    for (const [id, owner] of next) units += id.length + owner.id.length + owner.key.length + owner.name.length + (owner.binding?.aliasKey.length ?? 0);
    const difference = units - (this.#referenceUnits.get(key) ?? 0);
    if (this.#retainedUnits + difference > maxRetainedUnits) return false;
    this.#retainedUnits += difference;
    this.#retainedAssignments = assignments;
    if (next.size) { this.#refs.set(key, next); this.#referenceUnits.set(key, units); }
    else { this.#refs.delete(key); this.#referenceUnits.delete(key); }
    this.#dirty = true;
    return true;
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
    this.#completeReads.delete(key);
    this.#setStatus(key);
    if (this.#issues.delete(key)) this.#issueView = undefined;
  }

  #syncMembers(remaining?: ReadonlyMap<string, Result>): void {
    if (!this.#dirty) return;
    const prior = this.#members;
    const next = new Map<string, Owner>();
    const removalMembers = new Set<string>();
    let omissions = 0;
    const admit = (owner: Owner) => {
      // Admission limits inspection, never protection of a known identity.
      removalMembers.add(owner.key);
      if (next.has(owner.key)) return;
      if (next.size >= maxEnrichmentOwners) {
        omissions += 1;
        // Still reachable, but #forget below will discard its assignments.
        if (this.#refs.has(owner.key) || this.#limitedRefs.has(owner.key)) this.#heldOverflow.add(owner.key);
      } else next.set(owner.key, owner);
    };
    for (const key of prior.keys()) {
      if (this.#memberLocals.has(key) !== this.#localRoots.has(key)) this.#forget(key);
    }
    for (const { owner } of this.#localRoots.values()) admit(owner);
    for (const { owner } of this.#advertised.values()) admit(owner);
    for (const key of this.#unadmittedAdvertisements) removalMembers.add(key);
    // Map iteration visits new insertions once. Starting with roots prevents
    // disconnected cycles (or stale saved cards) from keeping themselves alive.
    for (const key of next.keys()) {
      const result = remaining?.get(key);
      if (result) this.#observe(result);
      for (const owner of this.#refs.get(key)?.values() ?? []) {
        if (owner.protectionOnly) removalMembers.add(owner.key);
        else admit(ownerFromName(owner.name, owner.key));
      }
    }
    for (const key of prior.keys()) if (!next.has(key)) this.#forget(key);
    for (const key of this.#heldLocals) removalMembers.add(key);
    if (this.#heldRefs.size) {
      for (const key of removalMembers) {
        for (const target of this.#heldRefs.get(key) ?? []) removalMembers.add(target.key);
      }
      for (const key of this.#heldRefs.keys()) if (!removalMembers.has(key)) this.#heldRefs.delete(key);
    }
    for (const key of this.#heldOverflow) if (!removalMembers.has(key)) this.#heldOverflow.delete(key);
    if (!sameOwners(prior, next)) this.#members = next;
    if (this.#removalMembers.size !== removalMembers.size || [...removalMembers].some(key => !this.#removalMembers.has(key))) {
      this.#removalMembers = removalMembers;
    }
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
    this.#unadmittedAdvertisements.clear();
    this.#unadmittedUnits = 0;
    this.#advertisementOverflow = this.#localOverflow = false;
    this.#members = new Map();
    this.#removalMembers = new Set();
    this.#memberLocals.clear();
    this.#refs.clear();
    this.#referenceUnits.clear();
    this.#retainedUnits = 0;
    this.#retainedAssignments = 0;
    this.#limitedRefs.clear();
    this.#completeReads.clear();
    this.#heldLocals.clear();
    this.#heldRefs.clear();
    this.#inheritExclusions.clear();
    this.#heldOverflow.clear();
    this.#untrackedReferences = false;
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
  /** Snapshot of exact keys. A negative lookup is usable only without overflow. */
  get removalMembers(): ReadonlySet<string> { this.#syncMembers(); return this.#removalMembers; }
  get removalOverflow(): boolean {
    this.#syncMembers();
    return this.#advertisementOverflow || this.#localOverflow || this.#untrackedReferences || this.#heldOverflow.size > 0 || this.#limitedRefs.size > 0;
  }
  protectsRemoval(key: string): boolean { return this.removalOverflow || this.#removalMembers.has(key); }
  get counts(): RemoteEnrichmentCounts {
    this.#syncMembers();
    const total = this.#members.size;
    return { total, pending: total - this.#status.size, ...this.#counts };
  }
  /** Authoritative display projection only; does not change ledger buckets or removal authority. */
  get presentationOutcomes(): ReadonlyMap<string, ScanMembershipDisplayOutcome> {
    this.#syncMembers();
    const result = new Map<string, ScanMembershipDisplayOutcome>();
    for (const key of this.#members.keys()) {
      const issue = this.#issues.get(key);
      if (issue?.outcome === 'cutoff' || (issue?.outcome === 'unsuccessful' && issue.reason === 'lookup-interrupted')) {
        result.set(key, 'pending');
        continue;
      }
      const buckets = this.#status.get(key) ?? [];
      const outcome = buckets.includes('read') ? 'read' : buckets.includes('partial') ? 'partial'
        : buckets.includes('unreachable') ? 'unreachable' : buckets.includes('noRoute') ? 'noRoute'
          : buckets.includes('invalid') ? 'invalid' : buckets.includes('unresolved') ? 'unresolved'
            : buckets.includes('lookupFailed') ? 'lookupFailed' : 'pending';
      result.set(key, outcome);
    }
    return result;
  }
  get issues(): readonly Result[] { this.#syncMembers(); return this.#issueView ??= [...this.#issues.values()]; }
}

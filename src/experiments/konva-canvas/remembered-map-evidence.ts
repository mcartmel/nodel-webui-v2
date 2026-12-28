import type { DeclaredAliasKeys } from './declared-bindings';
import { preparedOwnerDeclaredAliases, type LocalGraph, type LocalGraphConnection } from './local-graph';
import {
  assignmentKey, decodeRememberedAssignment, incompleteHistory, rememberedAssignmentKey,
  type RememberedAssignment, type RememberedHistoryWarning
} from './remembered-map-model';
import type { RememberedForgetPermit } from './remembered-map-store';
import type { PreviewScanStatus } from './preview-coordinator';
import type { RemoteEnrichmentBatch, RemoteEnrichmentResult } from './remote-enrichment';
import type { SavedRemovalScan } from './topology-refresh';
import { ownerFromName } from './enrichment-transport';
import { ScanMembership } from './scan-membership';

export interface RememberedOwnerEvidence {
  readonly ownerKey: string;
  readonly coverage: 'complete' | 'partial' | 'failed' | 'capped' | 'conflicting' | 'cancelled' | 'pending';
  /** Affirmative, decoded assignments only. An omission alone is destructive only for complete coverage. */
  readonly assignments: readonly RememberedAssignment[];
  /** A trusted schema rules out undeclared aliases even if assignments are partial. */
  readonly declaredAliases?: DeclaredAliasKeys;
  /** Positive rows which are renderable but outside the durable format. */
  readonly liveOnly?: readonly RememberedAssignment[];
  readonly warnings?: readonly RememberedHistoryWarning[];
}

function fromConnection(graph: LocalGraph, ownerId: string, row: LocalGraphConnection): RememberedAssignment | undefined {
  const ownerKey = graph.nodes.get(ownerId)?.key;
  const isAction = row.kind === 'action';
  const alias = graph.ports.get(isAction ? row.fromPortId : row.toPortId);
  const endpoint = graph.ports.get(isAction ? row.toPortId : row.fromPortId);
  const targetKey = endpoint && graph.nodes.get(endpoint.nodeId)?.key;
  if (!ownerKey || !targetKey || alias?.nodeId !== ownerId || alias.kind !== `remote-${row.kind}` || endpoint?.kind !== `local-${row.kind}`) return;
  return { ownerKey, kind: row.kind, alias: row.alias, endpoint: endpoint.name, targetKey };
}

/** Use the prepared result, NOT the append-only live graph, for owner retarget/unset evidence. */
export function rememberedOwnerEvidence(result: RemoteEnrichmentResult<LocalGraph>): RememberedOwnerEvidence {
  const { id, key: ownerKey } = result.owner;
  const limited = result.outcome === 'unsuccessful' && result.reason === 'lookup-limited'
    ? { warnings: [incompleteHistory('owner-limited')] } : {};
  const routeConflict = result.issues.includes('identity-conflict');
  if (result.outcome === 'cutoff' || result.outcome === 'unsuccessful') return {
    ownerKey, coverage: routeConflict ? 'conflicting' : result.outcome === 'cutoff' || result.reason === 'lookup-interrupted' ? 'cancelled'
      : result.reason === 'lookup-limited' ? 'capped' : 'failed', assignments: [],
    ...limited
  };
  const graph = result.prepared;
  const conflicts = new Set(graph.conflicts.filter((row) => row.ownerId === id).map((row) => rememberedAssignmentKey(ownerKey, row.kind, row.alias)));
  let coverage: RememberedOwnerEvidence['coverage'] = result.outcome === 'read' && graph.nodes.get(id)?.bindingsRead === 'read' &&
    !conflicts.size && !graph.incompleteAssignments ? 'complete' : 'partial';
  const assignments: RememberedAssignment[] = [];
  const liveOnly: RememberedAssignment[] = [];
  let omitted = 0;
  for (const row of graph.connections.values()) {
    if (row.ownerId !== id) continue;
    const assignment = fromConnection(graph, id, row);
    if (!assignment || assignment.ownerKey !== ownerKey) { coverage = 'partial'; ++omitted; }
    else if (!conflicts.has(assignmentKey(assignment))) {
      if (decodeRememberedAssignment(assignment)) assignments.push(assignment);
      else { liveOnly.push(assignment); coverage = 'partial'; ++omitted; }
    }
  }
  // A rejected alternative route is negative evidence for completeness, not
  // a reason to discard the assignments decoded from the accepted route.
  const declaredAliases = preparedOwnerDeclaredAliases(result);
  return { ownerKey, coverage: routeConflict ? 'conflicting' : coverage, assignments, ...(liveOnly.length ? { liveOnly } : {}),
    ...(declaredAliases ? { declaredAliases } : {}),
    ...(omitted ? { warnings: [incompleteHistory('assignment-not-cacheable', omitted)] } : {}) };
}

export type RememberedEligibility = 'eligible' | 'present' | 'incomplete';
export const REMEMBERED_EVIDENCE_SCOPE = 'HTTP advertisements only and inspectable configured bindings';

export type RememberedScanBatch = PreviewScanStatus & { readonly results: readonly RemoteEnrichmentResult<LocalGraph>[] };
interface ScanCursor { readonly previous: symbol | null; readonly current: symbol }

/** Create once before starting the scheduler. Stamp only actual accepted batches,
 * never a renderer attachment/status replay. A tracker must see the entire chain. */
export function startRememberedScanStream(): () => ScanCursor {
  let previous: symbol | null = null;
  return () => {
    const current = Symbol();
    const cursor = { previous, current };
    previous = current;
    return cursor;
  };
}

export function rememberedScanWarnings({ inventory }: PreviewScanStatus): readonly RememberedHistoryWarning[] {
  return inventory.local === 'limited' || inventory.state === 'limited' || inventory.discardedRows || inventory.omittedAdmissions
    ? [incompleteHistory('scan-limited')] : [];
}

/** Run from accepted *live* progress (including deferred owners), never from renderer membership or cache. */
export class RememberedScanEvidence {
  private accepted: LocalGraph['nodes'] | undefined;
  private acceptedSize = 0;
  private complete = false;
  private conflictingOwner = false;
  private suspended = false;
  private cursor: symbol | null | undefined = null; // undefined: missed or unproven batch
  private validity = new AbortController();

  /** Feed every coordinator progress batch, even before handoff; a status-only catch-up cannot certify absence. */
  update(graph: LocalGraph, { counts, inventory, finish, paused, results }: RememberedScanBatch,
    cursor?: ScanCursor): void {
    this.cursor = cursor && cursor.previous === this.cursor ? cursor.current : undefined;
    this.conflictingOwner ||= graph.conflicts.length > 0 || results.some((result) => result.issues.includes('identity-conflict') ||
      ((result.outcome === 'read' || result.outcome === 'partial') && result.prepared.conflicts.length > 0));
    const complete = this.cursor !== undefined && !this.conflictingOwner && !paused && finish === 'complete' && inventory.local === 'known' && inventory.state === 'complete' &&
      inventory.coverage === 'HTTP advertisements only' && !inventory.reason && !inventory.discardedRows && !inventory.omittedAdmissions &&
      counts.read === counts.total && graph.nodes.size === counts.total && !counts.pending && !counts.partial && !counts.unsuccessful && !counts.unreachable &&
      !counts.unresolved && !counts.invalid && !counts.lookupFailed && !counts.noRoute && !graph.conflicts.length &&
      !graph.incompleteAssignments && [...graph.nodes.values()].every((owner) =>
        owner.origin === 'local' ? owner.bindingsRead === 'read' : owner.inspectionState === 'read') &&
      [...graph.connections.values()].every(({ ownerId, fromPortId, toPortId }) => {
        const from = graph.ports.get(fromPortId);
        const to = graph.ports.get(toPortId);
        return from && to && graph.nodes.has(ownerId) && graph.nodes.has(from.nodeId) && graph.nodes.has(to.nodeId);
      });
    // The accepted model only adds identities. A permit also checks this live map
    // at commit, so a later reference invalidates eligibility without a graph scan.
    if (this.complete !== complete || this.accepted !== graph.nodes || this.acceptedSize !== graph.nodes.size) this.revoke();
    this.accepted = graph.nodes;
    this.acceptedSize = graph.nodes.size;
    this.complete = complete;
  }

  /** Revoke permits on cancellation/freeze. A new actual scan needs a new tracker; this one retains conflicts. */
  invalidate(): void {
    this.revoke();
    this.accepted = undefined;
    this.acceptedSize = 0;
    this.complete = false;
  }

  setSuspended(value: boolean): void {
    if (value && !this.suspended) this.revoke();
    this.suspended = value;
  }

  /** Completeness of the strict proof, independent of any particular key. */
  get hasAbsenceProof(): boolean { return this.complete && !this.suspended; }

  eligibility(key: string): RememberedEligibility {
    return this.accepted?.has(ownerFromName('', key).id) ? 'present' : this.hasAbsenceProof ? 'eligible' : 'incomplete';
  }

  permit(key: string): RememberedForgetPermit | undefined {
    if (this.eligibility(key) !== 'eligible') return;
    const { signal } = this.validity;
    return { key, signal, check: () => !signal.aborted && this.eligibility(key) === 'eligible' };
  }

  private revoke(): void {
    this.validity.abort();
    this.validity = new AbortController();
  }
}

/** Applied membership for a remembered startup with no rolling coordinator. */
export class RememberedStartupRemoval implements SavedRemovalScan {
  private readonly membership = new ScanMembership();
  private terminal: (() => void) | undefined;
  private queued = false;
  private applied = false;
  private suspended = false;
  private validity = new AbortController();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly strict: Pick<RememberedScanEvidence, 'eligibility' | 'permit'>,
    private readonly active: () => boolean) {}

  accept(batch: RemoteEnrichmentBatch<LocalGraph>, prove?: () => void): void {
    this.membership.accept(batch);
    if (batch.finish === 'complete' && !batch.paused) this.terminal = prove;
  }

  get awaitingPublication(): boolean { return this.terminal !== undefined; }

  /** Only queue this behind the renderer handoff and terminal patches. */
  publish(afterLayout: (apply: () => void) => void): void {
    const terminal = this.terminal;
    if (!terminal || this.applied || this.queued || this.suspended || !this.active()) return;
    this.queued = true;
    afterLayout(() => {
      if (terminal !== this.terminal) return;
      this.queued = false;
      if (this.suspended || !this.active()) return;
      terminal();
      this.terminal = undefined;
      this.applied = true;
      this.notify();
    });
  }

  setSuspended(value: boolean): void {
    if (this.suspended === value) return;
    this.suspended = value;
    if (value) this.revoke();
    if (this.applied) this.notify();
  }

  invalidate(): void {
    const wasApplied = this.applied;
    this.applied = this.queued = false;
    this.terminal = undefined;
    this.membership.reset();
    this.revoke();
    if (wasApplied) this.notify();
  }

  protected(key: string): boolean { return this.membership.protectsRemoval(key); }
  eligibility(key: string): RememberedEligibility { return this.strict.eligibility(key); }
  permit(key: string): RememberedForgetPermit | undefined { return this.strict.permit(key); }

  decision(key: string) {
    const stage = this.stage();
    if (stage === 'waiting') return stage;
    if (this.membership.removalMembers.has(key)) return 'current';
    if (stage === 'outage') return stage;
    return this.eligibility(key) === 'eligible' ? 'confirmed' : 'unconfirmed';
  }

  guard() {
    const signal = this.stage() === 'ready' ? this.validity.signal : AbortSignal.abort();
    return { signal, check: () => !signal.aborted && this.stage() === 'ready' };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private stage(): 'waiting' | 'outage' | 'ready' {
    if (!this.applied || this.suspended || !this.active()) return 'waiting';
    const { local, state } = this.membership.inventory;
    if (local === 'unknown' && state === 'failed') return 'outage';
    if (this.membership.removalOverflow) return 'waiting';
    if (local === 'unknown' && state === 'pending') return 'waiting';
    return 'ready';
  }

  private revoke() {
    const previous = this.validity;
    this.validity = new AbortController();
    previous.abort();
  }

  private notify() { if (this.active()) for (const listener of this.listeners) listener(); }
}

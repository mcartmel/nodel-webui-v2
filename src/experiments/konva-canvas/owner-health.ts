import {
  bindingHealthAt, decodeBindingHealth, reduceBindingHealth,
  type BindingHealthEvidence, type BindingHealthKind, type BindingHealthScope
} from './binding-health';
import { localGraphBindingId, localGraphExactAssignment, localGraphNodeId, localNodeKey, type LocalGraph } from './local-graph';
import { rememberedOwnerEvidence } from './remembered-map-evidence';
import type { RemoteEnrichmentResult } from './remote-enrichment';
import type { OwnerDiagnostics, WiringSample } from './topology-diagnostics';

interface AssignmentHealth {
  readonly scope: BindingHealthScope;
  readonly targetKey: string;
  evidence?: BindingHealthEvidence;
}

interface OwnerState {
  readonly byKind: Record<BindingHealthKind, Map<string, AssignmentHealth>>;
  readonly visible: Set<AssignmentHealth>;
}

const defaultMaxAgeMs = 120_000;
const graceMs = 10_000;
const kinds = ['action', 'event'] as const;

function reason(state: string, fault: boolean): string {
  switch (state) {
    case 'Wired': return 'Last reported wired';
    case 'ResolutionFailure': return 'Nodel could not resolve or connect to the target';
    case 'MissingActionPoint': return 'Nodel reported the action point missing';
    case 'MissingEventPoint': return 'Nodel reported the event point missing';
    case 'Resolved': return fault ? 'Still resolved but not wired' : 'Resolved; wiring not yet confirmed';
    case 'Empty': return fault ? 'Still not wired' : 'No wiring yet reported';
    default: return state;
  }
}

function discardVisibleEvidence(row: AssignmentHealth): void {
  if (!row.evidence) return;
  // Don't carry a transitional repeat across expiry or allow a runtime replay
  // to erase the previous sequence/timestamp watermark.
  const { sample: _sample, transitionalSince: _since, ...watermark } = row.evidence;
  row.evidence = { ...watermark, status: 'unknown' };
}

/** Per-session state only; the coordinator owns route trust and rejects cancelled/superseded reads. */
export class OwnerHealth {
  readonly #owners = new Map<string, OwnerState>();
  readonly #withSamples = new Set<string>();
  #stamp = 0;

  /** `age` supplies the maximum sample age in milliseconds, based on the actual sweep cadence. */
  constructor(private readonly age: () => number = () => defaultMaxAgeMs) {}

  /** Replace a semantic configuration revision, never derive health from a carried-over graph. */
  configure(key: string, result: RemoteEnrichmentResult<LocalGraph>): ReadonlySet<BindingHealthKind> {
    this.invalidate(key);
    const requested = new Set<BindingHealthKind>();
    if ((result.outcome !== 'read' && result.outcome !== 'partial') || result.owner.key !== key ||
      result.owner.id !== localGraphNodeId(key) || localNodeKey(result.owner.name) !== key) return requested;
    const evidence = rememberedOwnerEvidence(result);
    if (evidence.coverage === 'conflicting') return requested;

    const { source, prepared, owner } = result;
    const ownerNode = prepared.nodes.get(owner.id);
    if (!ownerNode || ownerNode.origin !== 'local' || localNodeKey(ownerNode.name) !== key ||
      (ownerNode.bindingsRead !== 'read' && ownerNode.bindingsRead !== 'partial')) return requested;
    const state: OwnerState = { byKind: { action: new Map(), event: new Map() }, visible: new Set() };
    const configurationRevision = ++this.#stamp;
    for (const assignment of [...evidence.assignments, ...(evidence.liveOnly ?? [])]) {
      const { kind, alias, targetKey } = assignment;
      const row = prepared.connections.get(localGraphBindingId(key, kind, alias));
      const exact = row && localGraphExactAssignment(row);
      // Corroborate the affirmative graph identity, then retain exact configured
      // spellings rather than the node/port labels shared with other wires.
      if (!row || row.historical || row.ownerId !== owner.id || !exact || localNodeKey(exact.targetName) !== targetKey ||
        localNodeKey(exact.endpoint) !== localNodeKey(assignment.endpoint)) continue;
      state.byKind[kind].set(localNodeKey(alias), {
        targetKey,
        scope: { ownerKey: key, kind, alias, node: exact.targetName, endpoint: exact.endpoint, routeKey: source, configurationRevision }
      });
    }
    for (const kind of kinds) if (state.byKind[kind].size) requested.add(kind);
    if (requested.size) this.#owners.set(key, state);
    return requested;
  }

  /** Save/route change removes both samples and their assignment authority until configure runs again. */
  invalidate(key: string): void {
    this.#owners.delete(key);
    this.#withSamples.delete(key);
  }

  /** Unknown after a possible sequence reset. Do not discard fresh samples
   * simply because a manual discovery pass returned identical assignments. */
  needsRevalidation(key: string): boolean {
    const owner = this.#owners.get(key);
    if (!owner) return false;
    for (const kind of kinds) for (const row of owner.byKind[kind].values()) {
      if (row.evidence?.requiresAdvance) return true;
    }
    return false;
  }

  /** Consume one settled owner/kind read. `undefined` is an unavailable read, not a fault. */
  observe(key: string, kind: BindingHealthKind, raw: unknown, now: number): boolean {
    const owner = this.#owners.get(key);
    const rows = owner?.byKind[kind];
    if (!owner || !rows?.size || !Number.isFinite(now)) return false;
    const decoded = decodeBindingHealth(raw, kind);
    const generation = ++this.#stamp;
    const maxAgeMs = this.age();
    let changed = false;
    for (const [aliasKey, row] of rows) {
      const previous = row.evidence;
      const sample = decoded.get(aliasKey);
      const matches = sample?.node === row.scope.node && sample.endpoint === row.scope.endpoint;
      const request = { scope: row.scope, generation };
      const next = reduceBindingHealth(previous, request, { ...request, observedAt: now, ...(matches ? { sample } : {}) }, { graceMs, maxAgeMs });
      if (!next || next === previous) continue;
      row.evidence = next;
      const wasVisible = owner.visible.has(row);
      const visible = next.sample !== undefined && bindingHealthAt(next, row.scope, now, maxAgeMs) !== 'unknown';
      if (visible) owner.visible.add(row);
      else owner.visible.delete(row);
      changed ||= visible !== wasVisible || (visible && (previous?.status !== next.status ||
        previous.sample?.state !== next.sample?.state || previous.observedAt !== next.observedAt));
    }
    if (owner.visible.size) this.#withSamples.add(key);
    else this.#withSamples.delete(key);
    return changed;
  }

  diagnostics(key: string, now: number): Pick<OwnerDiagnostics, 'samples' | 'eligible'> {
    const owner = this.#owners.get(key);
    if (!owner) return { samples: [], eligible: 0 };
    const maxAgeMs = this.age();
    const samples: WiringSample[] = [];
    for (const { evidence, scope, targetKey } of owner.visible) {
      const status = bindingHealthAt(evidence, scope, now, maxAgeMs);
      if (status === 'unknown' || !evidence?.sample) continue;
      const { kind, alias, endpoint } = scope;
      const { state } = evidence.sample;
      const fault = status === 'fault';
      samples.push({ kind, alias, targetKey, endpoint, state, status, fault, reason: reason(state, fault), checkedAt: evidence.observedAt });
    }
    // An expiry and later recovery shouldn't reorder unrelated diagnostic rows.
    samples.sort((a, b) => a.kind.localeCompare(b.kind) || a.alias.localeCompare(b.alias));
    return { samples, eligible: owner.byKind.action.size + owner.byKind.event.size };
  }

  /** Remove expired samples exactly once; return owners needing diagnostics publication. */
  expire(now: number): Set<string> {
    const changed = new Set<string>();
    if (!Number.isFinite(now)) return changed;
    const maxAgeMs = this.age();
    for (const key of this.#withSamples) {
      const owner = this.#owners.get(key)!;
      for (const row of owner.visible) {
        if (bindingHealthAt(row.evidence, row.scope, now, maxAgeMs) !== 'unknown') continue;
        discardVisibleEvidence(row);
        owner.visible.delete(row);
        changed.add(key);
      }
      if (!owner.visible.size) this.#withSamples.delete(key);
    }
    return changed;
  }
}

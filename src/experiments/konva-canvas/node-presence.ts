import { isRememberedKey } from './remembered-map-model';
import {
  isPresenceSource, isPresenceTime, openRememberedPresenceStore, PRESENCE_ROW_LIMIT,
  type ConfirmedPresence, type PresenceSource
} from './remembered-presence-store';

export interface NodePresenceSnapshot {
  readonly presence?: 'missing' | 'lost' | 'unresolved';
  readonly lastConfirmedAt?: number;
  readonly source?: PresenceSource;
}

interface Evidence {
  readonly confirmed?: ConfirmedPresence;
  readonly unresolved?: true;
  readonly misses?: 0 | 1 | 2;
  readonly lastMissEpoch?: number;
}

type Outcome = { kind: 'confirm'; positive: ConfirmedPresence } | { kind: 'miss'; source: PresenceSource; epoch: number } | { kind: 'unresolved' };

/** Pure per-key reducer. The caller validates identity, coverage and generation ownership. */
function reduce(previous: Evidence | undefined, outcome: Outcome): Evidence | undefined {
  if (outcome.kind === 'confirm') {
    if (previous?.confirmed && previous.confirmed.lastConfirmedAt >= outcome.positive.lastConfirmedAt) return previous;
    const lastMissEpoch = previous?.lastMissEpoch;
    return { confirmed: outcome.positive, ...(lastMissEpoch === undefined ? {} : { lastMissEpoch }) };
  }
  if (outcome.kind === 'unresolved') return previous ?? { unresolved: true };
  if (!previous?.confirmed || previous.confirmed.source !== outcome.source ||
    outcome.epoch <= previous.confirmed.lastConfirmedAt || outcome.epoch <= (previous.lastMissEpoch ?? -1)) return previous;
  return { confirmed: previous.confirmed, misses: previous.misses ? 2 : 1, lastMissEpoch: outcome.epoch };
}

function snapshot(evidence: Evidence | undefined): NodePresenceSnapshot | undefined {
  if (!evidence) return undefined;
  const presence = evidence.misses === 2 ? 'lost' : evidence.misses === 1 ? 'missing' : evidence.unresolved ? 'unresolved' : undefined;
  return { ...evidence.confirmed, ...(presence ? { presence } : {}) };
}

const TIMESTAMP_CHECKPOINT_MS = 30_000;

/** Device-local discovery history only. It does not identify new candidates, make requests, or determine coverage. */
export class NodePresence {
  private readonly store?: ReturnType<typeof openRememberedPresenceStore>;
  private readonly current = new Map<string, Evidence>();
  private restored = new Map<string, ConfirmedPresence>();
  private readonly seenRestored = new Set<string>();
  private readonly pending = new Map<string, ConfirmedPresence>();
  private readonly changedKeys = new Set<string>();
  private restoreInterest: Set<string> | undefined;
  private readonly forgottenDuringRestore = new Map<string, number>();
  private writeQueue = Promise.resolve();
  private timer: number | undefined;
  private notifyQueued = false;
  private checkpointInFlight = false;
  private urgent = false;
  private checkpointDisabled = false;
  private disposed = false;

  constructor(private readonly win: Window, pathname: string, private readonly remember: boolean,
    private readonly changed: (keys: ReadonlySet<string>) => void) {
    if (!remember) return;
    try { this.store = openRememberedPresenceStore(win, pathname); }
    catch { return; }
    this.restoreInterest = new Set();
    void this.store.read().then(rows => this.restore(rows), () => {
      this.restoreInterest = undefined;
      this.forgottenDuringRestore.clear();
      this.checkpointDisabled = true;
      this.pending.clear();
      this.cancelTimer();
    });
  }

  /** `at` is the observation timestamp in Unix milliseconds, not the apply/render time of a replay. */
  confirm(key: string, source: PresenceSource, at: number): void {
    if (!isPresenceSource(source) || !isPresenceTime(at)) return;
    const previous = this.evidence(key);
    const positive = { source, lastConfirmedAt: at };
    if (!this.apply(key, previous, { kind: 'confirm', positive })) return;
    if (!this.store || this.checkpointDisabled || !isRememberedKey(key) || (!this.pending.has(key) && this.pending.size >= PRESENCE_ROW_LIMIT)) return;
    this.pending.set(key, positive);
    if (previous?.confirmed?.source !== source && !this.urgent) {
      this.urgent = true;
      this.cancelTimer();
    }
    this.schedule();
  }

  /** A completed source-specific absence. `epoch` is the scan's start time in Unix milliseconds;
   * independent generations must increase. Never pass partial/failed or stale-generation outcomes. */
  miss(key: string, source: PresenceSource, epoch: number): void {
    if (!isPresenceSource(source) || !isPresenceTime(epoch)) return;
    this.apply(key, this.evidence(key), { kind: 'miss', source, epoch });
  }

  /** A failed referenced-node lookup is not evidence against a previous confirmation. */
  unresolved(key: string): void { this.apply(key, this.evidence(key), { kind: 'unresolved' }); }

  get(key: string): NodePresenceSnapshot | undefined { return snapshot(this.evidence(key)); }

  forget(key: string): void { void this.forgetMany(new Set([key])); }

  /** Drop history at or before the primary write's cut, reporting secondary durability separately. */
  forgetMany(keys: ReadonlySet<string>, cutoff = Date.now()): Promise<boolean> {
    if (this.disposed || !keys.size) return Promise.resolve(true);
    if (!isPresenceTime(cutoff)) return Promise.resolve(false);
    const stored = new Set<string>();
    const isNewer = (row?: ConfirmedPresence) => (row?.lastConfirmedAt ?? -1) > cutoff;
    for (const key of keys) {
      const before = this.evidence(key);
      if (!isNewer(this.current.get(key)?.confirmed)) this.current.delete(key);
      if (!isNewer(this.pending.get(key))) this.pending.delete(key);
      if (!isNewer(this.restored.get(key))) {
        this.restored.delete(key);
        this.seenRestored.delete(key);
      }
      if (this.restoreInterest) this.forgottenDuringRestore.set(key, Math.max(cutoff, this.forgottenDuringRestore.get(key) ?? -1));
      if (before && !isNewer(before.confirmed)) this.notify(key);
      if (isRememberedKey(key)) stored.add(key);
    }
    return stored.size ? this.remove(cutoff, stored) : Promise.resolve(true);
  }

  clear(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(!this.remember);
    // The cleared remembered-map generation remains live, but does not
    // repopulate any saved history until the user starts a new view.
    this.checkpointDisabled = true;
    for (const key of this.current.keys()) this.notify(key);
    for (const key of this.seenRestored) this.notify(key);
    this.current.clear();
    this.pending.clear();
    this.restored.clear();
    this.seenRestored.clear();
    this.restoreInterest = undefined;
    this.forgottenDuringRestore.clear();
    return this.remove(Date.now());
  }

  dispose(): void {
    this.disposed = true;
    this.cancelTimer();
    this.pending.clear();
    this.current.clear();
    this.restored.clear();
    this.seenRestored.clear();
    this.restoreInterest = undefined;
    this.forgottenDuringRestore.clear();
    this.changedKeys.clear();
  }

  private evidence(key: string): Evidence | undefined {
    if (this.restoreInterest && this.restoreInterest.size < PRESENCE_ROW_LIMIT) this.restoreInterest.add(key);
    const current = this.current.get(key);
    if (current?.confirmed) return current;
    const confirmed = this.restored.get(key);
    if (!confirmed) return current;
    this.seenRestored.add(key);
    // An unresolved lookup before hydration is provisional, just as one
    // after hydration is a no-op when the node was previously confirmed.
    return { confirmed };
  }

  private apply(key: string, previous: Evidence | undefined, outcome: Outcome): boolean {
    if (this.disposed || !key) return false;
    const next = reduce(previous, outcome);
    if (!next || next === previous) return false;
    this.current.set(key, next);
    if (next.confirmed !== previous?.confirmed || next.misses !== previous?.misses || next.unresolved !== previous?.unresolved) this.notify(key);
    return true;
  }

  private restore(rows: ReadonlyMap<string, ConfirmedPresence>) {
    const interested = this.restoreInterest;
    this.restoreInterest = undefined;
    if (!interested || this.disposed) return;
    const restored = new Map(rows);
    for (const [key, at] of this.forgottenDuringRestore) if ((restored.get(key)?.lastConfirmedAt ?? -1) <= at) restored.delete(key);
    this.forgottenDuringRestore.clear();
    this.restored = restored;
    // Do not emit saved-only keys; no confirmation on disk can change a
    // current session confirmation, and miss counts are never restored.
    for (const key of interested) if (restored.has(key) && !this.current.get(key)?.confirmed) {
      this.seenRestored.add(key);
      this.notify(key);
    }
  }

  private notify(key: string) {
    this.changedKeys.add(key);
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      if (this.disposed || !this.changedKeys.size) return;
      const keys = new Set(this.changedKeys);
      this.changedKeys.clear();
      this.changed(keys);
    });
  }

  private schedule() {
    if (this.disposed || this.checkpointDisabled || this.timer !== undefined || this.checkpointInFlight || !this.pending.size) return;
    this.timer = this.win.setTimeout(() => {
      this.timer = undefined;
      const checkpoint = new Map(this.pending);
      this.pending.clear();
      this.urgent = false;
      this.checkpointInFlight = true;
      this.writeQueue = this.writeQueue.then(async () => {
        if (!this.checkpointDisabled) await this.store?.checkpoint(checkpoint, () => !this.disposed && !this.checkpointDisabled);
      }).catch(() => {
        // An aborted/quota-failed transaction leaves the last durable positive intact.
        this.checkpointDisabled = true;
        this.pending.clear();
      }).finally(() => {
        this.checkpointInFlight = false;
        this.schedule();
      });
    }, this.urgent ? 0 : TIMESTAMP_CHECKPOINT_MS);
  }

  private remove(at: number, keys?: ReadonlySet<string>): Promise<boolean> {
    if (!this.pending.size) { this.urgent = false; this.cancelTimer(); }
    const store = this.store;
    if (!store) return Promise.resolve(!this.remember);
    // Keep explicit removal ahead of later checkpoints, even if the renderer
    // disposes immediately after a successful map Clear/Forget.
    const removed = this.writeQueue.then(() => store.remove(at, keys)).then(() => true, () => false);
    this.writeQueue = removed.then(() => undefined);
    return removed;
  }

  private cancelTimer() {
    if (this.timer !== undefined) this.win.clearTimeout(this.timer);
    this.timer = undefined;
  }
}

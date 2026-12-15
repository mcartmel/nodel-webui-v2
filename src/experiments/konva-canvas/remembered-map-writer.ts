import type { RememberedGuard } from './remembered-map-adapter';
import type { RememberedAssignment, RememberedCard, RememberedLayout } from './remembered-map-model';
import type { RememberedCommit, RememberedDelta, RememberedForgetPermit, RememberedMapStore } from './remembered-map-store';
import type { SessionCamera, SessionCardPosition } from './session-layout';

interface Pending {
  positions: Map<string, SessionCardPosition | null>;
  camera: SessionCamera | null | undefined;
  cards: Map<string, RememberedCard | null>;
  assignments: Map<string, RememberedAssignment | null>;
  saving?: Promise<void>;
}
const empty = (): Pending => ({ positions: new Map(), camera: undefined, cards: new Map(), assignments: new Map() });
const hasLayout = (p: Pending) => p.positions.size > 0 || p.camera !== undefined;
const hasHistory = (p: Pending) => p.cards.size > 0 || p.assignments.size > 0;
const snapshot = <T extends object>(value: T | null): T | null => value === null ? null : { ...value };

function ownerOf(id: string): string | undefined {
  try {
    const parts: unknown = JSON.parse(id);
    if (Array.isArray(parts) && parts[0] === 'binding' && typeof parts[1] === 'string') return parts[1];
  } catch { /* Invalid edits are rejected by the store when flushed. */ }
  return undefined;
}

export type RememberedSourceEpoch = symbol;
type BarrierKind = 'forget' | 'clear' | 'import' | 'batch';
type WriteKind = 'layout' | 'history' | BarrierKind;

/** Create with the view, even before IDB resolves. Capture when evidence/geometry is produced,
 * before handing it to a callback or buffer. Never stamp old data when draining a buffer. */
export class RememberedMapSource {
  private epoch: RememberedSourceEpoch = Symbol();
  capture(): RememberedSourceEpoch { return this.epoch; }
  isCurrent(epoch: RememberedSourceEpoch): boolean { return epoch === this.epoch; }
  invalidate(): void { this.epoch = Symbol(); }
}

/** One coalescer per loaded generation. Feed settled deltas, not per-frame scene snapshots.
 * Keep a separate in-memory layout for export even when storage fails. Never rebase a halted writer:
 * after conflict, recreate it from an explicit reload or cancel this generation's changes. */
export class RememberedMapWriter {
  private pending = empty();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private maxTimer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private readonly lifetime = new AbortController();
  private gesture = false;
  private paused = false;
  private barrier: Promise<void> | undefined;
  private cleared = false;
  private halted = false;
  private layoutFailed = false;
  private historyFailed = false;

  constructor(private readonly store: RememberedMapStore, private current: number,
    private readonly onResult: (result: RememberedCommit, kind: WriteKind, saved?: Pick<RememberedDelta, 'positions' | 'camera'>) => void,
    private readonly delay = 350, private readonly maxWait = 1_000,
    readonly source = new RememberedMapSource()) {}

  get revision(): number { return this.current; }
  get conflicted(): boolean { return this.halted; }

  stage(epoch: RememberedSourceEpoch, delta: RememberedDelta): boolean {
    if (this.lifetime.signal.aborted || this.halted || this.cleared || !this.source.isCurrent(epoch)) return false;
    for (const [key, value] of delta.positions ?? []) this.pending.positions.set(key, snapshot(value));
    if (delta.camera !== undefined) this.pending.camera = snapshot(delta.camera);
    for (const [key, value] of delta.cards ?? []) this.pending.cards.set(key, snapshot(value));
    for (const [key, value] of delta.assignments ?? []) this.pending.assignments.set(key, snapshot(value));
    this.schedule();
    return true;
  }

  setGestureActive(active: boolean): void {
    this.gesture = active;
    if (active) this.stopTimers();
    else this.schedule();
  }

  /** Suspend scheduled writes for a frozen view; resume keeps its dirty edits and original CAS revision. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) this.stopTimers();
    else this.schedule();
  }

  /** Explicit recovery after storage failure. Conflict still requires reloading a fresh generation. */
  retry(): void { this.layoutFailed = this.historyFailed = false; this.schedule(); }

  /** Wait for in-flight work and drain the pending batch at invocation, including when
   * another flush starts that same batch. Does not chase later batches or retry a failure. */
  async flush(): Promise<void> {
    this.stopTimers();
    const target = this.pending;
    // Only a save goes in running: exclusive operations wait for saves, never for
    // public flush callers (which may themselves be waiting on this barrier).
    while (target === this.pending && (this.barrier || this.running)) await (this.barrier ?? this.running);
    if (target !== this.pending) return target.saving;
    if (!this.canWrite()) return;
    this.stopTimers();
    this.pending = empty();
    const saving = Promise.resolve().then(() => this.save(target)).finally(() => {
      this.running = undefined;
      this.schedule();
    });
    target.saving = this.running = saving;
    return saving;
  }

  /** Local barrier: pending edits touching the forgotten identity cannot be carried across its revision. */
  forget(permit: RememberedForgetPermit): Promise<RememberedCommit> {
    return this.exclusive('forget', async () => {
      const staged = this.captureLayout();
      const cancellation = new AbortController();
      const sources = [this.lifetime.signal, ...(permit.signal ? [permit.signal] : [])];
      const abort = () => cancellation.abort();
      for (const signal of sources) {
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }
      let result: RememberedCommit;
      try {
        result = await this.store.forget(this.current, { key: permit.key, signal: cancellation.signal,
          check: () => !cancellation.signal.aborted && !this.gesture && !this.paused && permit.check() }, staged);
      } finally { for (const signal of sources) signal.removeEventListener('abort', abort); }
      if (result.status === 'committed') {
        this.source.invalidate();
        this.ackLayout(staged);
        const { key } = permit;
        this.pending.positions.delete(key);
        this.pending.cards.delete(key);
        for (const [id, row] of this.pending.assignments) {
          if (row?.targetKey === key || row?.ownerKey === key || ownerOf(id) === key) this.pending.assignments.delete(id);
        }
      }
      return result;
    });
  }

  /** Clear all queued changes and retire this writer on success. Start a fresh view generation after clear. */
  clear(): Promise<RememberedCommit> {
    return this.exclusive('clear', async () => {
      const result = await this.store.clear(this.current, this.guard());
      if (result.status === 'committed') {
        this.source.invalidate();
        this.pending = empty();
        this.cleared = true;
      }
      return result;
    });
  }

  /** Apply against the previewed revision. Imported positions and camera win over overlapping
   * queued edits, unrelated already-staged edits survive, and delayed old-source callbacks cannot write. */
  mergeLayout(expected: number, imported: RememberedLayout): Promise<RememberedCommit> {
    const layout = { cards: new Map([...imported.cards].map(([key, position]) => [key, { ...position }] as const)),
      ...(imported.camera === undefined ? {} : { camera: { ...imported.camera } }) };
    return this.exclusive('import', async () => {
      // A stale preview within this writer is not a cross-tab conflict. User can preview again.
      if (expected !== this.current) return { status: 'obsolete' };
      const staged = this.captureLayout();
      const result = await this.store.mergeLayout(expected, layout, this.guard(), staged);
      if (result.status === 'committed') {
        this.source.invalidate();
        this.ackLayout(staged);
        for (const key of layout.cards.keys()) this.pending.positions.delete(key);
        if (layout.camera !== undefined) this.pending.camera = undefined;
      }
      return result;
    });
  }

  /** Save a reviewed position batch without staging it or consuming newer jobs.
   * Run after earlier writes, and use their acknowledged CAS revision, not a
   * fresh read that would silently stomp another tab. No history is included. */
  commitPositions(positions: ReadonlyMap<string, SessionCardPosition>, check: () => boolean): Promise<RememberedCommit> {
    const cards = new Map([...positions].map(([key, point]) => [key, { ...point }] as const));
    return this.exclusive('batch', async () => {
      if (!check()) return { status: 'obsolete' };
      const staged = this.captureLayout();
      const guard = this.guard();
      const result = await this.store.mergeLayout(this.current, { cards }, { ...guard, check: () => guard.check() && check() }, staged);
      if (result.status === 'committed') {
        // Acknowledge the captured intents that this batch consumed, not the
        // replacement geometry. The journal must drop superseded intents before
        // it checkpoints against the new durable revision.
        this.report(result, 'batch', this.ackLayout(staged));
      }
      return result;
    }, true);
  }

  dispose(): void {
    this.lifetime.abort();
    this.stopTimers();
    this.pending = empty();
  }

  private captureLayout() {
    return { positions: new Map(this.pending.positions), ...(this.pending.camera === undefined ? {} : { camera: this.pending.camera }) };
  }

  private ackLayout(saved: ReturnType<RememberedMapWriter['captureLayout']>) {
    // Stage clones each value. An unrelated change arriving during IDB survives.
    const positions = new Map<string, SessionCardPosition | null>();
    for (const [key, value] of saved.positions) if (this.pending.positions.get(key) === value) {
      positions.set(key, value);
      this.pending.positions.delete(key);
    }
    const camera = this.pending.camera === saved.camera ? saved.camera : undefined;
    if (camera !== undefined) this.pending.camera = undefined;
    this.layoutFailed = false;
    return { positions, ...(camera === undefined ? {} : { camera }) };
  }

  private guard(): RememberedGuard {
    const { signal } = this.lifetime;
    return { signal, check: () => !signal.aborted && !this.gesture && !this.paused };
  }

  private async exclusive(kind: BarrierKind, operation: () => Promise<RememberedCommit>, reportedByOperation = false): Promise<RememberedCommit> {
    if (this.barrier || this.lifetime.signal.aborted || this.cleared || this.gesture || this.paused) return { status: 'obsolete' };
    let release!: () => void;
    this.barrier = new Promise<void>((resolve) => { release = resolve; });
    this.stopTimers();
    try {
      await this.running;
      if (this.lifetime.signal.aborted || this.gesture || this.paused) return { status: 'obsolete' };
      if (this.halted) return { status: 'conflict' };
      const result = await operation();
      if (!reportedByOperation || result.status !== 'committed') this.report(result, kind);
      return result;
    } finally { this.barrier = undefined; release(); this.schedule(); }
  }

  private async save(batch: Pending): Promise<void> {
    // Layout persists first and independently, so a history limit/corruption cannot drop pins.
    if (!this.layoutFailed && hasLayout(batch)) {
      const delta = { positions: batch.positions, ...(batch.camera !== undefined ? { camera: batch.camera } : {}) };
      const result = await this.store.commit(this.current, delta, this.guard());
      this.layoutFailed = result.status === 'failed';
      this.report(result, 'layout', result.status === 'committed' ? delta : undefined);
      if (result.status === 'committed') { batch.positions = new Map(); batch.camera = undefined; }
    }
    if (!this.historyFailed && !this.halted && !this.paused && !this.gesture && !this.lifetime.signal.aborted && hasHistory(batch)) {
      const result = await this.store.commit(this.current, { cards: batch.cards, assignments: batch.assignments }, this.guard());
      this.historyFailed = result.status === 'failed';
      this.report(result, 'history');
      if (result.status === 'committed') { batch.cards.clear(); batch.assignments.clear(); }
    }
    if (this.lifetime.signal.aborted) return;
    // On retry, newer staged values win over the failed batch for the same identity.
    for (const [key, value] of batch.positions) if (!this.pending.positions.has(key)) this.pending.positions.set(key, value);
    if (this.pending.camera === undefined) this.pending.camera = batch.camera;
    for (const [key, value] of batch.cards) if (!this.pending.cards.has(key)) this.pending.cards.set(key, value);
    for (const [key, value] of batch.assignments) if (!this.pending.assignments.has(key)) this.pending.assignments.set(key, value);
  }

  private report(result: RememberedCommit, kind: WriteKind, saved?: Pick<RememberedDelta, 'positions' | 'camera'>): void {
    if (result.status === 'committed') this.current = result.revision;
    if (result.status === 'conflict') this.halted = true;
    if (!this.lifetime.signal.aborted) {
      try { this.onResult(result, kind, saved); } catch { /* A warning callback must not interrupt durable/lifecycle bookkeeping. */ }
    }
  }

  private canWrite(): boolean {
    return !this.lifetime.signal.aborted && !this.halted && !this.cleared && !this.gesture && !this.paused && !this.barrier &&
      ((!this.layoutFailed && hasLayout(this.pending)) || (!this.historyFailed && hasHistory(this.pending)));
  }

  private schedule(): void {
    if (!this.canWrite() || this.running) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, this.delay);
    if (this.maxTimer === undefined) this.maxTimer = setTimeout(() => { void this.flush(); }, this.maxWait);
  }

  private stopTimers(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    if (this.maxTimer !== undefined) clearTimeout(this.maxTimer);
    this.timer = this.maxTimer = undefined;
  }
}

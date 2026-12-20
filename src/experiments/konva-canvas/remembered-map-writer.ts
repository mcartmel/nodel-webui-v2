import type { RememberedGuard } from './remembered-map-adapter';
import { decodeRouteAssignmentKey, decodeRepresentationKey, rememberedExtraTables, rememberedLayoutDelta, type RememberedAssignment, type RememberedCard, type RememberedLayout,
  type RememberedLayoutDelta, type RememberedRoutePreference, type PendingRoutePreference, type RememberedSize, type RememberedRepresentation, type PendingRepresentation } from './remembered-map-model';
import { snapshotRememberedDelta, type RememberedCommit, type RememberedDelta, type RememberedForgetPermit, type RememberedMapStore } from './remembered-map-store';
import type { SessionCamera, SessionCardPosition } from './session-layout';
import type { LayoutArea } from './layout-area';

interface Pending {
  positions: Map<string, SessionCardPosition | null>;
  camera: SessionCamera | null | undefined;
  cards: Map<string, RememberedCard | null>;
  assignments: Map<string, RememberedAssignment | null>;
  routes: Map<string, RememberedRoutePreference | null>;
  pendingRoutes: Map<string, PendingRoutePreference | null>;
  sizes: Map<string, RememberedSize | null>;
  representations: Map<string, RememberedRepresentation | null>;
  pendingRepresentations: Map<string, PendingRepresentation | null>;
  areas: Map<string, LayoutArea | null>;
  saving?: Promise<void>;
}
const empty = (): Pending => ({ positions: new Map(), camera: undefined, cards: new Map(), assignments: new Map(),
  routes: new Map(), pendingRoutes: new Map(), sizes: new Map(), representations: new Map(), pendingRepresentations: new Map(), areas: new Map() });
const hasLayout = (p: Pending) => !!(p.positions.size || p.camera !== undefined || rememberedExtraTables.some(table => p[table].size));
const hasHistory = (p: Pending) => p.cards.size > 0 || p.assignments.size > 0;

const ownerOf = (id: string): string | undefined => decodeRouteAssignmentKey(id)?.ownerKey;

export interface RememberedWriteFlight {
  readonly receipt: string;
  readonly consumed: RememberedLayoutDelta;
  readonly forgottenKey?: string;
}

function makeReceipt(): string | undefined {
  try { return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''); }
  catch { return undefined; } // Never fall back to a predictable cross-tab identity.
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
    private readonly onResult: (result: RememberedCommit, kind: WriteKind, saved?: RememberedLayoutDelta) => void,
    private readonly delay = 350, private readonly maxWait = 1_000,
    readonly source = new RememberedMapSource(),
    private readonly onFlight?: (flight: RememberedWriteFlight | undefined) => void) {}

  get revision(): number { return this.current; }
  get conflicted(): boolean { return this.halted; }
  get needsRetry(): boolean { return this.layoutFailed || this.historyFailed; }

  stage(epoch: RememberedSourceEpoch, delta: RememberedDelta): boolean {
    if (this.lifetime.signal.aborted || this.halted || this.cleared || !this.source.isCurrent(epoch)) return false;
    let owned: RememberedDelta;
    try { owned = snapshotRememberedDelta(delta); }
    catch { this.report({ status: 'failed', warning: { section: 'layout', code: 'invalid' } }, 'layout'); return false; }
    for (const table of ['positions', 'cards', 'assignments', ...rememberedExtraTables] as const) {
      for (const [key, value] of owned[table] ?? []) (this.pending[table] as Map<string, typeof value>).set(key, value);
    }
    if (owned.camera !== undefined) this.pending.camera = owned.camera;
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
  retry(): boolean {
    if (!this.needsRetry || this.lifetime.signal.aborted || this.halted || this.cleared || this.gesture || this.paused || this.barrier) return false;
    this.layoutFailed = this.historyFailed = false;
    void this.flush();
    return true;
  }

  /** Wait for in-flight work and drain the pending batch at invocation, including when
   * another flush starts that same batch. Does not chase later batches or retry a failure.
   * A standalone freeze may let just the detached batch finish while its mount is current. */
  async flush(freezeOwner?: () => boolean): Promise<void> {
    this.stopTimers();
    const target = this.pending;
    // Only a save goes in running: exclusive operations wait for saves, never for
    // public flush callers (which may themselves be waiting on this barrier).
    // On hide, seal the queue synchronously even behind a save. Still wait for
    // barriers to remove superseded edits before a batch can be detached.
    while (target === this.pending && (this.barrier || (this.running && !freezeOwner))) await (this.barrier ?? this.running);
    if (target !== this.pending) return target.saving;
    const previous = this.running;
    if (!this.canWrite(!!previous)) return;
    this.stopTimers();
    const next = this.pending = empty();
    const guard = this.guard(freezeOwner);
    const saving = Promise.resolve(previous).then(() => this.save(target, next, guard)).finally(() => {
      if (this.running !== saving) return;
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
        result = await this.withFlight({ key: permit.key, signal: cancellation.signal,
          check: () => !cancellation.signal.aborted && !this.gesture && !this.paused && permit.check() }, staged,
        guard => this.store.forget(this.current, guard, staged), permit.key);
      } finally { for (const signal of sources) signal.removeEventListener('abort', abort); }
      if (result.status === 'committed') {
        this.source.invalidate();
        const consumed = this.ackLayout(staged);
        const { key } = permit;
        this.pending.positions.delete(key);
        this.pending.sizes.delete(key);
        this.pending.cards.delete(key);
        for (const [id, row] of this.pending.assignments) {
          if (row?.targetKey === key || row?.ownerKey === key || ownerOf(id) === key) this.pending.assignments.delete(id);
        }
        for (const [id, row] of this.pending.routes) {
          if (row?.targetKey === key || row?.ownerKey === key || ownerOf(id) === key) this.pending.routes.delete(id);
        }
        for (const [id, row] of this.pending.pendingRoutes) if (row?.targetKey === key || row?.ownerKey === key) this.pending.pendingRoutes.delete(id);
        for (const [id, row] of this.pending.representations) {
          const owner = row ?? decodeRepresentationKey(id);
          if (owner?.targetKey === key || owner?.ownerKey === key) this.pending.representations.delete(id);
        }
        for (const [id, row] of this.pending.pendingRepresentations) if (row?.targetKey === key || row?.ownerKey === key) this.pending.pendingRepresentations.delete(id);
        this.report(result, 'forget', consumed);
      }
      return result;
    }, true);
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
  mergeLayout(expected: number, imported: RememberedLayout, check = () => true): Promise<RememberedCommit> {
    return this.mergeLayoutDelta(expected, rememberedLayoutDelta(imported), check);
  }

  mergeLayoutDelta(expected: number, delta: RememberedLayoutDelta, check: () => boolean): Promise<RememberedCommit> {
    let layout: RememberedLayoutDelta;
    try { layout = snapshotRememberedDelta(delta); }
    catch { return Promise.resolve({ status: 'failed', warning: { section: 'layout', code: 'invalid' } }); }
    const replacesSceneLayout = layout.positions?.size || layout.camera !== undefined ||
      rememberedExtraTables.some(table => table !== 'areas' && layout[table]?.size);
    return this.exclusive('import', async () => {
      // A stale preview within this writer is not a cross-tab conflict. User can preview again.
      if (expected !== this.current || !check()) return { status: 'obsolete' };
      const staged = this.captureLayout();
      const guard = this.guard();
      const result = await this.withFlight({ ...guard, check: () => guard.check() && check() }, staged,
        active => this.store.mergeLayoutDelta(expected, layout, active, staged));
      if (result.status === 'committed') {
        if (result.revision !== expected && replacesSceneLayout) this.source.invalidate();
        this.report(result, 'import', this.ackLayout(staged));
      }
      return result;
    }, true);
  }

  /** Save a reviewed position batch without staging it or consuming newer jobs.
   * Run after earlier writes, and use their acknowledged CAS revision, not a
   * fresh read that would silently stomp another tab. No history is included. */
  commitPositions(positions: ReadonlyMap<string, SessionCardPosition>, check: () => boolean): Promise<RememberedCommit> {
    return this.commitLayout({ positions }, check);
  }

  commitLayout(delta: RememberedLayoutDelta, check: () => boolean): Promise<RememberedCommit> {
    let layout: RememberedLayoutDelta;
    try { layout = snapshotRememberedDelta(delta); }
    catch { return Promise.resolve({ status: 'failed', warning: { section: 'layout', code: 'invalid' } }); }
    return this.exclusive('batch', async () => {
      if (!check()) return { status: 'obsolete' };
      const staged = this.captureLayout();
      const guard = this.guard();
      const result = await this.withFlight({ ...guard, check: () => guard.check() && check() }, staged,
        active => this.store.commitLayout(this.current, layout, active, staged));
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

  private captureLayout(batch = this.pending) {
    const { positions, camera, routes, pendingRoutes, sizes, representations, pendingRepresentations, areas } = batch;
    return { positions: new Map(positions), ...(camera === undefined ? {} : { camera }),
      ...(routes.size ? { routes: new Map(routes) } : {}), ...(pendingRoutes.size ? { pendingRoutes: new Map(pendingRoutes) } : {}),
      ...(sizes.size ? { sizes: new Map(sizes) } : {}), ...(representations.size ? { representations: new Map(representations) } : {}),
      ...(pendingRepresentations.size ? { pendingRepresentations: new Map(pendingRepresentations) } : {}),
      ...(areas.size ? { areas: new Map(areas) } : {}) };
  }

  private ackLayout(saved: ReturnType<RememberedMapWriter['captureLayout']>) {
    // Stage clones each value. An unrelated change arriving during IDB survives.
    const ack = <T>(queued: Map<string, T>, captured: ReadonlyMap<string, T> | undefined) => {
      const consumed = new Map<string, T>();
      for (const [key, value] of captured ?? []) if (queued.get(key) === value) { consumed.set(key, value); queued.delete(key); }
      return consumed;
    };
    const positions = ack(this.pending.positions, saved.positions);
    const routes = ack(this.pending.routes, saved.routes), pendingRoutes = ack(this.pending.pendingRoutes, saved.pendingRoutes);
    const sizes = ack(this.pending.sizes, saved.sizes);
    const representations = ack(this.pending.representations, saved.representations);
    const pendingRepresentations = ack(this.pending.pendingRepresentations, saved.pendingRepresentations);
    const areas = ack(this.pending.areas, saved.areas);
    const camera = this.pending.camera === saved.camera ? saved.camera : undefined;
    if (camera !== undefined) this.pending.camera = undefined;
    this.layoutFailed = false;
    return { positions, ...(camera === undefined ? {} : { camera }), ...(routes.size ? { routes } : {}),
      ...(pendingRoutes.size ? { pendingRoutes } : {}), ...(sizes.size ? { sizes } : {}),
      ...(representations.size ? { representations } : {}), ...(pendingRepresentations.size ? { pendingRepresentations } : {}),
      ...(areas.size ? { areas } : {}) };
  }

  private async withFlight<G extends RememberedGuard>(guard: G, consumed: RememberedLayoutDelta,
    write: (active: G) => Promise<RememberedCommit>, forgottenKey?: string): Promise<RememberedCommit> {
    const receipt = this.onFlight && makeReceipt();
    if (!receipt) return write(guard);
    this.onFlight?.({ receipt, consumed, ...(forgottenKey ? { forgottenKey } : {}) });
    try { return await write({ ...guard, receipt }); }
    finally { this.onFlight?.(undefined); }
  }

  private guard(freezeOwner?: () => boolean): RememberedGuard {
    const { signal } = this.lifetime;
    const epoch = this.source.capture();
    return { signal, check: () => !signal.aborted && !this.gesture && this.source.isCurrent(epoch) &&
      (freezeOwner ? freezeOwner() : !this.paused) };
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

  private async save(batch: Pending, next: Pending, guard: RememberedGuard): Promise<void> {
    if (this.halted || this.lifetime.signal.aborted) return;
    // Layout persists first and independently, so a history limit/corruption cannot drop pins.
    if (!this.layoutFailed && hasLayout(batch)) {
      const delta = this.captureLayout(batch);
      const result = await this.withFlight(guard, delta, active => this.store.commit(this.current, delta, active));
      this.layoutFailed = result.status === 'failed';
      this.report(result, 'layout', result.status === 'committed' ? delta : undefined);
      if (result.status === 'committed') {
        batch.positions.clear(); batch.camera = undefined;
        for (const table of rememberedExtraTables) batch[table].clear();
      }
    }
    if (!this.historyFailed && !this.halted && hasHistory(batch) && guard.check()) {
      const result = await this.withFlight(guard, {}, active => this.store.commit(this.current, { cards: batch.cards, assignments: batch.assignments }, active));
      this.historyFailed = result.status === 'failed';
      this.report(result, 'history');
      if (result.status === 'committed') { batch.cards.clear(); batch.assignments.clear(); }
    }
    if (this.lifetime.signal.aborted) return;
    // An obsolete save hands its rows to its immediate successor (possibly the
    // sealed hide batch), never past a newer edit for the same identity.
    if (next.camera === undefined) next.camera = batch.camera;
    for (const table of ['positions', 'cards', 'assignments', ...rememberedExtraTables] as const) {
      for (const [key, value] of batch[table]) if (!next[table].has(key)) (next[table] as Map<string, typeof value>).set(key, value);
    }
  }

  private report(result: RememberedCommit, kind: WriteKind, saved?: RememberedLayoutDelta): void {
    if (result.status === 'committed') this.current = result.revision;
    if (result.status === 'conflict') this.halted = true;
    if (!this.lifetime.signal.aborted) {
      try { this.onResult(result, kind, saved); } catch { /* A warning callback must not interrupt durable/lifecycle bookkeeping. */ }
    }
  }

  private canWrite(awaitingPrevious = false): boolean {
    return !this.lifetime.signal.aborted && !this.halted && !this.cleared && !this.gesture && !this.paused && !this.barrier &&
      (awaitingPrevious || (!this.layoutFailed && hasLayout(this.pending)) || (!this.historyFailed && hasHistory(this.pending)));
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

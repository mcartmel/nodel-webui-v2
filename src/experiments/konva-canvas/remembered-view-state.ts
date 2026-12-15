import { createIndexedDbRememberedAdapter } from './remembered-map-adapter';
import { isRememberedKey, legacyRememberedReader, rememberedMapScope } from './remembered-map-model';
import { previewCacheFromRead, RememberedMapStore, type RememberedCommit, type RememberedDelta, type RememberedWarning } from './remembered-map-store';
import { RememberedMapSource, RememberedMapWriter } from './remembered-map-writer';
import type { RememberedHistoryWarning, RememberedLayout } from './remembered-map-model';
import type { SessionCamera, SessionCardPosition } from './session-layout';
import { fitsRememberedEditJournal, RememberedEditJournal } from './remembered-edit-journal';

const samePosition = (a: SessionCardPosition | undefined, b: SessionCardPosition) => a?.x === b.x && a.y === b.y && a.pinned === b.pinned;
const sameCamera = (a: SessionCamera | undefined, b: SessionCamera) => a?.cx === b.cx && a.cy === b.cy && a.scale === b.scale;

/** One real-page generation. Scene state is retained for layout-only export even on storage failure. */
export class RememberedViewState {
  readonly pending = new Map<string, SessionCardPosition>();
  readonly positions = new Map<string, SessionCardPosition>();
  private readonly source = new RememberedMapSource();
  private readonly journal = new RememberedEditJournal();
  private readonly edits = new Map<string, SessionCardPosition>();
  // Explicit Undo coordinates whose pre-move pin still belongs to the unread baseline.
  // Never pass these provisional rows to the writer or reload journal.
  private readonly awaitingPin = new Map<string, SessionCardPosition>();
  private cameraEdit: SessionCamera | undefined;
  private cleared = false;
  private buffered: RememberedDelta[] = [];
  private writer: RememberedMapWriter | undefined;
  private ready = false;
  private resolveRead: (() => void) | undefined;
  private readonly initialRead = new Promise<void>(resolve => { this.resolveRead = resolve; });
  private gesture = false;
  private paused = false;
  private disposed = false;
  private layoutInvalid = false;
  private temporary = false;
  private readonly warnings = new Map<string, string>();
  private changed: (() => void) | undefined;
  private layoutLoaded: ((mountedPins: ReadonlyMap<string, boolean>, previousPin: ((key: string) => boolean | undefined) | undefined) => void) | undefined;
  private revision = 0;
  camera: SessionCamera | undefined;

  get message() { return [...this.warnings.values()].join(' '); }
  get version() { return this.revision; }
  get loading() { return !this.ready; }
  get conflicted() { return this.writer?.conflicted === true; }
  get temporaryLayout() { return this.temporary; }
  get retired() { return this.disposed || this.cleared; }
  get canWrite() { return this.writer !== undefined && !this.writer.conflicted && !this.retired && !this.temporary; }
  get canImport() { return this.canWrite && !this.layoutInvalid && !this.paused; }
  onChange(callback: () => void) { this.changed = callback; }
  onLayoutLoaded(callback: NonNullable<RememberedViewState['layoutLoaded']>) { this.layoutLoaded = callback; }
  waitForRead(): Promise<void> { return this.initialRead; }

  /** The previous pin of a first live-first edit is unknown until the durable baseline arrives. */
  awaitingInitialPin(key: string): boolean { return !this.ready && !this.edits.has(key); }

  async read(signal: AbortSignal) {
    try {
      const scope = rememberedMapScope(window.location.pathname);
      const store = new RememberedMapStore(scope, createIndexedDbRememberedAdapter(), legacyRememberedReader(scope, () => window.sessionStorage));
      const read = await store.read(signal);
      if (signal.aborted || this.disposed) return;
      this.layoutInvalid = read.warnings.some(({ section }) => section === 'layout');
      for (const warning of read.warnings) this.warn(warning);
      if (read.revision !== undefined) {
        this.writer = new RememberedMapWriter(store, read.revision, (result, kind, delta) => this.report(result, kind, delta), 350, 1000, this.source);
        this.writer.setGestureActive(this.gesture);
        this.writer.setPaused(this.paused);
      }
      const recovered = read.revision !== undefined && !this.layoutInvalid ? this.journal.recover(read.revision) : undefined;
      const previousPin = read.revision === undefined || this.layoutInvalid ? undefined :
        (key: string) => recovered?.cards.get(key)?.pinned ?? read.layout?.cards.get(key)?.pinned;
      if (previousPin) for (const [key, position] of this.awaitingPin) {
        this.edits.set(key, { ...position, pinned: previousPin(key) ?? position.pinned });
      }
      this.awaitingPin.clear();
      for (const [key, value] of recovered?.cards ?? []) if (!this.edits.has(key)) this.edits.set(key, value);
      this.cameraEdit ??= recovered?.camera;
      // Readback is a durable baseline, not a command to move already mounted shapes.
      const saved = new Map([...(read.layout?.cards ?? []), ...this.edits]);
      const savedCamera = this.cameraEdit ?? read.layout?.camera;
      const mountedPins = new Map<string, boolean>();
      for (const [key, value] of saved) {
        const mounted = this.positions.get(key);
        if (!mounted) this.pending.set(key, value);
        else if (mounted.pinned !== value.pinned) {
          // Pins can be reconciled without restoring stale coordinates. The
          // merged row above already gives settled operator edits precedence.
          this.positions.set(key, { ...mounted, pinned: value.pinned });
          mountedPins.set(key, value.pinned);
        }
      }
      this.camera ??= savedCamera;
      const buffered = this.buffered;
      this.buffered = [];
      this.ready = true;
      this.revision++;
      this.layoutLoaded?.(mountedPins, previousPin);
      const positions = new Map(this.edits);
      for (const [key, point] of this.positions) if (!saved.has(key)) positions.set(key, point);
      const camera = this.cameraEdit ?? (savedCamera === undefined ? this.camera : undefined);
      this.checkpoint();
      if (!this.layoutInvalid) this.stage({ positions, ...(camera ? { camera } : {}) });
      for (const delta of buffered) this.writer?.stage(this.source.capture(), delta);
      this.changed?.();
      return previewCacheFromRead({ ...read, ...(read.layout || saved.size || savedCamera ? {
        layout: { cards: saved, ...(savedCamera ? { camera: savedCamera } : {}) }
      } : {}) });
    } catch {
      if (!signal.aborted && !this.disposed) this.warn({ section: 'storage', code: 'unavailable' });
      this.ready = true;
      this.buffered = [];
      this.changed?.();
      return;
    } finally { this.resolveRead?.(); }
  }

  stage(delta: RememberedDelta): void {
    if (!delta.positions?.size && !delta.cards?.size && !delta.assignments?.size && delta.camera === undefined) return;
    if (!this.ready) this.buffered.push(delta);
    else this.writer?.stage(this.source.capture(), delta);
  }

  placed(key: string, position: SessionCardPosition, operator = false): void {
    if (this.cleared) return;
    if (!isRememberedKey(key)) return;
    const saved = this.pending.get(key);
    this.pending.delete(key);
    const before = this.positions.get(key);
    const superseded = operator && this.awaitingPin.delete(key);
    if (samePosition(before, position) && !superseded) return;
    this.positions.set(key, position);
    this.revision++;
    if (operator && !this.temporary) this.edits.set(key, position);
    // Identical restores (including adjusted automatic placements of saved rows)
    // are not layout edits. Provisional positions wait for the readback baseline.
    if (this.ready && !this.layoutInvalid && !this.temporary && (operator || !saved)) this.stage({ positions: new Map([[key, position]]) });
  }

  setCamera(value: SessionCamera, operator = false): void {
    if (this.cleared || sameCamera(this.camera, value)) return;
    this.camera = value;
    this.revision++;
    if (operator && !this.temporary) this.cameraEdit = value;
    if (this.ready && !this.layoutInvalid && !this.temporary) this.stage({ camera: value });
  }

  operatorSettled(): void { this.checkpoint(); }

  /** Publish a settled scene edit as one revision, delta and journal checkpoint. Late
   * readback overlays `edits` on the durable baseline, never a live drag preview. */
  operatorPositionsSettled(positions: ReadonlyMap<string, SessionCardPosition>, unresolvedPins?: ReadonlySet<string>): void {
    if (this.retired) return;
    const changed = new Map<string, SessionCardPosition>();
    for (const [key, position] of positions) {
      if (!isRememberedKey(key)) continue;
      this.pending.delete(key);
      this.positions.set(key, position);
      if (this.temporary) continue;
      if (unresolvedPins?.has(key)) {
        this.awaitingPin.set(key, position);
        this.edits.delete(key);
      } else {
        this.awaitingPin.delete(key);
        this.edits.set(key, position);
        changed.set(key, position);
      }
    }
    if (!positions.size) return;
    this.revision++;
    if (this.ready && !this.layoutInvalid) this.stage({ positions: changed });
    this.checkpoint();
  }

  needsPositionTransaction(positions: ReadonlyMap<string, SessionCardPosition>): boolean {
    if (this.temporary || this.retired) return false;
    return !fitsRememberedEditJournal(this.writer?.revision ?? 0, {
      cards: new Map([...this.edits, ...positions]), ...(this.cameraEdit ? { camera: this.cameraEdit } : {})
    });
  }

  /** Review is owned by the renderer. A failure never installs staged geometry. */
  async commitPositions(positions: ReadonlyMap<string, SessionCardPosition>, check: () => boolean): Promise<RememberedCommit> {
    if (this.loading || this.paused || this.gesture || this.retired || !check()) return { status: 'obsolete' };
    if (this.conflicted) return { status: 'conflict' };
    if (!this.canWrite || !this.writer || this.layoutInvalid) return { status: 'failed', warning: {
      section: this.layoutInvalid ? 'layout' : 'storage', code: this.layoutInvalid ? 'invalid' : 'unavailable'
    } };
    return this.writer.commitPositions(positions, check);
  }

  /** Publish only after the scene lease confirms this generation is still live. */
  publishPositions(positions: ReadonlyMap<string, SessionCardPosition>, temporary: boolean): void {
    if (this.retired) return;
    if (temporary) {
      // Older independent queued edits may still finish. This geometry and any
      // derived camera/placement must never be added to their durable batch.
      this.temporary = true;
    }
    for (const [key, point] of positions) {
      this.pending.delete(key);
      this.positions.set(key, point);
    }
    this.revision++;
    this.changed?.();
  }

  snapshot(): RememberedLayout {
    const copy = new Map<string, SessionCardPosition>();
    for (const source of [this.pending, this.positions]) for (const [key, position] of source) copy.set(key, { ...position });
    return { cards: copy, ...(this.camera ? { camera: { ...this.camera } } : {}) };
  }

  async apply(expected: number, layout: RememberedLayout): Promise<RememberedCommit> {
    const writer = this.writer;
    if (!writer || !this.canImport || expected !== this.revision) return { status: 'obsolete' };
    const unacked = this.stageUnacked(writer);
    const result = await writer.mergeLayout(writer.revision, layout);
    if (result.status === 'committed') {
      this.ackUnchanged(unacked);
      for (const [key, value] of layout.cards) {
        this.edits.delete(key);
        if (this.positions.has(key)) this.positions.set(key, value);
        else this.pending.set(key, value);
      }
      if (layout.camera) { this.camera = layout.camera; this.cameraEdit = undefined; }
      this.revision++;
      this.checkpoint();
    }
    return result;
  }

  async forget(permit: Parameters<RememberedMapWriter['forget']>[0]): Promise<RememberedCommit> {
    const writer = this.writer;
    if (!writer || !this.canWrite) return { status: 'obsolete' };
    const unacked = this.stageUnacked(writer);
    const result = await writer.forget(permit);
    if (result.status === 'committed') {
      this.ackUnchanged(unacked);
      this.pending.delete(permit.key);
      this.positions.delete(permit.key);
      this.edits.delete(permit.key);
      this.revision++;
      this.checkpoint();
    }
    return result;
  }

  async clear(): Promise<RememberedCommit> {
    if (!this.canWrite) return { status: 'obsolete' };
    const result = await this.writer?.clear() ?? { status: 'obsolete' };
    if (result.status === 'committed') {
      this.pending.clear();
      this.positions.clear();
      this.camera = undefined;
      this.cleared = true;
      this.revision++;
    }
    return result;
  }
  setGesture(value: boolean) { this.gesture = value; this.writer?.setGestureActive(value); }
  setFrozen(value: boolean) { this.paused = value; this.writer?.setPaused(value); }
  flush() { void this.writer?.flush(); }
  dispose() { this.disposed = true; this.resolveRead?.(); this.writer?.dispose(); this.buffered = []; this.changed = undefined; this.layoutLoaded = undefined; }

  warn(warning: RememberedWarning | RememberedHistoryWarning): void {
    const { section, code } = warning;
    const label = section === 'observations' ? 'Saved history' : section === 'layout' ? 'Saved layout' : section === 'migration' ? 'Previous tab layout migration' : 'Saved map storage';
    const message = code === 'conflict' ? `${label} changed in another page. Reload before saving; export this layout first if needed.`
      : code === 'incomplete-history' ? 'Some discoveries could not be retained in saved history.'
        : `${label}: ${code === 'limit' ? 'limit reached' : code}. The live canvas remains available; you can export its layout.`;
    const key = `${section}:${code}`;
    if (this.warnings.has(key)) return;
    this.warnings.set(key, message);
    this.changed?.();
  }

  private checkpoint() {
    if (!this.writer || this.writer.conflicted || this.retired || this.layoutInvalid) return;
    const result = this.journal.checkpoint(this.writer.revision, { cards: this.edits, ...(this.cameraEdit ? { camera: this.cameraEdit } : {}) });
    if (result !== 'protected') {
      void this.writer.flush();
      const warning = result === 'oversized' ? 'Recent edits exceed the temporary reload limit. Keep this page open until the save completes.'
        : 'Temporary reload storage is unavailable. Keep this page open until the save completes.';
      if (this.warnings.get('layout:journal') !== warning) {
        this.warnings.set('layout:journal', warning);
        this.changed?.();
      }
    } else if (this.warnings.delete('layout:journal')) this.changed?.();
  }

  /** The journal tracks unacknowledged operator intent independently of the
   * debounce queue. Include it in the barrier CAS even after a failed save. */
  private stageUnacked(writer: RememberedMapWriter): RememberedDelta {
    const delta = { positions: new Map(this.edits), ...(this.cameraEdit ? { camera: this.cameraEdit } : {}) };
    writer.stage(this.source.capture(), delta);
    return delta;
  }

  private ackUnchanged(delta: RememberedDelta) {
    for (const [key, value] of delta.positions ?? []) if (value && samePosition(this.edits.get(key), value)) this.edits.delete(key);
    if (delta.camera && sameCamera(this.cameraEdit, delta.camera)) this.cameraEdit = undefined;
  }

  private report(result: RememberedCommit, kind?: string, delta?: RememberedDelta) {
    if (result.status === 'committed') {
      // For a replacement batch, delta describes consumed queued intent, not
      // the final rows. Remove that intent before rebasing the reload journal.
      if (delta) this.ackUnchanged(delta);
      if (kind === 'clear') {
        this.edits.clear();
        this.cameraEdit = undefined;
        this.journal.clear();
      } else if (kind === 'layout' || kind === 'history' || kind === 'batch') this.checkpoint();
      if ((kind === 'layout' || kind === 'batch' || kind === 'import') && this.warnings.delete('layout:save')) this.changed?.();
      // Barrier methods discard overlapped edits and checkpoint against the new revision below their await.
    } else if (result.status === 'conflict') {
      this.journal.clear();
      this.warn({ section: 'storage', code: 'conflict' });
    }
    else if (result.status === 'failed') {
      if (kind === 'batch') return; // The active dialog reports an uncommitted operation, not a dirty layout.
      if (kind === 'layout' || kind === 'import') {
        this.warnings.set('layout:save', `Layout not saved (${result.warning.code === 'limit' ? 'durable limit reached' : result.warning.code}). You can export the current layout.`);
        this.changed?.();
      } else this.warn(result.warning);
    }
  }
}

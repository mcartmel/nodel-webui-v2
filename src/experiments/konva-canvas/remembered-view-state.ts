import { createIndexedDbRememberedAdapter, rememberedRowBytes, type RememberedAdapter } from './remembered-map-adapter';
import { isRememberedKey, rememberedExtraTables, rememberedLayoutDelta,
  rememberedMapScope, REMEMBERED_MAP_LIMITS, sameRememberedRow, type PendingRoutePreference,
  type RememberedRepresentation, type PendingRepresentation,
  type RememberedHistoryWarning, type RememberedLayout, type RememberedLayoutDelta, type RememberedRoutePreference, type RememberedSize } from './remembered-map-model';
import { previewCacheFromRead, RememberedMapStore, singleRememberedForgetPermit, snapshotRememberedDelta, snapshotRememberedForgetPermit,
  touchesForgottenKey, type RememberedCommit, type RememberedDelta, type RememberedForgetManyPermit, type RememberedForgetPermit,
  type RememberedWarning } from './remembered-map-store';
import { RememberedMapSource, RememberedMapWriter, type RememberedSourceEpoch, type RememberedWriteFlight } from './remembered-map-writer';
import type { SessionCamera, SessionCardPosition } from './session-layout';
import { fitsRememberedLayoutJournal, RememberedEditJournal } from './remembered-edit-journal';
import type { LayoutArea } from './layout-area';

const samePosition = (a: SessionCardPosition | undefined, b: SessionCardPosition) => a?.x === b.x && a.y === b.y && a.pinned === b.pinned;
const sameCamera = (a: SessionCamera | undefined, b: SessionCamera) => a?.cx === b.cx && a.cy === b.cy && a.scale === b.scale;
const applyRows = <T>(target: Map<string, T>, rows: ReadonlyMap<string, T | null> | undefined) => {
  for (const [key, row] of rows ?? []) {
    if (row === null) target.delete(key);
    else target.set(key, row);
  }
};
const preserve = <T>(target: Map<string, T>, recovered: ReadonlyMap<string, T> | undefined) => {
  for (const [key, row] of recovered ?? []) if (!target.has(key)) target.set(key, row);
};
const hasLayoutDelta = (delta: RememberedLayoutDelta) => delta.positions?.size || delta.camera !== undefined ||
  rememberedExtraTables.some(table => delta[table]?.size);
type ExtraRows = { routes: RememberedRoutePreference; pendingRoutes: PendingRoutePreference; sizes: RememberedSize;
  representations: RememberedRepresentation; pendingRepresentations: PendingRepresentation; areas: LayoutArea };
type ExtraMaps = { [K in keyof ExtraRows]?: ReadonlyMap<string, ExtraRows[K]> };
type ExtraPatches = { [K in keyof ExtraRows]?: ReadonlyMap<string, ExtraRows[K] | null> };
const extras = <Nullable extends null = never>(): { [K in keyof ExtraRows]: Map<string, ExtraRows[K] | Nullable> } =>
  ({ routes: new Map(), pendingRoutes: new Map(), sizes: new Map(), representations: new Map(), pendingRepresentations: new Map(), areas: new Map() });

function fitsAreas(saved: ReadonlyMap<string, LayoutArea> | undefined, patch: NonNullable<RememberedLayoutDelta['areas']>): boolean {
  const merged = new Map(saved);
  applyRows(merged, patch);
  if (merged.size > REMEMBERED_MAP_LIMITS.areas) return false;
  let bytes = 0;
  for (const [id, row] of merged) bytes += rememberedRowBytes(id, JSON.stringify(row));
  return bytes <= REMEMBERED_MAP_LIMITS.areaBytes;
}

/** One real-page generation. Scene state is retained for layout-only export even on storage failure. */
export class RememberedViewState {
  readonly pending = new Map<string, SessionCardPosition>();
  readonly positions = new Map<string, SessionCardPosition>();
  private readonly source = new RememberedMapSource();
  private readonly journal = new RememberedEditJournal();
  private readonly edits = new Map<string, SessionCardPosition | null>();
  private readonly durablePlacements = new Set<string>();
  private readonly extra = extras();
  private readonly extraEdits = extras<null>();
  private flight: RememberedWriteFlight | undefined;
  // Explicit Undo coordinates whose pre-move pin still belongs to the unread baseline.
  // Never pass these provisional rows to the writer or reload journal.
  private readonly awaitingPin = new Map<string, SessionCardPosition>();
  private cameraEdit: SessionCamera | null | undefined;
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
  private readonly historyWarnings = new Map<string, RememberedHistoryWarning>();
  private changed: (() => void) | undefined;
  private layoutLoaded: ((mountedPins: ReadonlyMap<string, boolean>, previousPin: ((key: string) => boolean | undefined) | undefined) => void) | undefined;
  private revision = 0;
  camera: SessionCamera | undefined;

  get message() { return [...this.warnings.values()].join(' '); }
  get incompleteHistoryWarnings(): readonly RememberedHistoryWarning[] { return [...this.historyWarnings.values()]; }
  get version() { return this.revision; }
  get loading() { return !this.ready; }
  get conflicted() { return this.writer?.conflicted === true; }
  get temporaryLayout() { return this.temporary; }
  get retired() { return this.disposed || this.cleared; }
  get canWrite() { return this.writer !== undefined && !this.writer.conflicted && !this.retired && !this.temporary; }
  get canImport() { return this.canWrite && !this.layoutInvalid && !this.paused; }
  get canRetry() { return this.canWrite && !this.layoutInvalid && !this.paused && this.writer?.needsRetry === true; }
  get sizes(): ReadonlyMap<string, RememberedSize> { return this.extra.sizes; }
  get areas(): ReadonlyMap<string, LayoutArea> { return this.extra.areas; }
  footprintPreference(key: string): RememberedSize { return this.sizes.get(key) ?? { mode: 'auto' }; }
  captureSource(): RememberedSourceEpoch { return this.source.capture(); }
  onChange(callback: () => void) { this.changed = callback; }
  onLayoutLoaded(callback: NonNullable<RememberedViewState['layoutLoaded']>) { this.layoutLoaded = callback; }
  waitForRead(): Promise<void> { return this.initialRead; }

  /** The previous pin of a first live-first edit is unknown until the durable baseline arrives. */
  awaitingInitialPin(key: string): boolean { return !this.ready && !this.edits.has(key); }

  async read(signal: AbortSignal, adapter?: RememberedAdapter) {
    try {
      const scope = rememberedMapScope(window.location.pathname);
      const store = new RememberedMapStore(scope, adapter ?? createIndexedDbRememberedAdapter());
      const read = await store.read(signal);
      if (signal.aborted || this.disposed) return;
      this.layoutInvalid = read.warnings.some(({ section }) => section === 'layout');
      for (const warning of read.warnings) this.warn(warning);
      if (read.revision !== undefined) {
        this.writer = new RememberedMapWriter(store, read.revision, (result, kind, delta) => this.report(result, kind, delta), 350, 1000, this.source,
          flight => {
            this.flight = flight;
            if (flight && (flight.forgottenKeys || this.hasUnconsumed(flight.consumed))) this.checkpoint();
          });
        this.writer.setGestureActive(this.gesture);
        this.writer.setPaused(this.paused);
      }
      let recovered = read.revision !== undefined && !this.layoutInvalid ? this.journal.recoverDelta(read.revision, read.receipt) : undefined;
      if (recovered?.areas?.size && (read.warnings.some(({ section }) => section === 'areas') || !fitsAreas(read.layout?.areas, recovered.areas))) {
        const { areas: rejectedAreas, ...rest } = recovered;
        void rejectedAreas;
        recovered = rest;
        this.warn({ section: 'areas', code: 'invalid' });
      }
      const previousPin = read.revision === undefined || this.layoutInvalid ? undefined :
        (key: string) => recovered?.positions?.has(key) ? recovered.positions.get(key)?.pinned : read.layout?.cards.get(key)?.pinned;
      if (previousPin) for (const [key, position] of this.awaitingPin) {
        this.edits.set(key, { ...position, pinned: previousPin(key) ?? position.pinned });
      }
      this.awaitingPin.clear();
      preserve(this.edits, recovered?.positions);
      if (this.cameraEdit === undefined) this.cameraEdit = recovered?.camera;
      const loadExtra = <K extends keyof ExtraRows>(table: K) => {
        const durable = (read.layout as ExtraMaps | undefined)?.[table];
        const replay = (recovered as ExtraPatches | undefined)?.[table];
        preserve<ExtraRows[K] | null>(this.extraEdits[table], replay);
        preserve<ExtraRows[K]>(this.extra[table], durable);
        applyRows<ExtraRows[K]>(this.extra[table], this.extraEdits[table]);
      };
      for (const table of rememberedExtraTables) loadExtra(table);
      for (const key of read.layout?.cards.keys() ?? []) this.durablePlacements.add(key);
      // Readback is a durable baseline, not a command to move already mounted shapes.
      const saved = new Map(read.layout?.cards);
      applyRows(saved, this.edits);
      const savedCamera = this.cameraEdit === undefined ? read.layout?.camera : this.cameraEdit ?? undefined;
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
      for (const [key, point] of this.positions) if (!saved.has(key) && !positions.has(key)) positions.set(key, point);
      const camera = this.cameraEdit === undefined ? (savedCamera === undefined ? this.camera : undefined) : this.cameraEdit;
      this.checkpoint();
      if (!this.layoutInvalid) this.stage({ ...this.unacked(), positions, ...(camera !== undefined ? { camera } : {}) });
      for (const delta of buffered) this.writer?.stage(this.source.capture(), delta);
      this.changed?.();
      return previewCacheFromRead({ ...read, ...(read.layout || saved.size || savedCamera || rememberedExtraTables.some(table => this.extra[table].size) ? {
        layout: { ...this.snapshot(), cards: saved, ...(savedCamera ? { camera: savedCamera } : {}) }
      } : {}) });
    } catch {
      if (!signal.aborted && !this.disposed) this.warn({ section: 'storage', code: 'unavailable' });
      this.ready = true;
      this.buffered = [];
      this.changed?.();
      return;
    } finally { this.resolveRead?.(); }
  }

  stage(delta: RememberedDelta, epoch = this.source.capture()): void {
    if (this.retired || !this.source.isCurrent(epoch) || (!hasLayoutDelta(delta) && !delta.cards?.size && !delta.assignments?.size)) return;
    if (!this.ready) this.buffered.push(snapshotRememberedDelta(delta));
    else this.writer?.stage(epoch, delta);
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
    this.operatorLayoutSettled({ positions: new Map([...positions].filter(([key]) => isRememberedKey(key))) }, unresolvedPins);
  }

  operatorLayoutSettled(input: RememberedLayoutDelta, unresolvedPins?: ReadonlySet<string>, expected = this.revision): boolean {
    if (this.retired || expected !== this.revision) return false;
    const delta = this.ownLayout(input);
    if (!delta) return false;
    if (!hasLayoutDelta(delta)) return true;
    if (delta.areas?.size && (this.loading || !fitsAreas(this.areas, delta.areas))) return false;
    if (this.needsLayoutTransaction(delta)) return false;
    const { positions, camera } = delta;
    const changed = new Map<string, SessionCardPosition>();
    for (const [key, position] of positions ?? []) {
      this.pending.delete(key);
      if (position) this.positions.set(key, position);
      else this.positions.delete(key);
      if (this.temporary) continue;
      if (position && unresolvedPins?.has(key)) {
        this.awaitingPin.set(key, position);
        this.edits.delete(key);
      } else {
        this.awaitingPin.delete(key);
        this.edits.set(key, position);
        if (position) changed.set(key, position);
      }
    }
    if (camera !== undefined) {
      this.camera = camera ?? undefined;
      if (!this.temporary) this.cameraEdit = camera;
    }
    this.applyExtra(delta, !this.temporary);
    this.revision++;
    if (this.ready && !this.layoutInvalid && !this.temporary) {
      const staged = new Map<string, SessionCardPosition | null>(changed);
      for (const [key, value] of positions ?? []) if (value === null) staged.set(key, null);
      this.stage(this.withPlacementDependencies({ ...delta, positions: staged }));
    }
    this.checkpoint();
    return true;
  }

  needsPositionTransaction(positions: ReadonlyMap<string, SessionCardPosition>): boolean {
    return this.needsLayoutTransaction({ positions });
  }

  needsLayoutTransaction(delta: RememberedLayoutDelta): boolean {
    if (this.temporary || this.retired) return false;
    // These annotations have no live-first placement dependencies; save before
    // exposing an accepted edit, including on a same-document hosted remount.
    if (delta.areas?.size) return true;
    const camera = delta.camera === undefined ? this.cameraEdit : delta.camera;
    const edits = this.withPlacementDependencies({
      positions: new Map([...this.edits, ...(delta.positions ?? [])]), ...(camera === undefined ? {} : { camera }),
      routes: new Map([...this.extraEdits.routes, ...(delta.routes ?? [])]),
      pendingRoutes: new Map([...this.extraEdits.pendingRoutes, ...(delta.pendingRoutes ?? [])]),
      representations: new Map([...this.extraEdits.representations, ...(delta.representations ?? [])]),
      pendingRepresentations: new Map([...this.extraEdits.pendingRepresentations, ...(delta.pendingRepresentations ?? [])]),
      sizes: new Map([...this.extraEdits.sizes, ...(delta.sizes ?? [])]),
      areas: this.extraEdits.areas
    });
    const revision = this.writer?.revision ?? 0;
    return !fitsRememberedLayoutJournal(revision, edits) || (this.flight !== undefined && !fitsRememberedLayoutJournal(revision, edits, this.flight));
  }

  /** Review is owned by the renderer. A failure never installs staged geometry. */
  commitPositions(positions: ReadonlyMap<string, SessionCardPosition>, check: () => boolean): Promise<RememberedCommit> {
    return this.commitLayout({ positions }, check);
  }

  async commitLayout(delta: RememberedLayoutDelta, check: () => boolean): Promise<RememberedCommit> {
    if (this.loading || this.paused || this.gesture || this.retired || !check()) return { status: 'obsolete' };
    if (this.conflicted) return { status: 'conflict' };
    if (!this.canWrite || !this.writer || this.layoutInvalid) return { status: 'failed', warning: {
      section: this.layoutInvalid ? 'layout' : 'storage', code: this.layoutInvalid ? 'invalid' : 'unavailable'
    } };
    const write = this.withPlacementDependencies(delta);
    const result = await this.writer.commitLayout(write, check);
    if (result.status === 'committed') { this.noteDurablePlacements(write); this.checkpoint(); }
    return result;
  }

  /** Publish only after the scene lease confirms this generation is still live. */
  publishPositions(positions: ReadonlyMap<string, SessionCardPosition>, temporary: boolean): void {
    this.publishLayout({ positions }, temporary);
  }

  /** Temporary recovery skips IndexedDB, not layout validation. */
  validateTemporaryLayout(input: RememberedLayoutDelta) {
    const prepared = this.preparePublication(input);
    return prepared.status === 'ready' ? { status: 'temporary' } as const : prepared;
  }

  private preparePublication(input: RememberedLayoutDelta) {
    if (this.retired || (this.loading && input.areas?.size)) return { status: 'obsolete' } as const;
    const delta = this.ownLayout(input);
    if (!delta) return { status: 'failed', warning: { section: input.areas?.size ? 'areas' : 'layout', code: 'invalid' } } as const;
    if (delta.areas?.size && !fitsAreas(this.areas, delta.areas)) return { status: 'failed', warning: { section: 'areas', code: 'limit' } } as const;
    return { status: 'ready', delta } as const;
  }

  publishLayout(input: RememberedLayoutDelta, temporary: boolean) {
    const prepared = this.preparePublication(input);
    if (prepared.status !== 'ready') return prepared;
    const { delta } = prepared;
    if (temporary) {
      // Older independent queued edits may still finish. This geometry and any
      // derived camera/placement must never be added to their durable batch.
      this.temporary = true;
    }
    for (const [key, point] of delta.positions ?? []) {
      this.pending.delete(key);
      if (point) this.positions.set(key, point);
      else this.positions.delete(key);
    }
    this.applyExtra(delta, false);
    if (delta.camera !== undefined) this.camera = delta.camera ?? undefined;
    this.revision++;
    this.changed?.();
    return { status: 'published' } as const;
  }

  snapshot(): RememberedLayout {
    const copy = new Map<string, SessionCardPosition>();
    for (const source of [this.pending, this.positions]) for (const [key, position] of source) copy.set(key, { ...position });
    const { areas, ...extra } = this.extra;
    const { routes, pendingRoutes, sizes, representations, pendingRepresentations } = snapshotRememberedDelta(extra);
    // The snapshot above only copies non-null values from the scene maps.
    return { cards: copy, ...(this.camera ? { camera: { ...this.camera } } : {}),
      ...(routes?.size ? { routes: routes as ReadonlyMap<string, RememberedRoutePreference> } : {}),
      ...(pendingRoutes?.size ? { pendingRoutes: pendingRoutes as ReadonlyMap<string, PendingRoutePreference> } : {}),
      ...(representations?.size ? { representations: representations as ReadonlyMap<string, RememberedRepresentation> } : {}),
      ...(pendingRepresentations?.size ? { pendingRepresentations: pendingRepresentations as ReadonlyMap<string, PendingRepresentation> } : {}),
      ...(sizes?.size ? { sizes: sizes as ReadonlyMap<string, RememberedSize> } : {}),
      ...(areas.size ? { areas: new Map(areas) } : {}) };
  }

  async apply(expected: number, layout: RememberedLayout, check = () => true): Promise<RememberedCommit> {
    const writer = this.writer;
    if (!writer || !this.canImport || expected !== this.revision) return { status: 'obsolete' };
    const delta = this.ownLayout(rememberedLayoutDelta(layout));
    if (!delta) return { status: 'failed', warning: { section: 'layout', code: 'invalid' } };
    this.stageUnacked(writer);
    const result = await writer.mergeLayoutDelta(writer.revision, delta, () => !this.retired && expected === this.revision && check());
    if (result.status === 'committed' && !this.retired) {
      this.noteDurablePlacements(delta);
      let changed = false;
      for (const [key, value] of delta.positions ?? []) if (!this.edits.has(key)) {
        const target = this.positions.has(key) ? this.positions : this.pending;
        if (sameRememberedRow(target.get(key) ?? null, value)) continue;
        changed = true;
        if (value === null) target.delete(key);
        else target.set(key, value);
      }
      if (delta.camera !== undefined && this.cameraEdit === undefined && !sameRememberedRow(this.camera ?? null, delta.camera)) {
        this.camera = delta.camera ?? undefined;
        changed = true;
      }
      // Compare the final rows to the current view. Adding an imported hint
      // and then coalescing it away must not invalidate Undo on a no-op.
      const { pendingRoutes, pendingRepresentations } = result.coalescedHints ?? {};
      const finalExtras = { ...delta,
        ...(pendingRoutes ? { pendingRoutes: new Map([...(delta.pendingRoutes ?? []), ...pendingRoutes]) } : {}),
        ...(pendingRepresentations ? { pendingRepresentations: new Map([...(delta.pendingRepresentations ?? []), ...pendingRepresentations]) } : {}) };
      if (this.applyExtra(finalExtras, false, true)) changed = true;
      if (changed) this.revision++;
      this.checkpoint();
    }
    return result;
  }

  forget(permit: RememberedForgetPermit): Promise<RememberedCommit> {
    return this.forgetMany(singleRememberedForgetPermit(permit));
  }

  async forgetMany(input: RememberedForgetManyPermit): Promise<RememberedCommit> {
    const writer = this.writer;
    if (this.loading || this.retired || this.paused || this.gesture) return { status: 'obsolete' };
    if (this.conflicted) return { status: 'conflict' };
    if (!writer || !this.canWrite) return { status: 'obsolete' };
    const permit = snapshotRememberedForgetPermit(input);
    if (!permit.check()) return { status: 'obsolete' };
    this.stageUnacked(writer);
    const result = await writer.forgetMany(permit);
    if (result.status === 'committed' && !this.retired) {
      const { keys } = permit;
      for (const key of keys) {
        this.pending.delete(key);
        this.durablePlacements.delete(key);
        this.awaitingPin.delete(key);
        this.positions.delete(key);
        this.edits.delete(key);
        this.extra.sizes.delete(key);
        this.extraEdits.sizes.delete(key);
      }
      for (const table of ['routes', 'pendingRoutes', 'representations', 'pendingRepresentations'] as const) for (const rows of [this.extra[table], this.extraEdits[table]]) {
        for (const [id, row] of rows) if (touchesForgottenKey(keys, table, id, row)) rows.delete(id);
      }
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
      for (const table of rememberedExtraTables) this.extra[table].clear();
      this.cleared = true;
      this.revision++;
    }
    return result;
  }
  setGesture(value: boolean) { this.gesture = value; this.writer?.setGestureActive(value); }
  setFrozen(value: boolean) { this.paused = value; this.writer?.setPaused(value); }
  flush(freezeOwner?: () => boolean) { void this.writer?.flush(freezeOwner); }
  retry(): boolean {
    if (!this.canRetry || this.gesture || !this.writer?.retry()) return false;
    this.changed?.();
    return true;
  }
  dispose() { this.disposed = true; this.resolveRead?.(); this.writer?.dispose(); this.buffered = []; this.changed = undefined; this.layoutLoaded = undefined; }

  warn(warning: RememberedWarning | RememberedHistoryWarning): void {
    const { section, code } = warning;
    const label = section === 'observations' ? 'Saved history' : section === 'layout' ? 'Saved layout' :
      section === 'areas' ? 'Saved areas' : section === 'sizes' ? 'Saved card sizes' : section === 'routes' || section === 'pendingRoutes' ? 'Saved routes' :
        section === 'representations' || section === 'pendingRepresentations' ? 'Saved connection representations' : 'Saved map storage';
    if (warning.code === 'incomplete-history') {
      const reason = warning.reason;
      const key = `history:${reason}`;
      if (this.historyWarnings.has(key)) return;
      this.historyWarnings.set(key, warning);
      this.changed?.();
      return;
    }
    const message = code === 'conflict' ? `${label} changed in another page. Reload before saving; export this layout first if needed.`
      : `${label}: ${code === 'limit' ? 'limit reached' : code}. The live canvas remains available; you can export its layout.`;
    const key = `${section}:${code}`;
    if (this.warnings.has(key)) return;
    this.warnings.set(key, message);
    this.changed?.();
  }

  private checkpoint() {
    if (!this.writer || this.writer.conflicted || this.retired || this.layoutInvalid) return;
    const result = this.journal.checkpointDelta(this.writer.revision, this.unacked(), this.flight);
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
    const delta = this.unacked();
    writer.stage(this.source.capture(), delta);
    return delta;
  }

  private unacked(): RememberedLayoutDelta {
    return this.withPlacementDependencies({ positions: this.edits, ...(this.cameraEdit === undefined ? {} : { camera: this.cameraEdit }), ...this.extraEdits });
  }

  private withPlacementDependencies(delta: RememberedLayoutDelta): RememberedLayoutDelta {
    let positions: Map<string, SessionCardPosition | null> | undefined;
    const include = (key: string) => {
      if (this.durablePlacements.has(key) || delta.positions?.has(key) || this.awaitingPin.has(key)) return;
      const point = this.positions.get(key) ?? this.pending.get(key);
      if (point) (positions ??= new Map(delta.positions)).set(key, point);
    };
    for (const [key, row] of delta.sizes ?? []) if (row) include(key);
    for (const table of ['routes', 'pendingRoutes', 'representations', 'pendingRepresentations'] as const) for (const row of delta[table]?.values() ?? []) if (row) {
      include(row.ownerKey); include(row.targetKey);
    }
    return positions ? { ...delta, positions } : delta;
  }

  private noteDurablePlacements(delta: RememberedLayoutDelta) {
    for (const [key, row] of delta.positions ?? []) {
      if (row) this.durablePlacements.add(key);
      else this.durablePlacements.delete(key);
    }
  }

  private hasUnconsumed(consumed: RememberedLayoutDelta): boolean {
    const edits = this.unacked();
    return (edits.camera !== undefined && !sameRememberedRow(edits.camera, consumed.camera)) ||
      (['positions', ...rememberedExtraTables] as const).some(table => {
        for (const [id, row] of edits[table] ?? []) if (!sameRememberedRow(row, consumed[table]?.get(id))) return true;
        return false;
      });
  }

  private ownLayout(delta: RememberedLayoutDelta): RememberedLayoutDelta | undefined {
    try { return snapshotRememberedDelta(delta); }
    catch { this.warn({ section: 'layout', code: 'invalid' }); return undefined; }
  }

  private applyExtra(delta: RememberedLayoutDelta, edit: boolean, preserveUnacked = false) {
    let changed = false;
    const apply = <K extends keyof ExtraRows>(table: K) => {
      const rows = (delta as ExtraPatches)[table];
      for (const [key, row] of rows ?? []) {
        if (preserveUnacked && this.extraEdits[table].has(key)) continue;
        if (!sameRememberedRow(this.extra[table].get(key) ?? null, row)) {
          changed = true;
          if (row === null) this.extra[table].delete(key);
          else (this.extra[table] as Map<string, ExtraRows[K]>).set(key, row);
        }
        if (edit) (this.extraEdits[table] as Map<string, ExtraRows[K] | null>).set(key, row);
      }
    };
    for (const table of rememberedExtraTables) apply(table);
    return changed;
  }

  private ackUnchanged(delta: RememberedDelta) {
    for (const [key, value] of delta.positions ?? []) if (sameRememberedRow(this.edits.get(key), value)) this.edits.delete(key);
    for (const table of rememberedExtraTables) {
      for (const [key, value] of delta[table] ?? []) if (sameRememberedRow(this.extraEdits[table].get(key), value)) this.extraEdits[table].delete(key);
    }
    if (delta.camera !== undefined && sameRememberedRow(this.cameraEdit, delta.camera)) this.cameraEdit = undefined;
  }

  private report(result: RememberedCommit, kind?: string, delta?: RememberedDelta) {
    if (result.status === 'committed') {
      // For a replacement batch, delta describes consumed queued intent, not
      // the final rows. Remove that intent before rebasing the reload journal.
      if (delta) { this.noteDurablePlacements(delta); this.ackUnchanged(delta); }
      if (kind === 'clear') {
        this.edits.clear();
        for (const table of rememberedExtraTables) this.extraEdits[table].clear();
        this.cameraEdit = undefined;
        this.journal.clear();
      } else if (kind === 'layout' || kind === 'history' || kind === 'batch') this.checkpoint();
      if ((kind === 'layout' || kind === 'batch' || kind === 'import') && this.warnings.delete('layout:save')) this.changed?.();
      if (kind === 'history' && this.warnings.delete('history:save')) this.changed?.();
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
      } else if (kind === 'history') {
        this.warnings.set('history:save', `Saved history could not be updated (${result.warning.code}).`);
        this.changed?.();
      } else this.warn(result.warning);
    }
  }
}

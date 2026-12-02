import {
  createIndexedDbRememberedAdapter, RememberedAdapterError, rememberedRowBytes, rememberedTables, type RememberedAdapter,
  type RememberedGuard, type RememberedRawRows, type RememberedRawSnapshot, type RememberedTable
} from './remembered-map-adapter';
import {
  assignmentKey, decodeLegacyRememberedLayout, decodeRememberedAssignment, decodeRememberedCamera, decodeRememberedCard,
  decodeRememberedPosition, isRecord, isRememberedKey, rememberedMapScope, REMEMBERED_MAP_LIMITS as limits,
  type RememberedAssignment, type RememberedCard, type RememberedLayout, type RememberedMapScope
} from './remembered-map-model';
import type { PreviewCache, PreviewObservations } from './preview-coordinator';
import type { SessionCamera, SessionCardPosition } from './session-layout';

const DATA_VERSION = 1;
const CAMERA = ''; // Disjoint from logical card keys.
type Revision = number;
type Section = 'layout' | 'observations';
export type RememberedWarning = { readonly section: Section | 'storage' | 'migration'; readonly code:
  'invalid' | 'limit' | 'unavailable' | 'blocked' | 'quota' | 'aborted' | 'conflict' };

export interface RememberedRead extends PreviewCache {
  readonly revision?: Revision;
  readonly warnings: readonly RememberedWarning[];
}

/** Layout positions without an observation are pending; they never generate a card. */
export interface RememberedDelta {
  readonly positions?: ReadonlyMap<string, SessionCardPosition | null>;
  readonly camera?: SessionCamera | null;
  readonly cards?: ReadonlyMap<string, RememberedCard | null>;
  readonly assignments?: ReadonlyMap<string, RememberedAssignment | null>;
}

export type RememberedCommit = { readonly status: 'committed'; readonly revision: Revision } |
  { readonly status: 'conflict' | 'obsolete' } | { readonly status: 'failed'; readonly warning: RememberedWarning };

/** A permit from current full-scan evidence, not a permission inferred from cache alone. */
export interface RememberedForgetPermit extends RememberedGuard {
  readonly key: string;
}

interface Table<T> { readonly rows: Map<string, T>; bytes: number }
type LayoutRow = SessionCardPosition | SessionCamera;
interface State {
  meta: string | undefined;
  revision: Revision;
  hasLayout: boolean;
  layout: Table<LayoutRow> | undefined;
  legacyFallback: RememberedLayout | undefined;
  cards: Table<RememberedCard> | undefined;
  assignments: Table<RememberedAssignment> | undefined;
}
type RawChanges = (readonly [RememberedTable, string, string | null])[];

const empty = <T>(): Table<T> => ({ rows: new Map(), bytes: 0 });
const oldRowBytes = (id: string, row: unknown) => row === undefined ? 0 : rememberedRowBytes(id, JSON.stringify(row));
const parse = (value: unknown): unknown => typeof value === 'string' && value.length <= limits.rowBytes ? JSON.parse(value) as unknown : undefined;
const metaRow = (revision: Revision, hasLayout: boolean) => JSON.stringify({ version: DATA_VERSION, revision, hasLayout });
const scopeKeyFor = ({ pathname, source }: RememberedMapScope) => JSON.stringify([pathname, source]);
const layoutRow = (id: string, row: unknown) => id === CAMERA ? decodeRememberedCamera(row) : isRememberedKey(id) ? decodeRememberedPosition(row) : undefined;
const cardRow = (id: string, row: unknown) => { const card = decodeRememberedCard(row); return card?.key === id ? card : undefined; };
const assignmentRow = (id: string, row: unknown) => {
  const assignment = decodeRememberedAssignment(row);
  return assignment && assignmentKey(assignment) === id ? assignment : undefined;
};

function decodeTable<T>(rows: RememberedRawRows, count: number, bytes: number, decode: (id: string, row: unknown) => T | undefined): Table<T> | undefined {
  if (!rows || rows.size > count) return;
  const decoded = empty<T>();
  let bytesOnDisk = 0;
  try {
    for (const [id, raw] of rows) {
      if (typeof raw !== 'string' || id.length > limits.rowBytes || raw.length > limits.rowBytes) return;
      const cost = rememberedRowBytes(id, raw);
      bytesOnDisk += cost;
      if (cost > limits.rowBytes || bytesOnDisk > bytes) return;
      const row = decode(id, parse(raw));
      if (!row || decoded.rows.has(id)) return;
      decoded.rows.set(id, row);
      // The writer emits canonical records; reject other encodings so incremental budgets match disk.
      if (JSON.stringify(row) !== raw) return;
      decoded.bytes += cost;
    }
  } catch { return; }
  return decoded;
}

function decodeMeta(raw: unknown): { revision: Revision; hasLayout: boolean } | undefined {
  if (raw === undefined) return { revision: 0, hasLayout: false };
  if (typeof raw !== 'string' || raw.length > 128) return;
  try {
    const value = parse(raw);
    if (!isRecord(value) || Object.keys(value).length !== 3 || value.version !== DATA_VERSION || typeof value.revision !== 'number' ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.hasLayout !== 'boolean') return;
    return { revision: value.revision, hasLayout: value.hasLayout };
  } catch { return; }
}

function decodeLayout(rows: RememberedRawRows, hasLayout: boolean): Table<LayoutRow> | undefined {
  const decoded = hasLayout || rows?.size === 0 ? decodeTable(rows, limits.layoutCards + 1, limits.layoutBytes, layoutRow) : undefined;
  if (decoded && decoded.rows.size - Number(decoded.rows.has(CAMERA)) <= limits.layoutCards) return decoded;
  return undefined;
}

function decodeState({ meta, tables }: RememberedRawSnapshot): State | undefined {
  const metadata = decodeMeta(meta);
  if (!metadata || (meta === undefined && rememberedTables.some((table) => tables[table]?.size !== 0))) return;
  const layout = decodeLayout(tables.layout, metadata.hasLayout);
  let cards = decodeTable(tables.cards, limits.observationCards, limits.observationBytes, cardRow);
  let assignments = decodeTable(tables.assignments, limits.assignments, limits.observationBytes, assignmentRow);
  if (!cards || !assignments || cards.bytes + assignments.bytes > limits.observationBytes ||
    [...assignments.rows.values()].some(({ ownerKey, targetKey }) => !cards!.rows.has(ownerKey) || !cards!.rows.has(targetKey))) {
    cards = assignments = undefined;
  }
  return { meta: typeof meta === 'string' ? meta : undefined, ...metadata, layout, legacyFallback: undefined, cards, assignments };
}

function copyLayout(table: Table<LayoutRow>): RememberedLayout {
  const cards = new Map<string, SessionCardPosition>();
  let camera: SessionCamera | undefined;
  for (const [id, row] of table.rows) {
    if ('pinned' in row) cards.set(id, { ...row });
    else camera = { ...row };
  }
  return { cards, ...(camera ? { camera } : {}) };
}

/** User-initiated rollback export only: no store/migration, writer, or observation read. */
export async function readExistingRememberedLayout(pathname: string, signal?: AbortSignal): Promise<RememberedLayout | undefined> {
  const raw = await createIndexedDbRememberedAdapter().readExistingLayout(scopeKeyFor(rememberedMapScope(pathname)), signal);
  if (!raw) return undefined;
  const metadata = decodeMeta(raw.meta);
  const layout = metadata && decodeLayout(raw.rows, metadata.hasLayout);
  if (!metadata || !layout) throw new Error('Saved layout is invalid.');
  return metadata.hasLayout ? copyLayout(layout) : undefined;
}

function copyObservations(cards: Table<RememberedCard>, assignments: Table<RememberedAssignment>): PreviewObservations {
  return { cards: [...cards.rows.values()].map((card) => ({ ...card })), assignments: [...assignments.rows.values()].map((row) => ({ ...row })) };
}

class RejectedChange extends Error {
  constructor(readonly warning: RememberedWarning) { super('Invalid remembered map change'); }
}
function requireChange(condition: unknown, section: Section, code: 'limit' | 'invalid' = 'invalid'): asserts condition {
  if (!condition) throw new RejectedChange({ section, code });
}

function stage<T>(table: RememberedTable, section: Section, saved: Table<T>, changes: ReadonlyMap<string, T | null>,
  raw: RawChanges, decode: (id: string, row: unknown) => T | undefined) {
  const patch = new Map<string, T | null>();
  let size = saved.rows.size;
  let bytes = saved.bytes;
  for (const [id, value] of changes) {
    const old = saved.rows.get(id);
    if (value === null) {
      if (old === undefined) continue;
      --size;
      bytes -= oldRowBytes(id, old);
      patch.set(id, null);
      raw.push([table, id, null]);
      continue;
    }
    const next = decode(id, value);
    requireChange(next, section);
    const encoded = JSON.stringify(next);
    if (old !== undefined && JSON.stringify(old) === encoded) continue;
    const cost = rememberedRowBytes(id, encoded);
    requireChange(cost <= limits.rowBytes, section, 'limit');
    if (old === undefined) ++size;
    bytes += cost - oldRowBytes(id, old);
    patch.set(id, next);
    raw.push([table, id, encoded]);
  }
  return { patch, size, bytes, apply: () => {
    for (const [key, value] of patch) {
      if (value === null) saved.rows.delete(key);
      else saved.rows.set(key, value);
    }
    saved.bytes = bytes;
  } };
}

function prepare(s: State, delta: RememberedDelta) {
  const { positions, camera, cards, assignments } = delta;
  const changes: RawChanges = [];
  const touchesLayout = positions !== undefined || camera !== undefined;
  const touchesHistory = cards !== undefined || assignments !== undefined;
  const applies: (() => void)[] = [];
  if (touchesLayout) {
    requireChange(s.layout, 'layout');
    requireChange((positions?.size ?? 0) <= limits.layoutCards * 2, 'layout', 'limit');
    const edits = new Map<string, LayoutRow | null>();
    for (const [id, row] of positions ?? []) {
      requireChange(isRememberedKey(id), 'layout');
      edits.set(id, row);
    }
    if (camera !== undefined) edits.set(CAMERA, camera);
    const next = stage('layout', 'layout', s.layout, edits, changes, layoutRow);
    const hasCamera = camera === undefined ? s.layout.rows.has(CAMERA) : camera !== null;
    requireChange(next.size - Number(hasCamera) <= limits.layoutCards && next.bytes <= limits.layoutBytes, 'layout', 'limit');
    applies.push(next.apply);
  }
  if (touchesHistory) {
    requireChange(s.cards && s.assignments, 'observations');
    requireChange((cards?.size ?? 0) <= limits.observationCards * 2 && (assignments?.size ?? 0) <= limits.assignments * 2, 'observations', 'limit');
    const c = stage('cards', 'observations', s.cards, cards ?? new Map<string, RememberedCard | null>(), changes, cardRow);
    const a = stage('assignments', 'observations', s.assignments, assignments ?? new Map<string, RememberedAssignment | null>(), changes, assignmentRow);
    const hasCard = (key: string) => c.patch.has(key) ? c.patch.get(key) !== null : s.cards!.rows.has(key);
    for (const row of a.patch.values()) requireChange(!row || (hasCard(row.ownerKey) && hasCard(row.targetKey)), 'observations');
    if ([...c.patch.values()].includes(null)) {
      for (const [id, row] of s.assignments.rows) {
        requireChange(a.patch.has(id) || (hasCard(row.ownerKey) && hasCard(row.targetKey)), 'observations');
      }
    }
    requireChange(c.size <= limits.observationCards && a.size <= limits.assignments && c.bytes + a.bytes <= limits.observationBytes, 'observations', 'limit');
    applies.push(c.apply, a.apply);
  }
  return { changes, hasLayout: s.hasLayout || touchesLayout, apply: () => { for (const apply of applies) apply(); } };
}

function storageWarning(error: unknown): RememberedWarning {
  return { section: 'storage', code: error instanceof RememberedAdapterError ? error.code : 'unavailable' };
}

/** Bind an Apply operation to the supplied data before entering the async transaction queue. */
function snapshotDelta({ positions, camera, cards, assignments }: RememberedDelta): RememberedDelta {
  requireChange((positions?.size ?? 0) <= limits.layoutCards * 2, 'layout', 'limit');
  requireChange((cards?.size ?? 0) <= limits.observationCards * 2 && (assignments?.size ?? 0) <= limits.assignments * 2, 'observations', 'limit');
  const copy = <T extends object>(entries: ReadonlyMap<string, T | null>) => new Map([...entries].map(([id, row]) => [id, row === null ? null : { ...row }] as const));
  return { ...(positions === undefined ? {} : { positions: copy(positions) }), ...(camera === undefined ? {} : { camera: camera === null ? null : { ...camera } }),
    ...(cards === undefined ? {} : { cards: copy(cards) }), ...(assignments === undefined ? {} : { assignments: copy(assignments) }) };
}

function withLegacyLayout(state: State, delta: RememberedDelta): RememberedDelta {
  const legacy = state.legacyFallback;
  if (!legacy || (delta.positions === undefined && delta.camera === undefined)) return delta;
  const positions = new Map<string, SessionCardPosition | null>(legacy.cards);
  for (const [id, position] of delta.positions ?? []) positions.set(id, position);
  const camera = delta.camera === undefined ? legacy.camera : delta.camera;
  return { ...delta, positions, ...(camera === undefined ? {} : { camera }) };
}

/** Load once per view generation. Writes reuse its validated baseline, but IDB checks the current revision.
 * On conflict discard the stale view/writer and explicitly read again; never auto-rebase its edits. */
export class RememberedMapStore {
  private readonly scopeKey: string;
  private baseline: State | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private conflicted = false;

  constructor(scope: RememberedMapScope, private readonly adapter: RememberedAdapter, private readonly readLegacy?: () => string | null) {
    if (scope.source !== 'real') throw new Error('Only real topology has a remembered map');
    this.scopeKey = scopeKeyFor(rememberedMapScope(scope.pathname));
  }

  read(signal?: AbortSignal): Promise<RememberedRead> {
    return this.serial(async () => {
      this.baseline = undefined;
      this.conflicted = false;
      const warnings: RememberedWarning[] = [];
      let state: State | undefined;
      try { state = decodeState(await this.adapter.read(this.scopeKey, signal)); }
      catch (error) { return { warnings: [storageWarning(error)] }; }
      if (!state) return { warnings: [{ section: 'storage', code: 'invalid' }] };
      this.baseline = state;
      let legacy: RememberedLayout | undefined;
      if (state.layout && !state.hasLayout && this.readLegacy && !signal?.aborted) {
        try {
          const raw = this.readLegacy();
          if (raw !== null) {
            legacy = decodeLegacyRememberedLayout(raw);
            if (!legacy) warnings.push({ section: 'migration', code: 'invalid' });
          }
        } catch { warnings.push({ section: 'migration', code: 'unavailable' }); }
      }
      for (let attempt = 0; legacy && !signal?.aborted; ++attempt) {
        state.legacyFallback = legacy;
        const result = await this.write(state.revision, { positions: new Map() },
          signal ? { signal, check: () => !signal.aborted } : undefined, 'explicit');
        if (result.status === 'conflict') {
          // A different tab won migration/import/clear. Never use the legacy fallback over that tab's edits.
          try { state = decodeState(await this.adapter.read(this.scopeKey, signal)); }
          catch (error) { return { warnings: [storageWarning(error)] }; }
          this.baseline = state;
          if (!state) return { warnings: [{ section: 'storage', code: 'invalid' }] };
          this.conflicted = false;
          if (state.hasLayout || !state.layout) legacy = undefined;
          else if (attempt >= 1) {
            // Observation-only writes can race migration. Keep legacy pending for the first later layout transaction.
            state.legacyFallback = legacy;
            warnings.push({ section: 'migration', code: 'conflict' });
            break;
          }
        } else if (result.status === 'failed') warnings.push({ section: 'migration', code: result.warning.code });
        else if (result.status === 'committed') legacy = undefined;
        if (result.status !== 'conflict') break;
      }
      if (signal?.aborted) return { warnings: [{ section: 'storage', code: 'aborted' }] };
      if (!state.layout) warnings.push({ section: 'layout', code: 'invalid' });
      if (!state.cards || !state.assignments) warnings.push({ section: 'observations', code: 'invalid' });
      const layout = legacy ?? (state.layout && state.hasLayout ? copyLayout(state.layout) : undefined);
      return { revision: state.revision, warnings, ...(layout ? { layout } : {}),
        ...(state.cards && state.assignments ? { observations: copyObservations(state.cards, state.assignments) } : {}) };
    });
  }

  commit(expected: Revision, delta: RememberedDelta, guard?: RememberedGuard): Promise<RememberedCommit> {
    return this.enqueueDelta(expected, delta, guard, 'background');
  }

  private enqueueDelta(expected: Revision, delta: RememberedDelta, guard: RememberedGuard | undefined,
    intent: 'background' | 'explicit'): Promise<RememberedCommit> {
    try {
      const edit = snapshotDelta(delta);
      return this.serial(() => this.write(expected, edit, guard, intent));
    } catch (error) {
      return Promise.resolve({ status: 'failed', warning: error instanceof RejectedChange ? error.warning : storageWarning(error) });
    }
  }

  /** Validate and commit the whole previewed layout delta under one CAS, including staged deletions. */
  mergeLayout(expected: Revision, imported: RememberedLayout, guard?: RememberedGuard,
    staged?: Pick<RememberedDelta, 'positions' | 'camera'>): Promise<RememberedCommit> {
    const positions = new Map(staged?.positions);
    for (const [key, position] of imported.cards) positions.set(key, position);
    const camera = imported.camera ?? staged?.camera;
    return this.enqueueDelta(expected, { positions, ...(camera === undefined ? {} : { camera }) }, guard, 'explicit');
  }

  forget(expected: Revision, permit: RememberedForgetPermit, staged?: Pick<RememberedDelta, 'positions' | 'camera'>): Promise<RememberedCommit> {
    // Commit surviving local edits in the deletion transaction. Otherwise an
    // immediate reload could see the new revision but not those edits.
    let layout: RememberedDelta;
    try { layout = snapshotDelta(staged ?? {}); }
    catch (error) { return Promise.resolve({ status: 'failed', warning: error instanceof RejectedChange ? error.warning : storageWarning(error) }); }
    return this.serial(async () => {
      const state = this.baseline;
      if (!state || this.conflicted || state.revision !== expected) return { status: 'conflict' };
      if (!state.layout || !state.cards || !state.assignments) return { status: 'failed', warning: { section: 'storage', code: 'invalid' } };
      if (!state.cards.rows.has(permit.key) || permit.signal?.aborted || !permit.check()) return { status: 'obsolete' };
      const assignments = new Map<string, null>();
      for (const [id, row] of state.assignments.rows) if (row.ownerKey === permit.key || row.targetKey === permit.key) assignments.set(id, null);
      const positions = new Map(layout.positions);
      positions.set(permit.key, null);
      return this.write(expected, { ...layout, positions, cards: new Map([[permit.key, null]]), assignments }, permit);
    });
  }

  /** Clears only this real page. Keep a revision tombstone and migration marker (no stale tab/legacy resurrection). */
  clear(expected: Revision, guard?: RememberedGuard): Promise<RememberedCommit> {
    return this.serial(async () => {
      const state = this.baseline;
      if (!state || this.conflicted || state.revision !== expected) return { status: 'conflict' };
      return this.persist(state, [], true, () => { state.layout = empty(); state.cards = empty(); state.assignments = empty(); }, guard, rememberedTables);
    });
  }

  private async write(expected: Revision, delta: RememberedDelta, guard?: RememberedGuard,
    intent: 'background' | 'explicit' = 'explicit'): Promise<RememberedCommit> {
    const state = this.baseline;
    if (!state || this.conflicted || state.revision !== expected) return { status: 'conflict' };
    try {
      const { changes, hasLayout, apply } = prepare(state, withLegacyLayout(state, delta));
      // A replay of the loaded baseline isn't an edit. Don't create metadata,
      // advance a revision, or conflict with another tab over nothing.
      if (intent === 'background' && !changes.length && !(hasLayout && state.legacyFallback)) {
        if (guard?.signal?.aborted || (guard && !guard.check())) return { status: 'obsolete' };
        return { status: 'committed', revision: state.revision };
      }
      return await this.persist(state, changes, hasLayout, apply, guard);
    } catch (error) {
      return { status: 'failed', warning: error instanceof RejectedChange ? error.warning : storageWarning(error) };
    }
  }

  private async persist(state: State, rows: RawChanges, hasLayout: boolean, apply: () => void, guard?: RememberedGuard,
    reset?: readonly RememberedTable[]): Promise<RememberedCommit> {
    if (state.revision >= Number.MAX_SAFE_INTEGER) return { status: 'failed', warning: { section: 'storage', code: 'limit' } };
    if (guard?.signal?.aborted) return { status: 'obsolete' };
    const revision = state.revision + 1;
    const meta = metaRow(revision, hasLayout);
    try {
      const status = await this.adapter.write(this.scopeKey, { expectedMeta: state.meta, meta, rows, ...(reset ? { reset } : {}) }, guard);
      if (status !== 'committed') {
        if (status === 'conflict') this.conflicted = true;
        return { status };
      }
      apply();
      state.meta = meta;
      state.revision = revision;
      state.hasLayout = hasLayout;
      if (hasLayout) state.legacyFallback = undefined;
      return { status, revision };
    } catch (error) {
      if (error instanceof RememberedAdapterError && error.code === 'aborted') return { status: 'obsolete' };
      return { status: 'failed', warning: storageWarning(error) };
    }
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const done = this.queue.then(operation);
    this.queue = done.catch(() => undefined);
    return done;
  }
}

/** Feed only the display payload to startRememberedLocalPreview; surface warnings separately. */
export function previewCacheFromRead({ layout, observations }: RememberedRead): PreviewCache | undefined {
  if (layout || observations?.cards.length) return { ...(layout ? { layout } : {}), ...(observations ? { observations } : {}) };
  return undefined;
}

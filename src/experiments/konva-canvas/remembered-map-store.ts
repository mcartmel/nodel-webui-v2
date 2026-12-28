import {
  createIndexedDbRememberedAdapter, RememberedAdapterError, rememberedRowBytes, rememberedTables, type RememberedAdapter,
  type RememberedGuard, type RememberedRawRows, type RememberedRawSnapshot, type RememberedTable
} from './remembered-map-adapter';
import {
  assignmentKey, decodeRememberedAssignment, decodeRememberedCamera, decodeRememberedCard,
  decodeRememberedPosition, decodeRepresentationKey, decodeRouteAssignmentKey, isRecord, isRememberedKey, rememberedMapScope, rememberedExtraDecoders,
  rememberedExtraKeys, rememberedExtraTables, rememberedLayoutDelta, isRememberedReceipt, representationFingerprint, routeFingerprintInput,
  sameRememberedRow, REMEMBERED_MAP_LIMITS as limits,
  type RememberedAssignment, type RememberedCard, type RememberedLayout, type RememberedLayoutDelta, type RememberedMapScope,
  type RememberedRoutePreference, type PendingRoutePreference, type RememberedSize, type RememberedRepresentation, type PendingRepresentation
} from './remembered-map-model';
import type { PreviewCache, PreviewObservations } from './preview-coordinator';
import type { SessionCamera, SessionCardPosition } from './session-layout';
import type { LayoutArea } from './layout-area';
import { scopeKeyFor } from './remembered-storage-schema';

const LEGACY_DATA_VERSION = 2;
// The physical DB stays at v2. Old clients ignore unknown logical tables,
// including on Clear, so an area-bearing scope must fence them out in metadata.
const AREA_DATA_VERSION = 3;
type DataVersion = typeof LEGACY_DATA_VERSION | typeof AREA_DATA_VERSION;
const CAMERA = ''; // Disjoint from logical card keys.
type Revision = number;
type Section = 'layout' | 'observations' | ExtraTable;
export type RememberedWarning = { readonly section: Section | 'storage'; readonly code:
  'invalid' | 'limit' | 'unavailable' | 'blocked' | 'quota' | 'aborted' | 'conflict' };

export interface RememberedRead extends PreviewCache {
  readonly revision?: Revision;
  readonly receipt?: string;
  readonly warnings: readonly RememberedWarning[];
}

/** Layout positions without an observation are pending; they never generate a card. */
export interface RememberedDelta extends RememberedLayoutDelta {
  readonly cards?: ReadonlyMap<string, RememberedCard | null>;
  readonly assignments?: ReadonlyMap<string, RememberedAssignment | null>;
}

type CoalescedHints = { readonly pendingRoutes?: ReadonlyMap<string, null>; readonly pendingRepresentations?: ReadonlyMap<string, null> };
type ImportedHintKeys = { readonly pendingRoutes: ReadonlySet<string>; readonly pendingRepresentations: ReadonlySet<string> };
export type RememberedCommit = { readonly status: 'committed'; readonly revision: Revision; readonly coalescedHints?: CoalescedHints } |
  { readonly status: 'conflict' | 'obsolete' } | { readonly status: 'failed'; readonly warning: RememberedWarning };

/** A permit from current full-scan evidence, not a permission inferred from cache alone. */
export interface RememberedForgetPermit extends RememberedGuard {
  readonly key: string;
}

export interface RememberedForgetManyPermit extends RememberedGuard {
  readonly keys: ReadonlySet<string>;
}

export function singleRememberedForgetPermit(permit: RememberedForgetPermit): RememberedForgetManyPermit {
  const { key, signal, receipt } = permit;
  return { keys: new Set([key]), ...(signal ? { signal } : {}), ...(receipt ? { receipt } : {}),
    check: () => permit.check() && permit.key === key };
}

export function snapshotRememberedForgetPermit(permit: RememberedForgetManyPermit): RememberedForgetManyPermit {
  const keys = new Set(permit.keys);
  const { signal, receipt } = permit;
  return { keys, ...(signal ? { signal } : {}), ...(receipt ? { receipt } : {}), check: () => {
    if (!keys.size || signal?.aborted || !permit.check() || signal?.aborted || permit.keys.size !== keys.size) return false;
    // A mutable caller must not change which keys its check authorizes while we wait for CAS.
    for (const key of keys) if (!permit.keys.has(key)) return false;
    return true;
  } };
}

type Endpoints = { ownerKey: string; targetKey?: string };
const touches = (keys: ReadonlySet<string>, row?: Endpoints | null): boolean =>
  !!row && (keys.has(row.ownerKey) || (row.targetKey !== undefined && keys.has(row.targetKey)));

/** Shared by queued, view, and journal edits. Null edits can only be matched by the identity encoded in their key. */
export function touchesForgottenKey(keys: ReadonlySet<string>, table: ExtraTable | 'positions' | 'assignments', id: string,
  row: Endpoints | SessionCardPosition | RememberedSize | LayoutArea | null): boolean {
  if (table === 'positions' || table === 'sizes') return keys.has(id);
  if (table === 'areas') return false;
  if (row && 'ownerKey' in row) return touches(keys, row);
  if (table === 'routes' || table === 'assignments') return touches(keys, decodeRouteAssignmentKey(id));
  if (table === 'representations') return touches(keys, decodeRepresentationKey(id));
  return false; // A pending hint's digest does not encode endpoints; its tombstone cannot restore a row.
}

interface Table<T> { readonly rows: Map<string, T>; bytes: number }
interface ExtraTableState<T> extends Table<T> { readonly invalid?: Set<string> }
type ExtraTable = typeof rememberedExtraTables[number];
interface Extras {
  routes: ExtraTableState<RememberedRoutePreference> | undefined;
  pendingRoutes: ExtraTableState<PendingRoutePreference> | undefined;
  sizes: ExtraTableState<RememberedSize> | undefined;
  representations: ExtraTableState<RememberedRepresentation> | undefined;
  pendingRepresentations: ExtraTableState<PendingRepresentation> | undefined;
  areas: Table<LayoutArea> | undefined;
}
type LayoutRow = SessionCardPosition | SessionCamera;
interface State extends Extras {
  meta: string | undefined;
  version: DataVersion;
  revision: Revision;
  hasLayout: boolean;
  layout: Table<LayoutRow> | undefined;
  receipt?: string;
  cards: Table<RememberedCard> | undefined;
  assignments: Table<RememberedAssignment> | undefined;
}
type RawChanges = (readonly [RememberedTable, string, string | null])[];

const empty = <T>(): Table<T> => ({ rows: new Map(), bytes: 0 });
const oldRowBytes = (id: string, row: unknown) => row === undefined ? 0 : rememberedRowBytes(id, JSON.stringify(row));
const parse = (value: unknown): unknown => typeof value === 'string' && value.length <= limits.rowBytes ? JSON.parse(value) as unknown : undefined;
const metaRow = (version: DataVersion, revision: Revision, hasLayout: boolean, receipt?: string) => JSON.stringify({ version, revision, hasLayout, receipt });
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

function decodeMeta(raw: unknown): { version: DataVersion; revision: Revision; hasLayout: boolean; receipt?: string } | undefined {
  if (raw === undefined) return { version: LEGACY_DATA_VERSION, revision: 0, hasLayout: false };
  if (typeof raw !== 'string' || raw.length > 128) return;
  try {
    const value = parse(raw);
    if (!isRecord(value) || Object.keys(value).length !== (value.receipt === undefined ? 3 : 4) ||
      (value.receipt !== undefined && !isRememberedReceipt(value.receipt)) ||
      (value.version !== LEGACY_DATA_VERSION && (value.version !== AREA_DATA_VERSION || value.hasLayout !== true)) || typeof value.revision !== 'number' ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.hasLayout !== 'boolean') return;
    return { version: value.version, revision: value.revision, hasLayout: value.hasLayout, ...(value.receipt ? { receipt: value.receipt } : {}) };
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
  return { meta: typeof meta === 'string' ? meta : undefined, ...metadata, layout, cards, assignments, ...decodeExtras(tables, metadata.version) };
}

function decodeExtra<T>(rows: RememberedRawRows, count: number, bytes: number, decode: (id: string, row: unknown) => T | undefined): ExtraTableState<T> | undefined {
  if (!rows || rows.size > count) return;
  const result = { ...empty<T>(), invalid: new Set<string>() };
  let diskBytes = 0;
  for (const [id, raw] of rows) {
    if (typeof raw !== 'string' || id.length > limits.rowBytes || raw.length > limits.rowBytes) return;
    const cost = rememberedRowBytes(id, raw);
    diskBytes += cost;
    if (cost > limits.rowBytes || diskBytes > bytes) return;
    try {
      const row = decode(id, parse(raw));
      if (row && JSON.stringify(row) === raw) { result.rows.set(id, row); result.bytes += cost; continue; }
    } catch { /* Quarantine this row, not its peers or the current positions. */ }
    result.invalid.add(id);
  }
  return result;
}

function decodeExtras(rows: Pick<RememberedRawSnapshot['tables'], ExtraTable>, version: DataVersion): Extras {
  let routes = decodeExtra(rows.routes, limits.routes, limits.routeBytes, rememberedExtraDecoders.routes);
  let pendingRoutes = decodeExtra(rows.pendingRoutes, limits.routes, limits.routeBytes, rememberedExtraDecoders.pendingRoutes);
  if ((routes?.rows.size ?? 0) + (pendingRoutes?.rows.size ?? 0) > limits.routes || (routes?.bytes ?? 0) + (pendingRoutes?.bytes ?? 0) > limits.routeBytes) {
    routes = pendingRoutes = undefined;
  }
  let representations = decodeExtra(rows.representations, limits.representations, limits.representationBytes, rememberedExtraDecoders.representations);
  let pendingRepresentations = decodeExtra(rows.pendingRepresentations, limits.representations, limits.representationBytes, rememberedExtraDecoders.pendingRepresentations);
  if ((representations?.rows.size ?? 0) + (pendingRepresentations?.rows.size ?? 0) > limits.representations ||
      (representations?.bytes ?? 0) + (pendingRepresentations?.bytes ?? 0) > limits.representationBytes) representations = pendingRepresentations = undefined;
  // Unexpected area rows in v2 and any malformed v3 table are quarantined
  // intact, not partially decoded or automatically deleted on a layout edit.
  const areaCount = rows.areas?.size;
  const areas = (version === AREA_DATA_VERSION ? (areaCount ?? 0) > 0 : areaCount === 0) ?
    decodeTable(rows.areas, limits.areas, limits.areaBytes, rememberedExtraDecoders.areas) : undefined;
  return { routes, pendingRoutes, sizes: decodeExtra(rows.sizes, limits.sizes, limits.sizeBytes, rememberedExtraDecoders.sizes), representations, pendingRepresentations, areas };
}

function copyLayout(table: Table<LayoutRow>, extras: Extras): RememberedLayout {
  const cards = new Map<string, SessionCardPosition>();
  let camera: SessionCamera | undefined;
  for (const [id, row] of table.rows) {
    if ('pinned' in row) cards.set(id, { ...row });
    else camera = { ...row };
  }
  return { cards, ...(camera ? { camera } : {}),
    ...(extras.routes?.rows.size ? { routes: cloneRows(extras.routes.rows, rememberedExtraDecoders.routes) } : {}),
    ...(extras.pendingRoutes?.rows.size ? { pendingRoutes: cloneRows(extras.pendingRoutes.rows, rememberedExtraDecoders.pendingRoutes) } : {}),
    ...(extras.sizes?.rows.size ? { sizes: cloneRows(extras.sizes.rows, rememberedExtraDecoders.sizes) } : {}),
    ...(extras.representations?.rows.size ? { representations: new Map([...extras.representations.rows].map(([k, v]) => [k, { ...v }])) } : {}),
    ...(extras.pendingRepresentations?.rows.size ? { pendingRepresentations: new Map([...extras.pendingRepresentations.rows].map(([k, v]) => [k, { ...v }])) } : {}),
    ...(extras.areas?.rows.size ? { areas: new Map(extras.areas.rows) } : {}) }; // Area records are frozen at decode.
}

function cloneRows<T>(rows: ReadonlyMap<string, T>, decode: (id: string, value: T) => T | undefined): Map<string, T> {
  return new Map([...rows].map(([id, row]) => [id, decode(id, row)!])); // Already decoded/owned.
}

export interface RememberedLayoutExport extends RememberedLayout {
  /** UI metadata, not part of the portable file format. */
  readonly partialRecovery?: 'invalid-areas';
}

/** User-initiated rollback export only: no store/migration, writer, or observation read. */
export async function readExistingRememberedLayout(pathname: string, signal?: AbortSignal): Promise<RememberedLayoutExport | undefined> {
  const raw = await createIndexedDbRememberedAdapter().readExistingLayout(scopeKeyFor(rememberedMapScope(pathname)), signal);
  if (!raw) return undefined;
  const metadata = decodeMeta(raw.meta);
  const layout = metadata && decodeLayout(raw.rows, metadata.hasLayout);
  if (!metadata || !layout) throw new Error('Saved layout is invalid.');
  if (!metadata.hasLayout) return undefined;
  const extras = decodeExtras(raw.extras, metadata.version);
  if (extras.areas) return copyLayout(layout, extras);
  // Recover canonical peers only from a bounded, area-aware snapshot. A v2
  // scope never declared area rows, and an unbounded read must not be retried.
  const areas = metadata.version === AREA_DATA_VERSION ?
    decodeExtra(raw.extras.areas, limits.areas, limits.areaBytes, rememberedExtraDecoders.areas) : undefined;
  return { ...copyLayout(layout, { ...extras, areas }), partialRecovery: 'invalid-areas' };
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

const sameHintPair = (a: { ownerKey: string; targetKey: string }, b: { ownerKey: string; targetKey: string }) =>
  a.ownerKey === b.ownerKey && a.targetKey === b.targetKey;

function* effectiveRows<T>(baseline: Table<T> | undefined, patch: ReadonlyMap<string, T | null> | undefined) {
  for (const [id, row] of baseline?.rows ?? []) if (!patch?.has(id)) yield row;
  for (const row of patch?.values() ?? []) if (row !== null) yield row;
}

function removeCoalesced<T>(rows: ReadonlyMap<string, T | null> | undefined, coalesced: ReadonlyMap<string, null> | undefined) {
  return coalesced?.size ? new Map([...rows ?? [], ...coalesced]) : rows;
}

function prepare(s: State, delta: RememberedDelta, imported?: ImportedHintKeys) {
  const { positions, camera, cards, assignments, routes, representations, areas } = delta;
  const changes: RawChanges = [];
  const touchesPositions = positions !== undefined || camera !== undefined;
  const touchesLayout = touchesPositions || rememberedExtraTables.some(table => delta[table] !== undefined);
  const touchesHistory = cards !== undefined || assignments !== undefined;
  const applies: (() => void)[] = [];
  let version = s.version;
  if (touchesPositions) {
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
  // Observation writes never activate or retire legacy layout hints.
  const extra = <K extends ExtraTable, V>(table: K, baseline: ExtraTableState<V> | undefined, patch: ReadonlyMap<string, V | null> | undefined,
    decoder: (id: string, row: unknown) => V | undefined, rowLimit: number, byteLimit: number) => {
    if (!patch?.size) return baseline && { size: baseline.rows.size, bytes: baseline.bytes };
    requireChange(baseline && s.layout, table);
    requireChange(patch.size <= rowLimit * 2, table, 'limit');
    for (const id of patch.keys()) requireChange(rememberedExtraKeys[table](id), table);
    for (const id of baseline.invalid ?? []) changes.push([table, id, null]);
    const next = stage(table, table, baseline, patch, changes, decoder);
    requireChange(next.size <= rowLimit && next.bytes <= byteLimit, table, 'limit');
    applies.push(() => { next.apply(); baseline.invalid?.clear(); });
    return next;
  };
  // An exact export/import round trip must not spend another slot or byte budget.
  // Use the saved identity's digest and check the pair and payload, not discovery.
  let duplicateRoutes: Map<string, null> | undefined;
  if (imported?.pendingRoutes.size) {
    const pairKey = (row: PendingRoutePreference) => JSON.stringify([row.ownerKey, row.targetKey]);
    const pairs = new Set<string>();
    for (const fingerprint of imported.pendingRoutes) {
      const row = delta.pendingRoutes?.get(fingerprint);
      if (row) pairs.add(pairKey(row));
    }
    if (pairs.size) for (const row of effectiveRows(s.routes, routes)) {
      if (!pairs.has(pairKey(row))) continue;
      const fingerprint = representationFingerprint(routeFingerprintInput(row));
      if (!imported.pendingRoutes.has(fingerprint)) continue;
      const incoming = delta.pendingRoutes?.get(fingerprint);
      const prior = s.pendingRoutes?.rows.get(fingerprint);
      if (incoming && sameHintPair(row, incoming) && (!prior || sameHintPair(prior, incoming)) && sameRememberedRow(row.geometry, incoming.geometry)) {
        (duplicateRoutes ??= new Map()).set(fingerprint, null);
      }
    }
  }
  const r = extra('routes', s.routes, routes, rememberedExtraDecoders.routes, limits.routes, limits.routeBytes);
  const p = extra('pendingRoutes', s.pendingRoutes, removeCoalesced(delta.pendingRoutes, duplicateRoutes), rememberedExtraDecoders.pendingRoutes, limits.routes, limits.routeBytes);
  if (routes?.size || delta.pendingRoutes?.size) {
    requireChange(r && p, 'routes');
    requireChange(r.size + p.size <= limits.routes && r.bytes + p.bytes <= limits.routeBytes, 'routes', 'limit');
  }
  extra('sizes', s.sizes, delta.sizes, rememberedExtraDecoders.sizes, limits.sizes, limits.sizeBytes);
  const u = extra('representations', s.representations, representations, rememberedExtraDecoders.representations, limits.representations, limits.representationBytes);
  let duplicateRepresentations: Map<string, null> | undefined;
  if (delta.pendingRepresentations?.size) {
    const activeByFingerprint = new Map<string, RememberedRepresentation>();
    for (const row of effectiveRows(s.representations, representations)) activeByFingerprint.set(row.fingerprint, row);
    for (const [fingerprint, row] of delta.pendingRepresentations) if (row) {
      const accepted = activeByFingerprint.get(fingerprint);
      const refs = [accepted, s.pendingRepresentations?.rows.get(fingerprint)];
      requireChange(refs.every(prior => !prior || sameHintPair(row, prior)), 'pendingRepresentations');
      if (imported?.pendingRepresentations.has(fingerprint) && accepted?.representation === row.representation) {
        (duplicateRepresentations ??= new Map()).set(fingerprint, null);
      }
    }
  }
  const v = extra('pendingRepresentations', s.pendingRepresentations, removeCoalesced(delta.pendingRepresentations, duplicateRepresentations), rememberedExtraDecoders.pendingRepresentations,
    limits.representations, limits.representationBytes);
  if (representations?.size || delta.pendingRepresentations?.size) {
    requireChange(u && v, 'representations');
    requireChange(u.size + v.size <= limits.representations && u.bytes + v.bytes <= limits.representationBytes, 'representations', 'limit');
  }
  if (areas?.size) {
    const next = extra('areas', s.areas, areas, rememberedExtraDecoders.areas, limits.areas, limits.areaBytes)!;
    version = next.size === 0 ? LEGACY_DATA_VERSION : AREA_DATA_VERSION;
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
  const coalescedHints: CoalescedHints | undefined = duplicateRoutes || duplicateRepresentations ? {
    ...(duplicateRoutes ? { pendingRoutes: duplicateRoutes } : {}),
    ...(duplicateRepresentations ? { pendingRepresentations: duplicateRepresentations } : {})
  } : undefined;
  return { changes, coalescedHints, version, hasLayout: s.hasLayout || touchesLayout, apply: () => { for (const apply of applies) apply(); } };
}

function storageWarning(error: unknown): RememberedWarning {
  return { section: 'storage', code: error instanceof RememberedAdapterError ? error.code : 'unavailable' };
}

/** Bind an operation to validated, owned data before awaiting any transaction. */
export function snapshotRememberedDelta({ positions, camera, cards, assignments, routes, pendingRoutes, sizes, representations, pendingRepresentations, areas }: RememberedDelta): RememberedDelta {
  requireChange((positions?.size ?? 0) <= limits.layoutCards * 2, 'layout', 'limit');
  requireChange((cards?.size ?? 0) <= limits.observationCards * 2 && (assignments?.size ?? 0) <= limits.assignments * 2, 'observations', 'limit');
  const copy = <T extends object>(entries: ReadonlyMap<string, T | null>) => new Map([...entries].map(([id, row]) => [id, row === null ? null : { ...row }] as const));
  const points = new Map<string, SessionCardPosition | null>();
  for (const [key, row] of positions ?? []) {
    const point = row === null ? null : decodeRememberedPosition(row);
    requireChange(isRememberedKey(key) && point !== undefined, 'layout');
    points.set(key, point);
  }
  const nextCamera = camera === null ? null : decodeRememberedCamera(camera);
  requireChange(camera === undefined || nextCamera !== undefined, 'layout');
  const extra = <T>(table: ExtraTable, rows: ReadonlyMap<string, T | null>, decode: (id: string, row: unknown) => T | undefined) => {
    const limit = table === 'areas' ? limits.areas : table === 'sizes' ? limits.sizes :
      table === 'representations' || table === 'pendingRepresentations' ? limits.representations : limits.routes;
    requireChange(rows.size <= limit * 2, table, 'limit');
    const result = new Map<string, T | null>();
    let upserts = 0;
    for (const [id, value] of rows) {
      requireChange(rememberedExtraKeys[table](id), table);
      const decoded = value === null ? null : decode(id, value);
      requireChange(decoded !== undefined, table);
      if (table === 'areas' && decoded !== null) requireChange(++upserts <= limit, table, 'limit');
      result.set(id, decoded);
    }
    return result;
  };
  return { ...(positions === undefined ? {} : { positions: points }), ...(nextCamera === undefined ? {} : { camera: nextCamera }),
    ...(cards === undefined ? {} : { cards: copy(cards) }), ...(assignments === undefined ? {} : { assignments: copy(assignments) }),
    ...(routes ? { routes: extra('routes', routes, rememberedExtraDecoders.routes) } : {}),
    ...(pendingRoutes ? { pendingRoutes: extra('pendingRoutes', pendingRoutes, rememberedExtraDecoders.pendingRoutes) } : {}),
    ...(sizes ? { sizes: extra('sizes', sizes, rememberedExtraDecoders.sizes) } : {}),
    ...(representations ? { representations: extra('representations', representations, rememberedExtraDecoders.representations) } : {}),
    ...(pendingRepresentations ? { pendingRepresentations: extra('pendingRepresentations', pendingRepresentations, rememberedExtraDecoders.pendingRepresentations) } : {}),
    ...(areas ? { areas: extra('areas', areas, rememberedExtraDecoders.areas) } : {}) };
}

/** Load once per view generation. Writes reuse its validated baseline, but IDB checks the current revision.
 * On conflict discard the stale view/writer and explicitly read again; never auto-rebase its edits. */
export class RememberedMapStore {
  private readonly scopeKey: string;
  private baseline: State | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private conflicted = false;

  constructor(scope: RememberedMapScope, private readonly adapter: RememberedAdapter) {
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
      if (signal?.aborted) return { warnings: [{ section: 'storage', code: 'aborted' }] };
      if (!state.layout) warnings.push({ section: 'layout', code: 'invalid' });
      if (!state.cards || !state.assignments) warnings.push({ section: 'observations', code: 'invalid' });
      for (const section of rememberedExtraTables) if (!state[section] || (section !== 'areas' && state[section]?.invalid?.size)) warnings.push({ section, code: 'invalid' });
      const layout = state.layout && state.hasLayout ? copyLayout(state.layout, state) : undefined;
      return { revision: state.revision, warnings, ...(state.receipt ? { receipt: state.receipt } : {}), ...(layout ? { layout } : {}),
        ...(state.cards && state.assignments ? { observations: copyObservations(state.cards, state.assignments) } : {}) };
    });
  }

  commit(expected: Revision, delta: RememberedDelta, guard?: RememberedGuard): Promise<RememberedCommit> {
    return this.enqueueDelta(expected, delta, guard, 'background');
  }

  private enqueueDelta(expected: Revision, delta: RememberedDelta, guard: RememberedGuard | undefined,
    intent: 'background' | 'explicit', imported?: ImportedHintKeys): Promise<RememberedCommit> {
    try {
      const edit = snapshotRememberedDelta(delta);
      return this.serial(() => this.write(expected, edit, guard, intent, imported));
    } catch (error) {
      return Promise.resolve({ status: 'failed', warning: error instanceof RejectedChange ? error.warning : storageWarning(error) });
    }
  }

  /** Validate and commit the whole previewed layout delta under one CAS, including staged deletions. */
  mergeLayout(expected: Revision, imported: RememberedLayout, guard?: RememberedGuard,
    staged?: RememberedLayoutDelta): Promise<RememberedCommit> {
    return this.mergeLayoutDelta(expected, rememberedLayoutDelta(imported), guard, staged);
  }

  mergeLayoutDelta(expected: Revision, delta: RememberedLayoutDelta, guard?: RememberedGuard, staged?: RememberedLayoutDelta): Promise<RememberedCommit> {
    return this.commitLayoutPatch(expected, delta, guard, staged, {
      pendingRoutes: new Set(delta.pendingRoutes?.keys()), pendingRepresentations: new Set(delta.pendingRepresentations?.keys())
    });
  }

  commitLayout(expected: Revision, edited: RememberedLayoutDelta, guard?: RememberedGuard, staged?: RememberedLayoutDelta): Promise<RememberedCommit> {
    return this.commitLayoutPatch(expected, edited, guard, staged);
  }

  private commitLayoutPatch(expected: Revision, edited: RememberedLayoutDelta, guard?: RememberedGuard, staged?: RememberedLayoutDelta,
    imported?: ImportedHintKeys): Promise<RememberedCommit> {
    const delta = { positions: new Map([...(staged?.positions ?? []), ...(edited.positions ?? [])]) } as RememberedLayoutDelta;
    const camera = edited.camera === undefined ? staged?.camera : edited.camera;
    return this.enqueueDelta(expected, { ...delta, ...(camera === undefined ? {} : { camera }),
      routes: new Map([...(staged?.routes ?? []), ...(edited.routes ?? [])]),
      pendingRoutes: new Map([...(staged?.pendingRoutes ?? []), ...(edited.pendingRoutes ?? [])]),
      representations: new Map([...(staged?.representations ?? []), ...(edited.representations ?? [])]),
      pendingRepresentations: new Map([...(staged?.pendingRepresentations ?? []), ...(edited.pendingRepresentations ?? [])]),
      sizes: new Map([...(staged?.sizes ?? []), ...(edited.sizes ?? [])]),
      ...(!staged?.areas?.size && !edited.areas?.size ? {} : { areas: new Map([...(staged?.areas ?? []), ...(edited.areas ?? [])]) })
    }, guard, 'explicit', imported);
  }

  forget(expected: Revision, permit: RememberedForgetPermit, staged?: RememberedLayoutDelta): Promise<RememberedCommit> {
    return this.forgetMany(expected, singleRememberedForgetPermit(permit), staged);
  }

  forgetMany(expected: Revision, permit: RememberedForgetManyPermit, staged?: RememberedLayoutDelta): Promise<RememberedCommit> {
    // Commit surviving local edits in the deletion transaction. Otherwise an
    // immediate reload could see the new revision but not those edits.
    const guard = snapshotRememberedForgetPermit(permit);
    const { keys } = guard;
    if (!keys.size || guard.signal?.aborted) return Promise.resolve({ status: 'obsolete' });
    let layout: RememberedDelta;
    try { layout = snapshotRememberedDelta(staged ?? {}); }
    catch (error) { return Promise.resolve({ status: 'failed', warning: error instanceof RejectedChange ? error.warning : storageWarning(error) }); }
    return this.serial(async () => {
      const state = this.baseline;
      if (!state || this.conflicted || state.revision !== expected) return { status: 'conflict' };
      if (!state.layout || !state.cards || !state.assignments || !state.routes || !state.pendingRoutes || !state.sizes || !state.representations || !state.pendingRepresentations) {
        return { status: 'failed', warning: { section: 'storage', code: 'invalid' } };
      }
      if (!guard.check()) return { status: 'obsolete' };
      for (const key of keys) if (!state.cards.rows.has(key)) return { status: 'obsolete' };
      const assignments = new Map<string, null>();
      for (const [id, row] of state.assignments.rows) if (touches(keys, row)) assignments.set(id, null);
      const cards = new Map<string, null>();
      const positions = new Map(layout.positions);
      const sizes = new Map(layout.sizes);
      for (const key of keys) {
        cards.set(key, null);
        if (state.layout.rows.has(key)) positions.set(key, null);
        else positions.delete(key);
        if (state.sizes.rows.has(key) || state.sizes.invalid?.has(key)) sizes.set(key, null);
        else sizes.delete(key);
      }
      const removingIncident = <T extends Endpoints>(saved: Table<T>, edits: ReadonlyMap<string, T | null> | undefined) => {
        const result = new Map(edits);
        for (const [id, row] of result) if (touches(keys, row)) {
          if (saved.rows.has(id)) result.set(id, null);
          else result.delete(id);
        }
        for (const [id, row] of saved.rows) if (touches(keys, row) && !result.get(id)) {
          // If a surviving owner's staged route retargeted the alias away from the forgotten
          // card, its replacement already removes the incident row and should be kept.
          result.set(id, null);
        }
        return result;
      };
      return this.write(expected, { ...layout, positions, sizes, routes: removingIncident(state.routes, layout.routes),
        representations: removingIncident(state.representations, layout.representations),
        pendingRepresentations: removingIncident(state.pendingRepresentations, layout.pendingRepresentations),
        pendingRoutes: removingIncident(state.pendingRoutes, layout.pendingRoutes), cards, assignments }, guard);
    });
  }

  /** Clears only this real page. Keep a revision tombstone to reject stale edits. */
  clear(expected: Revision, guard?: RememberedGuard): Promise<RememberedCommit> {
    return this.serial(async () => {
      const state = this.baseline;
      if (!state || this.conflicted || state.revision !== expected) return { status: 'conflict' };
      return this.persist(state, [], true, LEGACY_DATA_VERSION, () => {
        state.layout = empty(); state.cards = empty(); state.assignments = empty();
        for (const table of rememberedExtraTables) state[table] = empty<never>();
      }, guard, rememberedTables);
    });
  }

  private async write(expected: Revision, delta: RememberedDelta, guard?: RememberedGuard,
    intent: 'background' | 'explicit' = 'explicit', imported?: ImportedHintKeys): Promise<RememberedCommit> {
    const state = this.baseline;
    if (!state || this.conflicted || state.revision !== expected) return { status: 'conflict' };
    try {
      const { changes, coalescedHints, version, hasLayout, apply } = prepare(state, delta, imported);
      // A replay doesn't create metadata or advance the revision. Still check
      // CAS: a stale tab cannot acknowledge rows it hasn't actually matched.
      if (!changes.length && (intent === 'background' || imported || delta.areas?.size)) {
        if (guard?.signal?.aborted || (guard && !guard.check())) return { status: 'obsolete' };
        const status = await this.adapter.write(this.scopeKey, { expectedMeta: state.meta, rows: [] }, guard);
        if (status === 'conflict') this.conflicted = true;
        return status === 'committed' ? { status, revision: state.revision, ...(coalescedHints ? { coalescedHints } : {}) } : { status };
      }
      const result = await this.persist(state, changes, hasLayout, version, apply, guard);
      return result.status === 'committed' && coalescedHints ? { ...result, coalescedHints } : result;
    } catch (error) {
      if (error instanceof RememberedAdapterError && error.code === 'aborted') return { status: 'obsolete' };
      return { status: 'failed', warning: error instanceof RejectedChange ? error.warning : storageWarning(error) };
    }
  }

  private async persist(state: State, rows: RawChanges, hasLayout: boolean, version: DataVersion, apply: () => void, guard?: RememberedGuard,
    reset?: readonly RememberedTable[]): Promise<RememberedCommit> {
    if (state.revision >= Number.MAX_SAFE_INTEGER) return { status: 'failed', warning: { section: 'storage', code: 'limit' } };
    if (guard?.signal?.aborted) return { status: 'obsolete' };
    const revision = state.revision + 1;
    const meta = metaRow(version, revision, hasLayout, isRememberedReceipt(guard?.receipt) ? guard.receipt : undefined);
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
      state.version = version;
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

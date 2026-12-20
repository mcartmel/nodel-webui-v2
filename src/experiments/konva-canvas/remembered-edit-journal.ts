import {
  decodeRememberedCamera, decodeRememberedPosition, isRecord, isRememberedKey, isRememberedReceipt,
  rememberedBytes, rememberedExtraDecoders, rememberedExtraKeys, rememberedExtraTables, rememberedLayoutDelta, sameRememberedRow,
  REMEMBERED_MAP_LIMITS, type RememberedLayout, type RememberedLayoutDelta
} from './remembered-map-model';
import type { RememberedWriteFlight } from './remembered-map-writer';

const ROW_LIMIT = 256;
const BYTE_LIMIT = 128 * 1024;
const MAX_AGE_MS = 10 * 60 * 1000;
const keyFor = (pathname: string) => `nodel.topology-canvas.pending-edits.v2:${pathname}`;
const sized = (raw: string) => raw.length <= BYTE_LIMIT && rememberedBytes(raw) <= BYTE_LIMIT;
const tables = ['positions', ...rememberedExtraTables] as const;
const validRevision = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const keys = { positions: isRememberedKey, ...rememberedExtraKeys };
const decoders = { positions: (_id: string, value: unknown) => decodeRememberedPosition(value), ...rememberedExtraDecoders };
const areaPatchLimit = REMEMBERED_MAP_LIMITS.areas * 2; // Replacing all rows may include 256 deletes plus 256 inserts.

function encode(revision: number, edits: RememberedLayoutDelta, flight?: RememberedWriteFlight): string | undefined {
  if (!validRevision(revision) || (edits.positions?.size ?? 0) > ROW_LIMIT ||
    (edits.areas?.size ?? 0) > areaPatchLimit ||
    tables.some(table => (edits[table]?.size ?? 0) > BYTE_LIMIT / 8)) return;
  const skip: Record<string, number[] | boolean> = {};
  const payload: Record<string, unknown> = { revision, time: Date.now() };
  for (const table of tables) {
    const rows = [...(edits[table] ?? [])];
    if (!rows.length) continue;
    if (table === 'areas' && rows.filter(([, row]) => row !== null).length > REMEMBERED_MAP_LIMITS.areas) return;
    payload[table] = rows;
    const consumed = flight?.consumed[table];
    if (consumed) {
      const omitted = rows.flatMap(([id, row], i) => consumed.has(id) && sameRememberedRow(consumed.get(id), row) ? [i] : []);
      if (omitted.length) skip[table] = omitted;
    }
    if (flight?.forgottenKey) {
      const forgotten = flight.forgottenKey;
      const omitted = new Set(skip[table] as number[] | undefined);
      for (const [i, [id, row]] of rows.entries()) if ((table === 'positions' || table === 'sizes') ? id === forgotten :
        row && 'ownerKey' in row && (row.ownerKey === forgotten || row.targetKey === forgotten)) omitted.add(i);
      if (omitted.size) skip[table] = [...omitted];
    }
  }
  if (edits.camera !== undefined) {
    payload.camera = edits.camera;
    if (sameRememberedRow(edits.camera, flight?.consumed.camera)) skip.camera = true;
  }
  if (flight) payload.after = { receipt: flight.receipt, skip };
  const raw = JSON.stringify(payload);
  return sized(raw) ? raw : undefined;
}

export function fitsRememberedLayoutJournal(revision: number, edits: RememberedLayoutDelta, flight?: RememberedWriteFlight): boolean {
  // Reserve space for the CAS handoff even if the coalescer hasn't started yet.
  const reserved = flight ?? { receipt: '0'.repeat(32), consumed: edits };
  return encode(revision, edits, reserved) !== undefined;
}

export function fitsRememberedEditJournal(revision: number, edits: RememberedLayout): boolean {
  return fitsRememberedLayoutJournal(revision, rememberedLayoutDelta(edits));
}

function decode(raw: string, current: number, receipt?: string): RememberedLayoutDelta | undefined {
  if (!sized(raw) || !validRevision(current)) return;
  const envelope: unknown = JSON.parse(raw);
  if (!isRecord(envelope) || Object.keys(envelope).some(key => !['revision', 'time', 'after', 'camera', ...tables].includes(key))) return;
  const { revision, time, after } = envelope;
  const now = Date.now();
  if (!validRevision(revision) || typeof time !== 'number' || !Number.isSafeInteger(time) || time > now || now - time > MAX_AGE_MS) return;
  let skip: Record<string, unknown> | undefined;
  let successor = false;
  if (after !== undefined) {
    if (!isRecord(after) || Object.keys(after).length !== 2 || !isRememberedReceipt(after.receipt) || !isRecord(after.skip) ||
      Object.keys(after.skip).some(key => !['camera', ...tables].includes(key))) return;
    skip = after.skip;
    successor = current === revision + 1 && receipt === after.receipt;
  }
  if (revision !== current && !successor) return;
  const readRows = <T>(table: typeof tables[number], rowDecoder: (id: string, value: unknown) => T | undefined): Map<string, T | null> | undefined => {
    const value = envelope[table];
    const omit = skip?.[table];
    if (value === undefined && omit === undefined) return;
    if (!Array.isArray(value) || (table === 'positions' && value.length > ROW_LIMIT) ||
      (table === 'areas' && value.length > areaPatchLimit)) throw new Error('Invalid journal rows');
    const omitted = new Set<number>();
    if (omit !== undefined) {
      if (!Array.isArray(omit)) throw new Error('Invalid journal handoff');
      for (const index of omit as unknown[]) {
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= value.length || omitted.has(index)) throw new Error('Invalid handoff row');
        omitted.add(index);
      }
    }
    const result = new Map<string, T | null>();
    const seen = new Set<string>();
    let areaUpserts = 0;
    for (const [index, row] of (value as unknown[]).entries()) {
      if (!Array.isArray(row) || row.length !== 2) throw new Error('Invalid journal row');
      const [id, value] = row as unknown[];
      if (typeof id !== 'string' || !keys[table](id) || seen.has(id)) throw new Error('Invalid journal key');
      seen.add(id);
      const decoded = value === null ? null : rowDecoder(id, value);
      if (decoded === undefined) throw new Error('Invalid journal value');
      if (table === 'areas' && decoded !== null && ++areaUpserts > REMEMBERED_MAP_LIMITS.areas) throw new Error('Too many journal areas');
      if (!successor || !omitted.has(index)) result.set(id, decoded);
    }
    return result;
  };
  const positions = readRows('positions', decoders.positions), routes = readRows('routes', decoders.routes);
  const pendingRoutes = readRows('pendingRoutes', decoders.pendingRoutes), sizes = readRows('sizes', decoders.sizes);
  const representations = readRows('representations', decoders.representations);
  const pendingRepresentations = readRows('pendingRepresentations', decoders.pendingRepresentations);
  const areas = readRows('areas', decoders.areas);
  const rawCamera = envelope.camera;
  const camera = rawCamera === null ? null : decodeRememberedCamera(rawCamera);
  if ((rawCamera !== undefined && camera === undefined) || (skip?.camera !== undefined && (skip.camera !== true || camera === undefined))) return;
  return { ...(positions ? { positions } : {}), ...(routes ? { routes } : {}), ...(pendingRoutes ? { pendingRoutes } : {}),
    ...(sizes ? { sizes } : {}), ...(representations ? { representations } : {}), ...(pendingRepresentations ? { pendingRepresentations } : {}),
    ...(areas ? { areas } : {}),
    ...(camera === undefined || (successor && skip?.camera) ? {} : { camera }) };
}

/** Session-scoped reload bridge. The exact CAS receipt distinguishes our in-flight
 * commit from a different tab writing the very same revision. Never rebase on that tab. */
export class RememberedEditJournal {
  private readonly key = keyFor(location.pathname);
  private replay: string | null = null;

  constructor() {
    try {
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      // Session storage can be cloned by an opener. Don't replay a new navigation.
      if (navigation?.type === 'reload' || navigation?.type === 'back_forward') this.replay = sessionStorage.getItem(this.key);
      else this.clear();
    } catch { /* A disabled journal does not stop IndexedDB persistence. */ }
  }

  recoverDelta(revision: number, receipt?: string): RememberedLayoutDelta | undefined {
    const raw = this.replay;
    this.replay = null;
    if (!raw) return;
    try {
      const result = decode(raw, revision, receipt);
      if (result) return result;
    } catch { /* Unverifiable edits never supersede durable state. */ }
    this.clear();
    return undefined;
  }

  checkpoint(revision: number, edits: RememberedLayout): 'protected' | 'oversized' | 'unavailable' {
    return this.checkpointDelta(revision, rememberedLayoutDelta(edits));
  }

  checkpointDelta(revision: number, edits: RememberedLayoutDelta, flight?: RememberedWriteFlight): 'protected' | 'oversized' | 'unavailable' {
    if (!tables.some(table => edits[table]?.size) && edits.camera === undefined) { this.clear(); return 'protected'; }
    const raw = encode(revision, edits, flight);
    try {
      if (raw !== undefined) { sessionStorage.setItem(this.key, raw); return 'protected'; }
    } catch { /* Storage denied and quota exceeded have the same fallback. */ }
    this.clear();
    return raw === undefined ? 'oversized' : 'unavailable';
  }

  clear(): void {
    try { sessionStorage.removeItem(this.key); } catch { /* Best effort; a stale revision still cannot replay. */ }
  }
}

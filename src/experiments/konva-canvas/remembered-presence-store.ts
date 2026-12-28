import { isRememberedKey } from './remembered-map-model';
import { REMEMBERED_MAP_LIMITS, rememberedBytes, rememberedMapScope, scopeKeyFor } from './remembered-storage-schema';

export type PresenceSource = 'local' | 'http';
export interface ConfirmedPresence { readonly source: PresenceSource; readonly lastConfirmedAt: number }

export const PRESENCE_ROW_LIMIT = REMEMBERED_MAP_LIMITS.observationCards;
const BYTE_LIMIT = 2 * 1024 * 1024;
const DB_NAME = 'nodel.topology-canvas.presence.v1';
const TABLE = 'scopes';
const IO_TIMEOUT_MS = 1_500;
// Checkpoints normally run within 30 seconds. Reject stale batches from
// suspended tabs so obsolete deletion fences can be collected safely.
const CHECKPOINT_MAX_AGE_MS = 5 * 60_000;

interface ScopeRows {
  clearedThrough: number;
  expiredThrough: number;
  forgotten: Map<string, number>;
  rows: Map<string, ConfirmedPresence>;
}
type Mutation = { checkpoint: ReadonlyMap<string, ConfirmedPresence> } | { forget: ReadonlySet<string> | undefined; at: number };

export const isPresenceSource = (value: unknown): value is PresenceSource => value === 'local' || value === 'http';
export const isPresenceTime = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const emptyScope = (): ScopeRows => ({ clearedThrough: -1, expiredThrough: -1, forgotten: new Map(), rows: new Map() });
const isFence = (value: unknown, now: number): value is number => value === -1 || (isPresenceTime(value) && value <= now);

function decode(raw: unknown, now: number): ScopeRows {
  if (raw === undefined) return emptyScope();
  if (typeof raw !== 'string' || raw.length > BYTE_LIMIT || rememberedBytes(raw) > BYTE_LIMIT) throw new Error('Invalid presence scope');
  const bucket: unknown = JSON.parse(raw);
  if (!Array.isArray(bucket) || (bucket.length !== 2 && bucket.length !== 4)) throw new Error('Invalid presence scope');
  // A legacy scope's broad fence may stem from Clear; preserve it on migration.
  const [clearedThrough, entries, deleted = [], expiredThrough = -1] = bucket as unknown[];
  if (!isFence(clearedThrough, now) || !isFence(expiredThrough, now) || !Array.isArray(deleted) || deleted.length > PRESENCE_ROW_LIMIT ||
    !Array.isArray(entries) || entries.length > PRESENCE_ROW_LIMIT) throw new Error('Invalid presence scope');
  const forgotten = new Map<string, number>();
  for (const entry of deleted as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid presence deletion fence');
    const [key, at] = entry as unknown[];
    // Unlike a malformed positive, a malformed deletion cannot be ignored:
    // a stale writer could then restore the forgotten key.
    if (!isRememberedKey(key) || !isPresenceTime(at) || at > now || forgotten.has(key)) throw new Error('Invalid presence deletion fence');
    forgotten.set(key, at);
  }
  const rows = new Map<string, ConfirmedPresence>();
  for (const entry of entries as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 3) continue;
    const [key, source, lastConfirmedAt] = entry as unknown[];
    if (!isRememberedKey(key) || !isPresenceSource(source) || !isPresenceTime(lastConfirmedAt) || lastConfirmedAt > now ||
      lastConfirmedAt <= (forgotten.get(key) ?? -1)) continue;
    const old = rows.get(key);
    if (!old || old.lastConfirmedAt < lastConfirmedAt) rows.set(key, { source, lastConfirmedAt });
  }
  return { clearedThrough, expiredThrough, forgotten, rows };
}

function encode({ clearedThrough, expiredThrough, forgotten, rows }: ScopeRows): string {
  const raw = JSON.stringify([clearedThrough, Array.from(rows, ([key, row]) => [key, row.source, row.lastConfirmedAt]), [...forgotten], expiredThrough]);
  if (rememberedBytes(raw) > BYTE_LIMIT) throw new Error('Presence scope exceeds storage budget');
  return raw;
}

function applyMutation(scope: ScopeRows, mutation: Mutation, now: number): boolean {
  const staleThrough = now - CHECKPOINT_MAX_AGE_MS;
  let changed = false;
  for (const [key, at] of scope.forgotten) {
    if (at > staleThrough) continue;
    scope.forgotten.delete(key);
    // Even if the system clock rolls back later, these expired checkpoints
    // must not become eligible again after the per-key fence is gone.
    scope.expiredThrough = Math.max(scope.expiredThrough, at);
    changed = true;
  }
  if ('checkpoint' in mutation) {
    const floor = Math.max(scope.clearedThrough, scope.expiredThrough, staleThrough);
    for (const [key, row] of mutation.checkpoint) {
      const current = scope.rows.get(key);
      if (row.lastConfirmedAt > now || row.lastConfirmedAt <= Math.max(floor, scope.forgotten.get(key) ?? -1) ||
        (current && current.lastConfirmedAt >= row.lastConfirmedAt) || (!current && scope.rows.size >= PRESENCE_ROW_LIMIT)) continue;
      scope.rows.set(key, row);
      // The durable newer row now protects this key against stale writes.
      scope.forgotten.delete(key);
      changed = true;
    }
    return changed;
  }
  if (mutation.forget === undefined) {
    scope.clearedThrough = Math.max(scope.clearedThrough, mutation.at, now);
    scope.rows.clear();
    scope.forgotten.clear();
    return true;
  }
  for (const key of mutation.forget) {
    // The transaction may run after a newer observation has already been
    // checkpointed by another tab. Fence only observations at the cut or older.
    if ((scope.rows.get(key)?.lastConfirmedAt ?? -1) > mutation.at) continue;
    // Fail atomically at the cap rather than dropping active fences or
    // invalidating unrelated checkpoints. An absent row still needs a fence.
    if (!scope.forgotten.has(key) && scope.forgotten.size >= PRESENCE_ROW_LIMIT) throw new Error('Presence deletion fence budget exhausted');
    scope.forgotten.set(key, Math.max(scope.forgotten.get(key) ?? -1, mutation.at));
    scope.rows.delete(key);
    changed = true;
  }
  return changed;
}

/** Isolated from both the legacy map (including its writers) and portable layouts. */
export function openRememberedPresenceStore(win: Window, pathname: string) {
  const scopeKey = scopeKeyFor(rememberedMapScope(pathname));

  function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = win.indexedDB.open(DB_NAME, 1);
      let settled = false;
      const timer = win.setTimeout(() => fail(), IO_TIMEOUT_MS);
      function fail() {
        if (settled) return;
        settled = true;
        win.clearTimeout(timer);
        reject(new Error('Presence storage unavailable'));
      }
      request.onupgradeneeded = () => {
        if (settled) request.transaction?.abort();
        else request.result.createObjectStore(TABLE);
      };
      request.onblocked = request.onerror = fail;
      request.onsuccess = () => {
        const db = request.result;
        if (settled) { db.close(); return; }
        settled = true;
        win.clearTimeout(timer);
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }

  async function update(mutation?: Mutation, active = () => true): Promise<ReadonlyMap<string, ConfirmedPresence>> {
    const db = await open();
    try {
      if (!active()) return new Map();
      return await new Promise((resolve, reject) => {
        // Read/merge/write in one transaction. localStorage read/modify/write
        // cannot protect an update from a concurrent tab between those steps.
        const tx = mutation ? db.transaction(TABLE, 'readwrite', { durability: 'strict' }) : db.transaction(TABLE, 'readonly');
        const table = tx.objectStore(TABLE);
        const request = table.get(scopeKey);
        let result = new Map<string, ConfirmedPresence>();
        const abort = () => { try { tx.abort(); } catch { /* Already finished. */ } };
        const timer = win.setTimeout(abort, IO_TIMEOUT_MS);
        tx.onabort = () => { win.clearTimeout(timer); reject(new Error('Presence storage transaction aborted')); };
        tx.oncomplete = () => { win.clearTimeout(timer); resolve(result); };
        request.onsuccess = () => {
          if (!active()) return;
          try {
            let bucket: ScopeRows;
            const now = Date.now();
            try { bucket = decode(request.result, now); }
            catch (error) {
              // Only explicit Clear can replace an invalid envelope. Nothing
              // here can touch any layout, card, assignment, area or Undo.
              if (!mutation || 'checkpoint' in mutation || mutation.forget !== undefined) throw error;
              bucket = emptyScope();
            }
            if (mutation && applyMutation(bucket, mutation, now)) table.put(encode(bucket), scopeKey);
            result = bucket.rows;
          } catch { abort(); }
        };
      });
    } finally { db.close(); }
  }

  return {
    read: () => update(),
    checkpoint: (checkpoint: ReadonlyMap<string, ConfirmedPresence>, active: () => boolean) => update({ checkpoint }, active),
    remove: (at: number, forget?: string | ReadonlySet<string>) =>
      update({ at, forget: typeof forget === 'string' ? new Set([forget]) : forget && new Set(forget) })
  };
}

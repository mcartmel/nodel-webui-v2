import { REMEMBERED_MAP_LIMITS as limits, rememberedBytes, rememberedExtraTables, rememberedMapScope, scopeKeyFor } from './remembered-storage-schema';

export const REMEMBERED_DB_NAME = 'nodel.topology-canvas.remembered.v2';
export const REMEMBERED_DB_VERSION = 2;
export const REMEMBERED_DB_ROWS = 'rows';
export const rememberedTables = ['layout', 'cards', 'assignments', ...rememberedExtraTables] as const;
export type RememberedTable = typeof rememberedTables[number];
export type RememberedRawRows = ReadonlyMap<string, unknown> | null; // null = invalid or over budget
export interface RememberedRawSnapshot {
  readonly meta: unknown;
  readonly tables: Readonly<Record<RememberedTable, RememberedRawRows>>;
}
export interface RememberedRawChange {
  readonly meta?: string; // absent = verify CAS without advancing the revision
  readonly expectedMeta: unknown;
  readonly rows: readonly (readonly [RememberedTable, string, string | null])[];
  readonly reset?: readonly RememberedTable[];
}
export interface RememberedGuard {
  readonly signal?: AbortSignal;
  readonly receipt?: string;
  check(this: void): boolean;
}
export type RememberedWriteOutcome = 'committed' | 'conflict' | 'obsolete';
export interface RememberedAdapter {
  read(scope: string, signal?: AbortSignal): Promise<RememberedRawSnapshot>;
  write(scope: string, change: RememberedRawChange, guard?: RememberedGuard): Promise<RememberedWriteOutcome>;
}

export interface RememberedRawLayout {
  readonly meta: unknown;
  readonly rows: RememberedRawRows;
  readonly extras: Readonly<Pick<RememberedRawSnapshot['tables'], typeof rememberedExtraTables[number]>>;
}

interface ExistingLayoutReader {
  readExistingLayout(scope: string, signal?: AbortSignal): Promise<RememberedRawLayout | undefined>;
}

const counts: Record<RememberedTable, number> = {
  layout: limits.layoutCards + 1, cards: limits.observationCards, assignments: limits.assignments,
  routes: limits.routes, pendingRoutes: limits.routes, sizes: limits.sizes,
  representations: limits.representations, pendingRepresentations: limits.representations, areas: limits.areas
};
const byteLimit = (table: RememberedTable) => table === 'layout' ? limits.layoutBytes : table === 'sizes' ? limits.sizeBytes : table === 'areas' ? limits.areaBytes :
  table === 'routes' || table === 'pendingRoutes' ? limits.routeBytes :
    table === 'representations' || table === 'pendingRepresentations' ? limits.representationBytes : limits.observationBytes;
const key = (scope: string, table: string, id = '') => [scope, table, id];
const rowBytes = (id: string, raw: string) => rememberedBytes(id) + rememberedBytes(raw);
export { rowBytes as rememberedRowBytes };
const readBatch = 256;
// The assignment table can have many more pages than cards or positions.
// Request it first so the continuation can be queued while the browser is
// reading those other tables, still inside the same bounded snapshot.
const snapshotReadOrder: readonly RememberedTable[] = ['assignments', ...rememberedTables.filter(table => table !== 'assignments')];

/** Start just the bounded physical snapshot alongside module transfer. The
 * store still owns decoding, revision checks and every subsequent read. */
export function startRememberedRead(pathname: string) {
  const db = createIndexedDbRememberedAdapter();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  let key: string;
  try { key = scopeKeyFor(rememberedMapScope(pathname)); }
  catch { return undefined; } // The normal view-state read reports invalid scope.
  let first: Promise<RememberedRawSnapshot> | undefined = db.read(key, controller.signal);
  void first.catch(() => { /* Store receives the original rejection even if imports finish later. */ });
  const adapter: RememberedAdapter = {
    write: db.write.bind(db),
    async read(scope, signal) {
      const pending = first;
      first = undefined;
      if (!pending || scope !== key) {
        if (pending) cancel();
        return db.read(scope, signal);
      }
      if (signal?.aborted) cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      try { return await pending; }
      finally { signal?.removeEventListener('abort', cancel); }
    }
  };
  return { adapter, cancel };
}

export class RememberedAdapterError extends Error {
  constructor(readonly code: 'unavailable' | 'blocked' | 'quota' | 'aborted') {
    super(`Remembered storage: ${code}`);
  }
}

function fault(error: DOMException | null): RememberedAdapterError {
  return new RememberedAdapterError(error?.name === 'QuotaExceededError' ? 'quota' : 'unavailable');
}

/** One instance represents a browser profile's backing store; share it to test multiple clients. */
export function createMemoryRememberedAdapter(): RememberedAdapter {
  const scopes = new Map<string, { meta: unknown; tables: Record<RememberedTable, Map<string, unknown>> }>();
  const empty = () => ({ meta: undefined, tables: Object.fromEntries(rememberedTables.map(table => [table, new Map<string, unknown>()])) as
    Record<RememberedTable, Map<string, unknown>> });
  return {
    read(scope, signal) {
      if (signal?.aborted) return Promise.reject(new RememberedAdapterError('aborted'));
      const { meta, tables } = scopes.get(scope) ?? empty();
      const snapshot = empty().tables;
      for (const table of rememberedTables) snapshot[table] = new Map(tables[table]);
      return Promise.resolve({ meta, tables: snapshot });
    },
    write(scope, change, guard) {
      const data = scopes.get(scope) ?? empty();
      if (data.meta !== change.expectedMeta) return Promise.resolve('conflict');
      if (guard && (guard.signal?.aborted || !guard.check())) return Promise.resolve('obsolete');
      if (change.meta === undefined) return Promise.resolve('committed');
      for (const table of change.reset ?? []) data.tables[table].clear();
      for (const [table, id, body] of change.rows) {
        if (body === null) data.tables[table].delete(id);
        else data.tables[table].set(id, body);
      }
      data.meta = change.meta;
      scopes.set(scope, data);
      return Promise.resolve('committed');
    }
  };
}

/** Use a single object store so metadata CAS and any combination of row changes share a transaction. */
export function createIndexedDbRememberedAdapter({
  getFactory = () => globalThis.indexedDB, name = REMEMBERED_DB_NAME, openTimeoutMs = 1_500, transactionTimeoutMs = 5_000
}: { getFactory?: () => IDBFactory | undefined; name?: string; openTimeoutMs?: number; transactionTimeoutMs?: number } = {}): RememberedAdapter & ExistingLayoutReader {
  function open(signal?: AbortSignal): Promise<IDBDatabase>;
  function open(signal: AbortSignal | undefined, existingOnly: true): Promise<IDBDatabase | undefined>;
  function open(signal?: AbortSignal, existingOnly = false): Promise<IDBDatabase | undefined> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new RememberedAdapterError('aborted')); return; }
      let factory: IDBFactory | undefined;
      try {
        factory = getFactory();
        if (!factory) throw new RememberedAdapterError('unavailable');
      } catch { reject(new RememberedAdapterError('unavailable')); return; }
      let done = false;
      const cleanup = () => {
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      };
      const fail = (error: RememberedAdapterError) => { if (!done) { cleanup(); reject(error); } };
      const cancel = () => fail(new RememberedAdapterError('aborted'));
      const timer = setTimeout(() => fail(new RememberedAdapterError('blocked')), openTimeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      function start(factory: IDBFactory) {
        if (done) return;
        let request: IDBOpenDBRequest;
        try { request = existingOnly ? factory.open(name) : factory.open(name, REMEMBERED_DB_VERSION); }
        catch { fail(new RememberedAdapterError('unavailable')); return; }
        let absent = false;
        request.onupgradeneeded = (event) => {
          // A database may have disappeared after enumeration. Also handle browsers
          // without databases(): abort creation before anything can be committed.
          if (done || existingOnly || event.oldVersion !== 0) { absent = event.oldVersion === 0; request.transaction?.abort(); }
          else request.result.createObjectStore(REMEMBERED_DB_ROWS);
        };
        request.onblocked = () => fail(new RememberedAdapterError('blocked'));
        request.onerror = () => {
          if (!done && existingOnly && absent && request.error?.name === 'AbortError') { cleanup(); resolve(undefined); }
          else fail(fault(request.error));
        };
        request.onsuccess = () => {
          const db = request.result;
          if (done) { db.close(); return; }
          if (existingOnly && (db.version !== REMEMBERED_DB_VERSION || !db.objectStoreNames.contains(REMEMBERED_DB_ROWS))) {
            db.close(); fail(new RememberedAdapterError('unavailable')); return;
          }
          db.onversionchange = () => db.close();
          cleanup();
          resolve(db);
        };
      }
      try {
        if (existingOnly && typeof factory.databases === 'function') {
          const storage = factory;
          void storage.databases().then((list) => {
            if (done) return;
            if (list.some(db => db.name === name)) start(storage);
            else { cleanup(); resolve(undefined); }
          }, () => fail(new RememberedAdapterError('unavailable')));
        } else start(factory);
      } catch { fail(new RememberedAdapterError('unavailable')); }
    });
  }

  const range = (scope: string, table: RememberedTable) => IDBKeyRange.bound([scope, table], [scope, `${table}\0`], false, true);
  function transaction<T>(db: IDBDatabase, mode: IDBTransactionMode,
    start: (rows: IDBObjectStore, set: (result: T) => void, fail: (error: unknown) => void) => void,
    signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new RememberedAdapterError('aborted')); return; }
      // Ask for crash durability when supported; default browser durability is the fallback.
      const tx = mode === 'readwrite' ? db.transaction(REMEMBERED_DB_ROWS, mode, { durability: 'strict' }) : db.transaction(REMEMBERED_DB_ROWS, mode);
      let result: T;
      let failure: RememberedAdapterError | undefined;
      const abort = () => { try { tx.abort(); } catch { /* Already committing/completed. */ } };
      // Don't race the promise with a timeout: only the transaction's terminal
      // event can tell us whether cancellation won or the bytes already committed.
      const timer = setTimeout(() => { failure = new RememberedAdapterError('blocked'); abort(); }, transactionTimeoutMs);
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
      tx.oncomplete = () => { cleanup(); resolve(result); };
      tx.onerror = (event) => { failure ??= fault((event.target as IDBRequest).error ?? tx.error); };
      tx.onabort = () => {
        cleanup();
        reject(signal?.aborted ? new RememberedAdapterError('aborted') : failure ?? fault(tx.error));
      };
      signal?.addEventListener('abort', abort, { once: true });
      const fail = (error: unknown) => { failure = fault(error instanceof DOMException ? error : null); abort(); };
      try { start(tx.objectStore(REMEMBERED_DB_ROWS), (value) => { result = value; }, fail); }
      catch (error) { fail(error); }
    });
  }

  function readTables(db: IDBDatabase, scope: string, selected: readonly RememberedTable[], signal?: AbortSignal) {
    return transaction<RememberedRawSnapshot>(db, 'readonly', (rows, set) => {
      const tables = Object.fromEntries(rememberedTables.map(table => [table, null])) as Record<RememberedTable, RememberedRawRows>;
      const snapshot: { meta: unknown; tables: typeof tables } = { meta: undefined, tables };
      set(snapshot);
      const meta = rows.get(key(scope, 'meta'));
      meta.onsuccess = () => { snapshot.meta = meta.result; };
      for (const table of selected) {
        // Bounded pages avoid one browser round trip per row or an unbounded getAll on corrupt storage.
        const collected = new Map<string, unknown>();
        let bytes = 0;
        function page(after?: IDBValidKey) {
          const span = after === undefined ? range(scope, table) : IDBKeyRange.bound(after, [scope, `${table}\0`], true, true);
          const limit = Math.min(readBatch, counts[table] - collected.size + 1);
          function consume(length: number, keyAt: (i: number) => IDBValidKey, valueAt: (i: number) => unknown) {
            if (collected.size + length > counts[table]) return;
            for (let i = 0; i < length; i++) {
              const rowKey = keyAt(i);
              const id: unknown = Array.isArray(rowKey) && rowKey.length === 3 ? rowKey[2] : undefined;
              const body = valueAt(i);
              if (typeof id !== 'string' || typeof body !== 'string' || id.length > limits.rowBytes || body.length > limits.rowBytes) return;
              const cost = rowBytes(id, body);
              bytes += cost;
              if (cost > limits.rowBytes || bytes > byteLimit(table)) return;
              collected.set(id, body);
            }
            if (length < limit) tables[table] = collected;
            else page(keyAt(length - 1));
          }
          // One bounded index walk per page on browsers supporting paired reads.
          // Older runtimes keep their ordered key/value requests in this same snapshot.
          const paired = (rows as IDBObjectStore & { getAllRecords?: (options: { query: IDBKeyRange; count: number }) =>
            IDBRequest<Array<{ key: IDBValidKey; value: unknown }>> }).getAllRecords;
          if (paired) {
            const req = paired.call(rows, { query: span, count: limit });
            req.onsuccess = () => {
              const records = req.result;
              consume(records.length, i => records[i]!.key, i => records[i]!.value);
            };
            return;
          }
          const keys = rows.getAllKeys(span, limit);
          const bodies = rows.getAll(span, limit);
          bodies.onsuccess = () => {
            const ids = keys.result, values: unknown[] = bodies.result;
            if (ids.length === values.length) consume(ids.length, i => ids[i]!, i => values[i]);
          };
        }
        page();
      }
    }, signal);
  }

  return {
    async read(scope, signal) {
      const db = await open(signal);
      try { return await readTables(db, scope, snapshotReadOrder, signal); }
      finally { db.close(); }
    },
    async readExistingLayout(scope, signal) {
      const db = await open(signal, true);
      if (!db) return undefined;
      try {
        const { meta, tables } = await readTables(db, scope, ['layout', ...rememberedExtraTables], signal);
        return { meta, rows: tables.layout, extras: tables };
      } finally { db.close(); }
    },
    async write(scope, change, guard) {
      const db = await open(guard?.signal);
      let revoked = false;
      try {
        return await transaction<RememberedWriteOutcome>(db, change.meta === undefined ? 'readonly' : 'readwrite', (rows, set, fail) => {
          const metaKey = key(scope, 'meta');
          const owns = () => !guard || (!guard.signal?.aborted && guard.check());
          const request = rows.get(metaKey);
          request.onsuccess = () => {
            try {
              if (!owns()) { set('obsolete'); return; }
              if (request.result !== change.expectedMeta) { set('conflict'); return; }
              if (change.meta !== undefined) {
                for (const table of change.reset ?? []) rows.delete(range(scope, table));
                for (const [table, id, body] of change.rows) {
                  const rowKey = key(scope, table, id);
                  if (body === null) rows.delete(rowKey);
                  else rows.put(body, rowKey);
                }
                rows.put(change.meta, metaKey);
              }
              if (!guard) { set('committed'); return; }
              // Keep the transaction abortable until all prior requests and
              // their callbacks have run. Checking in oncomplete is too late:
              // IndexedDB has already committed by then.
              const fence = rows.get(metaKey);
              fence.onsuccess = () => {
                try {
                  if (!owns()) { rows.transaction.abort(); revoked = true; return; }
                  // Linearize authorization and commit in this same event.
                  rows.transaction.commit?.();
                  set('committed');
                } catch (error) { fail(error); }
              };
            } catch (error) { fail(error); }
          };
        }, guard?.signal);
      } catch (error) {
        if (revoked) return 'obsolete';
        throw error;
      } finally { db.close(); }
    }
  };
}

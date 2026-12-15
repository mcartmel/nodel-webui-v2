import { REMEMBERED_MAP_LIMITS, rememberedBytes } from './remembered-map-model';

export const REMEMBERED_DB_NAME = 'nodel.topology-canvas.remembered';
export const REMEMBERED_DB_VERSION = 1;
export const REMEMBERED_DB_ROWS = 'rows';
export const rememberedTables = ['layout', 'cards', 'assignments'] as const;
export type RememberedTable = typeof rememberedTables[number];
export type RememberedRawRows = ReadonlyMap<string, unknown> | null; // null = invalid or over budget
export interface RememberedRawSnapshot {
  readonly meta: unknown;
  readonly tables: Readonly<Record<RememberedTable, RememberedRawRows>>;
}
export interface RememberedRawChange {
  readonly meta: string;
  readonly expectedMeta: unknown;
  readonly rows: readonly (readonly [RememberedTable, string, string | null])[];
  readonly reset?: readonly RememberedTable[];
}
export interface RememberedGuard {
  readonly signal?: AbortSignal;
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
}

interface ExistingLayoutReader {
  readExistingLayout(scope: string, signal?: AbortSignal): Promise<RememberedRawLayout | undefined>;
}

const counts: Record<RememberedTable, number> = {
  layout: REMEMBERED_MAP_LIMITS.layoutCards + 1, cards: REMEMBERED_MAP_LIMITS.observationCards,
  assignments: REMEMBERED_MAP_LIMITS.assignments
};
const byteLimit = (table: RememberedTable) => table === 'layout' ? REMEMBERED_MAP_LIMITS.layoutBytes : REMEMBERED_MAP_LIMITS.observationBytes;
const key = (scope: string, table: string, id = '') => [scope, table, id];
const rowBytes = (id: string, raw: string) => rememberedBytes(id) + rememberedBytes(raw);
export { rowBytes as rememberedRowBytes };
const readBatch = 128;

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
  const empty = () => ({ meta: undefined, tables: { layout: new Map(), cards: new Map(), assignments: new Map() } });
  return {
    read(scope, signal) {
      if (signal?.aborted) return Promise.reject(new RememberedAdapterError('aborted'));
      const { meta, tables } = scopes.get(scope) ?? empty();
      return Promise.resolve({ meta, tables: { layout: new Map(tables.layout), cards: new Map(tables.cards), assignments: new Map(tables.assignments) } });
    },
    write(scope, change, guard) {
      const data = scopes.get(scope) ?? empty();
      if (data.meta !== change.expectedMeta) return Promise.resolve('conflict');
      if (guard && (guard.signal?.aborted || !guard.check())) return Promise.resolve('obsolete');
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
          if (done || existingOnly) { absent = event.oldVersion === 0; request.transaction?.abort(); }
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
      const tables: Record<RememberedTable, RememberedRawRows> = { layout: null, cards: null, assignments: null };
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
              if (typeof id !== 'string' || typeof body !== 'string' || id.length > REMEMBERED_MAP_LIMITS.rowBytes ||
                body.length > REMEMBERED_MAP_LIMITS.rowBytes) return;
              const cost = rowBytes(id, body);
              bytes += cost;
              if (cost > REMEMBERED_MAP_LIMITS.rowBytes || bytes > byteLimit(table)) return;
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
      try { return await readTables(db, scope, rememberedTables, signal); }
      finally { db.close(); }
    },
    async readExistingLayout(scope, signal) {
      const db = await open(signal, true);
      if (!db) return undefined;
      try {
        const { meta, tables } = await readTables(db, scope, ['layout'], signal);
        return { meta, rows: tables.layout };
      } finally { db.close(); }
    },
    async write(scope, change, guard) {
      const db = await open(guard?.signal);
      try {
        return await transaction<RememberedWriteOutcome>(db, 'readwrite', (rows, set, fail) => {
          const request = rows.get(key(scope, 'meta'));
          request.onsuccess = () => {
            try {
              if (guard && (guard.signal?.aborted || !guard.check())) { set('obsolete'); return; }
              if (request.result !== change.expectedMeta) { set('conflict'); return; }
              for (const table of change.reset ?? []) rows.delete(range(scope, table));
              for (const [table, id, body] of change.rows) {
                const rowKey = key(scope, table, id);
                if (body === null) rows.delete(rowKey);
                else rows.put(body, rowKey);
              }
              rows.put(change.meta, key(scope, 'meta'));
              set('committed');
            } catch (error) { fail(error); }
          };
        }, guard?.signal);
      } finally { db.close(); }
    }
  };
}

import { afterEach, expect, it, vi } from 'vitest';
import { NodePresence } from '../src/experiments/konva-canvas/node-presence';
import { openRememberedPresenceStore, PRESENCE_ROW_LIMIT } from '../src/experiments/konva-canvas/remembered-presence-store';

afterEach(() => vi.restoreAllMocks());

const a = 'simple:alpha', b = 'simple:beta', c = 'simple:charlie', d = 'simple:delta';
const positive = (lastConfirmedAt: number) => ({ source: 'local' as const, lastConfirmedAt });

/** Model one IDB scope record; make put visible only on transaction completion. */
function database(initial: unknown) {
  let disk = initial;
  const put = vi.fn();
  const transaction = vi.fn(() => {
    let aborted = false;
    let next: string | undefined;
    const request: { result: unknown; onsuccess?: () => void } = { result: disk };
    const table = { get: () => request, put(raw: string) { next = raw; put(raw); } };
    const tx: { oncomplete?: () => void; onabort?: () => void; abort(): void; objectStore(): typeof table } = {
      objectStore: () => table, abort() { aborted = true; this.onabort?.(); }
    };
    queueMicrotask(() => {
      request.onsuccess?.();
      if (aborted) return;
      if (next !== undefined) disk = next;
      tx.oncomplete?.();
    });
    return tx;
  });
  const win = { setTimeout, clearTimeout, indexedDB: { open() {
    const request: { result: unknown; onsuccess?: () => void } = { result: { transaction, close() { /* no-op */ } } };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  } } } as unknown as Window;
  return { store: openRememberedPresenceStore(win, '/topology-canvas.html'), put, transaction, win };
}

it('fences a batch in one transaction without deleting newer durable observations', async () => {
  // The write can wait in a queue while another tab checkpoints newer evidence.
  vi.spyOn(Date, 'now').mockReturnValue(200);
  const { store, transaction, put } = database(JSON.stringify([-1, [[a, 'local', 100], [b, 'local', 120], [c, 'local', 80]]]));
  expect(await store.remove(100, new Set([a, b, d]))).toEqual(new Map([[b, positive(120)], [c, positive(80)]]));
  expect(transaction).toHaveBeenCalledExactlyOnceWith('scopes', 'readwrite', { durability: 'strict' });
  expect(put).toHaveBeenCalledTimes(1);

  const stale = new Map([[a, positive(100)], [b, positive(99)], [d, positive(90)]]);
  expect(await store.checkpoint(stale, () => true)).toEqual(new Map([[b, positive(120)], [c, positive(80)]]));
  expect(put).toHaveBeenCalledTimes(1);
  expect((await store.checkpoint(new Map([[a, positive(101)], [d, positive(150)]]), () => true)).get(a)).toEqual(positive(101));
  expect(await store.read()).toEqual(new Map([[b, positive(120)], [c, positive(80)], [a, positive(101)], [d, positive(150)]]));
});

it('leaves all rows unchanged if any key would exceed the fence budget', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(200);
  const fences = Array.from({ length: PRESENCE_ROW_LIMIT - 1 }, (_, i) => [`simple:old${i}`, 80]);
  const { store, put } = database(JSON.stringify([-1, [[a, 'local', 100], [b, 'local', 75]], fences, -1]));
  await expect(store.remove(110, new Set([a, b]))).rejects.toThrow('Presence storage transaction aborted');
  expect(put).not.toHaveBeenCalled();
  expect(await store.read()).toEqual(new Map([[a, positive(100)], [b, positive(75)]]));
});

it('preserves another tab’s checkpoint between the primary write cut and delayed secondary cleanup', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(100);
  const { win, store: otherTab } = database(JSON.stringify([-1, [[a, 'local', 90], [b, 'local', 85]]]));
  const tab = new NodePresence(win, '/topology-canvas.html', true, vi.fn());
  const cutoff = Date.now();
  // A different connection checkpoints while the primary map write is waiting.
  now.mockReturnValue(120);
  await otherTab.checkpoint(new Map([[a, positive(120)]]), () => true);
  now.mockReturnValue(140);
  expect(await tab.forgetMany(new Set([a, b]), cutoff)).toBe(true);
  expect(await otherTab.read()).toEqual(new Map([[a, positive(120)]]));
  // The same transaction still fenced the stale sibling row against replay.
  expect(await otherTab.checkpoint(new Map([[b, positive(90)]]), () => true)).toEqual(new Map([[a, positive(120)]]));
  tab.dispose();
});

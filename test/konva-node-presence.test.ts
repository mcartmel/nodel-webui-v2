import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodePresence } from '../src/experiments/konva-canvas/node-presence';
import * as storage from '../src/experiments/konva-canvas/remembered-presence-store';

const key = 'simple:node';
const other = 'simple:other';
const survivor = 'simple:survivor';

type Rows = ReadonlyMap<string, storage.ConfirmedPresence>;
const positive = (lastConfirmedAt: number) => ({ source: 'local' as const, lastConfirmedAt });

function deferred() {
  let resolve!: (rows: Rows) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Rows>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function session() {
  const getStorage = vi.fn(() => { throw new Error('Live-only must not open storage'); });
  const win = Object.defineProperty({}, 'indexedDB', { get: getStorage }) as Window;
  const changed = vi.fn<(keys: ReadonlySet<string>) => void>();
  const presence = new NodePresence(win, '/topology', false, changed);
  return { changed, getStorage, presence };
}

describe('NodePresence session evidence', () => {
  it('requires two distinct complete absences for the latest confirmed source', async () => {
    const { presence, changed } = session();
    expect(presence.get(key)).toBeUndefined();
    presence.confirm(key, 'local', 100);
    presence.miss(key, 'http', 110);
    presence.miss(key, 'local', 100);
    expect(presence.get(key)).toEqual({ source: 'local', lastConfirmedAt: 100 });
    presence.miss(key, 'local', 120);
    presence.miss(key, 'local', 120);
    presence.miss(key, 'local', 110);
    presence.unresolved(key);
    expect(presence.get(key)).toEqual({ presence: 'missing', source: 'local', lastConfirmedAt: 100 });
    presence.miss(key, 'local', 130);
    expect(presence.get(key)?.presence).toBe('lost');
    presence.confirm(key, 'local', 90);
    expect(presence.get(key)?.presence).toBe('lost');
    presence.confirm(key, 'http', 140);
    presence.miss(key, 'local', 150);
    presence.miss(key, 'http', 139);
    expect(presence.get(key)).toEqual({ source: 'http', lastConfirmedAt: 140 });
    presence.confirm(other, 'local', 140);
    await Promise.resolve();
    expect(changed.mock.calls).toEqual([[new Set([key, other])]]);
  });

  it('accepts a reliable positive over a contradictory absence without replaying the misses', () => {
    const { presence } = session();
    presence.confirm(key, 'http', 100);
    presence.miss(key, 'http', 130);
    presence.miss(key, 'http', 150);
    expect(presence.get(key)?.presence).toBe('lost');
    presence.confirm(key, 'http', 120);
    presence.miss(key, 'http', 130);
    presence.miss(key, 'http', 150);
    expect(presence.get(key)).toEqual({ source: 'http', lastConfirmedAt: 120 });
    presence.miss(key, 'http', 160);
    expect(presence.get(key)?.presence).toBe('missing');
  });

  it('never turns unknown references red and ignores replayed or invalid observations', () => {
    const { presence } = session();
    for (let epoch = 1; epoch <= 2; epoch++) presence.miss(key, 'local', epoch);
    expect(presence.get(key)).toBeUndefined();
    presence.unresolved(key);
    for (let epoch = 3; epoch <= 5; epoch++) {
      presence.unresolved(key);
      presence.miss(key, 'http', epoch);
    }
    presence.confirm(key, 'http', NaN);
    expect(presence.get(key)).toEqual({ presence: 'unresolved' });
    presence.confirm(key, 'http', 20);
    presence.miss(key, 'http', 30);
    presence.confirm(key, 'http', 20);
    expect(presence.get(key)?.presence).toBe('missing');
  });

  it('forgets or clears only the intended in-memory rows, and cancels publication on dispose', async () => {
    const { presence, changed, getStorage } = session();
    presence.confirm(key, 'local', 100);
    presence.unresolved(other);
    await Promise.resolve();
    changed.mockClear();
    presence.forget(key);
    expect(presence.get(key)).toBeUndefined();
    expect(presence.get(other)?.presence).toBe('unresolved');
    await Promise.resolve();
    expect(changed.mock.calls).toEqual([[new Set([key])]]);
    const cleared = presence.clear();
    presence.dispose();
    expect(await cleared).toBe(true);
    presence.confirm(key, 'http', 150);
    expect(presence.get(other)).toBeUndefined();
    expect(presence.get(key)).toBeUndefined();
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(getStorage).not.toHaveBeenCalled();
  });
});

function rememberedSession(read: Promise<Rows> = Promise.resolve(new Map())) {
  const remove = vi.fn<ReturnType<typeof storage.openRememberedPresenceStore>['remove']>().mockResolvedValue(new Map());
  const checkpoint = vi.fn<ReturnType<typeof storage.openRememberedPresenceStore>['checkpoint']>().mockImplementation(async rows => rows);
  vi.spyOn(storage, 'openRememberedPresenceStore').mockReturnValue({ read: () => read, remove, checkpoint });
  const win = { setTimeout, clearTimeout } as unknown as Window;
  const changed = vi.fn<(keys: ReadonlySet<string>) => void>();
  const presence = new NodePresence(win, '/topology', true, changed);
  return { presence, changed, remove, checkpoint };
}

describe('NodePresence committed batch cleanup', () => {
  it('reports failed Clear without restoring stale rows or restarting checkpoints', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const restore = deferred();
    const { presence, remove, checkpoint, changed } = rememberedSession(restore.promise);
    remove.mockRejectedValueOnce(new Error('IDB aborted'));
    presence.confirm(key, 'local', 90);
    expect(presence.get(other)).toBeUndefined();
    await Promise.resolve();
    changed.mockClear();
    const cleared = presence.clear();
    expect(presence.get(key)).toBeUndefined();
    expect(await cleared).toBe(false);
    expect(remove).toHaveBeenCalledExactlyOnceWith(100, undefined);
    restore.resolve(new Map([[key, positive(90)], [other, positive(80)]]));
    await Promise.resolve();
    expect(changed.mock.calls).toEqual([[new Set([key])]]);
    expect(presence.get(key)).toBeUndefined();
    expect(presence.get(other)).toBeUndefined();
    presence.confirm(key, 'http', 101);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(presence.get(key)).toEqual({ source: 'http', lastConfirmedAt: 101 });
    expect(checkpoint).not.toHaveBeenCalled();
    presence.dispose();
  });

  it('fences a pending restore and coalesces removals and notifications', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const restore = deferred();
    const { presence, changed, remove } = rememberedSession(restore.promise);
    presence.confirm(key, 'local', 75);
    presence.unresolved(other);
    expect(presence.get(survivor)).toBeUndefined(); // Register interest before hydration.
    await Promise.resolve();
    changed.mockClear();

    const stored = presence.forgetMany(new Set([key, other]));
    expect(presence.get(key)).toBeUndefined();
    expect(presence.get(other)).toBeUndefined();
    restore.resolve(new Map([[key, positive(90)], [other, positive(90)], [survivor, positive(80)]]));
    expect(await stored).toBe(true);
    expect(changed.mock.calls).toEqual([[new Set([key, other])], [new Set([survivor])]]);
    expect(presence.get(key)).toBeUndefined();
    expect(presence.get(other)).toBeUndefined();
    expect(presence.get(survivor)).toEqual(positive(80));
    expect(remove).toHaveBeenCalledExactlyOnceWith(100, new Set([key, other]));
    presence.dispose();
  });

  it('writes a post-removal positive after the pending removal, even when removal fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const { presence, remove, checkpoint } = rememberedSession();
    const oldFlight = deferred();
    const removal = deferred();
    checkpoint.mockReturnValueOnce(oldFlight.promise);
    remove.mockReturnValueOnce(removal.promise);
    presence.confirm(key, 'local', 90);
    await vi.advanceTimersByTimeAsync(0);
    expect(checkpoint).toHaveBeenCalledTimes(1);

    const stored = presence.forgetMany(new Set([key, other]));
    vi.setSystemTime(101);
    presence.confirm(key, 'http', 101);
    expect(remove).not.toHaveBeenCalled();
    oldFlight.resolve(new Map());
    await vi.advanceTimersByTimeAsync(1);
    expect(remove).toHaveBeenCalledExactlyOnceWith(100, new Set([key, other]));
    expect(checkpoint).toHaveBeenCalledTimes(1);
    removal.reject(new Error('IDB aborted'));
    expect(await stored).toBe(false);
    expect(presence.get(key)).toEqual({ source: 'http', lastConfirmedAt: 101 });
    expect(presence.get(other)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(checkpoint).toHaveBeenCalledTimes(2);
    expect(checkpoint.mock.lastCall?.[0]).toEqual(new Map([[key, { source: 'http', lastConfirmedAt: 101 }]]));
    presence.dispose();
  });

  it('keeps observations newer than the forget cut if a late read captured them', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const restore = deferred();
    const { presence } = rememberedSession(restore.promise);
    const stored = presence.forgetMany(new Set([key, other]));
    vi.setSystemTime(102);
    restore.resolve(new Map([[key, positive(101)], [other, positive(100)]]));
    await stored;
    expect(presence.get(key)).toEqual(positive(101));
    expect(presence.get(other)).toBeUndefined();
    presence.dispose();
  });

  it('uses the earlier primary write cut for a newer pending checkpoint and a late restore', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(110);
    const restore = deferred();
    const { presence, checkpoint, remove } = rememberedSession(restore.promise);
    presence.confirm(key, 'local', 110);
    vi.setSystemTime(130); // The primary write settled after this new observation.
    const stored = presence.forgetMany(new Set([key, other, survivor]), 100);
    restore.resolve(new Map([[key, positive(90)], [other, positive(120)], [survivor, positive(100)]]));
    expect(await stored).toBe(true);
    expect(remove).toHaveBeenCalledExactlyOnceWith(100, new Set([key, other, survivor]));
    expect(presence.get(key)).toEqual(positive(110));
    expect(presence.get(other)).toEqual(positive(120));
    expect(presence.get(survivor)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(checkpoint).toHaveBeenCalledExactlyOnceWith(new Map([[key, positive(110)]]), expect.any(Function));
    presence.dispose();
  });
});

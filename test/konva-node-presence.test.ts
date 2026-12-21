import { describe, expect, it, vi } from 'vitest';
import { NodePresence } from '../src/experiments/konva-canvas/node-presence';

const key = 'simple:node';
const other = 'simple:other';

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
    presence.clear();
    presence.dispose();
    presence.confirm(key, 'http', 150);
    expect(presence.get(other)).toBeUndefined();
    expect(presence.get(key)).toBeUndefined();
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(getStorage).not.toHaveBeenCalled();
  });
});

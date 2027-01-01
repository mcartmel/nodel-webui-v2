import * as simpleName from '../src/experiments/konva-canvas/local-simple-name';
import { signalAliasKey } from '../src/data/signal-alias';

describe('signalAliasKey', () => {
  it('caches exact spellings and returns matching Java keys', () => {
    const comparator = vi.spyOn(simpleName, 'javaSimpleNameKey');
    try {
      expect(signalAliasKey('Cache Name')).toBe('simple:cachename');
      expect(signalAliasKey('Cache Name')).toBe('simple:cachename');
      expect(signalAliasKey('CacheName')).toBe('simple:cachename');
      expect(comparator).toHaveBeenCalledTimes(2);
    } finally {
      comparator.mockRestore();
    }
  });

  it('clears at the cache bound and recomputes evicted names', () => {
    const comparator = vi.spyOn(simpleName, 'javaSimpleNameKey');
    try {
      const name = 'EvictionSentinel';
      const key = signalAliasKey(name);
      const callsBeforeFill = comparator.mock.calls.length;
      for (let index = 0; index < 2_001; index += 1) {
        signalAliasKey(`eviction-fixed-${index}`);
      }
      expect(comparator).toHaveBeenCalledTimes(callsBeforeFill + 2_001);
      expect(signalAliasKey(name)).toBe(key);
      expect(comparator).toHaveBeenCalledTimes(callsBeforeFill + 2_002);
    } finally {
      comparator.mockRestore();
    }
  });

  it.each([
    ['Device Temp', 'devicetemp'],
    ['A (old) B // note', 'ab'],
    ['Café 2', 'cafe2']
  ])('follows Java SimpleName reduction for %s', (name, reduced) => {
    expect(signalAliasKey(name)).toBe(`simple:${reduced}`);
  });
});

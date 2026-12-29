import { describe, expect, it } from 'vitest';
import { FootprintPreferences, footprintPreferenceId, isReadableEnabled } from '../src/experiments/konva-canvas/footprint-preferences';

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

describe('footprint preferences', () => {
  it('enables readable behavior by default and reserves explicit zero for legacy mode', () => {
    expect(isReadableEnabled(undefined)).toBe(true);
    expect(isReadableEnabled('1')).toBe(true);
    expect(isReadableEnabled('0')).toBe(false);
  });

  it('round-trips only explicit per-card overrides and resets to Auto', () => {
    const storage = new MemoryStorage() as unknown as Storage;
    const first = new FootprintPreferences(storage);
    expect(first.get('logical identity')).toBe('auto');
    first.set('logical identity', 'expand');
    const restored = new FootprintPreferences(storage);
    expect(restored.get('logical identity')).toBe('expand');
    restored.set('logical identity', 'compact');
    expect(new FootprintPreferences(storage).get('logical identity')).toBe('compact');
    restored.set('logical identity', 'auto');
    expect(new FootprintPreferences(storage).get('logical identity')).toBe('auto');
  });

  it('round-trips strict Custom integer requests and rejects invalid values from store or caller', () => {
    const storage = new MemoryStorage() as unknown as Storage;
    const preferences = new FootprintPreferences(storage);
    preferences.set('custom card', 'custom', undefined, 24);
    expect(new FootprintPreferences(storage).preference('custom card')).toEqual({ mode: 'custom', rows: 24 });
    expect(() => preferences.set('bad', 'custom', undefined, 1.5)).toThrow(RangeError);
  });

  it('uses opaque Java-code-unit identities and falls back to memory on storage failure', () => {
    const storage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } } as unknown as Storage;
    const preferences = new FootprintPreferences(storage);
    preferences.set('name\ud800', 'compact');
    expect(preferences.get('name\ud800')).toBe('compact');
    expect(footprintPreferenceId('name\ud800')).not.toContain('name');
    expect(footprintPreferenceId('name')).not.toBe(footprintPreferenceId('name\ud800'));
  });
});

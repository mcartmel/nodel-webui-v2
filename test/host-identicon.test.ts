import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearHostIconCache, generateHostIcon, generateHostIconDataUri, hasHostIconCached, HOST_ICON_CACHE_LIMIT, hostIconCacheSize
} from '../src/icons/host-identicon';
import { createHostImageCache } from '../src/experiments/konva-canvas/host-image-cache';

afterEach(() => {
  clearHostIconCache();
  vi.unstubAllGlobals();
});

describe('host identicons', () => {
  it('keeps stable output for exact hostname, address and port keys', () => {
    const hosts = ['nodel.example', 'nodel.example:8443', '192.0.2.8:8085', '[2001:db8::1]:8085', 'Alias.example'];
    const icons = hosts.map(generateHostIcon);
    expect(hosts.map(generateHostIcon)).toEqual(icons);
    expect(new Set(icons).size).toBe(hosts.length);
    expect(generateHostIconDataUri(hosts[0]!)).toBe(`data:image/svg+xml;base64,${icons[0]}`);
    expect(atob(icons[0]!)).toContain('<svg');
  });

  it('keeps a bounded LRU of generated SVGs', () => {
    for (let index = 0; index < HOST_ICON_CACHE_LIMIT; index += 1) generateHostIcon(`host-${index}`);
    expect(hostIconCacheSize()).toBe(HOST_ICON_CACHE_LIMIT);
    generateHostIcon('host-0'); // Promote oldest entry.
    generateHostIcon(`host-${HOST_ICON_CACHE_LIMIT}`);
    expect(hostIconCacheSize()).toBe(HOST_ICON_CACHE_LIMIT);
    expect(hasHostIconCached('host-0')).toBe(true);
    expect(hasHostIconCached('host-1')).toBe(false);
    expect(generateHostIcon('host-0')).toBe(generateHostIcon('host-0'));
  });
});

describe('decoded host image cache', () => {
  it('deduplicates concurrent decode requests and returns the same image', async () => {
    const created: Array<{ image: HTMLImageElement; finish: () => void }> = [];
    class FakeImage {
      onload: ((event: Event) => void) | null = null;
      onerror: ((event: Event | string) => void) | null = null;
      set src(_value: string) {
        created.push({ image: this as unknown as HTMLImageElement, finish: () => this.onload?.(new Event('load')) });
      }
    }
    vi.stubGlobal('Image', FakeImage);
    const cache = createHostImageCache();
    const first = cache.load('remote.example:7443');
    const second = cache.load('remote.example:7443');
    expect(created).toHaveLength(1);
    created[0]!.finish();
    await expect(second).resolves.toBe(await first);
  });

  it('evicts over capacity, retries failed decodes, and does not retain late completions after clear', async () => {
    const created: Array<{ image: HTMLImageElement; finish: () => void; fail: () => void }> = [];
    class FakeImage {
      onload: ((event: Event) => void) | null = null;
      onerror: ((event: Event | string) => void) | null = null;
      set src(_value: string) {
        created.push({
          image: this as unknown as HTMLImageElement,
          finish: () => this.onload?.(new Event('load')),
          fail: () => this.onerror?.(new Event('error'))
        });
      }
    }
    vi.stubGlobal('Image', FakeImage);
    const cache = createHostImageCache();
    const pending = cache.load('pending.example');
    cache.clear();
    created[0]!.finish();
    await expect(pending).rejects.toThrow('was cleared');
    const retried = cache.load('pending.example');
    expect(created).toHaveLength(2);
    created[1]!.fail();
    await expect(retried).rejects.toThrow('could not be decoded');
    const retryAfterFailure = cache.load('pending.example');
    expect(created).toHaveLength(3);
    created[2]!.finish();
    await retryAfterFailure;

    const many = createHostImageCache();
    for (let index = 0; index < 257; index += 1) {
      const promise = many.load(`host-${index}`);
      created.at(-1)!.finish();
      await promise;
    }
    const evicted = many.load('host-0');
    created.at(-1)!.finish();
    await evicted;
    expect(created).toHaveLength(261); // The oldest decoded image was evicted.
    many.clear();
  });
});

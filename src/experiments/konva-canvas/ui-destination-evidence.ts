import type { RemoteUiDestination } from './enrichment-transport';

interface Claims {
  inventory?: RemoteUiDestination | null;
  exact?: RemoteUiDestination | null;
}

/** One read-only, revocable view shared by every batch of a scan. */
export function createUiDestinationEvidence() {
  const claims = new Map<string, Claims>();
  let visible = false;

  function get(key: string): string | undefined {
    if (!visible) return;
    const pair = claims.get(key);
    if (!pair || pair.inventory === null || pair.exact === null) return;
    const inventory = pair.inventory?.();
    const exact = pair.exact?.();
    // Neither a before-quarantine positive nor an alternative source can
    // replace a revoked or conflicting claim in the same scan.
    if ((pair.inventory && !inventory) || (pair.exact && !exact) || (inventory && exact && inventory !== exact)) return;
    return exact ?? inventory;
  }

  function* entries(): Generator<[string, string], undefined> {
    if (!visible) return undefined;
    for (const key of claims.keys()) {
      const value = get(key);
      if (value !== undefined) yield [key, value];
    }
    return undefined;
  }

  const view: ReadonlyMap<string, string> = Object.freeze({
    get,
    has: (key: string) => get(key) !== undefined,
    get size() { let count = 0; for (const _ of entries()) count += 1; return count; },
    entries,
    [Symbol.iterator]: entries,
    *keys(): Generator<string, undefined> { for (const [key] of entries()) yield key; return undefined; },
    *values(): Generator<string, undefined> { for (const [, value] of entries()) yield value; return undefined; },
    forEach(callback: (value: string, key: string, map: ReadonlyMap<string, string>) => void, thisArg?: unknown) {
      for (const [key, value] of entries()) callback.call(thisArg, value, key, view);
    }
  });

  return {
    view,
    set(key: string, source: keyof Claims, claim: RemoteUiDestination | null) {
      let pair = claims.get(key);
      if (!pair) claims.set(key, pair = {});
      pair[source] = claim;
    },
    confirmInventory() {
      if (visible) return false;
      visible = true;
      return true;
    },
    forget(key: string) { claims.delete(key); },
    clear(this: void) { visible = false; claims.clear(); }
  };
}

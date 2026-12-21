export const originReachableMs = 120_000;
export const originUnreachableMs = 30_000;
const maxOrigins = 512;

type Hint = { readonly state: 'reachable' | 'unreachable'; readonly source: 'probe' | 'get'; readonly expiresAt: number };
type Flight = { readonly controller: AbortController; readonly promise: Promise<boolean> };
type Lookup = Hint | { readonly state: 'in-flight' | 'draining'; readonly promise: Promise<boolean> } |
  { readonly state: 'unknown' | 'capacity' | 'unavailable' };

function originKey(input: string): string | undefined {
  try {
    const url = new URL(input);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash) return url.origin;
  } catch { /* Not an origin. */ }
  return undefined;
}

/** Per-session scheduling hints, never node/URL authority. No timers, fetches,
 * or hidden retries. Call startProbe only from a metered dispatch and hold its
 * physical lease until the callback's promise actually settles. */
export function createOriginHints(now: () => number = () => performance.now()) {
  const hints = new Map<string, Hint>();
  const flights = new Map<string, Flight>();
  let disposed = false;

  function hintFor(key: string) {
    const hint = hints.get(key);
    if (hint && now() < hint.expiresAt) return hint;
    hints.delete(key);
    return undefined;
  }

  function get(key: string): Lookup {
    if (disposed) return { state: 'unavailable' };
    const hint = hintFor(key);
    if (hint) return hint;
    const flight = flights.get(key);
    return flight ? { state: flight.controller.signal.aborted ? 'draining' : 'in-flight', promise: flight.promise } : { state: 'unknown' };
  }

  function store(key: string, reachable: boolean, source: Hint['source']) {
    if (hints.size >= maxOrigins && !hints.has(key)) {
      for (const candidate of hints.keys()) hintFor(candidate);
      if (hints.size >= maxOrigins) hints.delete(hints.keys().next().value!);
    }
    hints.set(key, Object.freeze({ state: reachable ? 'reachable' : 'unreachable', source,
      expiresAt: now() + (reachable ? originReachableMs : originUnreachableMs) }));
  }

  function invalidate() {
    hints.clear();
    // Keep the coalescing slot until actual settlement, even after abort.
    for (const flight of flights.values()) flight.controller.abort();
  }

  return {
    get(origin: string): Lookup {
      const key = originKey(origin);
      return key ? get(key) : { state: 'unavailable' };
    },
    /** Stamp only a real, still-current readable GET, not a host probe. */
    recordGetSuccess(origin: string) {
      const key = originKey(origin);
      if (!disposed && key) store(key, true, 'get');
    },
    startProbe(origin: string, start: (signal: AbortSignal) => Promise<boolean>): Lookup {
      const key = originKey(origin);
      if (!key || disposed) return { state: 'unavailable' };
      const existing = get(key);
      if (existing.state !== 'unknown') return existing;
      if (flights.size >= maxOrigins) return { state: 'capacity' };
      const controller = new AbortController();
      let resolve!: (result: Promise<boolean>) => void, reject!: (error: unknown) => void;
      const physical = new Promise<boolean>((yes, no) => { resolve = yes; reject = no; });
      const promise = physical.then((reachable) => {
        controller.signal.throwIfAborted();
        if (hintFor(key)?.source !== 'get') store(key, reachable, 'probe');
        return reachable;
      }).finally(() => { flights.delete(key); });
      flights.set(key, { controller, promise });
      // Reserve before dispatch, then start under the caller's current authority
      // in this turn. No later subscriber inherits that caller's lifetime.
      try { resolve(start(controller.signal)); }
      catch (error) { reject(error); }
      return { state: 'in-flight', promise };
    },
    /** Use the union for the session, not a single owner's list or a partial inventory. */
    retainAdvertisedOrigins(origins: ReadonlySet<string>) {
      for (const key of hints.keys()) if (!origins.has(key)) hints.delete(key); else hintFor(key);
      for (const [key, flight] of flights) if (!origins.has(key)) flight.controller.abort();
    },
    invalidate,
    dispose() { disposed = true; invalidate(); }
  };
}

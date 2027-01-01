import Identicon from 'identicon.js';
import h64 from 'xxhashjs/lib/xxhash64.js';

export const HOST_ICON_CACHE_LIMIT = 256;

// Key by the exact displayed host. In particular, do not fold case, aliases,
// addresses, or ports: those are distinct identifiers in the UI.
const hostIcons = new Map<string, string>();

function cachedHostIcon(host: string): string {
  const cached = hostIcons.get(host);
  if (cached !== undefined) {
    hostIcons.delete(host);
    hostIcons.set(host, cached);
    return cached;
  }

  const hash = h64(host, 0x4e6f64656c).toString(16).padStart(16, '0');
  const svg = new Identicon(hash, {
    background: [255, 255, 255, 0],
    margin: 0.1,
    size: 20,
    format: 'svg'
  }).toString();
  hostIcons.set(host, svg);
  if (hostIcons.size > HOST_ICON_CACHE_LIMIT) hostIcons.delete(hostIcons.keys().next().value!);
  return svg;
}

export function generateHostIcon(host: string): string {
  return cachedHostIcon(host);
}

export function generateHostIconDataUri(host: string): string {
  return `data:image/svg+xml;base64,${generateHostIcon(host)}`;
}

/** Test/diagnostic hooks; clearing only affects this document's in-memory cache. */
export function clearHostIconCache(): void {
  hostIcons.clear();
}

export function hostIconCacheSize(): number {
  return hostIcons.size;
}

export function hasHostIconCached(host: string): boolean {
  return hostIcons.has(host);
}

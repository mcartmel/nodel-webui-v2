// Keep the physical read independent of the graph, geometry and decoder chunks.
import { isWellFormedUtf16 } from '../../utils/node-name';

export const rememberedExtraTables = ['routes', 'pendingRoutes', 'sizes', 'representations', 'pendingRepresentations', 'areas'] as const;

// Initial experiment limits, not a retention/eviction policy. Reject oversized changes atomically.
export const REMEMBERED_MAP_LIMITS = {
  nameUnits: 256, keyUnits: 1024, pathnameUnits: 2048,
  layoutCards: 4096, layoutBytes: 2 * 1024 * 1024,
  routes: 24_000, routeBytes: 8 * 1024 * 1024,
  representations: 24_000, representationBytes: 8 * 1024 * 1024,
  sizes: 4096, sizeBytes: 1024 * 1024,
  areas: 256, areaBytes: 128 * 1024,
  observationCards: 4096, assignments: 24_000, observationBytes: 8 * 1024 * 1024,
  rowBytes: 16 * 1024
} as const;

/** The IDB origin is implicit. There is no synthetic or remote-URL source. */
export interface RememberedMapScope {
  readonly pathname: string;
  readonly source: 'real';
}

export function rememberedMapScope(pathname: string): RememberedMapScope {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.length > REMEMBERED_MAP_LIMITS.pathnameUnits ||
    /[?#\\]/u.test(pathname) || !isRememberedText(pathname, REMEMBERED_MAP_LIMITS.pathnameUnits)) throw new Error('Invalid remembered map pathname');
  return { pathname, source: 'real' };
}

export const scopeKeyFor = ({ pathname, source }: RememberedMapScope) => JSON.stringify([pathname, source]);

export function isRememberedText(value: unknown, max: number = REMEMBERED_MAP_LIMITS.nameUnits): value is string {
  if (typeof value !== 'string' || !value.length || value.length > max || !isWellFormedUtf16(value)) return false;
  for (let i = 0; i < value.length; ++i) {
    const c = value.charCodeAt(i);
    if (c < 32 || (c >= 127 && c <= 159)) return false;
  }
  return true;
}

const encoder = new TextEncoder();
// Keys and canonical JSON are commonly ASCII. Avoid allocating two UTF-8
// buffers per row for each of the independent disk and decoder budget checks.
export const rememberedBytes = (raw: string) => /[\u0080-\u{10ffff}]/u.test(raw) ? encoder.encode(raw).length : raw.length;

import { decodeLayoutArea, type LayoutArea } from './layout-area';
import { decodeRememberedCamera, decodeRememberedPosition, decodeRememberedRoute, decodeRememberedSize, decodePendingRepresentation, decodeRememberedRepresentation,
  isRememberedKey, isRouteFingerprint, rememberedBytes, REMEMBERED_MAP_LIMITS, type PendingRoutePreference, type PendingRepresentation, type RememberedLayout, type RememberedSize } from './remembered-map-model';
import { decodeRememberedRouteGeometry, type RememberedRouteGeometry } from './remembered-route-geometry';
import { portableRouteFingerprint } from './portable-route-fingerprint';
import type { SessionCamera, SessionCardPosition } from './session-layout';

export const PORTABLE_LAYOUT_VERSION = 3;
const AREA_FREE_VERSION = 2;
export const PORTABLE_LAYOUT_MAX_CARDS = REMEMBERED_MAP_LIMITS.layoutCards;
// Covers the maximum retained layout, route and size tables plus JSON framing.
export const PORTABLE_LAYOUT_MAX_BYTES = 24 * 1024 * 1024;
const FORMAT = 'nodel-topology-layout';
const encoder = new TextEncoder();
export type PortableLayoutError = 'too-large' | 'malformed' | 'unsupported-version' | 'invalid-identity' |
  'duplicate-identity' | 'invalid-position' | 'invalid-camera' | 'invalid-source' | 'too-many-cards' | 'invalid-preference' |
  'invalid-area' | 'duplicate-area-id' | 'too-many-areas' | 'area-byte-limit-exceeded';
// v2 retains its original decoded shape; only v3 needs to distinguish an empty areas array from v2.
export type PortableLayoutDecode = { readonly ok: true; readonly layout: RememberedLayout; readonly version?: typeof PORTABLE_LAYOUT_VERSION;
  readonly sourcePage?: string; readonly wireStyle?: PortableWireStyle } |
  { readonly ok: false; readonly error: PortableLayoutError };
type PortableRoute = { readonly fingerprint: string; readonly ownerKey: string; readonly targetKey: string; readonly geometry: RememberedRouteGeometry };
type PortableSize = { readonly key: string } & (
  { readonly mode: 'auto' | 'expand' } |
  { readonly mode: 'compact'; readonly compactRows?: { readonly left: number; readonly right: number } } |
  { readonly mode: 'custom'; readonly rows: number }
);
/** File-only metadata. The canvas never applies it or stores it in IndexedDB. */
export type PortableWireStyle = 'automatic' | 'routed' | 'curved';
const validStyle = (value: unknown): value is PortableWireStyle => value === 'automatic' || value === 'routed' || value === 'curved';
function pathname(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > REMEMBERED_MAP_LIMITS.pathnameUnits || /[?#\\]/u.test(value)) return false;
  for (let i = 0; i < value.length; i++) { const c = value.charCodeAt(i); if (c < 32 || (c >= 127 && c <= 159)) return false; }
  return true;
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function exact(value: Record<string, unknown>, keys: readonly string[]) { return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
function dup(raw: string): boolean {
  let i = 0;
  const ws = () => { while (/\s/u.test(raw[i] ?? '') && raw[i] !== '') i++; };
  const str = () => { const start = i++; while (i < raw.length) { if (raw[i] === '\\') i += 2; else if (raw[i++] === '"') return JSON.parse(raw.slice(start, i)) as string; } return ''; };
  const val = (depth = 0): boolean => { if (depth > 16) return true; ws(); if (raw[i] === '"') { str(); return false; }
    if (raw[i] === '{') { i++; ws(); const keys = new Set<string>(); if (raw[i] === '}') { i++; return false; }
      while (i < raw.length) { ws(); const k = str(); if (keys.has(k)) return true; keys.add(k); ws(); i++; if (val(depth + 1)) return true; ws(); if (raw[i++] === '}') return false; } }
    if (raw[i] === '[') { i++; ws(); if (raw[i] === ']') { i++; return false; } while (i < raw.length) { if (val(depth + 1)) return true; ws(); if (raw[i++] === ']') return false; } }
    while (i < raw.length && !/[\s,\]}]/u.test(raw[i] ?? '')) i++; return false; };
  return val();
}
const sorted = <T>(rows: ReadonlyMap<string, T>) => [...rows].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
// Match the durable area table's UTF-8 budget, including the row ID as key.
const areaRowBytes = (area: LayoutArea) => rememberedBytes(area.id) + rememberedBytes(JSON.stringify(area));

/** Stable operator intent: v2 without areas, v3 with areas. No raw binding data or renderer state. */
export function encodePortableLayout(layout: RememberedLayout, sourcePage?: string, wireStyle?: PortableWireStyle): string {
  if (sourcePage !== undefined && !pathname(sourcePage)) throw new TypeError('Invalid source page');
  if (layout.cards.size > PORTABLE_LAYOUT_MAX_CARDS) throw new RangeError('Too many layout positions');
  const cards = sorted(layout.cards);
  for (const [key, value] of cards) if (!isRememberedKey(key) || !decodeRememberedPosition(value)) throw new TypeError('Invalid position identity');
  if (layout.camera && !decodeRememberedCamera(layout.camera)) throw new TypeError('Invalid camera');
  if (layout.routes?.size) throw new TypeError('Accepted routes require asynchronous portable export');
  const pending = layout.pendingRoutes ?? new Map<string, PendingRoutePreference>();
  if (pending.size > REMEMBERED_MAP_LIMITS.routes) throw new RangeError('Too many route preferences');
  if (wireStyle !== undefined && !validStyle(wireStyle)) throw new TypeError('Invalid wire display style');
  const routes: PortableRoute[] = [];
  for (const [fingerprint, row] of sorted(pending)) {
    const geometry = decodeRememberedRouteGeometry(row.geometry);
    if (!isRouteFingerprint(fingerprint) || !layout.cards.has(row.ownerKey) || !layout.cards.has(row.targetKey) || !geometry) throw new TypeError('Invalid route or missing card placement');
    routes.push({ fingerprint, ownerKey: row.ownerKey, targetKey: row.targetKey, geometry });
  }
  const sizeRows = layout.sizes ?? new Map<string, RememberedSize>();
  if (sizeRows.size > REMEMBERED_MAP_LIMITS.sizes) throw new RangeError('Too many size preferences');
  const sizes: PortableSize[] = sorted(sizeRows).map(([key, input]): PortableSize => {
    const value = decodeRememberedSize(key, input);
    if (!value || !layout.cards.has(key)) throw new TypeError('Invalid size preference or missing card placement');
    if (value.mode === 'custom') return { key, mode: 'custom', rows: value.rows! };
    if (value.mode === 'compact') return { key, mode: 'compact', ...(value.compactRows ? { compactRows: value.compactRows } : {}) };
    if (value.mode === 'expand') return { key, mode: 'expand' };
    return { key, mode: 'auto' };
  });
  const choices = new Map(layout.pendingRepresentations);
  if ((layout.representations?.size ?? 0) + choices.size > REMEMBERED_MAP_LIMITS.representations) throw new RangeError('Too many connection overrides');
  for (const [key, value] of layout.representations ?? []) {
    const row = decodeRememberedRepresentation(key, value);
    if (!row) throw new TypeError('Invalid connection override identity');
    const { fingerprint, ownerKey, targetKey, representation } = row;
    const prior = choices.get(fingerprint);
    // An unresolved import cannot shadow a verified digest using fabricated references.
    if (!prior || prior.ownerKey !== ownerKey || prior.targetKey !== targetKey) choices.set(fingerprint, { ownerKey, targetKey, representation });
  }
  let overrideBytes = 0;
  const representations = Object.fromEntries(sorted(choices).map(([fingerprint, input]) => {
    const row = decodePendingRepresentation(fingerprint, input);
    if (!row || !layout.cards.has(row.ownerKey) || !layout.cards.has(row.targetKey)) throw new TypeError('Invalid connection override or missing card placement');
    overrideBytes += rememberedBytes(fingerprint) + rememberedBytes(JSON.stringify(row));
    if (overrideBytes > REMEMBERED_MAP_LIMITS.representationBytes) throw new RangeError('Connection overrides exceed size limit');
    return [fingerprint, row] as const;
  }));
  const areas: LayoutArea[] = [];
  if (layout.areas?.size) {
    if (layout.areas.size > REMEMBERED_MAP_LIMITS.areas) throw new RangeError('Too many areas');
    let bytes = 0;
    for (const [id, input] of sorted(layout.areas)) {
      const area = decodeLayoutArea(input);
      if (!area || area.id !== id) throw new TypeError('Invalid layout area');
      bytes += areaRowBytes(area);
      if (bytes > REMEMBERED_MAP_LIMITS.areaBytes) throw new RangeError('Areas exceed size limit');
      areas.push(area);
    }
  }
  const payload = { format: FORMAT, version: areas.length ? PORTABLE_LAYOUT_VERSION : AREA_FREE_VERSION, ...(sourcePage === undefined ? {} : { sourcePage }),
    cards: cards.map(([key, p]) => ({ key, x: p.x, y: p.y, pinned: p.pinned })),
    ...(layout.camera ? { camera: layout.camera } : {}), ...(routes.length ? { routes } : {}), ...(sizes.length ? { sizes } : {}),
    ...(choices.size ? { representations } : {}), ...(wireStyle === undefined ? {} : { wireStyle }), ...(areas.length ? { areas } : {}) };
  const raw = `${JSON.stringify(payload)}\n`;
  if (encoder.encode(raw).byteLength > PORTABLE_LAYOUT_MAX_BYTES) throw new RangeError('Layout export exceeds size limit');
  return raw;
}

/** Async export includes accepted routes using only their canonical identity digest. */
export async function encodePortableLayoutAsync(layout: RememberedLayout, sourcePage?: string, wireStyle?: PortableWireStyle): Promise<string> {
  const { routes, ...rest } = layout;
  const pending = new Map(layout.pendingRoutes);
  if ((routes?.size ?? 0) > REMEMBERED_MAP_LIMITS.routes) throw new RangeError('Too many route preferences');
  let count = 0;
  for (const [id, input] of routes ?? []) {
    const row = decodeRememberedRoute(id, input);
    if (!row) throw new TypeError('Invalid route preference identity');
    const fingerprint = await portableRouteFingerprint(row);
    const next: PendingRoutePreference = { ownerKey: row.ownerKey, targetKey: row.targetKey, geometry: row.geometry };
    const previous = pending.get(fingerprint);
    // A newer backup row wins for the same digest and pair. An inconsistent
    // pair cannot shadow a known identity, even though both rows are inert.
    if (!previous || previous.ownerKey !== next.ownerKey || previous.targetKey !== next.targetKey) pending.set(fingerprint, next);
    if (++count % 32 === 0) await new Promise<void>(resolve => { setTimeout(resolve, 0); });
  }
  const exportable: RememberedLayout = { ...rest, pendingRoutes: pending };
  return encodePortableLayout(exportable, sourcePage, wireStyle);
}

/** Reject unknown fields, duplicate JSON properties, unknown versions and invalid retained intent. */
export function decodePortableLayout(raw: string): PortableLayoutDecode {
  if (typeof raw !== 'string' || encoder.encode(raw).byteLength > PORTABLE_LAYOUT_MAX_BYTES) return { ok: false, error: 'too-large' };
  let v: unknown; try { v = JSON.parse(raw) as unknown; } catch { return { ok: false, error: 'malformed' }; }
  if (dup(raw) || !record(v)) return { ok: false, error: 'malformed' };
  const root = v;
  const hasAreas = root.version === PORTABLE_LAYOUT_VERSION;
  if (!hasAreas && root.version !== AREA_FREE_VERSION) return { ok: false, error: root.format === FORMAT ? 'unsupported-version' : 'malformed' };
  const fields = ['format', 'version', 'cards', ...(hasAreas ? ['areas'] : []),
    ...['sourcePage', 'camera', 'routes', 'sizes', 'representations', 'wireStyle'].filter(key => Object.hasOwn(root, key))];
  if (root.format !== FORMAT || !exact(root, fields)) return { ok: false, error: 'malformed' };
  if (root.sourcePage !== undefined && !pathname(root.sourcePage)) return { ok: false, error: 'invalid-source' };
  if (!Array.isArray(root.cards)) return { ok: false, error: 'malformed' };
  if (root.cards.length > PORTABLE_LAYOUT_MAX_CARDS) return { ok: false, error: 'too-many-cards' };
  const cards = new Map<string, SessionCardPosition>();
  for (const rawRow of root.cards as unknown[]) { const row: unknown = rawRow; if (!record(row) || !exact(row, ['key', 'x', 'y', 'pinned'])) return { ok: false, error: 'malformed' };
    if (!isRememberedKey(row.key)) return { ok: false, error: 'invalid-identity' }; if (cards.has(row.key)) return { ok: false, error: 'duplicate-identity' };
    const p = decodeRememberedPosition({ x: row.x, y: row.y, pinned: row.pinned }); if (!p) return { ok: false, error: 'invalid-position' }; cards.set(row.key, p); }
  let camera: SessionCamera | undefined; if (Object.hasOwn(root, 'camera')) { camera = decodeRememberedCamera(root.camera); if (!camera) return { ok: false, error: 'invalid-camera' }; }
  const pendingRoutes = new Map<string, { ownerKey: string; targetKey: string; geometry: RememberedRouteGeometry }>();
  if (root.routes !== undefined) { if (!Array.isArray(root.routes) || root.routes.length > REMEMBERED_MAP_LIMITS.routes) return { ok: false, error: 'invalid-preference' };
    for (const routeValue of root.routes as unknown[]) { const rawRoute: unknown = routeValue; if (!record(rawRoute) || !exact(rawRoute, ['fingerprint', 'ownerKey', 'targetKey', 'geometry'])) return { ok: false, error: 'invalid-preference' };
      const { fingerprint, ownerKey, targetKey } = rawRoute; const geometry = decodeRememberedRouteGeometry(rawRoute.geometry);
      if (!isRouteFingerprint(fingerprint) || !isRememberedKey(ownerKey) || !isRememberedKey(targetKey) || !cards.has(ownerKey) || !cards.has(targetKey) || !geometry || pendingRoutes.has(fingerprint)) return { ok: false, error: 'invalid-preference' };
      pendingRoutes.set(fingerprint, { ownerKey, targetKey, geometry }); } }
  const sizes = new Map<string, RememberedSize>();
  if (root.sizes !== undefined) { if (!Array.isArray(root.sizes) || root.sizes.length > REMEMBERED_MAP_LIMITS.sizes) return { ok: false, error: 'invalid-preference' };
     for (const sizeValue of root.sizes as unknown[]) { const row: unknown = sizeValue; if (!record(row) || typeof row.key !== 'string' || !cards.has(row.key)) return { ok: false, error: 'invalid-preference' }; const size = decodeRememberedSize(row.key, Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'key')));
       if (!size || sizes.has(row.key)) return { ok: false, error: 'invalid-preference' }; sizes.set(row.key, size); } }
  const wireStyle = root.wireStyle;
  if (wireStyle !== undefined && !validStyle(wireStyle)) return { ok: false, error: 'invalid-preference' };
  const pendingRepresentations = new Map<string, PendingRepresentation>();
  if (Object.hasOwn(root, 'representations')) {
    if (!record(root.representations)) return { ok: false, error: 'invalid-preference' };
    const entries = Object.entries(root.representations);
    if (entries.length > REMEMBERED_MAP_LIMITS.representations) return { ok: false, error: 'invalid-preference' };
    let bytes = 0;
    for (const [fingerprint, value] of entries) {
      const row = decodePendingRepresentation(fingerprint, value);
      if (!row || !cards.has(row.ownerKey) || !cards.has(row.targetKey)) return { ok: false, error: 'invalid-preference' };
      bytes += rememberedBytes(fingerprint) + rememberedBytes(JSON.stringify(row));
      if (bytes > REMEMBERED_MAP_LIMITS.representationBytes) return { ok: false, error: 'invalid-preference' };
      pendingRepresentations.set(fingerprint, row);
    }
  }
  const areas = new Map<string, LayoutArea>();
  if (hasAreas) {
    if (!Array.isArray(root.areas)) return { ok: false, error: 'invalid-area' };
    if (root.areas.length > REMEMBERED_MAP_LIMITS.areas) return { ok: false, error: 'too-many-areas' };
    let bytes = 0;
    for (const input of root.areas as unknown[]) {
      const area = decodeLayoutArea(input);
      if (!area) return { ok: false, error: 'invalid-area' };
      if (areas.has(area.id)) return { ok: false, error: 'duplicate-area-id' };
      bytes += areaRowBytes(area);
      if (bytes > REMEMBERED_MAP_LIMITS.areaBytes) return { ok: false, error: 'area-byte-limit-exceeded' };
      areas.set(area.id, area);
    }
  }
  return { ok: true, layout: { cards, ...(camera ? { camera } : {}), ...(pendingRoutes.size ? { pendingRoutes } : {}), ...(sizes.size ? { sizes } : {}),
    ...(pendingRepresentations.size ? { pendingRepresentations } : {}), ...(areas.size ? { areas: new Map(sorted(areas)) } : {}) },
    ...(hasAreas ? { version: PORTABLE_LAYOUT_VERSION } : {}), ...(root.sourcePage ? { sourcePage: root.sourcePage } : {}), ...(wireStyle === undefined ? {} : { wireStyle }) };
}

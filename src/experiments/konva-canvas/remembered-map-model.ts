import { isWellFormedUtf16 } from '../../utils/node-name';
import { localNodeKey, type LocalBindingKind } from './local-graph';
import { javaSimpleNameKey } from './local-simple-name';
import type { PreviewCache, PreviewObservations } from './preview-coordinator';
import {
  isSafeLayoutPoint, SESSION_LAYOUT_MAX_BYTES, SESSION_LAYOUT_MAX_CARDS, SESSION_LAYOUT_MIN_SCALE, sessionLayoutStorageKey,
  type SessionCamera, type SessionCardPosition
} from './session-layout';

export type RememberedCard = PreviewObservations['cards'][number];
export type RememberedAssignment = PreviewObservations['assignments'][number];
export type RememberedLayout = NonNullable<PreviewCache['layout']>;
export type RememberedAssignments = ReadonlyMap<string, RememberedAssignment>;

/** A lossy live-to-history projection, not a live graph/read failure. No names or routes in diagnostics. */
export interface RememberedHistoryWarning {
  readonly section: 'observations';
  readonly code: 'incomplete-history';
  readonly reason: 'card-not-cacheable' | 'assignment-not-cacheable' | 'scan-limited' | 'owner-limited';
  /** Omitted records if known (some inventory/lookup limits cannot give a reliable count). */
  readonly count?: number;
}

export function incompleteHistory(reason: RememberedHistoryWarning['reason'], count?: number): RememberedHistoryWarning {
  return { section: 'observations', code: 'incomplete-history', reason, ...(count === undefined ? {} : { count }) };
}

// Initial experiment limits, not a retention/eviction policy. Reject oversized changes atomically.
export const REMEMBERED_MAP_LIMITS = {
  nameUnits: 256, keyUnits: 1024, pathnameUnits: 2048,
  layoutCards: 4096, layoutBytes: 2 * 1024 * 1024,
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

export function isRememberedText(value: unknown, max: number = REMEMBERED_MAP_LIMITS.nameUnits): value is string {
  if (typeof value !== 'string' || !value.length || value.length > max || !isWellFormedUtf16(value)) return false;
  for (let i = 0; i < value.length; ++i) {
    const c = value.charCodeAt(i);
    if (c < 32 || (c >= 127 && c <= 159)) return false;
  }
  return true;
}

export function isRememberedKey(value: unknown): value is string {
  if (!isRememberedText(value, REMEMBERED_MAP_LIMITS.keyUnits)) return false;
  const colon = value.indexOf(':');
  return colon >= 0 && localNodeKey(value.slice(colon + 1)) === value;
}

export function rememberedAssignmentKey(ownerKey: string, kind: LocalBindingKind, alias: string): string {
  return JSON.stringify(['binding', ownerKey, kind, localNodeKey(alias)]);
}

export function assignmentKey(assignment: RememberedAssignment): string {
  return rememberedAssignmentKey(assignment.ownerKey, assignment.kind, assignment.alias);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fields(value: Record<string, unknown>, ...keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function decodeRememberedPosition(value: unknown): SessionCardPosition | undefined {
  if (!isRecord(value) || !fields(value, 'x', 'y', 'pinned')) return;
  const { x, y, pinned } = value;
  if (typeof x === 'number' && typeof y === 'number' && isSafeLayoutPoint(x, y) && typeof pinned === 'boolean') return { x, y, pinned };
  return undefined;
}

export function decodeRememberedCamera(value: unknown): SessionCamera | undefined {
  if (!isRecord(value) || !fields(value, 'cx', 'cy', 'scale')) return;
  const { cx, cy, scale } = value;
  if (typeof cx === 'number' && typeof cy === 'number' && isSafeLayoutPoint(cx, cy) &&
    typeof scale === 'number' && scale >= SESSION_LAYOUT_MIN_SCALE && scale <= 1.6) return { cx, cy, scale };
  return undefined;
}

export function decodeRememberedCard(value: unknown): RememberedCard | undefined {
  if (!isRecord(value) || !fields(value, 'key', 'name', 'lastSeenAt')) return;
  const { key, name, lastSeenAt } = value;
  if (isRememberedKey(key) && isRememberedText(name) && localNodeKey(name) === key &&
      typeof lastSeenAt === 'number' && Number.isSafeInteger(lastSeenAt) && lastSeenAt >= 0) return { key, name, lastSeenAt };
  return undefined;
}

export function decodeRememberedAssignment(value: unknown): RememberedAssignment | undefined {
  if (!isRecord(value) || !fields(value, 'ownerKey', 'kind', 'alias', 'targetKey', 'endpoint')) return;
  const { ownerKey, kind, alias, targetKey, endpoint } = value;
  if (isRememberedKey(ownerKey) && isRememberedKey(targetKey) && (kind === 'action' || kind === 'event') &&
    isRememberedText(alias) && javaSimpleNameKey(alias) && isRememberedText(endpoint) && javaSimpleNameKey(endpoint)) {
    return { ownerKey, kind, alias, targetKey, endpoint };
  }
  return undefined;
}

const encoder = new TextEncoder();
// Keys and canonical JSON are commonly ASCII. Avoid allocating two UTF-8
// buffers per row for each of the independent disk and decoder budget checks.
export const rememberedBytes = (raw: string) => /[\u0080-\u{10ffff}]/u.test(raw) ? encoder.encode(raw).length : raw.length;

export function legacyLogicalKey(id: unknown): string | undefined {
  if (typeof id !== 'string' || id.length > (REMEMBERED_MAP_LIMITS.keyUnits * 6 + 16) * 4 || !/^n-(?:[\da-f]{4})+$/u.test(id)) return;
  let tuple = '';
  for (let i = 2; i < id.length; i += 4) tuple += String.fromCharCode(Number.parseInt(id.slice(i, i + 4), 16));
  try {
    const parts: unknown = JSON.parse(tuple);
    if (Array.isArray(parts) && parts.length === 2 && parts[0] === 'node' && isRememberedKey(parts[1]) && JSON.stringify(parts) === tuple) return parts[1];
  } catch { /* Not an ID produced by localCardId. */ }
  return undefined;
}

/** Strict migration: don't use the v1 decoder/encoder's best-effort row truncation. */
export function decodeLegacyRememberedLayout(raw: string): RememberedLayout | undefined {
  if (raw.length > SESSION_LAYOUT_MAX_BYTES || rememberedBytes(raw) > SESSION_LAYOUT_MAX_BYTES) return;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.cards) || value.cards.length > SESSION_LAYOUT_MAX_CARDS) return;
    const cards = new Map<string, SessionCardPosition>();
    for (const row of value.cards as unknown[]) {
      if (!Array.isArray(row) || row.length !== 4) return;
      const [id, x, y, pinned] = row as unknown[];
      const key = legacyLogicalKey(id);
      const position = decodeRememberedPosition({ x, y, pinned });
      if (key === undefined || position === undefined || cards.has(key)) return;
      cards.set(key, position);
    }
    if (!Object.hasOwn(value, 'camera')) return { cards };
    const camera = decodeRememberedCamera(value.camera);
    if (camera) return { cards, camera };
  } catch { /* Invalid legacy snapshot remains untouched. */ }
  return undefined;
}

/** Access is lazy, optional and read-only, including on successful migration. */
export function legacyRememberedReader(scope: RememberedMapScope, getStorage: () => Pick<Storage, 'getItem'>): () => string | null {
  return () => getStorage().getItem(sessionLayoutStorageKey(scope.pathname)!);
}

import { isRememberedText, REMEMBERED_MAP_LIMITS } from './remembered-storage-schema';
export { isRememberedText, REMEMBERED_MAP_LIMITS, rememberedExtraTables, rememberedBytes, rememberedMapScope,
  type RememberedMapScope } from './remembered-storage-schema';
import { localNodeKey, type LocalBindingKind } from './local-graph';
import { javaSimpleNameKey } from './local-simple-name';
import { MAX_PHYSICAL_PORT_ROWS, MAX_PORT_ROWS, type FootprintPreference } from './card-footprint';
import type { PreviewObservations } from './preview-coordinator';
import { decodeRememberedRouteGeometry, type RememberedRouteGeometry } from './remembered-route-geometry';
import { sha256HexSync } from './sha256';
import { decodeLayoutArea, isLayoutAreaId, type LayoutArea } from './layout-area';
import {
  isSafeLayoutPoint, SESSION_LAYOUT_MIN_SCALE,
  type SessionCamera, type SessionCardPosition
} from './session-layout';

export type RememberedCard = PreviewObservations['cards'][number];
export type RememberedAssignment = PreviewObservations['assignments'][number];
export type RememberedAssignments = ReadonlyMap<string, RememberedAssignment>;

export interface RememberedRouteIdentity {
  readonly ownerKey: string;
  readonly kind: LocalBindingKind;
  readonly aliasKey: string;
  readonly targetKey: string;
  readonly endpointKey: string;
}
export interface RememberedRoutePreference extends RememberedRouteIdentity {
  readonly geometry: RememberedRouteGeometry;
}
/** No raw binding or endpoint name on disk until live discovery identifies it. */
export interface PendingRoutePreference {
  readonly ownerKey: string;
  readonly targetKey: string;
  readonly geometry: RememberedRouteGeometry;
}
export const bindingRepresentations = ['individual', 'branch', 'trunk', 'flag'] as const;
export type BindingRepresentation = typeof bindingRepresentations[number];
export const isBindingRepresentation = (value: unknown): value is BindingRepresentation =>
  bindingRepresentations.some(choice => choice === value);
export interface PendingRepresentation {
  readonly ownerKey: string;
  readonly targetKey: string;
  readonly representation: BindingRepresentation;
}
export interface RememberedRepresentation extends RememberedRouteIdentity, PendingRepresentation {
  readonly fingerprint: string;
}
export type RememberedSize = Readonly<Omit<FootprintPreference, 'compactRows'>> & {
  readonly compactRows?: Readonly<NonNullable<FootprintPreference['compactRows']>>;
};
export interface RememberedLayout {
  readonly cards: ReadonlyMap<string, SessionCardPosition>;
  readonly camera?: SessionCamera;
  readonly areas?: ReadonlyMap<string, LayoutArea>;
  /** Legacy hints are stored and exported, not activated by discovery or rendering. */
  readonly routes?: ReadonlyMap<string, RememberedRoutePreference>;
  readonly pendingRoutes?: ReadonlyMap<string, PendingRoutePreference>;
  readonly sizes?: ReadonlyMap<string, RememberedSize>;
  readonly representations?: ReadonlyMap<string, RememberedRepresentation>;
  readonly pendingRepresentations?: ReadonlyMap<string, PendingRepresentation>;
}
export interface RememberedLayoutDelta {
  readonly positions?: ReadonlyMap<string, SessionCardPosition | null>;
  readonly camera?: SessionCamera | null;
  readonly areas?: ReadonlyMap<string, LayoutArea | null>;
  readonly routes?: ReadonlyMap<string, RememberedRoutePreference | null>;
  readonly pendingRoutes?: ReadonlyMap<string, PendingRoutePreference | null>;
  readonly sizes?: ReadonlyMap<string, RememberedSize | null>;
  readonly representations?: ReadonlyMap<string, RememberedRepresentation | null>;
  readonly pendingRepresentations?: ReadonlyMap<string, PendingRepresentation | null>;
}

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

export function isRememberedKey(value: unknown): value is string {
  if (!isRememberedText(value, REMEMBERED_MAP_LIMITS.keyUnits)) return false;
  const colon = value.indexOf(':');
  return colon >= 0 && localNodeKey(value.slice(colon + 1)) === value;
}

export function rememberedAssignmentKey(ownerKey: string, kind: LocalBindingKind, alias: string): string {
  return routeAssignmentKey({ ownerKey, kind, aliasKey: localNodeKey(alias) });
}

export function routeAssignmentKey({ ownerKey, kind, aliasKey }: Pick<RememberedRouteIdentity, 'ownerKey' | 'kind' | 'aliasKey'>): string {
  return JSON.stringify(['binding', ownerKey, kind, aliasKey]);
}

export function decodeRouteAssignmentKey(value: string) {
  if (typeof value !== 'string' || value.length > REMEMBERED_MAP_LIMITS.rowBytes) return;
  try {
    const row: unknown = JSON.parse(value);
    if (!Array.isArray(row) || row.length !== 4) return;
    const [tag, ownerKey, kind, aliasKey] = row as unknown[];
    if (tag !== 'binding' || !isRememberedKey(ownerKey) || (kind !== 'action' && kind !== 'event') || !isCanonicalBindingName(aliasKey)) return;
    const identity = { ownerKey, kind, aliasKey } as const;
    if (routeAssignmentKey(identity) === value) return identity;
  } catch { /* Invalid tuple. */ }
  return undefined;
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

const isCanonicalBindingName = (value: unknown): value is string => isRememberedKey(value) && value.startsWith('simple:') &&
  value.length <= REMEMBERED_MAP_LIMITS.nameUnits + 'simple:'.length;

export function canonicalRouteIdentity(value: RememberedAssignment): RememberedRouteIdentity | undefined {
  const assignment = decodeRememberedAssignment(value);
  if (!assignment) return;
  const { ownerKey, kind, alias, targetKey, endpoint } = assignment;
  const aliasKey = localNodeKey(alias), endpointKey = localNodeKey(endpoint);
  if (isCanonicalBindingName(aliasKey) && isCanonicalBindingName(endpointKey)) return { ownerKey, kind, aliasKey, targetKey, endpointKey };
  return undefined;
}

export function decodeRememberedRoute(id: string, value: unknown): RememberedRoutePreference | undefined {
  if (!isRecord(value) || !fields(value, 'ownerKey', 'kind', 'aliasKey', 'targetKey', 'endpointKey', 'geometry')) return;
  const { ownerKey, kind, aliasKey, targetKey, endpointKey } = value;
  if (!isRememberedKey(ownerKey) || !isRememberedKey(targetKey) || (kind !== 'action' && kind !== 'event') ||
    !isCanonicalBindingName(aliasKey) || !isCanonicalBindingName(endpointKey)) return;
  const identity = { ownerKey, kind, aliasKey, targetKey, endpointKey } as const;
  const geometry = decodeRememberedRouteGeometry(value.geometry);
  if (geometry && routeAssignmentKey(identity) === id) return { ...identity, geometry };
  return undefined;
}

export const isRouteFingerprint = (value: unknown): value is string => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
export const isRememberedReceipt = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
/** §5 hashes these exact UTF-8 JSON bytes; only the digest goes in a backup. */
export function routeFingerprintInput(identity: RememberedRouteIdentity): string {
  const { ownerKey, kind, aliasKey, targetKey, endpointKey } = identity;
  if (!decodeRouteAssignmentKey(routeAssignmentKey(identity)) || !isRememberedKey(targetKey) || !isCanonicalBindingName(endpointKey)) {
    throw new TypeError('Invalid route fingerprint identity');
  }
  return JSON.stringify([2, ownerKey, kind, aliasKey, targetKey, endpointKey]);
}

const fingerprintBytes = new TextEncoder();
export const representationFingerprint = (key: string) => `sha256:${sha256HexSync(fingerprintBytes.encode(key))}`;

export function decodeRepresentationKey(key: string): RememberedRouteIdentity | undefined {
  if (typeof key !== 'string' || key.length > REMEMBERED_MAP_LIMITS.rowBytes) return;
  try {
    const raw: unknown = JSON.parse(key);
    if (!Array.isArray(raw) || raw.length !== 6) return;
    const [, ownerKey, kind, aliasKey, targetKey, endpointKey] = raw as unknown[];
    if (!isRememberedKey(ownerKey) || !isRememberedKey(targetKey) || !isCanonicalBindingName(aliasKey) ||
      !isCanonicalBindingName(endpointKey) || (kind !== 'action' && kind !== 'event')) return;
    const identity: RememberedRouteIdentity = { ownerKey, kind, aliasKey, targetKey, endpointKey };
    if (routeFingerprintInput(identity) === key) return identity;
  } catch { /* Invalid canonical identity. */ }
  return;
}

export function rememberRepresentation(identity: RememberedRouteIdentity, representation: BindingRepresentation): RememberedRepresentation {
  return { ...identity, representation, fingerprint: representationFingerprint(routeFingerprintInput(identity)) };
}

export function decodeRememberedRepresentation(key: string, value: unknown): RememberedRepresentation | undefined {
  const identity = decodeRepresentationKey(key);
  if (!identity || !isRecord(value) || !fields(value, 'ownerKey', 'kind', 'aliasKey', 'targetKey', 'endpointKey', 'representation', 'fingerprint')) return;
  if (value.ownerKey !== identity.ownerKey || value.kind !== identity.kind || value.aliasKey !== identity.aliasKey ||
    value.targetKey !== identity.targetKey || value.endpointKey !== identity.endpointKey || !isBindingRepresentation(value.representation) ||
    !isRouteFingerprint(value.fingerprint) || representationFingerprint(key) !== value.fingerprint) return;
  return { ...identity, representation: value.representation, fingerprint: value.fingerprint };
}

export function decodePendingRepresentation(key: string, value: unknown): PendingRepresentation | undefined {
  if (!isRouteFingerprint(key) || !isRecord(value) || !fields(value, 'ownerKey', 'targetKey', 'representation')) return;
  const { ownerKey, targetKey, representation } = value;
  if (isRememberedKey(ownerKey) && isRememberedKey(targetKey) && isBindingRepresentation(representation)) return { ownerKey, targetKey, representation };
  return;
}

export function decodePendingRoute(id: string, value: unknown): PendingRoutePreference | undefined {
  if (!isRouteFingerprint(id) || !isRecord(value) || !fields(value, 'ownerKey', 'targetKey', 'geometry')) return;
  const { ownerKey, targetKey } = value;
  const geometry = decodeRememberedRouteGeometry(value.geometry);
  if (isRememberedKey(ownerKey) && isRememberedKey(targetKey) && geometry) return { ownerKey, targetKey, geometry };
  return undefined;
}

export function decodeRememberedSize(id: string, value: unknown): RememberedSize | undefined {
  if (!isRememberedKey(id) || !isRecord(value)) return;
  const { mode, compactRows } = value;
  if ((mode === 'auto' || mode === 'expand' || mode === 'compact') && fields(value, 'mode')) return { mode };
  if (mode === 'custom' && fields(value, 'mode', 'rows') && typeof value.rows === 'number' &&
    Number.isSafeInteger(value.rows) && value.rows >= 0 && value.rows <= MAX_PHYSICAL_PORT_ROWS) return { mode, rows: value.rows };
  if (mode !== 'compact' || !fields(value, 'mode', 'compactRows') || !isRecord(compactRows) || !fields(compactRows, 'left', 'right')) return;
  const { left, right } = compactRows;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_PORT_ROWS;
  if (valid(left) && valid(right)) return { mode, compactRows: { left, right } };
  return undefined;
}

export function decodeRememberedArea(id: string, value: unknown): LayoutArea | undefined {
  const area = decodeLayoutArea(value);
  return area?.id === id ? area : undefined;
}

export const rememberedExtraDecoders = { routes: decodeRememberedRoute, pendingRoutes: decodePendingRoute, sizes: decodeRememberedSize,
  representations: decodeRememberedRepresentation, pendingRepresentations: decodePendingRepresentation, areas: decodeRememberedArea };
export const rememberedExtraKeys = { routes: decodeRouteAssignmentKey, pendingRoutes: isRouteFingerprint, sizes: isRememberedKey,
  representations: decodeRepresentationKey, pendingRepresentations: isRouteFingerprint, areas: isLayoutAreaId };

export function rememberedLayoutDelta({ cards, camera, routes, pendingRoutes, sizes, representations, pendingRepresentations, areas }: RememberedLayout): RememberedLayoutDelta {
  return { positions: cards, ...(camera === undefined ? {} : { camera }), ...(routes ? { routes } : {}),
    ...(pendingRoutes ? { pendingRoutes } : {}), ...(sizes ? { sizes } : {}), ...(areas ? { areas } : {}),
    ...(representations ? { representations } : {}), ...(pendingRepresentations ? { pendingRepresentations } : {}) };
}

export function sameRememberedRow(a: unknown, b: unknown): boolean {
  return a === b || (a != null && b != null && JSON.stringify(a) === JSON.stringify(b));
}

/** Decode an existing live-only renderer ID for that mode's layout export. Not a migration. */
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

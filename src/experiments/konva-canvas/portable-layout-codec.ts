import { decodeRememberedCamera, decodeRememberedPosition, isRememberedKey, REMEMBERED_MAP_LIMITS, type RememberedLayout } from './remembered-map-model';
import type { SessionCamera, SessionCardPosition } from './session-layout';

export const PORTABLE_LAYOUT_VERSION = 1;
export const PORTABLE_LAYOUT_MAX_CARDS = REMEMBERED_MAP_LIMITS.layoutCards;
// Durable rows count UTF-8 key bytes + canonical position JSON. Portable rows add
// at most keyUnits bytes of JSON escaping, 10 bytes of `{"key":"",` framing and
// one array comma each. The envelope also reserves six bytes per pathname UTF-16
// unit (including escaped lone surrogates), plus fixed camera/root/newline framing.
export const PORTABLE_LAYOUT_MAX_BYTES = REMEMBERED_MAP_LIMITS.layoutBytes +
  PORTABLE_LAYOUT_MAX_CARDS * (REMEMBERED_MAP_LIMITS.keyUnits + 11) +
  REMEMBERED_MAP_LIMITS.pathnameUnits * 6 + 128;
const FORMAT = 'nodel-topology-layout';
const encoder = new TextEncoder();

export type PortableLayoutError = 'too-large' | 'malformed' | 'unsupported-version' | 'invalid-identity' |
  'duplicate-identity' | 'invalid-position' | 'invalid-camera' | 'invalid-source' | 'too-many-cards';

export type PortableLayoutDecode = { readonly ok: true; readonly layout: RememberedLayout; readonly sourcePage?: string } |
  { readonly ok: false; readonly error: PortableLayoutError };

function isPathname(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > REMEMBERED_MAP_LIMITS.pathnameUnits || /[?#\\]/u.test(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 32 || (unit >= 127 && unit <= 159)) return false;
  }
  return true;
}

function exactFields(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

/** JSON.parse silently keeps the last duplicate property, so inspect every object before trusting its result. */
function hasDuplicateProperties(raw: string): boolean {
  let index = 0;
  const whitespace = () => { while (/\s/u.test(raw[index] ?? '') && raw[index] !== '') index += 1; };
  const readString = (): string => {
    const start = index++;
    while (index < raw.length) {
      if (raw[index] === '\\') index += 2;
      else if (raw[index++] === '"') return JSON.parse(raw.slice(start, index)) as string;
    }
    return '';
  };
  const readValue = (): boolean => {
    whitespace();
    if (raw[index] === '"') { readString(); return false; }
    if (raw[index] === '{') {
      index += 1;
      whitespace();
      const keys = new Set<string>();
      if (raw[index] === '}') { index += 1; return false; }
      while (index < raw.length) {
        whitespace();
        const key = readString();
        if (keys.has(key)) return true;
        keys.add(key);
        whitespace();
        index += 1; // colon; JSON.parse has already validated the grammar
        if (readValue()) return true;
        whitespace();
        const delimiter = raw[index++];
        if (delimiter === '}') return false;
      }
      return false;
    }
    if (raw[index] === '[') {
      index += 1;
      whitespace();
      if (raw[index] === ']') { index += 1; return false; }
      while (index < raw.length) {
        if (readValue()) return true;
        whitespace();
        const delimiter = raw[index++];
        if (delimiter === ']') return false;
      }
      return false;
    }
    while (index < raw.length && !/[\s,\]}]/u.test(raw[index] ?? '')) index += 1;
    return false;
  };
  return readValue();
}

/** Export scalar operator layout only; deterministic order and no renderer IDs or graph data. */
export function encodePortableLayout(layout: RememberedLayout, sourcePage?: string): string {
  if (sourcePage !== undefined && !isPathname(sourcePage)) throw new TypeError('Invalid source page');
  if (layout.cards.size > PORTABLE_LAYOUT_MAX_CARDS) throw new RangeError('Too many layout positions');
  const cards = [...layout.cards].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const seen = new Set<string>();
  for (const [key, position] of cards) {
    if (!isRememberedKey(key)) throw new TypeError('Invalid logical identity');
    if (seen.has(key)) throw new TypeError('Duplicate logical identity');
    seen.add(key);
    if (!decodeRememberedPosition(position)) throw new TypeError('Invalid position');
  }
  if (layout.camera !== undefined && !decodeRememberedCamera(layout.camera)) throw new TypeError('Invalid camera');
  const payload = {
    format: FORMAT,
    version: PORTABLE_LAYOUT_VERSION,
    ...(sourcePage === undefined ? {} : { sourcePage }),
    cards: cards.map(([key, position]) => ({ key, x: position.x, y: position.y, pinned: position.pinned })),
    ...(layout.camera === undefined ? {} : { camera: layout.camera })
  };
  // Keep the portable representation compact and bounded by the durable-row overhead allowance above.
  const raw = `${JSON.stringify(payload)}\n`;
  if (encoder.encode(raw).byteLength > PORTABLE_LAYOUT_MAX_BYTES) throw new RangeError('Layout export exceeds size limit');
  return raw;
}

/** Strict parser: reject unknown fields/versions, duplicate keys and non-canonical identities before mutation. */
export function decodePortableLayout(raw: string): PortableLayoutDecode {
  if (typeof raw !== 'string' || encoder.encode(raw).byteLength > PORTABLE_LAYOUT_MAX_BYTES) return { ok: false, error: 'too-large' };
  let value: unknown;
  try { value = JSON.parse(raw) as unknown; } catch { return { ok: false, error: 'malformed' }; }
  if (hasDuplicateProperties(raw)) return { ok: false, error: 'malformed' };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, error: 'malformed' };
  const root = value as Record<string, unknown>;
  const rootFields = Object.hasOwn(root, 'sourcePage')
    ? ['format', 'version', 'sourcePage', 'cards', ...(Object.hasOwn(root, 'camera') ? ['camera'] : [])]
    : ['format', 'version', 'cards', ...(Object.hasOwn(root, 'camera') ? ['camera'] : [])];
  if (!exactFields(root, rootFields) || root.format !== FORMAT) return { ok: false, error: 'malformed' };
  if (root.version !== PORTABLE_LAYOUT_VERSION) return { ok: false, error: 'unsupported-version' };
  if (root.sourcePage !== undefined && !isPathname(root.sourcePage)) return { ok: false, error: 'invalid-source' };
  if (!Array.isArray(root.cards)) return { ok: false, error: 'malformed' };
  if (root.cards.length > PORTABLE_LAYOUT_MAX_CARDS) return { ok: false, error: 'too-many-cards' };
  const cards = new Map<string, SessionCardPosition>();
  for (const item of root.cards) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return { ok: false, error: 'malformed' };
    const row = item as Record<string, unknown>;
    if (!exactFields(row, ['key', 'x', 'y', 'pinned'])) return { ok: false, error: 'malformed' };
    if (!isRememberedKey(row.key)) return { ok: false, error: 'invalid-identity' };
    if (cards.has(row.key)) return { ok: false, error: 'duplicate-identity' };
    const position = decodeRememberedPosition({ x: row.x, y: row.y, pinned: row.pinned });
    if (!position) return { ok: false, error: 'invalid-position' };
    cards.set(row.key, position);
  }
  let camera: SessionCamera | undefined;
  if (Object.hasOwn(root, 'camera')) {
    camera = decodeRememberedCamera(root.camera);
    if (!camera) return { ok: false, error: 'invalid-camera' };
  }
  return { ok: true, layout: { cards, ...(camera ? { camera } : {}) }, ...(root.sourcePage ? { sourcePage: root.sourcePage } : {}) };
}

import { isRememberedText, REMEMBERED_MAP_LIMITS } from './remembered-storage-schema';
import { isSafeLayoutPoint } from './session-layout';

export const AREA_COLOURS = ['slate', 'blue', 'teal', 'green', 'amber', 'red', 'violet', 'rose'] as const;
export type AreaColour = typeof AREA_COLOURS[number];
export const MAX_LAYOUT_AREAS = REMEMBERED_MAP_LIMITS.areas;
export const MIN_LAYOUT_AREA_WIDTH = 80;
export const MIN_LAYOUT_AREA_HEIGHT = 48;

export interface LayoutArea {
  readonly id: string;
  readonly label: string;
  readonly colour: AreaColour;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const isLayoutAreaId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 64 && !/[^A-Za-z0-9_-]/u.test(id);

export function decodeLayoutArea(value: unknown): LayoutArea | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 7 || !['id', 'label', 'colour', 'x', 'y', 'width', 'height'].every(key => Object.hasOwn(row, key))) return;
  const { id, label, colour, x, y, width, height } = row;
  const hue = AREA_COLOURS.find(candidate => candidate === colour);
  // Single-line, well-formed plain text. Reject bidi embedding/override/isolate
  // controls, but allow RTL text and graphemes that use joiners.
  if (!isLayoutAreaId(id) || !isRememberedText(label, 128) || label !== label.trim() || /[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(label) || !hue ||
    typeof x !== 'number' || typeof y !== 'number' || !isSafeLayoutPoint(x, y) ||
    typeof width !== 'number' || width < MIN_LAYOUT_AREA_WIDTH || typeof height !== 'number' || height < MIN_LAYOUT_AREA_HEIGHT ||
    !isSafeLayoutPoint(x + width, y + height)) return;
  return Object.freeze({ id, label, colour: hue, x, y, width, height });
}

/** Unlike randomUUID, getRandomValues is available on non-secure HTTP origins. */
export function newAreaId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

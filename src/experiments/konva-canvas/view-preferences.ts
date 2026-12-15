import { readablePortsEnabled } from './footprint-preferences';

export type WireVisibility = 'adaptive' | 'full' | 'selected' | 'hidden';
export type NodeDetail = 'adaptive' | 'full';
export type DetailBand = 'detailed' | 'intermediate' | 'overview' | 'network';
export type LabelTreatment = 'text' | 'bar' | 'omit';
export interface ViewPreferences { wireVisibility: WireVisibility; nodeDetail: NodeDetail }

const key = () => `nodel.konva.view.v1:${location.origin}${location.pathname}`;
const validWire = (value: unknown): value is WireVisibility => value === 'adaptive' || value === 'full' || value === 'selected' || value === 'hidden';
const validDetail = (value: unknown): value is NodeDetail => value === 'adaptive' || value === 'full';
const defaults = (): ViewPreferences => ({ wireVisibility: 'adaptive', nodeDetail: 'adaptive' });

export function readViewPreferences(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): ViewPreferences {
  if (!readablePortsEnabled) return { wireVisibility: 'full', nodeDetail: 'full' };
  try {
    const raw = storage?.getItem(key());
    if (!raw || raw.length > 512) return defaults();
    const value = JSON.parse(raw) as Record<string, unknown>;
    return { wireVisibility: validWire(value.wireVisibility) ? value.wireVisibility : 'adaptive', nodeDetail: validDetail(value.nodeDetail) ? value.nodeDetail : 'adaptive' };
  } catch { return defaults(); }
}

export function saveViewPreferences(value: ViewPreferences, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
  if (!readablePortsEnabled) return;
  try { storage?.setItem(key(), JSON.stringify(value)); } catch { /* device preference is optional */ }
}

export function adaptiveWireOpacity(scale: number): number {
  const points: readonly [number, number][] = [[0.05, .12], [.1, .2], [.25, .4], [.5, .65], [.75, .85], [1, 1]];
  if (scale <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i += 1) {
    const [rightScale, rightOpacity] = points[i]!;
    const [leftScale, leftOpacity] = points[i - 1]!;
    if (scale <= rightScale) return leftOpacity + (rightOpacity - leftOpacity) * (scale - leftScale) / (rightScale - leftScale);
  }
  return 1;
}

export function detailBand(scale: number, previous: 'detailed' | 'intermediate' | 'overview' | 'network' = 'detailed') {
  // Enter/leave thresholds differ slightly to prevent flicker around boundaries.
  if (previous === 'detailed' && scale >= .60) return 'detailed';
  if (previous === 'intermediate' && scale >= .27 && scale < .68) return 'intermediate';
  if (previous === 'overview' && scale >= .105 && scale < .33) return 'overview';
  if (previous === 'network' && scale < .14) return 'network';
  return scale >= .64 ? 'detailed' : scale >= .30 ? 'intermediate' : scale >= .12 ? 'overview' : 'network';
}

/** Decide independently for each label using its effective CSS-pixel size. */
export function labelTreatment(kind: 'title' | 'port' | 'status', scale: number,
  previous: LabelTreatment = 'text', availableWidth = Infinity): LabelTreatment {
  const fontSize = kind === 'title' ? 15 : kind === 'status' ? 11 : 12;
  const effective = Math.max(0, scale) * fontSize;
  const minWidth = kind === 'title' ? 18 : kind === 'status' ? 12 : 8;
  const textEnter = kind === 'title' ? 7 : kind === 'status' ? 8 : 6;
  const textLeave = textEnter - (kind === 'title' ? .5 : .5);
  const barEnter = kind === 'title' ? 4.5 : 3.5;
  const barLeave = barEnter - .5;
  if (previous === 'text' && effective >= textLeave && availableWidth >= minWidth) return 'text';
  if (previous === 'bar' && effective >= barLeave) return effective >= textEnter && availableWidth >= minWidth ? 'text' : 'bar';
  if (previous === 'omit' && effective < barEnter) return 'omit';
  if (effective >= textEnter && availableWidth >= minWidth) return 'text';
  return effective >= barEnter ? 'bar' : 'omit';
}

/** Bounded, inexpensive label proxy used for cached canvas bars. */
export function approximateLabelBarWidth(text: string, availableWidth: number, fontSize: number): number {
  if (!text || availableWidth <= 0) return 0;
  const units = [...text].reduce((sum, char) => sum + (/[il.,' ]/.test(char) ? .28 : /[MW@#]/.test(char) ? .82 : .55), 0);
  return Math.max(4, Math.min(availableWidth, units * fontSize));
}

export function overflowControlsVisible(band: DetailBand, detail: NodeDetail): boolean {
  return detail === 'full' || band === 'detailed' || band === 'intermediate';
}

export function selectedWireIds(selectedCards: ReadonlySet<string>, activeCard: string | undefined,
  incidentEdges: ReadonlyMap<string, ReadonlySet<string>>, traceEdges?: ReadonlySet<string>): Set<string> {
  if (traceEdges !== undefined) return new Set(traceEdges);
  const cards = selectedCards.size ? selectedCards : activeCard ? new Set([activeCard]) : new Set<string>();
  const ids = new Set<string>();
  for (const card of cards) for (const id of incidentEdges.get(card) ?? []) ids.add(id);
  return ids;
}

function safeStorage(): Storage | undefined {
  try { return typeof window === 'undefined' ? undefined : window.localStorage; } catch { return undefined; }
}
